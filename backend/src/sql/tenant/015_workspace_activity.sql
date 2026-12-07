CREATE OR REPLACE FUNCTION crm_has_permission(actor UUID, permission TEXT) RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
 SELECT COALESCE((SELECT u.role IN ('admin','extra_admin') OR
  (u.role IN ('manager','sales_executive') AND permission IN ('leads.view','quotations.view','invoices.view')) OR
  EXISTS(SELECT 1 FROM crm_roles r WHERE r.id=u.role AND r.permissions ? permission)
 FROM users u WHERE u.id=actor AND u.is_active=true),false);
$$;
ALTER TABLE crm_notifications ADD COLUMN target_path TEXT;
CREATE OR REPLACE FUNCTION crm_record_activity() RETURNS TRIGGER LANGUAGE plpgsql AS $$
 DECLARE rowdata JSONB; previous JSONB; description TEXT; event TEXT; assignee UUID; supervisor UUID; linked UUID; path TEXT; caption TEXT;
 BEGIN
  IF TG_OP='DELETE' THEN rowdata:=to_jsonb(OLD); ELSE rowdata:=to_jsonb(NEW); END IF;
  IF TG_TABLE_NAME='users' AND TG_OP='INSERT' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
   previous:=to_jsonb(OLD);
   IF (rowdata-'updated_at'-'last_login_at'-'viewed_at'-'last_viewed_at') IS NOT DISTINCT FROM (previous-'updated_at'-'last_login_at'-'viewed_at'-'last_viewed_at') THEN RETURN NEW; END IF;
  END IF;
  IF TG_TABLE_NAME='users' THEN assignee:=(rowdata->>'id')::uuid;supervisor:=NULLIF(rowdata->>'manager_id','')::uuid;path:='/profile';caption:='Team account';
  ELSIF TG_TABLE_NAME IN ('quotations','invoices') THEN linked:=NULLIF(rowdata->>'lead_id','')::uuid;assignee:=COALESCE(NULLIF(rowdata->>'assigned_to','')::uuid,(SELECT assigned_to FROM leads WHERE id=linked),NULLIF(rowdata->>'created_by','')::uuid);path:='/'||TG_TABLE_NAME;caption:=CASE WHEN TG_TABLE_NAME='quotations' THEN 'Quotation' ELSE 'Invoice' END;
  ELSIF TG_TABLE_NAME='payments' THEN SELECT COALESCE(i.assigned_to,l.assigned_to,i.created_by),i.lead_id INTO assignee,linked FROM invoices i LEFT JOIN leads l ON l.id=i.lead_id WHERE i.id=(rowdata->>'invoice_id')::uuid;path:='/invoices';caption:='Payment';
  ELSIF TG_TABLE_NAME='crm_roles' THEN path:='/master/roles';caption:='Role permissions';
  ELSE path:='/settings';caption:='Workspace settings'; END IF;
  description:=caption||' '||lower(TG_OP)||': '||COALESCE(rowdata->>'name',rowdata->>'label',rowdata->>'quote_number',rowdata->>'invoice_number',rowdata->>'title','record');event:=gen_random_uuid()::text;
  INSERT INTO crm_notifications(user_id,event_key,lead_id,title,body,target_path)
  SELECT u.id,event,linked,caption||' '||lower(TG_OP),description,
   CASE WHEN TG_TABLE_NAME='users' AND u.role IN ('admin','extra_admin') THEN '/admin-users' WHEN TG_TABLE_NAME='crm_roles' AND u.role NOT IN ('admin','extra_admin') THEN '/dashboard' ELSE path END
  FROM users u WHERE u.is_active=true AND (CASE WHEN TG_TABLE_NAME='quotations' THEN crm_has_permission(u.id,'quotations.view') WHEN TG_TABLE_NAME IN ('invoices','payments') THEN crm_has_permission(u.id,'invoices.view') ELSE true END) AND (u.role IN ('admin','extra_admin') OR crm_in_scope(u.id,assignee) OR u.id=supervisor OR (TG_TABLE_NAME='crm_roles' AND u.role=rowdata->>'id'))
  ON CONFLICT(user_id,event_key) DO NOTHING;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
 END $$;
CREATE TRIGGER crm_account_activity AFTER UPDATE OR DELETE ON users FOR EACH ROW EXECUTE FUNCTION crm_record_activity();
CREATE TRIGGER crm_quotation_activity AFTER INSERT OR UPDATE OR DELETE ON quotations FOR EACH ROW EXECUTE FUNCTION crm_record_activity();
CREATE TRIGGER crm_invoice_activity AFTER INSERT OR UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION crm_record_activity();
CREATE TRIGGER crm_payment_activity AFTER INSERT OR UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION crm_record_activity();
CREATE TRIGGER crm_role_activity AFTER INSERT OR UPDATE OR DELETE ON crm_roles FOR EACH ROW EXECUTE FUNCTION crm_record_activity();
CREATE TRIGGER crm_source_activity AFTER INSERT OR UPDATE OR DELETE ON lead_sources FOR EACH ROW EXECUTE FUNCTION crm_record_activity();
CREATE TRIGGER crm_status_activity AFTER INSERT OR UPDATE OR DELETE ON lead_statuses FOR EACH ROW EXECUTE FUNCTION crm_record_activity();
