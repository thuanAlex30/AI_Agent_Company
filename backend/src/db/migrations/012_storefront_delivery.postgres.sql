-- 012_storefront_delivery.postgres.sql
-- [U6] Don web: luu phuong thuc thanh toan + kieu giao nhan da chon luc checkout.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pay_method TEXT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_type TEXT CHECK (delivery_type IN ('delivery','pickup')) NULL;
