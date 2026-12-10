-- 009_order_status_split.postgres.sql (PostgreSQL)
-- PHASE 4 (A1/A2/A12): xem 009_order_status_split.sql de biet ly do.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfillment_status TEXT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status TEXT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ NULL;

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
  ELSE 'draft' END
WHERE fulfillment_status IS NULL;

UPDATE orders SET released_at = COALESCE(created_at, CURRENT_TIMESTAMP)
WHERE released_at IS NULL
  AND (EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = orders.id)
       OR EXISTS (SELECT 1 FROM stock_moves m WHERE m.ref_code = orders.code));

UPDATE orders SET payment_status = CASE
  WHEN status = 'refunded' THEN 'refunded'
  WHEN amount > 0 AND (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.order_id = orders.id) >= amount THEN 'paid'
  WHEN (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.order_id = orders.id) > 0 THEN 'partial'
  ELSE 'unpaid' END
WHERE payment_status IS NULL;

UPDATE orders SET fulfillment_status = 'draft' WHERE fulfillment_status IS NULL;
UPDATE orders SET payment_status = 'unpaid' WHERE payment_status IS NULL;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS chk_orders_fulfillment;
ALTER TABLE orders ADD CONSTRAINT chk_orders_fulfillment
  CHECK (fulfillment_status IS NULL OR fulfillment_status IN ('draft','pending_approval','approved','in_progress','delivered','cancelled','rejected'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS chk_orders_payment;
ALTER TABLE orders ADD CONSTRAINT chk_orders_payment
  CHECK (payment_status IS NULL OR payment_status IN ('unpaid','partial','paid','refunded'));

CREATE INDEX IF NOT EXISTS idx_orders_fulfillment ON orders(fulfillment_status);
CREATE INDEX IF NOT EXISTS idx_orders_payment ON orders(payment_status);

ALTER TABLE stock_moves ADD COLUMN IF NOT EXISTS reversal_of BIGINT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_moves_reversal ON stock_moves(reversal_of) WHERE reversal_of IS NOT NULL;

CREATE TABLE IF NOT EXISTS unallocated_payments (
  id BIGSERIAL PRIMARY KEY,
  bank_ref TEXT UNIQUE NOT NULL,
  order_id BIGINT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  amount BIGINT NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','bank','ewallet')),
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held','allocated','refund_queued','refunded')),
  payment_id BIGINT NULL,
  note TEXT NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  allocated_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_unalloc_status ON unallocated_payments(status);
CREATE INDEX IF NOT EXISTS idx_unalloc_order ON unallocated_payments(order_id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS approval_level TEXT NULL;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS decision_note TEXT NULL;
-- Don tu storefront khong co user tao (created_by NULL) => requester co the NULL.
ALTER TABLE approvals ALTER COLUMN requester DROP NOT NULL;

-- Mo rong CHECK ref_type de chap nhan 'order'.
ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_ref_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_ref_type_check
  CHECK (ref_type IN ('contract','purchase_order','expense','leave','discount','order'));
CREATE INDEX IF NOT EXISTS idx_approvals_ref ON approvals(ref_type, ref_id);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
