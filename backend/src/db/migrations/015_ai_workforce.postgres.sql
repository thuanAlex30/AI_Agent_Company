-- 015_ai_workforce.postgres.sql
-- Nen tang cho AI Workforce: agent registry, event intake, plan/decision,
-- task engine (state machine), tool execution ledger, human fallback, learning.
-- THUAN BO SUNG: khong sua/xoa cot hay du lieu hien co (idempotent, chay lai an toan).

-- ---------------------------------------------------------------------------
-- 1. ai_agents — SO DANG KY agent (1 orchestrator + 12 department agent).
--    `department` tro toi departments(code) that: khong co phong ban "ao".
--    `circuit_state` la trang thai circuit breaker (Phase 7 - failover).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_agents (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  department TEXT NOT NULL REFERENCES departments(code) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('orchestrator','department')),
  status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online','degraded','offline','disabled')),
  model_tier TEXT NOT NULL DEFAULT 'deterministic' CHECK (model_tier IN ('deterministic','light','advanced')),
  circuit_state TEXT NOT NULL DEFAULT 'closed' CHECK (circuit_state IN ('closed','open','half_open')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  opened_at TIMESTAMPTZ NULL,
  last_heartbeat_at TIMESTAMPTZ NULL,
  daily_token_budget BIGINT NOT NULL DEFAULT 0,
  tokens_used_today BIGINT NOT NULL DEFAULT 0,
  budget_day DATE NULL,
  config JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (kind <> 'orchestrator' OR key = 'orchestrator')
);

-- ---------------------------------------------------------------------------
-- 2. ai_events — hang doi SU KIEN DIEU HANH (khac thong bao cho nguoi dung).
--    dedupe_key UNIQUE: cung 1 su kien nghiep vu chi duoc xu ly 1 lan
--    (khong lap action khi retry / khi 2 instance cung doc).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  entity_type TEXT NULL,
  entity_id BIGINT NULL,
  dept_code TEXT NULL REFERENCES departments(code) ON DELETE SET NULL,
  payload JSONB NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','failed','dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_events_status ON ai_events(status, id);
CREATE INDEX IF NOT EXISTS idx_ai_events_type ON ai_events(event_type, created_at DESC);

