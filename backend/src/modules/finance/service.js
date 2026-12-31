const { AppError } = require('../../common/errors');
const { writeAudit } = require('../../common/audit');
const { setBusinessScope, resolveResourceDept, assertBusinessScope } = require('../../common/scope');
const { todayVN, businessDayVN, insertedId, asNumericId } = require('../../common/db');
const { reqIntPos } = require('../../common/validate');

// NOTE: module nay so huu debts/payments/expenses/transactions/reminder_log/budgets.
// Cap nhat trang thai don goi qua salesService.setOrderPaid (khong UPDATE truc tiep bang cua sales).
//
// Phase 1 (P0-1): quy uoc moi cho signature:
//   - `created_by` = ID NGUOI (SO) -> cot BIGINT (created_by)
//   - `actor`      = USERNAME (TEXT) -> audit_log.actor
//   Mac dinh created_by = null (nghiep vu tu dong: cron/webhook/storefront).

function dbConn(conn, fallback) {
  // PHASE 1C (A9): khong bao gio tra module db thay cho connection khi caller
  // dang o trong tx. Neu conn hop le => dung conn. Con lai (doc ngoai tx)
  // moi dung fallback module db.
  if (conn && typeof conn.get === 'function' && typeof conn.query === 'function') return conn;
  return fallback;
}

// TX-03/GOV-01: moi thao tac ghi (payment, receivable, payable...) phai
// chay trong MOT transaction de (a) co row lock (FOR UPDATE) chong race
// so duoc cong no, va (b) audit ghi cung transaction (khong the tach).
async function withTx(fn, conn) {
  const db = require('../../common/db');
  if (conn && typeof conn.run === 'function') return fn(conn);
  return db.tx(fn);
}

// Call inside the financial transaction, after checking current access.
// Serialize even the absent-row case without committing an in-flight marker.
async function runOperation(c, operation, key, actor, request, perform) {
  if (actor == null || typeof key !== 'string' || !key.trim() || key.length > 256)
    throw new AppError('VALIDATION', 'Thiếu hoặc sai mã thao tác tài chính.', 400);
  const payload = JSON.stringify(request);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', ['finance:' + operation + ':' + key]);
  const prior = await c.get(`SELECT actor_id=? AND request=?::jsonb AS same, result
    FROM finance_operations WHERE operation=? AND operation_key=?`, [String(actor), payload, operation, key]);
  if (prior) {
    if (!prior.same) throw new AppError('CONFLICT', 'Mã thao tác đã dùng cho giao dịch khác.', 409);
    return { ...prior.result, deduped: true };
  }
  const result = await perform();
  await c.query(`INSERT INTO finance_operations(operation,operation_key,actor_id,request,result)
    VALUES(?,?,?,?::jsonb,?::jsonb)`, [operation, key, String(actor), payload, JSON.stringify(result)]);
  return result;
}

function resourceId(value, optional = false) {
  if (optional && (value == null || value === '')) return null;
  const id = asNumericId(value);
  if (id == null) throw new AppError('VALIDATION', 'Mã tham chiếu không hợp lệ.', 400);
  return id;
}

function acceptsCredit(order) {
  if (!order || ['paid','refunded'].includes(order.payment_status) ||
      ['paid','refunded','rejected','cancelled','draft','pending_approval'].includes(order.status)) return false;
  return order.fulfillment_status == null
    ? ['pending','approved','in_progress','done','partial'].includes(order.status)
    : ['approved','in_progress','delivered'].includes(order.fulfillment_status);
}

// The parent order serializes receipts and new receivables, including a
// payment against a different debt. Check both cached paid and the ledger.
async function orderBalance(c, order) {
  const ar = await c.get(`SELECT COALESCE(SUM(amount) FILTER (WHERE status<>'cancelled'),0) AS billed,
      COALESCE(SUM(paid),0) AS paid,
      COUNT(*) FILTER (WHERE customer_id IS DISTINCT FROM ? AND (status<>'cancelled' OR paid<>0)) AS wrong_customer,
      COUNT(*) FILTER (WHERE paid IS DISTINCT FROM
        (SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.debt_id=d.id)) AS wrong_balance
    FROM debts d WHERE order_id=? AND type='receivable'`, [order.customer_id, order.id]);
  const ledger = await c.get(`SELECT COALESCE(SUM(p.amount),0) AS paid,
      COUNT(*) FILTER (WHERE p.order_id IS DISTINCT FROM d.order_id OR d.customer_id IS DISTINCT FROM ?) AS mismatched,
      EXISTS (SELECT 1 FROM payments x LEFT JOIN debts y ON y.id=x.debt_id
        WHERE x.order_id=? AND y.order_id IS DISTINCT FROM x.order_id) AS invalid_link
    FROM payments p JOIN debts d ON d.id=p.debt_id
    WHERE (p.order_id=? OR d.order_id=?) AND d.type='receivable'`, [order.customer_id, order.id, order.id, order.id]);
  const paid = Number(ledger.paid);
  if (ledger.invalid_link || Number(ar.wrong_customer) || Number(ar.wrong_balance) || Number(ledger.mismatched) || !Number.isSafeInteger(paid) ||
      !Number.isSafeInteger(Number(ar.billed)) || Number(ar.billed) < 0 || Number(ar.billed) > Number(order.amount) ||
      !Number.isSafeInteger(Number(order.amount)) || paid < 0 || paid !== Number(ar.paid) || paid > Number(order.amount)) {
    throw new AppError('CONFLICT', 'Công nợ, khách hàng hoặc số tiền không khớp sổ đơn hàng.', 409);
  }
  return { billed: Number(ar.billed), paid, remaining: Number(order.amount) - paid };
}

