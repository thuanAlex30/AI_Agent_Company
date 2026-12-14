-- 018_enterprise_intelligence.postgres.sql
-- V15: lop dieu hanh doanh nghiep tu chu.
--
-- Vong dieu hanh: DATA -> OBSERVE -> REASON -> DIAGNOSE -> DECIDE -> PLAN
--                -> DELEGATE -> EXECUTE -> VERIFY -> LEARN
--
-- Thuan bo sung (additive): khong doi cot cu, khong xoa du lieu, khong tao
-- database thu hai. Moi bang deu co the chay lai (IF NOT EXISTS).

-- ---------------------------------------------------------------------------
-- 1. ai_objectives — muc tieu chien luoc + key results (khong bia so).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_objectives (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  scope TEXT NULL,
  dept_code TEXT NULL REFERENCES departments(code) ON DELETE SET NULL,
  horizon TEXT NOT NULL DEFAULT 'tactical' CHECK (horizon IN ('operational','tactical','strategic')),
  key_results JSONB NULL,
  target_date DATE NULL,
  owner_user BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','achieved','missed','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_objectives_status ON ai_objectives(status, id DESC);

-- ---------------------------------------------------------------------------
-- 2. ai_decisions — DECISION OBJECT: van de, bang chung, nguyen nhan, phuong
--    an, tac dong, rui ro, muc tu chu (0..4), nguoi quyet dinh.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_decisions (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  objective_id BIGINT NULL REFERENCES ai_objectives(id) ON DELETE SET NULL,
  plan_id BIGINT NULL REFERENCES ai_plans(id) ON DELETE SET NULL,
  dept_code TEXT NULL REFERENCES departments(code) ON DELETE SET NULL,
  problem TEXT NOT NULL,
  evidence JSONB NULL,
  root_causes JSONB NULL,
  alternatives JSONB NULL,
  chosen JSONB NULL,
  impact JSONB NULL,
  risks JSONB NULL,
  confidence TEXT NULL CHECK (confidence IN ('verified','strong','weak','hypothesis','unknown')),
  governance_level INTEGER NOT NULL DEFAULT 1 CHECK (governance_level BETWEEN 0 AND 4),
  required_approval BOOLEAN NOT NULL DEFAULT FALSE,
  priority_score NUMERIC(12,2) NOT NULL DEFAULT 0,
  owner_user BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','rejected','executing','done','cancelled','needs_human')),
  decision_source TEXT NOT NULL DEFAULT 'central_ai',
  reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_decisions_status ON ai_decisions(status, governance_level, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_decisions_dept ON ai_decisions(dept_code, id DESC);

-- Ke hoach tro ve quyet dinh sinh ra no + chuoi replanning.
ALTER TABLE ai_plans ADD COLUMN IF NOT EXISTS objective_id BIGINT NULL REFERENCES ai_objectives(id) ON DELETE SET NULL;
ALTER TABLE ai_plans ADD COLUMN IF NOT EXISTS decision_id BIGINT NULL REFERENCES ai_decisions(id) ON DELETE SET NULL;
ALTER TABLE ai_plans ADD COLUMN IF NOT EXISTS parent_plan_id BIGINT NULL REFERENCES ai_plans(id) ON DELETE SET NULL;
ALTER TABLE ai_plans ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_plans ADD COLUMN IF NOT EXISTS horizon TEXT NULL;
ALTER TABLE ai_plans ADD COLUMN IF NOT EXISTS success_criteria JSONB NULL;
ALTER TABLE ai_plans ADD COLUMN IF NOT EXISTS budget_limit BIGINT NULL;
ALTER TABLE ai_plans ADD COLUMN IF NOT EXISTS replanned_from BIGINT NULL REFERENCES ai_plans(id) ON DELETE SET NULL;
ALTER TABLE ai_plans ADD COLUMN IF NOT EXISTS replan_reason TEXT NULL;

-- ---------------------------------------------------------------------------
-- 3. ai_findings — FINDING CO BANG CHUNG: phan biet fact / suy luan / gia thuyet.
--    Moi dong co nguon, thoi diem quan sat, thuc the, thong tin con thieu.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_findings (
  id BIGSERIAL PRIMARY KEY,
  plan_id BIGINT NULL REFERENCES ai_plans(id) ON DELETE CASCADE,
  decision_id BIGINT NULL REFERENCES ai_decisions(id) ON DELETE SET NULL,
  dept_code TEXT NULL REFERENCES departments(code) ON DELETE SET NULL,
  agent_key TEXT NULL,
  finding TEXT NOT NULL,
  code TEXT NULL,
  kind TEXT NOT NULL DEFAULT 'strong_inference'
    CHECK (kind IN ('fact','strong_inference','weak_inference','hypothesis','unknown')),
  confidence NUMERIC(4,3) NULL,
  evidence JSONB NULL,
  source_system TEXT NULL,
  entity_type TEXT NULL,
  entity_id BIGINT NULL,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  missing_information JSONB NULL,
  alternatives JSONB NULL,
  conflict_group TEXT NULL,
  created_by TEXT NOT NULL DEFAULT 'central_ai',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_findings_plan ON ai_findings(plan_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_findings_conflict ON ai_findings(conflict_group);

-- ---------------------------------------------------------------------------
-- 4. ai_context_snapshots — ENTERPRISE CONTEXT luu lai co provenance.
--    fingerprint = hash cua DU LIEU NGUON thuc su dung => cache tu dong vo
--    hieu khi du lieu thay doi (khong co ban sao cu duoc tai su dung).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_context_snapshots (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'context' CHECK (kind IN ('context','reasoning')),
  scope_key TEXT NOT NULL,
  dept_code TEXT NULL REFERENCES departments(code) ON DELETE SET NULL,
  as_of TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  axes JSONB NULL,
  payload JSONB NOT NULL,
  provenance JSONB NULL,
  fingerprint TEXT NOT NULL,
  expires_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (scope_key, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_ai_context_scope ON ai_context_snapshots(scope_key, id DESC);

-- ---------------------------------------------------------------------------
-- 5. ai_task_deps — DEPENDENCY GRAPH giua cac nhiem vu.
--    Worker chi chay task khi moi dependency da completed/cancelled.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_task_deps (
  task_id BIGINT NOT NULL REFERENCES ai_tasks(id) ON DELETE CASCADE,
  depends_on BIGINT NOT NULL REFERENCES ai_tasks(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (task_id, depends_on),
  CHECK (task_id <> depends_on)
);
CREATE INDEX IF NOT EXISTS idx_ai_task_deps_dep ON ai_task_deps(depends_on);

-- ---------------------------------------------------------------------------
-- 6. ai_plan_revisions — lich su replanning (ly do, phan loai nguyen nhan).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_plan_revisions (
  id BIGSERIAL PRIMARY KEY,
  plan_id BIGINT NOT NULL REFERENCES ai_plans(id) ON DELETE CASCADE,
  new_plan_id BIGINT NULL REFERENCES ai_plans(id) ON DELETE SET NULL,
  revision INTEGER NOT NULL,
  trigger TEXT NOT NULL,
  cause_class TEXT NULL CHECK (cause_class IN ('system','data','business')),
  reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_plan_revisions_plan ON ai_plan_revisions(plan_id, id DESC);

-- ---------------------------------------------------------------------------
-- 7. ai_learnings — them chieu phan tich (agent, phong ban, loai ket qua).
--    KHONG chua bat ky bang chinh sach nao co the bi AI ghi de.
-- ---------------------------------------------------------------------------
ALTER TABLE ai_learnings ADD COLUMN IF NOT EXISTS agent_key TEXT NULL;
ALTER TABLE ai_learnings ADD COLUMN IF NOT EXISTS dept_code TEXT NULL;
ALTER TABLE ai_learnings ADD COLUMN IF NOT EXISTS outcome_kind TEXT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_learnings_agent ON ai_learnings(agent_key, created_at DESC);

-- ---------------------------------------------------------------------------
-- 8. BUSINESS KNOWLEDGE GRAPH (PostgreSQL, khong them Neo4j).
--    Node + edge co provenance, thoi gian hieu luc, pham vi phong ban va co che
--    dong bo tu bang nguon (khong phai ban sao khong dong bo duoc).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business_kg_nodes (
  id BIGSERIAL PRIMARY KEY,
  node_type TEXT NOT NULL,
  node_key TEXT NOT NULL,
  label TEXT NULL,
  dept_code TEXT NULL REFERENCES departments(code) ON DELETE SET NULL,
  source_table TEXT NULL,
  source_id TEXT NULL,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  valid_to TIMESTAMPTZ NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (node_type, node_key)
);
CREATE INDEX IF NOT EXISTS idx_business_kg_nodes_type ON business_kg_nodes(node_type, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS business_kg_edges (
  id BIGSERIAL PRIMARY KEY,
  edge_type TEXT NOT NULL,
  from_type TEXT NOT NULL,
  from_key TEXT NOT NULL,
  to_type TEXT NOT NULL,
  to_key TEXT NOT NULL,
  dept_code TEXT NULL REFERENCES departments(code) ON DELETE SET NULL,
  source_table TEXT NULL,
  source_id TEXT NULL,
  provenance JSONB NULL,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  valid_to TIMESTAMPTZ NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (edge_type, from_type, from_key, to_type, to_key)
);
CREATE INDEX IF NOT EXISTS idx_business_kg_edges_from ON business_kg_edges(from_type, from_key, edge_type);
CREATE INDEX IF NOT EXISTS idx_business_kg_edges_to ON business_kg_edges(to_type, to_key, edge_type);
