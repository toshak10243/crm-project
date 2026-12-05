-- Additive SaaS compatibility migration. No customer data is deleted.

      CREATE TABLE IF NOT EXISTS quotations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        quote_number VARCHAR(50),
        lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
        client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
        title VARCHAR(500),
        status VARCHAR(50) DEFAULT 'draft',
        items JSONB NOT NULL DEFAULT '[]',
        subtotal DECIMAL(15,2) DEFAULT 0,
        tax_amount DECIMAL(15,2) DEFAULT 0,
        discount_type VARCHAR(20) DEFAULT 'fixed',
        discount_value DECIMAL(15,2) DEFAULT 0,
        discount_amount DECIMAL(15,2) DEFAULT 0,
        total_amount DECIMAL(15,2) DEFAULT 0,
        currency VARCHAR(10) DEFAULT 'INR',
        valid_until DATE,
        terms TEXT,
        notes TEXT,
        pdf_url VARCHAR(500),
        sent_at TIMESTAMPTZ,
        accepted_at TIMESTAMPTZ,
        rejected_at TIMESTAMPTZ,
        is_deleted BOOLEAN DEFAULT false,
        created_by UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    ;
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS public_token VARCHAR(100) UNIQUE DEFAULT encode(gen_random_bytes(16), 'hex');
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS client_name VARCHAR(255);
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS client_email VARCHAR(255);
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS client_phone VARCHAR(50);
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS client_address TEXT;
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS accepted_by_name VARCHAR(255);
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS accepted_notes TEXT;
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS viewed_at TIMESTAMPTZ;
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS sections JSONB DEFAULT '[]';
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS place_of_supply VARCHAR(100) DEFAULT 'Rajasthan';
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS client_gstin VARCHAR(50);
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS prepared_by VARCHAR(255) DEFAULT 'DigiInk Solutions';
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS gst_type VARCHAR(50) DEFAULT 'cgst_sgst';
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS gst_rate DECIMAL(5,2) DEFAULT 18;
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS payment_due_date VARCHAR(100);
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS payment_method VARCHAR(100);
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS quotation_date DATE DEFAULT CURRENT_DATE;

      CREATE TABLE IF NOT EXISTS invoices (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_number VARCHAR(50),
        client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
        deal_id UUID REFERENCES deals(id) ON DELETE SET NULL,
        quotation_id UUID REFERENCES quotations(id) ON DELETE SET NULL,
        items JSONB NOT NULL DEFAULT '[]',
        subtotal DECIMAL(15,2) DEFAULT 0,
        tax_amount DECIMAL(15,2) DEFAULT 0,
        discount_amount DECIMAL(15,2) DEFAULT 0,
        total_amount DECIMAL(15,2) DEFAULT 0,
        paid_amount DECIMAL(15,2) DEFAULT 0,
        due_amount DECIMAL(15,2) DEFAULT 0,
        status VARCHAR(50) DEFAULT 'unpaid',
        due_date DATE,
        paid_at TIMESTAMPTZ,
        notes TEXT,
        is_deleted BOOLEAN DEFAULT false,
        created_by UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    ;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS public_token VARCHAR(100) UNIQUE DEFAULT encode(gen_random_bytes(16), 'hex');
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS lead_id UUID REFERENCES leads(id) ON DELETE SET NULL;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS title VARCHAR(500);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS client_name VARCHAR(255);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS client_email VARCHAR(255);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS client_phone VARCHAR(50);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS client_address TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_mode VARCHAR(50);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(100);

      CREATE TABLE IF NOT EXISTS digimail_campaigns (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name VARCHAR(255) NOT NULL,
        subject VARCHAR(255) NOT NULL,
        html_content TEXT NOT NULL,
        total_recipients INT DEFAULT 0,
        sent_count INT DEFAULT 0,
        failed_count INT DEFAULT 0,
        opened_count INT DEFAULT 0,
        status VARCHAR(50) DEFAULT 'draft',
        created_by UUID,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS digimail_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id UUID REFERENCES digimail_campaigns(id) ON DELETE SET NULL,
        lead_id UUID,
        recipient_name VARCHAR(255),
        recipient_email VARCHAR(255) NOT NULL,
        recipient_phone VARCHAR(50),
        subject VARCHAR(255) NOT NULL,
        status VARCHAR(50) DEFAULT 'pending',
        error_message TEXT,
        tracking_token VARCHAR(100) UNIQUE,
        is_opened BOOLEAN DEFAULT FALSE,
        opened_at TIMESTAMP WITH TIME ZONE,
        open_count INT DEFAULT 0,
        sent_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_digimail_logs_tracking ON digimail_logs(tracking_token);
      CREATE INDEX IF NOT EXISTS idx_digimail_logs_campaign ON digimail_logs(campaign_id);
    ;

ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INT NOT NULL DEFAULT 0;
ALTER TABLE quotations ALTER COLUMN public_token TYPE TEXT;
ALTER TABLE invoices ALTER COLUMN public_token TYPE TEXT;
ALTER TABLE lead_sources ADD COLUMN IF NOT EXISTS assigned_manager_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE lead_activity_history ADD COLUMN IF NOT EXISTS event_type VARCHAR(100);
ALTER TABLE lead_activity_history ADD COLUMN IF NOT EXISTS action VARCHAR(100) DEFAULT 'Lead Updated';
ALTER TABLE lead_activity_history ADD COLUMN IF NOT EXISTS lead_status VARCHAR(100);
ALTER TABLE lead_activity_history ADD COLUMN IF NOT EXISTS updated_by_name VARCHAR(255);
ALTER TABLE lead_activity_history ALTER COLUMN action SET DEFAULT 'Lead Updated';
CREATE TABLE IF NOT EXISTS lead_received_channels (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(100) UNIQUE NOT NULL, sort_order INT DEFAULT 0);
INSERT INTO lead_received_channels(name,sort_order) VALUES ('Phone Call',1),('WhatsApp',2),('Website Form',3),('Social Media',4),('Email Inquiry',5) ON CONFLICT(name) DO NOTHING;
CREATE TABLE IF NOT EXISTS wa_contacts (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), full_name VARCHAR(255) NOT NULL, phone VARCHAR(50) UNIQUE NOT NULL,
 email VARCHAR(255), group_name VARCHAR(100) DEFAULT 'General', created_by_name VARCHAR(100) DEFAULT 'CRM System',
 created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS wa_campaigns (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), campaign_name VARCHAR(255) NOT NULL, created_date TIMESTAMPTZ DEFAULT NOW(),
 status VARCHAR(50) DEFAULT 'DRAFT', contacts_count INT DEFAULT 0, created_by_name VARCHAR(100) DEFAULT 'CRM System', sent_count INT DEFAULT 0, failed_count INT DEFAULT 0);
CREATE TABLE IF NOT EXISTS wa_templates (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(255) NOT NULL, status VARCHAR(50) DEFAULT 'Pending',
 header_type VARCHAR(50) DEFAULT 'TEXT', header_image_url VARCHAR(500), body TEXT NOT NULL, category VARCHAR(100) DEFAULT 'UTILITY', created_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS wa_messages (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), contact_id UUID REFERENCES wa_contacts(id) ON DELETE CASCADE,
 sender VARCHAR(20) NOT NULL, text TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW(), is_read BOOLEAN DEFAULT true);
ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS provider_message_id TEXT;
ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS delivery_status TEXT DEFAULT 'received';
CREATE UNIQUE INDEX IF NOT EXISTS wa_provider_message_unique ON wa_messages(provider_message_id) WHERE provider_message_id IS NOT NULL;
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS seller_snapshot JSONB;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS seller_snapshot JSONB;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS client_gstin VARCHAR(15);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS place_of_supply VARCHAR(100);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS gst_type VARCHAR(20) DEFAULT 'cgst_sgst';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2) DEFAULT 18;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS terms TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS idempotency_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency ON payments(invoice_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS document_counters (kind TEXT NOT NULL, year INT NOT NULL, next_number INT NOT NULL, PRIMARY KEY(kind,year));
INSERT INTO document_counters(kind,year,next_number)
 SELECT 'invoice', EXTRACT(YEAR FROM created_at)::int, COUNT(*)::int FROM invoices GROUP BY 2 ON CONFLICT DO NOTHING;
INSERT INTO document_counters(kind,year,next_number)
 SELECT 'quotation', EXTRACT(YEAR FROM created_at)::int, COUNT(*)::int FROM quotations GROUP BY 2 ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS mail_outbox (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), campaign_id UUID REFERENCES digimail_campaigns(id) ON DELETE CASCADE,
 recipient JSONB NOT NULL, subject TEXT NOT NULL, html TEXT NOT NULL, tracking_token TEXT UNIQUE NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending', attempts INT NOT NULL DEFAULT 0, available_at TIMESTAMPTZ DEFAULT NOW(),
 locked_at TIMESTAMPTZ, last_error TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
CREATE INDEX IF NOT EXISTS mail_outbox_pending ON mail_outbox(status,available_at);
