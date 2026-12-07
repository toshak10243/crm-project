const fs=require('fs'),path=require('path'),crypto=require('crypto'),{spawnSync}=require('child_process');
const {Pool}=require('../backend/node_modules/pg');const bcrypt=require('../backend/node_modules/bcrypt');const Redis=require('../backend/node_modules/ioredis');
require('../backend/node_modules/dotenv').config({path:path.join(__dirname,'../backend/.env'),quiet:true});const {migrateTenant}=require('../backend/dist/database/tenant-migrations');
const workspace=path.resolve(__dirname,'..');const targetDatabase='crm_client_workspace';
const config={host:process.env.MASTER_DB_HOST||'localhost',port:Number(process.env.MASTER_DB_PORT||5432),user:process.env.MASTER_DB_USER||'postgres',password:process.env.MASTER_DB_PASSWORD};
const quote=name=>'"'+name.replace(/"/g,'""')+'"';
async function main(){
 if(!process.argv.includes('--execute'))throw Error('This is a destructive LOCAL reset. Run with --execute only after the requested reset is authorized.');
 if(!['localhost','127.0.0.1','::1'].includes(config.host))throw Error('Only local databases may be reset');
 const master=new Pool({...config,database:process.env.MASTER_DB_NAME||'crm_master'});let tenant;let created=false;let registered=false;
 const stamp=new Date().toISOString().replace(/[:.]/g,'-');const backup=path.join(workspace,'.backups','clean-reset-'+stamp);fs.mkdirSync(backup,{recursive:true});
 try{
  const companies=(await master.query('SELECT id,name,slug,db_name FROM companies ORDER BY created_at')).rows;
  if(!companies.length)throw Error('No existing company found; refusing an unexpected reset');
  const names=[...new Set(companies.map(c=>c.db_name))];
  if(names.some(name=>!/^crm_(client|tenant)_[a-z0-9_]+$/.test(name))||names.includes(targetDatabase))throw Error('Unexpected existing database state; refusing to reset');
  if((await master.query('SELECT 1 FROM pg_database WHERE datname=$1',[targetDatabase])).rowCount)throw Error('Target database already exists; refusing to overwrite it');
  const preserved=(await master.query('SELECT id FROM super_admins WHERE is_active=true ORDER BY created_at LIMIT 1')).rows[0];if(!preserved)throw Error('An active platform master is required');
  const oldUserIds=[];for(const name of names){const pool=new Pool({...config,database:name});try{oldUserIds.push(...(await pool.query('SELECT id FROM users')).rows.map(u=>u.id));}finally{await pool.end();}}
  const dump=process.env.PG_DUMP_PATH||'C:/Program Files/PostgreSQL/18/bin/pg_dump.exe';
  for(const name of [process.env.MASTER_DB_NAME||'crm_master',...names]){const result=spawnSync(dump,['--host',config.host,'--port',String(config.port),'--username',config.user,'--format=custom','--file',path.join(backup,name+'.dump'),name],{env:{...process.env,PGPASSWORD:config.password},encoding:'utf8',windowsHide:true});if(result.status!==0)throw Error('Backup failed; reset was not started');}
  fs.writeFileSync(path.join(backup,'manifest.json'),JSON.stringify({companies,preservedPlatformMaster:preserved.id,oldUserCount:oldUserIds.length,request:'Keep one clean company and four local accounts'},null,2));console.log('Backed up master and '+names.length+' existing company databases');
  await master.query('CREATE DATABASE '+quote(targetDatabase));created=true;tenant=new Pool({...config,database:targetDatabase});await migrateTenant(tenant);
  const tables=(await tenant.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations'")).rows.map(r=>r.tablename);
  await tenant.query('BEGIN');
  try{
   await tenant.query('TRUNCATE TABLE '+tables.map(quote).join(',')+' RESTART IDENTITY CASCADE');
   const accounts=[];let managerId;
   for(const [role,name,email,username] of [['admin','CRM Admin','admin@crm.test','admin'],['extra_admin','Extra Admin','extra.admin@crm.test','extraadmin'],['manager','Team Manager','manager@crm.test','manager'],['sales_executive','Sales Representative','sales@crm.test','sales']]){
    const password='Aa9!'+crypto.randomBytes(10).toString('base64url');const hash=await bcrypt.hash(password,12);const id=(await tenant.query('INSERT INTO users(name,email,username,password_hash,role,is_active,must_change_password,manager_id) VALUES($1,$2,$3,$4,$5,true,true,$6) RETURNING id',[name,email,username,hash,role,role==='sales_executive'?managerId:null])).rows[0].id;if(role==='manager')managerId=id;accounts.push({role,email,username,password});
   }
   await tenant.query("INSERT INTO settings(key,value) VALUES('about_company',$1::jsonb)",[JSON.stringify({companyName:'CRM Workspace',brandName:'CRM Workspace',email:'admin@crm.test',addressLine1:''})]);
   await tenant.query('COMMIT');
   const credentials=path.join(workspace,'.local-credentials');fs.mkdirSync(credentials,{recursive:true});fs.writeFileSync(path.join(credentials,'current.json'),JSON.stringify({company:'CRM Workspace',slug:'crm-workspace',url:'http://localhost:5173/login',mustChangePassword:true,accounts},null,2));
  }catch(error){await tenant.query('ROLLBACK');throw error;}
  const masterTables=(await master.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('super_admins','schema_migrations')")).rows.map(r=>r.tablename);
  await master.query('BEGIN');try{await master.query('TRUNCATE TABLE '+masterTables.map(quote).join(',')+' RESTART IDENTITY CASCADE');await master.query('DELETE FROM super_admins WHERE id<>$1',[preserved.id]);await master.query('UPDATE super_admins SET session_version=session_version+1 WHERE id=$1',[preserved.id]);await master.query("INSERT INTO companies(name,slug,admin_name,admin_email,db_name,plan,is_active,trial_ends_at) VALUES('CRM Workspace','crm-workspace','CRM Admin','admin@crm.test',$1,'trial',true,NOW()+INTERVAL '30 days')",[targetDatabase]);await master.query('COMMIT');registered=true;}catch(error){await master.query('ROLLBACK');throw error;}
  for(const name of names)await master.query('DROP DATABASE '+quote(name)+' WITH (FORCE)');
  const upload=path.resolve(workspace,'backend/uploads');const destination=path.resolve(backup,'uploads');if(!upload.startsWith(workspace+path.sep)||!destination.startsWith(backup+path.sep))throw Error('Unsafe upload path');if(fs.existsSync(upload)){if(fs.lstatSync(upload).isSymbolicLink())throw Error('Upload path must not be a symlink');fs.renameSync(upload,destination);fs.mkdirSync(upload);}
  const redis=new Redis({host:process.env.REDIS_HOST||'localhost',port:Number(process.env.REDIS_PORT||6379),password:process.env.REDIS_PASSWORD||undefined,maxRetriesPerRequest:1,lazyConnect:true});try{await redis.connect();let cursor='0',removed=0;do{const page=await redis.scan(cursor,'COUNT',200);cursor=page[0];const scoped=page[1].filter(key=>oldUserIds.some(id=>key.includes(id))||names.some(name=>key.includes(name)));if(scoped.length)removed+=await redis.del(...scoped);}while(cursor!=='0');console.log('Removed '+removed+' old workspace/user Redis keys; shared Redis data retained');}finally{redis.disconnect();}
  console.log('RESET COMPLETE: 1 company; 1 Admin, 1 Extra Admin, 1 Manager, 1 Sales. All business records and old sources cleared.');console.log('Backup: '+backup);console.log('New login credentials: '+path.join(workspace,'.local-credentials/current.json'));
 }catch(error){if(tenant)await tenant.end();tenant=null;if(created&&!registered)await master.query('DROP DATABASE '+quote(targetDatabase)+' WITH (FORCE)');throw error;}finally{if(tenant)await tenant.end();await master.end();}
}
main().catch(error=>{console.error('RESET FAILED:',error.message);process.exitCode=1;});
