-- 034_commerce_pricing.postgres.sql (PostgreSQL 15)
-- THUAN BO SUNG: khong sua/xoa cot hay du lieu hien co.
--
-- Muc dich: dua toan bo quyet dinh gia tri don hang ve server.
--   - promotions: truoc day chi la banner thong tin (code/title/mo ta/ngay).
--     Nay co the tinh giam gia that: percent/amount, dieu kien don toi thieu,
--     gioi han luot dung, gioi han theo tung khach, pham vi san pham/danh muc.
--   - promotion_redemptions: so luot dung THUC TE, ghi trong cung transaction
--     voi don (khong dem o client, khong dua vao cache).
--   - shipping_methods: phuong thuc giao hang + phi + nguong mien phi, do quan
--     tri cau hinh trong DB (khong hardcode o frontend).
--   - orders: luu TACH subtotal / discount / ship_fee de doi soat duoc.
--     `orders.amount` van la TONG PHAI TRA (subtotal - discount + ship_fee) nen
--     cong no / thanh toan / duyet khong doi nghiep vu.

-- ---------- 1. Khuyen mai co the tinh tien ----------
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS discount_type TEXT NULL;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS discount_value BIGINT NULL;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS min_order_amount BIGINT NOT NULL DEFAULT 0;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS max_discount BIGINT NULL;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS usage_limit INTEGER NULL;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS per_customer_limit INTEGER NULL;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS used_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS applies_to TEXT NOT NULL DEFAULT 'all';
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS is_stackable BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE promotions DROP CONSTRAINT IF EXISTS promotions_discount_type_check;
ALTER TABLE promotions ADD CONSTRAINT promotions_discount_type_check
  CHECK (discount_type IS NULL OR discount_type IN ('percent','amount'));
ALTER TABLE promotions DROP CONSTRAINT IF EXISTS promotions_applies_to_check;
ALTER TABLE promotions ADD CONSTRAINT promotions_applies_to_check
  CHECK (applies_to IN ('all','product','category'));
ALTER TABLE promotions DROP CONSTRAINT IF EXISTS promotions_discount_value_check;
ALTER TABLE promotions ADD CONSTRAINT promotions_discount_value_check
  CHECK (discount_value IS NULL OR discount_value > 0);
ALTER TABLE promotions DROP CONSTRAINT IF EXISTS promotions_usage_check;
ALTER TABLE promotions ADD CONSTRAINT promotions_usage_check
  CHECK (used_count >= 0 AND (usage_limit IS NULL OR used_count <= usage_limit));
-- Khuyen mai CO the tinh tien phai khai bao du loai + gia tri.
ALTER TABLE promotions DROP CONSTRAINT IF EXISTS promotions_calcable_check;
ALTER TABLE promotions ADD CONSTRAINT promotions_calcable_check
  CHECK (discount_type IS NULL OR discount_value IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_promotions_active ON promotions(is_active, start_date, end_date);

-- Pham vi san pham cua khuyen mai (applies_to='product' hoac 'category' qua products.category).
CREATE TABLE IF NOT EXISTS promotion_products (
  promotion_id BIGINT NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
  product_sku TEXT NOT NULL REFERENCES products(sku) ON DELETE RESTRICT,
  PRIMARY KEY (promotion_id, product_sku)
);
CREATE INDEX IF NOT EXISTS idx_promo_products_sku ON promotion_products(product_sku);

-- Moi luot dung that: UNIQUE(promotion_id, order_id) => 1 don chi duoc huong 1 lan
-- cho cung 1 khuyen mai (idempotent khi khach bam dat lai).
CREATE TABLE IF NOT EXISTS promotion_redemptions (
  id BIGSERIAL PRIMARY KEY,
  promotion_id BIGINT NOT NULL REFERENCES promotions(id) ON DELETE RESTRICT,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_id BIGINT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  account_id BIGINT NULL,
  code TEXT NULL,
  discount_amount BIGINT NOT NULL CHECK (discount_amount >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (promotion_id, order_id)
);
CREATE INDEX IF NOT EXISTS idx_promo_redeem_order ON promotion_redemptions(order_id);
CREATE INDEX IF NOT EXISTS idx_promo_redeem_customer ON promotion_redemptions(promotion_id, customer_id);

-- ---------- 2. Phuong thuc giao hang (cau hinh trong DB, khong o FE) ----------
CREATE TABLE IF NOT EXISTS shipping_methods (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  fee BIGINT NOT NULL DEFAULT 0 CHECK (fee >= 0),
  free_over BIGINT NULL CHECK (free_over IS NULL OR free_over >= 0),
  carrier TEXT NULL,
  eta_text TEXT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Cau hinh mac dinh (khong phai du lieu kinh doanh bia ra): phi do quan tri sua.
INSERT INTO shipping_methods(code,name,fee,free_over,eta_text,sort_order)
VALUES
  ('standard','Giao hang tieu chuan',30000,500000,'1-3 ngay lam viec',1),
  ('express','Giao hang nhanh',60000,NULL,'Trong ngay noi thanh',2),
  ('pickup','Nhan tai cua hang',0,NULL,'Nhan sau khi don san sang',3)
ON CONFLICT (code) DO NOTHING;

-- ---------- 3. Don hang: tach gia tri ----------
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_amount BIGINT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_amount BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ship_fee BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_id BIGINT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_method TEXT NULL;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_amount_split_check;
ALTER TABLE orders ADD CONSTRAINT orders_amount_split_check
  CHECK (discount_amount >= 0 AND ship_fee >= 0);

CREATE INDEX IF NOT EXISTS idx_orders_promo ON orders(promo_id) WHERE promo_id IS NOT NULL;
