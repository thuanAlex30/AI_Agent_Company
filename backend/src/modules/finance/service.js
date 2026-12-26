const { AppError } = require('../../common/errors');
const { writeAudit } = require('../../common/audit');
const { setBusinessScope, resolveResourceDept } = require('../../common/scope');
const { norm, todayVN, sinceVN, businessDayVN, insertedId } = require('../../common/db');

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

async function createReceivable(conn, { customer_id, order_id = null, amount, due_date = null, created_by = null, actor = null, note = null }) {
  return withTx(async (c) => {
    if (!customer_id || !amount || amount <= 0) throw new AppError('VALIDATION', 'Receivable can customer_id + amount>0', 400);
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
    if (!amount || amount <= 0) throw new AppError('VALIDATION', 'Payable can amount>0', 400);
    // PHASE 5 (A7): 1 PO chi duoc sinh 1 cong no phai tra (goi lap => deduped).
    // `debts` khong co cot idempotency => dung marker on dinh trong `note`.
    const marker = idempotency_key ? `[${idempotency_key}]` : null;
    if (marker) {
      const dup = await c.get("SELECT * FROM debts WHERE type='payable' AND note LIKE ? ORDER BY id LIMIT 1", [`%${marker}%`]);
      if (dup) return { id: dup.id, deduped: true };
    }
    const r = await c.run(
      'INSERT INTO debts(customer_id,order_id,type,amount,paid,due_date,status,note,created_by) VALUES(NULL,?,\'payable\',?,0,?,\'open\',?,?)',
      [order_id, amount, due_date || due7(), note, created_by]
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
  const rows = await c.query('SELECT * FROM debts WHERE order_id=?', [orderId]);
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

function recordPayment(conn, input) {
  if (Number(input.amount) < 0) throw new AppError('VALIDATION','Khoản âm phải đi qua quy trình hoàn đơn.',400);
  return postPayment(conn,input);
}

async function reverseReceivable(conn, debt, order, actor) {
  const amount = Number(debt.paid);
  if (!conn || !actor || debt.type !== 'receivable' || Number(debt.order_id) !== Number(order.id) ||
      !Number.isSafeInteger(amount) || amount <= 0 || !['paid','partial'].includes(order.payment_status))
    throw new AppError('CONFLICT','Không thể đảo khoản thu này.',409);
  const net = await conn.get('SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE debt_id=? AND order_id=?',[debt.id,order.id]);
  if (Number(net.paid) !== amount) throw new AppError('CONFLICT','Số dư không khớp sổ thanh toán.',409);
  return postPayment(conn,{debt_id:debt.id,order_id:order.id,amount:-amount,method:'cash',actor,
    note:'REFUND_LEDGER_ONLY '+order.code, idempotency_key:'refund-ledger-'+order.id+'-'+debt.id});
}

async function postPayment(conn, { debt_id = null, expense_id = null, order_id = null, amount, method, actor = null, note = null, idempotency_key = null }) {
  return withTx(async (c) => {
  if ((debt_id && expense_id) || (!debt_id && !expense_id)) throw new AppError('VALIDATION', 'Payment phai gan dung 1 trong debt_id/expense_id', 400);
  if (!['number','string'].includes(typeof amount) || !Number.isSafeInteger(Number(amount)) || Number(amount) === 0) throw new AppError('VALIDATION', 'amount khac 0', 400);
  amount = Number(amount);
  if (expense_id && order_id != null) throw new AppError('VALIDATION', 'Chi phi khong gan don ban hang', 400);
  if (!['cash', 'bank', 'ewallet'].includes(method)) throw new AppError('VALIDATION', 'method khong hop le', 400);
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
      const debtOrderId = peek.order_id == null ? null : Number(peek.order_id);
      const reqOrderId = order_id == null || order_id === '' ? null : Number(order_id);
      if (reqOrderId != null && reqOrderId !== debtOrderId) {
        // Gồm cả trường hợp debt không thuộc đơn nào mà client gắn vào một order.
        throw new AppError('VALIDATION',
          `order_id ${reqOrderId} khong khop cong no ${debt_id} (thuoc don ${debtOrderId == null ? 'khong co' : debtOrderId})`, 400);
      }
      // 2) Khoa ORDER theo order_id lay TU DEBT (khong lay tu client).
      const order = debtOrderId == null ? null : await c.lock('SELECT id, payment_status, fulfillment_status FROM orders WHERE id=?', [debtOrderId]);
      // 3) Khoa DEBT bang FOR UPDATE.
      // TX-03: hai payment song song cung 1 debt phai cho nhau -> khong lost-update.
      const d = await lockDebt(c, debt_id);
      if (!d) throw new AppError('NOT_FOUND', 'Khong tim thay cong no', 404);
      // 4) DOC LAI va xac nhan quan he khong doi trong luc cho khoa.
      const authOrderId = d.order_id == null ? null : Number(d.order_id);
      if (authOrderId !== debtOrderId) {
        throw new AppError('CONFLICT', 'Cong no vua doi quan he don hang — thu lai', 409);
      }
      // 5) Idempotency theo TOAN BO ngu canh nghiep vu (khong chi key).
      // Cung key nhung khac debt/order/amount/method => CONFLICT, khong dedupe.
      if (idempotency_key) {
        const ex = await c.get('SELECT * FROM payments WHERE idempotency_key=?', [idempotency_key]);
        if (ex) {
          const same = ex.debt_id != null && Number(ex.debt_id) === Number(debt_id)
            && ex.expense_id == null
            && Number(ex.amount) === Number(amount)
            && String(ex.method) === String(method)
            && (ex.order_id == null ? authOrderId == null : Number(ex.order_id) === authOrderId);
          if (!same) throw new AppError('CONFLICT', 'Idempotency-Key da dung cho giao dich khac (noi dung khong khop)', 409);
          return { id: ex.id, deduped: true };
        }
      }
      // PHASE 6 (A8): khong thu tien tren cong no da huy; cong no da tra du
      // chi nhan duoc buct hoan tien (amount am). Truoc day thu duoc ca 2.
      if (amount > 0 && d.type === 'receivable' && authOrderId != null && (!order || order.payment_status === 'refunded' || ['rejected','cancelled','draft','pending_approval'].includes(order.fulfillment_status))) {
        throw new AppError('VALIDATION', 'Don hang khong the nhan thanh toan', 400);
      }
      if (String(d.status) === 'cancelled') {
        throw new AppError('VALIDATION', 'Cong no da huy — khong thu tien', 400);
      }
      if (String(d.status) === 'done' && Number(amount) > 0) {
        throw new AppError('VALIDATION', 'Cong no da tra du — khong thu them', 400);
      }
      const newPaid = Number(d.paid) + Number(amount);
      if (newPaid < 0 || newPaid > Number(d.amount)) throw new AppError('VALIDATION', `Vuot remain (remain=${Number(d.amount) - Number(d.paid)})`, 400);
      // PHASE 1C (C1): insert idempotent 1 cau lenh — khong mau "INSERT roi bat UNIQUE roi SELECT".
      const ins = await c.insertIdempotent('payments',
        { debt_id, order_id: authOrderId, amount, method, actor, note, idempotency_key },
        'idempotency_key');
      if (ins.deduped) {
        // Cung key nhung noi dung khac (bi chen giua 2 request): khong duoc coi la
        // dedupe thanh cong, va khong duoc cham vao cong no.
        const row = ins.row || await c.get('SELECT * FROM payments WHERE idempotency_key=?', [idempotency_key]);
        const same = row && row.debt_id != null && Number(row.debt_id) === Number(debt_id)
          && row.expense_id == null
          && (row.order_id == null ? authOrderId == null : Number(row.order_id) === authOrderId)
          && Number(row.amount) === Number(amount) && String(row.method) === String(method);
        if (!same) throw new AppError('CONFLICT', 'Idempotency-Key da dung cho giao dich khac (noi dung khong khop)', 409);
        return { id: ins.id, deduped: true };
      }
      const pid = ins.id != null ? Number(ins.id) : insertedId({ lastInsertRowid: ins.id }, 'payments');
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
    if (prior) {
      if (Number(prior.expense_id) !== Number(expense_id) || prior.debt_id != null || prior.order_id != null ||
          Number(prior.amount) !== amount || prior.method !== method) {
        throw new AppError('CONFLICT', 'Idempotency-Key da dung cho giao dich khac', 409);
      }
      return { id: prior.id, deduped: true };
    }
  }
  constGateExpense(await c.get('SELECT * FROM approvals WHERE ref_type=\'expense\' AND ref_id=? ORDER BY id DESC LIMIT 1', [expense_id]), e);
  const newPaid = Number(e.paid) + Number(amount);
  if (newPaid > Number(e.amount)) throw new AppError('VALIDATION', 'Vuot tong chi phi', 400);
  // PHASE 1C (C1): insert idempotent 1 cau lenh cho expense leg.
  const insE = await c.insertIdempotent('payments',
    { expense_id, amount, method, actor, note, idempotency_key },
    'idempotency_key');
  if (insE.deduped) {
    // Cung key nhung khac expense/amount/method => CONFLICT, khong dedupe.
    const row = insE.row || await c.get('SELECT * FROM payments WHERE idempotency_key=?', [idempotency_key]);
    const same = row && row.expense_id != null && Number(row.expense_id) === Number(expense_id)
      && row.debt_id == null && row.order_id == null
      && Number(row.amount) === Number(amount) && String(row.method) === String(method);
    if (!same) throw new AppError('CONFLICT', 'Idempotency-Key da dung cho giao dich khac (noi dung khong khop)', 409);
    return { id: insE.id, deduped: true };
  }
  const pid = insE.id != null ? Number(insE.id) : insertedId({ lastInsertRowid: insE.id }, 'payments');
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

function constGateExpense(appr, e) {
  if (appr?.status !== 'approved' || ['rejected','cancelled'].includes(e.status)) throw new AppError('APPROVAL_REQUIRED', 'Chi phi chua duyet (can approval approved)', 403);
}

function scoreTx(txRow, debt, orderCode, custCode) {
  let s = 0;
  const content = norm(txRow.content || '');
  if (orderCode && content.includes(norm(orderCode))) s += 60;
  if (custCode && content.includes(norm(custCode))) s += 40;
  const remain = Number(debt.amount) - Number(debt.paid);
  const diff = Math.abs(Number(txRow.amount) - remain);
  if (diff < 1000) s += 40;
  else if (diff < Math.abs(remain) * 0.01) s += 20;
  const dd = Math.abs(new Date(txRow.trans_date) - new Date(debt.created_at || txRow.trans_date)) / 86400000;
  const d2 = isNaN(dd) ? 99 : dd;
  if (d2 <= 3) s += 10;
  else if (d2 <= 7) s += 5;
  return s;
}

async function runReconciliation(conn) {
  if (!conn) return withTx(runReconciliation);
  const db = require('../../common/db');
  const c = dbConn(conn, db);
  const txs = await c.query("SELECT t.* FROM transactions t WHERE t.status='unmatched' AND NOT EXISTS (SELECT 1 FROM unallocated_payments u WHERE u.bank_ref=t.bank_ref) ORDER BY t.id");
  const debts = await c.query("SELECT d.*, o.code AS order_code, cu.code AS cust_code FROM debts d LEFT JOIN orders o ON o.id=d.order_id LEFT JOIN customers cu ON cu.id=d.customer_id WHERE d.type='receivable' AND d.status IN ('open','overdue')");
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
        let best = null, bestScore = 0, tie = false;
        for (const d of debts) {
          if (Number(d.paid) >= Number(d.amount)) continue;
          const s = scoreTx(t, d, d.order_code, d.cust_code);
          if (s > bestScore) { bestScore = s; best = d; tie = false; }
          else if (s === bestScore && s > 0) tie = true;
        }
        if (!best || bestScore < 80 || tie) {
          unmatched.push({ bank_ref: t.bank_ref, reason: !best || bestScore < 80 ? `low-score(${bestScore})` : 'tie' });
          return;
        }
        await recordPayment(sp, { debt_id: best.id, order_id: best.order_id, amount: Number(t.amount), method: 'bank', actor: 'reconcile', note: `Auto-match ${t.bank_ref}`, idempotency_key: `recon-${t.bank_ref}` });
        const claimed = await sp.run("UPDATE transactions SET status='matched', matched_order_id=? WHERE id=? AND status='unmatched' AND amount=? AND bank_ref=? AND NOT EXISTS (SELECT 1 FROM unallocated_payments u WHERE u.bank_ref=transactions.bank_ref)", [best.order_id, t.id, t.amount, t.bank_ref]);
        if (Number(claimed.changes) !== 1) throw new AppError('CONFLICT', 'Giao dich da thay doi', 409);
        await writeAudit(sp, 'reconcile', 'update', 'transactions', t.id, { status: 'unmatched' }, { status: 'matched' });
        // Cap nhat paid trong bo nho de giao dich tiep theo khong khop qua remain.
        best.paid = Number(best.paid) + Number(t.amount);
        matched++;
        details.push({ bank_ref: t.bank_ref, debt_id: best.id, score: bestScore });
      };
      if (typeof c.savepoint === 'function') await c.savepoint(step);
      else await db.tx(step);
    } catch (oneErr) {
      unmatched.push({ bank_ref: t.bank_ref, reason: String((oneErr && oneErr.code) || (oneErr && oneErr.message) || oneErr).slice(0, 120) });
      try { require('../../common/logger').warn('reconcile skip tx', { bank_ref: t.bank_ref, msg: String((oneErr && oneErr.message) || oneErr).slice(0, 200) }); } catch (logErr) { void logErr; }
    }
  }
  return { matched, total: txs.length, details, unmatched };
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
    const remain = Number(d.amount) - Number(d.paid);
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
  const remain = Number(debt.amount) - Number(debt.paid);
  const ref = orderCode || debt.order_code || (debt.order_id ? `#${debt.order_id}` : '');
  return `[Nhac no] Kinh gui ${customerName || 'Quy khach'}, don ${ref} con lai ${remain.toLocaleString('vi-VN')}đ, han ${debt.due_date || 'sap toi'}. Vui long thanh toan. LH CSKH.`;
}

async function remindDebt(conn, debtId, actor) {
  const db = require('../../common/db');
  const c = dbConn(conn, db);
  const d = await c.get('SELECT * FROM debts WHERE id=?', [debtId]);
  if (!d) throw new AppError('NOT_FOUND', 'Khong tim thay cong no', 404);
  const today = todayVN();
  const ex = await c.get('SELECT * FROM reminder_log WHERE debt_id=? AND sent_date=?', [debtId, today]);
  if (ex) throw new AppError('VALIDATION', 'Hom nay da nhac khoan nay (1 tin/ngay)', 400);
  const cust = d.customer_id ? await c.get('SELECT * FROM customers WHERE id=?', [d.customer_id]) : null;
  // [L13] Lay ma don de khach doi chieu duoc.
  const ord = d.order_id ? await c.get('SELECT code FROM orders WHERE id=?', [d.order_id]) : null;
  const msg = buildReminderMessage(d, cust?.name, ord?.code || null);
  await c.run('INSERT INTO reminder_log(debt_id,sent_date,channel,message) VALUES(?,?,?,?)', [debtId, today, 'inapp', msg]);
  await writeAudit(c, actor || 'system', 'create', 'reminder_log', debtId, null, { debt_id: debtId, sent_date: today });
  return { debt_id: debtId, sent_date: today, message: msg };
}

async function remindAll(conn, actor, user = null) {
  const db = require('../../common/db');
  const c = dbConn(conn, db);
  // PHAM VI: khi nguoi dung bam "Nhac tat ca", chi nhac no thuoc scope cua ho.
  // Truoc day chay toan cong ty => ke toan phong ban A gui nhac no cho KH cua
  // phong ban B (guier sai nguoi + lo thong tin). Cron/scheduler goi khong co
  // `user` => van toan he thong (hanh vi chu dong cua he thong).
  const base = "SELECT d.* FROM debts d WHERE d.type='receivable' AND d.status IN ('open','overdue') AND d.paid < d.amount";
  const rows = user
    ? await require('../../common/scope').scopedList(c, user, 'debts', base)
    : await c.query(base);
  let sent = 0, skipped = 0;
  const errors = [];
  for (const d of rows) {
    // PHASE 1 (A9/C1): moi cong no 1 savepoint — loi 1 no khong sap ca lan chay.
    try {
      if (typeof c.savepoint === 'function') {
        await c.savepoint((sp) => remindDebt(sp, d.id, actor));
      } else {
        await remindDebt(c, d.id, actor);
      }
      sent++;
    } catch (remindErr) {
      skipped++;
      errors.push({ debt_id: d.id, reason: String((remindErr && remindErr.code) || (remindErr && remindErr.message) || remindErr).slice(0, 120) });
      try { require('../../common/logger').warn('remindAll skip debt', { debt_id: d.id, msg: String((remindErr && remindErr.message) || remindErr).slice(0, 200) }); } catch (logErr) { void logErr; }
    }
  }
  return { sent, skipped, total: rows.length, errors };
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
    if (String(d.bucket).startsWith('overdue')) { arOverdue += remain; arOverdueCount += 1; continue; }
    const due = d.due_date ? String(d.due_date).slice(0, 10) : null;
    const daysLeft = due ? Math.floor((new Date(due) - new Date(String(today).slice(0, 10))) / 86400000) : null;
    if (daysLeft != null && daysLeft <= soonDays) arDueSoon += remain;
    else arNotDue += remain; // khong co due_date => khong the coi la qua han
  }
  // PHASE 4 (A10): doanh thu chi tinh don DA DUYET.
  const revSql = `SELECT o.amount FROM orders o WHERE o.order_date >= ? AND ${require('../sales/service').APPROVED_REVENUE_SQL}`;
  const revRows = user
    ? await scope.scopedList(c, user, 'orders', revSql, [sinceVN(30)])
    : await c.query(revSql, [sinceVN(30)]);
  const rev30 = revRows.reduce((s, r) => s + Number(r.amount || 0), 0);
  // DSO = AR / (doanh thu 30 ngay / 30). Khong co doanh thu => KHONG BIET
  // (null), khong duoc tra 0 (0 ngay doc nhu "thu tien sieu tot").
  const dso = rev30 > 0 ? arTotal / (rev30 / 30) : null;
  const paySql = `SELECT p.paid_at, p.amount, p.debt_id, p.expense_id, d.type AS debt_type
    FROM payments p LEFT JOIN debts d ON d.id = p.debt_id ORDER BY p.paid_at DESC`;
  const payRows = user ? await scope.scopedList(c, user, 'payments', paySql) : await c.query(paySql);
  let thu = 0, chi = 0;
  for (const p of payRows) {
    if (p.debt_id != null && String(p.debt_type) === 'receivable') thu += Number(p.amount) || 0;
    if (p.expense_id != null || (p.debt_id != null && String(p.debt_type) === 'payable')) chi += Number(p.amount) || 0;
  }
  return {
    ar: arTotal, ar_total: arTotal, ar_overdue: arOverdue, ar_overdue_count: arOverdueCount,
    ar_due_soon: arDueSoon, ar_not_due: arNotDue,
    dso: dso == null ? null : Math.round(dso * 10) / 10,
    revenue30d: rev30, thu, chi,
  };
}

async function cashflow(conn, user = null) {
  const db = require('../../common/db');
  const Time = require('../../common/time');
  const scope = require('../../common/scope');
  const c = dbConn(conn, db);
  // PHASE 1A (C5): gom theo businessDayVN(paid_at) o APP (JS), khong group bang SQL.
  // Ly do: paid_at la TIMESTAMPTZ tren PG (driver tra Date) nhung TEXT 'YYYY-MM-DD HH:mm:ss'
  // tren SQLite — GROUP BY substr(...) lech ngay VN (02:00 VN van tinh ngay hom truoc UTC).
  // Time.businessDayVN hieu ca 2 dang qua Time.toDate => dong nhat 2 dialect.
  const sql = 'SELECT p.paid_at, p.debt_id, p.expense_id, p.amount, d.type AS debt_type FROM payments p LEFT JOIN debts d ON d.id = p.debt_id ORDER BY p.paid_at DESC';
  // PHAM VI: dong tien cung phai loc theo phong ban nguoi xem (nhu financeKpis).
  const rows = user ? await scope.scopedList(c, user, 'payments', sql) : await c.query(sql + ' LIMIT 5000');
  const agg = new Map();
  for (const r of rows) {
    const day = Time.businessDayVN(r.paid_at || new Date(), 0);
    const cur = agg.get(day) || { d: day, thu: 0, chi: 0 };
    // [L7] thu = tien vao tu cong no PHAI THU; chi = chi phi hoac cong no PHAI TRA.
    if (r.debt_id != null && String(r.debt_type) === 'receivable') cur.thu += Number(r.amount) || 0;
    if (r.expense_id != null || (r.debt_id != null && String(r.debt_type) === 'payable')) cur.chi += Number(r.amount) || 0;
    agg.set(day, cur);
  }
  return [...agg.values()].sort((a, b) => (a.d < b.d ? 1 : -1)).slice(0, 30);
}

module.exports = { reverseReceivable, createReceivable, createPayable, markDebtCancelled, queueUnallocatedRefund, recordPayment, runReconciliation, classifyDebts, buildReminderMessage, remindDebt, remindAll, markOverdue, financeKpis, cashflow };
