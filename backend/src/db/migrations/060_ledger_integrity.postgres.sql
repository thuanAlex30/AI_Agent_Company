-- Preserve BIGINT lookups and leading zeroes in product keys.
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS record_key TEXT;
ALTER TABLE audit_log ALTER COLUMN record_id DROP NOT NULL;
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_record_identity;
ALTER TABLE audit_log ADD CONSTRAINT audit_record_identity CHECK (
  (record_id IS NOT NULL AND record_key IS NULL) OR
  (record_id IS NULL AND table_name='products' AND record_key IS NOT NULL AND length(record_key)>0)
);
CREATE INDEX IF NOT EXISTS idx_audit_text_key ON audit_log(table_name,record_key) WHERE record_key IS NOT NULL;

ALTER TABLE approvals ADD COLUMN IF NOT EXISTS contract_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS required_levels TEXT[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_debts_order_ar ON debts(order_id,id) WHERE type='receivable';
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_debt ON payments(debt_id);

-- Historic movements are immutable. Accept legacy issues only with the exact
-- release key and an order release audit in the same transaction timestamp.
ALTER TABLE stock_moves ADD COLUMN IF NOT EXISTS order_id BIGINT REFERENCES orders(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_stock_moves_order ON stock_moves(order_id) WHERE order_id IS NOT NULL;
CREATE OR REPLACE VIEW order_stock_moves AS
  SELECT m.id, m.product_sku, m.type, m.qty, m.ref_code, m.idempotency_key,
         m.created_by, m.created_at, m.reversal_of, m.order_id
    FROM stock_moves m WHERE m.order_id IS NOT NULL
  UNION ALL
  SELECT m.id, m.product_sku, m.type, m.qty, m.ref_code, m.idempotency_key,
         m.created_by, m.created_at, m.reversal_of, o.id AS order_id
    FROM stock_moves m JOIN orders o ON o.code=m.ref_code
   WHERE m.order_id IS NULL AND m.type='out' AND m.reversal_of IS NULL
     AND o.released_at IS NOT NULL
     AND m.idempotency_key = 'stk-rel-' || o.id || '-' || m.product_sku || '-' ||
                             substring(m.idempotency_key FROM '([1-9][0-9]*)$')
     AND EXISTS (SELECT 1 FROM audit_log a WHERE a.table_name='orders' AND a.record_id=o.id
                   AND a.action='update' AND a.created_at=m.created_at
                   AND a.old_json='{"released_at":null}' AND starts_with(a.new_json, '{"released_at":'));

-- One source credit can pay several orders. Each immutable payment belongs
-- to at most one statement line. Its debt, order and amount stay in payments.
CREATE TABLE IF NOT EXISTS bank_payment_allocations (
  id BIGSERIAL PRIMARY KEY,
  bank_ref TEXT NOT NULL REFERENCES transactions(bank_ref) ON DELETE RESTRICT,
  payment_id BIGINT NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bank_payment_allocations_ref ON bank_payment_allocations(bank_ref);

-- Recover only identifiable receipts. Never infer a link from amount alone.
INSERT INTO bank_payment_allocations(bank_ref,payment_id)
SELECT t.bank_ref,p.id FROM unallocated_payments u
  JOIN transactions t ON t.bank_ref=u.bank_ref
  JOIN payments p ON p.id=u.payment_id
 WHERE p.amount>0 AND p.amount<=t.amount
ON CONFLICT(payment_id) DO NOTHING;
INSERT INTO bank_payment_allocations(bank_ref,payment_id)
SELECT t.bank_ref,p.id FROM transactions t
  JOIN payments p ON p.idempotency_key='webhook-' || t.bank_ref || '-alloc'
  JOIN unallocated_payments u ON u.bank_ref=t.bank_ref AND u.order_id=p.order_id
 WHERE p.actor='webhook' AND p.amount>0 AND p.amount<t.amount
   AND p.note='Webhook ' || t.bank_ref || ' (phan bo mot phan)'
ON CONFLICT(payment_id) DO NOTHING;
INSERT INTO bank_payment_allocations(bank_ref,payment_id)
SELECT t.bank_ref,p.id FROM transactions t
  JOIN payments p ON p.idempotency_key IN ('webhook-' || t.bank_ref, 'recon-' || t.bank_ref, 'manual-match-' || t.id)
 WHERE t.status='matched' AND t.matched_order_id IS NOT DISTINCT FROM p.order_id AND p.amount=t.amount AND p.amount>0
   AND ((p.actor='webhook' AND p.note='Webhook ' || t.bank_ref) OR
        (p.actor='reconcile' AND p.note='Auto-match ' || t.bank_ref) OR
        p.note='Ghép tay ' || t.bank_ref)
ON CONFLICT(payment_id) DO NOTHING;
-- Repair the unmatched-CSV/excess-webhook case without overwriting any
-- historical primary order already recorded by finance.
UPDATE transactions t SET status='matched', matched_order_id=p.order_id
  FROM bank_payment_allocations a JOIN payments p ON p.id=a.payment_id
 WHERE a.bank_ref=t.bank_ref AND t.status='unmatched' AND t.matched_order_id IS NULL
   AND p.actor='webhook' AND p.order_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM bank_payment_allocations b WHERE b.bank_ref=a.bank_ref AND b.payment_id<a.payment_id);
