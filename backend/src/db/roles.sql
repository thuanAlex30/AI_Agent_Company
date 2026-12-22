-- db/roles.sql — PostgreSQL LEAST PRIVILEGE: tach role Backend va Agent.
--
-- LY DO: ban dau ca `backend` va `agent_svc` deu ket noi bang cung mot role
-- (PG_USER) co toan quyen. Agent la thanh phan AI doc du lieu de tra loi cau
-- hoi, KHONG co ly do gi duoc UPDATE/DELETE don hang, tai chinh hay nhan su.
-- Mot lo hong prompt-injection trong agent => mat toan bo DB.
--
-- CACH DUNG (chay 1 lan, sau migrate lan dau):
--   psql -h $PG_HOST -U $PG_USER -d $PG_DB \
--     -v agent_pw="$PG_AGENT_PASSWORD" -v backend_pw="$PG_BACKEND_PASSWORD" \
--     -f src/db/roles.sql
-- Script idempotent: chay lai nhieu lan khong loi (ALTER thay CREATE).
--
-- Bien bat buoc (dung -v):
--   agent_pw     — mat khau role agent_ro
--   backend_pw   — mat khau role backend_rw (role ma container backend dung)
--   db           — ten database (psql -v db=... HOAC dung :"DBNAME")

\set ON_ERROR_STOP on

-- Ten DB lay tu ket noi hien tai neu khong truyen -v db.
\if :{?db}
\else
  \set db `SELECT current_database()`
\endif

-- ---------------------------------------------------------------------------
-- 1. ROLE agent_ro — CHI DOC, va chi tren allowlist.
--
-- KHONG cap quyen tren:
--   users, refresh_tokens, user_activation_tokens, login_throttles
--     -> chua password_hash / token hash / du lieu chong brute-force.
--   employees, attendance
--     -> chua salary_base (luong) va du lieu ca nhan.
--   debts, payments, transactions, expenses, budgets
--     -> tai chinh: agent khong duoc tra loi ve no/thanh toan cua nguoi khac.
--   audit_log, order_lookup_tokens, unallocated_payments
--     -> dieu tra bao mat / bi mat tra cuu.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agent_ro') THEN
    EXECUTE format('CREATE ROLE agent_ro LOGIN PASSWORD %L', :'agent_pw');
  ELSE
    EXECUTE format('ALTER ROLE agent_ro WITH LOGIN PASSWORD %L', :'agent_pw');
  END IF;
END $$;

-- Khong superuser/createdb/createrole/bypassrls (chong leo thang quyen).
ALTER ROLE agent_ro NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;

REVOKE ALL ON DATABASE :"db" FROM agent_ro;
REVOKE ALL ON SCHEMA public FROM agent_ro;
GRANT CONNECT ON DATABASE :"db" TO agent_ro;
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
  address,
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
GRANT SELECT, INSERT ON audit_log TO agent_ro;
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
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backend_rw') THEN
    EXECUTE format('CREATE ROLE backend_rw LOGIN PASSWORD %L', :'backend_pw');
  ELSE
    EXECUTE format('ALTER ROLE backend_rw WITH LOGIN PASSWORD %L', :'backend_pw');
  END IF;
END $$;

ALTER ROLE backend_rw NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;

GRANT CONNECT ON DATABASE :"db" TO backend_rw;
GRANT USAGE, CREATE ON SCHEMA public TO backend_rw;
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON ALL TABLES IN SCHEMA public TO backend_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO backend_rw;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO backend_rw;

-- Object tao trong tuong lai boi backend_rw (migration) van thuoc backend_rw.
ALTER DEFAULT PRIVILEGES FOR ROLE backend_rw IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLES TO backend_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE backend_rw IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO backend_rw;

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

COMMENT ON ROLE agent_ro IS
  'AI agent — allowlist doc + ghi gioi han (tickets/messages/ratings/audit). Khong co quyen tren users/employees/debts/payments.';
COMMENT ON ROLE backend_rw IS
  'Backend ERP — toan quyen schema public cua DB nay, khong tao duoc role/database khac.';
COMMENT ON VIEW customers_public_view IS
  'View che PII cho AI agent: phone/email da mask.';
