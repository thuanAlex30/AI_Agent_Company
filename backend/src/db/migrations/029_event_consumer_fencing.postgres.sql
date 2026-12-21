-- 029_event_consumer_fencing.postgres.sql
-- V19.3 — Fencing token cho AI EVENT CONSUMER (orchestrator).
--
-- LO HONG CU:
--   claimEvents() dat locked_by='pid:<pid>', nhung finishEvent(id) UPDATE theo
--   id KHONG kem dieu kien "toi van la chu claim". Kich ban that:
--     A claim event -> A treo qua lease -> B thu hoi va claim lai
--     -> A tinh day, goi finishEvent(id) => danh dau 'done' va xoa lock cua B.
--   Pid cung co the duoc tai su dung sau restart => locked_by khong du de phan
--   biet hai lan chiem huu.
--
-- CACH SUA:
--   - locked_generation tang don dieu MOI lan claim (fencing token).
--   - locked_by la identity duy nhat moi instance (hostname:pid:random), khong
--     chi pid.
--   - finishEvent phai kem AND locked_by=? AND locked_generation=?.
--   - Heartbeat/gia han lease cung kem fence.
--
-- BACKWARD COMPATIBLE: column co default 0; event dang processing cu (generation
-- 0) duoc gan 1 de so sanh nhat quan. Chay lai nhieu lan khong doi du lieu.

ALTER TABLE ai_events ADD COLUMN IF NOT EXISTS locked_generation INTEGER NOT NULL DEFAULT 0;

UPDATE ai_events SET locked_generation = 1
 WHERE locked_by IS NOT NULL AND locked_generation = 0;

CREATE INDEX IF NOT EXISTS idx_ai_events_lease
  ON ai_events(locked_until) WHERE locked_until IS NOT NULL;
