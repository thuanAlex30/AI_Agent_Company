-- V19.35: database-level idempotency cho AI event -> plan / finding / token ledger.
-- Forward-only, khong sua/xoa migration da ap dung, khong xoa du lieu.
-- 1. Mot event chi duoc phep tao 1 plan. Ranh buoc: moi plan nghiep vu co
--    trigger_event_id rieng (xem order-playbook step de su dung suffix).
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_plans_trigger_event
  ON ai_plans(trigger_event_id) WHERE trigger_event_id IS NOT NULL;

-- 2. Agent finding: stable fingerprint theo business identity + semantics.
--    Khong gop cac su kien khac nhau chi vi van ban tuong tu.
ALTER TABLE ai_findings ADD COLUMN IF NOT EXISTS finding_key TEXT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_findings_fingerprint
  ON ai_findings(agent_key, code, finding_key)
  WHERE agent_key IS NOT NULL AND code IS NOT NULL AND finding_key IS NOT NULL;

-- 3. Daily AI token ledger: cap nhat nguyen tu qua PG, khong process-local.
CREATE TABLE IF NOT EXISTS ai_token_usage_daily (
  usage_day DATE NOT NULL,
  actor_key TEXT NOT NULL,
  model TEXT NOT NULL,
  task TEXT NOT NULL,
  request_key TEXT NOT NULL,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  total_tokens BIGINT NOT NULL DEFAULT 0,
  cost_millicents BIGINT NOT NULL DEFAULT 0,
  estimated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (usage_day, request_key)
);
CREATE INDEX IF NOT EXISTS idx_ai_token_usage_day_actor ON ai_token_usage_daily(usage_day, actor_key);
