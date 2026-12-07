const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const puppeteer=require('../backend/node_modules/puppeteer-core');
(async()=>{
 const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../.tmp-review/fixture.json'),'utf8'));
 const response=await fetch(fixture.base+'/leads',{headers:{Authorization:'Bearer '+fixture.ownerToken}});assert(response.ok);const lead=(await response.json()).data.records.find(row=>row.name==='Owner Lead');assert(lead);
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 const page=await browser.newPage();
 try{
  const failures=[];page.on('console',message=>{if(message.type()==='error')console.log('Browser error: '+message.text().slice(0,250))});page.on('pageerror',error=>failures.push(error.message));
  await page.goto('http://localhost:5174/login');
  await page.evaluate(data=>localStorage.setItem('crm-auth',JSON.stringify({state:{user:data.owner,accessToken:data.ownerToken,refreshToken:data.refreshToken,isSuperAdmin:false},version:0})),fixture);
  const directory=path.join(__dirname,'../.tmp-review/finance-forms');fs.mkdirSync(directory,{recursive:true});
  for(const kind of ['quotations','invoices'])for(const width of [1440,390]){
   console.log('Checking '+kind+' at '+width);await page.setViewport({width,height:1000});await page.goto('http://localhost:5174/'+kind+'?leadId='+lead.id);
   await page.waitForFunction(name=>Array.from(document.querySelectorAll('input')).some(input=>input.value===name),{timeout:30000},lead.name);
   assert(await page.evaluate(email=>Array.from(document.querySelectorAll('input')).some(input=>input.value===email),lead.email));
   const client=await page.$('input[value="Owner Lead"]');assert(client);await client.click();await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');await client.press('Backspace');await client.type('Edited Buyer');
   await page.waitForFunction(()=>Array.from(document.querySelectorAll('input')).some(input=>input.value==='Edited Buyer'));
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'Form overflows viewport');
   await page.screenshot({path:path.join(directory,kind+'-'+width+'.png'),fullPage:true});
  }
  assert.deepEqual(failures,[]);console.log('PASS: lead-context quotation/invoice forms autofill name/email, remain editable and fit desktop/mobile viewports; no page errors');
 }catch(error){console.log('Failed route: '+page.url());throw error;}finally{await browser.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1});
