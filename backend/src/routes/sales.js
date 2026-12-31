const express = require('express');
const { authenticate, actorId } = require('../common/auth');
const { ok, fail, AppError } = require('../common/errors');
const { get, tx, insertedId, asNumericId } = require('../common/db');
const { reqStr, reqIntPos, reqCode } = require('../common/validate');
const {
  assertBusinessScope,
  requireScoped, scopedList, setBusinessScope, resolveResourceDept, enforceDept,
  parsePagination, setPaginationHeaders, paginateSql,
} = require('../common/scope');
const { writeAudit } = require('../common/audit');
const notify = require('../common/notify');
const logger = require('../common/logger');
const salesService = require('../modules/sales/service');
const salesTrend = require('../modules/sales/trend');

const router = express.Router();
router.use(authenticate);

/**
 * IDOR GHI: `owner_employee_id` do client gui phai thuoc pham vi cua nguoi goi.
 * Tra ve id da validate (hoac null neu khong gui).
 */
async function assertOwnerInScope(conn, user, ownerEmployeeId) {
  if (ownerEmployeeId == null || ownerEmployeeId === '') return null;
  const id = Number(ownerEmployeeId);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION', 'owner_employee_id khong hop le', 400);
  const emp = await conn.get('SELECT id, dept_code FROM employees WHERE id=?', [id]);
  if (!emp) throw new AppError('NOT_FOUND', 'Khong tim thay nhan vien', 404);
  enforceDept(user, emp.dept_code, 'nhan vien');
  return id;
}

/** Chu so huu mac dinh phai co pham vi hop le — khong cho fallback am thang vao dept khac. */
async function assertDefaultDeptForWrite(user, deptCode) {
  if (deptCode) enforceDept(user, deptCode, 'ban ghi moi');
  else enforceDept(user, null, 'ban ghi moi');
  return true;
}

