CREATE OR REPLACE FUNCTION crm_has_permission(actor UUID, permission TEXT) RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
 SELECT COALESCE((SELECT u.role IN ('admin','extra_admin') OR
  (u.role IN ('manager','sales_executive') AND permission IN ('leads.view','quotations.view','invoices.view')) OR
  EXISTS(SELECT 1 FROM crm_roles r WHERE r.id=u.role AND r.permissions ? permission)
 FROM users u WHERE u.id=actor AND u.is_active=true),false);
$$;
CREATE OR REPLACE FUNCTION crm_emit_lead_notification(lead UUID, event TEXT, heading TEXT, detail TEXT, previous_assignee UUID DEFAULT NULL) RETURNS VOID LANGUAGE SQL AS $$
 INSERT INTO crm_notifications(user_id,event_key,lead_id,title,body)
 SELECT u.id,event,l.id,heading,detail FROM leads l CROSS JOIN users u
 WHERE l.id=lead AND u.is_active=true AND crm_has_permission(u.id,'leads.view') AND (u.role IN ('admin','extra_admin') OR crm_in_scope(u.id,l.assigned_to) OR crm_in_scope(u.id,previous_assignee))
 ON CONFLICT(user_id,event_key) DO NOTHING;
$$;
CREATE OR REPLACE FUNCTION crm_protect_last_owner() RETURNS TRIGGER LANGUAGE plpgsql AS $$
 BEGIN
 IF OLD.is_active AND OLD.role IN ('admin','extra_admin') THEN
  IF TG_OP='DELETE' OR NOT NEW.is_active OR NEW.role NOT IN ('admin','extra_admin') THEN
   PERFORM pg_advisory_xact_lock(hashtext('crm_active_owner_accounts'));
   IF NOT EXISTS(SELECT 1 FROM users WHERE id<>OLD.id AND is_active=true AND role IN ('admin','extra_admin')) THEN RAISE EXCEPTION 'At least one active administrator must remain' USING ERRCODE='23514';END IF;
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;ELSE RETURN NEW;END IF;
 END $$;
CREATE TRIGGER crm_last_owner BEFORE UPDATE OR DELETE ON users FOR EACH ROW EXECUTE FUNCTION crm_protect_last_owner();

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
