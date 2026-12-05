const {spawn,spawnSync}=require('child_process');const path=require('path');const fs=require('fs');
// Nest's Windows watch restart shells out to taskkill and can orphan the API.
// Build once and run the API directly; restart this command after backend edits.
const backendDirectory=path.join(__dirname,'../backend');
const build=spawnSync(process.execPath,[path.join(backendDirectory,'node_modules/@nestjs/cli/bin/nest.js'),'build'],{cwd:backendDirectory,stdio:'inherit',windowsHide:true});
if(build.status!==0)process.exit(build.status||1);
const projects=[{name:'backend',directory:'backend',entry:'dist/main.js',args:[]},{name:'frontend',directory:'frontend',entry:'node_modules/vite/bin/vite.js',args:['--host','127.0.0.1','--port','5173','--strictPort']}];
const children=[];let stopping=false;
function stop(){if(stopping)return;stopping=true;for(const child of children)if(!child.killed)child.kill();}
for(const project of projects){const cwd=path.join(__dirname,'..',project.directory);const entry=path.join(cwd,project.entry);if(!fs.existsSync(entry)){console.error(`Install dependencies in ${project.directory} first`);stop();process.exitCode=1;break;}const child=spawn(process.execPath,[entry,...project.args],{cwd,stdio:'inherit',windowsHide:true});children.push(child);child.on('exit',code=>{if(!stopping){console.error(`${project.name} exited (${code}); stopping this development session`);stop();process.exitCode=code||0;}});}
process.on('SIGINT',stop);process.on('SIGTERM',stop);
console.log('CRM: http://localhost:5173 | API: http://localhost:3001/api');
