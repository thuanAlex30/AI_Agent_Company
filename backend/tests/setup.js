// setup.js — chay TRUOC moi test file.
//
// PostgreSQL-only: guard database test truoc khi migrate/seed.
// Ket noi qua DATABASE_URL hoac PG* truyen tu moi truong test
// (vd PG_HOST/PG_USER/PG_PASSWORD/PG_DB tro vao DB test rieng).
//
// Truoc moi suite: migrate (idempotent qua schema_migrations) + seed demo neu
// chua co user 'admin' + seed storefront. Loi that => THROW (test fail that).
const path = require('path');
const { testDatabaseEnv } = require('../scripts/test-target.cjs');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-32-ky-tu-cho-ci-du-dai';
process.env.AGENT_INTERNAL_KEY = process.env.AGENT_INTERNAL_KEY || 'test-agent-internal-32-ky-tu-cho-ci';
process.env.AGENT_PUBLIC_KEY = process.env.AGENT_PUBLIC_KEY || 'test-agent-public-32-ky-tu-cho-ci-x';
process.env.WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'test-webhook-secret-32-ky-tu-cho-ci';

const BACKEND_DIR = path.resolve(__dirname, '..');

let ready = null;
function ensureDb() {
  if (!ready) {
    ready = (async () => {
      const guarded = testDatabaseEnv(process.env);
      // Pin URL precedence before db.js loads dotenv, including direct node --test.
      process.env.DATABASE_URL = guarded.DATABASE_URL;
      const { migrate } = require('../src/db/migrate');
      await migrate();
      const { get } = require('../src/common/db');
      // Kiem tra DUNG user seed ('admin') chu khong phai COUNT(*): nhieu file test
      // chay song song tren cung DB, file khac co the chen user truoc khi seed.
      const admin = await get("SELECT id FROM users WHERE username='admin'");
      if (!admin) {
        const { execSync } = require('child_process');
        execSync(`node "${path.join(BACKEND_DIR, 'src', 'db', 'migrate.js')}" --seed`, {
          cwd: BACKEND_DIR,
          stdio: 'inherit',
          env: { ...process.env, ALLOW_AUTO_SEED: '1' },
        });
      }
      await seedStorefront();
      return true;
    })();
  }
  return ready;
}

/**
 * Chay seed-storefront.cjs (idempotent). Loi seed that => reject (test fail that).
 */
async function seedStorefront() {
  const { execFile } = require('child_process');
  await new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [path.join(BACKEND_DIR, 'tests/helpers/storefront-fixture.cjs')],
      { cwd: BACKEND_DIR, env: { ...process.env } },
      (err) => {
        if (err) return reject(new Error('[setup] seed-storefront FAIL: ' + err.message));
        resolve();
      }
    );
  });
}

// Node test runner: hook 'before' chay 1 lan truoc tat ca test trong file.
// LUU Y: `before` KHONG phai global o CommonJS — phai lay tu 'node:test'.
const nodeTest = require('node:test');
if (typeof nodeTest.before === 'function') {
  nodeTest.before(async () => { await ensureDb(); });
} else {
  // Fallback (khong phai node:test): chay ngay, khong await duoc o CJS.
  ensureDb().catch((e) => { console.error('[setup] ensureDb fail:', e.message); process.exitCode = 1; });
}

module.exports = { ensureDb, BACKEND_DIR };
