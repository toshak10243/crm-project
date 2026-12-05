const fs=require('fs');const path=require('path');const crypto=require('crypto');const assert=require('assert/strict');const {spawn}=require('child_process');
const {Pool}=require('../backend/node_modules/pg');const bcrypt=require('../backend/node_modules/bcrypt');const jwt=require('../backend/node_modules/jsonwebtoken');
require('../backend/node_modules/dotenv').config({path:path.join(__dirname,'../backend/.env'),quiet:true});
const {migrateTenant}=require('../backend/dist/database/tenant-migrations');const {FinanceService}=require('../backend/dist/modules/finance/finance.service');
const folder=path.join(__dirname,'../.tmp-review');fs.mkdirSync(folder,{recursive:true});
const suffix=Date.now();const names=[`crm_client_validation_master_${suffix}`,`crm_client_validation_a_${suffix}`,`crm_client_validation_b_${suffix}`];
const config={host:process.env.MASTER_DB_HOST||'localhost',port:Number(process.env.MASTER_DB_PORT||5432),user:process.env.MASTER_DB_USER||'postgres',password:process.env.MASTER_DB_PASSWORD,connectionTimeoutMillis:5000};
const admin=new Pool({...config,database:process.env.MASTER_DB_NAME||'crm_master'});const pools=[];const created=[];let server;
const accessSecret=crypto.randomBytes(32).toString('hex');const refreshSecret=crypto.randomBytes(32).toString('hex');const testPassword='ReviewOnlyPassword@2026';
async function cleanup(){if(server&&!server.killed){server.kill();await new Promise(resolve=>server.once('exit',resolve));}for(const pool of pools)await pool.end();for(const name of created.reverse()){if(!/^crm_client_validation_[a-z]+_\d+$/.test(name))throw Error('Unsafe cleanup name');await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);}await admin.end();}
async function main(){
 for(const name of names){await admin.query(`CREATE DATABASE "${name}"`);created.push(name);pools.push(new Pool({...config,database:name}));}
 const [master,tenant,other]=pools;
 for(const file of fs.readdirSync(path.join(__dirname,'../backend/dist/sql/master')).filter(f=>f.endsWith('.sql')).sort())await master.query(fs.readFileSync(path.join(__dirname,'../backend/dist/sql/master',file),'utf8'));
 await migrateTenant(tenant);await migrateTenant(other);
 const hash=await bcrypt.hash(testPassword,12);
 const owner=(await tenant.query("INSERT INTO users(name,email,password_hash,role,must_change_password) VALUES('Review Admin','owner@example.test',$1,'admin',false) RETURNING id",[hash])).rows[0].id;
 const agent=(await tenant.query("INSERT INTO users(name,email,password_hash,role,must_change_password) VALUES('Review Agent','agent@example.test',$1,'agent',false) RETURNING id",[hash])).rows[0].id;
 const platform=(await master.query("INSERT INTO super_admins(name,email,password_hash) VALUES('Review Platform','platform@example.test',$1) RETURNING id",[hash])).rows[0].id;
 await master.query("INSERT INTO companies(name,slug,admin_name,admin_email,db_name,plan) VALUES('Northstar Workspace','review','Review Admin','owner@example.test',$1,'active'),('Other Workspace','other','Other Admin','other@example.test',$2,'active')",[names[1],names[2]]);
 const company={companyName:'Northstar Business Solutions',brandName:'Northstar CRM',email:'billing@example.test',phone:'+91 90000 00000',addressLine1:'42 Business Avenue',city:'Jaipur',state:'Rajasthan',pincode:'302001',country:'India',gstin:'08ABCDE1234F1Z5',bankName:'Example Bank',accountHolderName:'Northstar Business Solutions',accountNumber:'000000000000',ifscCode:'TEST0000000'};
 await tenant.query("INSERT INTO settings(key,value) VALUES('about_company',$1::jsonb)",[JSON.stringify(company)]);
 const leads=(await tenant.query("INSERT INTO leads(name,first_name,phone,email,assigned_to,remark) VALUES('Owner Lead','Owner','+919000000001','buyer@example.test',$1,'Awaiting quotation'),('Agent Lead','Agent','+919000000002','lead@example.test',$2,'Follow up tomorrow') RETURNING id",[owner,agent])).rows;
 const otherLead=(await other.query("INSERT INTO leads(name) VALUES('Cross tenant secret') RETURNING id")).rows[0].id;
 process.env.JWT_ACCESS_SECRET=accessSecret;
 const finance=new FinanceService({getMasterPool:()=>master},{getPool:()=>tenant});
 const invoice=await finance.createInvoice(tenant,owner,{title:'Consulting and implementation',client_name:'Example Customer Pvt Ltd',client_email:'buyer@example.test',client_address:'8 Market Road, New Delhi',client_gstin:'07ABCDE1234F1Z5',place_of_supply:'Delhi',gst_type:'igst',items:[{name:'CRM implementation',description:'Workspace setup and training',hsn:'998314',qty:1,rate:12000,tax_pct:18},{name:'Support subscription',description:'Monthly support',hsn:'998314',qty:2,rate:1500,tax_pct:18}],discount_amount:500});
 const quote=await finance.createQuotation(tenant,owner,{client_name:'Example Customer Pvt Ltd',title:'Business software proposal',client_address:'8 Market Road, New Delhi',gst_type:'igst',place_of_supply:'Delhi',items:[{name:'CRM implementation',hsn:'998314',qty:1,rate:12000,tax_pct:18}],status:'sent',terms:'Payment: 50% on confirmation. Balance on delivery.'});
 const port=3207;const log=fs.openSync(path.join(folder,'api.log'),'w');
 server=spawn(process.execPath,['dist/main.js'],{cwd:path.join(__dirname,'../backend'),env:{...process.env,MASTER_DB_NAME:names[0],JWT_ACCESS_SECRET:accessSecret,JWT_REFRESH_SECRET:refreshSecret,INTEGRATION_ENCRYPTION_KEY:crypto.randomBytes(32).toString('hex'),PORT:String(port),FRONTEND_URL:'http://localhost:5174',BACKEND_URL:`http://localhost:${port}`,NODE_ENV:'development',SMTP_USER:'',SMTP_PASS:''},stdio:['ignore',log,log],windowsHide:true});
 const base=`http://localhost:${port}/api`;let ready=false;
 for(let index=0;index<40;index++){try{if((await fetch(base+'/health/live')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
 if(!ready)throw Error('API failed to start: '+fs.readFileSync(path.join(folder,'api.log'),'utf8').slice(-3500));
 async function request(url,token,options={}){const response=await fetch(base+url,{...options,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})}});const data=await response.json();return {response,data};}
 const login=await request('/auth/unified-login',null,{method:'POST',body:JSON.stringify({identifier:'owner@example.test',password:testPassword,slug:'review'})});assert.equal(login.response.status,200,JSON.stringify(login.data));
 let ownerToken=login.data.data.accessToken;const ownerRefresh=login.data.data.refreshToken;
 const agentToken=jwt.sign({sub:agent,role:'admin',dbName:names[1],companySlug:'review',type:'access',version:0},accessSecret,{expiresIn:'15m'});
 const platformToken=jwt.sign({sub:platform,type:'super_admin',version:0},accessSecret,{expiresIn:'15m'});
 assert.equal((await request('/settings/all',ownerToken)).response.status,200);
 assert.equal((await request('/integrations',ownerToken)).response.status,200);
 const metaConfig={enabled:true,config:{phoneNumberId:'123',businessAccountId:'456',apiVersion:'v25.0',accessToken:'test-only-access',appSecret:'test-only-app-secret',verifyToken:'test-only-verification'}};
 assert.equal((await request('/integrations/meta',ownerToken,{method:'PATCH',body:JSON.stringify(metaConfig)})).response.status,200);
 const configs=await request('/integrations',ownerToken);assert.equal(configs.data.data.find(item=>item.type==='meta').config.appSecret,'');
 assert.equal((await request('/webhooks/whatsapp/review?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=challenge')).response.status,403);
 const verification=await fetch(base+'/webhooks/whatsapp/review?hub.mode=subscribe&hub.verify_token=test-only-verification&hub.challenge=challenge');assert.equal(await verification.text(),'challenge');
 const inbound={entry:[{changes:[{value:{metadata:{phone_number_id:'123'},contacts:[{profile:{name:'Webhook customer'}}],messages:[{from:'919000000003',id:'test-provider-message',text:{body:'A test inbound message'}}]}}]}]};
 const raw=JSON.stringify(inbound);const signature='sha256='+crypto.createHmac('sha256','test-only-app-secret').update(raw).digest('hex');
 assert.equal((await fetch(base+'/webhooks/whatsapp/review',{method:'POST',headers:{'Content-Type':'application/json','x-hub-signature-256':'sha256=invalid'},body:raw})).status,403);
 for(let retry=0;retry<2;retry++)assert.equal((await fetch(base+'/webhooks/whatsapp/review',{method:'POST',headers:{'Content-Type':'application/json','x-hub-signature-256':signature},body:raw})).status,200);
 assert.equal((await tenant.query("SELECT COUNT(*)::int AS count FROM wa_messages WHERE provider_message_id='test-provider-message'")).rows[0].count,1);
 for(const url of ['/super-admin/dashboard','/super-admin/security','/super-admin/invoices','/super-admin/system-settings']){const result=await request(url,platformToken);assert.equal(result.response.status,200,url+': '+JSON.stringify(result.data));}
 assert.equal((await request('/leads/dashboard-metrics',agentToken)).response.status,200);
 assert.equal((await request('/leads/'+leads[0].id,agentToken)).response.status,403);
 assert.equal((await request('/leads/'+leads[1].id,agentToken)).response.status,200);
 assert.equal((await request('/leads/'+otherLead,ownerToken)).response.status,400);
 assert.equal((await request('/integrations',agentToken)).response.status,403);
 assert.equal((await request('/finance/invoices',agentToken)).response.status,403);
 const report=await request('/work-report/data?managerId='+owner,agentToken);assert.equal(report.response.status,200,JSON.stringify(report.data));
 const update=await request('/leads/'+leads[1].id,agentToken,{method:'PATCH',body:JSON.stringify({remark:'Updated safely',assigned_to:owner})});assert.equal(update.response.status,200,JSON.stringify(update.data));
 assert.equal((await tenant.query('SELECT assigned_to FROM leads WHERE id=$1',[leads[1].id])).rows[0].assigned_to,agent);
 const publicInvoice=await request('/finance/invoices/public/'+invoice.public_token);assert.equal(publicInvoice.response.status,200);assert.equal(publicInvoice.data.data.company.companyName,company.companyName);
 const publicQuote=await request('/finance/quotations/public/'+quote.public_token);assert.equal(publicQuote.response.status,200);
 await master.query("UPDATE companies SET is_active=false WHERE slug='review'");assert.equal((await request('/leads',ownerToken)).response.status,401);assert.equal((await request('/auth/refresh',null,{method:'POST',body:JSON.stringify({refreshToken:ownerRefresh})})).response.status,401);
 await master.query("UPDATE companies SET is_active=true WHERE slug='review'");
 await master.query("UPDATE companies SET plan='expired' WHERE slug='review'");
 assert.equal((await request('/auth/unified-login',null,{method:'POST',body:JSON.stringify({identifier:'owner@example.test',password:testPassword,slug:'review'})})).response.status,401);
 await master.query("UPDATE companies SET plan='active' WHERE slug='review'");
 const refreshed=await request('/auth/refresh',null,{method:'POST',body:JSON.stringify({refreshToken:ownerRefresh})});assert.equal(refreshed.response.status,200);ownerToken=refreshed.data.data.accessToken;
 assert.equal((await request('/auth/refresh',null,{method:'POST',body:JSON.stringify({refreshToken:ownerRefresh})})).response.status,401);
 fs.writeFileSync(path.join(folder,'fixture.json'),JSON.stringify({base,owner:{id:owner,name:'Review Admin',email:'owner@example.test',role:'admin',companySlug:'review'},ownerToken,refreshToken:refreshed.data.data.refreshToken,agent:{id:agent,name:'Review Agent',email:'agent@example.test',role:'agent',companySlug:'review'},agentToken,invoice:invoice.public_token,quote:quote.public_token,testPassword}));
 console.log('PASS: actual login, master dashboards, scoped dashboard/report, lead editing, role denials, tenant isolation, public documents, company suspension and one-use refresh');
 if(process.argv.includes('--keep')){console.log('Review API available at http://localhost:3207; temporary test data only');await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});}
}
main().catch(e=>{console.error('API SMOKE FAILED:',e.message);process.exitCode=1;}).finally(async()=>{await cleanup();console.log('Temporary API and test databases cleaned up');});
