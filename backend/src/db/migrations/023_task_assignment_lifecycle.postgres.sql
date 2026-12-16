-- 023_task_assignment_lifecycle.postgres.sql
-- F-02 (V17.957): task tao ra phai co duong thuc thi ro rang hoac hen gio cho nguoi.
--
-- LO HONG CU: createTask() dat status='queued' khi khong co assignee, trong khi
-- worker chi lay task co assignee_agent => task nam trong queue vinh vien, khong
-- ai biet, khong ai nhan. Khong co moc thoi gian nao de phat hien.
--
-- THUAN BO SUNG, idempotent.

ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS assignment_deadline_at TIMESTAMPTZ NULL;

-- Backfill: task dang mo ma khong co owner => hen gio xu ly ngay (created_at + 30 phut).
UPDATE ai_tasks
   SET assignment_deadline_at = COALESCE(created_at, CURRENT_TIMESTAMP) + INTERVAL '30 minutes'
 WHERE assignment_deadline_at IS NULL
   AND status IN ('queued', 'assigned', 'accepted')
   AND assignee_agent IS NULL AND assignee_user IS NULL;

-- Invariant o CAP DATABASE: 'queued' nghia la "dang doi Xu LY", phai co moc thoi gian.
-- Nho vay khong duong code nao tao duoc task queued vinh vien ma khong ai biet.
ALTER TABLE ai_tasks DROP CONSTRAINT IF EXISTS ai_tasks_queued_needs_deadline;
ALTER TABLE ai_tasks ADD CONSTRAINT ai_tasks_queued_needs_deadline CHECK (
  status <> 'queued'
  OR assignee_agent IS NOT NULL
  OR assignee_user IS NOT NULL
  OR assignment_deadline_at IS NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_tasks_unowned
  ON ai_tasks(assignment_deadline_at)
  WHERE assignee_agent IS NULL AND assignee_user IS NULL
    AND status IN ('queued', 'assigned', 'accepted');
