-- 020_kb_vector.postgres.sql
-- V15.3: RETRIEVAL THAT bang pgvector.
--
-- Truoc day agent truy xuat knowledge bang dem trung tu khoa (keyword overlap):
-- khong hieu duoc cau hoi dien dat khac chu, va van ban dai lam loang diem.
-- Nay chunk duoc embed (text-embedding-3-small, 1536 chieu) va luu o day de
-- truy van theo cosine similarity, ket hop voi keyword (hybrid).
--
-- QUYEN: agent_svc chay bang role `agent_ro` va CHI duoc SELECT bang nay
-- (xem db/roles.sql muc 2). Ingest/ghi do job van hanh chay bang role backend_rw.
--
-- TUONG THICH MOI TRUONG: extension `vector` co the khong co san (may dev, PG
-- cai dat khong kem pgvector). Khi do bang van duoc tao nhung KHONG co cot
-- embedding kieu vector va KHONG co index HNSW; agent tu fallback ve keyword
-- (src/rag.js). Khong bao gio lam hong migration vi thieu extension.

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS vector;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pgvector khong cai duoc (%): kb_chunks se khong co embedding vector', SQLERRM;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
    CREATE TABLE IF NOT EXISTS kb_chunks (
      id BIGSERIAL PRIMARY KEY,
      scope TEXT NOT NULL DEFAULT 'internal' CHECK (scope IN ('internal', 'public')),
      source TEXT NOT NULL,
      title TEXT NULL,
      body TEXT NOT NULL,
      content_hash TEXT NULL,
      embedding vector(1536) NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (scope, source)
    );
    -- HNSW + cosine: do chinh xac cao voi du lieu it thay doi (knowledge tinh).
    CREATE INDEX IF NOT EXISTS idx_kb_chunks_embedding
      ON kb_chunks USING hnsw (embedding vector_cosine_ops);
  ELSE
    -- Fallback: giu nguyen bang de ingest van ghi duoc text + hash (keyword RAG
    -- doc truc tiep tu file, bang nay chi la duong vector).
    CREATE TABLE IF NOT EXISTS kb_chunks (
      id BIGSERIAL PRIMARY KEY,
      scope TEXT NOT NULL DEFAULT 'internal' CHECK (scope IN ('internal', 'public')),
      source TEXT NOT NULL,
      title TEXT NULL,
      body TEXT NOT NULL,
      content_hash TEXT NULL,
      embedding TEXT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (scope, source)
    );
  END IF;
END $$;

-- Loc theo scope la bat buoc o moi truy van (chat public chi duoc scope='public').
CREATE INDEX IF NOT EXISTS idx_kb_chunks_scope ON kb_chunks(scope);