-- ---------------------------------------------------------------------------
-- 3. ai_plans — KET QUA cua vong Observe -> Understand -> Diagnose -> Decide
--    -> Plan. `diagnosis`/`decision` luu BANG CHUNG da dung de ra quyet dinh,
--    de nguoi doc lai duoc (khong phai ket luan khong co can cu).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_plans (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  trigger_event_id BIGINT NULL REFERENCES ai_events(id) ON DELETE SET NULL,
  objective TEXT NOT NULL,
  dept_code TEXT NULL REFERENCES departments(code) ON DELETE SET NULL,
  diagnosis JSONB NULL,
  decision JSONB NULL,
  autonomy_level INTEGER NOT NULL DEFAULT 1 CHECK (autonomy_level BETWEEN 1 AND 3),
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','running','completed','failed','cancelled','needs_human')),
  created_by_agent TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_plans_status ON ai_plans(status, id DESC);

-- ---------------------------------------------------------------------------
-- 4. ai_tasks — AI WORKFORCE TASK ENGINE.
--    Moi task: nguon, agent tao, nguoi/agent chiu trach nhiem, muc tieu,
--    uu tien, han, SLA, trang thai (state machine), bang chung, ket qua xac minh.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_tasks (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  plan_id BIGINT NULL REFERENCES ai_plans(id) ON DELETE SET NULL,
  parent_task_id BIGINT NULL REFERENCES ai_tasks(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'plan' CHECK (source IN ('event','plan','daily_brief','manual','fallback','recovery')),
  created_by_agent TEXT NULL,
  assignee_agent TEXT NULL,
  assignee_user BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  dept_code TEXT NULL REFERENCES departments(code) ON DELETE SET NULL,
  objective TEXT NOT NULL,
  instructions TEXT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','assigned','accepted','in_progress','blocked','verification_pending','completed','failed','cancelled','interrupted','escalated')),
  autonomy_level INTEGER NOT NULL DEFAULT 1 CHECK (autonomy_level BETWEEN 1 AND 3),
  due_at TIMESTAMPTZ NULL,
  sla_due_at TIMESTAMPTZ NULL,
  requires_verification BOOLEAN NOT NULL DEFAULT TRUE,
  verification_method TEXT NULL,
  verification_result JSONB NULL,
  evidence JSONB NULL,
  escalated BOOLEAN NOT NULL DEFAULT FALSE,
  fallback_reason TEXT NULL,
  idempotency_key TEXT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  verified_at TIMESTAMPTZ NULL,
  verified_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_status ON ai_tasks(status, priority, id);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_user ON ai_tasks(assignee_user, status);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_agent ON ai_tasks(assignee_agent, status);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_plan ON ai_tasks(plan_id);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_sla ON ai_tasks(sla_due_at) WHERE status NOT IN ('completed','cancelled','failed');

-- ---------------------------------------------------------------------------
-- 5. ai_task_events — LICH SU xu ly cua task (state machine co bang chung).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_task_events (
  id BIGSERIAL PRIMARY KEY,
  task_id BIGINT NOT NULL REFERENCES ai_tasks(id) ON DELETE CASCADE,
  from_status TEXT NULL,
  to_status TEXT NOT NULL,
  actor TEXT NULL,
  actor_type TEXT NOT NULL DEFAULT 'system' CHECK (actor_type IN ('ai','human','system')),
  note TEXT NULL,
  payload JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_task_events_task ON ai_task_events(task_id, id DESC);

-- ---------------------------------------------------------------------------
-- 6. ai_actions — SO THUC THI TOOL (Tool Execution Gateway ghi trong CUNG
--    transaction voi nghiep vu). Day la bang chung: AI da lam gi, duoi danh
--    tinh nao, theo policy nao, ket qua ra sao.
--    idempotency_key UNIQUE => retry KHONG thuc thi lai (khong double action).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_actions (
  id BIGSERIAL PRIMARY KEY,
  agent_key TEXT NOT NULL,
  task_id BIGINT NULL REFERENCES ai_tasks(id) ON DELETE SET NULL,
  tool TEXT NOT NULL,
  actor_type TEXT NOT NULL DEFAULT 'ai' CHECK (actor_type IN ('ai','human','system')),
  delegated_user BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  autonomy_level INTEGER NOT NULL DEFAULT 1 CHECK (autonomy_level BETWEEN 1 AND 3),
  policy_decision JSONB NULL,
  input JSONB NULL,
  output JSONB NULL,
  status TEXT NOT NULL DEFAULT 'executed' CHECK (status IN ('executed','denied','requires_human','failed','skipped')),
  error TEXT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  executed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_actions_agent ON ai_actions(agent_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_actions_task ON ai_actions(task_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_actions_status ON ai_actions(status, created_at DESC);

-- ---------------------------------------------------------------------------
-- 7. ai_fallback — HANG DOI TIEP QUAN CUA NGUOI.
--    Khi AI loi/mat ket noi/vuot quyen: task khong duoc danh dau "hoan thanh gia",
--    ma vao day de nguoi xu ly, sau do AI phuc hoi thi doi soat (khong ghi de).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_fallback (
  id BIGSERIAL PRIMARY KEY,
  task_id BIGINT NULL REFERENCES ai_tasks(id) ON DELETE SET NULL,
  agent_key TEXT NULL,
  reason TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'normal' CHECK (severity IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','taken_over','resolved','dismissed')),
  assigned_user BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  resolved_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  resolution_note TEXT NULL,
  payload JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_fallback_status ON ai_fallback(status, severity, id);

-- ---------------------------------------------------------------------------
-- 8. ai_learnings — VONG PHAN HOI: du doan vs thuc te, chi phi, thoi gian.
--    KHONG dung bang nay de tu sua policy/quyen han (chi con nguoi duyet).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_learnings (
  id BIGSERIAL PRIMARY KEY,
  plan_id BIGINT NULL REFERENCES ai_plans(id) ON DELETE SET NULL,
  task_id BIGINT NULL REFERENCES ai_tasks(id) ON DELETE SET NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success','partial','failed','abandoned')),
  predicted JSONB NULL,
  actual JSONB NULL,
  deviation JSONB NULL,
  cost_tokens INTEGER NOT NULL DEFAULT 0,
  duration_min INTEGER NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_learnings_plan ON ai_learnings(plan_id);
