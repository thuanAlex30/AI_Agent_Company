-- Shared ACLs. Managed deployments validate existing logins instead of altering them.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- Khong superuser/createdb/createrole/bypassrls (chong leo thang quyen).
-- local-only begin
ALTER ROLE agent_ro NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
-- local-only end

REVOKE ALL ON DATABASE __DATABASE__ FROM agent_ro;
REVOKE ALL ON SCHEMA public FROM agent_ro;
GRANT CONNECT ON DATABASE __DATABASE__ TO agent_ro;
GRANT USAGE ON SCHEMA public TO agent_ro;

-- ---------------------------------------------------------------------------
-- 2. ALLOWLIST DOC cho agent — liet ke TUNG BANG, khong dung
--    "GRANT SELECT ON ALL TABLES" (se cap quyen ca bang nhay cam tao sau).
--
--    Truoc khi GRANT, thu hoi de chac chan khong con quyen thua tu lan chay
--    truoc (idempotent theo huong an toan: thu hoi roi cap lai dung).
-- ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM agent_ro;

GRANT SELECT ON
  -- catalog / storefront (cong khai)
  products, product_features, product_combos, product_prices,
  services, banners, promotions,
  -- don hang (KHONG co du lieu thanh toan chi tiet)
  orders, order_items, shipments,
  -- khach hang: CHI qua view da che PII (xem muc 3)
  -- kho
  stock_moves, suppliers, purchase_orders,
  -- CSKH / QA (khong nhay cam)
  tickets, ratings, messages, qa_checks, sop_tasks,
  -- marketing
  campaigns, leads, quotes, contracts,
  -- van hanh khac
  approvals, risks, it_incidents, departments,
  -- kien thuc truy xuat (v15.3): agent CHI DOC, khong ghi.
  -- Ghi do job ingest (scripts/ingest-knowledge.js) chay bang role backend_rw.
  kb_chunks
TO agent_ro;

-- View che PII: agent can ten khach de tra loi "don cua ai" nhung KHONG can
-- so dien thoai/day du email (tranh ro ri khi prompt-injection).
CREATE OR REPLACE VIEW customers_public_view AS
SELECT
  id,
  code,
  name,
  -- Che mot phan: 0901234567 -> 090***4567 (du de nhan dien, khong du de goi).
  CASE WHEN length(coalesce(phone,'')) >= 7
       THEN left(phone, 3) || '***' || right(phone, 4)
       ELSE NULL END AS phone_masked,
  CASE WHEN email IS NULL OR position('@' in email) = 0 THEN NULL
       ELSE left(email, 1) || '***' || substring(email from position('@' in email))
  END AS email_masked,
  type,
  NULL::text AS address,
  created_at
FROM customers;

GRANT SELECT ON customers_public_view TO agent_ro;
-- Chan doc bang goc: agent chi thay view da che.
REVOKE ALL ON customers FROM agent_ro;

-- ---------------------------------------------------------------------------
-- 2b. QUYEN GHI GIOI HAN cho agent — CHI cac bang nghiep vu CSKH.
--
-- Agent thuc su phai ghi: tao ticket, danh gia, ghi tin nhan, gan phong ban,
-- va ghi audit_log (bat buoc de truy vet moi hanh dong AI). KHONG co quyen
-- ghi tren: don hang, tai chinh, nhan su, users, kho.
--
-- Day la "least privilege theo chuc nang", khong phai read-only tuyet doi:
-- prompt-injection co the tao rac ticket nhung KHONG THE sua don hang hay
-- chuyen tien.
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT ON tickets TO agent_ro;
GRANT UPDATE (status, priority, assignee, first_response_at, resolved_at,
              reopen_count, updated_at, subject, content, sla_due) ON tickets TO agent_ro;
GRANT SELECT, INSERT ON ratings TO agent_ro;
GRANT SELECT, INSERT ON messages TO agent_ro;
GRANT SELECT, INSERT ON resource_dept TO agent_ro;
GRANT INSERT ON audit_log TO agent_ro;
GRANT SELECT (id) ON audit_log TO agent_ro;
-- Audit la append-only: khong sua/xoa du lieu dieu tra.
REVOKE UPDATE, DELETE ON audit_log FROM agent_ro;
-- BIGSERIAL INSERT can USAGE/SELECT tren sequence tuong ung; khong cap
-- USAGE tren moi sequence (chi 4 sequence cua bang duoc phep ghi).
GRANT USAGE, SELECT ON SEQUENCE tickets_id_seq, ratings_id_seq,
  messages_id_seq, audit_log_id_seq TO agent_ro;

-- ---------------------------------------------------------------------------
-- 3. ROLE backend_rw — toan quyen schema public cua DB nay, NHUNG khong tao
--    duoc database/role khac (chong leo thang qua CREATE ROLE).
-- ---------------------------------------------------------------------------


-- local-only begin
ALTER ROLE backend_rw NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
-- local-only end

GRANT CONNECT ON DATABASE __DATABASE__ TO backend_rw;
REVOKE CREATE ON SCHEMA public FROM backend_rw;
GRANT USAGE ON SCHEMA public TO backend_rw;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM backend_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO backend_rw;
REVOKE ALL ON notification_outbox_archive FROM backend_rw, agent_ro;
REVOKE DELETE ON notification_outbox FROM backend_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO backend_rw;
GRANT EXECUTE ON FUNCTION public.agent_budget_reserve(date,text,text,text,text,bigint,bigint,bigint),
  public.agent_budget_settle(date,text,text,bigint,bigint,bigint,boolean),
  public.agent_budget_release(date,text,text) TO agent_ro;

-- local-only begin
ALTER DEFAULT PRIVILEGES FOR ROLE backend_rw IN SCHEMA public
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM backend_rw;
-- local-only end

-- ---------------------------------------------------------------------------
-- 4. Chan tuong minh: neu ai do cap SELECT ON ALL TABLES, cac lenh nay thu hoi.
-- ---------------------------------------------------------------------------
REVOKE ALL ON users, refresh_tokens, user_activation_tokens, login_throttles,
  employees, attendance, recruitments, trainings,
  debts, payments, transactions, expenses, budgets,
  order_lookup_tokens, unallocated_payments,
  notification_outbox, import_batches, import_rows,
  provisioning_batches, provisioning_results,
  pay_webhook_logs, reminder_log, notifications, notification_preferences
FROM agent_ro;

-- local-only begin
COMMENT ON ROLE agent_ro IS
  'AI agent — allowlist doc + ghi gioi han (tickets/messages/ratings/audit). Khong co quyen tren users/employees/debts/payments.';
COMMENT ON ROLE backend_rw IS
  'Backend ERP — toan quyen schema public cua DB nay, khong tao duoc role/database khac.';
-- local-only end
COMMENT ON VIEW customers_public_view IS
  'View che PII cho AI agent: phone/email da mask.';
