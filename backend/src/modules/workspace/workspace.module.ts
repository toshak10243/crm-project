import { Module,Controller,Get,Patch,Body,Param,UseGuards,Injectable,Logger,BadRequestException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Pool } from 'pg';
import { JwtGuard } from '../../common/guards/jwt.guard';
import { CurrentDb } from '../../common/decorators/current-db.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { DbManagerService } from '../../database/db-manager.service';
import { TenantPoolService } from '../../database/tenant-pool.service';
import { IntegrationsService } from '../integrations/integrations.service';

@Controller('profile') @UseGuards(JwtGuard)
export class ProfileController {
 @Get() async get(@CurrentDb()pool:Pool,@CurrentUser()user:any){return {data:(await pool.query('SELECT id,name,email,phone,role,avatar_url,manager_id FROM users WHERE id=$1',[user.id])).rows[0]};}
 @Patch() async update(@CurrentDb()pool:Pool,@CurrentUser()user:any,@Body()body:Record<string,unknown>){
  if(Object.keys(body).some(k=>!['name','phone','avatar_url'].includes(k)))throw new BadRequestException('Only name, phone and profile photo may be changed here');
  if(typeof body.name!=='string'||!body.name.trim()||body.name.length>150||typeof body.phone!=='string'||body.phone.length>20)throw new BadRequestException('Check profile name and phone');
  const photo=body.avatar_url || '';if(typeof photo!=='string'||photo.length>1400000||(photo && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)))throw new BadRequestException('Upload a PNG, JPEG or WebP profile photo smaller than 1 MB');
  await pool.query('UPDATE users SET name=$1,phone=$2,avatar_url=$3,updated_at=NOW() WHERE id=$4',[body.name.trim(),body.phone.trim() || null,photo||null,user.id]);return this.get(pool,user);
 }
}
@Controller('notifications') @UseGuards(JwtGuard)
export class NotificationsController {
 @Get() async list(@CurrentDb()pool:Pool,@CurrentUser()user:any){const records=await pool.query('SELECT id,lead_id,title,body,read_at,created_at,email_status FROM crm_notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50',[user.id]);const count=await pool.query('SELECT COUNT(*)::int AS count FROM crm_notifications WHERE user_id=$1 AND read_at IS NULL',[user.id]);return {data:{records:records.rows,unread:count.rows[0].count}};}
 @Patch(':id/read') async read(@CurrentDb()pool:Pool,@CurrentUser()user:any,@Param('id')id:string){if(id==='all')await pool.query('UPDATE crm_notifications SET read_at=NOW() WHERE user_id=$1 AND read_at IS NULL',[user.id]);else await pool.query('UPDATE crm_notifications SET read_at=NOW() WHERE id=$1 AND user_id=$2',[id,user.id]);return {success:true};}
}
const escape=(text:string)=>text.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
@Injectable()
export class NotificationWorker {
 private busy=false;private logger=new Logger(NotificationWorker.name);
 constructor(private db:DbManagerService,private pools:TenantPoolService,private integrations:IntegrationsService){}
 @Cron('*/30 * * * * *') async run(){if(this.busy)return;this.busy=true;try{const companies=await this.db.getMasterPool().query("SELECT db_name FROM companies WHERE is_active=true AND plan NOT IN ('expired','suspended') AND (expires_at IS NULL OR expires_at>NOW()) AND (plan<>'trial' OR trial_ends_at IS NULL OR trial_ends_at>NOW()) AND (plan<>'active' OR subscription_ends_at IS NULL OR subscription_ends_at>NOW())");for(const company of companies.rows){try{await this.process(this.pools.getPool(company.db_name));}catch{this.logger.warn('Workspace notification delivery deferred');}}}finally{this.busy=false;}}
 async process(pool:Pool){
  // A unique daily key prevents cron repetitions from duplicating reminders.
  const due=await pool.query("SELECT id,name FROM leads WHERE is_deleted=false AND next_followup_date::date=(NOW() AT TIME ZONE 'Asia/Kolkata')::date");
  for(const lead of due.rows)await pool.query("SELECT crm_emit_lead_notification($1::uuid,'followup:'||($1::uuid)::text||':'||(NOW() AT TIME ZONE 'Asia/Kolkata')::date::text,'Follow-up due today',$2)",[lead.id,lead.name || 'Lead follow-up']);
  await pool.query("UPDATE crm_notifications SET email_status='needs_review' WHERE email_status='processing' AND locked_at<NOW()-INTERVAL '10 minutes'");
  const settings=await this.integrations.get(pool,'smtp',true);if(!settings.enabled)return;
  const {transporter,from}=await this.integrations.smtp(pool);
  try{for(let index=0;index<20;index++){
   const job=(await pool.query(`UPDATE crm_notifications SET email_status='processing',locked_at=NOW(),email_attempts=email_attempts+1 WHERE id=(SELECT n.id FROM crm_notifications n JOIN users u ON u.id=n.user_id AND u.is_active=true WHERE email_status='pending' AND available_at<=NOW() ORDER BY n.created_at FOR UPDATE OF n SKIP LOCKED LIMIT 1) RETURNING *`)).rows[0];if(!job)break;
   const recipient=(await pool.query('SELECT email FROM users WHERE id=$1 AND is_active=true',[job.user_id])).rows[0];
   if(!recipient){await pool.query("UPDATE crm_notifications SET email_status='cancelled' WHERE id=$1",[job.id]);continue;}
   try{const sent=await transporter.sendMail({from,to:recipient.email,subject:job.title,text:job.body,html:`<h2>${escape(job.title)}</h2><p>${escape(job.body)}</p><p>Open your CRM to view the lead.</p>`,messageId:`<${job.id}@crm.local>`});if(!sent.accepted?.length)throw new Error('Recipient rejected');await pool.query("UPDATE crm_notifications SET email_status='sent' WHERE id=$1",[job.id]);}
   catch(error){const code=(error as {code?:string}).code;const safeRetry=['ECONNECTION','EDNS','EAUTH'].includes(code || '')&&job.email_attempts<5;await pool.query("UPDATE crm_notifications SET email_status=$1,available_at=NOW()+INTERVAL '5 minutes' WHERE id=$2",[safeRetry?'pending':'needs_review',job.id]);}
  }}finally{transporter.close();}
 }
}
@Module({controllers:[ProfileController,NotificationsController],providers:[NotificationWorker]})
export class WorkspaceModule {}
