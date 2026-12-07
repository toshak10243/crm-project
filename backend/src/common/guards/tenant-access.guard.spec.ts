import { TenantAccessGuard } from './tenant-access.guard';
import { scopeLeadFilters } from '../security/access-policy';
import { ExecutionContext } from '@nestjs/common';

describe('workspace permissions', () => {
  const guard = new TenantAccessGuard();
  const context=(role:string,path:string,method='GET')=>({switchToHttp:()=>({getRequest:()=>({user:{id:'own-user',role},path,method})})}) as unknown as ExecutionContext;
  it.each(['admin','extra_admin'])('gives %s access to workspace management', role => expect(guard.canActivate(context(role,'/api/integrations/smtp','PATCH'))).toBe(true));
  it.each(['sales_executive','manager','sales_executive','counselor','telecaller','accountant'])('blocks %s from integration secrets', role => expect(()=>guard.canActivate(context(role,'/api/integrations'))).toThrow());
  it.each(['/api/settings/about-company','/api/branches/one','/api/form-fields/one'])('blocks an agent from modifying %s', path => expect(()=>guard.canActivate(context('sales_executive',path,'PATCH'))).toThrow());
  it('allows managers and sales into scoped finance',()=>expect(guard.canActivate(context('sales_executive','/api/finance/invoices'))).toBe(true));
  it('denies sales work reports',()=>expect(()=>guard.canActivate(context('sales_executive','/api/work-report/data'))).toThrow());
  it('allows manager work reports',()=>expect(guard.canActivate(context('manager','/api/work-report/data'))).toBe(true));
  it('denies removed legacy roles',()=>expect(()=>guard.canActivate(context('accountant','/api/finance/invoices/one/payment','PATCH'))).toThrow());
  it('blocks an accountant from managing users',()=>expect(()=>guard.canActivate(context('accountant','/api/users','POST'))).toThrow());
  it('blocks agents from bulk lead deletion',()=>expect(()=>guard.canActivate(context('sales_executive','/api/leads/bulk','POST'))).toThrow());
  it('allows sales users to load their dashboard',()=>expect(guard.canActivate(context('sales_executive','/api/leads/dashboard-metrics'))).toBe(true));
  it('overrides forged user filters with the verified caller',()=>{
    expect(scopeLeadFilters({id:'own-user',role:'sales_executive'},{manager_id:'someone-else',managerId:'someone-else',sourceManagerId:'someone-else'})).toMatchObject({manager_id:'own-user',managerId:'own-user',sourceManagerId:'own-user',velocityManagerId:'own-user'});
  });
});
