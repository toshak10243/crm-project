CREATE TABLE IF NOT EXISTS whatsapp_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES wa_campaigns(id),
  contact_id UUID NOT NULL REFERENCES wa_contacts(id) ON DELETE CASCADE,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  provider_message_id TEXT,
  locked_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(campaign_id,contact_id)
);
CREATE INDEX IF NOT EXISTS whatsapp_outbox_pending ON whatsapp_outbox(status,created_at);
ALTER TABLE wa_campaigns ADD COLUMN IF NOT EXISTS submitted_count INT NOT NULL DEFAULT 0;
