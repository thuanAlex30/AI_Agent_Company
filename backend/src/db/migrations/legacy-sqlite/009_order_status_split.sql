-- 009_order_status_split.sql (SQLite)
-- PHASE 4 (A1/A2/A12): tach 2 truc trang thai doc lap tren don hang
--   fulfillment_status: draft|pending_approval|approved|in_progress|delivered|cancelled|rejected
--   payment_status    : unpaid|partial|paid|refunded
-- Cot `status` cu giu lai lam COT DAN XUAT CHI-DOC (deprecated) de UI cu chay tiep
-- trong 1 phien ban; sales/service.js la noi duy nhat duoc ghi `status`.

ALTER TABLE orders ADD COLUMN fulfillment_status TEXT NULL;
ALTER TABLE orders ADD COLUMN payment_status TEXT NULL;
-- A1: moc da "release" (tru kho + tao shipment + tao cong no) hay chua.
-- Don pending_approval KHONG duoc tru kho; releaseOrder() chi chay 1 lan.
ALTER TABLE orders ADD COLUMN released_at TIMESTAMP NULL;

-- ── Backfill fulfillment_status tu `status` cu ───────────────────────────────
UPDATE orders SET fulfillment_status = CASE status
  WHEN 'draft'            THEN 'draft'
  WHEN 'pending_approval' THEN 'pending_approval'
  WHEN 'pending'          THEN 'approved'
  WHEN 'approved'         THEN 'approved'
  WHEN 'in_progress'      THEN 'in_progress'
  WHEN 'done'             THEN 'delivered'
  WHEN 'partial'          THEN CASE WHEN EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = orders.id AND s.status = 'done') THEN 'delivered' ELSE 'in_progress' END
  WHEN 'paid'             THEN CASE WHEN EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = orders.id AND s.status = 'done') THEN 'delivered' ELSE 'in_progress' END
  WHEN 'cancelled'        THEN 'cancelled'
  WHEN 'refunded'         THEN 'cancelled'
  ELSE 'draft' END;

-- Don da co shipment/kho xuat => da release truoc day (giu nguyen hanh vi cu,
-- khong release lai lan nua khi duyet).
UPDATE orders SET released_at = COALESCE(created_at, CURRENT_TIMESTAMP)
WHERE released_at IS NULL
  AND (EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = orders.id)
       OR EXISTS (SELECT 1 FROM stock_moves m WHERE m.ref_code = orders.code));

-- ── Backfill payment_status tu payments (nguon su that), khong chi tu status ─
UPDATE orders SET payment_status = CASE
  WHEN status = 'refunded' THEN 'refunded'
  WHEN amount > 0 AND (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.order_id = orders.id) >= amount THEN 'paid'
  WHEN (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.order_id = orders.id) > 0 THEN 'partial'
  ELSE 'unpaid' END;

-- Khong bo don nao: gia tri NULL chi con khi dong sai kieu; dat mac dinh an toan.
UPDATE orders SET fulfillment_status = 'draft' WHERE fulfillment_status IS NULL;
UPDATE orders SET payment_status = 'unpaid' WHERE payment_status IS NULL;

-- SQLite khong ho tro ALTER TABLE ... ADD CONSTRAINT => dung TRIGGER lam CHECK.
CREATE TRIGGER IF NOT EXISTS trg_orders_fulfillment_valid_ins
BEFORE INSERT ON orders
WHEN NEW.fulfillment_status IS NOT NULL
 AND NEW.fulfillment_status NOT IN ('draft','pending_approval','approved','in_progress','delivered','cancelled','rejected')
BEGIN SELECT RAISE(ABORT, 'orders.fulfillment_status khong hop le'); END;

CREATE TRIGGER IF NOT EXISTS trg_orders_fulfillment_valid_upd
BEFORE UPDATE OF fulfillment_status ON orders
WHEN NEW.fulfillment_status IS NOT NULL
 AND NEW.fulfillment_status NOT IN ('draft','pending_approval','approved','in_progress','delivered','cancelled','rejected')
BEGIN SELECT RAISE(ABORT, 'orders.fulfillment_status khong hop le'); END;

CREATE TRIGGER IF NOT EXISTS trg_orders_payment_valid_ins
BEFORE INSERT ON orders
WHEN NEW.payment_status IS NOT NULL
 AND NEW.payment_status NOT IN ('unpaid','partial','paid','refunded')
BEGIN SELECT RAISE(ABORT, 'orders.payment_status khong hop le'); END;

CREATE TRIGGER IF NOT EXISTS trg_orders_payment_valid_upd
BEFORE UPDATE OF payment_status ON orders
WHEN NEW.payment_status IS NOT NULL
 AND NEW.payment_status NOT IN ('unpaid','partial','paid','refunded')
BEGIN SELECT RAISE(ABORT, 'orders.payment_status khong hop le'); END;

CREATE INDEX IF NOT EXISTS idx_orders_fulfillment ON orders(fulfillment_status);
CREATE INDEX IF NOT EXISTS idx_orders_payment ON orders(payment_status);

-- ── A3 (Phase 5, dung chung voi Phase 4): dao kho theo ledger ──────────────
-- `reversal_of` tro toi stock_moves goc; UNIQUE => khong dao 2 lan.
ALTER TABLE stock_moves ADD COLUMN reversal_of BIGINT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_moves_reversal ON stock_moves(reversal_of) WHERE reversal_of IS NOT NULL;

-- ── A1: tien nhan truoc khi don duoc duyet (chua phan bo) ────────────────────
CREATE TABLE IF NOT EXISTS unallocated_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_ref TEXT UNIQUE NOT NULL,
  order_id BIGINT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  amount BIGINT NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','bank','ewallet')),
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held','allocated','refund_queued','refunded')),
  payment_id BIGINT NULL,
  note TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  allocated_at TIMESTAMP NULL
);
CREATE INDEX IF NOT EXISTS idx_unalloc_status ON unallocated_payments(status);
CREATE INDEX IF NOT EXISTS idx_unalloc_order ON unallocated_payments(order_id);

-- ── A12: cap duyet do ADMIN cap (khong suy tu chuoi employees.title) ────────
ALTER TABLE users ADD COLUMN approval_level TEXT NULL;

-- ── A12: approvals.note KHONG duoc ghi de khi quyet dinh ────────────────────
ALTER TABLE approvals ADD COLUMN decision_note TEXT NULL;

-- ── A1: approvals ref_type='order' (CHECK cu khong cho phep) ───────────────
-- SQLite khong sua duoc CHECK => tao lai bang (khong ban ghi nao FK toi approvals).
CREATE TABLE IF NOT EXISTS approvals_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_type TEXT NOT NULL CHECK (ref_type IN ('contract','purchase_order','expense','leave','discount','order')),
  ref_id BIGINT NOT NULL,
  requester BIGINT NULL,
  level TEXT NOT NULL CHECK (level IN ('leader','manager','director','cfo','ceo','board','legal')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by BIGINT NULL,
  decided_at TIMESTAMP NULL,
  note TEXT NULL,
  decision_note TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO approvals_new(id, ref_type, ref_id, requester, level, status, decided_by, decided_at, note, decision_note, created_at)
SELECT id, ref_type, ref_id, requester, level, status, decided_by, decided_at, note, NULL, created_at FROM approvals;
DROP TABLE approvals;
ALTER TABLE approvals_new RENAME TO approvals;
CREATE INDEX IF NOT EXISTS idx_approvals_ref ON approvals(ref_type, ref_id);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
