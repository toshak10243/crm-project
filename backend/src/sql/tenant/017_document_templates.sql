ALTER TABLE quotations ADD COLUMN IF NOT EXISTS document_template TEXT NOT NULL DEFAULT 'classic' CHECK (document_template IN ('classic','proposal'));
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS document_template TEXT NOT NULL DEFAULT 'classic' CHECK (document_template IN ('classic','proposal'));
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS document_details JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(document_details) = 'object');
