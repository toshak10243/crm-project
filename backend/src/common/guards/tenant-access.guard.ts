import { CanActivate,ExecutionContext,ForbiddenException,Injectable } from '@nestjs/common';
import {isOwner} from '../security/access-policy';
import {permitted} from '../security/role-permissions';
@Injectable()
export class TenantAccessGuard implements CanActivate {
 canActivate(context:ExecutionContext){
  const r=context.switchToHttp().getRequest(),u=r.user;if(!u)throw new ForbiddenException('Authentication required');if(isOwner(u))return true;
  const path=r.path.replace(/^\/api\//,''),method=r.method,read=method==='GET',module=path.split('/')[0];
  const need=(permission:string)=>{if(!permitted(u,permission))throw new ForbiddenException('Your role does not permit this action');return true;};
  if(['roles','integrations','users'].includes(module))throw new ForbiddenException('Only administrators can manage workspace access and connections');
  if(['settings','branches','form-fields'].includes(module)){
   if(!read || (module==='settings'&&!['settings/about-company','settings/lead-sources','settings/lead-statuses','settings/statuses'].includes(path)))throw new ForbiddenException('Only administrators can change settings');return true;
  }
  if(module==='work-report')return need('reports.view');
  if(module==='digimail')return need('mail.manage');
  if(module==='finance'){
   const kind=path.split('/')[1];if(!['quotations','invoices'].includes(kind))throw new ForbiddenException();
   let action=read?'view':method==='DELETE'?'delete':path.endsWith('/assign')?'assign':path.endsWith('/payment')?'payment':method==='POST'?'create':'edit';
   if(path.endsWith('/convert')){need('quotations.edit');return need('invoices.create');}
   return need(kind+'.'+action);
  }
  if(module==='leads'){
   if(read){if(path==='leads/options'&&['leads.view','leads.create','leads.edit','leads.assign'].some(p=>permitted(u,p)))return true;return need('leads.view');}
   if(path.endsWith('/import'))return need('leads.import');
   if(path.endsWith('/bulk')){if(!['assign','delete','followup','status'].includes(r.body?.action))throw new ForbiddenException('Choose a permitted bulk action');return need(r.body.action==='assign'?'leads.assign':r.body.action==='delete'?'leads.delete':'leads.edit');}
   if(method==='DELETE')return need('leads.delete');
   if(method==='POST'&&path==='leads')return need('leads.create');
   if(r.body?.assigned_to && r.body.assigned_to!==u.id)need('leads.assign');
   return need('leads.edit');
  }
  return true;
 }
}
