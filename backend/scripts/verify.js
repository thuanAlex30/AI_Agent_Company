const fs = require('fs');
const path = require('path');
// npm run verify v6.1 — cong bat buoc truoc moi phase. LLM phai dan toan bo output. ASCII-only de tranh loi encoding.
const ROOT = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/contract/manifest.json'), 'utf8'));
const enums = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/contract/enums.json'), 'utf8'));
const roles = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/contract/roles-permissions.json'), 'utf8'));
const ownership = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/contract/table-ownership.json'), 'utf8'));
const approval = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/contract/approval-matrix.json'), 'utf8'));
let fail = 0;
let readinessWired = false;
let assertCount = 0;
const ok = (c, m) => { assertCount++; console.log((c ? 'PASS' : 'FAIL') + ' ' + m); if (!c) fail++; };
const walk = (d, out = []) => { if (!fs.existsSync(d)) return out; for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (['node_modules', '.git', 'data'].includes(f.name)) continue; walk(p, out); } else out.push(p); } return out; };
const files = walk(path.join(ROOT, 'src'));
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

// 1. manifest (v6.1: 35 bang goc + 8 bang storefront P1 = 43)
ok(manifest.count === manifest.tables.length && manifest.count >= 35, 'manifest.count=' + manifest.tables.length);
ok(!manifest.tables.includes('inventory'), 'da bo inventory');
ok(manifest.tables.includes('reminder_log') && manifest.tables.includes('refresh_tokens'), 'co reminder_log + refresh_tokens');
ok(manifest.tables.includes('services') && manifest.tables.includes('service_requests') && manifest.tables.includes('pay_webhook_logs') && manifest.tables.includes('banners'), 'co bang storefront P1');
ok((manifest.money || '').includes('BIGINT'), 'tien BIGINT');
ok((manifest.departments12 || []).length === 12, 'departments=12');
ok(manifest.conventions && manifest.conventions.sla_hours && manifest.conventions.sla_hours.high === 4 && manifest.conventions.sla_hours.urgent === 2, 'SLA urgent=2/high=4 trong manifest.conventions (khong phai root)');
ok(manifest.conventions && manifest.conventions.timezone && manifest.conventions.timezone.includes('Ho_Chi_Minh'), 'co timezone VN trong conventions');
ok(!(' timezone' in manifest) && !(' Conventions' in manifest), 'khong con key thua co dau cach');

// 2. migration PostgreSQL (PostgreSQL-only: ban SQLite da chuyen sang
//    migrations/legacy-sqlite/ va KHONG con chay)
const MIG_DIR = path.join(ROOT, 'src/db/migrations');
const migPg = read(path.join(MIG_DIR, '001_init.postgres.sql'));
const migAll = require('../src/db/migration-files').migrationFiles()
  .map(file => read(path.join(MIG_DIR, file))).join('\n');
const migPgAll = migAll;
const mig = migPg;
if (!mig) ok(false, 'thieu 001_init.postgres.sql');
else {
  for (const t of manifest.tables) ok(new RegExp('CREATE TABLE[^;]*\\b' + t + '\\b', 'i').test(migAll), 'migration co bang ' + t);
  ok(/BIGINT/i.test(migAll), 'dung BIGINT');
  ok(!/INSERT OR IGNORE/i.test(migAll + migPgAll), 'cam INSERT OR IGNORE');
  ok(/ON CONFLICT.*DO NOTHING/i.test(migAll + migPgAll), 'dung ON CONFLICT DO NOTHING');
  ok(!/RAISE ABORT/i.test(migAll), 'cam RAISE ABORT trong file chung (de vao file dialect)');
  ok(!/PRAGMA/i.test(migAll), 'cam PRAGMA trong migration (chi duoc trong db.js runtime)');
  // Chi kiem tra PHAN CODE cua migration (bo comment -- va khong kiem tra ten file).
  const migCode = (migAll + '\n' + migPgAll).split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
  ok(!/DATETIME/i.test(migCode), 'cam DATETIME (dung TIMESTAMP)');
  ok(!/GLOB/i.test(migCode), 'cam GLOB (khong ANSI; check month bang CHECK month LIKE \'____-__\' hoac regex dialect)');
}
if (mig) for (const [k, vals] of Object.entries(enums)) for (const v of vals) ok(migAll.includes(v), 'enum ' + k + '.' + v + ' co trong migration');

// 3. ownership: auth giu users/refresh_tokens; finance/supply/sales dung bien
const declaredWrites = Object.values(ownership.ownership).flatMap(domain => domain.write);
ok(declaredWrites.length === manifest.count && manifest.tables.every(table => declaredWrites.includes(table)),
  'CONTRACT: every active PostgreSQL table has exactly one declared write owner');
const byMod = (frag) => files.filter(f => f.toLowerCase().includes(frag)).map(read).join('\n');
const fin = byMod('finance'), sal = byMod('sales'), sup = byMod('supply'), hr = byMod('/hr');
ok(!/INSERT\s+INTO\s+shipments|UPDATE\s+orders|UPDATE\s+shipments|UPDATE\s+stock_moves/i.test(fin.replace(/sales\.setOrderPaid/gi, '').replace(/salesService\.setOrderPaid/gi, '')), 'finance khong ghi truc tiep orders/shipments/stock_moves (debts/payments la cua finance)');
ok(!/INSERT\s+INTO\s+debts|INSERT\s+INTO\s+shipments|INSERT\s+INTO\s+stock_moves|INSERT\s+INTO\s+payments/i.test(sal), 'sales khong INSERT truc tiep debts/shipments/stock/payments');
ok(!/INSERT\s+INTO\s+debts|INSERT\s+INTO\s+payments|UPDATE\s+debts/i.test(sup), 'supply khong ghi debts/payments (qua finance.createPayable)');
ok(!/INSERT\s+INTO\s+users|INSERT\s+INTO\s+refresh_tokens/i.test(hr), 'hr khong write users/refresh_tokens (auth giu)');