async function createReceivable(conn, { customer_id, order_id = null, amount, due_date = null, created_by = null, actor = null, note = null }) {
  return withTx(async (c) => {
    customer_id = resourceId(customer_id);
    amount = reqIntPos({ amount }, 'amount');
    if (order_id != null) {
      order_id = resourceId(order_id);
      const order = await c.lock('SELECT * FROM orders WHERE id=?', [order_id]);
      if (!order) throw new AppError('NOT_FOUND', 'Không tìm thấy đơn hàng.', 404);
      if (!acceptsCredit(order) || customer_id !== asNumericId(order.customer_id)) {
        throw new AppError('VALIDATION', 'Đơn hàng đã đóng, chưa duyệt hoặc sai khách hàng.', 400);
      }
      const { billed, remaining } = await orderBalance(c, order);
      if (billed + amount > Number(order.amount) || amount > remaining) {
        throw new AppError('CONFLICT', 'Tổng phải thu vượt giá trị đơn hàng.', 409);
      }
    }
    const r = await c.run(
      'INSERT INTO debts(customer_id,order_id,type,amount,paid,due_date,status,note,created_by) VALUES(?,?,?,?,?,?,\'open\',?,?)',
      [customer_id, order_id, 'receivable', amount, 0, due_date || due7(), note, created_by]
    );
    const id = insertedId(r, 'debts');
    // Phase 3: cong no thuoc phong ban cua don (fallback finance).
    const debtDept = await resolveResourceDept(c, 'debts', { orderId: order_id });
    await setBusinessScope(c, 'debts', id, debtDept);
    await writeAudit(c, actor || 'system', 'create', 'debts', id, null, { customer_id, order_id, amount });
    return { id };
  }, conn);
}

async function createPayable(conn, { order_id = null, amount, due_date = null, created_by = null, actor = null, note = null, idempotency_key = null }) {
  return withTx(async (c) => {
    amount = reqIntPos({ amount }, 'amount');
    const request = { amount, order_id, due_date, created_by, note };
    const marker = idempotency_key ? `[${idempotency_key}]` : null;
    if (marker) {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', ['payable:' + marker]);
      const dup = await c.get("SELECT id, payable_request=?::jsonb AS same FROM debts WHERE type='payable' AND payable_key=?", [JSON.stringify(request), idempotency_key]);
      if (dup) {
        if (!dup.same)
          throw new AppError('CONFLICT', 'Khóa đã dùng cho khoản phải trả khác.', 409);
        return { id: dup.id, deduped: true };
      }
      if (!String(note ?? '').includes(marker)) note = [note, marker].filter(Boolean).join(' ');
      // Never attach a key to historical financial data inferred from free text.
      const legacy = await c.query("SELECT id,amount,order_id,created_by,due_date,note FROM debts WHERE type='payable' AND payable_key IS NULL AND strpos(note,?)>0 LIMIT 2", [marker]);
      if (legacy.length) {
        const [old] = legacy;
        if (legacy.length !== 1 || old.note !== note || old.amount !== amount ||
            old.order_id !== order_id || old.created_by !== created_by || (due_date && old.due_date !== due_date))
          throw new AppError('CONFLICT','Cần đối chiếu khoản phải trả cũ.',409);
        return { id: old.id, deduped: true };
      }
    }
    const r = await c.run(
      "INSERT INTO debts(customer_id,order_id,type,amount,paid,due_date,status,note,created_by,payable_key,payable_request) VALUES(NULL,?,'payable',?,0,?,'open',?,?,?,?::jsonb)",
      [order_id, amount, due_date ?? due7(), note, created_by, idempotency_key, marker ? JSON.stringify(request) : null]
    );
    const id = insertedId(r, 'debts');
    // Phase 3: payable thuoc phong ban finance.
    await setBusinessScope(c, 'debts', id, 'finance');
    await writeAudit(c, actor || 'system', 'create', 'debts', id, null, { order_id, amount });
    return { id };
  }, conn);
}

/**
 * PHASE 4 (A1): dua tien da nhan nhung chua phan bo cua don vao hang doi hoan.
 * Goi khi don bi tu choi/huy. Khong xoa ban ghi => con vet doi soat.
 */
async function queueUnallocatedRefund(conn, orderId, actor = 'system') {
  const db = require('../../common/db');
  const c = dbConn(conn, db);
  const rows = await c.query("SELECT * FROM unallocated_payments WHERE order_id=? AND status='held'", [orderId]);
  let n = 0;
  for (const u of rows) {
    const up = await c.run("UPDATE unallocated_payments SET status='refund_queued', note=? WHERE id=? AND status='held'",
      [`Hoan do don ${orderId} bi huy/tu choi`, u.id]);
    if (Number(up?.changes || 0) === 1) n++;
  }
  if (n) await writeAudit(c, actor || 'system', 'update', 'unallocated_payments', orderId, { status: 'held' }, { status: 'refund_queued', count: n });
  return { queued: n };
}

async function markDebtCancelled(conn, orderId, actor) {
  const db = require('../../common/db');
  const c = dbConn(conn, db);
  const rows = await c.query('SELECT * FROM debts WHERE order_id=? ORDER BY id', [orderId]);
  for (const d of rows) {
    // P1-9: khoa dong cong no truoc khi ghi (chong ghi de/lost-update).
    const cur = typeof c.lock === 'function'
      ? (await c.lock('SELECT * FROM debts WHERE id=?', [d.id])) || d
      : d;
    // PHASE 6 (A8): chi huy cong no PHAI THU con no (chua tra du), khong ghi
    // de cong no 'done' (da tra du) va khong dung toi cong no 'payable'.
    // Truoc day: moi debt cua don -> 'cancelled', ke ca da tra du va payable
    // => bao cao lech (ar loai cancelled nhung `thu` tu payments van tinh).
    if (String(cur.type) === 'payable') continue;
    if (['cancelled', 'done'].includes(String(cur.status))) continue;
    if (Number(cur.paid) >= Number(cur.amount)) continue;
    await c.run("UPDATE debts SET status='cancelled' WHERE id=? AND status NOT IN ('cancelled','done')", [d.id]);
    await writeAudit(c, actor || 'system', 'update', 'debts', d.id, { status: cur.status }, { status: 'cancelled' });
  }
}

function due7() {
  // Phase 0.5: cong 7 ngay theo gio VN (khong qua Date/UTC de tranh lech ngay).
  return businessDayVN(7);
}

function recordPayment(conn, input, user) {
  if (Number(input.amount) < 0) throw new AppError('VALIDATION','Khoản âm phải đi qua quy trình hoàn đơn.',400);
  return postPayment(conn,input,user);
}

