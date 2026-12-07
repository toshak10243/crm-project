import './business-document.css';

export interface BusinessProfile { companyName?: string; brandName?: string; logoUrl?: string; tagline?: string; gstin?: string; pan?: string; email?: string; phone?: string; website?: string; addressLine1?: string; addressLine2?: string; city?: string; state?: string; pincode?: string; country?: string; bankName?: string; accountHolderName?: string; accountNumber?: string; accountNo?: string; ifscCode?: string; upiId?: string }
export interface DocumentData {
  document_template?: 'classic' | 'proposal'; document_details?: Record<string,string>; prepared_by?:string; payment_method?:string; payment_due_date?:string;
  invoice_number?: string; quote_number?: string; title?: string; created_at: string; quotation_date?: string;
  client_name: string; client_email?: string; client_phone?: string; client_address?: string; client_gstin?: string;
  place_of_supply?: string; due_date?: string; valid_until?: string; status: string; gst_type?: string;
  items: { name: string; description?: string; hsn?: string; qty: number; rate: number; tax_pct: number; taxable_amount?: number; tax_amount?: number; amount: number }[];
  subtotal: number; tax_amount: number; discount_amount: number; total_amount: number; paid_amount?: number; due_amount?: number;
  terms?: string; notes?: string; seller_snapshot?: BusinessProfile;
  sections?: { title?: string; content?: string; body?: string }[];
}
const currency = (value: unknown) => new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',minimumFractionDigits:2}).format(Number(value || 0));
const date = (value?: string) => value ? new Date(value).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}) : '—';
export default function BusinessDocument({document:d,company:current = {},kind = 'invoice'}:{document:DocumentData;company?:BusinessProfile;kind?:'invoice'|'quotation'}) {
  const company = d.seller_snapshot || current;
  const invoice = kind === 'invoice';
  const registered = !!company.gstin;
  const tax = Number(d.tax_amount || 0);
  const proposal = d.document_template === 'proposal';
  const particulars = d.document_details || {};
  const scope = d.sections?.map((section,index)=><section className="document-notes document-scope" key={index}><h4>{section.title}</h4><p className="document-lines">{section.content || section.body}</p></section>);
  const igst = d.gst_type === 'igst';
  return <article className={`business-document document-${proposal ? 'proposal' : 'classic'}`}>
    <header className="document-header"><div className="document-brand">{company.logoUrl && <img src={company.logoUrl} alt={company.brandName || company.companyName || 'Company logo'} />}<div><h2>{company.companyName || 'Company details not configured'}</h2>{company.tagline && <p>{company.tagline}</p>}<p>{[company.addressLine1,company.addressLine2].filter(Boolean).join(', ')}</p><p>{[company.city,company.state,company.pincode,company.country].filter(Boolean).join(', ')}</p><p>{[company.email,company.phone].filter(Boolean).join(' · ')}</p>{company.gstin && <p><strong>GSTIN:</strong> {company.gstin}</p>}</div></div><div className="document-heading"><p className="document-eyebrow">{invoice ? registered && tax > 0 ? 'TAX INVOICE' : 'INVOICE' : 'QUOTATION'}</p><h1>{invoice ? d.invoice_number : d.quote_number}</h1><span className="document-status">{d.status.replaceAll('_',' ')}</span></div></header>
    <section className="document-parties"><div><p className="document-label">BILL TO</p><h3>{d.client_name}</h3><p className="document-lines">{d.client_address}</p><p>{d.client_email}</p><p>{d.client_phone}</p>{d.client_gstin && <p><strong>GSTIN:</strong> {d.client_gstin}</p>}</div><dl><div><dt>Issue date</dt><dd>{date(particulars.invoice_date || d.quotation_date || d.created_at)}</dd></div><div><dt>{invoice?'Payment due':'Valid until'}</dt><dd>{date(invoice?d.due_date:d.valid_until)}</dd></div><div><dt>Place of supply</dt><dd>{d.place_of_supply || '—'}</dd></div><div><dt>Currency</dt><dd>INR · Indian Rupee</dd></div></dl></section>
    {Object.values(particulars).some(Boolean) && <section className="document-particulars"><dl>{[
      ['reference_no','Reference no.'],['buyer_order_no','Buyer order no.'],['delivery_note','Delivery note'],['dispatch_doc_no','Dispatch document no.'],['dispatched_through','Dispatched through'],['terms_of_payment','Terms of payment'],['other_references','Other references'],['destination','Destination'],['terms_of_delivery','Terms of delivery'],['client_state','Client state']
    ].filter(([key])=>particulars[key]).map(([key,label])=><div key={key}><dt>{label}</dt><dd>{particulars[key]}</dd></div>)}</dl></section>}
    {proposal && d.sections?.length ? <div className="document-scope-group"><h3 className="document-title">Scope of work</h3>{scope}</div> : null}
    {d.title && <h3 className="document-title">{d.title}</h3>}
    <div className="document-table-scroll"><table><thead><tr><th>#</th><th>Description</th><th>HSN / SAC</th><th className="numeric">Qty</th><th className="numeric">Rate</th><th className="numeric">GST</th><th className="numeric">Amount</th></tr></thead><tbody>{d.items.map((item,index)=><tr key={index}><td>{index+1}</td><td><strong>{item.name}</strong>{item.description && <p className="document-lines">{item.description}</p>}</td><td>{item.hsn || '—'}</td><td className="numeric">{item.qty}</td><td className="numeric">{currency(item.rate)}</td><td className="numeric">{item.tax_pct}%</td><td className="numeric">{currency(item.amount)}</td></tr>)}</tbody></table></div>
    <section className="document-summary"><div className="document-payment"><><p className="document-label">BANK & PAYMENT DETAILS</p>{company.bankName && <p><strong>{company.bankName}</strong></p>}{company.accountHolderName && <p>{company.accountHolderName}</p>}{(company.accountNumber || company.accountNo) && <p>Account: {company.accountNumber || company.accountNo}</p>}{company.ifscCode && <p>IFSC: {company.ifscCode}</p>}{company.upiId && <p>UPI: {company.upiId}</p>}{!company.bankName && !company.upiId && <p>Contact the issuer for payment instructions.</p>} {d.payment_method && <p>{d.payment_method}</p>}{d.payment_due_date && <p>Payment due: {d.payment_due_date}</p>}</></div><dl className="document-totals"><div><dt>Subtotal</dt><dd>{currency(d.subtotal)}</dd></div>{Number(d.discount_amount)>0 && <div><dt>Discount</dt><dd>−{currency(d.discount_amount)}</dd></div>}<div><dt>Taxable value</dt><dd>{currency(Number(d.subtotal)-Number(d.discount_amount))}</dd></div>{tax>0 && (igst ? <div><dt>IGST</dt><dd>{currency(tax)}</dd></div> : <><div><dt>CGST</dt><dd>{currency(Math.round(tax*50)/100)}</dd></div><div><dt>SGST</dt><dd>{currency(tax-Math.round(tax*50)/100)}</dd></div></>)}<div className="document-grand-total"><dt>Total</dt><dd>{currency(d.total_amount)}</dd></div>{invoice && <><div><dt>Payments received</dt><dd>{currency(d.paid_amount)}</dd></div><div className="document-balance"><dt>Balance due</dt><dd>{currency(d.due_amount ?? Number(d.total_amount)-Number(d.paid_amount || 0))}</dd></div></>}</dl></section>
    {!proposal && scope}
    {(d.terms || d.notes) && <section className="document-notes">{d.terms && <><h4>Terms & conditions</h4><p className="document-lines">{d.terms}</p></>}{d.notes && <><h4>Notes</h4><p className="document-lines">{d.notes}</p></>}</section>}
    <footer><div><strong>Thank you for your business.</strong><p>{company.website}</p>{d.prepared_by && <p>Prepared by: {d.prepared_by}</p>}</div><div className="document-signature"><span>For {company.companyName || 'the issuer'}</span><strong>Authorised signatory</strong></div></footer>
  </article>;
}
