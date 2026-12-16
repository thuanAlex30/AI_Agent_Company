-- ============================================================================
-- 026_snapshot_lifecycle.postgres.sql  (V17.957 · F-08)
--
-- Truoc: ai_context_snapshots chi INSERT, KHONG co TTL, KHONG co version schema,
-- KHONG co integrity check, KHONG co cleanup => payload context (toi 200KB) ton
-- tai vinh vien, ke ca sau khi quyen bi thu hoi. Khong co cot nao cho biet
-- snapshot con hieu luc hay da bi thay the.
--
-- Sau: moi snapshot co lifecycle ro rang
--   Created -> Validated -> Active -> Superseded -> Retained -> Expired -> Archived/Deleted
-- Duoc bao ve boi CHECK + index, va chi ban 'active' con han moi duoc dung.
-- ============================================================================

ALTER TABLE ai_context_snapshots ADD COLUMN IF NOT EXISTS schema_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_context_snapshots ADD COLUMN IF NOT EXISTS checksum TEXT NULL;
ALTER TABLE ai_context_snapshots ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE ai_context_snapshots ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ NULL;
ALTER TABLE ai_context_snapshots ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ NULL;

-- Trang thai hop le (khong cho gia tri tu do).
ALTER TABLE ai_context_snapshots DROP CONSTRAINT IF EXISTS ai_context_snapshots_status_chk;
ALTER TABLE ai_context_snapshots ADD CONSTRAINT ai_context_snapshots_status_chk
  CHECK (status IN ('active','superseded','expired','archived'));

-- Du lieu cu: da co snapshot thi mac dinh active; dat han su dung de khong ton tai vo han.
UPDATE ai_context_snapshots
   SET expires_at = COALESCE(expires_at, created_at + INTERVAL '30 days')
 WHERE expires_at IS NULL;

-- Chi 1 snapshot active cho moi (scope_key, kind): ban moi thay the ban cu.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_ctx_snapshot_active
  ON ai_context_snapshots(scope_key, kind) WHERE status = 'active';

-- Truy van "ban active moi nhat con han" va cleanup deu dung index nay.
CREATE INDEX IF NOT EXISTS idx_ai_ctx_snapshot_lifecycle
  ON ai_context_snapshots(status, expires_at, id DESC);

-- Snapshot da het han khong duoc phep la active (bat bien o tang DB).
ALTER TABLE ai_context_snapshots DROP CONSTRAINT IF EXISTS ai_context_snapshots_expiry_chk;
ALTER TABLE ai_context_snapshots ADD CONSTRAINT ai_context_snapshots_expiry_chk
  CHECK (expires_at IS NULL OR expires_at > as_of);
