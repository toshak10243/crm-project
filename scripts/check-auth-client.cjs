const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const ts=require('../frontend/node_modules/typescript');
const source=fs.readFileSync(require('path').join(__dirname,'../frontend/src/lib/api.ts'),'utf8').replace(/import\.meta\.env\.VITE_API_URL/g,"'http://test/api'");
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
function setup(path='/dashboard', options={}){
 let requestHandler,responseError,events=0,rotations=0;
 const state={user:options.user,accessToken:'old',refreshToken:'refresh',isSuperAdmin:false,setAuth(data){Object.assign(state,data)},logout(){state.accessToken=null;state.refreshToken=null}};
 const api=async config=>({config,status:200});api.interceptors={request:{use:f=>requestHandler=f},response:{use:(ok,error)=>responseError=error}};
 const axios={create:()=>api,isAxiosError:e=>e?.isAxiosError===true,post:async()=>{rotations++;return {data:{data:{accessToken:'new',refreshToken:'next'}}}}};
 vm.runInNewContext(compiled,{exports:{},require:name=>name==='axios'?axios:{useAuthStore:{getState:()=>state,persist:{rehydrate:async()=>{if(options.rehydrate)options.rehydrate(state)}}}},window:{location:{pathname:path},dispatchEvent:()=>events++},navigator:options.navigator,CustomEvent:class{},console});
 const error=(url='/leads')=>({isAxiosError:true,response:{status:401},config:requestHandler({url,headers:{delete(){}}})});
 return {state,axios,error,reject:e=>responseError(e),events:()=>events,rotations:()=>rotations};
}
(async()=>{
 let s=setup();await Promise.all([s.reject(s.error()),s.reject(s.error())]);assert.equal(s.rotations(),1);assert.equal(s.state.accessToken,'new');assert.equal(s.events(),0);
 s=setup();s.state.accessToken=null;await assert.rejects(s.reject(s.error()));assert.equal(s.events(),0);assert.equal(s.rotations(),0);
 s=setup();await assert.rejects(s.reject(s.error('/auth/unified-login')));assert.equal(s.rotations(),0);
 s=setup();const old=s.error();s.state.accessToken='other-account';s.state.refreshToken='other-refresh';await assert.rejects(s.reject(old));assert.equal(s.state.accessToken,'other-account');
 s=setup('/login');s.axios.post=async()=>{throw {isAxiosError:true,response:{status:401}}};await assert.rejects(s.reject(s.error()));assert.equal(s.state.accessToken,null);assert.equal(s.events(),0);
 s=setup();s.axios.post=async()=>{throw {isAxiosError:true,response:{status:503}}};await assert.rejects(s.reject(s.error()));assert.equal(s.state.accessToken,'old');assert.equal(s.events(),0);
 s=setup();s.axios.post=async()=>{throw {isAxiosError:true,response:{status:401}}};await assert.rejects(s.reject(s.error()));assert.equal(s.state.accessToken,null);assert.equal(s.events(),1);
 let locked=0;s=setup('/dashboard',{navigator:{locks:{request:async(name,fn)=>{locked++;assert.equal(name,'crm-session-refresh');return fn()}}},rehydrate:state=>{state.accessToken='tab-token';state.refreshToken='tab-refresh'}});await s.reject(s.error());assert.equal(locked,1);assert.equal(s.rotations(),0);assert.equal(s.state.accessToken,'tab-token');assert.equal(s.events(),0);
 s=setup('/dashboard',{rehydrate:state=>state.logout()});await assert.rejects(s.reject(s.error()));assert.equal(s.rotations(),0);
 s=setup('/dashboard',{user:{id:'shared-user',companySlug:'company-a'},rehydrate:state=>{state.user={id:'shared-user',companySlug:'company-b'};state.accessToken='other-company';state.refreshToken='other-refresh'}});await assert.rejects(s.reject(s.error()));assert.equal(s.rotations(),0);assert.equal(s.state.accessToken,'other-company');
 console.log('PASS: 10 auth regression scenarios (including cross-tab rotation and sign-out): concurrent refresh, anonymous 401, login failure, stale account response, login-page expiry, server outage, rejected refresh');
})().catch(e=>{console.error(e);process.exitCode=1});
