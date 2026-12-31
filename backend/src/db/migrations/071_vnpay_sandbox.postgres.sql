-- Test receipts never post to orders, payments, stock or the receivables ledger.
CREATE TABLE IF NOT EXISTS vnpay_sandbox (
  ref varchar(32) PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('local','sandbox')),
  request_id uuid NOT NULL UNIQUE,
  amount bigint NOT NULL CHECK (amount BETWEEN 1 AND 9999999999),
  items jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','success','cancelled','failed','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  resolved_at timestamptz,
  transaction_no text,
  response_code varchar(2)
);
CREATE UNIQUE INDEX IF NOT EXISTS vnpay_sandbox_success_tx ON vnpay_sandbox(mode,transaction_no)
  WHERE state='success';
