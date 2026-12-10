// test-bootstrap.test.js — regression cho khoi tao DB test tren PostgreSQL.
//
// Truoc day file nay kiem tra race khoi tao file SQLite (.db, bootstrap-lock
// theo file, guard DATABASE_PATH tro vao DB dev). Khi he thong chuyen sang
// PostgreSQL-only, cac khai niem do khong con ton tai, nen test duoc viet lai
// de bao ve dung dieu con y nghia:
//   1. Nhieu process bootstrap SONG SONG tren cung DB van thanh cong
//      (migration co khoa, seed idempotent).
//   2. Loi cau hinh/ket noi that phai FAIL ro rang (khong bi nuot).
//   3. run-tests.cjs giu du test file va khong che exit code.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const BACKEND_DIR = path.resolve(__dirname, '..');

function runChild(args, env, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: BACKEND_DIR, env });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('child timeout'));
    }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

const BOOT_SCRIPT = "require('./tests/setup.js').ensureDb()"
  + ".then(()=>{console.log('BOOTSTRAP_OK');process.exit(0)})"
  + ".catch((e)=>{console.error('BOOTSTRAP_FAIL: '+((e&&e.message)||e));process.exit(1)})";

test('boot1: nhieu process bootstrap song song tren cung DB PostgreSQL khong dung nhau', async () => {
  const N = 4;
  const results = await Promise.all(
    Array.from({ length: N }, () => runChild(['-e', BOOT_SCRIPT], { ...process.env, NODE_ENV: 'test', ALLOW_AUTO_SEED: '1' }))
  );
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    assert.equal(r.code, 0, `process ${i} phai bootstrap OK. output:\n${r.out}`);
    assert.match(r.out, /BOOTSTRAP_OK/, `process ${i} phai in BOOTSTRAP_OK`);
    assert.doesNotMatch(r.out, /BOOTSTRAP_FAIL|deadlock detected|duplicate key/,
      `process ${i} khong duoc dinh race migrate/seed`);
  }
  // DB duoc seed day du sau bootstrap song song.
  const { get } = require('../src/common/db');
  assert.ok(await get("SELECT id FROM users WHERE username='admin'"), 'phai co user admin');
  assert.ok(await get("SELECT sku FROM products WHERE sku='COMBO-SANG'"), 'phai co san pham COMBO-SANG');
});

test('boot2: thieu cau hinh PostgreSQL => fail ro rang, khong khoi dong "gia vo da ket noi"', async () => {
  const script = "const d=require('./src/common/db');"
    + "d.get('SELECT 1').then(()=>{console.log('SHOULD_NOT_CONNECT');process.exit(0)})"
    + ".catch((e)=>{console.error('EXPECTED_FAIL: '+e.message);process.exit(3)})";
  const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: '', PG_HOST: '', PG_USER: '', PG_DB: '' };
  const r = await runChild(['-e', script], env, 60000);
  assert.notEqual(r.code, 0, 'thieu cau hinh phai fail');
  assert.doesNotMatch(r.out, /SHOULD_NOT_CONNECT/, 'khong duoc ket noi khi thieu cau hinh');
  assert.match(r.out, /Thieu cau hinh PostgreSQL/, 'phai bao loi cau hinh ro rang');
  // Khong duoc lo GIA TRI mat khau that (chi duoc nhac TEN bien PG_PASSWORD).
  const secret = process.env.PG_PASSWORD;
  if (secret) assert.ok(!r.out.includes(secret), 'khong duoc lo mat khau trong thong bao loi');
});

test('boot3: loi SQL that van nem ra (khong bi nuot)', async () => {
  const { get } = require('../src/common/db');
  await assert.rejects(() => get('SELECT * FROM bang_khong_ton_tai_12345'), (e) => /does not exist|khong ton tai/i.test(e.message),
    'loi SQL phai hien ro, khong bi nuot');
});

test('boot4: khong con file database (.db) duoc track trong git', () => {
  // File .db dev co the con tren dia (du lieu nguoi dung) nhung KHONG duoc
  // nam trong repo/workspace dang chay. Kiem tra qua git thay vi xoa du lieu.
  const { execSync } = require('child_process');
  const tracked = execSync('git ls-files "*.db" "*.db-wal" "*.db-shm"', { cwd: BACKEND_DIR })
    .toString().trim();
  assert.equal(tracked, '', 'khong duoc track file database: ' + tracked);
});

test('boot5: npm test (run-tests.cjs) phat hien du moi test file, giu exit code', () => {
  const src = fs.readFileSync(path.join(BACKEND_DIR, 'scripts', 'run-tests.cjs'), 'utf8');
  assert.match(src, /readdirSync/, 'run-tests tu liet ke file test');
  assert.match(src, /\.test\.js/, 'run-tests loc *.test.js');
  assert.match(src, /test-concurrency/, 'run-tests giu test-concurrency');
  const runnerCode = src.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  assert.ok(!/\|\|\s*true/.test(runnerCode), 'run-tests khong che exit code bang || true');
  const onDisk = fs.readdirSync(path.join(BACKEND_DIR, 'tests')).filter((f) => f.endsWith('.test.js'));
  assert.ok(onDisk.length >= 20, 'phai co du test files (' + onDisk.length + ')');
  for (const f of ['auth-password.test.js', 'dialect-regression.test.js',
    'race-concurrency.test.js', 'security-regression.test.js']) {
    assert.ok(onDisk.includes(f), 'khong duoc bo test: ' + f);
  }
});
