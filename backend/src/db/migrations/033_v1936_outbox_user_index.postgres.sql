-- V19.36: index cho duong quet outbox thong bao.
--
-- Bang chung do duoc (EXPLAIN ANALYZE tren du lieu that):
--   sweep() loc notification_outbox theo o.user_id:
--     Index Scan using notification_outbox_notification_id_key
--     Filter: (user_id = 1)  ->  Rows Removed by Filter: 32506  (de lay 200 dong)
--   outbox hien co ~759k dong (723k pending do user offline giu lai de replay
--   theo thiet ke ack-based). Chi phi loc tang tuyen tinh theo so dong => index
--   dan dau theo (user_id, notification_id) giu duong quet la index range.
--
-- Chi them index, khong doi schema, khong doi du lieu, khong doi ngu nghia.
CREATE INDEX IF NOT EXISTS idx_outbox_user_notification
  ON notification_outbox(user_id, notification_id);
