-- A reconciliation that wins the race with a delayed POST permanently closes that attempt.
CREATE TABLE IF NOT EXISTS checkout_closed_attempts (
  attempt_key TEXT PRIMARY KEY,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_promo_redeem_account
  ON promotion_redemptions(promotion_id, account_id) WHERE account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_link_rate_order ON order_link_otps(order_id, created_at);
