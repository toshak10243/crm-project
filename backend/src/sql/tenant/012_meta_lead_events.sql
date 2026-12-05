CREATE TABLE IF NOT EXISTS integration_events (
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ DEFAULT NOW(),
  locked_at TIMESTAMPTZ,
  lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
  detail TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY(provider,external_id)
);
