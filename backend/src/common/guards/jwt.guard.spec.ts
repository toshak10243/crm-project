import { JwtGuard } from './jwt.guard';
import * as jwt from 'jsonwebtoken';
import { ExecutionContext } from '@nestjs/common';

describe('tenant session enforcement', () => {
  const secret='test-secret-long-enough-to-use-only-in-tests';
  function setup(user:any={id:'user',role:'sales_executive',session_version:2},company=true) {
    const request:any={path:'/api/leads',method:'GET',headers:{authorization:'Bearer '+jwt.sign({sub:'user',role:'admin',dbName:'crm_client_test',companySlug:'test',type:'access',version:2},secret)}};
    const guard=new JwtGuard({get:()=>secret} as any,{getPool:()=>({query:async()=>({rows:user?[user]:[],rowCount:user?1:0})})} as any,{getMasterPool:()=>({query:async()=>({rows:company?[{}]:[],rowCount:company?1:0})})} as any);
    const context={switchToHttp:()=>({getRequest:()=>request})} as unknown as ExecutionContext;
    return {guard,context,request};
  }
  it('reloads role from the database instead of trusting the old admin claim',async()=>{const {guard,context,request}=setup();await guard.canActivate(context);expect(request.user.role).toBe('sales_executive');});
  it('denies suspended companies',async()=>{const {guard,context}=setup(undefined,false);await expect(guard.canActivate(context)).rejects.toThrow();});
  it('denies deactivated or deleted users',async()=>{const {guard,context}=setup(null);await expect(guard.canActivate(context)).rejects.toThrow();});
  it('denies revoked sessions after password or role changes',async()=>{const {guard,context}=setup({role:'sales_executive',session_version:3});await expect(guard.canActivate(context)).rejects.toThrow();});
  it('requires changing temporary passwords before accessing business data',async()=>{const {guard,context}=setup({role:'admin',session_version:2,must_change_password:true});await expect(guard.canActivate(context)).rejects.toThrow('Change your temporary password');});
});
