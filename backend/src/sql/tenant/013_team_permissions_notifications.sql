ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_id UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS users_manager_idx ON users(manager_id);
ALTER TABLE users ADD CONSTRAINT users_manager_not_self CHECK (manager_id IS NULL OR manager_id <> id);
CREATE OR REPLACE FUNCTION crm_in_scope(actor UUID, assignee UUID) RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
 SELECT actor=assignee OR EXISTS(SELECT 1 FROM users boss JOIN users rep ON rep.manager_id=boss.id WHERE boss.id=actor AND boss.role='manager' AND boss.is_active=true AND rep.id=assignee);
$$;
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS quotations_owner_idx ON quotations(assigned_to);
CREATE INDEX IF NOT EXISTS invoices_owner_idx ON invoices(assigned_to);
CREATE TABLE IF NOT EXISTS crm_notifications (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 event_key TEXT NOT NULL, lead_id UUID REFERENCES leads(id) ON DELETE CASCADE, title TEXT NOT NULL, body TEXT NOT NULL,
 read_at TIMESTAMPTZ, email_status TEXT NOT NULL DEFAULT 'pending', email_attempts INTEGER NOT NULL DEFAULT 0,
 available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), locked_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 UNIQUE(user_id,event_key)
);
CREATE INDEX IF NOT EXISTS crm_notification_inbox_idx ON crm_notifications(user_id,created_at DESC);
CREATE OR REPLACE FUNCTION crm_emit_lead_notification(lead UUID, event TEXT, heading TEXT, detail TEXT, previous_assignee UUID DEFAULT NULL) RETURNS VOID LANGUAGE SQL AS $$
 INSERT INTO crm_notifications(user_id,event_key,lead_id,title,body)
 SELECT u.id,event,l.id,heading,detail FROM leads l CROSS JOIN users u
 WHERE l.id=lead AND u.is_active=true AND (u.role IN ('admin','extra_admin') OR crm_in_scope(u.id,l.assigned_to) OR crm_in_scope(u.id,previous_assignee))
 ON CONFLICT(user_id,event_key) DO NOTHING;
$$;
CREATE OR REPLACE FUNCTION crm_lead_change_notification() RETURNS TRIGGER LANGUAGE plpgsql AS $$
 DECLARE heading TEXT; stage TEXT; changed TEXT; prior UUID;
 BEGIN
 IF TG_OP='UPDATE' THEN
   IF (to_jsonb(NEW)-'updated_at') IS NOT DISTINCT FROM (to_jsonb(OLD)-'updated_at') THEN RETURN NEW; END IF;
   prior:=OLD.assigned_to;
   IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN UPDATE tasks SET assigned_to=NEW.assigned_to WHERE entity_id=NEW.id AND entity_type='lead'; END IF;
   SELECT string_agg(key,', ' ORDER BY key) INTO changed FROM jsonb_each(to_jsonb(NEW)-'updated_at') n WHERE n.value IS DISTINCT FROM to_jsonb(OLD)->n.key;
   heading:=CASE WHEN NEW.status_id IS DISTINCT FROM OLD.status_id THEN 'Lead stage changed' WHEN NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN 'Lead reassigned' ELSE 'Lead updated' END;
 ELSE heading:='New lead assigned'; changed:='created'; END IF;
 SELECT name INTO stage FROM lead_statuses WHERE id=NEW.status_id;
 PERFORM crm_emit_lead_notification(NEW.id,gen_random_uuid()::text,heading,COALESCE(NEW.name,'Lead') || ' | Stage: ' || COALESCE(stage,'Not set') || ' | Changed: ' || COALESCE(changed,'details'),prior);
 RETURN NEW;
 END $$;
DROP TRIGGER IF EXISTS crm_lead_changed ON leads;
CREATE TRIGGER crm_lead_changed AFTER INSERT OR UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION crm_lead_change_notification();
