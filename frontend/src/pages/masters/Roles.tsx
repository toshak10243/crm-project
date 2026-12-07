import {useState} from 'react';
import {useQuery,useMutation,useQueryClient} from '@tanstack/react-query';
import {CrmLayout} from '../../components/layout/CrmLayout';
import api from '../../lib/api';
type Role={id:string;label:string;scope:'own'|'team';permissions:string[];builtin:boolean};
const permissionLabels: Record<string, string> = {
  'leads.view': 'View leads',
  'leads.create': 'Create leads',
  'leads.edit': 'Edit leads',
  'leads.assign': 'Assign leads',
  'leads.delete': 'Delete leads',
  'leads.import': 'Import leads',
  'quotations.view': 'View quotations',
  'quotations.create': 'Create quotations',
  'quotations.edit': 'Edit quotations',
  'quotations.assign': 'Assign quotations',
  'quotations.delete': 'Delete quotations',
  'invoices.view': 'View invoices',
  'invoices.create': 'Create invoices',
  'invoices.payment': 'Record invoice payments',
  'invoices.assign': 'Assign invoices',
  'invoices.delete': 'Delete invoices',
  'reports.view': 'View work reports',
  'mail.manage': 'Email campaigns & recipients (workspace-wide)',
};
const permissionLabel = (permission: string) => permissionLabels[permission] || permission.split('.').join(' ');
const fresh={id:'custom_',label:'',scope:'own' as const,permissions:[] as string[]};
export default function Roles(){const qc=useQueryClient();const [form,setForm]=useState<{id:string;label:string;scope:'own'|'team';permissions:string[]}>({...fresh});const [editing,setEditing]=useState(false);const [notice,setNotice]=useState('');const {data,isError}=useQuery<{roles:Role[];permissions:string[]}>({queryKey:['roles'],queryFn:async()=>(await api.get('/roles')).data.data});const save=useMutation({mutationFn:()=>editing?api.patch('/roles/'+form.id,form):api.post('/roles',form),onSuccess:()=>{void qc.invalidateQueries({queryKey:['roles']});setEditing(false);setForm({...fresh});setNotice('Role saved. Permissions apply on the next API request.');},onError:(e:unknown)=>setNotice((e as {response?:{data?:{message?:string}}}).response?.data?.message || 'Could not save role')});const remove=useMutation({mutationFn:(id:string)=>api.delete('/roles/'+id),onSuccess:()=>{void qc.invalidateQueries({queryKey:['roles']});setNotice('Role removed');},onError:()=>setNotice('Move existing users to another role before deleting this role')});return <CrmLayout><div className="max-w-6xl mx-auto py-5 space-y-6"><h1 className="text-2xl font-bold">Roles & permissions</h1><p className="text-sm text-slate-500">Admin (including Extra Admin), Manager and Sales are fixed defaults. Custom roles share the dashboard and only receive the access you select. Settings, integrations, team and role administration stay administrator-only.</p>{notice&&<p role="status" className="rounded-lg bg-blue-50 p-3 text-sm">{notice}</p>}{isError&&<p role="alert">Could not load roles</p>}<div className="grid gap-4 md:grid-cols-2">{data?.roles.map(role=><article key={role.id} className="rounded-xl bg-white border p-4"><div className="flex justify-between gap-2"><strong>{role.label}</strong><span className="text-xs text-slate-500">{role.builtin?'Fixed default':role.scope==='team'?'Own + team':'Own records'}</span></div><p className="text-xs text-slate-500 mt-2">{role.permissions.map(permissionLabel).join(', ')}</p>{!role.builtin&&<div className="flex gap-3 mt-3 text-sm"><button className="text-blue-700" onClick={()=>{setForm({...role});setEditing(true);}}>Edit</button><button className="text-red-600" onClick={()=>{if(confirm('Delete this custom role?'))remove.mutate(role.id);}}>Delete</button></div>}</article>)}</div><form onSubmit={e=>{e.preventDefault();save.mutate();}} className="rounded-xl bg-white border p-5 space-y-4"><h2 className="font-bold">{editing?'Edit custom role':'Create custom role'}</h2><div className="grid gap-4 sm:grid-cols-3"><label className="text-sm">Role ID<input required disabled={editing} pattern="custom_[a-z0-9_]{1,35}" value={form.id} onChange={e=>setForm({...form,id:e.target.value})} className="block border rounded-lg p-2.5 w-full mt-1"/></label><label className="text-sm">Display name<input required maxLength={100} value={form.label} onChange={e=>setForm({...form,label:e.target.value})} className="block border rounded-lg p-2.5 w-full mt-1"/></label><label className="text-sm">Lead/document access<select value={form.scope} onChange={e=>setForm({...form,scope:e.target.value as 'own'|'team'})} className="block border rounded-lg p-2.5 w-full mt-1"><option value="own">Only assigned records</option><option value="team">Own + direct sales team</option></select></label></div><fieldset className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"><legend className="text-sm font-semibold mb-3">Permissions</legend>{data?.permissions.map(permission=><label key={permission} className="text-sm flex gap-2 items-center"><input type="checkbox" checked={form.permissions.includes(permission)} onChange={e=>setForm({...form,permissions:e.target.checked?[...form.permissions,permission]:form.permissions.filter(p=>p!==permission)})}/>{permissionLabel(permission)}</label>)}</fieldset><div className="flex gap-3"><button disabled={save.isPending} className="bg-[#003884] text-white rounded-lg px-5 py-2.5">Save role</button>{editing&&<button type="button" onClick={()=>{setEditing(false);setForm({...fresh});}}>Cancel edit</button>}</div></form></div></CrmLayout>;}
