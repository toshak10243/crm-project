CREATE TABLE crm_roles(id VARCHAR(50) PRIMARY KEY,label VARCHAR(100) NOT NULL,scope TEXT NOT NULL CHECK(scope IN ('own','team')),permissions JSONB NOT NULL DEFAULT '[]',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE OR REPLACE FUNCTION crm_in_scope(actor UUID, assignee UUID) RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
 SELECT actor=assignee OR EXISTS(SELECT 1 FROM users boss JOIN users rep ON rep.manager_id=boss.id LEFT JOIN crm_roles r ON r.id=boss.role WHERE boss.id=actor AND (boss.role='manager' OR r.scope='team') AND boss.is_active=true AND rep.id=assignee);
$$;
CREATE TABLE account_mail_outbox(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID REFERENCES users(id) ON DELETE CASCADE,recipient TEXT NOT NULL,payload TEXT,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),locked_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());

ALTER TABLE users ALTER COLUMN role SET DEFAULT 'sales_executive';

CREATE OR REPLACE FUNCTION crm_validate_user_role() RETURNS TRIGGER LANGUAGE plpgsql AS $$
 BEGIN IF NEW.role NOT IN ('admin','extra_admin','manager','sales_executive') AND NOT EXISTS(SELECT 1 FROM crm_roles WHERE id=NEW.role) THEN RAISE EXCEPTION 'Unknown role' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER crm_user_role BEFORE INSERT OR UPDATE OF role ON users FOR EACH ROW EXECUTE FUNCTION crm_validate_user_role();
