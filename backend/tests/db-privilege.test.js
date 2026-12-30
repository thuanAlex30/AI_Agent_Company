// db-privilege.test.js — least privilege PostgreSQL.
//
// Kiem tra `src/db/roles.sql` (tach role backend_rw / agent_ro) va cau hinh
// compose. Muc tieu: agent KHONG duoc co quyen ghi/xoa tren du lieu nghiep vu
// nhay cam (don hang, tai chinh, nhan su, users) — chi doc allowlist + ghi
// ticket/message/rating/audit.
//
// Test o muc "hop dong cau hinh" (doc SQL/compose), khong can quyen superuser:
// dieu nay chay duoc trong CI ma van bat duoc regression ("ai do them
// GRANT ALL len agent_ro").
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const rolesSql = fs.readFileSync(path.join(ROOT, 'backend', 'src', 'db', 'roles.sql'), 'utf8');
const compose = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');

test('backup reader requires a distinct role and credentials', () => {
  const { configuration } = require('../src/db/bootstrap-roles');
  const env = { PG_HOST:'pg', PG_DB:'sample_test', PG_USER:'admin31', PG_PASSWORD:'one',
    PG_AGENT_PASSWORD:'two', PG_BACKEND_PASSWORD:'three', PG_BACKUP_PASSWORD:'four' };
  assert.equal(configuration(env).connection(2).user, 'backup_ro');
  for (const name of ['admin31','agent_ro','backend_rw','pg_monitor'])
    assert.throws(() => configuration({...env, PG_BACKUP_USER:name}));
  for (const password of ['one','two','three',''])
    assert.throws(() => configuration({...env, PG_BACKUP_USER:'backup_ro', PG_BACKUP_PASSWORD:password}));
  const service = compose.split('\n  backup:')[1].split(/\n  \w/)[0];
  assert.match(service, /PG_USER=\$\{PG_BACKUP_USER:-backup_ro\}/);
  assert.match(service, /PG_VERIFY_HOST=backup-verify/);
  assert.doesNotMatch(service, /\$\{PG_PASSWORD[:}]/);
});

test('roles.sql: tao ca 2 role va khong cap superuser', () => {
  const { configuration,renderRolesSql } = require('../src/db/bootstrap-roles');
  const env = {PG_HOST:'pg',PG_DB:'sample_test',PG_USER:'admin31',PG_AGENT_USER:'ops_reader',
    PG_BACKEND_USER:'ops_writer',PG_AGENT_PASSWORD:"a'€雪",PG_BACKEND_PASSWORD:'b%$x'};
  const cfg = configuration(env);
  const sql = renderRolesSql(cfg);
  assert.ok(sql.includes('ALTER ROLE "ops_reader" NOSUPERUSER'));
  assert.ok(sql.includes('ALTER ROLE "ops_writer" NOSUPERUSER'));
  assert.ok(!sql.includes(env.PG_AGENT_PASSWORD) && !sql.includes(env.PG_BACKEND_PASSWORD));
  assert.doesNotMatch(sql,/^\\/m);
  for (const name of ['postgres','pg_read_all_data','ops_writer','admin31','bad;role'])
    assert.throws(()=>configuration({...env,PG_AGENT_USER:name}));
  // Moi role phai bi ha quyen he thong.
  assert.ok(/ALTER ROLE agent_ro NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS/.test(rolesSql),
    'agent_ro phai NOSUPERUSER + NOCREATEDB + NOCREATEROLE + NOBYPASSRLS');
  assert.ok(/ALTER ROLE backend_rw NOSUPERUSER NOCREATEDB NOCREATEROLE/.test(rolesSql),
    'backend_rw cung khong duoc tao database/role');
  assert.ok(!/agent_ro[^\n]*SUPERUSER(?!\s*N)/.test(rolesSql), 'khong duoc cap SUPERUSER cho agent');
});

