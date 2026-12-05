import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import api from '../../lib/api';
import BusinessDocument, { type BusinessProfile, type DocumentData } from '../../components/finance/BusinessDocument';
export default function PublicInvoiceView() {
  const {token} = useParams();
  const {data,isLoading,isError} = useQuery<{invoice:DocumentData;company:BusinessProfile}>({queryKey:['public-invoice',token],queryFn:async()=>(await api.get(`/finance/invoices/public/${token}`)).data.data,enabled:!!token,retry:false});
  if(isLoading) return <div role="status" className="min-h-screen grid place-items-center text-slate-500">Loading invoice…</div>;
  if(isError || !data) return <div className="min-h-screen grid place-items-center bg-slate-50 p-6"><div className="max-w-md rounded-xl bg-white border border-slate-200 p-8 text-center"><h1 className="text-xl font-bold">Invoice unavailable</h1><p className="text-sm text-slate-500 mt-3">This link may be invalid or the document is no longer available. Contact the company that issued it.</p></div></div>;
  return <div className="min-h-screen bg-slate-100 p-3 sm:p-8 print:p-0 print:bg-white"><div className="document-toolbar"><div><h1 className="font-bold text-slate-900">Invoice</h1><p className="text-xs text-slate-500">{data.invoice.invoice_number}</p></div><button onClick={()=>window.print()} className="flex items-center gap-2 rounded-lg bg-[#003884] px-4 py-2.5 text-sm text-white font-semibold"><Printer size={16}/>Print / Save PDF</button></div><BusinessDocument document={data.invoice} company={data.company}/></div>;
}
