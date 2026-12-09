process.env.NODE_ENV = 'test';
const { Pool } = require('pg');
require('dotenv').config();
(async () => {
  const pool = new Pool({
    host: process.env.PG_HOST, port: process.env.PG_PORT || 5432,
    user: process.env.PG_USER, password: process.env.PG_PASSWORD,
    database: process.env.PG_DB,
  });
  const c = await pool.connect();
  try {
    for (const s of [
      'DROP TABLE IF EXISTS login_throttles',
      'ALTER TABLE users DROP COLUMN IF EXISTS failed_window_start',
      'ALTER TABLE refresh_tokens DROP COLUMN IF EXISTS risk_score',
      "DELETE FROM schema_migrations WHERE version='008_phase2_auth'",
    ]) { await c.query(s); console.log('OK:', s); }
  } finally { c.release(); await pool.end(); }
})();