// Phase 3 (P0-5): moi list doc qua scopedList (JOIN resource_dept) — KHONG
// doc toan bo du lieu cong ty rồi loc o JS.
//
// customers
router.get('/customers', requireScoped('sales.customers.read'), async (req, res) => {
  try {
    const pg = parsePagination(req, 200); setPaginationHeaders(res, pg);
    const rows = await scopedList(null, req.user, 'customers',
      paginateSql('SELECT c.* FROM customers c ORDER BY c.id DESC', pg));
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/customers', requireScoped('customers.write'), async (req, res) => {
  try {
    const code = reqCode(req.body, 'code');
    const name = reqStr(req.body, 'name', { max: 200 });
    const phone = reqStr(req.body, 'phone', { optional: true, max: 20 });
    const type = reqStr(req.body, 'type', { optional: true, enum: ['retail', 'wholesale', 'enterprise'] }) || 'retail';
    // GOV-01: ghi du lieu + audit trong CUNG transaction.
    // Phase 3: ghi resource_dept trong CUNG transaction (fail-closed scope).
    const out = await tx(async (c) => {
      // IDOR GHI: owner_employee_id do client gui => phai thuoc scope nguoi goi,
      // neu khong se tao KH "cua" phong ban khac (hoac ngoai phong ban).
      const ownerId = await assertOwnerInScope(c, req.user, req.body.owner_employee_id);
      const dept = await resolveResourceDept(c, 'customers', { ownerEmployeeId: ownerId });
      await assertDefaultDeptForWrite(req.user, dept);
      const r = await c.run('INSERT INTO customers(code,name,phone,type,owner_employee_id) VALUES(?,?,?,?,?)',
        [code, name, phone || null, type, ownerId]);
      const id = insertedId(r, 'customers');
      await setBusinessScope(c, 'customers', id, dept, ownerId);
      await writeAudit(c, req.user.username, 'create', 'customers', id, null, { code, name, dept });
      return { id, code };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.get('/customers/:id', requireScoped('sales.customers.read'), async (req, res) => {
  try {
    // Phase 3 (P0-4): assertBusinessScope chong IDOR (doi URL id).
    await assertBusinessScope(null, req.user, 'customers', req.params.id);
    const row = await get('SELECT * FROM customers WHERE id=?', [req.params.id]);
    if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay KH', 404);
    return ok(res, row);
  } catch (e) { return fail(res, e); }
});

// leads
router.get('/leads', requireScoped('sales.leads.read'), async (req, res) => {
  try {
    const pg = parsePagination(req, 200); setPaginationHeaders(res, pg);
    const rows = await scopedList(null, req.user, 'leads',
      paginateSql('SELECT l.* FROM leads l ORDER BY l.id DESC', pg));
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/leads', requireScoped('leads.write'), async (req, res) => {
  try {
    const name = reqStr(req.body, 'name', { max: 200 });
    const phone = reqStr(req.body, 'phone', { max: 20 });
    const out = await tx(async (c) => {
      // Phase 3: lead thuoc ve nhan vien tao (owner) — khong cho client
      // chi dinh owner_employee_id bat ky (chong IDOR ghi vao phong ban khac).
      const ownerId = await assertOwnerInScope(c, req.user, req.body.owner_employee_id);
      const dept = await resolveResourceDept(c, 'leads', { ownerEmployeeId: ownerId });
      await assertDefaultDeptForWrite(req.user, dept);
      const r = await c.run('INSERT INTO leads(name,phone,source,stage,owner_employee_id) VALUES(?,?,?,?,?)',
        [name, phone, req.body.source || null, 'new', ownerId]);
      const id = insertedId(r, 'leads');
      await setBusinessScope(c, 'leads', id, dept, ownerId);
      await writeAudit(c, req.user.username, 'create', 'leads', id, null, { name, phone, dept });
      return { id };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.post('/leads/:id/convert', requireScoped('leads.write'), async (req, res) => {
  try {
    await assertBusinessScope(null, req.user, 'leads', req.params.id);
    return ok(res, await salesService.convertLead(null, req.params.id, req.user.username));
  } catch (e) { return fail(res, e); }
});

// quotes
router.get('/quotes', requireScoped('sales.quotes.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'quotes',
      'SELECT q.* FROM quotes q ORDER BY q.id DESC LIMIT 200');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/quotes', requireScoped('quotes.write'), async (req, res) => {
  try {
    const code = reqCode(req.body, 'code');
    const amount = reqIntPos(req.body, 'amount');
    const out = await tx(async (c) => {
      // IDOR: KH va LEAD gan vao bao gia deu phai thuoc scope nguoi goi.
      if (req.body.customer_id) await assertBusinessScope(c, req.user, 'customers', req.body.customer_id);
      if (req.body.lead_id) await assertBusinessScope(c, req.user, 'leads', req.body.lead_id);
      const r = await c.run('INSERT INTO quotes(code,lead_id,customer_id,amount,status,created_by) VALUES(?,?,?,?,?,?)',
        [code, req.body.lead_id || null, req.body.customer_id || null, amount, 'draft', actorId(req.user)]);
      const id = insertedId(r, 'quotes');
      const dept = await resolveResourceDept(c, 'quotes', { customerId: req.body.customer_id || null });
      await setBusinessScope(c, 'quotes', id, dept);
      await writeAudit(c, req.user.username, 'create', 'quotes', id, null, { code, amount, dept });
      return { id, code };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// contracts
router.get('/contracts', requireScoped('sales.contracts.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'contracts',
      'SELECT ct.* FROM contracts ct ORDER BY ct.id DESC LIMIT 200');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/contracts', requireScoped('quotes.write'), async (req, res) => {
  try {
    const code = reqCode(req.body, 'code');
    const amount = reqIntPos(req.body, 'amount');
    const customer_id = reqIntPos(req.body, 'customer_id');
    const out = await tx(async (c) => {
      // IDOR: KH cua hop dong phai thuoc scope nguoi goi.
      await assertBusinessScope(c, req.user, 'customers', customer_id);
      if (req.body.quote_id) await assertBusinessScope(c, req.user, 'quotes', req.body.quote_id);
      const r = await c.run('INSERT INTO contracts(code,customer_id,quote_id,amount,status,created_by) VALUES(?,?,?,?,?,?)',
        [code, customer_id, req.body.quote_id || null, amount, 'draft', actorId(req.user)]);
      const id = insertedId(r, 'contracts');
      const dept = await resolveResourceDept(c, 'contracts', { customerId: customer_id });
      await setBusinessScope(c, 'contracts', id, dept);
      await writeAudit(c, req.user.username, 'create', 'contracts', id, null, { code, amount, dept });
      return { id, code };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.post('/contracts/:id/submit-approval', requireScoped('quotes.write'), async (req, res) => {
  try {
    // Phase 3 (P0-4): kiem tra scope truoc khi submit (khong submit hop dong
    // cua phong ban khac).
    // P1-6: cap duyet LUON tinh tu approval-matrix.json (goi gov.requestApproval)
    // — KHONG hardcode 50tr, KHONG tin `level` tu client.
    const gov = require('../modules/governance/approvals');
    const out = await tx(async (c) => {
      await assertBusinessScope(c, req.user, 'contracts', req.params.id);
      const ct = await c.lock('SELECT * FROM contracts WHERE id=?', [req.params.id]);
      if (!ct) throw new AppError('NOT_FOUND', 'Khong tim thay hop dong', 404);
      if (!['draft', 'pending_approval'].includes(ct.status)) {
        throw new AppError('CONFLICT', 'Hop dong khong con o buoc trinh duyet', 409);
      }
      const ap = await gov.requestApproval(c, {
        ref_type: 'contract', ref_id: ct.id,
        requester: req.user.id, requester_username: req.user.username,
        note: req.body.note || null,
      });
      return { id: ct.id, status: 'pending_approval', level: ap.level, required_levels: ap.required_levels, contract_revision: ap.contract_revision };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// orders
router.get('/orders', requireScoped('orders.read'), async (req, res) => {
  try {
    // Phase 3 (P0-5): route quan trong nhat — chi don trong pham vi scope.
    const pg = parsePagination(req, 200); setPaginationHeaders(res, pg);
    const rows = await scopedList(null, req.user, 'orders',
      paginateSql('SELECT o.* FROM orders o ORDER BY o.id DESC', pg));
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/orders', requireScoped('orders.write'), async (req, res) => {
  try {
    const key = req.headers['idempotency-key'] || req.body.idempotency_key || null;
    // Phase 3: KHONG nhan employee_id bat ky tu client — chi dung cua chinh
    // user (hoac null => tu dong = user) => chong ghi don vao phong ban khac.
    const employeeId = reqIntPos(req.body, 'employee_id', { optional:true }) ?? null;
    // OUTBOX: event order_created phai CUNG TRANSACTION voi don. Neu event
    // khong ghi duoc thi don phai rollback (khong duoc mat event nghiep vu).
    // Thong bao cho nguoi la viec PHU TRO: chay sau commit, loi khong lam hong don.
    const created = await tx(async (c) => {
      if (employeeId) {
        const me = await c.get('SELECT id FROM employees WHERE code=? FOR SHARE', [req.user.employee_code || '']);
        if (!me || me.id !== employeeId) throw new AppError('FORBIDDEN', 'Chi duoc gan don cho chinh minh', 403);
      }
      const cid = asNumericId(req.body.customer_id);
      if (cid == null) throw new AppError('VALIDATION', 'Mã khách hàng không hợp lệ.', 400);
      await assertBusinessScope(c, req.user, 'customers', cid);
      const ctId = reqIntPos(req.body, 'contract_id', { optional: true }) ?? null;
      if (ctId != null) await assertBusinessScope(c, req.user, 'contracts', ctId);
      const row = await salesService.createOrder(c, {
        code: req.body.code ? reqCode(req.body, 'code') : null, // [U3] server tu sinh ma don
        customer_id: cid,
        items: req.body.items,
        employee_id: employeeId,
        created_by: actorId(req.user), actor: req.user.username,
        idempotency_key: key,
        contract_id: ctId,
      });
      // deduped: don da ton tai (idempotent) => khong phat lai event.
      if (row && row.id && !row.deduped) {
        const full = await c.get('SELECT * FROM orders WHERE id=?', [row.id]);
        await require('../common/order-events').emitOrderEvent(
          c, { ...full, source: full.source || 'erp' }, 'order_created', null, { source: full.source || 'erp' });
      }
      return row;
    });
    if (created && created.id && !created.deduped) {
      try {
        await tx((c) => notify.onOrderEvent(c, { order: created, event: 'created', actorUsername: req.user.username }));
        await notify.flushOutbox();
      } catch (e) { logger.warn('thong bao don moi that bai', { msg: String(e.message || e).slice(0, 200) }); }
      require('../common/scheduler').kickAiRealtime('erp_order');
    }
    return ok(res, created);
  } catch (e) { return fail(res, e); }
});
router.post('/orders/:id/cancel', requireScoped('orders.write'), async (req, res) => {
  try {
    await assertBusinessScope(null, req.user, 'orders', req.params.id);
    return ok(res, await salesService.cancelOrder(null, req.params.id, req.user.username, actorId(req.user)));
  } catch (e) { return fail(res, e); }
});
router.post('/orders/:id/refund', requireScoped('orders.write'), async (req, res) => {
  try {
    // An unparsed amount must never fall through to the no-body full refund.
    const hasBody = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'];
    if ((hasBody && !req.is('application/json')) || Object.keys(req.query).length)
      throw new AppError('VALIDATION', 'Gửi thông tin hoàn tiền trong nội dung JSON.', 400);
    const body = req.body ?? {};
    if (typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['amount','idempotency_key'].includes(k)))
      throw new AppError('VALIDATION', 'Nội dung hoàn tiền không hợp lệ.', 400);
    const header = req.headers['idempotency-key'];
    if ('idempotency_key' in body && (typeof body.idempotency_key !== 'string' || (header != null && header !== body.idempotency_key)))
      throw new AppError('VALIDATION', 'Mã hoàn tiền không hợp lệ hoặc không khớp.', 400);
    const key = header ?? body.idempotency_key;
    return ok(res, await tx(async c => {
      await assertBusinessScope(c, req.user, 'orders', req.params.id);
      return salesService.refundOrder(c, req.params.id, req.user.username, actorId(req.user), key, body.amount);
    }));
  } catch (e) { return fail(res, e); }
});

// GET /api/orders/:id/ai — "Agent da lam gi cho don nay": events, plan, tasks, actions.
// RBAC orders.read + scope phong ban cua don (assertBusinessScope => 403 neu ngoai pham vi).
router.get('/orders/:id/ai', requireScoped('orders.read'), async (req, res) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) throw new AppError('VALIDATION', 'ID don khong hop le', 400);
    await assertBusinessScope(null, req.user, 'orders', orderId);
    const timeline = require('../modules/ai/order-timeline');
    return ok(res, await timeline.forOrder(null, orderId));
  } catch (e) { return fail(res, e); }
});

router.get('/sales/trend', requireScoped('sales.kpi.read'), async (req, res) => {
  try {
    return ok(res, await salesTrend.daily(req.user, req.query));
  } catch (e) { return fail(res, e); }
});

router.get('/sales/trend/orders', requireScoped('sales.kpi.read'), requireScoped('orders.read'), async (req, res) => {
  try {
    return ok(res, await salesTrend.orders(req.user, req.query));
  } catch (e) { return fail(res, e); }
});

router.get('/sales/kpi', requireScoped('sales.kpi.read'), async (req, res) => {
  try {
    const { resolveScope } = require('../common/scope');
    const s = resolveScope(req.user);
    // Phase 3: KPI tinh TRONG scope (khong lo du lieu toan cong ty).
    // [L8] Doanh thu: dung CHUNG dinh nghia APPROVED_REVENUE_SQL (khong tu viet
    // dieu kien rieng) => don pending_approval khong vao KPI.
    const revenue = await salesService.revenue30d(null, req.user);
    const [stats] = await scopedList(null, req.user, 'leads',
      "SELECT ROUND(1000.0 * COUNT(*) FILTER (WHERE stage='won') / NULLIF(COUNT(*),0)) AS tenths FROM leads");
    const winRate = stats?.tenths == null ? null : Number(stats.tenths) / 10;
    // Header de audit: FE/ops biet pham vi du lieu duoc tinh.
    res.setHeader('X-Scope-Depts', s.allDepts ? 'ALL' : s.depts.join(','));
    return ok(res, { ...revenue, win_rate: winRate });
  } catch (e) { return fail(res, e); }
});

module.exports = router;

