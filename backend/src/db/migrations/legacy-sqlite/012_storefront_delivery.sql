-- 012_storefront_delivery.sql (SQLite)
-- [U6] Don web: luu phuong thuc thanh toan + kieu giao nhan da chon luc checkout
-- (truoc day chi co trong payload, khong luu xuong don).
ALTER TABLE orders ADD COLUMN pay_method TEXT NULL;
ALTER TABLE orders ADD COLUMN delivery_type TEXT CHECK (delivery_type IN ('delivery','pickup')) NULL;
