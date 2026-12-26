const express = require('express');
const { authenticate, requirePerm, filterEmployeeRow } = require('../common/auth');
const { AppError, ok, fail } = require('../common/errors');
const { all, tx, insertedId, todayVN } = require('../common/db');
const { reqStr, reqIntPos } = require('../common/validate');
const { writeAudit } = require('../common/audit');
const { scopeFilter, enforceDept, assertResourceScope, canReadAllDepts, requireScoped } = require('../common/scope');
const hr = require('../modules/hr/service');

const router = express.Router();
router.use(authenticate);

// SEC-01: doc nhan su — chi thay phong ban trong scope cua user.
// Phase 3 (§4.5, hr.js): vai `scope_read='all'` (HR) duoc xem TOAN CONG TY
// vi chinh sach nhan su — NHUNG chi doc, va cot luong van duoc filter theo
// `field_filter.employees.salary_base`.
router.get('/employees', requireScoped('hr.read'), async (req, res) => {
  try {
    const rows = await all('SELECT * FROM employees ORDER BY code LIMIT 500');
    const scoped = canReadAllDepts(req.user)
      ? rows
      : scopeFilter(req.user, rows, 'dept_code');
    return ok(res, scoped.map((r) => filterEmployeeRow(r, req.user.role)));
  } catch (e) { return fail(res, e); }
});
router.post('/employees', requirePerm('employees.write'), async (req, res) => {
  try {
    const code = reqStr(req.body, 'code', { max: 20 });
    const name = reqStr(req.body, 'name', { max: 200 });
    const dept = reqStr(req.body, 'dept_code');
    const title = reqStr(req.body, 'title', { max: 100 });
    // SEC-01: khong tao nhan su o phong ban ngoai scope (chi owner/ceo/HR duoc)
    enforceDept(req.user, dept, 'nhan su');
    // GOV-01: ghi du lieu + audit trong CUNG transaction -> khong the co
    // ban ghi nhung khong co audit (hoac nguoc lai).
    const out = await tx(async (c) => {
      const r = await c.run('INSERT INTO employees(code,name,dept_code,title,status) VALUES(?,?,?,?,?)', [code, name, dept, title, 'active']);
      const id = insertedId(r, 'employees');
      await writeAudit(c, req.user.username, 'create', 'employees', id, null, { code });
      return { id, code };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.post('/attendance/checkin', requirePerm('attendance.checkin'), async (req, res) => {
  try {
    // P1-14: checkin phai trong transaction (audit cung tx) — INV-2.
    const out = await tx((conn) => hr.checkin(conn, req.user, reqStr(req.body, 'employee_code')));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.post('/attendance/checkout', requirePerm('attendance.checkin'), async (req, res) => {
  try {
    // P1-14: checkout phai trong transaction (audit cung tx) — INV-2.
    const out = await tx((conn) => hr.checkout(conn, req.user, reqStr(req.body, 'employee_code')));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
// Phase 3: /hr/today va /hr/payroll-preview loc theo scope (HR scope_read='all'
// => xem toan cong ty; manager/leader chi khoi cua minh).
router.get('/hr/today', requireScoped('hr.read'), async (req, res) => {
  try {
    const rows = await hr.todayList(null, req.user);
    const scoped = canReadAllDepts(req.user)
      ? rows
      : scopeFilter(req.user, rows, 'dept_code');
    return ok(res, scoped);
  } catch (e) { return fail(res, e); }
});
router.get('/hr/payroll-preview', requireScoped('hr.read'), async (req, res) => {
  try {
    const { month } = req.query;
    if (month != null && month !== '' && (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) {
      throw new AppError('VALIDATION', 'month phai co dang YYYY-MM', 400, { fields: ['month'] });
    }
    const rows = await hr.payrollPreview(null, req.user, month);
    const scoped = canReadAllDepts(req.user)
      ? rows
      : scopeFilter(req.user, rows, 'dept_code');
    return ok(res, scoped);
  } catch (e) { return fail(res, e); }
});
router.get('/recruitments', requireScoped('hr.read'), async (req, res) => {
  try {
    const rows = await all('SELECT * FROM recruitments ORDER BY id DESC LIMIT 100');
    const scoped = canReadAllDepts(req.user)
      ? rows
      : scopeFilter(req.user, rows, 'dept_code');
    return ok(res, scoped);
  } catch (e) { return fail(res, e); }
});
// API-01 / P1-07: truoc day INSERT co 4 placeholder nhung truyen 5 params
// (thiếu cost) -> SQLite/PG bao loi "5 arguments passed, 4 expected".
// Sua: them cot cost vao danh sach cot va truyen dung so tham so.
router.post('/recruitments', requirePerm('employees.write'), async (req, res) => {
  try {
    const position = reqStr(req.body, 'position', { max: 200 });
    const dept = reqStr(req.body, 'dept_code');
    const qty = reqIntPos(req.body, 'qty', { optional: true }) ?? 1;
    const cost = reqIntPos(req.body, 'cost', { optional: true, allowZero: true }) || 0;
    // Phase 0.5: ngay mo tuy dung theo gio VN (khong lech 1 ngay 00:00-07:00).
    const opened = req.body.opened_date || todayVN();
    enforceDept(req.user, dept, 'tuyen dung');
    // GOV-01: ghi du lieu + audit trong CUNG transaction.
    const out = await tx(async (c) => {
      const r = await c.run(
        'INSERT INTO recruitments(position,dept_code,qty,status,opened_date,cost) VALUES(?,?,?,?,?,?)',
        [position, dept, qty, 'open', opened, cost]
      );
      const id = insertedId(r, 'recruitments');
      await writeAudit(c, req.user.username, 'create', 'recruitments', id, null, { position, dept, qty, cost });
      return { id, position, dept, qty, cost };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.post('/trainings', requirePerm('employees.write'), async (req, res) => {
  try {
    const employee_id = reqIntPos(req.body, 'employee_id');
    const topic = reqStr(req.body, 'topic', { max: 200 });
    const rawHours = req.body.hours;
    const hours = rawHours == null || rawHours === '' ? 1 :
      typeof rawHours === 'number' || typeof rawHours === 'string' ? Number(rawHours) : NaN;
    const storedHours = Math.fround(hours);
    if (!(storedHours > 0) || !Number.isFinite(storedHours)) {
      throw new AppError('VALIDATION', 'hours phai la so duong', 400, { fields: ['hours'] });
    }
    // SEC-01: nhan vien trong phong ban khac -> 403
    await assertResourceScope(null, req.user, 'employees', employee_id);
    const out = await tx(async (c) => {
      const r = await c.run('INSERT INTO trainings(employee_id,topic,hours,status) VALUES(?,?,?,?)', [employee_id, topic, hours, 'planned']);
      const id = insertedId(r, 'trainings');
      await writeAudit(c, req.user.username, 'create', 'trainings', id, null, { employee_id, topic });
      return { id };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

module.exports = router;
