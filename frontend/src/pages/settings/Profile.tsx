import {useRef,useState,type ReactNode} from 'react';
import {useQuery,useMutation,useQueryClient} from '@tanstack/react-query';
import {Link} from 'react-router-dom';
import {Camera,CheckCircle2,AlertCircle,LockKeyhole,Mail,Building2,ShieldCheck,UserRound,Save,RotateCcw} from 'lucide-react';
import api from '../../lib/api';
import {useAuthStore} from '../../store/auth.store';
import {CrmLayout} from '../../components/layout/CrmLayout';

type ProfileData={id:string;name:string;phone:string|null;email:string;username:string|null;role:string;role_label:string;scope:string;avatar_url:string|null;manager_name:string|null;branch_name:string|null;branch_code:string|null;department_name:string|null;created_by_name:string|null;is_active:boolean;created_at:string;updated_at:string;last_login_at:string|null;company_name:string;company_slug:string};
const fields=(profile:ProfileData)=>({name:profile.name,phone:profile.phone||'',avatar_url:profile.avatar_url||''});
const date=(value:string|null)=>value?new Date(value).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}):'Not available';
function Detail({label,value,icon}:{label:string;value?:ReactNode;icon?:ReactNode}){return <div className="min-w-0 py-3"><dt className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-500">{icon}{label}</dt><dd className="break-words text-sm font-semibold text-slate-800">{value||'Not assigned'}</dd></div>;}
function ProfileForm({initial}:{initial:ProfileData}){
 const qc=useQueryClient();
 const [saved,setSaved]=useState(initial);
 const [form,setForm]=useState(fields(initial));
 const [notice,setNotice]=useState<{kind:'success'|'error';text:string}|null>(null);
 const [reading,setReading]=useState(false);
 const fileInput=useRef<HTMLInputElement>(null);
 const photoRequest=useRef(0);
 const dirty=form.name!==saved.name||form.phone!==(saved.phone||'')||form.avatar_url!==(saved.avatar_url||'');
 const save=useMutation({mutationFn:async()=>(await api.patch('/profile',form)).data.data as ProfileData,onSuccess:profile=>{
  const user=useAuthStore.getState().user;
  if(user?.id===profile.id)useAuthStore.getState().setUser({...user,name:profile.name,phone:profile.phone||'',username:profile.username||'',avatarUrl:profile.avatar_url||''});
  setSaved(profile);setForm(fields(profile));qc.setQueryData(['my-profile'],profile);setNotice({kind:'success',text:'Your profile has been updated.'});
 },onError:(error:unknown)=>setNotice({kind:'error',text:(error as {response?:{data?:{message?:string}}}).response?.data?.message || 'Could not save your profile. Please try again.'})});
 const details=initial;
 const initials=form.name.trim().split(/\s+/).slice(0,2).map(part=>part[0]).join('').toUpperCase()||'U';
 function photo(file?:File){
  if(!file)return;const request=++photoRequest.current;setNotice(null);
  if(file.size>1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type)){setReading(false);setNotice({kind:'error',text:'Choose a PNG, JPG or WebP image up to 1 MB.'});if(fileInput.current)fileInput.current.value='';return;}
  setReading(true);const reader=new FileReader();
  reader.onload=()=>{if(photoRequest.current!==request)return;const result=String(reader.result);const image=new Image();image.onload=()=>{if(photoRequest.current!==request)return;setForm(current=>({...current,avatar_url:result}));setReading(false);};image.onerror=()=>{if(photoRequest.current===request){setReading(false);setNotice({kind:'error',text:'This image could not be opened. Choose another photo.'});}};image.src=result;};
  reader.onerror=()=>{if(photoRequest.current===request){setReading(false);setNotice({kind:'error',text:'Could not read this photo. Please try again.'});}};reader.readAsDataURL(file);
 }
 return <div className="grid items-start gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
  <aside className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
   <div className="mx-auto flex h-24 w-24 items-center justify-center overflow-hidden rounded-full bg-blue-50 text-2xl font-bold text-[#003884] ring-4 ring-white shadow-sm">{form.avatar_url?<img src={form.avatar_url} alt={details.name+' profile photo'} className="h-full w-full object-cover"/>:initials}</div>
   <h2 className="mt-4 break-words text-center text-lg font-bold text-slate-900">{details.name}</h2>
   <p className="mt-1 break-all text-center text-xs text-slate-500">{details.email}</p>
   <div className="mt-3 flex flex-wrap justify-center gap-2"><span className="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-[#003884]">{details.role_label}</span><span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">{details.is_active?'Active account':'Inactive account'}</span></div>
   <dl className="mt-5 divide-y divide-slate-100 border-t border-slate-100"><Detail label="Company" value={details.company_name} icon={<Building2 size={13}/>}/><Detail label="Workspace code" value={details.company_slug}/><Detail label="Branch" value={details.branch_name}/><Detail label="Reports to" value={details.manager_name || (['admin','extra_admin'].includes(details.role)?'Workspace administrator':'Direct administrator')}/></dl>
  </aside>
  <div className="min-w-0 space-y-6">
   <form onSubmit={event=>{event.preventDefault();setNotice(null);save.mutate();}} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
    <div className="border-b border-slate-100 px-5 py-5 sm:px-6"><h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><UserRound size={18} className="text-[#003884]"/>Personal details</h2><p className="mt-1 text-xs text-slate-500">Update your name, phone number and profile photo.</p></div>
    <fieldset disabled={save.isPending} className="space-y-6 p-5 sm:p-6">
     <div className="flex flex-wrap items-center gap-3"><input ref={fileInput} id="profile-photo" type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={event=>photo(event.target.files?.[0])}/><button type="button" disabled={reading} onClick={()=>{if(fileInput.current)fileInput.current.value='';fileInput.current?.click();}} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"><Camera size={15}/>{reading?'Reading photo...':'Change photo'}</button>{form.avatar_url&&<button type="button" onClick={()=>{photoRequest.current++;setReading(false);setForm(current=>({...current,avatar_url:''}));if(fileInput.current)fileInput.current.value='';}} className="text-xs font-semibold text-red-600">Remove photo</button>}<p className="w-full text-xs text-slate-400 sm:w-auto">PNG, JPG or WebP. Maximum 1 MB.</p></div>
     <div className="grid gap-5 sm:grid-cols-2"><label htmlFor="profile-name" className="text-xs font-semibold text-slate-600">Full name <span className="text-red-500">*</span><input id="profile-name" autoComplete="name" required maxLength={150} value={form.name} onChange={event=>{setNotice(null);setForm({...form,name:event.target.value});}} className="mt-2 block w-full rounded-lg border border-slate-200 px-3 py-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"/></label><label htmlFor="profile-phone" className="text-xs font-semibold text-slate-600">Phone number<input id="profile-phone" type="tel" autoComplete="tel" maxLength={20} placeholder="Add your phone number" value={form.phone} onChange={event=>{setNotice(null);setForm({...form,phone:event.target.value});}} className="mt-2 block w-full rounded-lg border border-slate-200 px-3 py-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"/><span className="mt-1.5 block text-xs font-normal text-slate-400">Include the country code when available.</span></label></div>
     {notice&&<p role={notice.kind==='error'?'alert':'status'} className={`flex items-start gap-2 rounded-lg px-3 py-3 text-sm ${notice.kind==='error'?'bg-red-50 text-red-700':'bg-emerald-50 text-emerald-700'}`}>{notice.kind==='error'?<AlertCircle size={17} className="mt-0.5 shrink-0"/>:<CheckCircle2 size={17} className="mt-0.5 shrink-0"/>}{notice.text}</p>}
     <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-5"><button disabled={!dirty||reading||save.isPending} className="inline-flex items-center gap-2 rounded-lg bg-[#003884] px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-900 disabled:cursor-not-allowed disabled:opacity-50"><Save size={16}/>{save.isPending?'Saving...':'Save changes'}</button><button type="button" disabled={!dirty||save.isPending} onClick={()=>{photoRequest.current++;setReading(false);setForm(fields(saved));setNotice(null);}} className="inline-flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-500 disabled:opacity-40"><RotateCcw size={15}/>Discard changes</button>{dirty&&<span className="text-xs text-amber-700">Unsaved changes</span>}</div>
    </fieldset>
   </form>
   <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><ShieldCheck size={18} className="text-[#003884]"/>Account information</h2><span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-500"><LockKeyhole size={11}/>Read only</span></div><p className="mt-1 text-xs text-slate-500">Account access and team assignments are managed by your administrator.</p><dl className="mt-4 grid gap-x-6 divide-y divide-slate-100 sm:grid-cols-2 sm:divide-y-0"><Detail label="Email address" value={details.email} icon={<Mail size={13}/>}/><Detail label="Username" value={details.username || 'Not set'}/><Detail label="Role" value={details.role_label}/><Detail label="Record access" value={['admin','extra_admin'].includes(details.role)?'All company records':details.scope==='team'?'Own and direct team records':'Own assigned records'}/><Detail label="Department" value={details.department_name}/><Detail label="Branch code" value={details.branch_code || 'Not set'}/><Detail label="Created by" value={details.created_by_name || 'System / workspace setup'}/><Detail label="Member since" value={date(details.created_at)}/><Detail label="Last sign-in" value={date(details.last_login_at)}/><Detail label="Profile updated" value={date(details.updated_at)}/></dl></section>
   <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"><div><h2 className="flex items-center gap-2 text-sm font-bold text-slate-900"><LockKeyhole size={17} className="text-[#003884]"/>Password & security</h2><p className="mt-1 text-xs text-slate-500">Use your current password to set a new one.</p></div><Link to="/change-password" className="rounded-lg border border-slate-200 px-4 py-2.5 text-xs font-semibold text-[#003884] hover:bg-blue-50">Change password</Link></section>
  </div>
 </div>;
}
export default function Profile(){
 const {data,isError,isLoading,refetch}=useQuery<ProfileData>({queryKey:['my-profile'],queryFn:async()=>(await api.get('/profile')).data.data});
 return <CrmLayout><div className="mx-auto max-w-6xl space-y-6 py-3 sm:py-5"><header><p className="text-xs font-semibold uppercase tracking-widest text-blue-600">Your account</p><h1 className="mt-1 text-2xl font-bold text-slate-900 sm:text-3xl">My profile</h1><p className="mt-2 text-sm text-slate-500">Manage your personal information and view your workspace details.</p></header>{isLoading?<div role="status" className="animate-pulse rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500">Loading your profile...</div>:isError?<div role="alert" className="rounded-xl border border-red-100 bg-red-50 p-5 text-sm text-red-700">Could not load your profile.<button className="ml-3 font-semibold underline" onClick={()=>void refetch()}>Try again</button></div>:data?<ProfileForm key={data.id} initial={data}/>:null}</div></CrmLayout>;
}
