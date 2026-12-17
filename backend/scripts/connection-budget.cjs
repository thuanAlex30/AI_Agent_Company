// connection-budget.cjs — Ngan sach ket noi PostgreSQL (READ-ONLY).
//
// Tra loi: voi max_connections hien tai, chay duoc bao nhieu backend instance
// ma van con cho agent, migration, backup, admin?
//
// Chay: node scripts/connection-budget.cjs
'use strict';
require('dotenv').config();
const { get } = require('../src/common/db');

(async () => {
  const max = Number((await get('SHOW max_connections')).max_connections);
  const reserved = Number((await get('SHOW superuser_reserved_connections')).superuser_reserved_connections);
  const now = Number((await get('SELECT COUNT(*)::int n FROM pg_stat_activity')).n);

  // Cau hinh cua backend (pool) va LISTEN (1 connection / instance).
  const poolMax = Number(process.env.PG_POOL_MAX || 10); // mac dinh cua pg Pool
  const listenPerInstance = 1;

  // Phan du phai chua cho cac muc khong phai backend instance:
  const budgetForOthers = {
    agent_svc: Number(process.env.AGENT_POOL_MAX || 5),
    migration: 2,
    backup_pg_dump: 1,
    restore_drill: 2,
    admin_psql: 2,
  };
  const others = Object.values(budgetForOthers).reduce((a, b) => a + b, 0);
  const usable = max - reserved - others;
  const perInstance = poolMax + listenPerInstance;
  const maxInstances = Math.floor(usable / perInstance);

  console.log(`max_connections                 : ${max}`);
  console.log(`superuser_reserved_connections  : ${reserved}`);
  console.log(`dang mo hien tai                : ${now}`);
  console.log(`mot backend instance ton 1 LISTEN: ${listenPerInstance}`);
  console.log(`pool max / instance             : ${poolMax}`);
  console.log(`con lai cho instance            : ${usable}`);
  console.log(`=> so backend instance toi da   : ${maxInstances}`);
  console.log(`   (muc an toan nen chay <= 70%  : ${Math.floor(maxInstances * 0.7)})`);
  console.log('   phan bo', JSON.stringify(budgetForOthers));
  console.log('\nLuu y: moi instance ton them 1 connection LISTEN ngoai pool,');
  console.log('va moi SSE stream khong ton them connection (dung chung pool).');
  process.exit(0);
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
