import { Controller,Get,Post,Param,Query,Req,Res,ForbiddenException,HttpCode,Injectable,Logger } from '@nestjs/common';
import { createHmac,timingSafeEqual } from 'crypto';
import { Cron } from '@nestjs/schedule';
import { Response } from 'express';
import { Pool } from 'pg';
import { DbManagerService } from '../../database/db-manager.service';
import { TenantPoolService } from '../../database/tenant-pool.service';
import { IntegrationsService } from './integrations.service';
import { LeadsService } from '../leads/leads.service';

@Controller('webhooks/meta-ads')
export class MetaLeadsController {
  constructor(private db:DbManagerService,private pools:TenantPoolService,private integrations:IntegrationsService){}
  private async pool(slug:string){const result=await this.db.getMasterPool().query('SELECT db_name FROM companies WHERE slug=$1 AND is_active=true',[slug]);if(!result.rowCount)throw new ForbiddenException();return this.pools.getPool(result.rows[0].db_name);}
  @Get(':slug')
  async verify(@Param('slug')slug:string,@Query()query:Record<string,string>,@Res()response:Response){const {config,enabled}=await this.integrations.get(await this.pool(slug),'meta_ads',true);if(!enabled||query['hub.mode']!=='subscribe'||query['hub.verify_token']!==config.verifyToken)throw new ForbiddenException();return response.type('text/plain').send(query['hub.challenge']);}
  @Post(':slug')
  @HttpCode(200)
  async receive(@Param('slug')slug:string,@Req()request:any){
    const pool=await this.pool(slug);const {config,enabled}=await this.integrations.get(pool,'meta_ads',true);
    const expected=Buffer.from('sha256='+createHmac('sha256',config.appSecret||'').update(request.rawBody||'').digest('hex'));const signature=Buffer.from(String(request.headers['x-hub-signature-256']||''));
    if(!enabled||!request.rawBody||signature.length!==expected.length||!timingSafeEqual(signature,expected))throw new ForbiddenException();
    if(request.body.object!=='page')return {received:true};
    for(const entry of request.body.entry||[])for(const change of entry.changes||[]){const value=change.value;if(change.field!=='leadgen'||String(entry.id)!==config.pageId||!/^\d+$/.test(String(value?.leadgen_id||'')))continue;
      await pool.query("INSERT INTO integration_events(provider,external_id,payload) VALUES('meta_ads',$1,$2::jsonb) ON CONFLICT DO NOTHING",[String(value.leadgen_id),JSON.stringify(value)]);
    }return {received:true};
  }
}

@Injectable()
export class MetaLeadsWorker {
  private running=false;private logger=new Logger(MetaLeadsWorker.name);
  constructor(private db:DbManagerService,private pools:TenantPoolService,private integrations:IntegrationsService,private leads:LeadsService){}
  @Cron('*/20 * * * * *')
  async run(){if(this.running)return;this.running=true;try{const companies=await this.db.getMasterPool().query('SELECT db_name FROM companies WHERE is_active=true');for(const company of companies.rows){try{await this.process(this.pools.getPool(company.db_name));}catch{this.logger.warn('Lead Ads workspace deferred; check connection and migrations');}}}finally{this.running=false;}}
  async process(pool:Pool){
    const settings=await this.integrations.get(pool,'meta_ads',true);if(!settings.enabled)return;
    await pool.query("UPDATE integration_events SET status='pending' WHERE provider='meta_ads' AND status='processing' AND locked_at<NOW()-INTERVAL '10 minutes'");
    for(let index=0;index<10;index++){
      const event=(await pool.query(`UPDATE integration_events SET status='processing',attempts=attempts+1,locked_at=NOW() WHERE provider='meta_ads' AND external_id=(SELECT external_id FROM integration_events WHERE provider='meta_ads' AND status='pending' AND available_at<=NOW() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`)).rows[0];if(!event)break;
      try{
        const remote=await this.integrations.fetchMetaLead(pool,event.external_id);const fields:Record<string,string>={};
        for(const field of remote.field_data||[])if(typeof field.name==='string')fields[field.name]=String(field.values?.[0]||'');
        const phone=String(fields.phone_number||fields.phone||'').replace(/[^\d+]/g,'');
        const imported=(await pool.query("SELECT id FROM leads WHERE custom_data->>'meta_lead_id'=$1 LIMIT 1",[event.external_id])).rows[0];
        const existing=imported||(phone?await this.leads.checkDuplicateLead(pool,phone):null);
        const admin=(await pool.query("SELECT id FROM users WHERE is_active=true AND role IN ('admin','extra_admin') ORDER BY created_at LIMIT 1")).rows[0];if(!admin)throw new Error('Workspace administrator unavailable');
        const lead=existing||await this.leads.createLead(pool,{first_name:fields.full_name||[fields.first_name,fields.last_name].filter(Boolean).join(' ')||'Meta lead',phone,email:/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email||'')?fields.email:undefined,lead_from:'Meta Ads',city:fields.city,custom_data:{meta_lead_id:event.external_id,meta_form_id:remote.form_id||'',meta_fields:fields}},admin.id);
        await pool.query("UPDATE integration_events SET status='completed',lead_id=$1,detail=$2 WHERE provider='meta_ads' AND external_id=$3",[lead.id,existing?'Existing lead matched by phone':'Lead imported',event.external_id]);
      }catch{
        await pool.query("UPDATE integration_events SET status=$1,available_at=NOW()+INTERVAL '5 minutes',detail='Check page token, leads access and form permissions' WHERE provider='meta_ads' AND external_id=$2",[event.attempts>=5?'failed':'pending',event.external_id]);
      }
    }
  }
}
