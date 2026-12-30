// gate8-ops.test.js — PHASE 8 (GATE 8): C6, D1, D2, D3, D4, D7, D8, D9, D11.
//
//   g8-1 (C6): withLeader chi cho 1 nguoi chay; lock duoc giai phong sau khi xong.
//   g8-2 (C6): lock cu cua process DA CHET duoc don; lock cua process CON SONG
//              thi khong gianh duoc (khong xoa lock nguoi khac).
//   g8-3 (C6): cleanupRefreshTokens xoa token HET HAN / DA THU HOI qua 30 ngay,
//              GIU token dang song va token vua thu hoi (dieu kien dung chieu).
//   g8-4 (D1): 1 nguon version — VERSION == 4 package.json == /api/health.
//   g8-5 (D2/D4): README khong con so lieu cu; .env.example khong con bien chet.
//   g8-6 (D3/D7/D9): data/.gitkeep; .gitignore chan rac build; Dockerfile dung npm ci.
//   g8-7 (D8): 3 ban contract giong het nhau (ke ca roles-permissions.json).
//   g8-8 (D11): enforceDept FAIL-CLOSED khi thieu phong ban; subtree tu contract.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('./setup');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('V29 abandoned scheduler window stops at five attempts', async t => {
  const scheduler = require('../src/common/scheduler');
  const db = require('../src/common/db');
  const day = new Date(Date.UTC(2100, 0, 1 + Math.floor(Math.random() * 100000))).toISOString().slice(0,10);
  await db.query("INSERT INTO scheduler_runs(job_name,window_key,attempts) VALUES('cleanup',?,5)", [day]);
  const orphan = day + ':interrupted';
  await db.query("INSERT INTO scheduler_runs(job_name,window_key) VALUES('cleanup',?)", [orphan]);
  const run = t.mock.method(db, 'run', async () => { throw new Error('Unexpected cleanup'); });
  await scheduler.dailyJobs(new Date(day + 'T04:00:00+07:00'));
  assert.equal(run.mock.callCount(),0);
  const row = await db.get("SELECT status,attempts FROM scheduler_runs WHERE job_name='cleanup' AND window_key=?", [day]);
  assert.deepEqual(row, {status:'failed',attempts:5});
  assert.equal(scheduler.schedulerStatus().last.cleanup.terminal, true);
  const prior = await db.get("SELECT status,finished_at FROM scheduler_runs WHERE job_name='cleanup' AND window_key=?", [orphan]);
  assert.equal(prior.status, 'failed');
  assert.ok(prior.finished_at);
});

test('g8-1: withLeader chi cho 1 nguoi chay, lock duoc giai phong (C6)', async () => {
  const { withLeader } = require('../src/common/scheduler');
  let ran = 0;
  const first = await withLeader(async () => { ran += 1; return 'first'; });
  assert.equal(first, 'first');
  assert.equal(ran, 1);
  // Lock da giai phong => lan sau van chay duoc.
  const second = await withLeader(async () => { ran += 1; return 'second'; });
  assert.equal(second, 'second');
  assert.equal(ran, 2);
});

test('g8-2b: advisory lock PostgreSQL — 2 lan chay song song thi chi 1 duoc chay (C6)', async () => {
  const { withLeader } = require('../src/common/scheduler');
  let release;
  const held = new Promise((r) => { release = r; });
  const first = withLeader(async () => { await held; return 'first'; });
  // Cho instance dau giu lock (advisory lock la muc session, pool cap client rieng).
  await new Promise((r) => setTimeout(r, 300));
  const second = await withLeader(async () => 'second');
  release();
  assert.equal(await first, 'first');
  assert.equal(second, null, 'instance thu 2 khong duoc chay cung luc');
  // Sau khi giai phong, instance khac chay duoc.
  assert.equal(await withLeader(async () => 'third'), 'third');
});

test('g8-3: cleanupRefreshTokens dung dieu kien (C6)', async () => {
  const { cleanupRefreshTokens } = require('../src/common/scheduler');
  const { run, get } = require('../src/common/db');
  const u = await get("SELECT id FROM users WHERE username='admin'");
  const ins = (hash, expires, revoked, created) =>
    run('INSERT INTO refresh_tokens(user_id,token_hash,expires_at,revoked,created_at) VALUES(?,?,?,?,?)',
      [u.id, hash, expires, revoked, created]);
  const old = '2020-01-01 00:00:00';
  const future = '2099-01-01 00:00:00';
  await ins('G8-expired', old, 0, old);
  await ins('G8-revoked-old', future, 1, old);
  await ins('G8-revoked-new', future, 1, '2099-01-01 00:00:00');
  await ins('G8-alive-old', future, 0, old);

  await cleanupRefreshTokens();

  const gone = async (h) => !(await get('SELECT id FROM refresh_tokens WHERE token_hash=?', [h]));
  assert.equal(await gone('G8-expired'), true, 'token het han phai bi xoa');
  assert.equal(await gone('G8-revoked-old'), true, 'token thu hoi qua 30 ngay phai bi xoa');
  assert.equal(await gone('G8-revoked-new'), false, 'token vua thu hoi phai GIU (truy vet reuse)');
  assert.equal(await gone('G8-alive-old'), false, 'token dang SONG phai GIU du da tao lau');
  await run("DELETE FROM refresh_tokens WHERE token_hash LIKE 'G8-%'");
});

