-- Amount-only orders remain single-receipt. Ordered quantities are immutable.
CREATE TABLE purchase_order_items (
  purchase_order_id BIGINT NOT NULL REFERENCES purchase_orders(id),
  product_sku TEXT NOT NULL REFERENCES products(sku),
  qty BIGINT NOT NULL CHECK (qty BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY (purchase_order_id, product_sku)
);
CREATE TABLE purchase_receipts (
  id BIGSERIAL PRIMARY KEY,
  purchase_order_id BIGINT NOT NULL REFERENCES purchase_orders(id),
  receipt_key TEXT UNIQUE NOT NULL CHECK (btrim(receipt_key) <> ''),
  receipt_request JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('approved','sent','received')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX purchase_receipts_po_idx ON purchase_receipts(purchase_order_id);
CREATE TABLE purchase_receipt_items (
  receipt_id BIGINT NOT NULL REFERENCES purchase_receipts(id),
  stock_move_id BIGINT PRIMARY KEY REFERENCES stock_moves(id)
);
CREATE INDEX purchase_receipt_items_receipt_idx ON purchase_receipt_items(receipt_id);

CREATE VIEW purchase_order_quantities AS
  SELECT i.purchase_order_id, i.product_sku AS sku, i.qty,
    COALESCE((SELECT SUM(m.qty) FROM purchase_receipts r
        JOIN purchase_receipt_items x ON x.receipt_id=r.id
        JOIN stock_moves m ON m.id=x.stock_move_id
        WHERE r.purchase_order_id=i.purchase_order_id AND m.product_sku=i.product_sku),0)::bigint AS received_qty
  FROM purchase_order_items i;

CREATE FUNCTION check_purchase_receipt_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  po_id BIGINT;
  movement stock_moves%ROWTYPE;
  remaining BIGINT;
BEGIN
  SELECT p.id INTO STRICT po_id FROM purchase_orders p
    JOIN purchase_receipts r ON r.purchase_order_id=p.id
    WHERE r.id=NEW.receipt_id AND p.status IN ('approved','sent') FOR UPDATE OF p;
  SELECT * INTO STRICT movement FROM stock_moves WHERE id=NEW.stock_move_id;
  SELECT qty-received_qty INTO STRICT remaining FROM purchase_order_quantities
    WHERE purchase_order_id=po_id AND sku=movement.product_sku;
  IF movement.type <> 'in' OR movement.qty > remaining OR movement.reversal_of IS NOT NULL
      OR movement.order_id IS NOT NULL OR movement.ref_code IS DISTINCT FROM (SELECT code FROM purchase_orders WHERE id=po_id) THEN
    RAISE EXCEPTION 'Invalid purchase receipt movement' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_receipt_item_guard BEFORE INSERT ON purchase_receipt_items
  FOR EACH ROW EXECUTE FUNCTION check_purchase_receipt_item();

CREATE FUNCTION block_purchase_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    PERFORM 1 FROM purchase_orders WHERE id=NEW.purchase_order_id AND status='draft' FOR UPDATE;
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Purchase quantities and receipts are append-only' USING ERRCODE='23514';
END;
$$;
CREATE TRIGGER purchase_item_immutable BEFORE INSERT OR UPDATE OR DELETE ON purchase_order_items
  FOR EACH ROW EXECUTE FUNCTION block_purchase_history_change();
CREATE TRIGGER purchase_receipt_immutable BEFORE UPDATE OR DELETE ON purchase_receipts
  FOR EACH ROW EXECUTE FUNCTION block_purchase_history_change();
CREATE TRIGGER purchase_receipt_item_immutable BEFORE UPDATE OR DELETE ON purchase_receipt_items
  FOR EACH ROW EXECUTE FUNCTION block_purchase_history_change();
