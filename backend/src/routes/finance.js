const express = require('express');
const { authenticate, requirePerm, actorId } = require('../common/auth');
const { ok, fail, AppError } = require('../common/errors');
const { all, tx, insertedId } = require('../common/db');
const { reqStr, reqIntPos, reqCode } = require('../common/validate');
const { uploadCsv } = require('../common/upload');
const {
  requireScoped, scopedList, assertBusinessScope, enforceDept,
  setBusinessScope, scopeFilter, resolveScope,
  parsePagination, setPaginationHeaders, paginateSql,
} = require('../common/scope');
const financeService = require('../modules/finance/service');

const router = express.Router();
router.use(authenticate);

function operationKey(req, id) {
  const supplied = req.headers['idempotency-key'] ?? req.body?.idempotency_key;
  if (supplied == null) return 'resource:' + id;
  if (typeof supplied !== 'string' || !supplied.trim() || supplied.length > 128)
    throw new AppError('VALIDATION', 'Mã thao tác không hợp lệ.', 400);
  return 'key:' + supplied;
}

async function insertCredit(c, date, amount, content, ref) {
  const result = await c.run("INSERT INTO transactions(trans_date,amount,content,bank_ref,status) VALUES(?,?,?,?,'unmatched') ON CONFLICT(bank_ref) DO NOTHING",
    [date, amount, content, ref]);
  if (!result.changes && !await c.get(`SELECT 1 FROM transactions WHERE bank_ref=? AND trans_date=?::date
      AND amount=? AND content IS NOT DISTINCT FROM ?::text`, [ref,date,amount,content]))
    throw new AppError('CONFLICT', 'Mã giao dịch đã có nội dung khác.', 409);
  return result;
}

