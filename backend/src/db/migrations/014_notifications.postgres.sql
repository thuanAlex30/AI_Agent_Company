-- 014_notifications.postgres.sql
-- He thong thong bao realtime (Notification Center) + tuy chon nhan + outbox giao.
-- THUAN BO SUNG: khong sua/xoa cot hay du lieu hien co (idempotent, chay lai an toan).

-- ---------- 1. Thong bao ----------
-- Moi dong la 1 thong bao cho DUNG 1 nguoi nhan (fan-out luc tao, trong transaction
-- nghiep vu) => truy van lich su don gian, khong phai join bang mapping.
CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  category TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low','normal','high','urgent')),
  title TEXT NOT NULL,
  body TEXT NULL,
  entity_type TEXT NULL,
  entity_id BIGINT NULL,
  -- Link noi bo AN TOAN: luu duong dan da chuan hoa ('/approvals'), KHONG luu URL
  -- tuy y do client gui (chong open redirect). Khong bao gio luu query ngoai.
  link TEXT NULL CHECK (link IS NULL OR link ~ '^/[a-z0-9/-]*$'),
  -- Chong trung: cung 1 su kien nghiep vu cho cung 1 nguoi chi 1 thong bao.
  idempotency_key TEXT NOT NULL,
  metadata JSONB NULL,
  read_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, idempotency_key)
);
-- Doc lich su theo nguoi nhan, moi nhat truoc (trang).
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at DESC, id DESC);
-- Dem chua doc + loc theo trang thai.
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON notifications(user_id, created_at DESC) WHERE read_at IS NULL;
-- Loc theo nhom nghiep vu.
CREATE INDEX IF NOT EXISTS idx_notifications_user_category
  ON notifications(user_id, category, created_at DESC);
-- Retention: xoa thong bao cu theo created_at.
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);

-- ---------- 2. Tuy chon nhan thong bao ----------
-- 1 dong / (user, category). Khong co dong = dung mac dinh (bat tat ca, chi tat am thanh).
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sound BOOLEAN NOT NULL DEFAULT FALSE,
  toast BOOLEAN NOT NULL DEFAULT TRUE,
  min_priority TEXT NOT NULL DEFAULT 'low'
    CHECK (min_priority IN ('low','normal','high','urgent')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, category)
);

-- ---------- 3. Outbox giao thong bao ----------
-- Notification duoc ghi CUNG transaction nghiep vu; outbox la hang doi giao
-- realtime. Event chi duoc phat SAU khi transaction commit (server quet outbox).
CREATE TABLE IF NOT EXISTS notification_outbox (
  id BIGSERIAL PRIMARY KEY,
  notification_id BIGINT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sent','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at TIMESTAMPTZ NULL,
  UNIQUE (notification_id)
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON notification_outbox(status, id) WHERE status = 'pending';