async function reverseReceivable(conn, debt, order, actor, amount = Number(debt.paid), partialKey = null) {
  const paid = Number(debt.paid);
  if (!conn || !actor || debt.type !== 'receivable' || String(debt.order_id) !== String(order.id) || String(debt.customer_id) !== String(order.customer_id) ||
      !Number.isSafeInteger(paid) || !Number.isSafeInteger(amount) || amount <= 0 || amount > paid ||
      (amount < paid && !partialKey) || !['paid','partial'].includes(order.payment_status))
    throw new AppError('CONFLICT','Không thể đảo khoản thu này.',409);
  const net = await conn.get('SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE debt_id=? AND order_id=?',[debt.id,order.id]);
  if (Number(net.paid) !== paid) throw new AppError('CONFLICT','Số dư không khớp sổ thanh toán.',409);
  // Keep the original key reserved for closing the order, even when a
  // partial refund consumes the entire balance of one receivable.
  const legKey = 'refund-ledger-'+order.id+'-'+debt.id;
  return postPayment(conn,{debt_id:debt.id,order_id:order.id,amount:-amount,method:'cash',actor,
    note:'REFUND_LEDGER_ONLY '+order.code, idempotency_key:partialKey ? legKey+'-partial-'+partialKey : legKey});
}

function replayPayment(row, expected) {
  if (!row || Object.entries(expected).some(([key, value]) =>
    value == null ? row[key] != null : row[key] == null || String(row[key]) !== String(value))) {
    throw new AppError('CONFLICT', 'Idempotency-Key da dung cho giao dich khac (noi dung khong khop)', 409);
  }
  return { id: row.id, deduped: true };
}