test('roles.sql: agent BI THU HOI quyen tren du lieu nhay cam', () => {
  // Tim lenh REVOKE ... FROM agent_ro va kiem tra danh sach bang.
  const revokes = rolesSql.split('\n').filter((l) => /^REVOKE/.test(l.trim()) || /^\s{2}[a-z_, ]+$/.test(l));
  const revokedBlock = rolesSql.slice(rolesSql.lastIndexOf('REVOKE ALL ON users'));
  for (const t of ['users', 'refresh_tokens', 'employees', 'debts', 'payments', 'transactions']) {
    assert.ok(revokedBlock.includes(t), `phai thu hoi ${t} khoi agent_ro`);
  }
  assert.ok(revokes.length > 0);
});

test('roles.sql: agent KHONG duoc co GRANT ALL hay quyen ghi tren bang tai chinh', () => {
  // Gop cac dong GRANT bi xuong dong (vd GRANT UPDATE (col,...) ON tickets).
  const statements = rolesSql.replace(/\n\s{2,}/g, ' ').split('\n')
    .filter((l) => /^GRANT/.test(l.trim()));
  for (const line of statements) {
    if (/(INSERT|UPDATE|DELETE|ALL)/.test(line)) {
      // Cac ngoai le duoc phep: CSKH van hanh + audit (agent phai ghi duoc).
      const allowed = ['tickets', 'ratings', 'messages', 'resource_dept', 'audit_log', 'backend_rw'];
      const ok = allowed.some((t) => line.includes(t));
      assert.ok(ok, `khong duoc cap quyen ghi ngoai allowlist: ${line.trim().slice(0, 120)}`);
    }
  }
});

test('roles.sql: agent KHONG co quyen tren orders (chi SELECT)', () => {
  const orderGrants = rolesSql.split('\n').filter((l) => /GRANT/.test(l) && /\borders\b/.test(l));
  // `orders` nam trong danh sach GRANT SELECT lon (nhieu bang 1 dong).
  for (const g of orderGrants) {
    assert.ok(!/INSERT|UPDATE|DELETE|ALL/.test(g) || g.includes('backend_rw'),
      'agent khong duoc ghi don hang: ' + g.trim());
  }
});

test('roles.sql: co view che PII va agent chi doc view do', () => {
  assert.ok(/CREATE OR REPLACE VIEW customers_public_view/.test(rolesSql),
    'phai co view che PII');
  assert.ok(/phone_masked/.test(rolesSql) && /email_masked/.test(rolesSql),
    'view phai mask phone + email');
  assert.ok(/REVOKE ALL ON customers FROM agent_ro/.test(rolesSql),
    'agent khong duoc doc bang customers goc');
  assert.ok(/GRANT SELECT ON customers_public_view TO agent_ro/.test(rolesSql),
    'agent doc qua view da che');
});

test('compose: agent dung role agent_ro, KHONG dung PG_USER toan quyen', () => {
  // Tach block service agent.
  const agentBlock = compose.slice(compose.indexOf('\n  agent:'), compose.indexOf('\n  frontend:'));
  assert.ok(agentBlock.length > 0, 'tim thay block agent');
  assert.ok(/PG_USER=\$\{PG_AGENT_USER:-agent_ro\}/.test(agentBlock),
    'agent phai dung PG_AGENT_USER (mac dinh agent_ro)');
  assert.ok(!/PG_USER=\$\{PG_USER:-bizops\}/.test(agentBlock),
    'agent KHONG duoc dung PG_USER toan quyen cua backend');
  assert.ok(/PG_AGENT_PASSWORD/.test(agentBlock),
    'agent phai co mat khau rieng (bat buoc qua env)');
});

