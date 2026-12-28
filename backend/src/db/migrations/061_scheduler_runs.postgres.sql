-- Advisory locks serialize each job. Completed windows survive backend restarts.
CREATE TABLE IF NOT EXISTS scheduler_runs (
  job_name TEXT NOT NULL,
  window_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  attempts INTEGER NOT NULL DEFAULT 1,
  started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMPTZ,
  PRIMARY KEY(job_name,window_key)
);
CREATE INDEX IF NOT EXISTS idx_scheduler_runs_started ON scheduler_runs(started_at);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_verification_lease
  ON ai_tasks(claim_expires_at,next_retry_at,id) WHERE status='verification_pending';
