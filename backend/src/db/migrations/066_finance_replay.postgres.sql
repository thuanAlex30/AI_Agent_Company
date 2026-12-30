-- Only committed operations are visible to a retry. Existing financial
-- records have no reliable request identity and are never inferred here.
CREATE TABLE IF NOT EXISTS finance_operations (
  operation TEXT NOT NULL,
  operation_key TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  request JSONB NOT NULL,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (operation, operation_key)
);
CREATE INDEX IF NOT EXISTS idx_payments_expense ON payments(expense_id) WHERE expense_id IS NOT NULL;
