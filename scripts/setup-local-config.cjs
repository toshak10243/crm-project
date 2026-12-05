const fs=require('fs');const path=require('path');const crypto=require('crypto');
const backend=path.join(__dirname,'../backend/.env');
let content=fs.existsSync(backend)?fs.readFileSync(backend,'utf8'):fs.readFileSync(path.join(__dirname,'../backend/.env.example'),'utf8');
function ensure(key,value){const regex=new RegExp('^'+key+'=(.*)$','m');const match=content.match(regex);if(!match||!match[1].trim())content=match?content.replace(regex,key+'='+value):content+'\n'+key+'='+value+'\n';}
ensure('INTEGRATION_ENCRYPTION_KEY',crypto.randomBytes(32).toString('hex'));ensure('BACKEND_URL','http://localhost:3001');ensure('FRONTEND_URL','http://localhost:5173');
fs.writeFileSync(backend,content);
const frontend=path.join(__dirname,'../frontend/.env');if(!fs.existsSync(frontend))fs.copyFileSync(path.join(__dirname,'../frontend/.env.example'),frontend);
console.log('Local integration encryption key and public URL defaults are configured. Existing secrets were preserved.');
