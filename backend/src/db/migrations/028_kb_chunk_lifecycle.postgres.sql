-- ============================================================================
-- 028_kb_chunk_lifecycle.postgres.sql  (V17.957 · AI-02)
--
-- Truoc: kb_chunks khong co trang thai vong doi. Ingest mac dinh KHONG prune
-- (--prune la tuy chon), nen chunk cua tai lieu da bi xoa/thu hoi van nam trong
-- bang va van duoc retrieval vector tra ve. Duong keyword doc thang tu file va
-- cache vinh vien trong process => tai lieu da xoa van tra loi duoc den khi
-- restart. Khong co tombstone, khong co cach loai tru tuc thoi.
--
-- Sau: moi chunk co lifecycle ro rang
--   Active -> Superseded (noi dung doi) -> Revoked (thu hoi) -> Deleted (don dep)
-- Retrieval chi duoc dung chunk 'active'; tombstone co hieu luc NGAY.
-- ============================================================================

ALTER TABLE kb_chunks ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE kb_chunks ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ NULL;
ALTER TABLE kb_chunks ADD COLUMN IF NOT EXISTS revoked_reason TEXT NULL;

ALTER TABLE kb_chunks DROP CONSTRAINT IF EXISTS kb_chunks_status_chk;
ALTER TABLE kb_chunks ADD CONSTRAINT kb_chunks_status_chk
  CHECK (status IN ('active','superseded','revoked','deleted'));

-- Retrieval loc theo (scope, status) => phai co index de khong quet toan bang.
CREATE INDEX IF NOT EXISTS idx_kb_chunks_active ON kb_chunks(scope, status);
