import {processDocumentMail} from '../finance/document-mail';
import {permitted,resolveRole} from '../../common/security/role-permissions';
import {isOwner} from '../../common/security/access-policy';
import {ForbiddenException} from '@nestjs/common';
import {createHash} from 'crypto';
import {RolesController} from './roles.controller';
import { Module,Controller,Get,Patch,Body,Param,Query,UseGuards,Injectable,Logger,BadRequestException,ConflictException,NotFoundException } from '@nestjs/common';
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
 constructor(private readonly db:DbManagerService){}
 @Get('assignees') async assignees(@CurrentDb()pool:Pool,@CurrentUser()user:any,@Query('kind')kind:string){if(!['quotations','invoices'].includes(kind)||!permitted(user,kind+'.assign'))throw new ForbiddenException();return {data:(await pool.query('SELECT id,name,role FROM users WHERE is_active=true AND ($1::boolean OR crm_in_scope($2,id)) ORDER BY name',[isOwner(user),user.id])).rows};}

 @Get() async get(@CurrentDb()pool:Pool,@CurrentUser()user:any){
  const profile=(await pool.query(`SELECT u.id,u.name,u.email,u.username,u.phone,u.role,u.avatar_url,u.manager_id,u.branch_id,u.department_id,u.is_active,u.created_at,u.updated_at,u.last_login_at,
   manager.name AS manager_name,b.name AS branch_name,b.code AS branch_code,d.name AS department_name,creator.name AS created_by_name
   FROM users u LEFT JOIN users manager ON manager.id=u.manager_id LEFT JOIN branches b ON b.id=u.branch_id LEFT JOIN departments d ON d.id=u.department_id LEFT JOIN users creator ON creator.id=u.created_by
   WHERE u.id=$1 AND u.is_active=true`,[user.id])).rows[0];
  if(!profile)throw new NotFoundException('Profile not found');
  const company=(await this.db.getMasterPool().query('SELECT name,slug FROM companies WHERE db_name=$1 AND slug=$2',[user.dbName,user.companySlug])).rows[0];
  const role=await resolveRole(pool,profile.role);
  return {data:{...profile,role_label:role.label,scope:role.scope,company_name:company?.name || '',company_slug:company?.slug || user.companySlug}};
 }
 @Patch() async update(@CurrentDb()pool:Pool,@CurrentUser()user:any,@Body()body:Record<string,unknown>){
  if(!body||typeof body!=='object'||Array.isArray(body))throw new BadRequestException('Invalid profile details');
  if(Object.keys(body).some(k=>!['name','phone','avatar_url'].includes(k)))throw new BadRequestException('Only name, phone and profile photo may be changed here');
  if(typeof body.name!=='string'||!body.name.trim()||body.name.length>150||typeof body.phone!=='string'||body.phone.length>20)throw new BadRequestException('Check profile name and phone');
  const phone=(body.phone as string).trim();
  if(phone&&!/^\+?[0-9][0-9 ()-]{5,19}$/.test(phone))throw new BadRequestException('Enter a valid phone number with 6 to 20 characters');
  const photo=body.avatar_url ?? '';if(typeof photo!=='string'||photo.length>1400000||(photo && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)))throw new BadRequestException('Upload a PNG, JPEG or WebP profile photo smaller than 1 MB');
  try{await pool.query('UPDATE users SET name=$1,phone=$2,avatar_url=$3,updated_at=NOW() WHERE id=$4',[body.name.trim(),phone || null,photo||null,user.id]);}
  catch(error){if((error as {code?:string}).code==='23505')throw new ConflictException('This phone number is already used by another team member');throw error;}
  return this.get(pool,user);
 }
}
@Controller('notifications') @UseGuards(JwtGuard)
export class NotificationsController {
 @Get() async list(@CurrentDb()pool:Pool,@CurrentUser()user:any){const records=await pool.query('SELECT id,lead_id,target_path,title,body,read_at,created_at,email_status FROM crm_notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50',[user.id]);const count=await pool.query('SELECT COUNT(*)::int AS count FROM crm_notifications WHERE user_id=$1 AND read_at IS NULL',[user.id]);return {data:{records:records.rows,unread:count.rows[0].count}};}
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
  await pool.query("UPDATE account_mail_outbox SET status='needs_review' WHERE status='processing' AND locked_at<NOW()-INTERVAL '10 minutes'");
  const {transporter,from}=await this.integrations.smtp(pool);
  try{
   await processDocumentMail(pool,transporter,from);
   for(let index=0;index<10;index++){
    const job=(await pool.query("UPDATE account_mail_outbox SET status='processing',locked_at=NOW(),attempts=attempts+1 WHERE id=(SELECT id FROM account_mail_outbox WHERE status='pending' AND available_at<=NOW() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *")).rows[0];if(!job)break;
    try{const data=JSON.parse(this.integrations.decrypt(job.payload));const account=(await pool.query('SELECT email,password_hash FROM users WHERE id=$1 AND is_active=true',[job.user_id])).rows[0];if(!account||account.email!==job.recipient||createHash('sha256').update(account.password_hash).digest('hex')!==data.credentialHash){await pool.query("UPDATE account_mail_outbox SET status='cancelled',payload=NULL WHERE id=$1",[job.id]);continue;}const text=`Hello ${data.name}, your CRM temporary password is: ${data.password}. Sign in at ${data.loginUrl} and change your password before continuing.`;const sent=await transporter.sendMail({from,to:job.recipient,subject:'Your CRM temporary password',text,html:`<h2>Welcome to your CRM</h2><p>Hello ${escape(data.name)}</p><p>Temporary password: <strong>${escape(data.password)}</strong></p><p>Sign in: ${escape(data.loginUrl)}</p><p>Change this password before continuing.</p>`,messageId:`<${job.id}@crm.local>`});if(!sent.accepted?.length)throw new Error('Recipient rejected');await pool.query("UPDATE account_mail_outbox SET status='sent',payload=NULL WHERE id=$1",[job.id]);}
    catch(error){const safe=['ECONNECTION','EDNS','EAUTH'].includes((error as {code?:string}).code || '')&&job.attempts<5;await pool.query("UPDATE account_mail_outbox SET status=$1,available_at=NOW()+INTERVAL '5 minutes' WHERE id=$2",[safe?'pending':'needs_review',job.id]);}
   }
   for(let index=0;index<20;index++){
   const job=(await pool.query(`UPDATE crm_notifications SET email_status='processing',locked_at=NOW(),email_attempts=email_attempts+1 WHERE id=(SELECT n.id FROM crm_notifications n JOIN users u ON u.id=n.user_id AND u.is_active=true WHERE email_status='pending' AND available_at<=NOW() ORDER BY n.created_at FOR UPDATE OF n SKIP LOCKED LIMIT 1) RETURNING *`)).rows[0];if(!job)break;
   const recipient=(await pool.query('SELECT email FROM users WHERE id=$1 AND is_active=true',[job.user_id])).rows[0];
   if(!recipient){await pool.query("UPDATE crm_notifications SET email_status='cancelled' WHERE id=$1",[job.id]);continue;}
   try{const sent=await transporter.sendMail({from,to:recipient.email,subject:job.title,text:job.body,html:`<h2>${escape(job.title)}</h2><p>${escape(job.body)}</p><p>Open your CRM to view the lead.</p>`,messageId:`<${job.id}@crm.local>`});if(!sent.accepted?.length)throw new Error('Recipient rejected');await pool.query("UPDATE crm_notifications SET email_status='sent' WHERE id=$1",[job.id]);}
   catch(error){const code=(error as {code?:string}).code;const safeRetry=['ECONNECTION','EDNS','EAUTH'].includes(code || '')&&job.email_attempts<5;await pool.query("UPDATE crm_notifications SET email_status=$1,available_at=NOW()+INTERVAL '5 minutes' WHERE id=$2",[safeRetry?'pending':'needs_review',job.id]);}
  }}finally{transporter.close();}
 }
}
@Module({controllers:[ProfileController,NotificationsController,RolesController],providers:[NotificationWorker]})
export class WorkspaceModule {}
