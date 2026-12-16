-- 024_fallback_single_open.postgres.sql
-- F-02/F-12 (V17.957): 1 task chi duoc co TOI DA 1 hang doi nguoi dang mo.
--
-- Truoc day ai_fallback khong co rang buoc nao: worker loi, SLA breach, reconciiation
-- va orchestrator deu co the chen them dong 'open' cho cung 1 task => nguoi xu ly
-- nhin thay viec trung lap, va "da mo fallback chua" khong tra loi duoc.
-- Da kiem tra du lieu hien tai: khong co task nao co > 1 dong open/taken_over
-- (probe: dup open fallback per task = 0), nen index tao duoc an toan.

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_fallback_one_open_per_task
  ON ai_fallback(task_id)
  WHERE task_id IS NOT NULL AND status IN ('open', 'taken_over');
