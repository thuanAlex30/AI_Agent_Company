-- Invalidation hints only. PostgreSQL coalesces identical payloads per transaction
-- and delivers them after commit. Read receipts and notification outbox stay independent.
CREATE INDEX IF NOT EXISTS notification_pending_seek ON notification_outbox (user_id, notification_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS notification_history_seek ON notifications (user_id, created_at DESC, id DESC);

CREATE OR REPLACE FUNCTION bizops_workspace_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  item jsonb;
  dept text;
  recipient bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN item := to_jsonb(OLD); ELSE item := to_jsonb(NEW); END IF;
  IF TG_TABLE_NAME='notifications' THEN
    PERFORM pg_notify('bizops_workspace', json_build_object('table', TG_TABLE_NAME, 'recipient', item->>'user_id')::text);
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME='ai_tasks' AND TG_OP='UPDATE' AND
     (to_jsonb(OLD) - ARRAY['lease_heartbeat_at','claim_expires_at','updated_at']) =
     (item - ARRAY['lease_heartbeat_at','claim_expires_at','updated_at']) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME='approvals' THEN recipient := (item->>'requester')::bigint; END IF;
  IF TG_TABLE_NAME='attendance' THEN
    SELECT dept_code INTO dept FROM employees WHERE id=(item->>'employee_id')::bigint;
  ELSIF TG_TABLE_NAME IN ('employees','recruitments','sop_tasks','ai_tasks','ai_plans','ai_events') THEN
    dept := item->>'dept_code';
  ELSIF TG_TABLE_NAME IN ('products','stock_moves') THEN
    dept := 'supply';
  ELSIF TG_TABLE_NAME='ai_fallback' THEN
    SELECT to_jsonb(t)->>'dept_code' INTO dept FROM ai_tasks t WHERE t.id=(item->>'task_id')::bigint;
  ELSE
    SELECT dept_code INTO dept FROM resource_dept WHERE table_name=TG_TABLE_NAME AND record_id=(item->>'id')::bigint;
  END IF;
  PERFORM pg_notify('bizops_workspace', json_build_object('table',TG_TABLE_NAME,'dept',dept,'recipient',recipient)::text);
  RETURN NULL;
END;
$$;

-- Defer until the resource_dept mapping and dependent writes are present.
DO $$
DECLARE rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['orders','customers','leads','quotes','contracts','shipments',
    'tickets','debts','payments','purchase_orders','transactions','unallocated_payments',
    'campaigns','employees','attendance','recruitments','sop_tasks','qa_checks','product_features',
    'it_incidents','risks','approvals','products','stock_moves','ai_tasks','ai_fallback','ai_plans','ai_events'] LOOP
    IF to_regclass(rel) IS NOT NULL THEN
      EXECUTE format('CREATE CONSTRAINT TRIGGER workspace_hint AFTER INSERT OR UPDATE OR DELETE ON %I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bizops_workspace_changed()', rel);
    END IF;
  END LOOP;
END;
$$;

CREATE CONSTRAINT TRIGGER inbox_receipt_hint AFTER UPDATE OF read_at OR DELETE ON notifications
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bizops_workspace_changed();
