import {queueDocumentMail} from './document-mail';
import { amount, calculateDocument, roundMoney } from './money';
import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { Pool } from 'pg';
import * as crypto from 'crypto';
import { DbManagerService } from '../../database/db-manager.service';
import { TenantPoolService } from '../../database/tenant-pool.service';

export interface LineItem {
  name: string;
  description?: string;
  hsn?: string;
  qty: number;
  rate: number;
  tax_pct: number;
  amount: number;
}

@Injectable()
export class FinanceService {
  private readonly logger = new Logger(FinanceService.name);

  constructor(
    private readonly dbManagerService: DbManagerService,
    private readonly tenantPoolService: TenantPoolService,
  ) {}

  // Ensure tables and columns exist in tenant DB

  private async nextNumber(pool: Pool, kind: string) {
    const year = new Date().getFullYear();
    const result = await pool.query(`INSERT INTO document_counters(kind,year,next_number) VALUES($1,$2,1)
      ON CONFLICT(kind,year) DO UPDATE SET next_number=document_counters.next_number+1 RETURNING next_number`, [kind, year]);
    return `${kind === 'invoice' ? 'INV' : 'QUO'}-${year}-${String(result.rows[0].next_number).padStart(5,'0')}`;
  }
  private generateQuoteNumber(pool: Pool) { return this.nextNumber(pool, 'quotation'); }
  private generateInvoiceNumber(pool: Pool) { return this.nextNumber(pool, 'invoice'); }
  private async seller(pool: Pool) {
    const result = await pool.query("SELECT value FROM settings WHERE key='about_company'");
    const company = result.rows[0]?.value;
    if (!company?.companyName || !company?.addressLine1 || !company?.email) throw new BadRequestException('Complete company name, address and email in Settings before issuing documents');
    if (company.gstin && !/^[0-9]{2}[A-Z0-9]{13}$/.test(company.gstin)) throw new BadRequestException('Check your company GSTIN in Settings');
    return company;
  }
  private validateTaxDetails(data: {client_gstin?:string}, seller: {gstin?:string}, taxAmount:number) {
    if (data.client_gstin && !/^[0-9]{2}[A-Z0-9]{13}$/.test(data.client_gstin)) throw new BadRequestException('Client GSTIN must contain 15 uppercase letters and digits');
    if (taxAmount>0 && !seller.gstin) throw new BadRequestException('Add your company GSTIN in Settings, or select No GST before issuing this document');
  }
  private async transaction<T>(pool: Pool, work: (connection: Pool) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try { await client.query('BEGIN'); const result = await work(client as unknown as Pool); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  private async publicToken(pool: Pool, kind: string) {
    const database = (await pool.query('SELECT current_database() AS name')).rows[0].name;
    const body = `${kind}.${Buffer.from(database).toString('base64url')}.${crypto.randomBytes(18).toString('hex')}`;
    const signature = crypto.createHmac('sha256', process.env.JWT_ACCESS_SECRET || 'access-secret-change-in-production').update(body).digest('hex');
    return `${body}.${signature}`;
  }
  private async publicCompanies(token: string) {
    const master = this.dbManagerService.getMasterPool();
    if (token.includes('.')) {
      const parts = token.split('.');
      if (parts.length !== 4) throw new NotFoundException('Invalid link');
      const body = parts.slice(0,3).join('.');
      const expected = crypto.createHmac('sha256', process.env.JWT_ACCESS_SECRET || 'access-secret-change-in-production').update(body).digest('hex');
      const supplied = Buffer.from(parts[3]); const expectedBuffer = Buffer.from(expected);
      if (supplied.length !== expectedBuffer.length || !crypto.timingSafeEqual(supplied, expectedBuffer)) throw new NotFoundException('Invalid link');
      const db = Buffer.from(parts[1], 'base64url').toString();
      return master.query('SELECT db_name FROM companies WHERE db_name=$1 AND is_active=true', [db]);
    }
    if (!/^(qt_|inv_)?[a-f0-9]{32,36}$/.test(token)) throw new NotFoundException('Invalid link');
    return master.query('SELECT db_name FROM companies WHERE is_active=true');
  }

  // ==========================================
  // QUOTATIONS API
  // ==========================================

  // 1. List Quotations with Search, Filter & Pagination
  async getQuotations(
    pool: Pool,
    query: {
      actorId?: string;
      search?: string;
      status?: string;
      leadId?: string;
      page?: number;
      limit?: number;
    }
  ) {
    const { search, status, leadId, page = 1, limit = 20 } = query;
    const params: any[] = [];
    let idx = 1;
    const where: string[] = ['q.is_deleted = false'];
    if(query.actorId){where.push(`crm_in_scope($${idx++},COALESCE(q.assigned_to,l.assigned_to,q.created_by))`);params.push(query.actorId);}

    if (status && status !== 'all') {
      where.push(`q.status = $${idx++}`);
      params.push(status);
    }

    if (leadId) {
      where.push(`q.lead_id = $${idx++}`);
      params.push(leadId);
    }

    if (search && search.trim()) {
      where.push(
        `(q.quote_number ILIKE $${idx} OR q.title ILIKE $${idx} OR q.client_name ILIKE $${idx} OR q.client_email ILIKE $${idx} OR l.name ILIKE $${idx})`
      );
      params.push(`%${search.trim()}%`);
      idx++;
    }

    const whereClause = `WHERE ${where.join(' AND ')}`;

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM quotations q LEFT JOIN leads l ON l.id = q.lead_id ${whereClause}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const offset = (page - 1) * limit;
    const dataRes = await pool.query(
      `SELECT
        q.*,
        l.name AS lead_name,
        l.phone AS lead_phone,
        l.email AS lead_email,
        l.city AS lead_city,
        inv.id AS converted_invoice_id,
        inv.invoice_number AS converted_invoice_number
       FROM quotations q
       LEFT JOIN leads l ON l.id = q.lead_id
       LEFT JOIN invoices inv ON inv.quotation_id = q.id AND inv.is_deleted = false
       ${whereClause}
       ORDER BY q.created_at DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset]
    );

    // Calculate Summary Metrics
    const metricsRes = await pool.query(`
      SELECT
        COUNT(*)::int AS total_quotes,
        COALESCE(SUM(total_amount), 0)::numeric AS total_value,
        COUNT(*) FILTER (WHERE q.status = 'accepted')::int AS accepted_count,
        COUNT(*) FILTER (WHERE q.status = 'sent' OR status = 'draft')::int AS pending_count,
        COUNT(*) FILTER (WHERE q.status = 'converted')::int AS converted_count
      FROM quotations q LEFT JOIN leads l ON l.id=q.lead_id
      ${whereClause}
    `, params);

    return {
      quotations: dataRes.rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
      metrics: metricsRes.rows[0],
    };
  }

  // 2. Get Single Quotation by ID
  async getQuotationById(pool: Pool, id: string) {
    const res = await pool.query(
      `SELECT
        q.*,
        l.name AS lead_name,
        l.phone AS lead_phone,
        l.email AS lead_email,
        l.city AS lead_city,
        u.name AS creator_name
       FROM quotations q
       LEFT JOIN leads l ON l.id = q.lead_id
       LEFT JOIN users u ON u.id = q.created_by
       WHERE q.id = $1 AND q.is_deleted = false`,
      [id]
    );
    if (res.rows.length === 0) {
      throw new NotFoundException('Quotation not found');
    }
    return res.rows[0];
  }

  // 3. Create Quotation
  private documentTemplate(value: unknown): string {
    if (value === undefined) return 'classic';
    if (value !== 'classic' && value !== 'proposal') throw new BadRequestException('Choose a valid document template');
    return value;
  }
  private invoiceDetails(value: unknown): Record<string, string> {
    if (value === undefined) return {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Invalid invoice particulars');
    const allowed = ['invoice_date','reference_no','buyer_order_no','delivery_note','dispatch_doc_no','dispatched_through','terms_of_payment','other_references','destination','terms_of_delivery','client_state'];
    for (const [key, field] of Object.entries(value)) {
      if (!allowed.includes(key) || typeof field !== 'string' || field.length > 500) throw new BadRequestException('Invalid invoice particular: ' + key);
      if (key === 'invoice_date' && field && (!/^\d{4}-\d{2}-\d{2}$/.test(field) || !Number.isFinite(Date.parse(field)) || new Date(field).toISOString().slice(0,10) !== field)) throw new BadRequestException('Invalid invoice date');
    }
    return value as Record<string, string>;
  }
  async createQuotation(pool: Pool, userId: string, data: any) {
    const template = this.documentTemplate(data.document_template);
    return this.transaction(pool, async connection => {
      const result = await this.createQuotationInTransaction(connection,userId,data);
      const saved=(await connection.query('UPDATE quotations SET assigned_to=$1,document_template=$2 WHERE id=$3 RETURNING *',[data.assigned_to || null,template,result.id])).rows[0];
      if(data.send_email===true)saved.email_status=(await queueDocumentMail(connection,'quotations',saved,'created:'+saved.id)).status;
      return saved;
    });
  }

  private async createQuotationInTransaction(
    pool: Pool,
    userId: string,
    data: {
      quote_number?: string;
      lead_id?: string;
      title?: string;
      client_name: string;
      client_email?: string;
      client_phone?: string;
      client_address?: string;
      valid_until?: string;
      quotation_date?: string;
      place_of_supply?: string;
      client_gstin?: string;
      prepared_by?: string;
      gst_type?: 'cgst_sgst' | 'igst' | 'none';
      gst_rate?: number;
      payment_due_date?: string;
      payment_method?: string;
      sections?: any[];
      items: LineItem[];
      discount_type?: 'fixed' | 'percentage';
      discount_value?: number;
      terms?: string;
      notes?: string;
      status?: string;
    }
  ) {
    if (!data.client_name || !data.client_name.trim()) {
      throw new BadRequestException('Client Name is required');
    }

    const gstType = data.gst_type || 'cgst_sgst';
    const gstRate = data.gst_rate ?? 18;
    const { items, subtotal, taxAmount, discountAmount, totalAmount } = calculateDocument(data.items, data.discount_type || 'fixed', data.discount_value ?? 0, gstType, gstRate);
    const seller = await this.seller(pool);
    this.validateTaxDetails(data,seller,taxAmount);
    const discountVal = Number(data.discount_value || 0);
    const quoteNumber = data.quote_number?.trim() || (await this.generateQuoteNumber(pool));
    const publicToken = await this.publicToken(pool, 'qt');
    const sections = data.sections || [];
    const placeOfSupply = data.place_of_supply || seller.state || null;
    const clientGstin = data.client_gstin || null;
    const preparedBy = data.prepared_by || seller.companyName;
    const paymentDueDate = data.payment_due_date || null;
    const paymentMethod = data.payment_method || null;
    const quotationDate = data.quotation_date || new Date().toISOString().split('T')[0];
    const title = data.title?.trim() || 'Project Proposal & Quotation';

    const res = await pool.query(
      `INSERT INTO quotations
        (quote_number, public_token, lead_id, title, client_name, client_email, client_phone, client_address,
         status, items, subtotal, tax_amount, discount_type, discount_value, discount_amount, total_amount,
         valid_until, terms, notes, created_by, sent_at,
         sections, place_of_supply, client_gstin, prepared_by, gst_type, gst_rate, payment_due_date, payment_method, quotation_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, NOW(),
               $21, $22, $23, $24, $25, $26, $27, $28, $29)
       RETURNING *`,
      [
        quoteNumber,
        publicToken,
        data.lead_id || null,
        title,
        data.client_name.trim(),
        data.client_email || null,
        data.client_phone || null,
        data.client_address || null,
        data.status || 'sent',
        JSON.stringify(items),
        subtotal,
        taxAmount,
        data.discount_type || 'fixed',
        discountVal,
        discountAmount,
        totalAmount,
        data.valid_until || null,
        data.terms || null,
        data.notes || null,
        userId || null,
        JSON.stringify(sections),
        placeOfSupply,
        clientGstin,
        preparedBy,
        gstType,
        gstRate,
        paymentDueDate,
        paymentMethod,
        quotationDate,
      ]
    );

    await pool.query('UPDATE quotations SET seller_snapshot=$1 WHERE id=$2', [JSON.stringify(seller), res.rows[0].id]);
    return { ...res.rows[0], seller_snapshot: seller };
  }

  // 4. Update Quotation
  async updateQuotation(pool: Pool, id: string, data: Partial<any>) {
    return this.transaction(pool,async connection=>{
      const saved=await this.updateQuotationInTransaction(connection,id,data);
      if(data.send_email===true)saved.email_status=(await queueDocumentMail(connection,'quotations',saved,'updated:'+id+':'+new Date(saved.updated_at).toISOString())).status;
      return saved;
    });
  }
  private async updateQuotationInTransaction(pool: Pool, id: string, data: Partial<any>) {
    const existing = await this.getQuotationById(pool, id);
    const template = this.documentTemplate(data.document_template ?? existing.document_template);

    if (['accepted','converted'].includes(existing.status)) throw new BadRequestException('Accepted or converted quotations cannot be edited');
    const gstType = data.gst_type || existing.gst_type || 'cgst_sgst';
    const gstRate = data.gst_rate ?? existing.gst_rate ?? 18;
    const discType = data.discount_type || existing.discount_type || 'fixed';
    const discVal = data.discount_value ?? existing.discount_value ?? 0;
    const { items, subtotal, taxAmount, discountAmount, totalAmount } = calculateDocument(data.items ?? existing.items, discType, discVal, gstType, gstRate);
    const res = await pool.query(
      `UPDATE quotations SET
        title = COALESCE($1, title),
        client_name = COALESCE($2, client_name),
        client_email = COALESCE($3, client_email),
        client_phone = COALESCE($4, client_phone),
        client_address = COALESCE($5, client_address),
        status = COALESCE($6, status),
        items = $7,
        subtotal = $8,
        tax_amount = $9,
        discount_type = $10,
        discount_value = $11,
        discount_amount = $12,
        total_amount = $13,
        valid_until = COALESCE($14, valid_until),
        terms = COALESCE($15, terms),
        notes = COALESCE($16, notes),
        sections = COALESCE($17, sections),
        place_of_supply = COALESCE($18, place_of_supply),
        client_gstin = COALESCE($19, client_gstin),
        prepared_by = COALESCE($20, prepared_by),
        gst_type = COALESCE($21, gst_type),
        gst_rate = COALESCE($22, gst_rate),
        payment_due_date = COALESCE($23, payment_due_date),
        payment_method = COALESCE($24, payment_method),
        quotation_date = COALESCE($25, quotation_date),
        document_template = $27,
        updated_at = NOW()
       WHERE id = $26 AND is_deleted = false
       RETURNING *`,
      [
        data.title,
        data.client_name,
        data.client_email,
        data.client_phone,
        data.client_address,
        data.status,
        JSON.stringify(items),
        subtotal,
        taxAmount,
        discType,
        discVal,
        discountAmount,
        totalAmount,
        data.valid_until,
        data.terms,
        data.notes,
        data.sections !== undefined ? JSON.stringify(data.sections) : null,
        data.place_of_supply,
        data.client_gstin,
        data.prepared_by,
        data.gst_type,
        data.gst_rate,
        data.payment_due_date,
        data.payment_method,
        data.quotation_date,
        id,
        template,
      ]
    );

    return res.rows[0];
  }

  // 5. Delete Quotation
  async deleteQuotation(pool: Pool, id: string) {
    const result=await pool.query(`UPDATE quotations SET is_deleted = true, updated_at = NOW() WHERE id = $1 AND is_deleted=false AND status NOT IN ('accepted','converted') RETURNING id`, [id]);
    if (!result.rowCount) throw new BadRequestException('Accepted or converted quotations cannot be deleted');
    return { success: true, message: 'Quotation deleted successfully' };
  }

  // 6. Public Get Quotation via Shared Web Link (No auth required)
  async getPublicQuotation(token: string) {
    if (!token) throw new BadRequestException('Token required');

    const compRes = await this.publicCompanies(token);

    for (const comp of compRes.rows) {
      try {
        const pool = this.tenantPoolService.getPool(comp.db_name);

        const res = await pool.query(
          `SELECT
            q.*,
            l.name AS lead_name,
            l.phone AS lead_phone,
            l.email AS lead_email,
            l.city AS lead_city
           FROM quotations q
           LEFT JOIN leads l ON l.id = q.lead_id
           WHERE q.public_token = $1 AND q.is_deleted = false`,
          [token]
        );

        if (res.rows.length > 0) {
          // Record viewed_at if not set
          await pool.query(
            `UPDATE quotations SET viewed_at = COALESCE(viewed_at, NOW()) WHERE public_token = $1`,
            [token]
          );

          // Get company about info for letterhead
          const settingsRes = await pool.query(
            `SELECT value FROM settings WHERE key = 'about_company' LIMIT 1`
          );
          const company = res.rows[0].seller_snapshot || settingsRes.rows[0]?.value || {};

          return {
            quotation: res.rows[0],
            company,
          };
        }
      } catch {
        continue;
      }
    }

    throw new NotFoundException('Quotation not found or link has expired');
  }

  // 7. Public Accept Quotation (Client signs & accepts online)
  async publicAcceptQuotation(token: string, body: { client_name: string; remarks?: string }) {
    if (!token) throw new BadRequestException('Token required');
    if (!body.client_name || !body.client_name.trim()) {
      throw new BadRequestException('Please enter your name to confirm acceptance');
    }

    const compRes = await this.publicCompanies(token);

    for (const comp of compRes.rows) {
      try {
        const pool = this.tenantPoolService.getPool(comp.db_name);

        const res = await pool.query(
          `UPDATE quotations
           SET status = 'accepted',
               accepted_at = NOW(),
               accepted_by_name = $1,
               accepted_notes = $2,
               updated_at = NOW()
           WHERE public_token = $3 AND is_deleted = false AND status IN ('draft','sent') AND (valid_until IS NULL OR valid_until >= CURRENT_DATE)
           RETURNING *`,
          [body.client_name.trim(), body.remarks || null, token]
        );

        if (res.rows.length > 0) {
          this.logger.log(`Quotation ${res.rows[0].quote_number} accepted by client: ${body.client_name}`);
          return {
            success: true,
            message: 'Quotation accepted successfully! Thank you.',
            quotation: res.rows[0],
          };
        }
      } catch {
        continue;
      }
    }

    throw new NotFoundException('Quotation not found or link has expired');
  }

  // 8. Public Reject Quotation
  async publicRejectQuotation(token: string, reason?: string) {
    if (!token) throw new BadRequestException('Token required');

    const compRes = await this.publicCompanies(token);

    for (const comp of compRes.rows) {
      try {
        const pool = this.tenantPoolService.getPool(comp.db_name);

        const res = await pool.query(
          `UPDATE quotations
           SET status = 'rejected',
               rejected_at = NOW(),
               rejection_reason = $1,
               updated_at = NOW()
           WHERE public_token = $2 AND is_deleted = false AND status IN ('draft','sent') AND (valid_until IS NULL OR valid_until >= CURRENT_DATE)
           RETURNING *`,
          [reason || 'Client opted not to proceed', token]
        );

        if (res.rows.length > 0) {
          return {
            success: true,
            message: 'Quotation response recorded.',
            quotation: res.rows[0],
          };
        }
      } catch {
        continue;
      }
    }

    throw new NotFoundException('Quotation not found');
  }

  // 9. Convert Quotation to Invoice
  async convertQuotationToInvoice(pool: Pool, userId: string, quotationId: string) { return this.transaction(pool, connection => this.convertQuotationToInvoiceInTransaction(connection, userId, quotationId)); }

  private async convertQuotationToInvoiceInTransaction(pool: Pool, userId: string, quotationId: string) {
    await pool.query('SELECT id FROM quotations WHERE id=$1 FOR UPDATE', [quotationId]);
    const quote = await this.getQuotationById(pool, quotationId);
    if (!['accepted','sent'].includes(quote.status)) throw new BadRequestException('Only sent or accepted quotations can be converted');

    // Check if already converted
    const existingInv = await pool.query(
      `SELECT * FROM invoices WHERE quotation_id = $1 AND is_deleted = false`,
      [quotationId]
    );
    if (existingInv.rows.length > 0) {
      return {
        message: 'Quotation was already converted to an invoice',
        invoice: existingInv.rows[0],
      };
    }

    const invoiceNumber = await this.generateInvoiceNumber(pool);
    const publicToken = await this.publicToken(pool, 'inv');
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 15); // Default 15 days due date

    const invRes = await pool.query(
      `INSERT INTO invoices
        (invoice_number, public_token, lead_id, quotation_id, title, client_name, client_email, client_phone, client_address,
         items, subtotal, tax_amount, discount_amount, total_amount, paid_amount, due_amount,
         status, due_date, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 0, $14, 'unpaid', $15, $16, $17)
       RETURNING *`,
      [
        invoiceNumber,
        publicToken,
        quote.lead_id || null,
        quote.id,
        quote.title,
        quote.client_name,
        quote.client_email,
        quote.client_phone,
        quote.client_address,
        JSON.stringify(quote.items),
        quote.subtotal,
        quote.tax_amount,
        quote.discount_amount,
        quote.total_amount,
        dueDate.toISOString().split('T')[0],
        quote.notes || 'Converted directly from approved quotation ' + quote.quote_number,
        userId || null,
      ]
    );

    await pool.query('UPDATE invoices SET assigned_to=$1,document_template=$3,document_details=$4 WHERE id=$2',[quote.assigned_to || null,invRes.rows[0].id,quote.document_template || 'classic',JSON.stringify({reference_no:quote.quote_number,terms_of_payment:quote.payment_method || ''})]);
    await pool.query('UPDATE invoices SET seller_snapshot=$1,client_gstin=$2,place_of_supply=$3,gst_type=$4,gst_rate=$5,terms=$6 WHERE id=$7', [JSON.stringify(quote.seller_snapshot || await this.seller(pool)),quote.client_gstin,quote.place_of_supply,quote.gst_type,quote.gst_rate,quote.terms,invRes.rows[0].id]);
    const issued=(await pool.query('SELECT * FROM invoices WHERE id=$1',[invRes.rows[0].id])).rows[0];
    if(issued.client_email)await queueDocumentMail(pool,'invoices',issued,'created:'+issued.id);
    // Mark quotation status as converted
    await pool.query(
      `UPDATE quotations SET status = 'converted', updated_at = NOW() WHERE id = $1`,
      [quotationId]
    );

    return {
      message: 'Quotation successfully converted to Invoice!',
      invoice: (await pool.query('SELECT * FROM invoices WHERE id=$1',[invRes.rows[0].id])).rows[0],
    };
  }

  // ==========================================
  // INVOICES API
  // ==========================================

  // 10. List Invoices with Search, Filter & Pagination
  async getInvoices(
    pool: Pool,
    query: {
      actorId?: string;
      search?: string;
      status?: string;
      leadId?: string;
      page?: number;
      limit?: number;
    }
  ) {
    const { search, status, leadId, page = 1, limit = 20 } = query;
    const params: any[] = [];
    let idx = 1;
    const where: string[] = ['i.is_deleted = false'];
    if(query.actorId){where.push(`crm_in_scope($${idx++},COALESCE(i.assigned_to,l.assigned_to,i.created_by))`);params.push(query.actorId);}

    if (status && status !== 'all') {
      where.push(`i.status = $${idx++}`);
      params.push(status);
    }

    if (leadId) {
      where.push(`i.lead_id = $${idx++}`);
      params.push(leadId);
    }

    if (search && search.trim()) {
      where.push(
        `(i.invoice_number ILIKE $${idx} OR i.title ILIKE $${idx} OR i.client_name ILIKE $${idx} OR i.client_email ILIKE $${idx})`
      );
      params.push(`%${search.trim()}%`);
      idx++;
    }

    const whereClause = `WHERE ${where.join(' AND ')}`;

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM invoices i LEFT JOIN leads l ON l.id=i.lead_id ${whereClause}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const offset = (page - 1) * limit;
    const dataRes = await pool.query(
      `SELECT
        i.*,
        l.name AS lead_name,
        l.phone AS lead_phone,
        l.email AS lead_email,
        l.city AS lead_city,
        q.quote_number
       FROM invoices i
       LEFT JOIN leads l ON l.id = i.lead_id
       LEFT JOIN quotations q ON q.id = i.quotation_id
       ${whereClause}
       ORDER BY i.created_at DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset]
    );

    // Summary Metrics
    const metricsRes = await pool.query(`
      SELECT
        COUNT(*)::int AS total_invoices,
        COALESCE(SUM(total_amount), 0)::numeric AS total_billed,
        COALESCE(SUM(paid_amount), 0)::numeric AS total_paid,
        COALESCE(SUM(due_amount), 0)::numeric AS total_due,
        COUNT(*) FILTER (WHERE i.status = 'paid')::int AS paid_count,
        COUNT(*) FILTER (WHERE i.status = 'unpaid')::int AS unpaid_count,
        COUNT(*) FILTER (WHERE i.status = 'partial')::int AS partial_count,
        COUNT(*) FILTER (WHERE i.status = 'overdue')::int AS overdue_count
      FROM invoices i LEFT JOIN leads l ON l.id=i.lead_id
      ${whereClause}
    `, params);

    return {
      invoices: dataRes.rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
      metrics: metricsRes.rows[0],
    };
  }

  // 11. Get Single Invoice by ID
  async getInvoiceById(pool: Pool, id: string) {
    const res = await pool.query(
      `SELECT
        i.*,
        l.name AS lead_name,
        l.phone AS lead_phone,
        l.email AS lead_email,
        l.city AS lead_city,
        q.quote_number,
        u.name AS creator_name
       FROM invoices i
       LEFT JOIN leads l ON l.id = i.lead_id
       LEFT JOIN quotations q ON q.id = i.quotation_id
       LEFT JOIN users u ON u.id = i.created_by
       WHERE i.id = $1 AND i.is_deleted = false`,
      [id]
    );
    if (res.rows.length === 0) {
      throw new NotFoundException('Invoice not found');
    }
    return res.rows[0];
  }

  // 12. Create Direct Invoice
  async createInvoice(pool: Pool, userId: string, data: any) {
    const template = this.documentTemplate(data.document_template);
    const details = this.invoiceDetails(data.document_details);
    return this.transaction(pool, async connection => {
      const result = await this.createInvoiceInTransaction(connection,userId,data);
      const saved=(await connection.query('UPDATE invoices SET assigned_to=$1,document_template=$2,document_details=$3 WHERE id=$4 RETURNING *',[data.assigned_to || null,template,JSON.stringify(details),result.id])).rows[0];
      if(data.send_email===true)saved.email_status=(await queueDocumentMail(connection,'invoices',saved,'created:'+saved.id)).status;
      return saved;
    });
  }

  private async createInvoiceInTransaction(
    pool: Pool,
    userId: string,
    data: {
      lead_id?: string;
      title: string;
      client_name: string;
      client_email?: string;
      client_phone?: string;
      client_address?: string;
      due_date?: string;
      items: LineItem[];
      client_gstin?: string;
      place_of_supply?: string;
      gst_type?: string;
      gst_rate?: number;
      terms?: string;
      discount_amount?: number;
      payment_mode?: string;
      transaction_id?: string;
      paid_amount?: number;
      status?: string;
      notes?: string;
    }
  ) {
    if (!data.title || !data.client_name) {
      throw new BadRequestException('Title and Client Name are required');
    }

    const seller = await this.seller(pool);
    const gstType = data.gst_type || 'cgst_sgst';
    const { items, subtotal, taxAmount, discountAmount, totalAmount } = calculateDocument(data.items, 'fixed', data.discount_amount ?? 0, gstType, data.gst_rate ?? 18);
    this.validateTaxDetails(data,seller,taxAmount);
    const paidAmount = amount(data.paid_amount ?? 0, 'paid amount', totalAmount);
    const dueAmount = roundMoney(totalAmount - paidAmount);
    const status = dueAmount === 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid';
    const invoiceNumber = await this.generateInvoiceNumber(pool);
    const publicToken = await this.publicToken(pool, 'inv');

    const res = await pool.query(
      `INSERT INTO invoices
        (invoice_number, public_token, lead_id, title, client_name, client_email, client_phone, client_address,
         items, subtotal, tax_amount, discount_amount, total_amount, paid_amount, due_amount,
         status, due_date, payment_mode, transaction_id, notes, created_by, paid_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
       RETURNING *`,
      [
        invoiceNumber,
        publicToken,
        data.lead_id || null,
        data.title.trim(),
        data.client_name.trim(),
        data.client_email || null,
        data.client_phone || null,
        data.client_address || null,
        JSON.stringify(items),
        subtotal,
        taxAmount,
        discountAmount,
        totalAmount,
        paidAmount,
        dueAmount,
        status,
        data.due_date || null,
        data.payment_mode || null,
        data.transaction_id || null,
        data.notes || null,
        userId || null,
        status === 'paid' ? new Date() : null,
      ]
    );

    await pool.query(`UPDATE invoices SET seller_snapshot=$1, client_gstin=$2, place_of_supply=$3, gst_type=$4, gst_rate=$5, terms=$6 WHERE id=$7`,
      [JSON.stringify(seller), data.client_gstin || null, data.place_of_supply || seller.state || null, gstType, data.gst_rate ?? 18, data.terms || null, res.rows[0].id]);
    if (paidAmount > 0) await pool.query(`INSERT INTO payments(invoice_id,amount,payment_mode,reference_no,created_by,payment_date) VALUES($1,$2,$3,$4,$5,CURRENT_DATE)`, [res.rows[0].id, paidAmount, data.payment_mode || null, data.transaction_id || null, userId]);
    return { ...res.rows[0], seller_snapshot: seller, client_gstin: data.client_gstin, place_of_supply: data.place_of_supply || seller.state, gst_type: gstType };
  }

  // 13. Record Payment on Invoice
  async recordInvoicePayment(pool: Pool, invoiceId: string, data: { amount: number; payment_mode: string; transaction_id?: string; notes?: string; idempotency_key?: string }, userId?: string) {
    const payment = amount(data.amount, 'payment amount');
    if (payment <= 0) throw new BadRequestException('Payment amount must be positive');
    if (!['cash','bank_transfer','upi','cheque','card','online'].includes(data.payment_mode)) throw new BadRequestException('Invalid payment mode');
    if (!data.idempotency_key || !/^[a-f0-9-]{36}$/i.test(data.idempotency_key)) throw new BadRequestException('A payment idempotency key is required');
    return this.transaction(pool, async connection => {
      const result = await connection.query('SELECT * FROM invoices WHERE id=$1 AND is_deleted=false FOR UPDATE', [invoiceId]);
      const invoice = result.rows[0];
      if (!invoice) throw new NotFoundException('Invoice not found');
      const existing = await connection.query('SELECT id,amount,payment_mode FROM payments WHERE invoice_id=$1 AND idempotency_key=$2', [invoiceId,data.idempotency_key]);
      if (existing.rowCount) {
        if (Number(existing.rows[0].amount)!==payment || existing.rows[0].payment_mode!==data.payment_mode) throw new BadRequestException('This payment request was already used for different payment details');
        return invoice;
      }
      if (invoice.status === 'cancelled') throw new BadRequestException('Cannot pay a cancelled invoice');
      const due = roundMoney(Number(invoice.total_amount) - Number(invoice.paid_amount));
      if (payment > due) throw new BadRequestException('Payment exceeds the outstanding balance');
      await connection.query(`INSERT INTO payments(invoice_id,amount,payment_mode,reference_no,notes,created_by,payment_date,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,CURRENT_DATE,$7)`, [invoiceId,payment,data.payment_mode,data.transaction_id || null,data.notes || null,userId || null,data.idempotency_key]);
      const remaining = roundMoney(due-payment);
      const updated = await connection.query(`UPDATE invoices SET paid_amount=paid_amount+$1,due_amount=$2::numeric,status=$3,payment_mode=$4,transaction_id=$5,paid_at=CASE WHEN $2::numeric=0 THEN NOW() ELSE paid_at END,updated_at=NOW() WHERE id=$6 RETURNING *`, [payment,remaining,remaining===0?'paid':'partial',data.payment_mode,data.transaction_id || null,invoiceId]);
      return updated.rows[0];
    });
  }

  // 14. Delete Invoice
  async deleteInvoice(pool: Pool, id: string) {
    const result=await pool.query(`UPDATE invoices SET is_deleted = true, updated_at = NOW() WHERE id = $1 AND is_deleted=false AND paid_amount=0 AND status<>'paid' RETURNING id`, [id]);
    if (!result.rowCount) throw new BadRequestException('Invoices with recorded payments cannot be deleted');
    return { success: true, message: 'Invoice deleted successfully' };
  }

  // 15. Public Get Invoice via Shared Web Link (No auth required)
  async getPublicInvoice(token: string) {
    if (!token) throw new BadRequestException('Token required');

    const compRes = await this.publicCompanies(token);

    for (const comp of compRes.rows) {
      try {
        const pool = this.tenantPoolService.getPool(comp.db_name);

        const res = await pool.query(
          `SELECT
            i.*,
            l.name AS lead_name,
            l.phone AS lead_phone,
            l.email AS lead_email,
            l.city AS lead_city,
            q.quote_number
           FROM invoices i
           LEFT JOIN leads l ON l.id = i.lead_id
           LEFT JOIN quotations q ON q.id = i.quotation_id
           WHERE i.public_token = $1 AND i.is_deleted = false`,
          [token]
        );

        if (res.rows.length > 0) {
          const settingsRes = await pool.query(
            `SELECT value FROM settings WHERE key = 'about_company' LIMIT 1`
          );
          const company = res.rows[0].seller_snapshot || settingsRes.rows[0]?.value || {};

          return {
            invoice: res.rows[0],
            company,
          };
        }
      } catch {
        continue;
      }
    }

    throw new NotFoundException('Invoice not found or link has expired');
  }
}

