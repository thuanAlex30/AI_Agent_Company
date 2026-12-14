-- 019_business_kg_provenance.postgres.sql
-- V15 §9: node cua business knowledge graph cung phai co PROVENANCE (nguon tao,
-- thoi diem) nhu edge. Thuan bo sung, idempotent.
ALTER TABLE business_kg_nodes ADD COLUMN IF NOT EXISTS provenance JSONB NULL;
CREATE INDEX IF NOT EXISTS idx_business_kg_nodes_source ON business_kg_nodes(source_table, source_id);
