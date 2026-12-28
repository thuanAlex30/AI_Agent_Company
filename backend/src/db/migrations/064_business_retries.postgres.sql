ALTER TABLE debts ADD COLUMN IF NOT EXISTS payable_key TEXT;
ALTER TABLE debts ADD COLUMN IF NOT EXISTS payable_request JSONB;
CREATE UNIQUE INDEX IF NOT EXISTS uq_debts_payable_key ON debts(payable_key) WHERE payable_key IS NOT NULL;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS receipt_key TEXT;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS receipt_request JSONB;
CREATE UNIQUE INDEX IF NOT EXISTS uq_po_receipt_key ON purchase_orders(receipt_key) WHERE receipt_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transactions_unmatched_id ON transactions(id) WHERE status='unmatched';
