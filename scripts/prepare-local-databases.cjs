const fs=require('fs');const path=require('path');const {spawnSync}=require('child_process');
const {Pool}=require('../backend/node_modules/pg');
require('../backend/node_modules/dotenv').config({path:path.join(__dirname,'../backend/.env'),quiet:true});
const {migrateTenant}=require('../backend/dist/database/tenant-migrations');
async function main(){
 const config={host:process.env.MASTER_DB_HOST||'localhost',port:Number(process.env.MASTER_DB_PORT||5432),user:process.env.MASTER_DB_USER||'postgres',password:process.env.MASTER_DB_PASSWORD,database:process.env.MASTER_DB_NAME||'crm_master',connectionTimeoutMillis:5000};
 if(!['localhost','127.0.0.1','::1'].includes(config.host))throw Error('This helper is restricted to local databases. Use the documented staging release process for remote servers.');
 const pool=new Pool(config);const directory=path.join(__dirname,'../.backups',new Date().toISOString().replace(/[:.]/g,'-'));fs.mkdirSync(directory,{recursive:true});
 const pgDump=process.env.PG_DUMP_PATH||'C:/Program Files/PostgreSQL/18/bin/pg_dump.exe';
 try {
  const companies=(await pool.query('SELECT db_name FROM companies')).rows;
  const names=[config.database,...new Set(companies.map(row=>row.db_name))];
  for(const name of names){
   if(!/^[a-zA-Z0-9_]+$/.test(name))throw Error('Unexpected database name');
   const result=spawnSync(pgDump,['--host',config.host,'--port',String(config.port),'--username',config.user,'--format=custom','--file',path.join(directory,name+'.dump'),name],{env:{...process.env,PGPASSWORD:config.password},windowsHide:true,encoding:'utf8'});
   if(result.status!==0)throw Error('Database backup failed; no migrations were started');
  }
  console.log(`Backed up ${names.length} local databases before schema changes`);
  // Apply only after every backup succeeded. No historical destructive seed files are used.
  const schema=path.join(__dirname,'../backend/dist/sql/master');
  for(const file of fs.readdirSync(schema).filter(file=>file.endsWith('.sql')).sort())await pool.query(fs.readFileSync(path.join(schema,file),'utf8'));
  for(const {db_name} of companies){const tenant=new Pool({...config,database:db_name});try{await migrateTenant(tenant);}finally{await tenant.end();}}
  console.log(`Applied additive master/tenant migrations to ${companies.length} workspaces. Existing data retained.`);
  console.log('Backup directory: '+directory);
 }finally{await pool.end();}
}
main().catch(error=>{console.error('LOCAL MIGRATION FAILED:',error.message);process.exitCode=1;});