async function postPayment(conn, { debt_id = null, expense_id = null, order_id = null, amount, method, actor = null, note = null, idempotency_key = null }, user) {
  return withTx(async (c) => {
  if ((debt_id && expense_id) || (!debt_id && !expense_id)) throw new AppError('VALIDATION', 'Payment phai gan dung 1 trong debt_id/expense_id', 400);
  debt_id = resourceId(debt_id, true);
  expense_id = resourceId(expense_id, true);
  order_id = resourceId(order_id, true);
  if (!debt_id && !expense_id) throw new AppError('VALIDATION', 'Thiếu mã khoản nợ hoặc chi phí.', 400);
  if (typeof amount === 'string' && !/^-?[0-9]+$/.test(amount)) throw new AppError('VALIDATION', 'Số tiền phải là số nguyên.', 400);
  if (!['number','string'].includes(typeof amount) || !Number.isSafeInteger(Number(amount)) || Number(amount) === 0) throw new AppError('VALIDATION', 'amount khac 0', 400);
  amount = Number(amount);
  if (expense_id && order_id != null) throw new AppError('VALIDATION', 'Chi phi khong gan don ban hang', 400);
  if (!['cash', 'bank', 'ewallet'].includes(method)) throw new AppError('VALIDATION', 'method khong hop le', 400);
    if (note != null && typeof note !== 'string') throw new AppError('VALIDATION', 'Ghi chú không hợp lệ.', 400);
    const expected = { debt_id, expense_id, order_id, amount, method, actor, note };
    if (debt_id) {
      // THU TU KHOA CO DINH: ORDER -> DEBT -> PAYMENT.
      // recordPayment duoc goi tu nhieu luong (webhook, release don, doi soat) ma
      // cac luong kia da giu khoa ORDER truoc. Neu o day khoa DEBT truoc roi
      // setOrderPaid khoa ORDER, hai luong nguoc nhau => deadlock that (ABBA).
      //
      // 1) Doc NHANH (khong khoa) de biet quan he THAT trong DB truoc khi xep hang.
      const peek = await c.get('SELECT id, order_id, type FROM debts WHERE id=?', [debt_id]);
      if (!peek) throw new AppError('NOT_FOUND', 'Khong tim thay cong no', 404);
      // debts.order_id la NGUON SU THAT: client khong duoc tu khai order khac.
      const debtOrderId = asNumericId(peek.order_id);
      const reqOrderId = order_id;
      if (reqOrderId != null && reqOrderId !== debtOrderId) {
        // Gồm cả trường hợp debt không thuộc đơn nào mà client gắn vào một order.
        throw new AppError('VALIDATION',
          `order_id ${reqOrderId} khong khop cong no ${debt_id} (thuoc don ${debtOrderId == null ? 'khong co' : debtOrderId})`, 400);
      }
      // 2) Khoa ORDER theo order_id lay TU DEBT (khong lay tu client).
      const order = debtOrderId == null ? null : await c.lock('SELECT * FROM orders WHERE id=?', [debtOrderId]);
      // 3) Khoa DEBT bang FOR UPDATE.
      // TX-03: hai payment song song cung 1 debt phai cho nhau -> khong lost-update.
      const d = await lockDebt(c, debt_id);
      if (!d) throw new AppError('NOT_FOUND', 'Khong tim thay cong no', 404);
      // 4) DOC LAI va xac nhan quan he khong doi trong luc cho khoa.
      const authOrderId = asNumericId(d.order_id);
      if ((d.order_id != null && authOrderId == null) || authOrderId !== debtOrderId || d.type !== peek.type) {
        throw new AppError('CONFLICT', 'Cong no vua doi quan he don hang — thu lai', 409);
      }
      if (user && authOrderId != null) await assertBusinessScope(c, user, 'orders', authOrderId);
      expected.order_id = authOrderId;
      // 5) Idempotency theo TOAN BO ngu canh nghiep vu (khong chi key).
      // Cung key nhung khac debt/order/amount/method => CONFLICT, khong dedupe.
      if (idempotency_key) {
        const ex = await c.get('SELECT * FROM payments WHERE idempotency_key=?', [idempotency_key]);
        if (ex) return replayPayment(ex, expected);
      }
      // PHASE 6 (A8): khong thu tien tren cong no da huy; cong no da tra du
      // chi nhan duoc buct hoan tien (amount am). Truoc day thu duoc ca 2.
      if (amount > 0 && d.type === 'receivable' && authOrderId != null) {
        if (!acceptsCredit(order) || String(order.customer_id) !== String(d.customer_id)) {
          throw new AppError('VALIDATION', 'Đơn hàng không thể nhận thanh toán hoặc sai khách hàng.', 400);
        }
        const { remaining } = await orderBalance(c, order);
        if (amount > remaining) throw new AppError('VALIDATION', 'Vượt số tiền còn phải thu của đơn.', 400);
      }
      if (String(d.status) === 'cancelled') {
        throw new AppError('VALIDATION', 'Cong no da huy — khong thu tien', 400);
      }
      if (String(d.status) === 'done' && Number(amount) > 0) {
        throw new AppError('VALIDATION', 'Cong no da tra du — khong thu them', 400);
      }
      if (d.type !== 'receivable' || authOrderId == null || amount < 0) await checkBalance(c, d, false);
      const newPaid = Number(d.paid) + amount;
      if (!Number.isSafeInteger(newPaid) || !Number.isSafeInteger(Number(d.amount)) || newPaid < 0 || newPaid > Number(d.amount)) throw new AppError('VALIDATION', `Vuot remain (remain=${Number(d.amount) - Number(d.paid)})`, 400);
      // PHASE 1C (C1): insert idempotent 1 cau lenh — khong mau "INSERT roi bat UNIQUE roi SELECT".
      const ins = await c.insertIdempotent('payments',
        { debt_id, order_id: authOrderId, amount, method, actor, note, idempotency_key },
        'idempotency_key');
      if (ins.deduped) {
        // Cung key nhung noi dung khac (bi chen giua 2 request): khong duoc coi la
        // dedupe thanh cong, va khong duoc cham vao cong no.
        const row = ins.row || await c.get('SELECT * FROM payments WHERE idempotency_key=?', [idempotency_key]);
        return replayPayment(row, expected);
      }
      const pid = insertedId({ lastInsertRowid: ins.id }, 'payments');
    // Phase 3: payment thuoc phong ban finance.
    await setBusinessScope(c, 'payments', pid, 'finance');
    // PHASE 6 (A8): trang thai phai MO LAI khi hoan tien.
    // Truoc day: status chi doi khi newPaid >= amount => cong no 'done' hoan 1
    // phan van la 'done'; cong no 'cancelled' thu tien van 'cancelled'.
    let status;
    if (newPaid >= Number(d.amount)) status = 'done';
    // [L14] Tra mot phan ma da qua han => GIU 'overdue' (khong ha ve 'open').
    else if (d.due_date && String(d.due_date).slice(0, 10) < todayVN()) status = 'overdue';
    else if (String(d.status) === 'overdue') status = 'overdue';
    else status = 'open';
    // TX-03: UPDATE co dieu kien (WHERE paid=? cu) -> neu row dang bi doi
    // boi giao dich khac thi changes=0 va ta rollback thay vi ghi de.
    const up = await c.run('UPDATE debts SET paid=?, status=? WHERE id=? AND paid=?', [newPaid, status, debt_id, Number(d.paid)]);
    if (Number(up?.changes || 0) === 0) throw new AppError('CONFLICT', 'Cong no vua bi cap nhat boi giao dich khac — thu lai', 409);
    await writeAudit(c, actor || 'system', 'create', 'payments', pid, null, { debt_id, amount, method });
    await writeAudit(c, actor || 'system', 'update', 'debts', debt_id, { paid: d.paid }, { paid: newPaid });
    // PHASE 1 (Gate 1): khong nuot loi day trang thai don — loi => rollback toan bo.
    // CHI cong no PHAI THU (receivable) cua don ban hang moi duoc day trang thai
    // thanh toan cua don. Cong no PHAI TRA (payable) cua nha cung cap khong duoc
    // lam don khach hang chuyen sang paid.
    if (amount > 0 && String(d.type) === 'receivable' && authOrderId != null) {
      const salesService = require('../sales/service');
      await salesService.setOrderPaid(c, authOrderId, actor);
    }
    return { id: pid };
  }
  // expense leg
  const e = await lockExpense(c, expense_id);
  if (!e) throw new AppError('NOT_FOUND', 'Khong tim thay chi phi', 404);
  if (amount < 0) throw new AppError('VALIDATION', 'Chi phi khong hoan tien am', 400);
  if (idempotency_key) {
    const prior = await c.get('SELECT * FROM payments WHERE idempotency_key=?', [idempotency_key]);
    if (prior) return replayPayment(prior, expected);
  }
  constGateExpense(await c.get('SELECT status FROM approvals WHERE ref_type=\'expense\' AND ref_id=? ORDER BY id DESC LIMIT 1 FOR SHARE', [expense_id]), e);
  await checkBalance(c, e, true);
  const newPaid = Number(e.paid) + amount;
  if (!Number.isSafeInteger(newPaid) || !Number.isSafeInteger(Number(e.amount)) || newPaid > Number(e.amount)) throw new AppError('VALIDATION', 'Vuot tong chi phi', 400);
  // PHASE 1C (C1): insert idempotent 1 cau lenh cho expense leg.
  const insE = await c.insertIdempotent('payments',
    { expense_id, amount, method, actor, note, idempotency_key },
    'idempotency_key');
  if (insE.deduped) {
    // Cung key nhung khac expense/amount/method => CONFLICT, khong dedupe.
    const row = insE.row || await c.get('SELECT * FROM payments WHERE idempotency_key=?', [idempotency_key]);
    return replayPayment(row, expected);
  }
  const pid = insertedId({ lastInsertRowid: insE.id }, 'payments');
  await setBusinessScope(c, 'payments', pid, 'finance');
  const up = await c.run("UPDATE expenses SET paid=?, status=? WHERE id=? AND paid=?", [newPaid, newPaid >= Number(e.amount) ? 'done' : 'open', expense_id, Number(e.paid)]);
  if (Number(up?.changes || 0) === 0) throw new AppError('CONFLICT', 'Chi phi vua bi cap nhat boi giao dich khac — thu lai', 409);
  await writeAudit(c, actor || 'system', 'create', 'payments', pid, null, { expense_id, amount, method });
  return { id: pid };
  }, conn);
}

// TX-03: khoa dong cong no / chi phi de chong lost-update.
async function lockDebt(c, debtId) {
  if (typeof c.lock === 'function') {
    const row = await c.lock('SELECT * FROM debts WHERE id=?', [debtId]);
    if (row) return row;
  }
  return c.get('SELECT * FROM debts WHERE id=?', [debtId]);
}
async function lockExpense(c, expenseId) {
  if (typeof c.lock === 'function') {
    const row = await c.lock('SELECT * FROM expenses WHERE id=?', [expenseId]);
    if (row) return row;
  }
  return c.get('SELECT * FROM expenses WHERE id=?', [expenseId]);
}