test('compose: backend van dung role rieng va khong share mat khau agent', () => {
  const backendBlock = compose.slice(compose.indexOf('\n  backend:'), compose.indexOf('\n  agent:'));
  assert.ok(/PG_USER=\$\{PG_BACKEND_USER:-backend_rw\}/.test(backendBlock),
    'backend runtime phai dung backend_rw (khong phai role bootstrap/admin)');
  assert.ok(/PG_PASSWORD=\$\{PG_BACKEND_PASSWORD:/.test(backendBlock),
    'backend phai co mat khau rieng cua backend_rw');
  assert.ok(!/PG_AGENT_PASSWORD/.test(backendBlock), 'backend khong dung mat khau agent');
});

test('compose: buoc release bootstrap role least-privilege', () => {
  const migrateBlock = compose.slice(compose.indexOf('\n  migrate:'), compose.indexOf('\n  backend:'));
  assert.ok(/bootstrap-roles\.js --apply/.test(migrateBlock),
    'buoc release phai chay bootstrap-roles (tao/verify quyen that)');
  assert.ok(/PG_AGENT_PASSWORD=\$\{PG_AGENT_PASSWORD:/.test(migrateBlock),
    'migrate phai co PG_AGENT_PASSWORD de tao agent_ro');
  assert.ok(/PG_BACKEND_PASSWORD=\$\{PG_BACKEND_PASSWORD:/.test(migrateBlock),
    'migrate phai co PG_BACKEND_PASSWORD de tao backend_rw');
  // Buoc release dung role admin bootstrap (co quyen tao role) - dung vai tro cua no.
  assert.ok(/PG_USER=\$\{PG_USER:-bizops\}/.test(migrateBlock),
    'migrate dung role bootstrap de tao role');
});

test('bootstrap-roles: idempotent, khong mat khau mac dinh, verify quyen THAT', () => {
  const src = fs.readFileSync(path.join(ROOT, 'backend', 'src', 'db', 'bootstrap-roles.js'), 'utf8');
  // Doc lai roles.sql lam nguon su that, khong chep danh sach quyen.
  assert.ok(/roles\.sql/.test(src), 'phai chay roles.sql (1 nguon su that)');
  assert.ok(/--check/.test(src) && /--dry-run/.test(src), 'phai co che do check/dry-run');
  // Verify bang ket noi duoi chinh role, khong chi information_schema.
  assert.ok(/new Client\(/.test(src), 'phai ket noi duoi chinh role de thu quyen that');
  assert.ok(/permission denied|insufficient_privilege/.test(src), 'phai phan biet bi tu choi quyen');
  // Khong duoc co mat khau mac dinh/fallback.
  assert.ok(!/CHANGE_ME|password\s*\|\|\s*'/.test(src), 'khong duoc co mat khau mac dinh');
});

test('env example: khai bao day du bien PostgreSQL cua ca 3 lop', () => {
  const rootEnv = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  for (const k of ['PG_USER', 'PG_PASSWORD', 'PG_BACKEND_USER', 'PG_BACKEND_PASSWORD', 'PG_AGENT_USER', 'PG_AGENT_PASSWORD']) {
    assert.ok(new RegExp(`^${k}=`, 'm').test(rootEnv) || new RegExp(`# ${k}=`).test(rootEnv),
      `.env.example phai khai bao ${k}`);
  }
});

test('compose: version khong bi dong bang bang mot so cu', () => {
  // Compose tung dat APP_VERSION mac dinh 11.1.0 trong khi VERSION la 15.3.0.
  const version = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
  assert.ok(!/APP_VERSION=\$\{APP_VERSION:-1\d\.\d/.test(compose),
    'compose khong duoc hardcode version cu (nguon su that la VERSION): ' + version);
});

test('compose: agent co hardening container (read-only, no-new-privileges)', () => {
  const agentBlock = compose.slice(compose.indexOf('\n  agent:'), compose.indexOf('\n  frontend:'));
  assert.ok(/no-new-privileges:true/.test(agentBlock), 'agent phai no-new-privileges');
  assert.ok(/cap_drop:\s*\n\s*- ALL/.test(agentBlock), 'agent phai drop ALL capabilities');
  assert.ok(/read_only: true/.test(agentBlock), 'agent phai read_only filesystem');
});
