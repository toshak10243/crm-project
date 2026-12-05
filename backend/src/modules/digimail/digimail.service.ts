import { Cron } from '@nestjs/schedule';
import { IntegrationsService } from '../integrations/integrations.service';
import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { Pool } from 'pg';
import * as crypto from 'crypto';
import { DbManagerService } from '../../database/db-manager.service';
import { TenantPoolService } from '../../database/tenant-pool.service';

@Injectable()
export class DigimailService {
  private readonly logger = new Logger(DigimailService.name);

  constructor(
    private readonly dbManagerService: DbManagerService,
    private readonly tenantPoolService: TenantPoolService,
    private readonly integrations: IntegrationsService,
  ) {}

  // 1. Get Leads for recipient selection (fetch Name, Email, Phone, Company, Status)
  async getRecipients(
    pool: Pool,
    search?: string,
    limit: number = 500,
    offset: number = 0,
  ) {
    const params: any[] = [];
    let idx = 1;
    const where: string[] = ["l.is_deleted = false", "l.email IS NOT NULL", "l.email != ''"];

    if (search && search.trim()) {
      where.push(
        `(l.first_name ILIKE $${idx} OR l.last_name ILIKE $${idx} OR l.name ILIKE $${idx} OR l.email ILIKE $${idx} OR l.phone ILIKE $${idx})`
      );
      params.push(`%${search.trim()}%`);
      idx++;
    }

    const whereClause = `WHERE ${where.join(' AND ')}`;

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM leads l ${whereClause}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await pool.query(
      `SELECT 
        l.id,
        COALESCE(NULLIF(TRIM(CONCAT(l.first_name, ' ', COALESCE(l.last_name, ''))), ''), l.name, 'Customer') AS name,
        l.email,
        l.phone,
        l.city,
        l.company,
        ls.name AS status_name,
        ls.color AS status_color
      FROM leads l
      LEFT JOIN lead_statuses ls ON ls.id = l.status_id
      ${whereClause}
      ORDER BY l.created_at DESC
      LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, Math.min(limit, 500), offset]
    );

    return {
      recipients: dataRes.rows,
      total,
      limit: Math.min(limit, 500),
      offset,
    };
  }

  // 2. Get Saved Email Templates from settings/templates
  async getEmailTemplates(pool: Pool) {
    const res = await pool.query(
      `SELECT id, type, name, subject, body, is_active, created_at 
       FROM templates 
       WHERE type = 'email' 
       ORDER BY created_at DESC`
    );
    return res.rows;
  }

  // 3. Create a new Email Template directly from DigiMail
  async createEmailTemplate(
    pool: Pool,
    data: { name: string; subject: string; body: string }
  ) {
    if (!data.name || !data.subject || !data.body) {
      throw new BadRequestException('Template Name, Subject, and Body are required');
    }
    const res = await pool.query(
      `INSERT INTO templates (type, name, subject, body, is_active)
       VALUES ('email', $1, $2, $3, true)
       RETURNING *`,
      [data.name.trim(), data.subject.trim(), data.body]
    );
    return res.rows[0];
  }

  // Helper to replace all variations of template variables ([Client Name], {{name}}, etc.)
  private replacePlaceholders(
    content: string,
    vars: { name: string; email: string; phone: string; city: string; company: string }
  ): string {
    if (!content) return '';
    return content
      // Name: [Client Name], [Customer Name], [Full Name], [Name], [Client], [Customer], {{name}}, {{client_name}}, etc.
      .replace(/\[\s*(client\s*name|customer\s*name|full\s*name|client|customer|name)\s*\]/gi, vars.name)
      .replace(/\{\{\s*(client_name|customer_name|full_name|client|customer|name)\s*\}\}/gi, vars.name)
      // Email: [Client Email], [Email Address], [Email], {{email}}, {{client_email}}, etc.
      .replace(/\[\s*(client\s*email|email\s*address|email)\s*\]/gi, vars.email)
      .replace(/\{\{\s*(client_email|email_address|email)\s*\}\}/gi, vars.email)
      // Phone: [Client Phone], [Phone Number], [Mobile Number], [Contact Number], [Phone], [Mobile], {{phone}}, {{mobile}}, etc.
      .replace(/\[\s*(client\s*phone|phone\s*number|mobile\s*number|contact\s*number|contact|mobile|phone)\s*\]/gi, vars.phone)
      .replace(/\{\{\s*(client_phone|phone_number|mobile_number|contact_number|contact|mobile|phone)\s*\}\}/gi, vars.phone)
      // City: [City], [Location], {{city}}, {{location}}
      .replace(/\[\s*(city|location)\s*\]/gi, vars.city)
      .replace(/\{\{\s*(city|location)\s*\}\}/gi, vars.city)
      // Company: [Company Name], [Organization], [Company], {{company}}, {{company_name}}
      .replace(/\[\s*(company\s*name|company|organization)\s*\]/gi, vars.company)
      .replace(/\{\{\s*(company_name|company|organization)\s*\}\}/gi, vars.company);
  }

  // 4. Send Email (Supports Single & Bulk up to 500 max)
  async sendBulkEmail(
    pool: Pool,
    userId: string,
    data: {
      campaignName?: string;
      subject: string;
      htmlContent: string;
      recipients: Array<{
        leadId?: string;
        name: string;
        email: string;
        phone?: string;
        city?: string;
        company?: string;
      }>;
    }
  ) {
    if (!data.subject || !data.htmlContent) {
      throw new BadRequestException('Subject and HTML message content are required');
    }

    if (!data.recipients || !Array.isArray(data.recipients) || data.recipients.length === 0) {
      throw new BadRequestException('At least 1 recipient is required');
    }

    // GMAIL DAILY LIMIT SAFEGUARD: Strictly max 500 recipients per bulk send
    if (data.recipients.length > 500) {
      throw new BadRequestException('Daily Gmail SMTP quota limit: Maximum 500 recipients allowed per bulk run');
    }

    const campaignName = data.campaignName?.trim() || `Campaign ${new Date().toLocaleDateString('en-GB')}`;

    await this.integrations.smtp(pool); // Validate configuration before accepting work.
    const recipients = data.recipients;
    const seen = new Set<string>();
    for (const recipient of recipients) {
      recipient.email = String(recipient.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.email) || seen.has(recipient.email)) throw new BadRequestException('Recipients must have valid, unique email addresses');
      seen.add(recipient.email);
    }
    if (data.subject.length > 255 || data.htmlContent.length > 200000) throw new BadRequestException('Message exceeds the allowed size');
    const baseUrl = process.env.BACKEND_URL;
    if (!baseUrl) throw new BadRequestException('Configure the public backend URL before sending mail');
    const client = await pool.connect();
    let campaign: any;
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('crm_mail_quota'))");
      const quota = await client.query("SELECT COUNT(*)::int AS count FROM mail_outbox WHERE created_at > NOW()-INTERVAL '24 hours'");
      if (quota.rows[0].count + recipients.length > Number(process.env.MAIL_DAILY_LIMIT || 500)) throw new BadRequestException('Workspace daily mail limit reached');
      campaign = (await client.query(`INSERT INTO digimail_campaigns(name,subject,html_content,total_recipients,status,created_by) VALUES($1,$2,$3,$4,'queued',$5) RETURNING *`, [campaignName,data.subject,data.htmlContent,recipients.length,userId])).rows[0];
      for (const recipient of recipients) {
        const token = crypto.randomBytes(24).toString('hex');
        const vars = { name: recipient.name || 'Customer', email: recipient.email, phone: recipient.phone || '', city: recipient.city || '', company: recipient.company || '' };
        const safeVars = Object.fromEntries(Object.entries(vars).map(([key,value]) => [key,String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))])) as typeof vars;
        const html = this.replacePlaceholders(data.htmlContent, safeVars) + `<img src="${baseUrl}/api/digimail/track/${token}" width="1" height="1" alt="" />`;
        await client.query(`INSERT INTO mail_outbox(campaign_id,recipient,subject,html,tracking_token) VALUES($1,$2,$3,$4,$5)`, [campaign.id,JSON.stringify(recipient),this.replacePlaceholders(data.subject,vars),html,token]);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    return { message: 'Campaign queued for delivery', campaignId: campaign.id, totalRecipients: recipients.length, status: 'queued' };
  }

  private working = false;
  @Cron('*/15 * * * * *')
  async processOutbox() {
    if (this.working) return;
    this.working = true;
    try {
      const companies = await this.dbManagerService.getMasterPool().query('SELECT db_name FROM companies WHERE is_active=true');
      for (const company of companies.rows) {
        try { await this.processTenantOutbox(this.tenantPoolService.getPool(company.db_name)); }
        catch { this.logger.warn('Mail worker could not process a workspace; verify migrations and SMTP configuration'); }
      }
    } finally { this.working = false; }
  }

  async processTenantOutbox(pool: Pool) {
    // A worker interrupted after SMTP accepted mail cannot safely auto-send it again.
    await pool.query("UPDATE mail_outbox SET status='needs_review',last_error='Worker interrupted; check provider delivery before retrying' WHERE status='processing' AND locked_at < NOW()-INTERVAL '10 minutes'");
    await pool.query(`UPDATE digimail_campaigns c SET status='needs_review',updated_at=NOW()
      WHERE EXISTS(SELECT 1 FROM mail_outbox WHERE campaign_id=c.id AND status='needs_review')
      AND NOT EXISTS(SELECT 1 FROM mail_outbox WHERE campaign_id=c.id AND status IN ('pending','processing'))`);
    for (let index=0; index<10; index++) {
      const claim = await pool.query(`UPDATE mail_outbox SET status='processing',locked_at=NOW(),attempts=attempts+1
        WHERE id=(SELECT id FROM mail_outbox WHERE status='pending' AND available_at<=NOW() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`);
      const job = claim.rows[0];
      if (!job) break;
      const recipient = job.recipient;
      let accepted = false;
      try {
        const {transporter,from} = await this.integrations.smtp(pool);
        try {
          const result = await transporter.sendMail({from,to:{name:recipient.name || '',address:recipient.email},subject:job.subject,html:job.html,messageId:`<${job.id}@crm.local>`});
          if (!result.accepted?.length) throw new Error('Recipient not accepted');
          accepted = true;
        } finally { transporter.close(); }
        await pool.query(`INSERT INTO digimail_logs(campaign_id,lead_id,recipient_name,recipient_email,recipient_phone,subject,status,tracking_token,sent_at) VALUES($1,$2,$3,$4,$5,$6,'sent',$7,NOW()) ON CONFLICT(tracking_token) DO NOTHING`,[job.campaign_id,recipient.leadId || null,recipient.name,recipient.email,recipient.phone || null,job.subject,job.tracking_token]);
        await pool.query("UPDATE mail_outbox SET status='sent' WHERE id=$1",[job.id]);
      } catch (error: any) {
        const transient = !accepted && error.responseCode >= 400 && error.responseCode < 500 && job.attempts < 3;
        const uncertain = accepted || ['ETIMEDOUT','ECONNECTION','ESOCKET'].includes(error.code);
        const status = uncertain ? 'needs_review' : transient ? 'pending' : 'failed';
        await pool.query("UPDATE mail_outbox SET status=$1,last_error=$2,available_at=NOW()+INTERVAL '5 minutes' WHERE id=$3", [status,accepted?'Mail accepted; delivery log needs review':'Delivery failed; check SMTP configuration or provider logs',job.id]);
        if (status==='failed') await pool.query(`INSERT INTO digimail_logs(campaign_id,recipient_name,recipient_email,subject,status,error_message,tracking_token) VALUES($1,$2,$3,$4,'failed','Provider rejected delivery',$5) ON CONFLICT(tracking_token) DO NOTHING`,[job.campaign_id,recipient.name,recipient.email,job.subject,job.tracking_token]);
      }
      await pool.query(`UPDATE digimail_campaigns c SET
        sent_count=(SELECT COUNT(*) FROM mail_outbox WHERE campaign_id=c.id AND status='sent'),
        failed_count=(SELECT COUNT(*) FROM mail_outbox WHERE campaign_id=c.id AND status='failed'),
        status=CASE WHEN EXISTS(SELECT 1 FROM mail_outbox WHERE campaign_id=c.id AND status IN ('pending','processing')) THEN 'processing'
          WHEN EXISTS(SELECT 1 FROM mail_outbox WHERE campaign_id=c.id AND status='needs_review') THEN 'needs_review'
          WHEN EXISTS(SELECT 1 FROM mail_outbox WHERE campaign_id=c.id AND status='failed') THEN 'completed_with_errors' ELSE 'completed' END,
        updated_at=NOW() WHERE c.id=$1`,[job.campaign_id]);
    }
  }

  // 5. Public Tracking Pixel: Auto-discovers tenant pool and records email open event
  async trackOpenPublic(trackingToken: string) {
    if (!trackingToken) return;
    try {
      const masterPool = this.dbManagerService.getMasterPool();
      const compRes = await masterPool.query(
        `SELECT db_name FROM companies WHERE is_active = true`
      );

      for (const comp of compRes.rows) {
        try {
          const tenantPool = this.tenantPoolService.getPool(comp.db_name);
          const res = await tenantPool.query(
            `UPDATE digimail_logs
             SET is_opened = true,
                 opened_at = COALESCE(opened_at, NOW()),
                 open_count = open_count + 1
             WHERE tracking_token = $1
             RETURNING campaign_id, recipient_email`,
            [trackingToken]
          );

          if (res.rows.length > 0) {
            const campaignId = res.rows[0].campaign_id;
            this.logger.log(`DigiMail Open Recorded: ${res.rows[0].recipient_email} in database ${comp.db_name}`);
            if (campaignId) {
              await tenantPool.query(
                `UPDATE digimail_campaigns 
                 SET opened_count = (SELECT COUNT(DISTINCT id) FROM digimail_logs WHERE campaign_id = $1 AND is_opened = true),
                     updated_at = NOW()
                 WHERE id = $1`,
                [campaignId]
              );
            }
            return;
          }
        } catch {
          // If table doesn't exist in one tenant, continue to next
          continue;
        }
      }
    } catch (err: any) {
      this.logger.error(`Tracking pixel error: ${err.message}`);
    }
  }

  // Backwards compatibility alias
  async trackOpen(pool: Pool, trackingToken: string) {
    return this.trackOpenPublic(trackingToken);
  }

  // 6. Get Campaigns List with Real-time Open Rates
  async getCampaigns(pool: Pool, page: number = 1, limit: number = 15) {
    const offset = (page - 1) * limit;
    const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM digimail_campaigns`);
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await pool.query(
      `SELECT 
        c.*,
        CASE 
          WHEN c.sent_count > 0 THEN ROUND((c.opened_count::decimal / c.sent_count) * 100, 1)
          ELSE 0
        END AS open_rate_pct
       FROM digimail_campaigns c
       ORDER BY c.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    return {
      campaigns: dataRes.rows,
      total,
      page,
      limit,
    };
  }

  // 7. Get Logs & Delivery/Open History
  async getLogs(
    pool: Pool,
    page: number = 1,
    limit: number = 20,
    campaignId?: string,
    status?: string,
    search?: string
  ) {
    const params: any[] = [];
    let idx = 1;
    const where: string[] = [];

    if (campaignId) {
      where.push(`l.campaign_id = $${idx++}`);
      params.push(campaignId);
    }

    if (status && status !== 'all') {
      if (status === 'opened') {
        where.push(`l.is_opened = true`);
      } else {
        where.push(`l.status = $${idx++}`);
        params.push(status);
      }
    }

    if (search && search.trim()) {
      where.push(`(l.recipient_name ILIKE $${idx} OR l.recipient_email ILIKE $${idx} OR l.subject ILIKE $${idx})`);
      params.push(`%${search.trim()}%`);
      idx++;
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM digimail_logs l ${whereClause}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const offset = (page - 1) * limit;
    const dataRes = await pool.query(
      `SELECT 
        l.*,
        c.name AS campaign_name
       FROM digimail_logs l
       LEFT JOIN digimail_campaigns c ON c.id = l.campaign_id
       ${whereClause}
       ORDER BY l.sent_at DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset]
    );

    return {
      logs: dataRes.rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  // 8. Overall DigiMail Statistics for Dashboard Header
  async getStats(pool: Pool) {
    const statsRes = await pool.query(`
      SELECT 
        COUNT(id)::int AS total_logs,
        COUNT(id) FILTER (WHERE status = 'sent')::int AS total_sent,
        COUNT(id) FILTER (WHERE status = 'failed')::int AS total_failed,
        COUNT(id) FILTER (WHERE is_opened = true)::int AS total_opened
      FROM digimail_logs
    `);

    const campRes = await pool.query(`SELECT COUNT(id)::int AS total_campaigns FROM digimail_campaigns`);

    const s = statsRes.rows[0] || {};
    const totalSent = s.total_sent || 0;
    const totalOpened = s.total_opened || 0;
    const openRate = totalSent > 0 ? Math.round((totalOpened / totalSent) * 100) : 0;

    return {
      totalCampaigns: campRes.rows[0]?.total_campaigns || 0,
      totalSent,
      totalFailed: s.total_failed || 0,
      totalOpened,
      openRate,
    };
  }
}

