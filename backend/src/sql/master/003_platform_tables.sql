-- Schema only from legacy platform definitions. Never imports dump data.
CREATE TABLE IF NOT EXISTS audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    action character varying(100) NOT NULL,
    entity_type character varying(50),
    entity_id uuid,
    entity_name character varying(255),
    details jsonb,
    performed_by uuid,
    performed_by_name character varying(255),
    ip_address character varying(50),
    created_at timestamp with time zone DEFAULT now()
);
CREATE TABLE IF NOT EXISTS background_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    queue character varying(100) NOT NULL,
    job_name character varying(255) NOT NULL,
    payload jsonb,
    status character varying(50) DEFAULT 'pending'::character varying,
    attempts integer DEFAULT 0,
    max_attempts integer DEFAULT 3,
    error text,
    result jsonb,
    scheduled_at timestamp with time zone DEFAULT now(),
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);
CREATE TABLE IF NOT EXISTS email_templates (
    key character varying(100) PRIMARY KEY NOT NULL,
    name character varying(255) NOT NULL,
    subject text NOT NULL,
    body text,
    description character varying(500),
    variables text[],
    type character varying(20) DEFAULT 'email'::character varying,
    is_active boolean DEFAULT true,
    updated_at timestamp with time zone DEFAULT now()
);
CREATE TABLE IF NOT EXISTS failed_login_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    identifier character varying(255),
    ip_address character varying(50),
    reason character varying(255),
    created_at timestamp with time zone DEFAULT now()
);
CREATE TABLE IF NOT EXISTS invoices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    invoice_number character varying(50) NOT NULL,
    company_id uuid NOT NULL,
    company_name character varying(255) NOT NULL,
    admin_name character varying(255) NOT NULL,
    admin_email character varying(255) NOT NULL,
    plan character varying(50) NOT NULL,
    plan_label character varying(100) NOT NULL,
    amount numeric(10,2) NOT NULL,
    gst_amount numeric(10,2) DEFAULT 0,
    total_amount numeric(10,2) NOT NULL,
    currency character varying(10) DEFAULT 'INR'::character varying,
    payment_mode character varying(50),
    reference_no character varying(255),
    subscription_from timestamp with time zone NOT NULL,
    subscription_to timestamp with time zone NOT NULL,
    pdf_path character varying(500),
    notes text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now()
);
CREATE TABLE IF NOT EXISTS login_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    super_admin_id uuid,
    ip_address character varying(50),
    user_agent text,
    device character varying(255),
    status character varying(20) DEFAULT 'success'::character varying,
    failure_reason character varying(255),
    created_at timestamp with time zone DEFAULT now()
);
CREATE TABLE IF NOT EXISTS payment_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid,
    company_name character varying(255) NOT NULL,
    admin_email character varying(255),
    amount numeric(10,2) NOT NULL,
    plan character varying(50),
    payment_mode character varying(50),
    reference_no character varying(255),
    status character varying(50) DEFAULT 'pending'::character varying NOT NULL,
    notes text,
    rejection_reason text,
    verified_by uuid,
    verified_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);
CREATE TABLE IF NOT EXISTS system_settings (
    key character varying(100) PRIMARY KEY NOT NULL,
    value text NOT NULL,
    label character varying(255),
    description character varying(500),
    type character varying(50) DEFAULT 'text'::character varying,
    updated_at timestamp with time zone DEFAULT now()
);
CREATE TABLE IF NOT EXISTS whatsapp_templates (
    key character varying(100) PRIMARY KEY NOT NULL,
    name character varying(255) NOT NULL,
    body text NOT NULL,
    description character varying(500),
    variables text[],
    is_active boolean DEFAULT true,
    updated_at timestamp with time zone DEFAULT now()
);
CREATE TABLE IF NOT EXISTS document_counters (kind TEXT NOT NULL, year INT NOT NULL, next_number INT NOT NULL, PRIMARY KEY(kind,year));
INSERT INTO document_counters(kind,year,next_number) SELECT 'invoice',EXTRACT(YEAR FROM created_at)::int,MAX(COALESCE(NULLIF(substring(invoice_number from '[0-9]+$'),''),'0')::int) FROM invoices GROUP BY 2 ON CONFLICT DO NOTHING;