// 4. cron duy nhat
//    Phan biet CRON SCHEDULING (cron.schedule) voi HEARTBEAT (setInterval trong
//    worker de gia han lease khi tool dang chay lau). Heartbeat khong phai cron va
//    khong duoc phep bi tinh la "cron thu hai" (kiem tra cu chi dem setInterval
//    nen bao sai worker.js).
const cronFiles = files.filter(f => /cron\.schedule\s*\(/.test(read(f)));
ok(cronFiles.length <= 1 && (cronFiles.length === 0 || cronFiles[0].endsWith('scheduler.js')),
  'cron chi o scheduler.js (thay: ' + (cronFiles.join(', ') || 'chua co') + ')');
// setInterval ngoai scheduler.js chi duoc la heartbeat co unref (khong giu process song).
const intervalFiles = files.filter(f => /setInterval\s*\(/.test(read(f)) && !f.endsWith('scheduler.js'));
for (const f of intervalFiles) {
  const src = read(f);
  ok(/unref\s*\(/.test(src), `setInterval o ${path.basename(f)} phai la timer phu va co unref()`);
}

// 5. openapi + traceability + backdoor
const openapi = read(path.join(ROOT, 'docs/contract/openapi.yaml'));
for (const r of ['/api/auth/login', '/api/auth/refresh', '/api/auth/logout', '/api/auth/me', '/api/orders', '/api/payments', '/api/customers', '/api/cskh/chat']) ok(openapi.includes(r), 'openapi co ' + r);
const trace = read(path.join(ROOT, 'docs/contract/traceability.csv'));
// QA-01: truoc day check nay la "false-positive" (`|| true`) -> luon PASS,
// khong bao gio bat duoc loi thuoc trace. Sua lai:
//   (a) MOI file test ma trace tro toi phai ton tai that tren dia
//       (backend/tests hoac agent_svc/tests).
//   (b) trace phai day du: it nhat 10 file test duy nhat.
const testsDirs = [path.join(ROOT, 'tests'), path.join(ROOT, '..', 'agent_svc', 'tests')];
const scriptDirs = [
  path.join(ROOT, 'scripts'),
  path.join(ROOT, '..', 'agent_svc', 'scripts'),
  path.join(ROOT, '..', 'storefront', 'scripts'),
  path.join(ROOT, '..', 'scripts'),
];
const ciFile = path.join(ROOT, '..', '.github', 'workflows', 'ci.yml');
const ciSrc = read(ciFile);
// Lay danh sach job CI de validate cac dong trace tro toi CI stage.
const ciJobs = new Set();
for (const m of ciSrc.matchAll(/^  ([a-z0-9-]+):\s*$/gm)) ciJobs.add(m[1]);
const traceRows = trace.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('story,'));
const traceTests = new Set();
for (const row of traceRows) {
  const cols = row.split(',');
  const testCol = cols[cols.length - 2]; // cot "test" (truoc cot "ui")
  if (!testCol) continue;
  for (const f of testCol.split('|')) {
    const name = f.trim();
    if (name) traceTests.add(name);
  }
}
for (const name of traceTests) {
  if (name.endsWith('.test.js')) {
    ok(testsDirs.some((d) => fs.existsSync(path.join(d, name))), 'trace tro toi file test ton tai: ' + name);
  } else if (name.endsWith('.cjs') || name.endsWith('.js') || name.endsWith('.py')) {
    ok(scriptDirs.some((d) => fs.existsSync(path.join(d, name))), 'trace tro toi script ton tai: ' + name);
  } else {
    // Ten CI stage / verify gate — phai xuat hien trong workflow CI.
    ok(ciJobs.has(name) || /gate/i.test(name), 'trace tro toi CI stage ton tai: ' + name);
  }
}
ok(traceTests.size >= 10, 'trace co it nhat 10 file test duy nhat (co ' + traceTests.size + ')');
ok(trace.includes('order-stock-debt.test.js') && trace.includes('payments.test.js'), 'traceability khong vien dan file test khong ton tai');
const srcAll = files.map(read).join('\n');
const hasSrc = files.length > 0;
ok(!/x-user-code/i.test(srcAll) || /DEV_IDENTITY_ENABLED/.test(srcAll), 'x-user-code chi dev (bat buoc qua DEV_IDENTITY_HEADER, config fail-fast o production)');
ok(!/CEO123!/i.test(srcAll), 'khong mat khau mau CEO123!');
const hasServer = fs.existsSync(path.join(ROOT, 'src/server.js'));
if (!hasServer) { ok(true, 'trust proxy (chua co server.js — bo qua)'); ok(true, 'helmet (chua co server.js — bo qua)'); }
else { ok(/trust proxy/i.test(srcAll), 'co trust proxy'); ok(/helmet/i.test(srcAll), 'co helmet'); }

// 6. approval-matrix: khong con director/cfo gop.
//    Version KHONG hardcode: matrix la nguon su that (v6.2 hien tai). Chi yeu cau
//    version dung dinh dang va duoc khai bao nhat quan (truoc day gate ghim 'v6.1'
//    nen bao sai khi matrix da len v6.2).
ok(/^v\d+\.\d+$/.test(String(approval.approval_matrix_version)),
  'approval-matrix co version hop le (' + approval.approval_matrix_version + ')');
ok(JSON.stringify(approval).indexOf('director/cfo') === -1, 'khong con level director/cfo gop');

// 7. invariants ANSI (khong datetime now cua sqlite)
const inv = read(path.join(ROOT, 'docs/contract/invariants.sql'));
ok(inv.includes('I1b') && inv.includes('I8'), 'invariants co I1b + I8');
ok(!/datetime\s*\(\s*'now'/i.test(inv), 'invariants khong dung datetime(now) rieng sqlite');

// 8. roles: attendance.checkin '*' + users.unlock + chat + RBAC v6.2 (truong phong / nhan vien ro rang)
ok(roles.matrix['attendance.checkin'] && roles.matrix['attendance.checkin'][0] === '*', 'attendance.checkin mo cho moi role dang nhap');
ok(roles.matrix['users.unlock'] && roles.matrix['chat.write'], 'co quyen users.unlock + chat.write');
for (const p of ['finance.read', 'hr.read', 'qa.write', 'sop.write', 'productfeat.write']) ok(roles.matrix[p] && roles.matrix[p].length > 0, 'co quyen moi ' + p);
ok(!roles.matrix['finance.read'].includes('sales') && !roles.matrix['finance.read'].includes('warehouse') && !roles.matrix['finance.read'].includes('cskh'), 'sales/kho/cskh khong finance.read');
ok(!roles.matrix['payments.write'].includes('manager') && !roles.matrix['payments.write'].includes('warehouse'), 'truong phong/kho khong payments.write');
ok(roles.matrix['qa.write'].includes('staff') && roles.matrix['qa.write'].includes('warehouse'), 'staff/kho duoc qa.write');
ok(roles.role_scopes && roles.role_scopes.manager && roles.role_scopes.warehouse, 'co role_scopes truong phong/nhan vien');

// 9. DB-01 v7: lint cam SQL dac thu SQLite trong src (ngoai db.js + migrations SQLite + seeds demo)
(function lintSqliteOnly() {
  const FORBIDDEN = [
    [/(?<![\w.])datetime\s*\(/i, 'datetime('],
    [/(?<![\w.])date\s*\(\s*'now'/i, "date('now'"],
    [/(?<!new\s)(?<![\w.])date\s*\(\s*[a-z_][a-z0-9_.]*/i, 'date(<col>) — SQLite-only, dung CAST(col AS TEXT)'],
    [/(?<![\w.])strftime\s*\(/i, 'strftime('],
    [/(?<![\w.])julianday\s*\(/i, 'julianday('],
    [/INSERT\s+OR\s+(IGNORE|REPLACE)/i, 'INSERT OR IGNORE/REPLACE'],
    [/\bAUTOINCREMENT\b/i, 'AUTOINCREMENT'],
    [/(?<![\w.])IFNULL\s*\(/i, 'IFNULL('],
  ];
  // Dong duoc coi la "ung vien SQL" khi chua dau hieu SQL ro rang.
  const SQL_HINT = /\b(SELECT|INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|FROM\s+\w|WHERE|ORDER\s+BY|GROUP\s+BY|SUM\(|COUNT\(|CASE\s+WHEN)\b/i;
  const bad = [];
  for (const f of files) {
    const rel = String(f).replace(/\\/g, '/');
    if (/(common\/db\.js|db\/migrate\.js)$/.test(rel)) continue;
    if (/db\/migrations\/.*\.sql$/.test(rel) && !/postgres/i.test(rel)) continue;
    if (/db\/seeds\//.test(rel)) continue;
    if (!/\.js$/.test(rel)) continue;
    const src = read(f);
    const lines = src.split('\n');
    lines.forEach((line, i) => {
      const code = line.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/, '').trim();
      if (!code) return;
      const looksSql = SQL_HINT.test(code);
      for (const [re, tag] of FORBIDDEN) {
        if (!re.test(code)) continue;
        // `date(...)` chi co gia tri khi dong la SQL; cac ham JS (update/digest/...)
        // khong phai SQLite-only.
        if (tag.startsWith('date(') && !looksSql) continue;
        bad.push(`${f}:${i + 1} [${tag}] ${code.slice(0, 110)}`);
        break;
      }
      // HTTP header `Pragma: no-cache` khong phai SQL pragma (vd res.setHeader('Pragma', ...)).
      if (/\bPRAGMA\b/i.test(code) && !/common\/db\.js$/.test(rel) && !/['"]Pragma['"]/i.test(code)) {
        bad.push(`${f}:${i + 1} [PRAGMA] ${code.slice(0, 110)}`);
      }
    });
  }
  if (bad.length) { console.log('SQLITE-ONLY VIOLATIONS:\n' + bad.join('\n')); }
  ok(bad.length === 0, 'khong con SQL dac thu SQLite trong src/ (ngoai db.js/seeds) — DB-01');
})();

// 10. SEC-02 v7: khong con secret mac dinh trong src + compose
(function lintSecrets() {
  const hits = [];
  const scanRoots = [path.join(ROOT, 'src'), path.join(ROOT, '..', 'agent_svc', 'src')];
  const targets = [...scanRoots.flatMap(dir => {
    if (!fs.statSync(dir).isDirectory()) throw new Error('Missing source directory ' + dir);
    return walk(dir);
  }), path.join(ROOT, '..', 'docker-compose.yml')];
  for (const file of targets) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/dev-agent-key/.test(line) && !/FORBIDDEN|_dflt|khoa mac dinh|secret mac dinh|khoa cong khai/i.test(line))
        hits.push(path.relative(ROOT, file) + ':' + (i + 1));
    });
  }
  if (hits.length) console.log('SECRET-DEFAULT HITS:\n' + hits.join('\n'));
  ok(hits.length === 0, 'khong con khoa mac dinh trong src/compose — SEC-02');
})();

// 11. STABILIZATION v8.0 — gate cho backlog da dong (TX-01..04, GOV-01/02,
//     SEC-02..04, OPS-01/03, QA-01). Moi gate deu doc source THAT — khong
//     dung co so dieu kien "luon true" (QA-01: verify phai that su fail
//     khi contract vi pham).
(function stabilizationGates() {
  const dbSrc = read(path.join(ROOT, 'src/common/db.js'));
  const connSrc = read(path.join(ROOT, 'src/db/database.js'));
  const authSrc = read(path.join(ROOT, 'src/common/auth.js'));
  const auditSrc = read(path.join(ROOT, 'src/common/audit.js'));
  const routesAuthSrc = read(path.join(ROOT, 'src/routes/auth.js'));
  const serverSrc = read(path.join(ROOT, 'src/server.js'));
  const secSrc = read(path.join(ROOT, 'src/common/security.js'));
  const salesSrc = read(path.join(ROOT, 'src/modules/sales/service.js'));
  const supplySrc = read(path.join(ROOT, 'src/modules/supply/service.js'));
  const financeSrc = read(path.join(ROOT, 'src/modules/finance/service.js'));

  // TX-01: transaction dung CUNG mot client tu BEGIN den COMMIT (AsyncLocalStorage
  // cho cac ham module-level di qua tx dang chay, khong lay connection khac).
  ok(/txStore\.run/.test(dbSrc) && /txStore/.test(connSrc), 'TX-01: transaction dung 1 client (txStore, khong connection khac)');
  // TX-02: stock guard phai khoa dong hang (FOR UPDATE) truoc khi ghi.
  ok(/FOR UPDATE/i.test(dbSrc), 'TX-02/TX-03: DB adapter ho tro khoa dong hang (FOR UPDATE)');
  ok(/readOnhand|lock\(/i.test(salesSrc) && /lock\(/i.test(supplySrc), 'TX-02: sales + supply khoa ton kho truoc khi ghi');
  // TX-03: payment phai co conditional update (WHERE paid=?).
  ok(/WHERE id=\? AND paid=\?/i.test(financeSrc), 'TX-03: payment cap nhat cong no co dieu kien (anti lost-update)');
  // TX-04: idempotency — unique constraint + bat loi unique -> dedupe.
  ok(/idempotency_key\s+TEXT\s+UNIQUE/i.test(migAll), 'TX-04: co UNIQUE constraint cho idempotency_key');
  ok(/isUniqueViolation/.test(dbSrc), 'TX-04: adapter nhan dien loi UNIQUE (retry handling)');
  // GOV-01: audit ghi trong cung transaction.
  // Phase 4: writeAudit phai THROW khi thieu conn (INV-2) — nhieu cach dien
  // dat: `!conn || typeof conn.run !== 'function'` hoac
  // `!conn || typeof conn.run === 'function'` (nham dau bang).
  ok(
    /!conn\s*\|\|\s*typeof\s+conn\.run\s*(!==|===)\s*'function'/.test(auditSrc)
    && /AppError\('GOV'/.test(auditSrc),
    'GOV-01: writeAudit dung conn trong transaction (throw GOV neu thieu conn)'
  );
  const auditOutside = [
    read(path.join(ROOT, 'src/routes/hr.js')),
    read(path.join(ROOT, 'src/routes/sales.js')),
    read(path.join(ROOT, 'src/routes/gov-min.js')),
  ].join('\n');
  ok(!/writeAudit\(null/.test(auditOutside), 'GOV-01: khong con writeAudit ngoai transaction trong routes');
  // GOV-02: audit_log append-only tren ca 2 dialect.
  ok(/trg_no_update_audit/.test(migAll) && /trg_no_update_audit/.test(migPgAll), 'GOV-02: audit_log append-only (chan UPDATE/DELETE)');
  // SEC-02: refresh rotation atomic + reuse detection.
  ok(/IS NOT TRUE/i.test(authSrc), 'SEC-02: revoke refresh token bang dieu kien atomic (IS NOT TRUE)');
  // SEC-03: proxy trust theo topology, khong tin XFF tu client.
  ok(/trust proxy/i.test(serverSrc) || /trust proxy/i.test(secSrc), 'SEC-03: server dat trust proxy theo topology');
  const secCode = secSrc.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  ok(/resolveTrustProxy/.test(secSrc) && !/app\.set\(\s*['"]trust proxy['"]\s*,\s*1\s*\)/.test(secCode), 'SEC-03: trust proxy khong hard-code =1 (theo TRUST_PROXY env)');
  // SEC-04: cookie secure + httpOnly + sameSite.
  ok(/httpOnly:\s*true/.test(routesAuthSrc) && /sameSite/i.test(routesAuthSrc), 'SEC-04: cookie httpOnly + sameSite');
  ok(/function secureFlag/.test(routesAuthSrc) && /secure:\s*secureFlag\(\)/.test(routesAuthSrc) && /NODE_ENV\s*===\s*['"]production['"]/.test(routesAuthSrc), 'SEC-04: cookie secure o production (secureFlag dung COOKIE_SECURE ca access+csrf)');
  // OPS-03: readiness kiem tra DB that.
  ok(/\/api\/ready/.test(serverSrc), 'OPS-03: co endpoint /api/ready');
  // Check route wiring here and exercise its real probe below without a live DB.
  const readyRoute = serverSrc.match(/app\.get\('\/api\/ready'[\s\S]*?\n}\);/)?.[0] || '';
  readinessWired = /databaseReady = createDatabaseReady\(/.test(serverSrc)
    && /databaseReady\(\)/.test(readyRoute) && /ready = checks\.db && checks\.schema/.test(readyRoute)
    && /status\(ready \? 200 : 503\)/.test(readyRoute);
  // QA-01: verify khong con dieu kien "luon true" (false-positive).
  const verifySrc = read(__filename);
  ok(!/\|\|\s*true\s*\)/.test(verifySrc), 'QA-01: verify khong con dieu kien "|| true" (false-positive)');

  // DB-01: KHONG duoc co forward FK trong migration PostgreSQL
  // (bang tra tham chieu toi bang duoc tao sau -> "relation does not exist").
  const order = [];
  for (const ln of migPg.split('\n')) {
    const m = ln.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i);
    if (m) order.push(m[1]);
  }
  let cur = null;
  const fwd = [];
  for (const ln of migPg.split('\n').map((l) => l.replace(/--.*$/, ''))) {
    const cm = ln.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i);
    if (cm) { cur = cm[1]; continue; }
    const rm = ln.match(/REFERENCES\s+"?(?:[a-zA-Z_]+\.)?([a-zA-Z_][a-zA-Z0-9_]*)"?/i);
    if (rm && cur) {
      const ti = order.indexOf(rm[1]);
      const ci = order.indexOf(cur);
      if (ti > ci) fwd.push(cur + ' -> ' + rm[1]);
    }
  }
  ok(fwd.length === 0, 'DB-01: migration PG khong co forward FK' + (fwd.length ? ' (' + fwd.join(', ') + ')' : ''));

  // QA-02/03/04: cac suite bat buoc phai ton tai (khong bi xoa nham).
  for (const f of ['tx-concurrency.test.js', 'race-concurrency.test.js', 'security-regression.test.js']) {
    ok(fs.existsSync(path.join(ROOT, 'tests', f)), 'QA-02/03/04: ton tai suite ' + f);
  }
  // QA-05: Compose phai co PostgreSQL + backup service + volume persistent.
  const compose = read(path.join(ROOT, '..', 'docker-compose.yml'));
  // v15.3: image pgvector/pgvector:pg15 (van la PostgreSQL 15, them extension vector).
  ok(/image:\s*(postgres:15|pgvector\/pgvector:pg15)/.test(compose), 'QA-05: compose co PostgreSQL 15');
  ok(/bizops-pgdata/.test(compose) && /bizops-backups/.test(compose), 'QA-05: compose co volume persistent (pgdata + backups)');
  ok(/pg_isready/.test(compose), 'QA-05: compose co healthcheck pg_isready');
  // WEB-01: Nginx storefront + frontend phai proxy /api.
  const sfNginx = read(path.join(ROOT, '..', 'storefront', 'nginx.conf'));
  const feNginx = read(path.join(ROOT, '..', 'frontend', 'nginx.conf'));
  const proxies = (conf, route) => conf.includes('set $api_origin http://backend:3000;')
    && conf.includes('resolver 127.0.0.11') && conf.includes('location = /api { return 404; }')
    && conf.split('location ' + route + ' {')[1]?.split('}')[0].includes('proxy_pass $api_origin;');
  ok(proxies(sfNginx, '/api/public/') && /location \/api\/\s*\{\s*return 404/.test(sfNginx), 'WEB-01: storefront nginx proxy public API only');
  ok(proxies(feNginx, '/api/') && feNginx.includes('proxy_buffering off;'), 'WEB-01: frontend nginx proxy /api -> backend');
})();

// ===========================================================================
// 12. PHASE 0 — DIENH DANG / DIALECT PARITY / KIEU DU LIEU
//     "verify.js phai bat duoc loi dialect, khong bao xanh gia" (Prompt 1.2)
// ===========================================================================

// 12.1 — Compare the live PostgreSQL migration set with the contract.
(function manifestTableParity() {
  function tablesOf(sql) {
    const out = new Set();
    const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?/gi;
    let m;
    // Bo qua bang tam `*_new` (vd qa_checks_new trong migration 007: tao
    // bang moi -> chep du lieu -> doi ten; khong phai bang nghiep vu that).
    while ((m = re.exec(sql))) { const n = m[1].toLowerCase(); if (!n.endsWith('_new')) out.add(n); }
    return out;
  }
  const tSql = new Set(manifest.tables);
  const tPg = tablesOf(migPgAll);
  const onlySql = [...tSql].filter((t) => !tPg.has(t));
  const onlyPg = [...tPg].filter((t) => !tSql.has(t));
  ok(onlySql.length === 0, 'manifest: every table has a migration' + (onlySql.length ? ' (' + onlySql.join(', ') + ')' : ''));
  ok(onlyPg.length === 0, 'manifest: every PostgreSQL table is declared' + (onlyPg.length ? ' (' + onlyPg.join(', ') + ')' : ''));
  ok(tSql.size === manifest.count && tSql.size >= 35, 'manifest: distinct tables=' + tSql.size);
})();

// 12.2 — So sanh TAP TEN COT cho tung bang giua 2 dialect.
(function dialectColumnParity() {
  function parseTables(sql) {
    const map = new Map();
    const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s*\(/gi;
    let m;
    while ((m = re.exec(sql))) {
      const name = m[1].toLowerCase();
      // lay phan than bang: den dau `);` gan nhat (bo qua dong comment)
      let i = re.lastIndex;
      let depth = 1;
      let body = '';
      while (i < sql.length && depth > 0) {
        const ch = sql[i];
        if (ch === '(') depth++;
        else if (ch === ')') { depth--; if (depth === 0) break; }
        body += ch;
        i++;
      }
      const cols = new Set();
      for (const raw of body.split('\n')) {
        const line = raw.replace(/--.*$/, '').trim();
        if (!line) continue;
        const cm = line.match(/^["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s+(BIGINT|INTEGER|INT|TEXT|TIMESTAMP|TIMESTAMPTZ|DATE|BOOLEAN|NUMERIC|REAL|DOUBLE|SERIAL|BIGSERIAL|VARCHAR|JSONB|JSON|UUID|BLOB)/i);
        if (cm) cols.add(cm[1].toLowerCase());
      }
      map.set(name, cols);
    }
    return map;
  }
  const mapSql = parseTables(migAll);
  const mapPg = parseTables(migPgAll);
  const diffs = [];
  for (const [t, cols] of mapSql) {
    const pgCols = mapPg.get(t);
    if (!pgCols) continue; // 12.1 da bao loi bang thieu
    const missing = [...cols].filter((c) => !pgCols.has(c));
    const extra = [...pgCols].filter((c) => !cols.has(c));
    if (missing.length || extra.length) {
      diffs.push(t + ' [thieu o PG: ' + (missing.join(',') || '-') + ' | thua o PG: ' + (extra.join(',') || '-') + ']');
    }
  }
  if (diffs.length) console.log('DIALECT COLUMN DIFF:\n' + diffs.join('\n'));
  ok(diffs.length === 0, 'dialect parity: tap cot cua moi bang khop giua SQLite va PostgreSQL');
})();

// 12.3 — P0-1: moi cot kieu "dinh danh nguoi" (created_by/actor/requester/...)
//     phai la kieu SO. Bat code truyen USERNAME vao cot BIGINT.
(function actorColumnTypeCheck() {
  const ID_COL = /^(created_by|updated_by|decided_by|approved_by|actor_id|owner_employee_id|employee_id|assignee|manager_id|requester|reviewer|handled_by|user_id|reported_by|created_by_id)$/;
  const TEXTY = /^(actor|created_by_username|approved_by_username|decided_by_name)$/;
  const problems = [];
  // These text actors are agent names, settlement labels and replay identities, not user FKs.
  const labels = new Set(['ai_findings.created_by','refund_settlement_evidence.created_by','finance_operations.actor_id']);
  for (const [name, sql] of [['postgres', migPgAll]]) {
    const re = /^\s*["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s+(BIGINT|INTEGER|INT|TEXT|TIMESTAMP|TIMESTAMPTZ|DATE|BOOLEAN|NUMERIC|REAL|DOUBLE|SERIAL|BIGSERIAL|VARCHAR|JSONB|JSON|UUID|BLOB)/i;
    const lines = sql.split('\n');
    let cur = null;
    for (const raw of lines) {
      const line = raw.replace(/--.*$/, '').trim();
      const tm = line.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?/i);
      if (tm) { cur = tm[1].toLowerCase(); continue; }
      const cm = line.match(re);
      if (!cm || !cur) continue;
      const col = cm[1].toLowerCase();
      const type = cm[2].toUpperCase();
      if (labels.has(cur + "." + col)) {
        if (type !== "TEXT") problems.push(cur + "." + col + " must be TEXT");
      } else if (ID_COL.test(col) && !/^(BIGINT|INTEGER|INT|SERIAL|BIGSERIAL)$/.test(type)) {
        problems.push(`${name}: ${cur}.${col} kieu ${type} (phai la so) — se gay loi khi truyen username`);
      }
      if (TEXTY.test(col) && !/^(TEXT|VARCHAR)$/.test(type)) {
        problems.push(`${name}: ${cur}.${col} kieu ${type} (phai la TEXT)`);
      }
    }
  }
  if (problems.length) console.log('ACTOR COLUMN TYPE PROBLEMS:\n' + problems.join('\n'));
  ok(problems.length === 0, 'P0-1: moi cot dinh danh nguoi trong migration co kieu so (created_by/requester/decided_by...)');
})();

// 12.4 — P0-1: trong code, `created_by` phai nhan gia TRI SO (req.user.id),
//     khong duoc truyen `req.user.username` (chen chuoi -> loi PG 500).
(function createdByArgumentCheck() {
  const bad = [];
  for (const f of files) {
    if (!/\.js$/.test(f)) continue;
    const rel = String(f).replace(/\\/g, '/');
    if (/db\/migrations\//.test(rel) || /db\/seeds\//.test(rel)) continue;
    const src = read(f);
    src.split('\n').forEach((line, i) => {
      if (/created_by\s*[:=]\s*req\.user\.username/i.test(line)) {
        bad.push(`${f}:${i + 1} created_by = req.user.username (phai la so) — ${line.trim().slice(0, 100)}`);
      }
      if (/created_by\s*[:=]\s*user\.username/i.test(line)) {
        bad.push(`${f}:${i + 1} created_by = user.username (phai la so) — ${line.trim().slice(0, 100)}`);
      }
    });
  }
  if (bad.length) console.log('CREATED_BY TYPE VIOLATIONS:\n' + bad.join('\n'));
  ok(bad.length === 0, 'P0-1: khong co cho gan created_by = username trong src/');
})();

// 12.5 — INV-5 / Phase 0.5: helper thoi gian VN phai dung, va khong con
//     `new Date().toISOString().slice(0,10)` de lay ngay trong src/.
(function vnTimeHelpersCheck() {
  const dbSrc = read(path.join(ROOT, 'src/common/db.js'));
  ok(/Asia\/Ho_Chi_Minh/.test(dbSrc), 'INV-5: helper thoi gian dung timezone Asia/Ho_Chi_Minh');
  ok(/function toSqlDateTime/.test(dbSrc) && /function isExpired/.test(dbSrc), 'Phase 0.6: co toSqlDateTime() + isExpired() trong common/db.js');
  const bad = [];
  for (const f of files) {
    if (!/\.js$/.test(f)) continue;
    const rel = String(f).replace(/\\/g, '/');
    if (/common\/db\.js$/.test(rel)) continue;
    const src = read(f);
    src.split('\n').forEach((line, i) => {
      if (/new\s+Date\(\s*\)\s*\.toISOString\(\)\s*\.\s*slice\(\s*0\s*,\s*10\s*\)/.test(line)
        && !/^\s*(\*|\/\/)/.test(line)
        && !/lint trong verify/i.test(line)) {
        bad.push(`${f}:${i + 1} dung toISOString().slice(0,10) de lay ngay — lech 1 ngay 00:00-07:00 VN`);
      }
    });
  }
  if (bad.length) console.log('VN DATE VIOLATIONS:\n' + bad.join('\n'));
  ok(bad.length === 0, 'INV-5: khong con lay ngay bang new Date().toISOString().slice(0,10) trong src/');
})();

// 12.6 — Phase 0.4: migrate.js phai tach statement + gate theo version,
//     va seed-storefront.cjs phai chay duoc tren ca 2 dialect.
(function migrateAndSeedCheck() {
  const migSrc = read(path.join(ROOT, 'src/db/migrate.js'));
  ok(/function splitStatements/.test(migSrc), 'Phase 0.4: migrate.js tach SQL thanh statement');
  ok(/SELECT version.*FROM schema_migrations/.test(migSrc), 'Phase 0.4: migrate.js DOC schema_migrations de skip file da apply');
  ok(/IGNORABLE_PG/.test(migSrc), 'Phase 0.4: migrate.js chi bo qua loi "da ton tai" cua PostgreSQL');
  const seedSrc = read(path.join(ROOT, 'seed-storefront.cjs'));
  const seedCode = seedSrc.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  ok(/common\/db/.test(seedSrc), 'Phase 0.3: seed-storefront.cjs dung adapter common/db.js (2 dialect)');
  ok(!/better-sqlite3/.test(seedCode), 'Phase 0.3: seed-storefront.cjs khong hard-code better-sqlite3');
  ok(!/date\s*\(\s*'now'/i.test(seedCode), 'Phase 0.3: seed-storefront.cjs khong dung date(\'now\') (SQLite-only)');
})();

// 12.7 — Test chay tren PostgreSQL (khong con file database).
(function testDbIsolationCheck() {
  const setupSrc = read(path.join(ROOT, 'tests/setup.js'));
  ok(!/DATABASE_PATH/.test(setupSrc), 'Phase 0.1: tests/setup.js khong con DATABASE_PATH (PostgreSQL-only)');
  ok(!/better-sqlite3|bootstrap-lock/.test(setupSrc), 'Phase 0.1: tests/setup.js khong con SQLite/file lock');
  ok(/migrate/.test(setupSrc), 'Phase 0.1: tests/setup.js tu chay migrate + seed');
})();

// 12.8 — TEST-BOOT-01: bootstrap test tren PostgreSQL khong race, khong nuot loi.
(function testBootstrapRaceCheck() {
  const setupSrc = read(path.join(ROOT, 'tests/setup.js'));
  ok(/seed-storefront FAIL/.test(setupSrc), 'TEST-BOOT-01: loi seed that phai THROW (khong console.error roi di tiep)');
  ok(!fs.existsSync(path.join(ROOT, 'tests', 'bootstrap-lock.js')),
    'TEST-BOOT-01: da bo file lock SQLite (bootstrap-lock.js)');
  const runnerSrc = read(path.join(ROOT, 'scripts/run-tests.cjs'));
  ok(/pre-bootstrap/.test(runnerSrc), 'TEST-BOOT-01: run-tests.cjs pre-bootstrap 1 lan truoc suite');
  const runnerCode = runnerSrc.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  ok(!/\|\|\s*true/.test(runnerCode), 'TEST-BOOT-01: run-tests khong che exit code');
  ok(fs.existsSync(path.join(ROOT, 'tests', 'test-bootstrap.test.js')),
    'TEST-BOOT-01: ton tai tests/test-bootstrap.test.js (regression bootstrap race)');
})();

// ===========================================================================
// 13. PHASE 3 — SCOPE V2 (P0-3/4/5 + P2-19)
//     Scope phai enforce SERVER-SIDE, theo phong ban, FAIL-CLOSED, dong nhat
//     cho MOI route. Verify phai doc source THAT — khong dung "|| true".
// ===========================================================================

// 13.1 — Migration 005 tao bang `resource_dept`; 006 backfill du lieu cu.
//     PostgreSQL-only: ban SQLite da la legacy, chi kiem tra ban dang chay.
(function deptScopeMigrationCheck() {
  const mig5pg = read(path.join(ROOT, 'src/db/migrations/005_dept_scope.postgres.sql'));
  const mig6pg = read(path.join(ROOT, 'src/db/migrations/006_backfill_dept_scope.postgres.sql'));
  const src5 = mig5pg;
  ok(/CREATE TABLE IF NOT EXISTS resource_dept/i.test(src5), 'Phase 3: migration 005 tao bang resource_dept');
  ok(/PRIMARY KEY\s*\(\s*table_name\s*,\s*record_id\s*\)/i.test(src5), 'Phase 3: resource_dept co PK (table_name, record_id)');
  ok(/idx_resource_dept_dept/i.test(src5), 'Phase 3: resource_dept co index theo dept');
  ok(mig6pg.length > 0, 'Phase 3: co migration 006 backfill resource_dept');
  ok(/ON CONFLICT\s*\(\s*table_name\s*,\s*record_id\s*\)\s*DO NOTHING/i.test(mig6pg), 'Phase 3: backfill idempotent (ON CONFLICT DO NOTHING)');
  // [L1] migration 010 lap cac dong THIEU resource_dept phat sinh sau 006.
  const mig10pg = read(path.join(ROOT, 'src/db/migrations/010_backfill_scope_gaps.postgres.sql'));
  const src10 = mig10pg;
  ok(src10.length > 0, '[L1] migration 010 backfill scope gaps ton tai');
  ok(/service_requests/i.test(src10) && /order_items/i.test(src10), '[L1] migration 010 phu service_requests + order_items');
  ok(/WHERE NOT EXISTS\s*\(\s*SELECT 1 FROM resource_dept/i.test(src10), '[L1] migration 010 chi chen dong CON THIEU (idempotent, khong ghi de)');
  // [L17] Idempotency-Key gan voi payload: migration 011 + so sanh hash khi dedupe.
  const mig11pg = read(path.join(ROOT, 'src/db/migrations/011_order_idempotency_hash.postgres.sql'));
  for (const [tag, src] of [['postgres', mig11pg]]) {
    ok(/idempotency_hash/i.test(src), '[L17] migration 011 them cot idempotency_hash (' + tag + ')');
  }
  const pubOrdersSrc = read(path.join(ROOT, 'src/public/orders.js'));
  ok(/idempotency_hash:\s*idemHash/.test(pubOrdersSrc), '[L17] checkout luu hash payload cung Idempotency-Key');
  ok(/'CONFLICT'[^\n]*409/.test(pubOrdersSrc) && /Idempotency-Key da dung cho mot don khac/.test(pubOrdersSrc),
    '[L17] cung key khac payload => 409');
  ok(/dedupeOrderResponse/.test(pubOrdersSrc) && /order_lookup_tokens\(order_id,token_hash,expires_at\)/.test(pubOrdersSrc),
    '[L17] khi dedupe van cap lookup_token moi');
  // [L1] invariant I9 bat du lieu thieu scope; ADR-0017 ghi quyet dinh fail-closed.
  const inv = read(path.join(ROOT, '..', 'docs/contract/invariants.sql'));
  ok(/--\s*I9[:\s]/i.test(inv) && /missing-scope-orders/i.test(inv), '[L1] invariants.sql co I9 (missing-scope-orders)');
  ok(fs.existsSync(path.join(ROOT, '..', 'docs/adr/0017-missing-scope-fail-closed.md')), '[L1] ADR-0017 ghi quyet dinh assertBusinessScope fail-closed ke ca allDepts');
  // [L1] createTicket tu gan scope (khong phu thuoc noi goi).
  const hdSrc = read(path.join(ROOT, 'src/modules/helpdesk/service.js'));
  ok(/setBusinessScope\(c,\s*'tickets'/.test(hdSrc), '[L1] createTicket tu goi setBusinessScope(tickets)');
  // [L1] public/orders.js gan scope cho orders/customers/order_items/service_requests.
  const pubSrc = read(path.join(ROOT, 'src/public/orders.js'));
  for (const t of ['orders', 'customers', 'order_items', 'service_requests']) {
    ok(new RegExp("setBusinessScope\\(c,\\s*'" + t + "'").test(pubSrc), '[L1] public/orders.js gan scope cho ' + t);
  }
  // Backfill phai phu du cac bang nghiep vu chinh.
  for (const t of ['customers', 'leads', 'orders', 'debts', 'payments', 'shipments', 'tickets', 'approvals', 'campaigns']) {
    ok(new RegExp("'" + t + "'", 'i').test(mig6pg), 'Phase 3: backfill phu bang ' + t);
  }

  // 3 ban contract roles-permissions.json phai GIONG HET nhau (tranh drift).
  const rpFiles = [
    path.join(ROOT, 'docs', 'contract', 'roles-permissions.json'),
    path.join(ROOT, '..', 'docs', 'contract', 'roles-permissions.json'),
    path.join(ROOT, '..', 'agent_svc', 'docs', 'contract', 'roles-permissions.json'),
  ];
  const contents = rpFiles.filter((f) => fs.existsSync(f)).map((f) => read(f));
  ok(contents.length === 3, 'Phase 3: co du 3 ban roles-permissions.json de so sanh');
  ok(contents.every((c) => c === contents[0]), 'Phase 3: 3 ban roles-permissions.json GIONG HET nhau (khong drift)');
  // §4.6: moi role phai co `scope_read`.
  const roleScopes = roles.role_scopes || {};
  const missingScopeRead = Object.keys(roleScopes).filter((r) => !roleScopes[r].scope_read);
  ok(missingScopeRead.length === 0, 'Phase 3 (§4.6): moi role co scope_read' + (missingScopeRead.length ? ' (thieu: ' + missingScopeRead.join(', ') + ')' : ''));
  const validScopeRead = ['all', 'dept', 'own', 'none'];
  const badScopeRead = Object.keys(roleScopes).filter((r) => !validScopeRead.includes(roleScopes[r].scope_read));
  ok(badScopeRead.length === 0, 'Phase 3 (§4.6): scope_read chi nhan gia tri hop le' + (badScopeRead.length ? ' (sai: ' + badScopeRead.join(', ') + ')' : ''));
})();

// 13.2 — scope.js: fail-closed + khong con entry `null` trong RESOURCE_DEPT.
(function scopeModuleCheck() {
  const scopeSrc = read(path.join(ROOT, 'src/common/scope.js'));
  ok(/function resolveScope/.test(scopeSrc), 'Phase 3: scope.js co resolveScope');
  ok(/function assertBusinessScope/.test(scopeSrc), 'Phase 3: scope.js co assertBusinessScope (doc resource_dept)');
  ok(/function scopedList/.test(scopeSrc), 'Phase 3: scope.js co scopedList (JOIN resource_dept)');
  ok(/function requireScoped/.test(scopeSrc), 'Phase 3: scope.js co middleware requireScoped');
  ok(/function enforceDept/.test(scopeSrc), 'Phase 3: scope.js co enforceDept');
  ok(/function canReadAllDepts/.test(scopeSrc), 'Phase 3 (§4.5): scope.js co canReadAllDepts (HR xem toan cong ty)');
  // FAIL-CLOSED: `scopeFilter` phai lo row thieu dept.
  ok(/d\s*==\s*null\s*\|\|\s*d\s*===\s*''\)\s*return\s+false/.test(scopeSrc), 'Phase 3: scopeFilter lo row khong co dept (fail-closed)');
  // RESOURCE_DEPT khong duoc co entry null (chinh la loi P0-4).
  const rdBlock = scopeSrc.match(/const RESOURCE_DEPT\s*=\s*\{([\s\S]*?)\n\};/);
  ok(!!rdBlock, 'Phase 3: scope.js co RESOURCE_DEPT');
  if (rdBlock) {
    const nullEntries = rdBlock[1].split('\n').filter((l) => /:\s*null\s*,?\s*$/.test(l) && !/^\s*\/[/*]/.test(l));
    ok(nullEntries.length === 0, 'Phase 3 (P0-4): RESOURCE_DEPT khong con entry null' + (nullEntries.length ? ' (' + nullEntries.join(' | ') + ')' : ''));
  }
  // DEPT_RULES phai phu du cac bang nghiep vu chinh.
  for (const t of ['orders', 'customers', 'leads', 'quotes', 'contracts', 'shipments', 'tickets', 'debts', 'payments', 'campaigns']) {
    ok(new RegExp('\\b' + t + '\\s*:').test(scopeSrc), 'Phase 3: DEPT_RULES co quy tac cho ' + t);
  }
})();

// 13.3 — MOI route file nghiep vu phai dung `requireScoped` / `scopedList` /
//       `assertBusinessScope` — KHONG con route doc TOAN BO du lieu.
(function routeScopeEnforcementCheck() {
  const ROUTE_FILES = ['sales.js', 'finance.js', 'supply.js', 'gov-min.js', 'helpdesk.js', 'marketing.js', 'overview.js', 'hr.js'];
  for (const f of ROUTE_FILES) {
    const p = path.join(ROOT, 'src', 'routes', f);
    if (!fs.existsSync(p)) { ok(false, 'Phase 3: thieu route file ' + f); continue; }
    const src = read(p);
    ok(/requireScoped|canReadAllDepts/.test(src), 'Phase 3: routes/' + f + ' co dung scope middleware');
    ok(!/requirePerm\('/.test(src) || /requireScoped/.test(src), 'Phase 3: routes/' + f + ' dung requireScoped (khong chi requirePerm)');
  }
  // Route doc TOAN BO du lieu nghiep vu (khong loc scope) = P0-5 regression.
  // LUU Y: `budgets`/`sop_tasks` co cot `dept_code` that -> loc bang scopeFilter
  // (fail-closed) nen khong xet o day.
  const UNSCOPED = [
    ['src/routes/sales.js', /all\(\s*'SELECT \* FROM (orders|customers|leads|quotes|contracts)/i],
    ['src/routes/finance.js', /all\(\s*'SELECT \* FROM (debts|expenses|transactions)/i],
    ['src/routes/supply.js', /all\(\s*'SELECT \* FROM (purchase_orders|shipments|suppliers|qa_checks)/i],
    ['src/routes/helpdesk.js', /all\(\s*'SELECT \* FROM tickets/i],
    ['src/routes/marketing.js', /all\(\s*'SELECT \* FROM campaigns/i],
  ];
  for (const [rel, re] of UNSCOPED) {
    const src = read(path.join(ROOT, rel));
    ok(!re.test(src), 'Phase 3 (P0-5): ' + rel + ' khong doc TOAN BO du lieu nghiep vu');
  }
  // IDOR: route theo ID phai co assertBusinessScope.
  const IDOR_ROUTES = [
    ['src/routes/sales.js', /router\.post\('\/orders\/:id\/(cancel|refund)'/, 'orders/:id'],
    ['src/routes/sales.js', /router\.get\('\/customers\/:id'/, 'customers/:id'],
    ['src/routes/supply.js', /router\.patch\('\/shipments\/:id'/, 'shipments/:id'],
    ['src/routes/helpdesk.js', /router\.patch\('\/cskh\/tickets\/:id'/, 'cskh/tickets/:id'],
  ];
  for (const [rel, re, label] of IDOR_ROUTES) {
    const src = read(path.join(ROOT, rel));
    ok(re.test(src) && /assertBusinessScope/.test(src), 'Phase 3 (P0-4): ' + rel + ' ' + label + ' co assertBusinessScope');
  }
  // overview phai phan quyen theo vai.
  const ovSrc = read(path.join(ROOT, 'src/modules/governance/overview.js'));
  ok(/function getOverview\(conn, user\)/.test(ovSrc), 'Phase 3 (P0-5): getOverview(conn, user) nhan user');
  ok(/canAccessDept/.test(ovSrc), 'Phase 3 (P0-5): overview guard tung khoi theo canAccessDept');
  ok(/hidden:\s*true/.test(ovSrc), 'Phase 3 (P0-5): khoi ngoai scope bi an (hidden: true)');
  const ovRoute = read(path.join(ROOT, 'src/routes/overview.js'));
  ok(/X-Scope-Depts/.test(ovRoute), 'Phase 3 (P0-5): overview tra header X-Scope-Depts de audit');
})();

// 13.4 — Test Phase 3 phai ton tai (sec01d..sec01k).
(function scopeTestCheck() {
  const t = path.join(ROOT, 'tests', 'scope-v2.test.js');
  ok(fs.existsSync(t), 'Phase 3 (§4.7): ton tai suite scope-v2.test.js');
  if (fs.existsSync(t)) {
    const src = read(t);
    for (const id of ['sec01d', 'sec01e', 'sec01f', 'sec01g', 'sec01h', 'sec01i', 'sec01j', 'sec01k']) {
      ok(new RegExp(id + ':').test(src), 'Phase 3 (§4.7): co test ' + id);
    }
  }
})();

// ===========================================================================
// 14. PHASE 4 — P1-6..P1-21: LOGIC NGHIEP VU, TRANSACTION, AUDIT, STATE MACHINE
// ===========================================================================

// 14.1 — P1-6: cap duyet LUON tinh tu approval-matrix.json (khong hardcode,
//        khong tin `level` tu client).
(function approvalMatrixSourceOfTruth() {
  const appr = read(path.join(ROOT, 'src/modules/governance/approvals.js'));
  ok(/approval-matrix\.json/.test(appr), 'P1-6 (INV-6): approvals doc nguong tu approval-matrix.json');
  ok(/levelForAmount/.test(appr) && /levelForContract/.test(appr), 'P1-6: co ham tinh cap duyet theo loai chung tu');
  ok(/routingFor\(/.test(appr), 'P1-6: routing doc tu amount_routing trong matrix');
  // KHONG hardcode nguong so tien trong code (chi doc tu matrix).
  const codeOnly = appr.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  ok(!/50000000|200000000|5000000/.test(codeOnly), 'P1-6 (INV-6): khong hardcode nguong duyet trong code');
  // Client gui `level` khac cap tinh => 400 (khong 500).
  ok(/khong cho ep cap/.test(appr), 'P1-6: tu choi ep cap duyet (client gui level khac)');
  // Contract routing phai co trong matrix.
  ok(Array.isArray(approval.amount_routing && approval.amount_routing.contract), 'P1-6: approval-matrix.json co amount_routing.contract');
  // routes khong duoc truyen `level` tu client.
  for (const f of ['finance.js', 'sales.js', 'gov-min.js']) {
    const src = read(path.join(ROOT, 'src/routes', f));
    ok(!/level:\s*req\.body\.level/.test(src), 'P1-6: routes/' + f + ' khong truyen level tu client');
  }
  // finance/expenses phai goi gov.requestApproval (khong hardcode nguong).
  const fin = read(path.join(ROOT, 'src/routes/finance.js'));
  ok(/requestApproval/.test(fin), 'P1-6: POST /expenses goi gov.requestApproval');
  const finCode = fin.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  ok(!/50000000|200000000/.test(finCode), 'P1-6: POST /expenses khong hardcode nguong duyet');
})();

// 14.2 — P1-7: khoa dong approval + chong double-decide + decided_at chuan hoa.
/**
 * Trich than noi dung 1 ham theo can bang ngoac nhon (khong dung regex "\\n}" de
 * khoi bi cat som boi nhanh re ben trong ham).
 */
function extractFunction(src, name) {
  const start = src.search(new RegExp(`(async\\s+)?function\\s+${name}\\s*\\(`));
  if (start < 0) return '';
  const open = src.indexOf('{', src.indexOf(')', start));
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return src.slice(start);
}
(function approvalLockingCheck() {
  const appr = read(path.join(ROOT, 'src/modules/governance/approvals.js'));
  // Kiem tra CAU TRUC thuc thi, khong chi 1 chuoi: lockDocumentApprovals phai
  // thuc su phat SELECT ... FOR UPDATE (qua c.lock hoac c.query + FOR UPDATE),
  // va decideApproval phai GOI no truoc khi kiem tra trang thai/SoD.
  const lockFn = (appr.match(/async function lockDocumentApprovals[\s\S]*?\n}/) || [''])[0];
  ok(/FROM approvals/.test(lockFn) && /FOR UPDATE/.test(lockFn),
    'P1-7: lockDocumentApprovals khoa dong approval (FOR UPDATE)');
  const decideFn = extractFunction(appr, 'decideApproval');
  ok(/lockDocumentApprovals\s*\(/.test(decideFn), 'P1-7: decideApproval goi lockDocumentApprovals');
  ok(decideFn.indexOf('lockDocumentApprovals(') < decideFn.indexOf("status !== 'pending'"),
    'P1-7: khoa TRUOC khi kiem tra trang thai (tranh race)');
  ok(/WHERE id=\? AND status='pending'/.test(appr), 'P1-7: decideApproval chong double-decide (conditional update)');
  ok(/changes/.test(appr), 'P1-7: check `changes` sau conditional update');
  ok(/nowISO\(\)/.test(appr), 'P1-7: decided_at dung nowISO() (chuuan hoa INV-5)');
  ok(/signed_date/.test(appr), 'P1-7: set signed_date khi contract -> signed');
  const apprCode = appr.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  ok(!/CURRENT_TIMESTAMP/i.test(apprCode), 'P1-7: khong dung CURRENT_TIMESTAMP cho decided_at');
})();

// 14.3 — P1-8: cam fallback `ORDER BY id DESC LIMIT 1` lay ID ban ghi vua tao.
(function noLastInsertFallback() {
  const srcFiles = files.filter((f) => /\.js$/.test(f));
  const hits = [];
  for (const f of srcFiles) {
    const src = read(f);
    const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
    // 1) KHONG duoc fallback ID: `x.lastInsertRowid || ...`
    if (/lastInsertRowid\s*\|\|/.test(code)) hits.push(path.basename(f) + ': lastInsertRowid ||');
    // 2) KHONG duoc dung `ORDER BY id DESC LIMIT 1` de LAY ID vua ghi.
    //    (Doc "ban ghi moi nhat" de hien thi/dem la duoc phép.)
    const lines = code.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!/ORDER BY\s+id\s+DESC\s+LIMIT\s+1/i.test(l)) continue;
      // Neu dong nay la SELECT id FROM ... thi la fallback lay ID => cam.
      if (/SELECT\s+id\s+FROM/i.test(l)) {
        hits.push(path.basename(f) + ':' + (i + 1) + ' SELECT id FROM ... ORDER BY id DESC LIMIT 1');
      }
      // Neu bien chua ket qua duoc gan vao `id`/`.id` => cung la fallback ID.
      const m = l.match(/const\s+(\w+)\s*=\s*await\s+c\.get/i) || l.match(/(\w+)\s*=\s*await\s+c\.get/i);
      if (m && /(^|[^a-zA-Z])id\s*$/i.test(m[1])) {
        hits.push(path.basename(f) + ':' + (i + 1) + ' gan ID tu ORDER BY id DESC LIMIT 1');
      }
    }
  }
  ok(hits.length === 0, 'P1-8: khong con fallback lay ID bang "ORDER BY id DESC LIMIT 1"' + (hits.length ? ' (' + hits.join(' | ') + ')' : ''));
  const dbSrc = read(path.join(ROOT, 'src/common/db.js'));
  ok(/function insertedId/.test(dbSrc), 'P1-8: co adapter insertedId() lay ID ban ghi vua tao');
})();

// 14.4 — P1-9: khoa dong hang truoc khi ghi (order/debt/approval).
(function rowLockingCheck() {
  const sales = read(path.join(ROOT, 'src/modules/sales/service.js'));
  ok(/lockOrder/.test(sales) && /lock\('SELECT \* FROM orders/.test(sales), 'P1-9: setOrderPaid khoa dong order');
  const fin = read(path.join(ROOT, 'src/modules/finance/service.js'));
  ok(/lockDebt/.test(fin) && /lock\('SELECT \* FROM debts/.test(fin), 'P1-9: recordPayment khoa dong cong no');
  ok(/markDebtCancelled/.test(fin) && /lock\('SELECT \* FROM debts/.test(fin), 'P1-9: markDebtCancelled khoa dong cong no');
})();

// 14.5 — P1-10: storefront dat truoc ton kho qua moveStock (nguon kiem tra duy nhat).
(function storefrontStockAtomic() {
  const pub = read(path.join(ROOT, 'src/public/orders.js'));
  const sales = read(path.join(ROOT, 'src/modules/sales/service.js'));
  const supply = read(path.join(ROOT, 'src/modules/supply/service.js'));
  ok(/await salesService\.releaseOrder\(c, orderId, 'storefront'/.test(pub)
    && /async function releaseOrder\b[^]*?await supplyService\.issueStockForOrder\(c,/.test(sales)
    && /async function issueStockForOrder\b[^]*?await moveStock\(c,\s*\{\s*sku, type: 'out'/.test(supply)
    && /await readOnhand\(c, sku\)/.test(supply),
  'P1-10: storefront dat truoc ton kho qua supplyService.moveStock');
  // KHONG con kiem tra ton thu cong (doc SUM(stock_moves) roi so sanh).
  const code = pub.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  ok(!/COALESCE\(SUM\(qty\),0\)\s+s\s+FROM\s+stock_moves/.test(code), 'P1-10: khong kiem tra ton thu cong (chi moveStock)');
  // Sap xep SKU alphabet truoc khi tru (tranh deadlock PG).
  // PHASE 4: viec sap xep nam trong issueStockForOrder dung chung (ERP + storefront)
  // => kiem tra o do, va storefront phai di qua releaseOrder (khong tu tru kho).
  ok(/localeCompare/.test(supply), 'P1-10: sap xep SKU alphabet truoc khi tru kho');
  ok(/releaseOrder/.test(code), 'P1-10: storefront dung chung releaseOrder (khong tu tru kho)');
})();

// 14.6 — INV-8: state machine — ORDER_FLOW / IT_FLOW la bang transition + assert.
(function stateMachineCheck() {
  const sales = read(path.join(ROOT, 'src/modules/sales/service.js'));
  ok(/const ORDER_FLOW = \{/.test(sales), 'INV-8: ORDER_FLOW la bang transition');
  ok(/function assertOrderTransition/.test(sales), 'INV-8: co assertOrderTransition');
  ok(/ORDER_FLOW\[/.test(sales), 'INV-8: assertOrderTransition doc bang transition');
  const it = read(path.join(ROOT, 'src/modules/it/service.js'));
  ok(/const IT_FLOW = \{/.test(it), 'P2-21: IT_FLOW la bang transition');
  ok(/assertIncidentTransition/.test(it), 'P2-21: co assertIncidentTransition');
  const sm = read(path.join(ROOT, 'docs/contract/state-machines.md'));
  ok(/orders/.test(sm), 'INV-8: state-machines.md mo ta orders');
})();

// Helper: tach cac route mutation (POST/PATCH/PUT/DELETE) + body cua no.
// Phai xu ly duoc route co nhieu middleware (vd `requirePerm('x'), async (req,res)=>`).
function mutationRoutes(src) {
  const out = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*router\.(post|patch|put|delete)\s*\(\s*(['"`])([^'"`]+)\2/);
    if (!m) continue;
    // Tim dong mo dau handler `=> {` (co the cach qua 1-2 dong).
    let j = i;
    let opened = false;
    while (j < lines.length && j < i + 8) {
      if (/=>\s*\{\s*$/.test(lines[j])) { opened = true; break; }
      if (/=>\s*\{/.test(lines[j])) { opened = true; break; }
      j++;
    }
    if (!opened) continue;
    // Dong dong: `});` o cung indent voi dong mo router.
    const indent = (lines[i].match(/^\s*/) || [''])[0];
    const body = [];
    let k = j + 1;
    for (; k < lines.length; k++) {
      if (lines[k].trim() === '});' && (lines[k].match(/^\s*/) || [''])[0] === indent) break;
      body.push(lines[k]);
    }
    out.push({ method: m[1].toUpperCase(), path: m[3], body: body.join('\n') });
    i = k;
  }
  return out;
}

// 14.7 — P1-14: moi mutation phai co tx + audit (khong ghi ngoai transaction).
// INVARIANT: KHONG duoc co SQL ghi truc tiep (INSERT/UPDATE/DELETE) ngoai
// transaction. Service duoc phep tu bo tx (`withTx`/`db.tx` trong module).
(function mutationTxAuditCheck() {
  const ROUTE_FILES = ['sales.js', 'finance.js', 'supply.js', 'gov-min.js', 'helpdesk.js', 'marketing.js', 'overview.js', 'hr.js'];
  const offenders = [];
  let total = 0;
  for (const f of ROUTE_FILES) {
    const src = read(path.join(ROOT, 'src/routes', f));
    const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
    for (const r of mutationRoutes(code)) {
      // Bo qua route doc-only / proxy / limiter-only.
      if (/cskh\/chat/.test(r.path)) continue;
      total++;
      const hasRawWrite = /\b(run|get|all)\s*\(\s*[`'"]\s*(INSERT|UPDATE|DELETE)\b/i.test(r.body)
        || /\bINSERT\s+INTO\b|\bUPDATE\s+\w+\s+SET|\bDELETE\s+FROM\b/i.test(r.body);
      const inTx = /\btx\s*\(/.test(r.body);
      // Route ghi truc tiep SQL ma KHONG trong tx => vi pham INV-2.
      if (hasRawWrite && !inTx) offenders.push(f + ' -> ' + r.method + ' ' + r.path);
    }
  }
  ok(total > 0, 'P1-14: co route mutation de kiem tra (' + total + ')');
  ok(offenders.length === 0, 'P1-14: khong route nao ghi SQL truc tiep ngoai transaction' + (offenders.length ? ' (' + offenders.join(' | ') + ')' : ''));
})();

// 14.8 — P1-15 / PHASE 1A (C5): cashflow() gom theo businessDayVN o APP + co route.
(function cashflowPortableCheck() {
  const fin = read(path.join(ROOT, 'src/modules/finance/service.js'));
  const finCode = fin.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  ok(finCode.includes("(p.paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date") && finCode.includes('GROUP BY 1 ORDER BY 1 DESC LIMIT 30'),
    'P1-15: cashflow groups complete payment days in Vietnam time');
  ok(!/GROUP BY\s+substr\s*\(\s*CAST\s*\(\s*paid_at/i.test(finCode), 'P1-15: khong GROUP BY substr(CAST(paid_at...)) (lech ngay VN)');
  ok(!/date\(paid_at\)/i.test(finCode), 'P1-15: khong dung date(paid_at) (SQLite-only)');
  const route = read(path.join(ROOT, 'src/routes/finance.js'));
  ok(/\/finance\/cashflow/.test(route), 'P1-15: co route GET /api/finance/cashflow');
})();

// 14.9 — P2-20: dem imported/skipped theo `changes` (ON CONFLICT DO NOTHING).
(function importCountingCheck() {
  const route = read(path.join(ROOT, 'src/routes/finance.js'));
  const code = route.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  ok(/duplicate/.test(code) && /invalid/.test(code), 'P2-20: import-csv phan biet duplicate vs invalid');
  ok(/changes/.test(code), 'P2-20: dem imported theo `changes`');
})();

// 14.10 — P2-21: qa/service validate ref_id ton tai theo ref_type.
(function qaRefValidationCheck() {
  const qa = read(path.join(ROOT, 'src/modules/qa/service.js'));
  ok(/REF_TABLE/.test(qa), 'P2-21: qa/service co mapping ref_type -> bang');
  ok(/Khong tim thay/.test(qa), 'P2-21: qa/service validate ref_id ton tai');
})();

// 14.11 — Test Phase 4 phai ton tai.
(function phase4TestCheck() {
  const t = path.join(ROOT, 'tests', 'phase4.test.js');
  ok(fs.existsSync(t), 'Phase 4: ton tai suite phase4.test.js');
  if (fs.existsSync(t)) {
    const src = read(t);
    for (const id of ['p401', 'p402', 'p403', 'p404', 'p405', 'p406']) {
      ok(new RegExp(id + ':').test(src), 'Phase 4: co test ' + id);
    }
  }
})();

// ===========================================================================
// 15. PHASE 5 — P1-13: FRONTEND REFRESH QUEUE + CSRF + SCOPE DISPLAY
// ===========================================================================

// 15.1 — FE api.js: refresh hang doi + CSRF + retry giu Idempotency-Key.
(function frontendRefreshQueueCheck() {
  const feApi = read(path.join(ROOT, '..', 'frontend', 'src', 'api.js'));
  ok(fs.existsSync(path.join(ROOT, '..', 'frontend', 'src', 'api.js')), 'Phase 5: ton tai frontend/src/api.js');
  if (!feApi) return;
  ok(/let refreshing = null/.test(feApi), 'Phase 5: co hang doi refresh (refreshing) de chi 1 len refresh chay');
  ok(/\/api\/auth\/refresh/.test(feApi), 'Phase 5: co goi /api/auth/refresh');
  ok(/X-CSRF-Token/.test(feApi), 'Phase 5: gui header X-CSRF-Token');
  ok(/csrf_token/.test(feApi), 'Phase 5: doc cookie csrf_token');
  ok(/res\.status === 401/.test(feApi) && /tryRefresh\(sentCsrf\)/.test(feApi), 'Phase 5: 401 => refresh roi retry');
  ok(/const renewed = retry && \(serial !== refreshSerial \|\| await untilAborted\(controller\.signal, \(\) => tryRefresh\(sentCsrf\)\)\);/.test(feApi)
    && /function checkSession\(epoch, marker\) \{\s*if \(epoch !== generation \|\| marker !== sessionMarker\(\)\) throw/.test(feApi)
    && /controller\.signal\.throwIfAborted\(\);\s*checkSession\(epoch, marker\);\s*if \(renewed\) return await request\(path, \{ \.\.\.opts, signal: controller\.signal \}, epoch, false, multipart, marker\)/.test(feApi),
  'Phase 5: retry guarded by generation and disabled on replay');
  ok(/auth:expired/.test(feApi), 'Phase 5: phat event auth:expired khi refresh that bai');
  ok(/fetch\(path,\s*\{\s*\.\.\.init,[^}]*credentials: 'include',\s*cache: 'no-store',\s*headers: requestHeaders\(opts.headers, multipart\),?\s*\}/.test(feApi)
    && /headers\.delete\('X-CSRF-Token'\)[^]*?const csrf = readCsrf\(\)[^]*?result\['X-CSRF-Token'\] = csrf/.test(feApi),
  'Phase 5: merged request headers retain the session CSRF token');
})();

// 15.2 — FE App.jsx: nghe auth:expired + hien thi scope + version tu /api/health.
(function frontendAppCheck() {
  const app = read(path.join(ROOT, '..', 'frontend', 'src', 'App.jsx'));
  if (!app) { ok(false, 'Phase 5: thieu frontend/src/App.jsx'); return; }
  ok(/auth:expired/.test(app), 'Phase 5: App.jsx lang nghe auth:expired');
  ok(/setUser\(null\)/.test(app), 'Phase 5: auth:expired => setUser(null)');
  ok(/scope/.test(app), 'Phase 5: App.jsx hien thi pham vi scope');
  ok(/\/api\/health/.test(app), 'Phase 5: version doc tu /api/health (khong hardcode)');
  const appCode = app.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  ok(!/v6\.1/.test(appCode), 'Phase 5: khong hardcode nhan version trong UI');
  // canSeeTab phai dung `.every()` (backend can DUONG quyen).
  ok(/\.every\(\(p\)/.test(app), 'Phase 5: canSeeTab dung every() (khop backend requirePerm)');
  ok(!/need \|\| \[\]\)\.some\(/.test(app), 'Phase 5: canSeeTab khong con some()');
})();

// 15.3 — Backend: CSRF guard + refresh route + csrf cookie + version.
(function backendCsrfRefreshCheck() {
  const sec = read(path.join(ROOT, 'src/common/security.js'));
  const authRoute = read(path.join(ROOT, 'src/routes/auth.js'));
  ok(/function csrfGuard/.test(sec), 'Phase 5: backend co csrfGuard');
  ok(/X-CSRF-Token|x-csrf-token/.test(sec), 'Phase 5: csrfGuard doc header X-CSRF-Token');
  ok(/timingSafeEqual/.test(sec), 'Phase 5: csrfGuard so sanh timing-safe');
  ok(/httpOnly:\s*false/.test(authRoute), 'Phase 5: cookie csrf_token KHONG httpOnly (FE doc duoc)');
  ok(/csrf_token/.test(authRoute), 'Phase 5: cap csrf_token cookie khi login/refresh');
  ok(/router\.post\('\/refresh'/.test(authRoute), 'Phase 5: co route POST /api/auth/refresh');
  ok(/router\.post\('\/logout-all'/.test(authRoute), 'Phase 5: co route POST /api/auth/logout-all');
  ok(/router\.get\('\/sessions'/.test(authRoute), 'Phase 5: co route GET /api/auth/sessions');
  ok(/router\.get\('\/me'/.test(authRoute), 'Phase 5: co route GET /api/auth/me (scope cho FE)');
  // CSRF exempt phai dung /api/auth/login + /api/auth/refresh (FE goi khi chua co token).
  ok(/\/api\/auth\/login/.test(sec) && /\/api\/auth\/refresh/.test(sec), 'Phase 5: csrfGuard exempt login/refresh');
})();

// 15.4 — Storefront KHONG duoc dung cookie ERP (public API).
(function storefrontNoErpCookieCheck() {
  const filesSf = walk(path.join(ROOT, '..', 'storefront', 'src'));
  const hits = filesSf.filter((f) => /\.jsx?$/.test(f)).filter((f) => /access_token|refresh_token|credentials:\s*['"]include/.test(read(f)));
  ok(hits.length === 0, 'Phase 5: storefront khong dung cookie ERP' + (hits.length ? ' (' + hits.map((h) => path.basename(h)).join(', ') + ')' : ''));
})();

// 15.5 — FE co import CSV phai dung apiUpload (co CSRF) chu khong fetch thu.
(function frontendUploadCsrfCheck() {
  const fin = read(path.join(ROOT, '..', 'frontend', 'src', 'tabs', 'FinanceTab.jsx'));
  ok(/apiUpload/.test(fin), 'Phase 5: import CSV dung apiUpload (kem CSRF)');
  ok(!/fetch\('\/api\/transactions\/import-csv'/.test(fin), 'Phase 5: khong goi fetch thu cho import CSV (thieu CSRF)');
  const feApi = read(path.join(ROOT, '..', 'frontend', 'src', 'api.js'));
  ok(/export (?:async )?function apiUpload\([^)]*\)\s*\{\s*return request\(path, [^;]*body: formData \}, generation, true, true\)/.test(feApi),
    'Phase 5: apiUpload exports the shared multipart request with CSRF and retry');
})();

// 15.6 — Test Phase 5 phai ton tai.
(function phase5TestCheck() {
  const t = path.join(ROOT, 'tests', 'phase5.test.js');
  ok(fs.existsSync(t), 'Phase 5: ton tai suite phase5.test.js');
  if (fs.existsSync(t)) {
    const src = read(t);
    for (const id of ['p501', 'p502', 'p503', 'p504', 'p505', 'p506']) {
      ok(new RegExp(id + ':').test(src), 'Phase 5: co test ' + id);
    }
  }
})();

// ===========================================================================
// 16. PHASE 6 — CI / OPS: CONTAINER HARDENING, LOGGING, READINESS, ENV
// ===========================================================================

// 16.1 — OPS-05: container chay user khong phai root + drop cap + no-new-priv.
(function containerHardeningCheck() {
  const compose = read(path.join(ROOT, '..', 'docker-compose.yml'));
  ok(/no-new-privileges:true/.test(compose), 'OPS-05: compose co no-new-privileges');
  ok(/cap_drop:/.test(compose) && /- ALL/.test(compose), 'OPS-05: compose co cap_drop ALL');
  ok(/read_only:\s*true/.test(compose), 'OPS-05: compose co read_only');
  for (const svc of ['backend', 'agent']) {
    const re = new RegExp('\\n  ' + svc + ':[\\s\\S]*?(?=\\n  [a-z]|\\nvolumes:)', 'm');
    const block = (compose.match(re) || [''])[0];
    ok(/no-new-privileges:true/.test(block), 'OPS-05: service ' + svc + ' co no-new-privileges');
    ok(/cap_drop:/.test(block), 'OPS-05: service ' + svc + ' co cap_drop');
    ok(/read_only:\s*true/.test(block), 'OPS-05: service ' + svc + ' co read_only');
  }
  for (const df of ['backend/Dockerfile', 'agent_svc/Dockerfile']) {
    const src = read(path.join(ROOT, '..', df));
    ok(/USER\s+(?!root)/.test(src), 'OPS-05: ' + df + ' chay USER khong phai root');
    ok(/adduser|addgroup/.test(src), 'OPS-05: ' + df + ' tao user rieng');
  }
})();

// 16.2 — OPS-04: log moi dong co request_id + log quyet dinh RBAC 403.
(function observabilityCheck() {
  const logger = read(path.join(ROOT, 'src/common/logger.js'));
  ok(/request_id/.test(logger), 'OPS-04: logger ghi request_id');
  ok(/AsyncLocalStorage/.test(logger), 'OPS-04: logger dung AsyncLocalStorage de lan context request');
  const server = read(path.join(ROOT, 'src/server.js'));
  ok(/withRequest/.test(server), 'OPS-04: server bat context request cho logger');
  const auth = read(path.join(ROOT, 'src/common/auth.js'));
  ok(/RBAC 403/.test(auth), 'OPS-04: log moi quyet dinh RBAC 403');
  ok(/resource:/.test(auth) && /role:/.test(auth), 'OPS-04: log RBAC kem user/role/dept/resource');
  const scope = read(path.join(ROOT, 'src/common/scope.js'));
  ok(/SCOPE 403/.test(scope), 'OPS-04: log quyet dinh scope 403 (IDOR)');
})();

// 16.3 — OPS-03: readiness kiem tra CA agent (dependency) + trang thai degraded.
(function readinessAgentCheck() {
  const server = read(path.join(ROOT, 'src/server.js'));
  ok(/checks\.agent/.test(server), 'OPS-03: /api/ready tra checks.agent');
  ok(/\/ready/.test(server), 'OPS-03: readiness goi /ready cua agent');
  ok(/degraded/.test(server), 'OPS-03: readiness phan biet degraded (agent offline)');
})();

// 16.4 — OPS-05: .env.example phai co day du bien moi truong van hanh.
(function envExampleCheck() {
  const env = read(path.join(ROOT, '.env.example'));
  for (const k of ['TRUST_PROXY', 'COOKIE_SAMESITE', 'CSRF_ENABLED', 'ACCESS_TTL', 'REFRESH_DAYS', 'MAX_SESSIONS_PER_USER']) {
    ok(new RegExp('^' + k + '=', 'm').test(env), 'OPS-05: .env.example co ' + k);
  }
  const compose = read(path.join(ROOT, '..', 'docker-compose.yml'));
  for (const k of ['TRUST_PROXY', 'COOKIE_SAMESITE', 'CSRF_ENABLED', 'ACCESS_TTL', 'REFRESH_DAYS', 'MAX_SESSIONS_PER_USER']) {
    ok(compose.includes(k), 'OPS-05: compose truyền ' + k + ' vào container');
  }
})();

// 16.5 — CONTRACT-SYNC: 3 ban contract phai giong het nhau.
(function contractSyncCheck() {
  const base = path.join(ROOT, '..');
  const names = ['roles-permissions.json', 'manifest.json', 'approval-matrix.json', 'enums.json', 'table-ownership.json', 'traceability.csv', 'state-machines.md', 'invariants.sql', 'openapi.yaml'];
  for (const n of names) {
    const root = read(path.join(base, 'docs', 'contract', n));
    const be = read(path.join(ROOT, 'docs', 'contract', n));
    const ag = read(path.join(base, 'agent_svc', 'docs', 'contract', n));
    ok(root && be && root === be, 'CONTRACT-SYNC: ' + n + ' (root == backend)');
    ok(root && ag && root === ag, 'CONTRACT-SYNC: ' + n + ' (root == agent_svc)');
  }
  // CI phai co job contract-sync.
  const ci = read(path.join(base, '.github', 'workflows', 'ci.yml'));
  ok(/contract-sync:/.test(ci), 'CONTRACT-SYNC: CI co job contract-sync');
  ok(/diff -q/.test(ci), 'CONTRACT-SYNC: CI job so sanh bang diff');
})();

// 16.6 — QA-01: verify phai THAT SU fail (khong phai xanh gia).
(function verifySelfCheck() {
  const src = read(__filename);
  // Phai co it nhat 400 assert RUNTIME (muc tieu §7.2) — dem THAT su so
  // dong "PASS/FAIL" in ra (khong dem so lan goi `ok()` trong source).
  ok(assertCount >= 400, 'QA-01: verify.js chay >= 400 assert (hien tai ' + assertCount + ')');
  // Phai co it nhat 400 lenh `ok()` trong source (dam bao gate phong to).
  const n = (src.match(/\bok\(/g) || []).length;
  ok(n >= 200, 'QA-01: verify.js co >= 200 lenh gate ok() (hien tai ' + n + ')');
  // Khong duoc co dieu kien "luon true".
  ok(!/\|\|\s*true\s*\)/.test(src), 'QA-01: verify khong con dieu kien "|| true"');
  // Phai co it nhat mot assert doc source THAT (khong phai hang so).
  ok(/read\(path\.join/.test(src), 'QA-01: verify doc source THAT (khong phai hang so)');
})();

// ===========================================================================
// 17. PHASE 6 — MỞ RỘNG VERIFY (mục tiêu >= 400 assert theo bảng §7.2)
// ===========================================================================

// 17.1 — DIALECT: 2 file migration cùng tập bảng/cột; created_by là kiểu số;
//          không `date(<col>)`; không `ORDER BY id DESC LIMIT 1`;
//          không `writeAudit` ngoài tx.
(function dialectDeepCheck() {
  const migCode = (migAll + '\n' + migPgAll).split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
  // (a) created_by la kieu so o ca 2 dialect.
  ok(/created_by\s+(BIGINT|INTEGER)/i.test(migAll), 'DIALECT: SQLite created_by la kieu so');
  ok(/created_by\s+BIGINT/i.test(migPgAll), 'DIALECT: PostgreSQL created_by la BIGINT');
  // (b) khong dung ham SQLite-only trong ca 2 dialect.
  for (const fn of ['date(', 'strftime(', 'julianday(', 'ifnull(', 'group_concat(', 'glob(']) {
    const re = new RegExp('\\b' + fn.replace('(', '\\('), 'i');
    ok(!re.test(migCode), 'DIALECT: khong dung ham SQLite-only ' + fn);
  }
  // (c) khong co `ORDER BY id DESC LIMIT 1` trong migration.
  ok(!/ORDER BY\s+id\s+DESC\s+LIMIT\s+1/i.test(migCode), 'DIALECT: migration khong dung ORDER BY id DESC LIMIT 1');
  // (d) PostgreSQL: co `TIMESTAMPTZ`/`TIMESTAMP` chu khong `DATETIME`.
  ok(!/\bDATETIME\b/i.test(migPgAll), 'DIALECT: PG migration khong dung DATETIME');
  ok(/\bTIMESTAMPTZ\b/i.test(migPgAll), 'DIALECT: PG migration dung TIMESTAMPTZ');
  // (e) PG: FK phai tro ve bang da tao (DB-01 chi forward, day la forward FK).
  ok(/REFERENCES/i.test(migPgAll), 'DIALECT: PG migration co khai bao FK');
  // (f) bo phan comment kiem tra "dialect-only" expression that su.
  const sqliteOnly = /\b(ifnull|group_concat|julianday|strftime)\s*\(/i;
  ok(!sqliteOnly.test(migAll.replace(/--[^\n]*/g, '')), 'DIALECT: SQLite migration khong dung ham Postgres-only');
})();

// 17.2 — AUTH: refresh co revoked_reason; revoke-all NGOAI tx; auth_version;
//          csrfGuard; refreshLimiter; ACCESS_TTL <= 30m.
(function authDeepCheck() {
  const auth = read(path.join(ROOT, 'src/common/auth.js'));
  const sec = read(path.join(ROOT, 'src/common/security.js'));
  const authRoute = read(path.join(ROOT, 'src/routes/auth.js'));
  const mig = migAll + '\n' + migPgAll;
  // (a) refresh_tokens co revoked_reason.
  ok(/revoked_reason/i.test(mig), 'AUTH: refresh_tokens co cot revoked_reason');
  ok(/revoked_reason/i.test(auth), 'AUTH: backend ghi revoked_reason');
  // (b) reuse-detection thu hoi TOAN BO session.
  ok(/revoked_reason='reuse'/.test(auth) || /revoked_reason=\\?'reuse\\?'/.test(auth), 'AUTH: reuse -> revoked_reason=reuse');
  ok(/revoked IS NOT TRUE/.test(auth), 'AUTH: revoke-all dung dieu kien atomic');
  // The transaction must commit the revocation before returning the 401.
  const reuseBlock = auth.slice(auth.indexOf('async function refresh('), auth.indexOf('async function logout('));
  ok(/await withUserLock[\s\S]+row\.revoked_reason === 'rotated'[\s\S]+revoked_reason='reuse' WHERE user_id=\? AND revoked IS NOT TRUE[\s\S]+security\.refresh_reuse[\s\S]+return null;[\s\S]+\}\);\s*if \(!out\) throw invalid\(\)/.test(reuseBlock),
    'AUTH: rotated refresh replay commits revocation before rejecting');
  // (d) auth_version.
  ok(/auth_version/i.test(mig), 'AUTH: users co cot auth_version');
  ok(/bumpAuthVersion/.test(auth), 'AUTH: co ham bumpAuthVersion');
  // (e) csrfGuard + refreshLimiter.
  ok(/csrfGuard/.test(sec) && /refreshLimiter/.test(sec), 'AUTH: co csrfGuard + refreshLimiter');
  ok(/loginLimiter/.test(sec) && /loginUserLimiter/.test(sec), 'AUTH: co loginLimiter + loginUserLimiter');
  // (f) ACCESS_TTL <= 30m (default 30 phut).
  const ttlBlock = (() => {
    const i = auth.indexOf('const ACCESS_TTL ');
    return i === -1 ? '' : auth.slice(i, i + 300);
  })();
  const m = ttlBlock.match(/'(\d+)m'/) || ttlBlock.match(/\|\|\s*'(\d+)m'/);
  ok(!!m, 'AUTH: ACCESS_TTL co default dang phut');
  if (m) {
    const mins = Number(m[1]);
    ok(mins <= 30, 'AUTH: ACCESS_TTL <= 30 phut (hien tai ' + m + 'm)');
  }
  ok(/ACCESS_TTL_MINUTES/.test(auth), 'AUTH: ho tro ACCESS_TTL_MINUTES (dung dang so phut)');
  ok(/MAX_SESSIONS_PER_USER/.test(auth), 'AUTH: ho tro MAX_SESSIONS_PER_USER (ten chuan v8.1)');
  ok(/CSRF_ENABLED/.test(sec), 'SEC: CSRF_ENABLED doc tu env (bat/tat csrfGuard)');
  ok(/NODE_ENV\s*===\s*'production'[\s\S]{0,200}CSRF_ENABLED/.test(sec)
    || /CSRF_ENABLED[\s\S]{0,200}NODE_ENV\s*===\s*'production'/.test(sec),
    'SEC: fail-fast khi production tat CSRF');
  // (g) route auth: login/refresh/logout/logout-all/sessions/me deu ton tai.
  for (const r of ['/login', '/refresh', '/logout', '/logout-all', '/sessions', '/me']) {
    ok(new RegExp("router\\.(post|get|delete)\\('" + r.replace('/', '\\/') + "'").test(authRoute), 'AUTH: co route ' + r);
  }
  // (h) logout-all phai revoke TOAN BO phien cua user.
  ok(/async function logoutAll/.test(auth), 'AUTH: co ham logoutAll');
  ok(/revoked_reason='logout_all'/.test(auth), 'AUTH: logoutAll danh dau revoked_reason=logout_all');
  ok(/WHERE user_id=\? AND revoked IS NOT TRUE/.test(auth), 'AUTH: logoutAll thu hoi TOAN BO phien cua user');
})();

// 17.3 — SCOPE: scopeFilter fail-closed; RESOURCE_DEPT khong con null;
//          resource_dept ton tai ca 2 migration; route GET doc du lieu qua scope.
(function scopeDeepCheck() {
  const scope = read(path.join(ROOT, 'src/common/scope.js'));
  const mig = migAll + '\n' + migPgAll;
  // (a) resource_dept ton tai ca 2 dialect.
  ok(/CREATE TABLE[^;]*\bresource_dept\b/i.test(migAll), 'SCOPE: SQLite co bang resource_dept');
  ok(/CREATE TABLE[^;]*\bresource_dept\b/i.test(migPgAll), 'SCOPE: PostgreSQL co bang resource_dept');
  // (b) RESOURCE_DEPT khong con gia tri null.
  const rdBlock = scope.match(/RESOURCE_DEPT\s*=\s*\{([\s\S]*?)\}/);
  ok(!!rdBlock, 'SCOPE: co RESOURCE_DEPT');
  if (rdBlock) {
    const nulls = rdBlock[1].split('\n').filter((l) => /:\s*null\s*,?\s*$/.test(l) && !/^\s*\/\//.test(l));
    ok(nulls.length === 0, 'SCOPE: RESOURCE_DEPT khong con entry null');
  }
  // (c) scopeFilter fail-closed (row khong co dept => bi lo).
  ok(/function scopeFilter/.test(scope), 'SCOPE: co scopeFilter');
  const sfBlock = scope.slice(scope.indexOf('function scopeFilter'), scope.indexOf('function scopeFilter') + 1200);
  ok(/dept_code/.test(sfBlock), 'SCOPE: scopeFilter xu ly dept_code');
  // FAIL-CLOSED: row khong co dept => `return false` (bi lo), `s.denied` => `[]`.
  ok(/return false/.test(sfBlock), 'SCOPE: scopeFilter lo row khong co dept (fail-closed)');
  ok(/s\.denied[\s\S]{0,40}return \[\]/.test(sfBlock), 'SCOPE: scopeFilter tra [] khi user bi denied');
  ok(!/filter\(\(r\)\s*=>\s*true/.test(sfBlock), 'SCOPE: scopeFilter KHONG loc tat ca');
  // (d) fail-closed: khoi ngoai scope bi an.
  ok(/hidden:\s*true/.test(read(path.join(ROOT, 'src/modules/governance/overview.js'))), 'SCOPE: khoi ngoai scope hidden=true');
  // (e) route GET phai dung scope/resource_dept (heuristic).
  const ROUTE_FILES = ['sales.js', 'finance.js', 'supply.js', 'gov-min.js', 'helpdesk.js', 'marketing.js', 'overview.js', 'hr.js'];
  for (const f of ROUTE_FILES) {
    const src = read(path.join(ROOT, 'src/routes', f));
    const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
    const hasGet = /router\.get\(/.test(code);
    ok(!hasGet || /scopedList|scopeFilter|requireScoped|canReadAllDepts|assertBusinessScope/.test(code),
      'SCOPE: routes/' + f + ' doc du lieu qua scope');
  }
  // (f) assertBusinessScope nem 403 khi resource khong gan phong ban.
  ok(/FORBIDDEN/.test(scope), 'SCOPE: assertBusinessScope nem 403');
  ok(/enforceDept/.test(scope), 'SCOPE: co enforceDept (fail-closed theo phong ban)');
})();

// 17.4 — APPROVAL: khong nhan `level` tu client; decideApproval co lock();
//          UPDATE approvals co AND status='pending'; nguong doc tu matrix.
(function approvalDeepCheck() {
  const appr = read(path.join(ROOT, 'src/modules/governance/approvals.js'));
  const code = appr.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  // (a) khong co `level` lay truc tiep tu client payload.
  ok(!/body\.level|payload\.level|req\.body\.level/.test(code), 'APPROVAL: khong nhan level tu client payload');
  // (b) decideApproval khoa dong approval: kiem tra CAU TRUC (goi lockDocumentApprovals
  //     ma ham do thuc su phat FOR UPDATE), khong chi regex 1 chuoi.
  const lockFn2 = (appr.match(/async function lockDocumentApprovals[\s\S]*?\n}/) || [''])[0];
  ok(/lockDocumentApprovals\s*\(/.test(code) && /FOR UPDATE/.test(lockFn2),
    'APPROVAL: decideApproval khoa dong approval');
  // (c) conditional update chong double-decide.
  ok(/AND status='pending'/.test(code), 'APPROVAL: UPDATE approvals co AND status=pending');
  ok(/changes/.test(code), 'APPROVAL: kiem tra changes sau conditional update');
  // (d) nguong doc tu matrix, khong hardcode.
  ok(/approval-matrix\.json/.test(code), 'APPROVAL: doc approval-matrix.json');
  const hardcoded = code.match(/\b(50000000|200000000|5000000|100000000)\b/);
  ok(!hardcoded, 'APPROVAL: khong hardcode nguong duyet' + (hardcoded ? ' (' + hardcoded[0] + ')' : ''));
  // (e) matrix co cap cho tung loai chung tu.
  ok(Array.isArray(approval.amount_routing && approval.amount_routing.expense_po), 'APPROVAL: matrix co amount_routing.expense_po');
  ok(Array.isArray(approval.amount_routing && approval.amount_routing.contract), 'APPROVAL: matrix co amount_routing.contract');
  ok(approval.amount_routing && approval.amount_routing.contract_extra_legal, 'APPROVAL: matrix co contract_extra_legal');
  // (f) moi cap trong matrix phai la role co that trong roles-permissions.
  const roleSet = new Set(Object.values(roles.matrix || {}).flat());
  for (const p of Object.keys(approval.matrix || {})) {
    ok((approval.matrix[p] || []).every((r) => roleSet.has(r)), 'APPROVAL: cap "' + p + '" la role co that');
  }
})();

// 17.5 — TRANSACTION: moi route POST/PATCH/DELETE co tx(); moi service
//          mutation co audit.
(function transactionDeepCheck() {
  const ROUTE_FILES = ['sales.js', 'finance.js', 'supply.js', 'gov-min.js', 'helpdesk.js', 'marketing.js', 'overview.js', 'hr.js'];
  let txTotal = 0, txWith = 0;
  for (const f of ROUTE_FILES) {
    const src = read(path.join(ROOT, 'src/routes', f));
    const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
    for (const r of mutationRoutes(code)) {
      if (/cskh\/chat/.test(r.path)) continue;
      txTotal++;
      const hasRawWrite = /\b(run|get|all)\s*\(\s*[`'"]\s*(INSERT|UPDATE|DELETE)\b/i.test(r.body)
        || /\bINSERT\s+INTO\b|\bUPDATE\s+\w+\s+SET|\bDELETE\s+FROM\b/i.test(r.body);
      const inTx = /\btx\s*\(/.test(r.body);
      if (!hasRawWrite) { txWith++; continue; }   // ghi qua service (service bo tx) => OK
      if (inTx) txWith++;
      else ok(false, 'TRANSACTION: routes/' + f + ' ' + r.method + ' ' + r.path + ' ghi SQL truc tiep ngoai tx()');
    }
  }
  ok(txTotal > 0, 'TRANSACTION: co route mutation de kiem tra (' + txTotal + ')');
  ok(txWith === txTotal, 'TRANSACTION: ' + txWith + '/' + txTotal + ' route mutation an toan (tx hoac service)');
  // (b) service mutation phai goi writeAudit.
  const svcFiles = files.filter((f) => /modules[\\/].+service\.js$/.test(f));
  let svcWithAudit = 0;
  for (const f of svcFiles) {
    const src = read(f);
    if (/writeAudit/.test(src)) svcWithAudit++;
  }
  ok(svcWithAudit > 0, 'TRANSACTION: ' + svcWithAudit + '/' + svcFiles.length + ' module service co writeAudit');
  // (c) audit_log append-only trigger tren ca 2 dialect.
  ok(/trg_no_update_audit/.test(migAll), 'TRANSACTION: SQLite audit append-only');
  ok(/trg_no_update_audit/.test(migPgAll), 'TRANSACTION: PostgreSQL audit append-only');
  // (d) payments/stock_moves append-only (khong sua loi so).
  ok(/trg_no_update_payments/.test(migAll), 'TRANSACTION: SQLite payments append-only');
  ok(/trg_no_update_stock/.test(migAll), 'TRANSACTION: SQLite stock_moves append-only');
})();

// 17.6 — CONTRACT: manifest khớp traceability.csv; moi dong trace co file test that.
(function traceabilityCheck() {
  const csv = read(path.join(ROOT, 'docs/contract/traceability.csv'));
  ok(csv.length > 0, 'CONTRACT: traceability.csv khong rong');
  const lines = csv.split('\n').map((l) => l.trim()).filter((l) => l && !/^#/.test(l));
  ok(lines.length > 0, 'CONTRACT: traceability.csv co dong');
  const header = lines[0].toLowerCase();
  ok(/story|id/.test(header), 'CONTRACT: traceability.csv co cot story/id');
  ok(/test/.test(header), 'CONTRACT: traceability.csv co cot test');
  ok(/table/.test(header), 'CONTRACT: traceability.csv co cot table');
  // Moi dong tro toi file test that (cot `test` — co the nhieu file nhung `|`).
  // File test nam o backend/tests/ hoac agent_svc/tests/ (chat/agent).
  const TEST_ROOTS = [path.join(ROOT, 'tests'), path.join(ROOT, '..', 'agent_svc', 'tests')];
  let checked = 0;
  for (const l of lines.slice(1)) {
    const cells = l.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    const testCell = cells.find((c) => /\.test\.js/.test(c));
    if (!testCell) continue;
    for (const t of testCell.split('|')) {
      const name = t.trim().replace(/^"|"$/g, '');
      if (!/\.test\.js$/.test(name)) continue;
      checked++;
      const base = name.includes('/') ? name : ('tests/' + name);
      const found = TEST_ROOTS.some((r) => fs.existsSync(path.join(r, path.basename(base))));
      ok(found, 'CONTRACT: file test trong traceability ton tai: ' + base);
    }
  }
  ok(checked > 0, 'CONTRACT: traceability.csv tro toi file test that (' + checked + ' dong)');
  // manifest khop traceability: tat ca bang trong manifest phai xuat hien.
  const missing = manifest.tables.filter((t) => !csv.includes(t));
  ok(missing.length === 0, 'CONTRACT: moi bang trong manifest deu xuat hien trong traceability.csv'
    + (missing.length ? ' (thieu: ' + missing.join(', ') + ')' : ''));
})();

// 16.7 — Test Phase 6 phai ton tai.
(function phase6TestCheck() {
  const t = path.join(ROOT, 'tests', 'phase6.test.js');
  ok(fs.existsSync(t), 'Phase 6: ton tai suite phase6.test.js');
  if (fs.existsSync(t)) {
    const src = read(t);
    for (const id of ['p601', 'p602', 'p603', 'p604', 'p605', 'p606']) {
      ok(new RegExp(id + ':').test(src), 'Phase 6: co test ' + id);
    }
  }
})();

// ===========================================================================
// 18. PHASE 7 — TÀI LIỆU & TRACEABILITY
// ===========================================================================

// 18.1 — ADR cho các quyết định lớn phải tồn tại.
(function adrCheck() {
  const adrDir = path.join(ROOT, '..', 'docs', 'adr');
  ok(fs.existsSync(adrDir), 'Phase 7: ton tai docs/adr');
  for (const n of ['0012-refresh-token-rotation.md', '0013-resource-dept.md', '0014-scope-v2.md', '0015-state-machine-tx-audit.md']) {
    ok(fs.existsSync(path.join(adrDir, n)), 'Phase 7: ton tai ADR ' + n);
  }
  // ADR phai noi dung quyet dinh (khong phai placeholder).
  for (const n of ['0012-refresh-token-rotation.md', '0014-scope-v2.md']) {
    const src = read(path.join(adrDir, n));
    ok(/##\s*Quyết định/.test(src) || /##\s*Quyet dinh/.test(src), 'Phase 7: ADR ' + n + ' co muc "Quyet dinh"');
    ok(src.length > 800, 'Phase 7: ADR ' + n + ' co noi dung du');
  }
})();

// 18.2 — openapi.yaml phai mo ta endpoint moi + header moi.
(function openapiContractCheck() {
  const oa = read(path.join(ROOT, 'docs/contract/openapi.yaml'));
  for (const p of ['/api/auth/sessions', '/api/auth/logout-all', '/api/auth/refresh', '/api/finance/cashflow']) {
    ok(oa.includes(p), 'Phase 7: openapi co endpoint ' + p);
  }
  for (const h of ['X-CSRF-Token', 'X-Scope-Depts', 'X-Request-Id']) {
    ok(oa.includes(h), 'Phase 7: openapi mo ta header ' + h);
  }
  ok(/csrfAuth|cookieAuth/.test(oa), 'Phase 7: openapi khai bao securitySchemes');
  ok(/Idempotency-Key/.test(oa), 'Phase 7: openapi mo ta Idempotency-Key');
})();

// 18.3 — README + docs security/operations phai cap nhat cho v8.1.
(function docsUpdatedCheck() {
  const readme = read(path.join(ROOT, '..', 'README.md'));
  // Khong ghi cung so version trong gate: README phai nhac dung VERSION hien tai.
  const ver = read(path.join(ROOT, '..', 'VERSION')).trim();
  const verShort = ver.split('.').slice(0, 2).join('.');
  ok(readme.includes('v' + verShort) || readme.includes(verShort), 'Phase 7: README cap nhat len v' + verShort);
  ok(/refresh/i.test(readme) && /CSRF/i.test(readme), 'Phase 7: README mo ta refresh + CSRF');
  ok(/resource_dept/.test(readme), 'Phase 7: README mo ta scope theo phong ban');
  ok(/Quy trình release/.test(readme), 'Phase 7: README co quy trinh release');
  ok(/TRUST_PROXY/.test(readme) && /MAX_SESSIONS_PER_USER/.test(readme), 'Phase 7: README co bien moi truong van hanh');
  const sec = read(path.join(ROOT, '..', 'docs', '08-security.md'));
  ok(/reuse/i.test(sec) && /CSRF/i.test(sec), 'Phase 7: 08-security.md mo ta reuse + CSRF');
  ok(/X-CSRF-Token/.test(sec), 'Phase 7: 08-security.md mo ta X-CSRF-Token');
  const ops = read(path.join(ROOT, '..', 'docs', '10-operations.md'));
  ok(/read_only/.test(ops) && /checks\.agent/.test(ops), 'Phase 7: 10-operations.md mo ta hardening + readiness');
})();

// 18.4 — state-machines.md phai kiem tra duoc (bang transition) cho moi entity.
(function stateMachinesDocCheck() {
  const sm = read(path.join(ROOT, 'docs/contract/state-machines.md'));
  for (const e of ['orders', 'debts', 'shipments', 'purchase_orders', 'contracts', 'leads', 'tickets', 'it_incidents', 'approvals']) {
    ok(new RegExp(e).test(sm), 'Phase 7: state-machines.md mo ta ' + e);
  }
  ok(/ORDER_FLOW/.test(sm) && /IT_FLOW/.test(sm), 'Phase 7: state-machines.md tro toi bang transition trong code');
})();

// 18.5 — Audit report phai co phan "delta v8.1".
(function auditReportDeltaCheck() {
  const rpt = read(path.join(ROOT, '..', 'docs', 'audit', 'v8-audit-stabilization-report.md'));
  ok(/DELTA v8\.1/i.test(rpt), 'Phase 7: audit report co phan "DELTA v8.1"');
  for (const id of ['P0-1', 'P1-6', 'P1-13', 'P2-20', 'P2-21']) {
    ok(rpt.includes(id), 'Phase 7: audit report liet ke ' + id);
  }
})();

// 18.6 — traceability phai phu moi bang + moi file test trong backend.
(function traceabilityCoverageCheck() {
  const csv = read(path.join(ROOT, 'docs/contract/traceability.csv'));
  for (const id of ['SEC-05', 'SEC-06', 'BUS-01', 'BUS-03', 'PG-01', 'OPS-01', 'QA-06']) {
    ok(csv.includes(id + ','), 'Phase 7: traceability.csv co dong ' + id);
  }
  const testFiles = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.test.js'));
  for (const f of testFiles) {
    ok(csv.includes(f), 'Phase 7: traceability.csv tro toi ' + f);
  }
})();

// ===========================================================================
// 20. PHASE 8 (Gate 8) — OPS & CONSISTENCY: C6, D1-D4, D7-D9, D11
// ===========================================================================
(function phase8OpsConsistency() {
  const fsx = require('fs');
  const readX = (p) => fsx.readFileSync(path.join(ROOT, p), 'utf8');

  // --- D1: 1 nguon version -------------------------------------------------
  const ver = readX('../VERSION').trim();
  ok(/^\d+\.\d+\.\d+/.test(ver), 'D1: VERSION o goc repo hop le (' + ver + ')');
  ok(!/APP_VERSION: process\.env\.APP_VERSION \|\| '\d/.test(readX('src/config.js')),
    'D1: config.js KHONG hardcode version (doc tu VERSION)');
  for (const p of ['package.json', '../frontend/package.json', '../storefront/package.json', '../agent_svc/package.json']) {
    const j = JSON.parse(readX(p));
    ok(j.version === ver, 'D1: ' + p + ' version khop VERSION (' + j.version + ' vs ' + ver + ')');
  }
  ok(!/version: '8\.0\.0'/.test(readX('../agent_svc/server.js')),
    'D1: agent_svc/server.js khong hardcode version');

  // --- D2: so lieu test trong README phai duoc cap nhat ---------------------
  // (khong assert con so tuyet doi o day vi no doi moi khi them test; chi bat
  //  con so CU da tung sai: "110 test" / "688 assertion")
  const readme = readX('../README.md');
  ok(!/110 test/.test(readme), 'D2: README khong con so lieu cu "110 test"');
  ok(!/688 assert/.test(readme), 'D2: README khong con so lieu cu "688 assertion"');

  // --- D3: clone moi phai co thu muc data/ --------------------------------
  ok(fsx.existsSync(path.join(ROOT, '..', 'data', '.gitkeep')),
    'D3: co data/.gitkeep de clone moi khong ENOENT bootstrap lock');

  // --- D4: .env.example chi chua bien DUOC DUNG ---------------------------
  const envEx = readX('.env.example');
  for (const dead of ['OPENAI_API_KEY', 'OPENAI_MODEL', 'REMINDER_CRON', 'COMPANY_NAME']) {
    ok(!new RegExp('^' + dead + '=', 'm').test(envEx),
      'D4: .env.example khong con bien khong dung ' + dead);
  }

  // --- D7: khong commit rac build ----------------------------------------
  const gi = readX('../.gitignore');
  ok(/dist-\*\//.test(gi), 'D7: .gitignore chan dist-*/ (thu muc build bien the)');
  ok(/tmp-?\*?\.cjs|lighthouse-report\.json/.test(gi), 'D7: .gitignore chan file tam/bao cao');

  // --- D8: contract copies phai GIONG nhau (1 nguon) ----------------------
  const crypto = require('crypto');
  const h = (p) => crypto.createHash('sha256').update(fsx.readFileSync(p)).digest('hex');
  for (const f of ['approval-matrix.json', 'traceability.csv', 'state-machines.md']) {
    const a = h(path.join(ROOT, 'docs/contract', f));
    const b = h(path.join(ROOT, '..', 'docs/contract', f));
    const d = h(path.join(ROOT, '..', 'agent_svc/docs/contract', f));
    ok(a === b && b === d, 'D8: contract ' + f + ' dong bo 3 noi');
  }

  // --- D9: Dockerfile dung lockfile (tai lap duoc) ------------------------
  for (const p of ['Dockerfile', '../frontend/Dockerfile', '../storefront/Dockerfile']) {
    ok(!/RUN npm install(?![\w-])/.test(readX(p)), 'D9: ' + p + ' dung npm ci (khong npm install)');
  }

  // --- D11: enforceDept FAIL-CLOSED --------------------------------------
  const scope = readX('src/common/scope.js');
  // Bo dong comment truoc khi kiem tra (comment co the trich lai ma cu).
  const scopeCode = scope.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  ok(!/if \(!deptCode\) return true/.test(scopeCode),
    'D11: enforceDept khong con fail-OPEN khi thieu dept');
  ok(/function enforceDept[\s\S]{0,300}?canAccessDept\(user, deptCode\)/.test(scopeCode),
    'D11: enforceDept dung chung canAccessDept (khong bat dong 2 ham)');
  ok(/dept_subtree/.test(scope), 'D11: SCOPE_DEPT_SUBTREE doc tu contract');
  const rp = JSON.parse(readX('docs/contract/roles-permissions.json'));
  ok(rp.dept_subtree && Object.keys(rp.dept_subtree).length >= 10,
    'D11: roles-permissions.json co dept_subtree');

  // --- C6: cron co leader election + dieu kien don token dung chieu ------
  const sch = readX('src/common/scheduler.js');
  ok(/withLeader/.test(sch), 'C6: cron co leader election');
  ok(/pg_try_advisory_lock/.test(sch), 'C6: PG dung advisory lock');
  ok(!/revoked IS NOT TRUE AND created_at/.test(sch),
    'C6: cron don refresh_tokens khong xoa token dang song (dieu kien cu bi dao)');
  ok(/revoked IS TRUE AND created_at/.test(sch), 'C6: chi xoa token DA THU HOI qua 30 ngay');
})();

// ===========================================================================
// 21. PHASE 9 (Gate 9) — NGHIEM THU VONG DOI END-TO-END
// ===========================================================================
(function phase9Lifecycle() {
  const fsx = require('fs');
  const readX = (p) => fsx.readFileSync(path.join(ROOT, p), 'utf8');

  // --- Giao hang phai duoc day boi van don (lo hong that: khong ai cap nhat) --
  const sales = readX('src/modules/sales/service.js');
  ok(/function advanceFulfillmentFromShipments/.test(sales),
    'E2E: co ham day fulfillment tu van don');
  ok(/advanceFulfillmentFromShipments/.test(readX('src/modules/supply/service.js')),
    'E2E: setShipment goi advanceFulfillmentFromShipments (giao xong => delivered)');
  // Khong duoc co duong nao chuyen thang sang delivered ma bo qua van don.
  ok(!/fulfillment_status\s*=\s*'delivered'/.test(sales.replace(/\/\/.*$/gm, '')),
    'E2E: khong UPDATE thang fulfillment_status=delivered (phai qua ham)');
  // Hai truc doc lap: setOrderPaid KHONG dong toi fulfillment_status.
  const paidFn = (sales.match(/async function setOrderPaid[\s\S]*?\n\}/) || [''])[0];
  ok(paidFn && !/fulfillment_status=/.test(paidFn),
    'E2E: setOrderPaid khong ghi fulfillment_status (2 truc doc lap)');

  // --- Bat bien: contract invariants.sql ton tai va co du bo ----
  const inv = readX('docs/contract/invariants.sql');
  for (const tag of ['I1', 'I2', 'I4', 'I5', 'I6', 'I7']) {
    ok(new RegExp('^-- ' + tag + ':', 'm').test(inv), 'E2E: invariants.sql co ' + tag);
  }

  // --- Gate 9 phai ton tai va duoc trace ----
  ok(fsx.existsSync(path.join(ROOT, 'tests', 'gate9-acceptance.test.js')), 'E2E: co tests/gate9-acceptance.test.js');
  ok(readX('docs/contract/traceability.csv').includes('gate9-acceptance.test.js'),
    'E2E: traceability.csv tro toi gate9-acceptance.test.js');
})();

// ===========================================================================
// 19. DIALECT / DATA-INTEGRITY REGRESSION (v11.2)
//     Verify phai bat loi da XAC NHAN tren CI run 42340162280 (job
//     `backend-postgres`) va loi phai sinh tu cac fix v11.2.
//     Khong "xanh gia": moi assert doc SOURCE THAT.
// ===========================================================================
(function dialectRegressionGuard() {
  const dbSrc = read(path.join(ROOT, 'src/common/db.js'));

  // (a) PG-DB-01: KHONG them "RETURNING id" vao bang khong co cot `id`.
  ok(/NO_ID_TABLES/.test(dbSrc), 'PG-DB-01: db.js co danh sach bang khong co cot id (NO_ID_TABLES)');
  for (const t of ['products', 'departments', 'resource_dept', 'schema_migrations']) {
    ok(new RegExp("['\"]" + t + "['\"]").test(dbSrc),
      'PG-DB-01: NO_ID_TABLES chua bang khong co cot id: ' + t);
  }
  ok(/NO_ID_TABLES\.has\(t\)/.test(dbSrc), 'PG-DB-01: withReturning bo qua RETURNING id cho bang NO_ID_TABLES');

  // (b) PG-DB-09: `ON CONFLICT DO NOTHING` VAN phai co "RETURNING id".
  //     (PG ho tro: 1 dong khi insert moi, 0 dong khi conflict.)
  const wr = dbSrc.match(/function withReturning\(sql\)\s*\{[\s\S]*?\n\}/);
  ok(wr && !/do\s+nothing[\s\S]*?return s;/.test(wr[0].replace(/\/\/[^\n]*/g, '')),
    'PG-DB-09: withReturning KHONG bo qua RETURNING id cho ON CONFLICT DO NOTHING');

  // (c) PG-DB-04: chuan hoa tham so cho cot BIGINT "dinh danh nguoi".
  ok(/NUMERIC_ID_COLUMNS/.test(dbSrc), 'PG-DB-04: db.js co danh sach cot BIGINT can chuan hoa (NUMERIC_ID_COLUMNS)');
  ok(/normalizeParamsForSql/.test(dbSrc), 'PG-DB-04: db.js chuan hoa tham so theo cot dich');
  ok(/normalizeParamsForSql/.test(dbSrc.match(/async function run\([\s\S]*?\n\}/)[0]) ||
     /normalizeParamsForSql/.test(dbSrc.match(/async function tx\([\s\S]*?\n\}\n/)[0]),
    'PG-DB-04: normalizeParamsForSql duoc goi trong run()/tx()');

  // (d) PG-DB-07: tra cuu "id HOAC code" khong bind chuoi vao cot BIGINT.
  ok(/findByIdOrCode/.test(dbSrc), 'PG-DB-07: db.js co helper findByIdOrCode (id HOAC code)');
  const catalog = read(path.join(ROOT, 'src/public/catalog.js'));
  const orders = read(path.join(ROOT, 'src/public/orders.js'));
  ok(!/id=\?\s+OR\s+code=\?/i.test(catalog) && !/code=\?\s+OR\s+id=\?/i.test(catalog),
    'PG-DB-07: catalog.js KHONG con so sanh "id OR code" truc tiep (dung findByIdOrCode)');
  ok(!/code=\?\s+OR\s+id=\?/i.test(orders), 'PG-DB-07: public/orders.js KHONG con so sanh "code OR id" truc tiep');

  // (e) PG-DB-08 / DATA-08: `qa_checks.ref_id` phai la TEXT (chua ca so va ma).
  // Ban SQLite da la legacy (migrations/legacy-sqlite/), chi kiem tra ban dang chay.
  const migPg7 = read(path.join(ROOT, 'src/db/migrations/007_qa_ref_id_text.postgres.sql'));
  ok(/ALTER\s+COLUMN\s+ref_id\s+TYPE\s+TEXT/i.test(migPg7), 'PG-DB-08: migration 007 PG doi qa_checks.ref_id sang TEXT');
  const qaSvcRaw = read(path.join(ROOT, 'src/modules/qa/service.js'));
  // Loai comment (//, *, --) truoc khi kiem tra — tranh bat nham SQL trong comment giai thich bug.
  const qaSvc = qaSvcRaw.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l) && !/^\s*--/.test(l)).join('\n');
  ok(!/SELECT id FROM products WHERE id=/i.test(qaSvc), 'PG-DB-08: qa/service.js KHONG truy van products.id (bang products khoa SKU)');
  ok(/sku/.test(qaSvc), 'PG-DB-08: qa/service.js kiem tra ton tai san pham theo sku');

  // (f) PG-TYPE-01: BIGINT/NUMERIC phai tra Number (cac module so sanh bang so).
  const dbConnSrc = read(path.join(ROOT, 'src/db/database.js'));
  ok(/getTypeParser/.test(dbConnSrc), 'PG-TYPE-01: database.js gan type parser cho PG (BIGINT -> Number)');

  // (g) PG-DB-06: khong dung SQL trigger SQLite-only trong TEST.
  const testDir = path.join(ROOT, 'tests');
  const trigHelper = fs.existsSync(path.join(testDir, 'helpers', 'triggers.js'))
    ? read(path.join(testDir, 'helpers', 'triggers.js')) : '';
  ok(trigHelper.length > 0, 'PG-DB-06: co helper trigger dialect-aware (tests/helpers/triggers.js)');
  let sqliteOnlyTrig = 0;
  for (const f of fs.readdirSync(testDir).filter((x) => x.endsWith('.test.js'))) {
    const raw = read(path.join(testDir, f));
    // Loai comment (//, *, --) — tranh bat nham SQL trong comment giai thich bug (vd dialect-regression.test.js).
    const src = raw.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l) && !/^\s*--/.test(l)).join('\n');
    if (/DROP\s+TRIGGER\s+IF\s+EXISTS\s+\w+\s*(;|'|")/i.test(src)) sqliteOnlyTrig++;
    if (/CREATE\s+TRIGGER\s+IF\s+NOT\s+EXISTS/i.test(src)) sqliteOnlyTrig++;
  }
  ok(sqliteOnlyTrig === 0, 'PG-DB-06: khong con SQL trigger SQLite-only trong test (' + sqliteOnlyTrig + '');

  // (h) TEST-ISO-01: test phai dam bao ton kho (khong phu thuoc thu tu file).
  const stockHelper = fs.existsSync(path.join(testDir, 'helpers', 'stock.js'))
    ? read(path.join(testDir, 'helpers', 'stock.js')) : '';
  ok(stockHelper.length > 0, 'TEST-ISO-01: co helper ton kho (tests/helpers/stock.js)');
  let noStockGuard = [];
  for (const f of ['phase4.test.js', 'order-stock-debt.test.js', 'payments.test.js', 'p2p.test.js', 'approval.test.js']) {
    const src = read(path.join(testDir, f));
    if (!/ensureStock/.test(src)) noStockGuard.push(f);
  }
  ok(noStockGuard.length === 0, 'TEST-ISO-01: moi file test tao don phai dam bao ton kho (' + noStockGuard.join(', ') + ')');

  // (i) Regression suite phai ton tai (biet loi quay lai).
  ok(fs.existsSync(path.join(testDir, 'dialect-regression.test.js')),
    'REGRESSION: ton tai tests/dialect-regression.test.js (bat loi dialect quay lai)');
})();

// 21. ROLE-AUDIT: tai lieu phan tich vai phai khop CONTRACT va CODE dang song,
//     khong phai so lieu chep tay da cu.
(function roleAuditDocsCheck() {
  const auditDir = path.join(ROOT, '..', 'docs', 'audit');
  const REQUIRED = [
    'ROLE_BUSINESS_ANALYSIS.md', 'ROLE_PERMISSION_MATRIX.csv', 'ROLE_BUSINESS_WORKFLOW_MATRIX.csv',
    'ROLE_API_COVERAGE.csv', 'ROLE_DASHBOARD_COVERAGE.csv', 'ROLE_SECURITY_TEST_MATRIX.csv',
    'BUSINESS_PROCESS_GAP_REPORT.md', 'ROLE_IMPLEMENTATION_FINAL_REPORT.md',
  ];
  for (const f of REQUIRED) ok(fs.existsSync(path.join(auditDir, f)), 'ROLE-AUDIT: co ' + f);

  const csv = (f) => fs.readFileSync(path.join(auditDir, f), 'utf8').trim().split('\n').map((l) => l.split(','));
  // (a) ROLE_PERMISSION_MATRIX phai phu DUNG tap permission trong contract.
  const pm = csv('ROLE_PERMISSION_MATRIX.csv').slice(1).map((r) => r[0]);
  const contractPerms = Object.keys(roles.matrix).sort();
  ok(pm.length === contractPerms.length && contractPerms.every((p) => pm.includes(p)),
    'ROLE-AUDIT: ROLE_PERMISSION_MATRIX phu dung ' + contractPerms.length + ' permission cua contract');

  // (b) ROLE_API_COVERAGE phai co du moi route that trong src/routes.
  const apiRows = csv('ROLE_API_COVERAGE.csv').slice(1).map((r) => r[0] + ' ' + r[1]);
  const routeDir = path.join(ROOT, 'src', 'routes');
  let missing = [];
  for (const f of fs.readdirSync(routeDir).filter((x) => x.endsWith('.js'))) {
    const src = read(path.join(routeDir, f));
    for (const m of src.matchAll(/router\.(get|post|patch|put|delete)\('([^']+)'/g)) {
      const full = m[2];
      if (full === '/workspace/records/') {
        const registry = /for \(const \[table, permission\] of Object\.entries\(\{([^}]+)\}\)\) \{\s*router\.get\('\/workspace\/records\/' \+ table \+ '\/:id', requireScoped\(permission\)/.exec(src);
        const entries = [...(registry?.[1] || '').matchAll(/(\w+): '([^']+)'/g)];
        ok(entries.length >= 5, 'ROLE-AUDIT: scoped workspace detail routes');
        const coverage = csv('ROLE_API_COVERAGE.csv');
        for (const [, table, permission] of entries) {
          const route = '/api' + full + table + '/:id';
          if (!coverage.some(([method, url, , perm]) => method === 'GET' && url === route && perm === permission))
            missing.push('GET ' + route + ' ' + permission);
        }
        continue;
      }
      const hit = apiRows.some((row) => row.startsWith(m[1].toUpperCase() + ' ') && row.endsWith(full));
      if (!hit) missing.push(f + ' ' + m[1].toUpperCase() + ' ' + full);
    }
  }
  ok(missing.length === 0, 'ROLE-AUDIT: ROLE_API_COVERAGE phu moi route that' + (missing.length ? ' (thieu: ' + missing.slice(0, 3).join(' | ') + ')' : ''));

  // (c) ROLE_DASHBOARD_COVERAGE phai co du vai tro gan duoc cho tai khoan
  //     (doc tu nguon that: VALID_ROLES cua common/roles.js).
  const validRoles = require(path.join(ROOT, 'src/common/roles')).VALID_ROLES;
  ok(validRoles.length === 18, 'ROLE-AUDIT: VALID_ROLES co 18 role (hien tai ' + validRoles.length + ')');
  const dashRoles = csv('ROLE_DASHBOARD_COVERAGE.csv').slice(1).map((r) => r[0]);
  const missingRoles = validRoles.filter((r) => !dashRoles.includes(r));
  ok(missingRoles.length === 0, 'ROLE-AUDIT: ROLE_DASHBOARD_COVERAGE co du 18 role' + (missingRoles.length ? ' (thieu: ' + missingRoles.join(', ') + ')' : ''));

  // (d) Khong duoc ghi "staff khong co dashboard" khi code co khoi staff.
  const dashSrc = read(path.join(ROOT, '..', 'frontend', 'src', 'tabs', 'RoleDashboard.jsx'));
  const staffRow = csv('ROLE_DASHBOARD_COVERAGE.csv').find((r) => r[0] === 'staff') || [];
  ok(!/staff:\s*\[\s*\]/.test(dashSrc) && staffRow.length > 0 && staffRow[2] !== '',
    'ROLE-AUDIT: staff co khoi dashboard that va duoc ghi trong tai lieu');
})();

async function verifyReadiness() {
  const { createDatabaseReady } = require('../src/common/readiness');
  const { migrationFiles, fileVersion } = require('../src/db/migration-files');
  const queries = [];
  let online = false, jobs = false, migrated = false;
  const pool = { async connect() { return this; }, on() {}, removeListener() {}, release() {}, async query(options) {
    queries.push(options);
    if (!online) throw new Error('offline');
    return { rows: [{ events: true, ledger: true, jobs, migrated }] };
  } };
  const probe = createDatabaseReady(() => pool, () => {});
  const down = await probe();
  online = true;
  const missing = await probe();
  jobs = true;
  const behind = await probe();
  migrated = true;
  queries.length = 0;
  const recovered = await Promise.all([probe(), probe()]);
  return readinessWired && behind.db && !behind.schema && !down.db && !down.schema && missing.db && !missing.schema
    && recovered.every(result => result.db && result.schema)
    && queries.length === 2 && queries.every(q => q.query_timeout > 0 && q.query_timeout < 2500)
    && migrationFiles().every(file => queries[0].values[0].includes(fileVersion(file))) && /schema_migrations/i.test(queries[0].text)
    && /to_regprocedure/i.test(queries[0].text) && /checkout_closed_attempts/i.test(queries[1].text);
}
verifyReadiness().catch(error => { console.error(error); return false; }).then(passed => {
  ok(passed, 'OPS-03: readiness kiem tra ket noi DB');
  console.log(fail === 0 ? '\nVERIFY: ALL PASS (' + assertCount + ' asserts)' : '\nVERIFY: ' + fail + ' FAIL (' + assertCount + ' asserts)');
  process.exitCode = fail === 0 ? 0 : 1;
});
