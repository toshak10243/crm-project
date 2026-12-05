import { Controller, Get, Post, Param, Query, Req, Res, ForbiddenException, HttpCode } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { DbManagerService } from '../../database/db-manager.service';
import { TenantPoolService } from '../../database/tenant-pool.service';
import { IntegrationsService } from './integrations.service';
import { Response } from 'express';

@Controller('webhooks/whatsapp')
export class WhatsAppWebhookController {
  constructor(private db: DbManagerService, private pools: TenantPoolService, private integrations: IntegrationsService) {}
  private async workspace(slug: string) {
    const result = await this.db.getMasterPool().query('SELECT db_name FROM companies WHERE slug = $1 AND is_active = true', [slug]);
    if (!result.rowCount) throw new ForbiddenException();
    return this.pools.getPool(result.rows[0].db_name);
  }
  @Get(':slug')
  async verify(@Param('slug') slug: string, @Query() query: Record<string, string>, @Res() response: Response) {
    const { config, enabled } = await this.integrations.get(await this.workspace(slug), 'meta', true);
    if (!enabled || query['hub.mode'] !== 'subscribe' || query['hub.verify_token'] !== config.verifyToken) throw new ForbiddenException();
    return response.type('text/plain').send(query['hub.challenge']);
  }
  @Post(':slug')
  @HttpCode(200)
  async receive(@Param('slug') slug: string, @Req() request: any) {
    const pool = await this.workspace(slug);
    const { config, enabled } = await this.integrations.get(pool, 'meta', true);
    const expected = Buffer.from('sha256=' + createHmac('sha256', config.appSecret || '').update(request.rawBody || '').digest('hex'));
    const signature = Buffer.from(String(request.headers['x-hub-signature-256'] || ''));
    if (!enabled || !request.rawBody || signature.length !== expected.length || !timingSafeEqual(signature, expected)) throw new ForbiddenException();
    for (const entry of request.body.entry || []) for (const change of entry.changes || []) {
      const value = change.value;
      if (value?.metadata?.phone_number_id !== config.phoneNumberId) continue;
      for (const message of value.messages || []) {
        if (!message.text?.body) continue;
        const contact = await pool.query(`INSERT INTO wa_contacts(full_name,phone) VALUES($1,$2) ON CONFLICT(phone) DO UPDATE SET updated_at=NOW() RETURNING id`, [value.contacts?.[0]?.profile?.name || message.from, message.from]);
        await pool.query(`INSERT INTO wa_messages(contact_id,sender,text,provider_message_id,delivery_status) VALUES($1,'contact',$2,$3,'received') ON CONFLICT DO NOTHING`, [contact.rows[0].id, message.text.body, message.id]);
      }
      for (const status of value.statuses || []) if (['sent', 'delivered', 'read', 'failed'].includes(status.status)) {
        await pool.query(`UPDATE wa_messages SET delivery_status=$1 WHERE provider_message_id=$2 AND (CASE $1 WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 ELSE 1 END) >= (CASE delivery_status WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 ELSE 0 END)`, [status.status, status.id]);
        await pool.query(`UPDATE whatsapp_outbox SET status=$1 WHERE provider_message_id=$2 AND (CASE $1 WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 ELSE 1 END) >= (CASE status WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 ELSE 0 END)`, [status.status,status.id]);
      }
    }
    return { received: true };
  }
}
