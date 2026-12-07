import {useAuthStore} from '../../store/auth.store';
import {can} from '../../lib/permissions';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Copy, Printer } from 'lucide-react';
import api from '../../lib/api';
import BusinessDocument, { type DocumentData } from '../../components/finance/BusinessDocument';
export default function ViewQuotation() {
  const user=useAuthStore(state=>state.user);const [emailNotice,setEmailNotice]=useState('');const [emailBusy,setEmailBusy]=useState(false);
  const {id}=useParams(); const [copied,setCopied]=useState(false);
  const {data,isLoading,isError}=useQuery<DocumentData & {public_token:string}>({queryKey:['quotation',id],queryFn:async()=>(await api.get(`/finance/quotations/${id}`)).data.data});
  const {data:company}=useQuery({queryKey:['settings-about-company'],queryFn:async()=>(await api.get('/settings/about-company')).data.data});
  if(isLoading)return <div className="p-8 text-slate-500">Loading quotation…</div>;
  if(isError||!data)return <div className="p-8"><p>Could not load this quotation.</p><Link to="/quotations" className="text-blue-700">Back to quotations</Link></div>;
  return <div className="min-h-screen bg-slate-100 p-3 sm:p-8 print:p-0 print:bg-white"><div className="document-toolbar"><Link to="/quotations" className="flex items-center gap-2 text-sm text-slate-600"><ArrowLeft size={16}/>Back to quotations</Link><div className="flex flex-wrap gap-2">{can(user,'quotations.create')&&<button disabled={emailBusy} className="bg-white border rounded-lg px-3 py-2 text-sm" onClick={async()=>{setEmailBusy(true);try{const result=await api.post('/finance/quotations/'+id+'/email');setEmailNotice(result.data.data.status==='sent'?'Email already sent for this version.':'Email queued. Requires enabled workspace SMTP.');}catch{setEmailNotice('Could not queue email. Check the client email and try again.');}finally{setEmailBusy(false);}}}>{emailBusy?'Queuing...':'Email client'}</button>}<button className="flex items-center gap-2 bg-white border rounded-lg px-3 py-2 text-sm" onClick={async()=>{await navigator.clipboard.writeText(`${window.location.origin}/quote/${data.public_token}`);setCopied(true);}}><Copy size={15}/>{copied?'Copied':'Copy client link'}</button><button onClick={()=>window.print()} className="flex items-center gap-2 bg-[#003884] text-white rounded-lg px-3 py-2 text-sm"><Printer size={15}/>Print / Save PDF</button></div></div><p role="status" className="document-toolbar text-sm text-blue-700">{emailNotice}</p><BusinessDocument document={data} company={company} kind="quotation"/></div>;
}
