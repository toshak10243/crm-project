const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const puppeteer=require('../backend/node_modules/puppeteer-core');
(async()=>{
 const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../.tmp-review/fixture.json'),'utf8'));
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://localhost:5174/login');await page.evaluate(data=>localStorage.setItem('crm-auth',JSON.stringify({state:{user:data.owner,accessToken:data.ownerToken,refreshToken:data.refreshToken,isSuperAdmin:false},version:0})),fixture);
  const directory=path.join(__dirname,'../.tmp-review/profile');fs.mkdirSync(directory,{recursive:true});
  for(const width of [1440,390]){
   await page.setViewport({width,height:1000});await page.goto('http://localhost:5174/profile');await page.waitForSelector('#profile-name');
   assert.equal(await page.$eval('#profile-name',input=>input.value),'Review Admin');
   assert(await page.evaluate(()=>document.body.innerText.includes('Northstar Workspace')&&document.body.innerText.includes('Read only')&&document.body.innerText.includes('owner@example.test')));
   assert.equal(await page.$$eval('input[type="email"]',inputs=>inputs.length),0);
   const name=await page.$('#profile-name');await name.click();await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');await name.type('Updated Review Admin');
   await page.waitForFunction(()=>document.body.innerText.includes('Unsaved changes'));
   const discard=await page.evaluateHandle(()=>Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Discard changes')));await discard.asElement().click();
   await page.waitForFunction(()=>document.querySelector('#profile-name').value==='Review Admin');
   if(width===1440){
    const targetPhone=(await page.$eval('#profile-phone',input=>input.value))==='+918888888888'?'+917777777777':'+918888888888';
    const phone=await page.$('#profile-phone');await phone.click();await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');await phone.type(targetPhone);
    const save=await page.evaluateHandle(()=>Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Save changes')));await save.asElement().click();
    await page.waitForFunction(()=>document.body.innerText.includes('Your profile has been updated.'));
    const persisted=await (await fetch(fixture.base+'/profile',{headers:{Authorization:'Bearer '+fixture.ownerToken}})).json();assert.equal(persisted.data.phone,targetPhone);
   }
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'Profile overflows viewport');
   await page.evaluate(()=>document.querySelectorAll('*').forEach(element=>{if(element.scrollTop)element.scrollTop=0;}));
   await page.screenshot({path:path.join(directory,'profile-'+width+'.png'),fullPage:true});
  }
  assert.deepEqual(errors,[]);console.log('PASS: profile API details render, protected fields remain read-only, editable draft/discard work, desktop/mobile fit without page errors');
 }finally{await browser.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1});
