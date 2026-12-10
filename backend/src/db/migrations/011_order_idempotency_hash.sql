-- 011_order_idempotency_hash.sql (SQLite)
-- [L17] Idempotency-Key phai gan voi PAYLOAD: cung key nhung payload khac
-- (doi mon / doi so tien) KHONG duoc tra ve don cu (khach tuong da dat mon moi).
-- Luu hash payload cung don de so sanh khi dedupe; lech => 409.
ALTER TABLE orders ADD COLUMN idempotency_hash TEXT NULL;
