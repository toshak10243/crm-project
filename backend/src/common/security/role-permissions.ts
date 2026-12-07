import { Pool } from 'pg';
export const PERMISSIONS=['leads.view','leads.create','leads.edit','leads.assign','leads.delete','leads.import','quotations.view','quotations.create','quotations.edit','quotations.assign','quotations.delete','invoices.view','invoices.create','invoices.payment','invoices.assign','invoices.delete','reports.view','mail.manage'] as const;
export const CORE_ROLES=['admin','extra_admin','manager','sales_executive'];
const sales=['leads.view','leads.create','leads.edit','quotations.view','quotations.create','quotations.edit','invoices.view','invoices.create','invoices.payment'];
export const DEFAULT_ROLES=[
 {id:'admin',label:'Admin',scope:'team',permissions:[...PERMISSIONS]},
 {id:'extra_admin',label:'Extra Admin',scope:'team',permissions:[...PERMISSIONS]},
 {id:'manager',label:'Manager',scope:'team',permissions:[...sales,'leads.assign','quotations.assign','invoices.assign','reports.view']},
 {id:'sales_executive',label:'Sales',scope:'own',permissions:sales},
];
export function defaultRole(role:string){return DEFAULT_ROLES.find(r=>r.id===role);}
export async function resolveRole(pool:Pool,role:string){const builtIn=defaultRole(role);if(builtIn)return builtIn;const result=await pool.query('SELECT id,label,scope,permissions FROM crm_roles WHERE id=$1',[role]);return result.rows[0] || {id:role,label:role,scope:'own',permissions:[]};}
export function permitted(user:{role:string;permissions?:string[]},permission:string){return ['admin','extra_admin'].includes(user.role)||(user.permissions || defaultRole(user.role)?.permissions || []).includes(permission);}