test('g8-4: 1 nguon version (D1)', async () => {
  const { APP_VERSION } = require('../src/config');
  const ver = read('VERSION').trim();
  assert.match(ver, /^\d+\.\d+\.\d+$/);
  assert.equal(APP_VERSION, ver, 'config doc tu VERSION');
  for (const p of ['backend/package.json', 'frontend/package.json', 'storefront/package.json', 'agent_svc/package.json']) {
    assert.equal(JSON.parse(read(p)).version, ver, p + ' phai khop VERSION');
  }
  const agentCfg = read('agent_svc/server.js');
  assert.doesNotMatch(agentCfg, /version:\s*'\d+\.\d+\.\d+'/, 'agent_svc khong duoc hardcode version');
});

test('g8-5: README/D4 khong con so lieu cu va bien chet (D2, D4)', () => {
  const readme = read('README.md');
  assert.doesNotMatch(readme, /110 test/);
  assert.doesNotMatch(readme, /688 assert/);
  const env = read('backend/.env.example');
  for (const dead of ['OPENAI_API_KEY', 'OPENAI_MODEL', 'REMINDER_CRON', 'COMPANY_NAME']) {
    assert.doesNotMatch(env, new RegExp('^' + dead + '=', 'm'), 'khong con bien chet ' + dead);
  }
});

test('g8-6: data/.gitkeep + .gitignore + Dockerfile (D3, D7, D9)', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'data', '.gitkeep')), true, 'phai co data/.gitkeep');
  const gi = read('.gitignore');
  assert.match(gi, /dist-\*\//, '.gitignore phai chan dist-*/');
  for (const p of ['backend/Dockerfile', 'frontend/Dockerfile', 'storefront/Dockerfile']) {
    assert.doesNotMatch(read(p), /RUN npm install(?![\w-])/, p + ' phai dung npm ci');
  }
});

test('g8-7: 3 ban contract giong het nhau (D8)', () => {
  const names = ['roles-permissions.json', 'approval-matrix.json', 'traceability.csv', 'state-machines.md', 'manifest.json', 'enums.json'];
  for (const n of names) {
    const root = read(path.join('docs', 'contract', n));
    assert.equal(read(path.join('backend', 'docs', 'contract', n)), root, n + ' (backend == root)');
    assert.equal(read(path.join('agent_svc', 'docs', 'contract', n)), root, n + ' (agent_svc == root)');
  }
  // roles-permissions phai co dept_subtree o CA 3 ban.
  for (const p of ['docs', 'backend/docs', 'agent_svc/docs']) {
    const j = JSON.parse(read(path.join(p, 'contract', 'roles-permissions.json')));
    assert.ok(j.dept_subtree, p + ' phai co dept_subtree');
  }
});

test('g8-8: enforceDept FAIL-CLOSED, subtree tu contract (D11)', () => {
  const { enforceDept, canAccessDept, resolveScope } = require('../src/common/scope');
  const salesLeader = { role: 'leader', dept_code: 'sales' };
  // FAIL-CLOSED: khong ro phong ban => 403 (truoc day fail-OPEN tra true).
  assert.throws(() => enforceDept(salesLeader, null), (e) => e.status === 403);
  assert.throws(() => enforceDept(salesLeader, ''), (e) => e.status === 403);
  assert.equal(canAccessDept(salesLeader, null), false);
  // Trong cay con => duoc; ngoai => 403.
  assert.equal(enforceDept(salesLeader, 'sales'), true);
  assert.equal(enforceDept(salesLeader, 'cskh'), true, 'cskh thuoc cay con sales');
  assert.throws(() => enforceDept(salesLeader, 'finance'), (e) => e.status === 403);
  // Subtree phai khop contract, khong phai hardcode.
  const rp = JSON.parse(read('docs/contract/roles-permissions.json'));
  const s = resolveScope(salesLeader);
  for (const d of rp.dept_subtree.sales) assert.ok(s.depts.includes(d), 'phai co ' + d);
  // User multi khong co dept_code => denied (fail-closed).
  const anon = resolveScope({ role: 'staff', dept_code: null });
  assert.equal(anon.denied, true);
});
