import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { Pool } from 'pg';
import * as nodemailer from 'nodemailer';

export const PROVIDER_FIELDS = {
  smtp: ['host', 'port', 'user', 'password', 'fromName', 'fromEmail'],
  meta: ['phoneNumberId', 'businessAccountId', 'accessToken', 'appSecret', 'verifyToken', 'apiVersion'],
  meta_ads: ['pageId', 'accessToken', 'appSecret', 'verifyToken', 'apiVersion'],
  aisensy: ['apiKey', 'campaignName'],
} as const;
export type Provider = keyof typeof PROVIDER_FIELDS;
const secretFields = new Set(['password', 'accessToken', 'appSecret', 'verifyToken', 'apiKey']);

@Injectable()
export class IntegrationsService {
  private key(): Buffer {
    const value = process.env.INTEGRATION_ENCRYPTION_KEY;
    if (!value || !/^[a-f\d]{64}$/i.test(value)) throw new BadRequestException('Integration encryption is not configured on this server');
    return Buffer.from(value, 'hex');
  }
  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map(buffer => buffer.toString('base64')).join('.');
  }
  decrypt(value: string): string {
    const [iv, tag, encrypted] = value.split('.').map(part => Buffer.from(part, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', this.key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }
  provider(value: string): Provider {
    if (!Object.prototype.hasOwnProperty.call(PROVIDER_FIELDS, value)) throw new BadRequestException('Unsupported integration');
    return value as Provider;
  }
  async get(pool: Pool, type: Provider, reveal = false) {
    const res = await pool.query('SELECT config, is_active FROM integrations WHERE type = $1', [type]);
    const stored = res.rows[0];
    const config: Record<string, string> = { ...stored?.config };
    for (const field of secretFields) {
      if (!config[field]) continue;
      config[field] = reveal ? this.decrypt(config[field]) : '';
    }
    return { type, enabled: stored?.is_active || false, config, configuredSecrets: [...secretFields].filter(field => !!stored?.config?.[field]) };
  }
  async save(pool: Pool, type: Provider, body: { enabled: boolean; config: Record<string, string> }) {
    if (typeof body?.enabled !== 'boolean' || !body.config || typeof body.config !== 'object') throw new BadRequestException('Invalid integration settings');
    const previous = await pool.query('SELECT config FROM integrations WHERE type = $1', [type]);
    const config = { ...previous.rows[0]?.config };
    for (const [field, value] of Object.entries(body.config)) {
      if (!(PROVIDER_FIELDS[type] as readonly string[]).includes(field) || typeof value !== 'string' || value.length > 4096) throw new BadRequestException('Invalid integration field');
      // Blank secret input preserves the previously configured encrypted secret.
      if (secretFields.has(field)) { if (value.trim()) config[field] = this.encrypt(value.trim()); }
      else config[field] = value.trim();
    }
    if (body.enabled) {
      const required = type === 'smtp' ? ['host', 'port', 'user', 'password', 'fromEmail'] : type === 'meta' ? ['phoneNumberId', 'accessToken', 'appSecret', 'verifyToken', 'apiVersion'] : type === 'meta_ads' ? ['pageId','accessToken','appSecret','verifyToken','apiVersion'] : ['apiKey', 'campaignName'];
      if (required.some(field => !config[field])) throw new BadRequestException('Complete all required fields before enabling');
      if (type === 'meta' && (!/^\d+$/.test(config.phoneNumberId) || !/^v\d+\.\d+$/.test(config.apiVersion))) throw new BadRequestException('Invalid Meta phone ID or API version');
      if (type === 'meta_ads' && (!/^\d+$/.test(config.pageId) || !/^v\d+\.\d+$/.test(config.apiVersion))) throw new BadRequestException('Invalid Facebook page ID or API version');
      if (type === 'smtp' && (!/^[a-z\d.-]+$/i.test(config.host) || !['465', '587'].includes(config.port) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.fromEmail))) throw new BadRequestException('Use a valid SMTP host, TLS port 465/587, and sender email');
    }
    await pool.query(`INSERT INTO integrations(type,config,is_active) VALUES($1,$2::jsonb,$3)
      ON CONFLICT(type) DO UPDATE SET config=EXCLUDED.config,is_active=EXCLUDED.is_active,updated_at=NOW()`, [type, JSON.stringify(config), body.enabled]);
    return this.get(pool, type);
  }
  async smtp(pool: Pool) {
    const settings = await this.get(pool, 'smtp', true);
    if (!settings.enabled) throw new BadRequestException('Enable your workspace SMTP integration in Settings first');
    const c = settings.config;
    return { transporter: nodemailer.createTransport({ host: c.host, port: Number(c.port), secure: c.port === '465', requireTLS: c.port !== '465', auth: { user: c.user, pass: c.password }, connectionTimeout: 10000, socketTimeout: 30000 }), from: { name: c.fromName || 'CRM', address: c.fromEmail } };
  }
  async test(pool: Pool, type: Provider) {
    if (type === 'smtp') {
      const { transporter } = await this.smtp(pool);
      try { await transporter.verify(); return { status: 'verified', message: 'SMTP connection and authentication verified. No email was sent.' }; }
      catch { throw new BadGatewayException('SMTP verification failed. Check the host, credentials and sender permissions.'); }
      finally { transporter.close(); }
    }
    const settings = await this.get(pool, type, true);
    if (!settings.enabled) throw new BadRequestException('Enable and save the integration first');
    if (type === 'aisensy') return { status: 'configured', message: 'API credentials are saved. Send an approved live campaign to verify delivery.' };
    const target=type==='meta_ads' ? `${settings.config.pageId}?fields=id,name` : `${settings.config.phoneNumberId}?fields=display_phone_number,verified_name`;
    await this.request(`https://graph.facebook.com/${settings.config.apiVersion}/${target}`, { headers: { Authorization: `Bearer ${settings.config.accessToken}` } });
    return { status: 'verified', message: type==='meta_ads' ? 'Facebook page access verified. Subscribe your app to this page’s leadgen webhooks to receive leads.' : 'Meta WhatsApp phone number access verified' };
  }
  async fetchMetaLead(pool:Pool,id:string) {
    if (!/^\d+$/.test(id)) throw new BadRequestException('Invalid Meta lead ID');
    const {config,enabled}=await this.get(pool,'meta_ads',true);
    if(!enabled)throw new BadRequestException('Meta Lead Ads is disabled');
    return this.request(`https://graph.facebook.com/${config.apiVersion}/${id}?fields=id,created_time,field_data,form_id`,{headers:{Authorization:`Bearer ${config.accessToken}`}});
  }
  private async request(url: string, options: RequestInit) {
    let response: Response;
    try { response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) }); }
    catch { throw new BadGatewayException('Messaging provider is unavailable. Check provider status before retrying.'); }
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success === false || result.status === 'failed' || result.error || Number(result.statusCode || 200) >= 400) throw new BadGatewayException('The provider rejected the request. Check credentials, approved template and recipient eligibility.');
    return result;
  }
  async sendWhatsApp(pool: Pool, input: { provider: 'meta' | 'aisensy'; to: string; name?: string; text?: string; template?: string; language?: string; parameters?: string[] }) {
    if (!['meta', 'aisensy'].includes(input.provider) || !/^\+?[1-9]\d{7,14}$/.test(input.to || '')) throw new BadRequestException('Choose a provider and enter an international phone number');
    const { config, enabled } = await this.get(pool, input.provider, true);
    if (!enabled) throw new BadRequestException('Enable this provider in Settings first');
    if (input.parameters && (!Array.isArray(input.parameters) || input.parameters.length > 20 || input.parameters.some(p => typeof p !== 'string' || p.length > 1024))) throw new BadRequestException('Invalid template parameters');
    if (input.provider === 'aisensy') {
      const result = await this.request('https://backend.aisensy.com/campaign/t1/api/v2', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey: config.apiKey, campaignName: input.template || config.campaignName, destination: input.to, userName: input.name || 'Customer', source: 'CRM', templateParams: input.parameters || [] }) });
      return { status: 'submitted', provider: 'aisensy', messageId: result.messageId || null };
    }
    if (!input.template && (!input.text || input.text.length > 4096)) throw new BadRequestException('Enter a message (maximum 4096 characters) or an approved template');
    const message = input.template ? { type: 'template', template: { name: input.template, language: { code: input.language || 'en' }, components: [{ type: 'body', parameters: (input.parameters || []).map(text => ({ type: 'text', text })) }] } } : { type: 'text', text: { body: input.text } };
    const result = await this.request(`https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${config.accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ messaging_product: 'whatsapp', to: input.to, ...message }) });
    return { status: 'submitted', provider: 'meta', messageId: result.messages?.[0]?.id || null };
  }
}
