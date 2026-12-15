'use strict';
// Test cho module IAM moi: role-mapping, account-report, import-reader.
// Khong can DB: chi kiem tra logic thuan + bao mat output.
const test = require('node:test');
const assert = require('node:assert');

const { roleForEmployee, usernameForEmployee, VALID_ROLES } = require('../src/modules/iam/role-mapping');
const { buildReport, filterAccounts, safe } = require('../src/modules/iam/account-report');
const { readRecords } = require('../src/modules/iam/import-reader');

test('role-mapping: chi tra ve vai tro hop le theo schema', () => {
  const samples = [
    { dept_code: 'sales', title: 'Executive' },
    { dept_code: 'finance', title: 'Accountant' },
    { dept_code: 'it', title: 'Developer' },
    { dept_code: 'ceo', title: 'CEO' },
    { dept_code: 'unknown', title: '' },
  ];
  for (const s of samples) {
    const r = roleForEmployee(s);
    assert.ok(VALID_ROLES.includes(r.role), `${r.role} phai thuoc danh sach hop le`);
    assert.ok(r.reason.length > 0, 'luon co ly do de ra soat');
  }
});

test('role-mapping: khong tu cap quyen dac quyen cho chuc danh thuong', () => {
  assert.strictEqual(roleForEmployee({ dept_code: 'sales', title: 'Executive' }).role, 'sales');
  assert.strictEqual(roleForEmployee({ dept_code: 'supply', title: 'Warehouse' }).role, 'warehouse');
  // Chuc danh la -> khong doan bua, fail-closed ve staff.
  assert.strictEqual(roleForEmployee({ dept_code: 'xyz', title: 'Nhan vien' }).role, 'staff');
  // Chuc danh dieu hanh that thi duoc nhan dien va danh dau dac quyen.
  const ceo = roleForEmployee({ dept_code: 'ceo', title: 'CEO' });
  assert.strictEqual(ceo.role, 'ceo');
  assert.strictEqual(ceo.privileged, true);
});

test('role-mapping: tro ly / pho / thu ky cua lanh dao KHONG duoc vai dieu hanh', () => {
  // Truoc day "Tro ly tong giam doc" va "Pho tong giam doc" deu khop regex CEO
  // => duoc de xuat vai `ceo` (chi bi chan boi allowPrivileged, khong phai boi mapping).
  for (const title of ['Trợ lý tổng giám đốc', 'Thư ký CEO', 'Phó tổng giám đốc', 'Phó giám đốc tài chính', 'Quyền giám đốc điều hành']) {
    const r = roleForEmployee({ dept_code: 'ceo', title });
    assert.notStrictEqual(r.role, 'ceo', `${title} khong duoc la ceo`);
    assert.notStrictEqual(r.role, 'cfo', `${title} khong duoc la cfo`);
    assert.strictEqual(r.privileged, false, `${title} khong duoc danh dau dac quyen`);
  }
  // Nguoi giu chuc that thi van duoc.
  assert.strictEqual(roleForEmployee({ dept_code: 'ceo', title: 'Tổng giám đốc' }).role, 'ceo');
  assert.strictEqual(roleForEmployee({ dept_code: 'finance', title: 'Giám đốc tài chính' }).role, 'cfo');
});

test('username: duy nhat, khong dau tieng Viet, on dinh', () => {
  const taken = new Set();
  const isTaken = (u) => taken.has(u);
  const u1 = usernameForEmployee('Nguyễn Văn A', 'NV001', isTaken);
  taken.add(u1);
  const u2 = usernameForEmployee('Nguyễn Văn A', 'NV002', isTaken);
  assert.match(u1, /^[a-z0-9.]+$/);
  assert.notStrictEqual(u1, u2, 'hai nhan su khac ma phai khac username');
  // Cung dau vao -> cung ket qua (khong phu thuoc thoi diem).
  assert.strictEqual(usernameForEmployee('Nguyễn Văn A', 'NV001'), 'nguyen.van.a.nv001');
});

test('account-report: KHONG lo mat khau/hash/token', () => {
  const accounts = [{
    employee_code: 'NV001', full_name: 'Nguyen Van A', username: 'a.nv001', email: 'a@x.vn',
    role: 'staff', account_status: 'pending', activation_status: 'pending', outcome: 'created',
    password_hash: '$2b$10$abcdefghijklmnopqrstuv', activation_token: 'secret-token-xyz',
    refresh_token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc',
  }];
  const txt = buildReport(accounts, { generatedAt: new Date('2026-01-01T00:00:00Z'), batchId: 7 });
  assert.ok(txt.includes('BIZOPS AI - FULL EMPLOYEE ACCOUNT REPORT'));
  assert.ok(txt.includes('NV001'));
  assert.ok(!/\$2[aby]\$/.test(txt), 'khong duoc chua bcrypt hash');
  assert.ok(!txt.includes('secret-token-xyz'), 'khong duoc chua activation token');
  assert.ok(!txt.includes('eyJhbGciOiJIUzI1NiJ9'), 'khong duoc chua JWT');
  assert.ok(!/password_hash/i.test(txt));
});

test('account-report: phan loai ket qua dung, FAILED khong lot vao success', () => {
  const list = [
    { outcome: 'created' }, { outcome: 'existing' }, { outcome: 'updated' },
    { outcome: 'pending' }, { outcome: 'failed' }, { outcome: 'skipped' },
  ];
  assert.strictEqual(filterAccounts(list, 'success').length, 3);
  assert.strictEqual(filterAccounts(list, 'pending').length, 1);
  assert.strictEqual(filterAccounts(list, 'failed').length, 1);
  assert.strictEqual(filterAccounts(list, 'full').length, 6);
});

test('account-report: safe() chan hash/JWT o bat ky field nao', () => {
  assert.strictEqual(safe('$2b$10$abcdefghijklmnopqrstuv'), '[redacted]');
  assert.strictEqual(safe('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc'), '[redacted]');
  assert.strictEqual(safe('Nguyen Van A'), 'Nguyen Van A');
});

test('import-reader: doc CSV co BOM + dong rong', async () => {
  const csv = Buffer.from('\uFEFFma,ten,phong\r\nNV001,Nguyen A,sales\r\n\r\nNV002,Tran B,hr\r\n', 'utf8');
  const out = await readRecords(csv, 'employees.csv');
  assert.strictEqual(out.format, 'csv');
  assert.deepStrictEqual(out.columns, ['ma', 'ten', 'phong']);
  assert.strictEqual(out.records.length, 2);
  assert.strictEqual(out.records[0].ma, 'NV001');
});

test('import-reader: doc JSON mang object', async () => {
  const json = Buffer.from(JSON.stringify([{ ma: 'NV001', ten: 'A' }, { ma: 'NV002', ten: 'B' }]), 'utf8');
  const out = await readRecords(json, 'employees.json');
  assert.strictEqual(out.records.length, 2);
  assert.strictEqual(out.records[1].ten, 'B');
});

test('import-reader: file rong / dinh dang la bi tu choi ro rang', async () => {
  await assert.rejects(() => readRecords(Buffer.alloc(0), 'x.csv'), /File rỗng/);
  await assert.rejects(() => readRecords(Buffer.from('a'), 'x.pdf'), /Chỉ hỗ trợ/);
});