async function checkBalance(c, row, expense) {
  debtRemaining(row);
  const net = expense
    ? await c.get('SELECT COALESCE(SUM(amount),0) AS paid, COUNT(order_id) AS invalid FROM payments WHERE expense_id=?', [row.id])
    : await c.get(`SELECT COALESCE(SUM(amount),0) AS paid,
        COUNT(*) FILTER (WHERE order_id IS DISTINCT FROM ?::bigint) AS invalid FROM payments WHERE debt_id=?`,
      [row.order_id, row.id]);
  if (Number(net.invalid) || String(net.paid) !== String(row.paid))
    throw new AppError('CONFLICT', 'Số dư không khớp sổ thanh toán.', 409);
}

function constGateExpense(appr, e) {
  if (appr?.status !== 'approved' || ['rejected','cancelled'].includes(e.status)) throw new AppError('APPROVAL_REQUIRED', 'Chi phi chua duyet (can approval approved)', 403);
}

// All bank flows call this in the same transaction as the payment. The source
// amount is immutable. Only a locked held remainder may add another allocation.
async function linkBankCredit(c, { bankRef, amount, payments, actor, content = null, held = false }) {
  if (content) {
    const inserted = await c.insertIdempotent('transactions', {
      trans_date: todayVN(), amount, content, bank_ref: bankRef, matched_order_id: null, status: 'unmatched',
    }, 'bank_ref');
    if (!inserted.deduped) {
      await setBusinessScope(c, 'transactions', inserted.id, 'finance');
      await writeAudit(c, actor || 'system', 'create', 'transactions', inserted.id, null, { bank_ref: bankRef, amount, status: 'unmatched' });
    }
  }
  const t = await c.lock('SELECT * FROM transactions WHERE bank_ref=?', [bankRef]);
  if (!t || !Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(Number(t.amount))) {
    throw new AppError('CONFLICT', 'Thiếu giao dịch nguồn hoặc số tiền không hợp lệ.', 409);
  }
  const prior = await c.get(`SELECT COALESCE(SUM(p.amount),0) AS allocated FROM bank_payment_allocations b
    JOIN payments p ON p.id=b.payment_id WHERE b.bank_ref=?`, [bankRef]);
  const allocated = Number(prior.allocated);
  if (!Number.isSafeInteger(allocated) || allocated < 0 || Number(t.amount) !== allocated + amount ||
      (allocated > 0 ? !held || t.status !== 'matched' : t.status !== 'unmatched' || t.matched_order_id != null) ||
      (!held && await c.get('SELECT id FROM unallocated_payments WHERE bank_ref=?', [bankRef]))) {
    throw new AppError('CONFLICT', 'Giao dịch đã được xử lý hoặc không khớp số dư.', 409);
  }
  if (!payments.length) return;
  let applied = 0;
  for (const p of payments) {
    applied += p.amount;
    if (p.deduped || !Number.isSafeInteger(p.amount) || p.amount <= 0 || applied > amount) {
      throw new AppError('CONFLICT', 'Khoản thu đã ghi sổ hoặc vượt giao dịch nguồn.', 409);
    }
    await c.run('INSERT INTO bank_payment_allocations(bank_ref,payment_id) VALUES(?,?)', [bankRef, p.id]);
  }
  // Keep the original match when applying the surplus to a second order.
  await c.run("UPDATE transactions SET status='matched', matched_order_id=COALESCE(matched_order_id,?) WHERE id=?",
    [payments[0].order_id, t.id]);
  await writeAudit(c, actor || 'system', 'update', 'transactions', t.id,
    { status: t.status, matched_order_id: t.matched_order_id },
    { status: 'matched', allocated: applied, payment_ids: payments.map((p) => p.id), order_id: payments[0].order_id });
}

// Caller holds the order lock. Split the receipt deterministically across
// open AR, with both the debt balance and the order balance as upper bounds.
async function allocateBankCredit(c, order, { bankRef, amount, method, actor, note, key, content, held = false, exact = false }) {
  if (!order) throw new AppError('NOT_FOUND', 'Không tìm thấy đơn hàng.', 404);
  const payments = [];
  let allocated = 0;
  if (acceptsCredit(order)) {
    const debts = await c.query(`SELECT * FROM debts WHERE order_id=? AND type='receivable'
      AND status IN ('open','overdue') AND paid < amount ORDER BY id FOR UPDATE`, [order.id]);
    const { remaining } = await orderBalance(c, order);
    for (const debt of debts) {
      const value = Math.min(amount, remaining) - allocated;
      if (value <= 0) break;
      const part = Math.min(value, Number(debt.amount) - Number(debt.paid));
      const payment = await recordPayment(c, { debt_id: debt.id, order_id: order.id, amount: part, method, actor, note,
        idempotency_key: payments.length ? `split-${debt.id}-${key}` : key });
      payments.push({ ...payment, amount: part, order_id: order.id });
      allocated += part;
    }
  }
  if ((exact && allocated !== amount) || (held && !allocated)) {
    throw new AppError('VALIDATION', 'Đơn đích không đủ dư nợ để phân bổ.', 400);
  }
  await linkBankCredit(c, { bankRef, amount, payments, actor, content, held });
  return { allocated, excess: amount - allocated, payment_id: payments[0]?.id ?? null, payment_ids: payments.map((p) => p.id) };
}

// Codes consist of letters, digits, hyphens and underscores. Match the entire
// identifier, preserving separators that distinguish e.g. DH-10 from DH-10-A.
function codeTokens(content) {
  return new Set(String(content || '').toUpperCase().match(/[\p{L}\p{N}_-]+/gu) || []);
}

function debtRemaining(debt) {
  const amount = Number(debt.amount);
  const paid = Number(debt.paid);
  if (debt.paid == null || !Number.isSafeInteger(amount) || !Number.isSafeInteger(paid) ||
      amount <= 0 || paid < 0 || paid > amount) {
    throw new AppError('CONFLICT', 'Số dư công nợ không hợp lệ hoặc vượt giới hạn số nguyên an toàn.', 409);
  }
  return amount - paid;
}

