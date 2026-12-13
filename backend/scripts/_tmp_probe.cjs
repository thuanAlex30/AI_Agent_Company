// _tmp_probe.cjs — script tam de kiem tra DB/schema khi phat trien. KHONG commit.
require('dotenv').config();
const db = require('../src/common/db');
(async () => {
  const tables = await db.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name"
  );
  console.log('TABLES:', tables.map((t) => t.table_name).join(' '));
  const mig = await db.query('SELECT version FROM schema_migrations ORDER BY version');
  console.log('MIGRATIONS:', mig.map((m) => m.version).join(','));
  for (const t of ['employees', 'users', 'orders', 'debts', 'tickets', 'resource_dept']) {
    const c = await db.get(`SELECT COUNT(*) c FROM ${t}`);
    console.log(t, Number(c.c));
  }
  const depts = await db.query('SELECT code, name FROM departments ORDER BY code');
  console.log('DEPTS:', depts.map((d) => d.code).join(','));
  const roles = await db.query('SELECT role, COUNT(*) c FROM users GROUP BY role ORDER BY role');
  console.log('USER ROLES:', roles.map((r) => `${r.role}:${r.c}`).join(' '));
  await db.getPool().end();
})().catch((e) => { console.error('PROBE FAIL', e.message); process.exit(1); });
