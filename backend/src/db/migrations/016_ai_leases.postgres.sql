-- 016_ai_leases.postgres.sql
-- Thue/lease cho event queue va task worker (Giai doan 3 & 4).
--
-- LO HONG CU (015 khong co cot lease):
--   - ai_events.status='processing' khong co han: process chet => event ket vinh vien.
--   - ai_tasks khong co "ai dang giu task": 2 worker cung nhip co the thuc thi 1 task
--     hai lan (gateway idempotency chi chan o muc action, khong chan viec chay lai
--     buoc chuan bi/xac minh).
--   - Khong co attempts/last_error => retry vo han, khong biet task hong vi gi.
-- THUAN BO SUNG, idempotent: chay lai nhieu lan khong doi du lieu.

ALTER TABLE ai_events ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ NULL;
ALTER TABLE ai_events ADD COLUMN IF NOT EXISTS locked_by TEXT NULL;

ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS claimed_by TEXT NULL;
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS claim_expires_at TIMESTAMPTZ NULL;
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS last_error TEXT NULL;
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ NULL;

-- Index cho claim: chi quet task dang mo, uu tien cai cu.
CREATE INDEX IF NOT EXISTS idx_ai_tasks_claim
  ON ai_tasks(status, claim_expires_at, next_retry_at) WHERE status IN ('assigned','accepted','in_progress');

-- Index cho reclaim event: processing qua han.
CREATE INDEX IF NOT EXISTS idx_ai_events_lease
  ON ai_events(status, locked_until) WHERE status = 'processing';