// transactions
router.get('/transactions', requireScoped('finance.read'), async (req, res) => {
  try {
    const pg = parsePagination(req, 500); setPaginationHeaders(res, pg);
    const rows = await scopedList(null, req.user, 'transactions',
      paginateSql('SELECT t.* FROM transactions t ORDER BY t.id DESC', pg));
    if (rows.length) {
      const allocations = await scopedList(null, req.user, 'payments',
        `SELECT b.bank_ref,p.id AS payment_id,p.order_id,p.amount FROM payments p
         JOIN bank_payment_allocations b ON b.payment_id=p.id
         WHERE b.bank_ref=ANY(?::text[]) ORDER BY b.id`, [rows.map((row) => row.bank_ref)]);
      const byRef = new Map(rows.map((row) => [row.bank_ref, []]));
      for (const { bank_ref, ...payment } of allocations) byRef.get(bank_ref).push(payment);
      for (const row of rows) row.allocations = byRef.get(row.bank_ref);
    }
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/transactions', requirePerm('payments.write'), async (req, res) => {
  try {
    const bank_ref = reqCode(req.body, 'bank_ref');
    const amount = reqIntPos(req.body, 'amount');
    const trans_date = reqStr(req.body, 'trans_date', { max: 10 });
    // P1-14 + P2-20: ghi trong transaction + audit.
    // P2-20: `ON CONFLICT DO NOTHING` khong bao gio cho biet ban ghi co
    // duoc ghi hay khong -> dem `changes` de bao cao `skipped` chinh xac
    // (truoc day luon bao imported=1 ke ca khi trung).
    const out = await tx(async (c) => {
      const r = await insertCredit(c, trans_date, amount, req.body.content || null, bank_ref);
      const written = Number(r?.changes || 0) === 1;
      if (written) {
        const id = insertedId(r, 'transactions');
        await setBusinessScope(c, 'transactions', id, 'finance');
        const { writeAudit } = require('../common/audit');
        await writeAudit(c, req.user.username, 'create', 'transactions', id, null, { bank_ref, amount, trans_date });
      }
      return { bank_ref, imported: written, skipped: written ? 0 : 1 };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.post('/transactions/import-csv', requirePerm('payments.write'), uploadCsv.single('file'), async (req, res) => {
  try {
    if (!req.file) throw new AppError('VALIDATION', 'Thieu file CSV (field file)', 400);
    const { parse } = require('csv-parse/sync');
    let records;
    try {
      const input = new TextDecoder('utf-8', { fatal:true }).decode(req.file.buffer);
      if (input.includes('\0')) throw new Error('binary');
      records = parse(input, { columns: names => {
        if (names.length > 64 || new Set(names).size !== names.length ||
            names.some(n => !n || ['__proto__','prototype','constructor'].includes(n))) throw new Error('columns');
        return names;
      }, max_record_size:16384, skip_empty_lines:true, trim:true });
    } catch { throw new AppError('VALIDATION', 'Dữ liệu CSV không hợp lệ.', 400); }
    // P1-14: MOT transaction cho CA LO (hoac tx/lô) + audit.
    // P2-20: dem `imported` theo `changes` (that su ghi moi), `skipped` theo
    // `duplicate` (trung bank_ref) vs `invalid` (du lieu sai) — 2 nhom rieng.
    const out = await tx(async (c) => {
      const { writeAudit } = require('../common/audit');
      let imported = 0, duplicate = 0, invalid = 0, lastId = null, truncated = 0;
      const rows = records.slice(0, 1000);
      truncated = Math.max(0, records.length - rows.length);
      for (const r of rows) {
        const bank_ref = String(r.bank_ref || r.ref || '').trim();
        const rawAmount = String(r.amount ?? '').trim();
        const amount = /^-?\d+$/.test(rawAmount) ? Number(rawAmount) : NaN;
        const trans_date = String(r.trans_date || r.date || '').trim().slice(0, 10);
        if (!bank_ref || !amount || !trans_date || !Number.isSafeInteger(amount)) { invalid++; continue; }
        // SAVEPOINT: mot row loi khong lam abort cac row con lai trong cung tx.
        let res2;
        try {
          res2 = await c.savepoint(sp => insertCredit(sp, trans_date, amount, r.content || r.noi_dung || null, bank_ref));
        } catch (err) {
          if (err.code !== 'CONFLICT' && !/^22[0-9A-Z]{3}$/.test(err.code)) throw err;
          invalid++; continue;
        }
        if (Number(res2?.changes || 0) === 1) {
          imported++;
          const id = insertedId(res2, 'transactions');
          lastId = id;
          await setBusinessScope(c, 'transactions', id, 'finance');
          await writeAudit(c, req.user.username, 'create', 'transactions', id, null, { bank_ref, amount, trans_date, source: 'import-csv' });
        } else {
          duplicate++;
        }
      }
      const skipped = duplicate + invalid;
      // Audit tong hop lo (audit_log.record_id NOT NULL) — gan vao ban ghi
      // transaction vua import cuoi cung trong lo.
      if (lastId) {
        await writeAudit(c, req.user.username, 'update', 'transactions', lastId, null, { action: 'import-csv-summary', imported, duplicate, invalid, total: records.length });
      }
      return { imported, skipped, duplicate, invalid, truncated, total: records.length, processed: rows.length };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// reconcile — doi soat ghi payment that
router.post('/reconcile/run', requirePerm('payments.write'), async (req, res) => {
  try {
    enforceDept(req.user, 'finance', 'đối soát');
    const out = await financeService.runReconciliation(null, req.body ?? {}, req.user);
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// [U4] Ghép tay 1 giao dịch unmatched vào 1 đơn (kế toán review thủ công):
// ghi payment thật qua recordPayment (cùng transaction) + đánh dấu matched.
router.post('/transactions/:id/match', requireScoped('payments.write'), async (req, res) => {
  try {
    const orderId = financeService.resourceId(req.body.order_id);
    const out = await tx(async (c) => {
      const order = await c.lock('SELECT * FROM orders WHERE id=?', [orderId]);
      await assertBusinessScope(c, req.user, 'orders', orderId);
      await assertBusinessScope(c, req.user, 'transactions', req.params.id);
      const t = await c.get('SELECT * FROM transactions WHERE id=?', [req.params.id]);
      if (!t) throw new AppError('NOT_FOUND', 'Không tìm thấy giao dịch', 404);
      return financeService.runOperation(c, 'match', operationKey(req, t.id), actorId(req.user),
        { transaction_id: t.id, order_id: orderId }, async () => {
        if (Number(t.amount) <= 0 || t.status !== 'unmatched') {
          throw new AppError('CONFLICT', 'Chỉ ghép khoản thu chưa được phân bổ.', 409);
        }
        const { payment_id, payment_ids } = await financeService.allocateBankCredit(c, order, {
          bankRef: t.bank_ref, amount: Number(t.amount), method: 'bank', actor: req.user.username,
          note: `Ghép tay ${t.bank_ref}`, key: `manual-match-${t.id}`, exact: true,
        });
        return { id: t.id, status: 'matched', order_id: orderId, payment_id, payment_ids };
      });
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// debts
router.get('/debts', requireScoped('finance.read'), async (req, res) => {
  try {
    const pg = parsePagination(req, 500); setPaginationHeaders(res, pg);
    const rows = await scopedList(null, req.user, 'debts',
      paginateSql('SELECT d.* FROM debts d ORDER BY d.id DESC', pg));
    return ok(res, financeService.classifyDebts(rows));
  } catch (e) { return fail(res, e); }
});
router.post('/debts', requireScoped('debts.write'), async (req, res) => {
  try {
    const amount = reqIntPos(req.body, 'amount');
    const type = reqStr(req.body, 'type', { enum: ['receivable', 'payable'] });
    return ok(res, await tx(async c => {
      const customer_id = financeService.resourceId(req.body.customer_id, type === 'payable');
      const order_id = financeService.resourceId(req.body.order_id, true);
      if (customer_id) await assertBusinessScope(c, req.user, 'customers', customer_id);
      if (order_id) await assertBusinessScope(c, req.user, 'orders', order_id);
      const input = { order_id, amount, due_date:req.body.due_date || null,
        created_by:actorId(req.user), actor:req.user.username, note:req.body.note || null };
      const create = () => type === 'receivable' ? financeService.createReceivable(c, { ...input, customer_id })
        : financeService.createPayable(c, input);
      if (req.headers['idempotency-key'] == null && req.body.idempotency_key == null) return create();
      return financeService.runOperation(c, 'debt', operationKey(req), actorId(req.user), { type, customer_id, ...input }, create);
    }));
  } catch (e) { return fail(res, e); }
});
router.post('/debts/remind-all', requirePerm('debts.write'), async (req, res) => {
  // SCOPE: chi nhac no trong pham vi phong ban cua nguoi goi (truoc day toan cong ty).
  try { return ok(res, await tx((conn) => financeService.remindAll(conn, req.user.username, req.user))); }
  catch (e) { return fail(res, e); }
});
router.post('/debts/:id/remind', requirePerm('debts.write'), async (req, res) => {
  try {
    // SEC-2 (Phase 2 IDOR): debts.write duoc cap cho accountant/cfo (theo phong
    // ban) => phai kiem tra cong no thuoc scope TRUOC khi nhac/no + ghi nhac.
    // Dong nhat voi /approvals/:id/decide, /cskh/tickets/:id, /purchase-orders/:id/receive.
    return ok(res, await tx(async c => {
      await assertBusinessScope(c, req.user, 'debts', req.params.id);
      return financeService.remindDebt(c, req.params.id, req.user.username);
    }));
  } catch (e) { return fail(res, e); }
});

// payments (ghi that, co Idempotency-Key)
router.post('/payments', requireScoped('payments.write'), async (req, res) => {
  try {
    const key = req.headers['idempotency-key'] || req.body.idempotency_key;
    if (typeof key !== 'string' || !key.trim() || key.length>128 || !/^[1-9][0-9]*$/.test(String(req.body.amount)) || !['string','number'].includes(typeof req.body.amount))
      throw new AppError('VALIDATION','Cần mã giao dịch và số tiền nguyên dương.',400);
    const out = await tx(async conn => {
      const order_id = financeService.resourceId(req.body.order_id, true);
      const debt_id = financeService.resourceId(req.body.debt_id, true);
      const expense_id = financeService.resourceId(req.body.expense_id, true);
      if (order_id) await assertBusinessScope(conn, req.user, 'orders', order_id);
      if (debt_id) await assertBusinessScope(conn, req.user, 'debts', debt_id);
      if (expense_id) await assertBusinessScope(conn, req.user, 'expenses', expense_id);
      return financeService.recordPayment(conn, {
        debt_id, expense_id, order_id, amount:reqIntPos(req.body, 'amount'),
        method: reqStr(req.body, 'method', { enum: ['cash', 'bank', 'ewallet'] }),
        actor: req.user.username, note: req.body.note || null, idempotency_key:key,
      }, req.user);
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// expenses
router.get('/expenses', requireScoped('finance.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'expenses',
      'SELECT e.* FROM expenses e ORDER BY e.id DESC LIMIT 200');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/expenses', requireScoped('expenses.write'), async (req, res) => {
  try {
    const code = reqCode(req.body, 'code');
    const amount = reqIntPos(req.body, 'amount');
    const type = reqStr(req.body, 'type', { enum: ['payable', 'fee', 'salary', 'marketing', 'other'] });
    const { writeAudit } = require('../common/audit');
    const gov = require('../modules/governance/approvals');
    // GOV-01 + P1-6: ghi du lieu + approval + audit trong CUNG transaction.
    // Cap duyet LUON tinh tu approval-matrix.json (goi gov.requestApproval),
    // KHONG hardcode nguong.
    const out = await tx(async (c) => {
      return financeService.runOperation(c, 'expense', operationKey(req, code), actorId(req.user),
        { code, type, amount, due_date: req.body.due_date || null, note: req.body.note || null }, async () => {
        const r = await c.run('INSERT INTO expenses(code,type,amount,paid,status,created_by,due_date,note) VALUES(?,?,?,?,?,?,?,?)',
          [code, type, amount, 0, 'open', actorId(req.user), req.body.due_date || null, req.body.note || null]);
        const id = insertedId(r, 'expenses');
        // Phase 3: expenses thuoc phong ban finance.
        await setBusinessScope(c, 'expenses', id, 'finance');
        const ap = await gov.requestApproval(c, {
          ref_type: 'expense', ref_id: id,
          requester: req.user.id, requester_username: req.user.username,
          note: req.body.note || null,
        });
        await setBusinessScope(c, 'approvals', ap.id, 'finance');
        await writeAudit(c, req.user.username, 'create', 'expenses', id, null, { code, amount, level: ap.level });
        return { id, code, approval_level: ap.level };
      });
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.get('/finance/kpis', requirePerm('finance.read'), async (req, res) => {
  // Scope trong service: KPI theo phong ban nguoi xem (khong lo AR toan cong ty).
  try { return ok(res, await financeService.financeKpis(null, req.user)); }
  catch (e) { return fail(res, e); }
});
router.get('/reminders', requireScoped('finance.read'), async (req, res) => {
  try {
    // New logs inherit the source debt's scope.
    const rows = await scopedList(null, req.user, 'reminder_log',
      'SELECT r.* FROM reminder_log r ORDER BY r.id DESC LIMIT 200');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.get('/budgets', requireScoped('finance.read'), async (req, res) => {
  try {
    // budgets co cot dept_code that -> loc theo scope (fail-closed).
    const rows = scopeFilter(req.user, await all('SELECT * FROM budgets ORDER BY month DESC LIMIT 200'), 'dept_code');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/budgets', requireScoped('budgets.write'), async (req, res) => {
  try {
    const dept = reqStr(req.body, 'dept_code');
    // Phase 3: chi tao budget cho phong ban trong scope.
    enforceDept(req.user, dept, 'budget');
    // P1-14: tx + audit + report dung `skipped` khi da ton tai.
    const out = await tx(async (c) => {
      const r = await c.run('INSERT INTO budgets(dept_code,month,planned,actual) VALUES(?,?,?,?) ON CONFLICT(dept_code,month) DO NOTHING',
        [dept, reqStr(req.body, 'month', { max: 7 }), reqIntPos(req.body, 'planned'), 0]);
      const written = Number(r?.changes || 0) === 1;
      if (written) {
        const id = insertedId(r, 'budgets');
        const { writeAudit } = require('../common/audit');
        await writeAudit(c, req.user.username, 'create', 'budgets', id, null, { dept_code: dept, month: req.body.month, planned: req.body.planned });
      }
      return { done: true, imported: written, skipped: written ? 0 : 1 };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// P1-15: `cashflow()` ton tai trong financeService nhung CHUA co route.
// Biet them route doc (de verify.js phan anh dung code dang song).
router.get('/finance/cashflow', requireScoped('finance.read'), async (req, res) => {
  try {
    const rows = await tx((conn) => financeService.cashflow(conn, req.user));
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

// ---------------------------------------------------------- [L3] tien cho phan bo
// Tien ngan hang da nhan nhung chua gan duoc vao don/cong no (webhook den khi don
// chua duyet, da hoan, hoac so tien lon hon remain). Ke toan xu ly tai day.
router.get('/unallocated-payments', requireScoped('finance.read'), async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status) : null;
    const s = resolveScope(req.user);
    res.setHeader('X-Scope-Depts', s.allDepts ? 'ALL' : s.depts.join(','));
    // FAIL-CLOSED: tien chua phan bo thuoc phong ban cua DON ma no se duoc gan vao.
    // Truoc day route doc TOAN BO bang cho moi vai co finance.read => ke toan
    // phong ban A thay so tien cua don phong ban B.
    if (!s.allDepts && (s.denied || !s.depts.length)) return ok(res, []);
    const cond = status ? ' AND u.status=?' : '';
    const tail = status ? [status] : [];
    if (s.allDepts) {
      return ok(res, await all(
        `SELECT u.* FROM unallocated_payments u WHERE 1=1${cond} ORDER BY u.id DESC LIMIT 200`, tail));
    }
    const ph = s.depts.map(() => '?').join(',');
    return ok(res, await all(
      `SELECT u.* FROM unallocated_payments u
         JOIN resource_dept d ON d.table_name='orders' AND d.record_id=u.order_id
        WHERE d.dept_code IN (${ph})${cond} ORDER BY u.id DESC LIMIT 200`,
      [...s.depts, ...tail]));
  } catch (e) { return fail(res, e); }
});

/**
 * Khoan tien chua phan bo khong co cot dept_code: phong ban duoc suy ra tu
 * DON dich (resource_dept). Neu don chua co dong scope (du lieu cu / tao truc
 * tiep tu webhook), dung fallback 'finance' — dung quy uoc DEPT_RULES cua bang
 * `transactions`/`unallocated_payments`. Khong bao gio bo qua kiem tra.
 */
async function assertUnallocatedScope(conn, user, row) {
  const db = conn && typeof conn.get === 'function' ? conn : require('../common/db');
  if (row && row.order_id) {
    const rd = await db.get('SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=? FOR SHARE', ['orders', row.order_id]);
    if (rd && rd.dept_code) return enforceDept(user, rd.dept_code, `orders#${row.order_id}`);
  }
  return enforceDept(user, 'finance', 'tien chua phan bo');
}

// Danh dau da hoan tien cho khach (ke toan thuc hien chuyen khoan).
router.post('/unallocated-payments/:id/mark-refunded', requireScoped('payments.write'), async (req, res) => {
  try {
    const reference = reqStr(req.body,'refund_ref',{max:128});
    const out = await tx(async (c) => {
      const { writeAudit } = require('../common/audit');
      const peek = await c.get('SELECT order_id FROM unallocated_payments WHERE id=?', [req.params.id]);
      // Updating matched_order_id acquires a foreign-key lock. Take the order
      // first so cancellation never waits on a held row that waits on it.
      if (peek?.order_id != null) await c.lock('SELECT id FROM orders WHERE id=?', [peek.order_id]);
      const u = await c.lock('SELECT * FROM unallocated_payments WHERE id=?', [req.params.id]);
      if (!u) throw new AppError('NOT_FOUND', 'Khong tim thay khoan tien cho phan bo', 404);
      if (u.order_id !== peek?.order_id) throw new AppError('CONFLICT', 'Khoản tiền vừa thay đổi đơn hàng.', 409);
      // IDOR: thanh toan duoc xu ly theo phong ban cua don lien quan.
      await assertUnallocatedScope(c, req.user, u);
      const debit = await c.lock('SELECT * FROM transactions WHERE bank_ref=?',[reference]);
      if (!debit) throw new AppError('CONFLICT','Thiếu giao dịch chi.',409);
      await assertBusinessScope(c,req.user,'transactions',debit.id);
      return financeService.runOperation(c, 'held-refund', operationKey(req, u.id), actorId(req.user),
        { held_id: u.id, refund_ref: reference, transaction_id: debit.id }, async () => {
        if (!['held', 'refund_queued'].includes(String(u.status))) {
          throw new AppError('VALIDATION', `Khong the hoan tien khoan dang o trang thai ${u.status}`, 400);
        }
        if (debit.status !== 'unmatched' || debit.matched_order_id != null ||
            !Number.isSafeInteger(Number(u.amount)) || Number(u.amount) <= 0 || Number(debit.amount) !== -Number(u.amount) ||
            !String(debit.content || '').split(/[\s,;]+/).includes(u.bank_ref))
          throw new AppError('CONFLICT','Cần giao dịch chi chưa ghép, đúng số tiền và có mã khoản gốc trong nội dung.',409);
        const matched = await c.run("UPDATE transactions SET status='matched',matched_order_id=? WHERE id=? AND status='unmatched'",[u.order_id,debit.id]);
        if (matched.changes !== 1) throw new AppError('CONFLICT', 'Giao dịch chi đã được sử dụng.', 409);
        await writeAudit(c,req.user.username,'update','transactions',debit.id,{status:'unmatched'},{status:'matched',refund_of:u.id});
        const up = await c.run(
          "UPDATE unallocated_payments SET status='refunded', note=? WHERE id=? AND status IN ('held','refund_queued')",
          [`Hoàn theo chứng từ ${reference} (${req.user.username})`, u.id]
        );
        if (Number(up?.changes || 0) !== 1) throw new AppError('CONFLICT', 'Khoan tien vua bi xu ly boi giao dich khac', 409);
        await writeAudit(c, req.user.username, 'update', 'unallocated_payments', u.id, { status: u.status }, { status: 'refunded', transaction_id:debit.id });
        return { id: u.id, status: 'refunded' };
      });
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// Gan tien cho don khac (vd khach chuyen nham ma don) — ghi payment that + audit.
router.post('/unallocated-payments/:id/allocate', requireScoped('payments.write'), async (req, res) => {
  try {
    const orderId = financeService.resourceId(req.body.order_id);
    const out = await tx(async (c) => {
      const order = await c.lock('SELECT * FROM orders WHERE id=?', [orderId]);
      await assertBusinessScope(c, req.user, 'orders', orderId);
      const { writeAudit } = require('../common/audit');
      const u = typeof c.lock === 'function'
        ? await c.lock('SELECT * FROM unallocated_payments WHERE id=?', [req.params.id])
        : await c.get('SELECT * FROM unallocated_payments WHERE id=?', [req.params.id]);
      if (!u) throw new AppError('NOT_FOUND', 'Khong tim thay khoan tien cho phan bo', 404);
      // IDOR: ca khoan tien NGUON lan don DICH deu phai thuoc scope nguoi goi.
      await assertUnallocatedScope(c, req.user, u);
      return financeService.runOperation(c, 'held-allocate', operationKey(req, u.id), actorId(req.user),
        { held_id: u.id, order_id: orderId }, async () => {
        if (String(u.status) !== 'held') throw new AppError('VALIDATION', 'Chi phan bo duoc khoan dang giu (held)', 400);
        const { allocated, excess, payment_id, payment_ids } = await financeService.allocateBankCredit(c, order, {
          bankRef: u.bank_ref, amount: Number(u.amount), method: u.method, actor: req.user.username,
          note: `Phan bo tay ${u.bank_ref}`, key: `manual-alloc-${u.id}`, held: true,
        });
        const status = excess ? 'refund_queued' : 'allocated';
        const up = await c.run(
          "UPDATE unallocated_payments SET status=?, amount=?, payment_id=?, allocated_at=CURRENT_TIMESTAMP WHERE id=? AND status='held' AND amount=?",
          [status, excess || allocated, payment_id, u.id, u.amount]
        );
        if (Number(up?.changes || 0) !== 1) throw new AppError('CONFLICT', 'Khoan tien vua bi xu ly boi giao dich khac', 409);
        await writeAudit(c, req.user.username, 'update', 'unallocated_payments', u.id,
          { status: 'held', amount:u.amount }, { status, order_id: orderId, payment_ids, allocated, refund_queued: excess });
        return { id: u.id, status, payment_id, payment_ids, allocated, refund_queued: excess };
      });
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

module.exports = router;
