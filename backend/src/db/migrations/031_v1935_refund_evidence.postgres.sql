-- V19.35 (forward-only): G.2 refund evidence ledgers.
-- A negative payment ledger entry is accounting evidence only; the evidence
-- type must make that explicit so verification never claims external settlement.
CREATE TABLE IF NOT EXISTS refund_settlement_evidence (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  order_code TEXT NULL,
  amount BIGINT NOT NULL,
  provider_ref TEXT NULL,
  evidence_type TEXT NOT NULL DEFAULT 'ledger_only'
    CHECK (evidence_type IN ('ledger_only','bank_transfer','cash_disbursement','provider_settlement')),
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT NULL,
  note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_refund_evidence_order ON refund_settlement_evidence(order_id, id DESC);
