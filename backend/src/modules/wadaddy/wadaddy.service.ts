import { IntegrationsService } from '../integrations/integrations.service';
import { Cron } from '@nestjs/schedule';
import { DbManagerService } from '../../database/db-manager.service';
import { TenantPoolService } from '../../database/tenant-pool.service';
import { Injectable, BadRequestException } from '@nestjs/common';
import { Pool } from 'pg';

@Injectable()
export class WaDaddyService {
  constructor(private integrations: IntegrationsService, private db: DbManagerService, private pools: TenantPoolService) {}

  async dispatch(pool: Pool, id: string, input: {provider:'meta'|'aisensy';contactIds:string[];template?:string;parameters?:string[];language?:string}) {
    if (!input || !['meta','aisensy'].includes(input.provider) || !Array.isArray(input.contactIds) || input.contactIds.length<1 || input.contactIds.length>500) throw new BadRequestException('Select a provider and between 1 and 500 contacts');
    if (input.provider==='meta' && !input.template) throw new BadRequestException('An approved Meta template is required');
    const settings=await this.integrations.get(pool,input.provider,true);
    if (!settings.enabled) throw new BadRequestException('Enable this provider in Settings first');
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const campaign=(await client.query('SELECT * FROM wa_campaigns WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if (!campaign || campaign.status!=='DRAFT') throw new BadRequestException('Only a new draft campaign can be queued');
      const contacts=await client.query('SELECT id,phone,full_name FROM wa_contacts WHERE id=ANY($1::uuid[])',[[...new Set(input.contactIds)]]);
      if (contacts.rowCount!==new Set(input.contactIds).size) throw new BadRequestException('One or more selected contacts are unavailable');
      for (const contact of contacts.rows) {
        if (!/^\+?[1-9]\d{7,14}$/.test(contact.phone)) throw new BadRequestException('All contacts must have international phone numbers');
        await client.query('INSERT INTO whatsapp_outbox(campaign_id,contact_id,payload) VALUES($1,$2,$3::jsonb)',[id,contact.id,JSON.stringify({provider:input.provider,to:contact.phone,name:contact.full_name,template:input.template || settings.config.campaignName,parameters:input.parameters || [],language:input.language || 'en'})]);
      }
      await client.query("UPDATE wa_campaigns SET status='QUEUED',contacts_count=$1 WHERE id=$2",[contacts.rowCount,id]);
      await client.query('COMMIT');return {message:'WhatsApp campaign queued',count:contacts.rowCount};
    } catch (error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
  }
  private working=false;
  @Cron('*/15 * * * * *')
  async processCampaigns() {
    if (this.working) return;
    this.working=true;
    try {
      const companies=await this.db.getMasterPool().query('SELECT db_name FROM companies WHERE is_active=true');
      for(const company of companies.rows) {
        const pool=this.pools.getPool(company.db_name);
        try {
          await pool.query("UPDATE whatsapp_outbox SET status='needs_review' WHERE status='processing' AND locked_at<NOW()-INTERVAL '10 minutes'");
          for(let index=0;index<10;index++) {
            const job=(await pool.query(`UPDATE whatsapp_outbox SET status='processing',locked_at=NOW() WHERE id=(SELECT id FROM whatsapp_outbox WHERE status='pending' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`)).rows[0];
            if(!job)break;
            let submitted=false;
            try {
              const delivery=await this.integrations.sendWhatsApp(pool,job.payload);submitted=true;
              await pool.query("UPDATE whatsapp_outbox SET status='submitted',provider_message_id=$1 WHERE id=$2",[delivery.messageId,job.id]);
              await pool.query(`INSERT INTO wa_messages(contact_id,sender,text,provider_message_id,delivery_status) VALUES($1,'agent',$2,$3,'submitted') ON CONFLICT DO NOTHING`,[job.contact_id,`Template: ${job.payload.template}`,delivery.messageId]);
            } catch {
              // Ambiguous timeouts are reviewed instead of sending duplicate broadcasts.
              await pool.query("UPDATE whatsapp_outbox SET status='needs_review',last_error=$1 WHERE id=$2",[submitted?'Provider accepted; local result needs review':'Check provider logs before retrying this contact',job.id]);
            }
          }
          await pool.query(`UPDATE wa_campaigns c SET
            submitted_count=(SELECT COUNT(*) FROM whatsapp_outbox WHERE campaign_id=c.id AND status IN ('submitted','sent','delivered','read')),
            sent_count=(SELECT COUNT(*) FROM whatsapp_outbox WHERE campaign_id=c.id AND status IN ('sent','delivered','read')),
            failed_count=(SELECT COUNT(*) FROM whatsapp_outbox WHERE campaign_id=c.id AND status='failed'),
            status=CASE WHEN EXISTS(SELECT 1 FROM whatsapp_outbox WHERE campaign_id=c.id AND status IN ('pending','processing')) THEN 'IN_PROGRESS'
              WHEN EXISTS(SELECT 1 FROM whatsapp_outbox WHERE campaign_id=c.id AND status='needs_review') THEN 'NEEDS_REVIEW' ELSE 'SUBMITTED' END
            WHERE c.status<>'DRAFT' AND EXISTS(SELECT 1 FROM whatsapp_outbox WHERE campaign_id=c.id)`);
        } catch { /* A workspace without migrations must not prevent other workspaces processing. */ }
      }
    } finally {this.working=false;}
  }
  // 1. CONTACTS
  async getContacts(
    pool: Pool,
    page: number = 1,
    limit: number = 10,
    search?: string,
    group?: string,
  ) {
    const params: any[] = [];
    let idx = 1;
    const where: string[] = [];

    if (search && search.trim()) {
      where.push(`(full_name ILIKE $${idx} OR phone ILIKE $${idx} OR email ILIKE $${idx})`);
      params.push(`%${search.trim()}%`);
      idx++;
    }

    if (group && group.trim() && group !== 'All') {
      where.push(`group_name = $${idx++}`);
      params.push(group.trim());
    }

    const whereStr = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const countRes = await pool.query(
      `SELECT COUNT(id)::int AS total FROM wa_contacts ${whereStr}`,
      params,
    );
    const total = countRes.rows[0]?.total || 0;

    const offset = (page - 1) * limit;
    const dataRes = await pool.query(
      `SELECT * FROM wa_contacts ${whereStr} ORDER BY created_at DESC LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset],
    );

    return {
      contacts: dataRes.rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async createContact(
    pool: Pool,
    data: { full_name: string; phone: string; email?: string; group_name?: string },
  ) {
    if (!data.full_name || !data.phone) {
      throw new BadRequestException('Full name and phone number are required');
    }
    const res = await pool.query(
      `INSERT INTO wa_contacts (full_name, phone, email, group_name)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (phone) DO UPDATE SET full_name = EXCLUDED.full_name, email = EXCLUDED.email
       RETURNING *`,
      [data.full_name.trim(), data.phone.trim(), data.email?.trim() || null, data.group_name || 'General'],
    );
    return res.rows[0];
  }

  async deleteContact(pool: Pool, id: string) {
    await pool.query(`DELETE FROM wa_contacts WHERE id = $1`, [id]);
    return true;
  }

  // 2. CAMPAIGNS
  async getCampaigns(
    pool: Pool,
    page: number = 1,
    limit: number = 10,
    search?: string,
  ) {
    const params: any[] = [];
    let idx = 1;
    const where: string[] = [];

    if (search && search.trim()) {
      where.push(`campaign_name ILIKE $${idx++}`);
      params.push(`%${search.trim()}%`);
    }

    const whereStr = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRes = await pool.query(
      `SELECT COUNT(id)::int AS total FROM wa_campaigns ${whereStr}`,
      params,
    );
    const total = countRes.rows[0]?.total || 0;

    const offset = (page - 1) * limit;
    const dataRes = await pool.query(
      `SELECT * FROM wa_campaigns ${whereStr} ORDER BY created_date DESC LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset],
    );

    return {
      campaigns: dataRes.rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async createCampaign(
    pool: Pool,
    data: { campaign_name: string; contacts_count?: number },
  ) {
    if (!data.campaign_name) {
      throw new BadRequestException('Campaign name is required');
    }
    const res = await pool.query(
      `INSERT INTO wa_campaigns (campaign_name, created_date, status, contacts_count, created_by_name)
       VALUES ($1, NOW(), 'DRAFT', $2, 'CRM System')
       RETURNING *`,
      [data.campaign_name.trim(), data.contacts_count || 1],
    );
    return res.rows[0];
  }

  // 3. TEMPLATES
  async getTemplates(pool: Pool, status?: string) {
    const params: any[] = [];
    let whereStr = '';
    if (status && status.trim() && status !== 'All') {
      whereStr = 'WHERE status = $1';
      params.push(status.trim());
    }

    const res = await pool.query(
      `SELECT * FROM wa_templates ${whereStr} ORDER BY created_at ASC`,
      params,
    );
    return res.rows;
  }

  // 4. CHAT THREADS & MESSAGES
  async getChatThreads(pool: Pool) {
    const res = await pool.query(`
      SELECT 
        c.id AS contact_id,
        c.full_name,
        c.phone,
        c.email,
        (
          SELECT text FROM wa_messages m 
          WHERE m.contact_id = c.id 
          ORDER BY m.created_at DESC LIMIT 1
        ) AS last_message,
        (
          SELECT created_at FROM wa_messages m 
          WHERE m.contact_id = c.id 
          ORDER BY m.created_at DESC LIMIT 1
        ) AS last_message_time,
        (
          SELECT COUNT(id)::int FROM wa_messages m 
          WHERE m.contact_id = c.id
        ) AS total_messages
      FROM wa_contacts c
      ORDER BY last_message_time DESC NULLS LAST, c.created_at DESC
    `);
    return res.rows;
  }

  async getMessages(pool: Pool, contactId: string) {
    const res = await pool.query(
      `SELECT * FROM wa_messages WHERE contact_id = $1 ORDER BY created_at ASC`,
      [contactId],
    );
    return res.rows;
  }

  async sendMessage(
    pool: Pool,
    contactId: string,
    text: string,
    sender: string = 'agent',
  ) {
    if (!text || !text.trim()) {
      throw new BadRequestException('Message text cannot be empty');
    }
    const contact = await pool.query('SELECT phone,full_name FROM wa_contacts WHERE id=$1',[contactId]);
    if (!contact.rowCount) throw new BadRequestException('Contact not found');
    const delivery = await this.integrations.sendWhatsApp(pool,{provider:'meta',to:contact.rows[0].phone,text,name:contact.rows[0].full_name});
    const res = await pool.query(
      `INSERT INTO wa_messages (contact_id, sender, text, provider_message_id, delivery_status, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       RETURNING *`,
      [contactId, sender, text.trim(), delivery.messageId, delivery.status],
    );
    return res.rows[0];
  }
}

