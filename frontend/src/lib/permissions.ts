type User={role?:string;permissions?:string[];scope?:string};
const sales=['leads.view','leads.create','leads.edit','quotations.view','quotations.create','quotations.edit','invoices.view','invoices.create','invoices.payment'];
export const owner=(user:User|null)=>['admin','extra_admin'].includes(user?.role || '');
export function can(user:User|null,key:string){if(owner(user))return true;const fallback=user?.role==='manager'?[...sales,'leads.assign','quotations.assign','invoices.assign','reports.view']:user?.role==='sales_executive'?sales:[];return (user?.permissions || fallback).includes(key);}
