-- 022_claim_fencing.postgres.sql
-- FENCING TOKEN cho task worker (V17.957 · F-01/F-06).
--
-- LO HONG CU:
--   worker.claimTask() da nguyen tu, nhung MOI ghi sau do (releaseClaim,
--   noteFailure, nhanh loi trong runTask) chi UPDATE ... WHERE id=?, khong kem
--   dieu kien "toi van la chu claim". Kich ban that:
--     A claim -> lease het han (A treo/GC/mang cham) -> B claim lai
--     -> A tinh day va ghi claimed_by=NULL => xoa lease cua B.
--   Hien dien: B van chay trong khi task co the bi C claim lan nua => 2 worker
--   cung thuc thi 1 task; attempts bi nhieu; fallback co the mo sai.
--
-- CACH SUA:
--   - `claim_generation` tang don dieu MOI lan claim thanh cong (fencing token).
--     Khong bao gio reset ve gia tri cu khi release/retry.
--   - `lease_heartbeat_at`: lan cuoi worker con song duoc xac nhan.
--   - Moi ghi cua worker phai kem `AND claimed_by=? AND claim_generation=?`.
--
-- THUAN BO SUNG, idempotent: chay lai nhieu lan khong doi du lieu.

ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS claim_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS lease_heartbeat_at TIMESTAMPTZ NULL;
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS stale_attempts INTEGER NOT NULL DEFAULT 0;

-- Index cho heartbeat/reclaim: chi quet task dang co lease.
CREATE INDEX IF NOT EXISTS idx_ai_tasks_lease
  ON ai_tasks(claim_expires_at) WHERE claim_expires_at IS NOT NULL;

-- Backfill: task dang co claim (khong the co generation cu) duoc coi la generation 1
-- de moi so sanh sau day la nhat quan. Chi ap dung cho dong con claimed_by.
UPDATE ai_tasks SET claim_generation = 1
 WHERE claimed_by IS NOT NULL AND claim_generation = 0;
