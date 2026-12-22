-- V19.36: index cho cot tham chieu (FK) dang bi thieu.
--
-- PostgreSQL KHONG tu tao index cho cot khoa ngoai. Hau qua do duoc:
--   GET /api/products (subquery SUM(qty) theo product_sku) chay
--   Seq Scan tren stock_moves lap 469 lan => 99ms voi chi 3221 dong.
-- Chi phi tang tuyen tinh theo so dong stock_moves.
--
-- Chi them index, khong doi schema, khong doi du lieu.
CREATE INDEX IF NOT EXISTS idx_stock_moves_product_sku ON stock_moves(product_sku);
