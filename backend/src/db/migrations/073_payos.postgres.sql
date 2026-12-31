CREATE TABLE IF NOT EXISTS payos_links (
 id BIGSERIAL PRIMARY KEY,
 ref TEXT UNIQUE NOT NULL,
 request_id UUID UNIQUE NOT NULL,
 order_code BIGINT UNIQUE NOT NULL,
 order_id BIGINT REFERENCES orders(id),
 mode TEXT NOT NULL CHECK(mode IN ('local','live')),
 merchant TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 amount BIGINT NOT NULL CHECK(amount>0),
 state TEXT NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','PAID','REVIEW','EXPIRED','CANCELLED')),
 link_id TEXT UNIQUE,
 checkout_url TEXT,
 bank_ref TEXT UNIQUE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ NOT NULL,
 CHECK ((mode='local')=(order_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS payos_active_order ON payos_links(order_id)
 WHERE state IN ('PENDING','REVIEW');
