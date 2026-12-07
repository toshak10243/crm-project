import {BadRequestException} from '@nestjs/common';
import {Pool} from 'pg';
import type {Transporter, SendMailOptions} from 'nodemailer';
export async function queueDocumentMail(pool:Pool,kind:'quotations'|'invoices',document:Record<string,any>,eventKey:string){
 const recipient=document.client_email?.trim();
 if(typeof recipient!=='string'||recipient.length>254||!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(recipient))throw new BadRequestException('Add a valid client email before sending this document');
 const number=kind==='quotations'?document.quote_number:document.invoice_number;
 const url=new URL((kind==='quotations'?'/quote/':'/invoice/')+document.public_token,process.env.FRONTEND_URL || 'http://localhost:5173').toString();
 const subject=(kind==='quotations'?'Quotation ':'Invoice ')+number;
 const body=`Hello ${document.client_name},\n\nPlease find your ${subject.toLowerCase()} for INR ${Number(document.total_amount).toFixed(2)}.\nView, print or save your document as PDF: ${url}\n\nThank you.`;
 return (await pool.query(`INSERT INTO document_mail_outbox(kind,document_id,recipient,subject,body,event_key) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(event_key) DO UPDATE SET event_key=EXCLUDED.event_key RETURNING id,status`,[kind,document.id,recipient,subject,body,eventKey])).rows[0];
}
export async function processDocumentMail(pool:Pool,transporter:Pick<Transporter,'sendMail'>,from:SendMailOptions['from']){
 await pool.query("UPDATE document_mail_outbox SET status='needs_review' WHERE status='processing' AND locked_at<NOW()-INTERVAL '10 minutes'");
 for(let i=0;i<10;i++){
  const job=(await pool.query("UPDATE document_mail_outbox SET status='processing',locked_at=NOW(),attempts=attempts+1 WHERE id=(SELECT id FROM document_mail_outbox WHERE status='pending' AND available_at<=NOW() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *")).rows[0];if(!job)break;
  try{
   const table=job.kind==='quotations'?'quotations':'invoices';
   const document=(await pool.query(`SELECT client_email FROM ${table} WHERE id=$1 AND is_deleted=false`,[job.document_id])).rows[0];
   if(!document||document.client_email?.trim()!==job.recipient){await pool.query("UPDATE document_mail_outbox SET status='cancelled' WHERE id=$1",[job.id]);continue;}
   const sent=await transporter.sendMail({from,to:job.recipient,subject:job.subject,text:job.body,messageId:`<${job.id}@crm.local>`});
   if(!sent.accepted?.length)throw new Error('Recipient rejected');
   await pool.query("UPDATE document_mail_outbox SET status='sent' WHERE id=$1",[job.id]);
  }catch(error){const retry=['ECONNECTION','EDNS','EAUTH'].includes((error as {code?:string}).code || '')&&job.attempts<5;await pool.query("UPDATE document_mail_outbox SET status=$1,available_at=NOW()+INTERVAL '5 minutes' WHERE id=$2",[retry?'pending':'needs_review',job.id]);}
 }
}