function scoreTx(txRow, debt, orderCode, custCode, tokens = codeTokens(txRow.content)) {
  let s = 0;
  for (const token of tokens) {
    if (/^(?:DHW?|SO)(?:[-_]|\d)/.test(token) && token !== orderCode?.toUpperCase()) return 0;
    if (/^KHW?(?:[-_]|\d)/.test(token) && token !== custCode?.toUpperCase()) return 0;
  }
  if (orderCode && tokens.has(orderCode.toUpperCase())) s += 60;
  if (custCode && tokens.has(custCode.toUpperCase())) s += 40;
  const remain = debtRemaining(debt);
  const diff = Math.abs(Number(txRow.amount) - remain);
  if (diff === 0) s += 40;
  else if (diff < Math.abs(remain) * 0.01) s += 20;
  const dd = Math.abs(new Date(txRow.trans_date) - new Date(debt.created_at || txRow.trans_date)) / 86400000;
  const d2 = isNaN(dd) ? 99 : dd;
  if (d2 <= 3) s += 10;
  else if (d2 <= 7) s += 5;
  return s;
}

async function runReconciliation(conn, options = {}, user = null) {
  if (!conn) return withTx(c => runReconciliation(c, options, user));
  const afterId = [null, undefined, 0, '0', ''].includes(options.afterId) ? 0 : resourceId(options.afterId);
  const limit = Math.min(200, reqIntPos(options, 'limit', { optional:true }) ??
    reqIntPos({ limit: process.env.RECONCILE_BATCH_SIZE ?? 100 }, 'limit'));
  const db = require('../../common/db');
  const c = dbConn(conn, db);
  const scope = require('../../common/scope');
  const read = (table, sql, args) => user ? scope.scopedList(c,user,table,sql,args) : c.query(sql,args);
  const txs = await read('transactions', `SELECT t.id,t.bank_ref,t.amount,t.trans_date,
      CASE WHEN length(t.content)<=2048 THEN t.content END AS content
    FROM transactions t WHERE t.status='unmatched' AND t.id>?
    AND NOT EXISTS (SELECT 1 FROM unallocated_payments u WHERE u.bank_ref=t.bank_ref)
    ORDER BY t.id LIMIT ?`, [afterId, limit+1]);
  let complete = txs.length <= limit;
  if (!complete) txs.pop();
  if (!txs.length) return { matched:0,total:0,details:[],unmatched:[],unresolved:0,complete:true,partial:false,next:null };
  // Never match from a truncated set. Reduce the page, or send one oversized
  // reference for manual review so following credits can still make progress.
  let debts;
  for (;;) {
    const tokens = [...new Set(txs.flatMap(t => [...codeTokens(t.content)]))];
    debts = tokens.length ? await read('debts', `SELECT d.id,d.amount,d.paid,d.order_id,d.customer_id,d.created_at,
      o.code AS order_code, cu.code AS cust_code
    FROM debts d LEFT JOIN orders o ON o.id=d.order_id LEFT JOIN customers cu ON cu.id=d.customer_id
    WHERE d.type='receivable' AND d.status IN ('open','overdue')
      AND (UPPER(o.code)=ANY(?::text[]) OR UPPER(cu.code)=ANY(?::text[])) ORDER BY d.id LIMIT 2001`, [tokens, tokens]) : [];
    if (debts.length <= 2000 || txs.length === 1) break;
    txs.length = Math.ceil(txs.length / 2);
    complete = false;
  }
  const byCode = new Map();
  for (const d of debts) for (const code of [d.order_code, d.cust_code]) {
    if (!code) continue;
    const key = code.toUpperCase();
    if (!byCode.has(key)) byCode.set(key, []);
    byCode.get(key).push(d);
  }
  let matched = 0;
  const details = [];
  const unmatched = [];
  for (const t of txs) {
    // PHASE 1 (A9): moi giao dich 1 savepoint + try/catch rieng — loi 1 giao dich
    // danh dau unmatched + ly do, khong sap ca lan chay.
    try {
      const step = async (sp) => {
        if (!t.bank_ref || !Number.isSafeInteger(Number(t.amount)) || Number(t.amount) <= 0) {
          unmatched.push({ bank_ref: t.bank_ref, reason: 'invalid-credit' });
          return;
        }
        const tokens = codeTokens(t.content);
        const pool = [...new Set([...tokens].flatMap(code => byCode.get(code) ?? []))];
        const namedOrders = new Set(pool.filter((d) => tokens.has(d.order_code?.toUpperCase())).map((d) => d.order_id));
        const namedCustomers = new Set(pool.filter((d) => tokens.has(d.cust_code?.toUpperCase())).map((d) => d.customer_id));
        const candidates = pool.filter((d) => Number(d.paid) < Number(d.amount) &&
          (!namedOrders.size || namedOrders.has(d.order_id)) &&
          (!namedCustomers.size || namedCustomers.has(d.customer_id)) &&
          (scoreTx(t, d, d.order_code, d.cust_code, tokens) >= 80 ||
           (namedOrders.size === 1 && Number(t.amount) < debtRemaining(d) &&
            scoreTx(t, d, d.order_code, d.cust_code, tokens) >= 60)));
        if (debts.length > 2000 || namedOrders.size > 1 || namedCustomers.size > 1 || candidates.length !== 1) {
          unmatched.push({ bank_ref: t.bank_ref, reason: candidates.length === 0 ? 'low-score' : 'tie' });
          return;
        }
        const [best] = candidates;
        if (user) {
          await scope.assertBusinessScope(sp,user,'transactions',t.id);
          await scope.assertBusinessScope(sp,user,'debts',best.id);
          if (best.order_id) await scope.assertBusinessScope(sp,user,'orders',best.order_id);
          if (best.customer_id) await scope.assertBusinessScope(sp,user,'customers',best.customer_id);
        }
        const bestScore = scoreTx(t, best, best.order_code, best.cust_code, tokens);
        const pay = await recordPayment(sp, { debt_id: best.id, order_id: best.order_id, amount: Number(t.amount), method: 'bank', actor: 'reconcile', note: `Auto-match ${t.bank_ref}`, idempotency_key: `recon-${t.bank_ref}` });
        await linkBankCredit(sp, { bankRef: t.bank_ref, amount: Number(t.amount), actor: 'reconcile',
          payments: [{ ...pay, order_id: best.order_id, amount: Number(t.amount) }] });
        // Cap nhat paid trong bo nho de giao dich tiep theo khong khop qua remain.
        best.paid = Number(best.paid) + Number(t.amount);
        matched++;
        details.push({ bank_ref: t.bank_ref, debt_id: best.id, score: bestScore,
          payment_status: best.paid === Number(best.amount) ? 'paid' : 'partial' });
      };
      if (typeof c.savepoint === 'function') await c.savepoint(step);
      else await db.tx(step);
    } catch (oneErr) {
      if (!(oneErr instanceof AppError) || ![400,409,422].includes(oneErr.status)) throw oneErr;
      unmatched.push({ bank_ref: t.bank_ref, reason: oneErr.code });
    }
  }
  // The cursor describes this scan only. An earlier id can still commit later.
  return { matched, total: txs.length, details, unmatched, complete, partial: !complete,
    unresolved: unmatched.length, next: complete ? null : txs.at(-1).id };
}

