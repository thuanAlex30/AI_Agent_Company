-- ============================================================================
-- 027_actor_provenance.postgres.sql  (V17.957 · AI-01)
--
-- Truoc: `gateway.execute({ selfRequested })` nhan mot BOOLEAN TU CALLER. Khong
-- noi nao tinh gia tri nay (luon false) => guard chong tu duyet khong bao gio
-- chay; va neu co tinh o client thi do la thu do client quyet dinh.
--
-- Sau: ai_actions ghi RO provenance (ai khoi tao, ai thuc thi, thay mat ai) va
-- co cot `self_requested` do BACKEND tinh tu du lieu that, khong tu request.
-- ============================================================================

ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS initiated_by_user BIGINT NULL REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS actor_agent TEXT NULL;
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS self_requested BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS correlation_id TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_ai_actions_provenance ON ai_actions(initiated_by_user, actor_agent, created_at DESC);
