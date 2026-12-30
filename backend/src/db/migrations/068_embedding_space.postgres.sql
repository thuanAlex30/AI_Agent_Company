-- Existing embeddings have no trustworthy model provenance.
ALTER TABLE kb_chunks ADD COLUMN IF NOT EXISTS embedding_space TEXT;
