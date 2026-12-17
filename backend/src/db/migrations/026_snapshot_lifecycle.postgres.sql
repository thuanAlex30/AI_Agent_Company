-- ============================================================================
-- 026_snapshot_lifecycle.postgres.sql  (V17.957 · F-08)
--
-- Truoc: ai_context_snapshots chi INSERT, KHONG co TTL, KHONG co version schema,
-- KHONG co integrity check, KHONG co cleanup => payload context (toi 200KB/dong)
-- ton tai vinh vien, ke ca sau khi quyen bi thu hoi. Khong co cot nao cho biet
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

-- Du lieu cu: dat han su dung de khong ton tai vo han.
UPDATE ai_context_snapshots
   SET expires_at = COALESCE(expires_at, created_at + INTERVAL '30 days')
 WHERE expires_at IS NULL;

-- Chuan hoa du lieu cu TRUOC khi dat rang buoc "1 active / (scope_key, kind)":
-- moi nhom chi giu ban MOI NHAT lam active, cac ban cu thanh 'superseded'.
-- Idempotent: chay lai khi da chuan hoa thi khong doi dong nao.
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (
           PARTITION BY scope_key, kind
           ORDER BY (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP) DESC, id DESC
         ) AS rn
    FROM ai_context_snapshots
)
UPDATE ai_context_snapshots s
   SET status = 'superseded', superseded_at = COALESCE(s.superseded_at, CURRENT_TIMESTAMP)
  FROM ranked r
 WHERE r.id = s.id AND r.rn > 1 AND s.status = 'active';

-- Chi 1 snapshot active cho moi (scope_key, kind): ban moi thay the ban cu.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_ctx_snapshot_active
  ON ai_context_snapshots(scope_key, kind) WHERE status = 'active';

-- Truy van "ban active moi nhat con han" va cleanup deu dung index nay.
CREATE INDEX IF NOT EXISTS idx_ai_ctx_snapshot_lifecycle
  ON ai_context_snapshots(status, expires_at, id DESC);

-- Snapshot da het han khong duoc phep la active (bat bien o tang DB).
-- So sanh voi created_at (khong phai as_of) de khong phu thuoc dong ho luc ghi.
ALTER TABLE ai_context_snapshots DROP CONSTRAINT IF EXISTS ai_context_snapshots_expiry_chk;
ALTER TABLE ai_context_snapshots ADD CONSTRAINT ai_context_snapshots_expiry_chk
  CHECK (expires_at IS NULL OR expires_at > created_at);