/**
 * Phan loai cong no theo tuoi no (aging).
 *
 * PHASE 6 (A10) fix:
 *   - `cancelled` KHONG con bi coi la `overdue` (da huy thi khong con doi tien).
 *   - Bo nhanh else chet (`bucket = due_date < today ? 'overdue' : bucket`
 *     nam TRONG if cung dieu kien => nhanh else khong bao gio chay).
 *   - Co aging bucket 30/60/90 ngay qua han.
 */
function classifyDebts(rows, today = todayVN()) {
  return rows.map((d) => {
    const remain = debtRemaining(d);
    const st = String(d.status || '');
    let bucket;
    if (st === 'cancelled') bucket = 'cancelled';
    else if (remain <= 0 || st === 'done') bucket = 'paid';
    else if (!d.due_date || String(d.due_date).slice(0, 10) >= today) bucket = 'current';
    else {
      const days = Math.floor(
        (new Date(String(today).slice(0, 10)) - new Date(String(d.due_date).slice(0, 10))) / 86400000
      );
      const n = Number.isFinite(days) ? days : 0;
      if (n > 90) bucket = 'overdue_90';
      else if (n > 60) bucket = 'overdue_60';
      else if (n > 30) bucket = 'overdue_30';
      else bucket = 'overdue';
    }
    return { ...d, remain, bucket };
  });
}

// [L13] Khach chi biet MA DON (orders.code), khong biet id noi bo. Dung "đ".
function buildReminderMessage(debt, customerName, orderCode = null) {
  const remain = debtRemaining(debt);
  const ref = orderCode || debt.order_code || (debt.order_id ? `#${debt.order_id}` : '');
  return `[Nhac no] Kinh gui ${customerName || 'Quy khach'}, don ${ref} con lai ${remain.toLocaleString('vi-VN')}đ, han ${debt.due_date || 'sap toi'}. Vui long thanh toan. LH CSKH.`;
}

function remindDebt(conn, debtId, actor) {
  return withTx((c) => logReminder(c, debtId, actor, todayVN()), conn);
}

async function logReminder(c, debtId, actor, today, overdueOnly = false) {
  const d = await lockDebt(c, debtId);
  if (!d) throw new AppError('NOT_FOUND', 'Khong tim thay cong no', 404);
  if (d.type !== 'receivable' || !d.customer_id || !['open','overdue'].includes(d.status) ||
      !(Number(d.amount) > Number(d.paid)) || (overdueOnly && (!d.due_date || d.due_date >= today))) {
    throw new AppError('VALIDATION', 'Chỉ nhắc công nợ phải thu còn dư và đúng hạn nhắc.', 400);
  }
  const cust = d.customer_id ? await c.get('SELECT * FROM customers WHERE id=?', [d.customer_id]) : null;
  // [L13] Lay ma don de khach doi chieu duoc.
  const ord = d.order_id ? await c.get('SELECT code, customer_id, status, payment_status, fulfillment_status FROM orders WHERE id=?', [d.order_id]) : null;
  if (d.order_id && (!acceptsCredit(ord) || String(ord.customer_id) !== String(d.customer_id))) {
    throw new AppError('VALIDATION', 'Đơn hàng không thể nhận thanh toán hoặc sai khách hàng.', 400);
  }
  const msg = buildReminderMessage(d, cust?.name, ord?.code || null);
  const result = await c.run('INSERT INTO reminder_log(debt_id,sent_date,channel,message) VALUES(?,?,?,?) ON CONFLICT(debt_id,sent_date) DO NOTHING', [debtId, today, 'inapp', msg]);
  if (!result.changes) throw new AppError('VALIDATION', 'Hom nay da nhac khoan nay (1 tin/ngay)', 400);
  const logId = insertedId(result, 'reminder_log');
  const scope = await c.get("SELECT dept_code, owner_employee_id FROM resource_dept WHERE table_name='debts' AND record_id=?", [debtId]);
  if (scope) await setBusinessScope(c, 'reminder_log', logId, scope.dept_code, scope.owner_employee_id);
  await writeAudit(c, actor || 'system', 'create', 'reminder_log', logId, null, { debt_id: debtId, sent_date: today });
  return { log_id: logId, debt_id: debtId, sent_date: today, message: msg };
}

async function remindAll(conn, actor, user = null, { overdueOnly = false, afterId = null } = {}) {
  if (!conn) return withTx((c) => remindAll(c, actor, user, { overdueOnly, afterId }));
  const c = conn;
  const today = todayVN();
  // PHAM VI: khi nguoi dung bam "Nhac tat ca", chi nhac no thuoc scope cua ho.
  // Truoc day chay toan cong ty => ke toan phong ban A gui nhac no cho KH cua
  // phong ban B (guier sai nguoi + lo thong tin). Cron/scheduler goi khong co
  // `user` => van toan he thong (hanh vi chu dong cua he thong).
  const base = "SELECT d.id FROM debts d WHERE d.type='receivable' AND d.status IN ('open','overdue') AND d.paid < d.amount"
    + (overdueOnly ? ' AND d.due_date < ?' : '')
    + (afterId == null ? ' ORDER BY d.id' : ` AND d.id > ? AND NOT EXISTS
       (SELECT 1 FROM reminder_log l WHERE l.debt_id=d.id AND l.sent_date=?) ORDER BY d.id LIMIT 100`);
  const params = overdueOnly ? [today] : [];
  if (afterId != null) params.push(afterId, today);
  const rows = user
    ? await require('../../common/scope').scopedList(c, user, 'debts', base, params)
    : await c.query(base, params);
  const logIds = [];
  const errors = [];
  for (const d of rows) {
    // PHASE 1 (A9/C1): moi cong no 1 savepoint — loi 1 no khong sap ca lan chay.
    try {
      const send = (sp) => logReminder(sp, d.id, actor, today, overdueOnly);
      const result = typeof c.savepoint === 'function' ? await c.savepoint(send) : await send(c);
      logIds.push(result.log_id);
    } catch (remindErr) {
      if (typeof c.savepoint !== 'function') throw remindErr;
      errors.push({ debt_id: d.id, reason: String((remindErr && remindErr.code) || (remindErr && remindErr.message) || remindErr).slice(0, 120) });
      try { require('../../common/logger').warn('remindAll skip debt', { debt_id: d.id, msg: String((remindErr && remindErr.message) || remindErr).slice(0, 200) }); } catch (logErr) { void logErr; }
    }
  }
  return { sent: logIds.length, skipped: errors.length, total: rows.length, errors, log_ids: logIds, sent_date: today,
    ...(afterId == null ? {} : { next: rows.length === 100 ? rows.at(-1).id : null }) };
}

