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
 const agent=(await tenant.query("INSERT INTO users(name,email,password_hash,role,must_change_password) VALUES('Review Agent','agent@example.test',$1,'sales_executive',false) RETURNING id",[hash])).rows[0].id;
 const manager=(await tenant.query("INSERT INTO users(name,email,password_hash,role,must_change_password) VALUES('Team Manager','manager@example.test',$1,'manager',false) RETURNING id",[hash])).rows[0].id;
 const outsider=(await tenant.query("INSERT INTO users(name,email,password_hash,role,must_change_password) VALUES('Other Manager','outsider@example.test',$1,'manager',false) RETURNING id",[hash])).rows[0].id;
 await tenant.query('UPDATE users SET manager_id=$1 WHERE id=$2',[manager,agent]);
 const platform=(await master.query("INSERT INTO super_admins(name,email,password_hash) VALUES('Review Platform','platform@example.test',$1) RETURNING id",[hash])).rows[0].id;
 await master.query("INSERT INTO companies(name,slug,admin_name,admin_email,db_name,plan) VALUES('Northstar Workspace','review','Review Admin','owner@example.test',$1,'active'),('Other Workspace','other','Other Admin','other@example.test',$2,'active')",[names[1],names[2]]);
 const company={companyName:'Northstar Business Solutions',brandName:'Northstar CRM',email:'billing@example.test',phone:'+91 90000 00000',addressLine1:'42 Business Avenue',city:'Jaipur',state:'Rajasthan',pincode:'302001',country:'India',gstin:'08ABCDE1234F1Z5',bankName:'Example Bank',accountHolderName:'Northstar Business Solutions',accountNumber:'000000000000',ifscCode:'TEST0000000'};
 await tenant.query("INSERT INTO settings(key,value) VALUES('about_company',$1::jsonb)",[JSON.stringify(company)]);
 const leads=(await tenant.query("INSERT INTO leads(name,first_name,phone,email,assigned_to,remark) VALUES('Owner Lead','Owner','+919000000001','buyer@example.test',$1,'Awaiting quotation'),('Agent Lead','Agent','+919000000002','lead@example.test',$2,'Follow up tomorrow') RETURNING id",[owner,agent])).rows;
 await other.query("INSERT INTO users(id,name,email,password_hash,role,must_change_password) VALUES($1,'Other Owner','owner@example.test',$2,'admin',false)",[owner,hash]);
 const otherLead=(await other.query("INSERT INTO leads(name) VALUES('Cross tenant secret') RETURNING id")).rows[0].id;
 process.env.JWT_ACCESS_SECRET=accessSecret;
 const finance=new FinanceService({getMasterPool:()=>master},{getPool:()=>tenant});
 const invoice=await finance.createInvoice(tenant,owner,{title:'Consulting and implementation',client_name:'Example Customer Pvt Ltd',client_email:'buyer@example.test',client_address:'8 Market Road, New Delhi',client_gstin:'07ABCDE1234F1Z5',place_of_supply:'Delhi',gst_type:'igst',items:[{name:'CRM implementation',description:'Workspace setup and training',hsn:'998314',qty:1,rate:12000,tax_pct:18},{name:'Support subscription',description:'Monthly support',hsn:'998314',qty:2,rate:1500,tax_pct:18}],discount_amount:500});
 const quote=await finance.createQuotation(tenant,owner,{client_name:'Example Customer Pvt Ltd',title:'Business software proposal',client_address:'8 Market Road, New Delhi',gst_type:'igst',place_of_supply:'Delhi',items:[{name:'CRM implementation',hsn:'998314',qty:1,rate:12000,tax_pct:18}],status:'sent',terms:'Payment: 50% on confirmation. Balance on delivery.'});
 const port=3207;const log=fs.openSync(path.join(folder,'api.log'),'w');
 server=spawn(process.execPath,['dist/main.js'],{cwd:path.join(__dirname,'../backend'),env:{...process.env,MASTER_DB_NAME:names[0],JWT_ACCESS_SECRET:accessSecret,JWT_REFRESH_SECRET:refreshSecret,INTEGRATION_ENCRYPTION_KEY:crypto.randomBytes(32).toString('hex'),PORT:String(port),FRONTEND_URL:'http://localhost:5174',BACKEND_URL:`http://localhost:${port}`,NODE_ENV:'development',SMTP_USER:'',SMTP_PASS:''},stdio:['ignore',log,log],windowsHide:true});
 const base=`http://localhost:${port}/api`;let ready=false;
 for(let index=0;index<120;index++){try{if((await fetch(base+'/health/live')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
 if(!ready)throw Error('API failed to start: '+fs.readFileSync(path.join(folder,'api.log'),'utf8').slice(-3500));
 async function request(url,token,options={}){const response=await fetch(base+url,{...options,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} : {}),...options.headers}});const raw=await response.text();let data;try{data=JSON.parse(raw);}catch{data={message:raw.slice(0,150)};}return {response,data};}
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
 assert.equal((await request('/finance/invoices',agentToken)).response.status,200);
 const report=await request('/work-report/data?managerId='+owner,agentToken);assert.equal(report.response.status,403,JSON.stringify(report.data));
 const update=await request('/leads/'+leads[1].id,agentToken,{method:'PATCH',body:JSON.stringify({remark:'Updated safely'})});assert.equal(update.response.status,200,JSON.stringify(update.data));
 assert.equal((await tenant.query('SELECT assigned_to FROM leads WHERE id=$1',[leads[1].id])).rows[0].assigned_to,agent);

 const managerLogin=await request('/auth/unified-login',null,{method:'POST',body:JSON.stringify({identifier:'manager@example.test',password:testPassword,slug:'review'})});assert.equal(managerLogin.response.status,200);const managerToken=managerLogin.data.data.accessToken;
 const outsiderLogin=await request('/auth/unified-login',null,{method:'POST',body:JSON.stringify({identifier:'outsider@example.test',password:testPassword,slug:'review'})});const outsiderToken=outsiderLogin.data.data.accessToken;
 assert.equal((await request('/leads/'+leads[1].id,managerToken)).response.status,200);
 assert.equal((await request('/leads/'+leads[1].id,outsiderToken)).response.status,403);
 const teamList=await request('/leads',managerToken);assert.equal(teamList.response.status,200);assert(teamList.data.data.records.some(row=>row.id===leads[1].id));assert(!teamList.data.data.records.some(row=>row.id===leads[0].id));
 assert.equal((await request('/leads/'+leads[1].id,managerToken,{method:'PATCH',body:JSON.stringify({assigned_to:outsider})})).response.status,403);
 assert.equal((await request('/leads/'+leads[1].id,managerToken,{method:'PATCH',body:JSON.stringify({assigned_to:manager})})).response.status,200);
 assert.equal((await request('/leads/'+leads[1].id,ownerToken,{method:'PATCH',body:JSON.stringify({assigned_to:agent})})).response.status,200);
 assert.equal((await request('/leads/bulk',managerToken,{method:'POST',body:JSON.stringify({lead_ids:[leads[1].id],action:'assign',assigned_to:manager})})).response.status,200);
 assert.equal((await request('/leads/bulk',managerToken,{method:'POST',body:JSON.stringify({lead_ids:[leads[0].id,leads[1].id],action:'assign',assigned_to:agent})})).response.status,403);
 assert.equal((await tenant.query('SELECT assigned_to FROM leads WHERE id=$1',[leads[1].id])).rows[0].assigned_to,manager);
 await request('/leads/'+leads[1].id,ownerToken,{method:'PATCH',body:JSON.stringify({assigned_to:agent})});
 assert.equal((await request('/work-report/data',managerToken)).response.status,200);
 assert.equal((await request('/settings',managerToken)).response.status,403);
 assert.equal((await request('/integrations',managerToken)).response.status,403);
 for(const oldPath of ['/ivr/calls','/wadaddy/contacts'])assert.equal((await request(oldPath,ownerToken)).response.status,404);
 const salesQuote=await request('/finance/quotations',agentToken,{method:'POST',body:JSON.stringify({lead_id:leads[1].id,title:'Team proposal',client_name:'Team Buyer',items:[{name:'Service',qty:1,rate:100,tax_pct:0}]})});assert(salesQuote.response.ok,JSON.stringify(salesQuote.data));const salesQuoteId=salesQuote.data.data.id;
 assert.equal((await request('/finance/quotations/'+salesQuoteId,managerToken)).response.status,200);
 assert.equal((await request('/finance/quotations/'+salesQuoteId,outsiderToken)).response.status,403);
 assert.equal((await request('/finance/quotations/'+quote.id,agentToken)).response.status,403);
 const scopedQuotes=await request('/finance/quotations',agentToken);assert.equal(scopedQuotes.response.status,200,JSON.stringify(scopedQuotes.data));assert.equal(Number(scopedQuotes.data.data.metrics.total_quotes),1);
 const scopedInvoices=await request('/finance/invoices',agentToken);assert.equal(scopedInvoices.response.status,200,JSON.stringify(scopedInvoices.data));assert.equal(Number(scopedInvoices.data.data.metrics.total_invoices),0);
 assert.equal((await request('/finance/quotations/'+salesQuoteId+'/assign',managerToken,{method:'PATCH',body:JSON.stringify({assigned_to:outsider})})).response.status,403);
 assert.equal((await request('/finance/quotations/'+salesQuoteId+'/assign',managerToken,{method:'PATCH',body:JSON.stringify({assigned_to:manager})})).response.status,200);
 assert.equal((await request('/finance/quotations/'+salesQuoteId,agentToken)).response.status,403);
 assert.equal((await request('/finance/quotations/'+salesQuoteId+'/assign',ownerToken,{method:'PATCH',body:JSON.stringify({assigned_to:agent})})).response.status,200);
 const salesInvoice=await request('/finance/invoices',agentToken,{method:'POST',body:JSON.stringify({lead_id:leads[1].id,title:'Team invoice',client_name:'Invoice Buyer',items:[{name:'Service',qty:1,rate:50,tax_pct:0}]})});assert(salesInvoice.response.ok,JSON.stringify(salesInvoice.data));
 assert.equal((await request('/finance/invoices/'+salesInvoice.data.data.id,managerToken)).response.status,200);
 assert.equal((await request('/finance/invoices/'+salesInvoice.data.data.id,outsiderToken)).response.status,403);
 // Lock the requested finance visibility matrix for both document kinds.
 for(const [kind,teamDocument] of [['quotations',salesQuote.data.data],['invoices',salesInvoice.data.data]]){
  const own=await request('/finance/'+kind,managerToken,{method:'POST',body:JSON.stringify({title:'Manager own document',client_name:'Manager own buyer',items:[{name:'Service',qty:1,rate:10,tax_pct:0}]})});assert(own.response.ok,JSON.stringify(own.data));
  const foreign=await request('/finance/'+kind,outsiderToken,{method:'POST',body:JSON.stringify({title:'Other manager document',client_name:'Other manager buyer',items:[{name:'Service',qty:1,rate:20,tax_pct:0}]})});assert(foreign.response.ok,JSON.stringify(foreign.data));
  const listKey=kind;
  for(const [token,visible,hidden] of [[ownerToken,[own.data.data.id,teamDocument.id,foreign.data.data.id],[]],[managerToken,[own.data.data.id,teamDocument.id],[foreign.data.data.id]],[agentToken,[teamDocument.id],[own.data.data.id,foreign.data.data.id]]]){
   const list=await request('/finance/'+kind+'?actorId='+outsider+'&managerId='+outsider,token);assert.equal(list.response.status,200);const ids=list.data.data[listKey].map(row=>row.id);
   for(const id of visible)assert(ids.includes(id),'Expected assigned document in '+kind);
   for(const id of hidden){assert(!ids.includes(id),'Foreign document leaked in '+kind);assert.equal((await request('/finance/'+kind+'/'+id,token)).response.status,403);}
   const metric=kind==='quotations'?'total_quotes':'total_invoices';assert.equal(Number(list.data.data.metrics[metric]),ids.length);
  }
 }
 console.log('PASS: both finance modules enforce Admin all, Manager own plus direct team, Sales own; lists, counts, direct URLs and spoofed scope filters checked');
 assert.equal((await request('/users/'+agent,ownerToken,{method:'PATCH',body:JSON.stringify({managerId:outsider})})).response.status,200);
 assert.equal((await request('/leads/'+leads[1].id,managerToken)).response.status,403);
 assert.equal((await request('/leads/'+leads[1].id,outsiderToken)).response.status,200);
 for(const [kind,id] of [['quotations',salesQuoteId],['invoices',salesInvoice.data.data.id]]){assert.equal((await request('/finance/'+kind+'/'+id,managerToken)).response.status,403);assert.equal((await request('/finance/'+kind+'/'+id,outsiderToken)).response.status,200);assert.equal((await request('/finance/'+kind+'/'+id,agentToken)).response.status,200);}
 assert.equal((await request('/users/'+agent,ownerToken,{method:'PATCH',body:JSON.stringify({managerId:'bad-id'})})).response.status,400);
 assert.equal((await request('/users/'+agent,ownerToken,{method:'PATCH',body:JSON.stringify({managerId:manager})})).response.status,200);
 const profile=await request('/profile',agentToken);assert.equal(profile.response.status,200);assert.equal(profile.data.data.email,'agent@example.test');
 assert.equal(profile.data.data.role_label,'Sales');assert.equal(profile.data.data.manager_name,'Team Manager');assert.equal(profile.data.data.company_name,'Northstar Workspace');assert.equal(profile.data.data.company_slug,'review');assert(profile.data.data.created_at);
 for(const key of ['password_hash','session_version','must_change_password'])assert(!Object.hasOwn(profile.data.data,key),'Profile exposed '+key);
 for(const forbidden of [{email:'changed@example.test'},{username:'changed'},{role:'admin'},{manager_id:owner},{branch_id:owner}])assert.equal((await request('/profile',agentToken,{method:'PATCH',body:JSON.stringify({name:'Sales Profile',phone:'',avatar_url:'',...forbidden})})).response.status,400);
 assert.equal((await request('/profile',agentToken,{method:'PATCH',body:JSON.stringify({name:'Sales Profile',phone:'invalid-phone',avatar_url:''})})).response.status,400);
 assert.equal((await request('/profile',agentToken,{method:'PATCH',body:JSON.stringify({name:'Sales Profile',phone:'',avatar_url:'data:image/svg+xml;base64,PHN2Zz4='})})).response.status,400);
 assert.equal((await request('/profile',ownerToken,{method:'PATCH',body:JSON.stringify({name:'Review Admin',phone:'+919999999999',avatar_url:''})})).response.status,200);
 assert.equal((await request('/profile',agentToken,{method:'PATCH',body:JSON.stringify({name:'Sales Profile',phone:'+919999999999',avatar_url:''})})).response.status,409);
 console.log('PASS: profile includes own workspace/team/account metadata, excludes secrets and rejects protected-field edits, invalid phones/photos and duplicate phones');

 assert.equal((await request('/profile',agentToken,{method:'PATCH',body:JSON.stringify({name:'Sales Profile',phone:'9000000002',avatar_url:'',role:'admin'})})).response.status,400);
 assert.equal((await request('/profile',agentToken,{method:'PATCH',body:JSON.stringify({name:'Sales Profile',phone:'9000000002',avatar_url:''})})).response.status,200);
 for(const token of [agentToken,managerToken])assert.equal((await request('/profile',token,{method:'PATCH',body:JSON.stringify({name:'Profile Owner',phone:'',avatar_url:''})})).response.status,200);
 const inbox=await request('/notifications',agentToken);assert.equal(inbox.response.status,200);assert(inbox.data.data.unread>0);const notice=inbox.data.data.records[0];
 await request('/notifications/'+notice.id+'/read',outsiderToken,{method:'PATCH'});assert.equal((await tenant.query('SELECT read_at FROM crm_notifications WHERE id=$1',[notice.id])).rows[0].read_at,null);
 await request('/notifications/'+notice.id+'/read',agentToken,{method:'PATCH'});assert((await tenant.query('SELECT read_at FROM crm_notifications WHERE id=$1',[notice.id])).rows[0].read_at);
 console.log('PASS: team hierarchy, cross-team denials, admin direct assignment, scoped documents/metrics, manager reassignment, profile and notification ownership; retired APIs return 404');

 assert.equal((await request('/users/'+owner,ownerToken,{method:'DELETE'})).response.status,403);
 const customRole={id:'custom_readonly',label:'Document viewer',scope:'own',permissions:['invoices.view']};
 assert.equal((await request('/roles',ownerToken,{method:'POST',body:JSON.stringify(customRole)})).response.status,201);
 assert.equal((await request('/roles/manager',ownerToken,{method:'PATCH',body:JSON.stringify({...customRole,label:'Tampered default'})})).response.status,400);
 assert.equal((await request('/roles/sales_executive',ownerToken,{method:'DELETE'})).response.status,400);
 const customUser=await request('/users',ownerToken,{method:'POST',body:JSON.stringify({name:'Viewer',email:'viewer@example.test',role:customRole.id,password:testPassword})});assert.equal(customUser.response.status,201,JSON.stringify(customUser.data));
 assert.equal((await tenant.query('SELECT status FROM account_mail_outbox WHERE user_id=$1',[customUser.data.data.id])).rows[0].status,'pending');
 await tenant.query('UPDATE users SET must_change_password=false WHERE id=$1',[customUser.data.data.id]);
 const viewerLogin=await request('/auth/unified-login',null,{method:'POST',body:JSON.stringify({identifier:'viewer@example.test',password:testPassword,slug:'review'})});assert.equal(viewerLogin.response.status,200);const viewerToken=viewerLogin.data.data.accessToken;assert.deepEqual(viewerLogin.data.data.user.permissions,['invoices.view']);
 assert.equal((await request('/leads',viewerToken)).response.status,403);
 assert.equal((await request('/finance/invoices',viewerToken)).response.status,200);
 assert.equal((await request('/finance/invoices',viewerToken,{method:'POST',body:'{}'})).response.status,403);
 assert.equal((await request('/roles',viewerToken)).response.status,403);
 assert.equal((await request('/roles/'+customRole.id,ownerToken,{method:'DELETE'})).response.status,409);
 assert.equal((await request('/roles/'+customRole.id,ownerToken,{method:'PATCH',body:JSON.stringify({...customRole,permissions:['leads.view']})})).response.status,200);
 assert.equal((await request('/leads',viewerToken)).response.status,200);
 assert.equal((await request('/finance/invoices',viewerToken)).response.status,403);
 console.log('PASS: fixed default roles, custom permission grants/revocation, role-in-use protection and durable encrypted onboarding queue');
 // Same user UUID/email in two databases must still produce isolated sessions.
 assert.equal((await request('/auth/unified-login',null,{method:'POST',body:JSON.stringify({identifier:'owner@example.test',password:testPassword})})).response.status,400);
 const otherLogin=await request('/auth/unified-login',null,{method:'POST',body:JSON.stringify({identifier:'owner@example.test',password:testPassword,slug:'other'})});
 assert.equal(otherLogin.response.status,200,JSON.stringify(otherLogin.data));const otherToken=otherLogin.data.data.accessToken;
 assert.equal(jwt.decode(otherToken).dbName,names[2]);assert.equal(jwt.decode(ownerToken).dbName,names[1]);
 await other.query("INSERT INTO settings(key,value) VALUES('about_company',$1::jsonb)",[JSON.stringify({...company,companyName:'Other Company',logoUrl:'data:image/png;base64,b3RoZXI='})]);
 const otherFinance=new FinanceService({getMasterPool:()=>master},{getPool:()=>other});
 const otherInvoice=await otherFinance.createInvoice(other,owner,{title:'Other company document',client_name:'Other buyer',items:[{name:'Other service',qty:1,rate:20,tax_pct:0}]});
 const otherQuote=await otherFinance.createQuotation(other,owner,{title:'Other company document',client_name:'Other buyer',items:[{name:'Other service',qty:1,rate:20,tax_pct:0}]});
 for(const [token,ownLead,foreignLead] of [[ownerToken,leads[0].id,otherLead],[otherToken,otherLead,leads[0].id]]){
  const list=await request('/leads',token,{headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'x-tenant-slug':token===ownerToken?'other':'review'}});
  assert.equal(list.response.status,200);assert(list.data.data.records.some(row=>row.id===ownLead));assert(!list.data.data.records.some(row=>row.id===foreignLead));
  assert.equal((await request('/leads/'+foreignLead,token,{method:'PATCH',body:JSON.stringify({remark:'Cross-company write'})})).response.ok,false);
 }
 for(const [kind,a,b] of [['invoices',invoice,otherInvoice],['quotations',quote,otherQuote]]){
  assert.equal((await request('/finance/'+kind+'/'+b.id,ownerToken)).response.status,403);
  assert.equal((await request('/finance/'+kind+'/'+a.id,otherToken)).response.status,403);
  const publicOther=await request('/finance/'+kind+'/public/'+b.public_token);assert.equal(publicOther.response.status,200);assert.equal(publicOther.data.data.company.companyName,'Other Company');
 }
 assert.equal((await request('/settings/about-company',otherToken)).data.data.companyName,'Other Company');
 const otherProfile=await request('/profile',otherToken);assert.equal(otherProfile.data.data.company_slug,'other');assert.equal(otherProfile.data.data.name,'Other Owner');assert.equal(otherProfile.data.data.company_name,'Other Workspace');
 assert.equal((await request('/settings/about-company',ownerToken)).data.data.companyName,company.companyName);
 const otherIntegrations=await request('/integrations',otherToken);assert.equal(otherIntegrations.response.status,200);assert(!JSON.stringify(otherIntegrations.data).includes('123'));
 assert.equal((await request('/notifications',otherToken)).data.data.records.some(row=>row.id===notice.id),false);
 await request('/notifications/'+notice.id+'/read',otherToken,{method:'PATCH'});
 const mismatch=jwt.sign({sub:owner,role:'admin',dbName:names[1],companySlug:'other',type:'access',version:0},accessSecret,{expiresIn:'15m'});
 assert.equal((await request('/leads',mismatch)).response.status,401);
 assert.equal((await request('/finance/invoices/'+invoice.id+'/email',otherToken,{method:'POST',body:'{}'})).response.status,403);
 assert.equal((await request('/finance/quotations/'+quote.id+'/email',agentToken,{method:'POST',body:'{}'})).response.status,403);
 const shareA=await request('/finance/invoices/'+invoice.id+'/email',ownerToken,{method:'POST',body:'{}'});assert.equal(shareA.response.status,201);assert.equal(shareA.data.data.status,'pending');
 const shareB=await request('/finance/invoices/'+invoice.id+'/email',ownerToken,{method:'POST',body:'{}'});assert.equal(shareA.data.data.id,shareB.data.data.id);
 console.log('PASS: two-company actual logins with matching user IDs/emails, header spoof rejection, bidirectional lead/document isolation, seller/logo settings, integration and inbox separation');
 const publicInvoice=await request('/finance/invoices/public/'+invoice.public_token);assert.equal(publicInvoice.response.status,200);assert.equal(publicInvoice.data.data.company.companyName,company.companyName);
 const publicQuote=await request('/finance/quotations/public/'+quote.public_token);assert.equal(publicQuote.response.status,200);
 await master.query("UPDATE companies SET is_active=false WHERE slug='review'");assert.equal((await request('/leads',ownerToken)).response.status,401);assert.equal((await request('/auth/refresh',null,{method:'POST',body:JSON.stringify({refreshToken:ownerRefresh})})).response.status,401);
 await master.query("UPDATE companies SET is_active=true WHERE slug='review'");
 await master.query("UPDATE companies SET plan='expired' WHERE slug='review'");
 assert.equal((await request('/auth/unified-login',null,{method:'POST',body:JSON.stringify({identifier:'owner@example.test',password:testPassword,slug:'review'})})).response.status,401);
 await master.query("UPDATE companies SET plan='active' WHERE slug='review'");
 // Fail the replacement insert after token deletion: transaction must restore the old token.
 await tenant.query("CREATE FUNCTION review_fail_refresh() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Simulated storage failure'; END $$; CREATE TRIGGER review_fail_refresh BEFORE INSERT ON user_tokens FOR EACH ROW EXECUTE FUNCTION review_fail_refresh()");
 assert.equal((await request('/auth/refresh',null,{method:'POST',body:JSON.stringify({refreshToken:ownerRefresh})})).response.status,503);
 assert.equal((await tenant.query('SELECT COUNT(*)::int AS count FROM user_tokens WHERE token_hash=$1',[crypto.createHash('sha256').update(ownerRefresh).digest('hex')])).rows[0].count,1);
 await tenant.query('DROP TRIGGER review_fail_refresh ON user_tokens; DROP FUNCTION review_fail_refresh()');
 const platformLogin=await request('/super-admin/auth/login',null,{method:'POST',body:JSON.stringify({identifier:'platform@example.test',password:testPassword})});
 assert.equal(platformLogin.response.status,200,JSON.stringify(platformLogin.data));const platformRefresh=platformLogin.data.data.refreshToken;
 await master.query("CREATE FUNCTION review_fail_refresh() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Simulated storage failure'; END $$; CREATE TRIGGER review_fail_refresh BEFORE INSERT ON super_admin_tokens FOR EACH ROW EXECUTE FUNCTION review_fail_refresh()");
 assert.equal((await request('/super-admin/auth/refresh',null,{method:'POST',body:JSON.stringify({refreshToken:platformRefresh})})).response.status,503);
 await master.query('DROP TRIGGER review_fail_refresh ON super_admin_tokens; DROP FUNCTION review_fail_refresh()');
 assert.equal((await request('/super-admin/auth/refresh',null,{method:'POST',body:JSON.stringify({refreshToken:platformRefresh})})).response.status,200);
 console.log('PASS: tenant and platform refresh storage failures return 503, rollback token consumption and allow retry');
 const refreshed=await request('/auth/refresh',null,{method:'POST',body:JSON.stringify({refreshToken:ownerRefresh})});assert.equal(refreshed.response.status,200);ownerToken=refreshed.data.data.accessToken;
 assert.equal((await request('/auth/refresh',null,{method:'POST',body:JSON.stringify({refreshToken:ownerRefresh})})).response.status,401);
 fs.writeFileSync(path.join(folder,'fixture.json'),JSON.stringify({base,owner:{id:owner,name:'Review Admin',email:'owner@example.test',role:'admin',companySlug:'review'},ownerToken,refreshToken:refreshed.data.data.refreshToken,agent:{id:agent,name:'Review Agent',email:'agent@example.test',role:'sales_executive',companySlug:'review'},agentToken,invoice:invoice.public_token,quote:quote.public_token,testPassword}));
 console.log('PASS: actual login, master dashboards, scoped dashboard/report, lead editing, role denials, tenant isolation, public documents, company suspension and one-use refresh');
 if(process.argv.includes('--profile-ui')){const result=require('child_process').spawnSync(process.execPath,[path.join(__dirname,'check-profile-ui.cjs')],{cwd:path.join(__dirname,'..'),stdio:'inherit',windowsHide:true});if(result.status!==0)throw new Error('Profile browser verification failed');}
 if(process.argv.includes('--keep')){console.log('Review API available at http://localhost:3207; temporary test data only');await new Promise(resolve=>{const marker=path.join(folder,'stop-'+suffix);const timer=setInterval(()=>{if(fs.existsSync(marker)){fs.unlinkSync(marker);stop();}},250);const stop=()=>{clearInterval(timer);resolve();};process.once('SIGINT',stop);process.once('SIGTERM',stop);});}
}
main().catch(e=>{console.error('API SMOKE FAILED:',e.message);process.exitCode=1;}).finally(async()=>{await cleanup();console.log('Temporary API and test databases cleaned up');});
