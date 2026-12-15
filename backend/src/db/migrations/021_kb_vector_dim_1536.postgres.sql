-- 021_kb_vector_dim_1536.postgres.sql
-- V16: doi embedding provider (bo OpenAI) + dam bao chieu vector dung voi
-- model embedding moi.
--
-- BOI CANH: 020 tao kb_chunks.embedding vector(1536) (text-embedding-3-small cua
-- OpenAI). Tu v16, embedding do src/ai/embeddings.js tao: mac dinh hash n-gram
-- da ngu chay local (EMBEDDING_DIM=1536), hoac 1 dich vu embedding da ngu tu
-- host (EMBEDDING_PROVIDER=http). Neu model HTTP co chieu KHAC 1536 thi doi
-- EMBEDDING_DIM va sua cot bang migration nay (pgvector khong tu doi chieu).
--
-- AN TOAN:
--   - Chi lam khi cot dung la kieu vector (co pgvector).
--   - Neu chieu da dung thi KHONG lam gi (idempotent).
--   - Doi chieu => XOA vector cu (khong the dung lai: khac khong gian vector)
--     nhung GIU text/title/content_hash, roi agent re-embed bang:
--         npm run ingest -- --reembed
--     Trong luc chua re-embed, rag.js tu fallback keyword (khong hong chat).
--   - Khong xoa chunk, khong doi scope => phan tach public/internal giu nguyen.
--
-- ROLLBACK: chay lai migration 020 khong the tu dong (schema_migrations giu
-- checksum). Cach rollback thu cong:
--   ALTER TABLE kb_chunks ALTER COLUMN embedding TYPE vector(<chieu cu>) USING NULL;
--   (sau do re-embed lai bang model cu) — hoac phuc hoi tu backup.
--
-- QUYEN: agent_ro chi SELECT; ingest chay bang role backend_rw (da co quyen
-- sua bang nay tu 020). Khong cap them quyen.

DO $$
DECLARE
  v_dim CONSTANT INTEGER := 1536; -- phai khop EMBEDDING_DIM cua agent_svc
  cur_dim INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
    RAISE NOTICE 'pgvector khong co: bo qua doi chieu embedding (keyword RAG van chay)';
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'kb_chunks' AND column_name = 'embedding' AND udt_name = 'vector'
  ) THEN
    RAISE NOTICE 'kb_chunks.embedding khong phai kieu vector: bo qua';
    RETURN;
  END IF;
  -- Chieu hien tai doc tu atttypmod (pgvector luu so chieu o day).
  SELECT atttypmod INTO cur_dim
    FROM pg_attribute
   WHERE attrelid = 'kb_chunks'::regclass AND attname = 'embedding';
  IF cur_dim = v_dim THEN
    RAISE NOTICE 'kb_chunks.embedding da la vector(%): khong doi', v_dim;
    RETURN;
  END IF;
  RAISE NOTICE 'doi embedding % -> % chieu: xoa vector cu, giu text (re-embed sau)', cur_dim, v_dim;
  -- Index HNSW phu thuoc cot => phai bo truoc khi doi kieu.
  DROP INDEX IF EXISTS idx_kb_chunks_embedding;
  -- USING NULL: vector cu thuoc khong gian khac, khong the dung lai.
  EXECUTE format('ALTER TABLE kb_chunks ALTER COLUMN embedding TYPE vector(%s) USING NULL', v_dim);
  CREATE INDEX IF NOT EXISTS idx_kb_chunks_embedding
    ON kb_chunks USING hnsw (embedding vector_cosine_ops);
END $$;