async function markOverdue(conn) {
  const db = require('../../common/db');
  const c = dbConn(conn, db);
  const today = todayVN();
  const r = await c.run("UPDATE debts SET status='overdue' WHERE type='receivable' AND status='open' AND due_date IS NOT NULL AND due_date < ? AND paid < amount", [today]);
  return { changes: r.changes || 0 };
}

async function financeKpis(conn, user = null) {
  const db = require('../../common/db');
  const c = dbConn(conn, db);
  const scope = require('../../common/scope');
  // PHAM VI: KPI tai chinh cung phai theo phong ban cua nguoi xem. Truoc day
  // route chi co requirePerm('finance.read') => ke toan phong ban A doc AR /
  // doanh thu / thu chi cua TOAN CONG TY.
  const arRows = user
    ? await scope.scopedList(c, user, 'debts', "SELECT d.* FROM debts d WHERE d.type='receivable' AND d.status IN ('open','overdue')")
    : await c.query("SELECT * FROM debts WHERE type='receivable' AND status IN ('open','overdue')");
  // P0-05 (sua loi quyet dinh): truoc day chi co MOT so `ar` = tong phai thu, va
  // noi khac dung `ar > 0` de ket luan "co no qua han" => SAI: mot khoan chua den
  // han cung lam ar > 0. Nay tach ro theo due_date (classifyDebts, cung dinh nghia
  // voi man hinh cong no):
  //   ar_total    — tong con phai thu (moi khoan con mo)
  //   ar_overdue  — THUC SU qua han (due_date < hom nay)
  //   ar_due_soon — den han trong 7 ngay toi (can nhac truoc, chua xau)
  //   ar_not_due  — chua den han
  // `ar` giu lai = ar_total de khong pha vo API/UI da dung.
  const today = todayVN();
  const classified = classifyDebts(arRows, today);
  const soonDays = Number(process.env.AR_DUE_SOON_DAYS || 7);
  let arTotal = 0, arOverdue = 0, arDueSoon = 0, arNotDue = 0, arOverdueCount = 0;
  for (const d of classified) {
    if (d.bucket === 'paid' || d.bucket === 'cancelled') continue;
    const remain = Number(d.remain) || 0;
    if (remain <= 0) continue;
    arTotal += remain;
    if (!Number.isSafeInteger(arTotal)) throw new AppError('CONFLICT', 'Tổng phải thu vượt giới hạn số nguyên an toàn.', 409);
    if (String(d.bucket).startsWith('overdue')) { arOverdue += remain; arOverdueCount += 1; continue; }
    const due = d.due_date ? String(d.due_date).slice(0, 10) : null;
    const daysLeft = due ? Math.floor((new Date(due) - new Date(String(today).slice(0, 10))) / 86400000) : null;
    if (daysLeft != null && daysLeft <= soonDays) arDueSoon += remain;
    else arNotDue += remain; // khong co due_date => khong the coi la qua han
  }
  // PHASE 4 (A10): doanh thu chi tinh don DA DUYET.
  const revenue = await require('../sales/service').revenue30d(c, user);
  const rev30 = revenue.netRevenue30d;
  // DSO = AR / (doanh thu 30 ngay / 30). Khong co doanh thu => KHONG BIET
  // (null), khong duoc tra 0 (0 ngay doc nhu "thu tien sieu tot").
  const dso = rev30 > 0 ? arTotal / (rev30 / 30) : null;
  const [{ grossReceipts, refunds, chi, thu } = { grossReceipts: 0, refunds: 0, chi: 0, thu: 0 }] = await paymentTotals(c, user, false);
  return {
    ar: arTotal, ar_total: arTotal, ar_overdue: arOverdue, ar_overdue_count: arOverdueCount,
    ar_due_soon: arDueSoon, ar_not_due: arNotDue,
    dso: dso == null ? null : Math.round(dso * 10) / 10,
    ...revenue, thu, grossReceipts, refunds, chi,
  };
}

async function paymentTotals(c, user, daily) {
  const sql = `SELECT ${daily ? "(p.paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d," : ''}
    COALESCE(SUM(CASE WHEN d.type='receivable' AND p.amount>0 THEN p.amount ELSE 0 END),0) AS "grossReceipts",
    COALESCE(SUM(CASE WHEN d.type='receivable' AND p.amount<0 THEN -p.amount ELSE 0 END),0) AS refunds,
    COALESCE(SUM(CASE WHEN p.expense_id IS NOT NULL OR d.type='payable' THEN p.amount ELSE 0 END),0) AS chi
    FROM payments p LEFT JOIN debts d ON d.id=p.debt_id
    ${daily ? 'GROUP BY 1 ORDER BY 1 DESC LIMIT 30' : ''}`;
  const rows = user ? await require('../../common/scope').scopedList(c, user, 'payments', sql) : await c.query(sql);
  return rows.map(row => {
    const { grossReceipts, refunds, chi } = row;
    if (![grossReceipts, refunds, chi].every(Number.isSafeInteger))
      throw new AppError('CONFLICT', 'Tổng dòng tiền vượt giới hạn số nguyên an toàn.', 409);
    return { ...row, thu: grossReceipts - refunds };
  });
}

async function cashflow(conn, user = null) {
  return paymentTotals(dbConn(conn, require('../../common/db')), user, true);
}

module.exports = {
  runOperation, resourceId,
  orderBalance, reverseReceivable, createReceivable, createPayable, markDebtCancelled, queueUnallocatedRefund,
  recordPayment, allocateBankCredit, scoreTx, runReconciliation, classifyDebts, buildReminderMessage,
  remindDebt, remindAll, markOverdue, financeKpis, cashflow,
};
