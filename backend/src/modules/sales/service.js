const { AppError } = require('../../common/errors');
const { writeAudit } = require('../../common/audit');
const { setBusinessScope, resolveResourceDept } = require('../../common/scope');
const { insertedId, normalizeIdParam } = require('../../common/db');
const { reqIntPos } = require('../../common/validate');

// INV-8 (P1-21): ORDER_FLOW la bang transition (khong phai mang ke).
// Nguon: docs/contract/state-machines.md. Chuyen sai => VALIDATION 400,
// KHONG duoc update lech trang thai.
//
// PHASE 4 (A1/A2): don hang tach thanh 2 truc DOC LAP.
//   - fulfillment_status: giao hang
//   - payment_status: thanh toan
// "Hoan tat" = delivered ∧ paid. `ORDER_FLOW` + cot `status` cu chi con la
// COT DAN XUAT CHI-DOC (deprecated) de UI cu chay tiep 1 phien ban.
const FULFILLMENT_FLOW = {
  draft:            ['pending_approval', 'approved', 'cancelled'],
  pending_approval: ['approved', 'cancelled', 'rejected'],
  approved:         ['in_progress', 'delivered', 'cancelled'],
  in_progress:      ['delivered', 'cancelled'],
  delivered:        [],
  cancelled:        [],
  rejected:         [],
};

const PAYMENT_FLOW = {
  unpaid:   ['partial', 'paid'],
  partial:  ['paid', 'refunded'],
  paid:     ['refunded', 'partial'],
  refunded: [],
};

/** PHASE 4: chuyen trang thai GIAO HANG — nem VALIDATION 400 neu khong hop le. */
function assertFulfillmentTransition(from, to) {
  const f = String(from || '').trim();
  const t = String(to || '').trim();
  if (f === t) return; // idempotent
  if (!(FULFILLMENT_FLOW[f] || []).includes(t)) {
    throw new AppError('VALIDATION', `Chuyen trang thai giao hang ${f}->${t} khong hop le`, 400);
  }
}

/** PHASE 4: chuyen trang thai THANH TOAN — nem VALIDATION 400 neu khong hop le. */
function assertPaymentTransition(from, to) {
  const f = String(from || '').trim();
  const t = String(to || '').trim();
  if (f === t) return; // idempotent
  if (!(PAYMENT_FLOW[f] || []).includes(t)) {
    throw new AppError('VALIDATION', `Chuyen trang thai thanh toan ${f}->${t} khong hop le`, 400);
  }
}

/**
 * PHASE 4: cot `status` cu = DAN XUAT tu 2 truc moi (chi-doc).
 * Giu trong tap gia tri CHECK cu de UI/bao cao cu khong vo.
 */
function deriveLegacyStatus(fulfillment, payment) {
  const f = String(fulfillment || '');
  const p = String(payment || '');
  if (f === 'cancelled' || f === 'rejected') return 'cancelled';
  if (p === 'refunded') return 'refunded';
  if (f === 'draft') return 'draft';
  if (f === 'pending_approval') return 'pending_approval';
  if (f === 'delivered') return p === 'paid' ? 'paid' : (p === 'partial' ? 'partial' : 'done');
  if (p === 'paid' || p === 'partial') return 'partial';
  return f === 'approved' ? 'pending' : 'in_progress';
}

const ORDER_FLOW = {
  draft:             ['pending_approval', 'pending', 'cancelled'],
  pending_approval: ['pending', 'cancelled', 'rejected'],
  pending:           ['approved', 'partial', 'cancelled'],
  approved:          ['in_progress', 'partial', 'cancelled'],
  in_progress:       ['done', 'partial', 'cancelled'],
  done:              ['paid', 'partial'],
  partial:           ['paid', 'partial', 'refunded'],
  paid:              ['refunded'],
  cancelled:         [],
  refunded:          [],
};

/** Chuyen trang thai don (COT CU, deprecated) — nem VALIDATION 400 neu khong hop le. */
function assertOrderTransition(from, to) {
  const f = String(from || '').trim();
  const t = String(to || '').trim();
  if (f === t) return; // idempotent: giu nguyen trang thai
  if (!(ORDER_FLOW[f] || []).includes(t)) {
    throw new AppError('VALIDATION', `Chuyen trang thai don ${f}->${t} khong hop le`, 400);
  }
}

/**
 * INV-8: duong di trang thai hop le tu `from` -> `to` tren COT CU (`status`).
 * Tra null neu khong ton tai duong hop le.
 *
 * PHASE 4 (A2): BO doan "di vong qua partial". Truoc day ham nay tu chen
 * ['partial','paid'] de buoc thanh toan di qua buoc giao hang => don tra du
 * truoc khi giao KHONG BAO GIO den duoc `paid`. Nay giao hang va thanh toan la
 * 2 truc doc lap (FULFILLMENT_FLOW / PAYMENT_FLOW), khong con can detour.
 */
function orderTransitionPath(from, to) {
  const f = String(from || '').trim();
  const t = String(to || '').trim();
  if (f === t) return [];
  if ((ORDER_FLOW[f] || []).includes(t)) return [t];
  return null;
}

/** Danh sach trang thai hop le (cho UI/verify). */
const ORDER_STATES = Object.keys(ORDER_FLOW);

/**
 * PHASE 4 (A10): doanh thu chi tinh don DA DUYET.
 * Dung chung cho moi bao cao (1 nguon dieu kien, khong moi noi viet 1 kieu).
 * Fallback theo `status` cho dong cu chua backfill duoc fulfillment_status.
 */
const GROSS_REVENUE_SQL =
  "(fulfillment_status IN ('approved','in_progress','delivered')"
  + " OR (fulfillment_status IS NULL AND status NOT IN ('cancelled','draft','pending_approval')))";
const IS_REFUND_SQL = "(COALESCE(payment_status,'')='refunded' OR status='refunded')";
const APPROVED_REVENUE_SQL = `(${GROSS_REVENUE_SQL} AND NOT ${IS_REFUND_SQL})`;
const REFUNDED_REVENUE_SQL = `(${GROSS_REVENUE_SQL} AND ${IS_REFUND_SQL})`;

// A refund cancels the sale even for a partly paid order. Cash returned
// is measured separately, from the negative entries in the payment ledger.
async function revenue30d(conn, user) {
  const db = require('../../common/db');
  const c = conn || db;
  const sql = `SELECT COALESCE(SUM(amount),0) AS gross,
                     COALESCE(SUM(amount) FILTER (WHERE ${IS_REFUND_SQL}),0) AS refunded,
                     COALESCE(SUM(amount) FILTER (WHERE NOT ${IS_REFUND_SQL}),0) AS net,
                     COUNT(*) FILTER (WHERE NOT ${IS_REFUND_SQL}) AS orders
               FROM orders o WHERE order_date >= ? AND ${GROSS_REVENUE_SQL}`;
  const params = [db.sinceVN(30)];
  const row = user ? (await require('../../common/scope').scopedList(c, user, 'orders', sql, params))[0]
    : await c.get(sql, params);
  const { gross, refunded, net, orders } = row || { gross:0, refunded:0, net:0, orders:0 };
  return { revenue30d: net, netRevenue30d: net,
    grossRevenue30d: gross, refundedRevenue30d: refunded, orders30d: orders };
}

async function withTx(fn, conn) {
  const db = require('../../common/db');
  if (conn && typeof conn.run === 'function') return fn(conn);
  return db.tx(fn);
}

// Validate both the original link and the customer under the transaction's locks.
// A stale or changed link must never authorize a different order.
function assertOrderContract(order, contract, requireSigned = true) {
  if (order.contract_id == null && !contract) return;
  if (!contract || String(contract.id) !== String(order.contract_id) ||
      contract.customer_id == null || String(contract.customer_id) !== String(order.customer_id)) {
    throw new AppError('CONFLICT', 'Hop dong khong khop voi don hang', 409);
  }
  if (['rejected', 'terminated'].includes(contract.status) || (requireSigned && contract.status !== 'signed')) {
    throw new AppError('CONFLICT', 'Hop dong chua ky hoac da dong', 409);
  }
}

/**
 * [L2] Don co can duyet khong — nguong lay tu approval-matrix.json
 * (`amount_routing.order`) qua gov.levelForAmount, KHONG hardcode trong service.
 *  - Hop dong chua `signed` => luon can duyet (approval-matrix gate:
 *    "orders theo contract o pending_approval cho toi khi signed").
 *  - Nguong tien: levelForAmount tra ve cap dau tien khop; chi can duyet khi
 *    cap do CAO HON cap thap nhat (manager) tuc amount >= nguong order.
 */
function orderNeedsApproval(amount, contract) {
  const gov = require('../governance/approvals');
  if (contract && contract.status !== 'signed') return true;
  return gov.needsApproval(Number(amount), 'order');
}

// TX-03/P1-9: khoa dong order de chong lost-update (FOR UPDATE tren PG).
async function lockOrder(c, orderId) {
  if (typeof c.lock === 'function') {
    const row = await c.lock('SELECT * FROM orders WHERE id=?', [orderId]);
    if (row) return row;
  }
  return c.get('SELECT * FROM orders WHERE id=?', [orderId]);
}

/**
 * PHASE 4: UPDATE co dieu kien "gia tri cu chua doi" nhung dung duoc voi NULL.
 * `WHERE col = ?` khong khop khi col IS NULL (dong cu truoc backfill) =>
 * pha lech giao dich va bao CONFLICT sai. Ham nay chon `IS NULL` khi can.
 */
async function updateIfUnchanged(c, table, setSql, setParams, id, col, oldVal) {
  if (oldVal == null) {
    return c.run(`UPDATE ${table} SET ${setSql} WHERE id=? AND ${col} IS NULL`, [...setParams, id]);
  }
  return c.run(`UPDATE ${table} SET ${setSql} WHERE id=? AND ${col}=?`, [...setParams, id, oldVal]);
}

const { readOnhand } = require('../supply/service');

// Reordered lines and split quantities describe the same SKU totals.
function skuTotals(lines) {
  const totals = new Map();
  for (const line of lines) {
    if (typeof line?.sku !== 'string' || !line.sku || !['number', 'string'].includes(typeof line.qty)) return null;
    const qty = Number(line.qty);
    const total = (totals.get(line.sku) || 0) + qty;
    if (!Number.isSafeInteger(qty) || qty <= 0 || !Number.isSafeInteger(total)) return null;
    totals.set(line.sku, total);
  }
  return totals;
}

// The orders table also contains storefront purchases. A matching key alone
// previously returned success for a different purchase. Fail with 409 before
// returning any details unless the persisted ERP intent also matches.
async function assertOrderRetry(c, existing, intent) {
  const conflict = () => new AppError('CONFLICT', 'Idempotency-Key da dung cho mot don khac', 409);
  const sameId = (left, right) => left == null ? right == null : right != null && String(left) === String(right);
  if (existing?.source !== 'erp' ||
      !sameId(existing.created_by, normalizeIdParam('orders', 'created_by', intent.created_by)) ||
      !sameId(existing.employee_id, normalizeIdParam('orders', 'employee_id', intent.employee_id)) ||
      !sameId(existing.customer_id, intent.customer_id) || !sameId(existing.contract_id, intent.contract_id) ||
      (intent.code && existing.code !== intent.code)) throw conflict();
  const requested = skuTotals(intent.items);
  const stored = skuTotals(await c.query('SELECT product_sku AS sku, qty FROM order_items WHERE order_id=?', [existing.id]));
  if (!requested || !stored || requested.size !== stored.size ||
      [...requested].some(([sku, qty]) => stored.get(sku) !== qty)) throw conflict();
}

// Phase 1 (P0-1): quy uoc moi cho signature:
//   - `created_by` = ID NGUOI (SO) -> cot BIGINT
//   - `actor`      = USERNAME (TEXT) -> audit_log.actor
// Mac dinh created_by = null (nghiep vu tu dong: cron/webhook/storefront).
async function createOrder(conn, { code, customer_id, items, employee_id = null, created_by = null, actor = null, idempotency_key = null, contract_id = null, requester_username = null }) {
  return withTx(async (c) => {
    if (!customer_id || !Array.isArray(items) || items.length === 0) {
      throw new AppError('VALIDATION', 'Đơn cần khách hàng + danh sách hàng', 400);
    }
    // Validate before replay as well as insert. order_items.qty is PostgreSQL INTEGER.
    items = items.map(line => {
      if (typeof line?.sku !== 'string' || !line.sku.trim()) {
        throw new AppError('VALIDATION', 'Mã hàng không hợp lệ.', 400, { fields: ['sku'] });
      }
      const qty = reqIntPos(line, 'qty');
      if (qty > 2147483647) throw new AppError('VALIDATION', 'Số lượng mỗi dòng hàng quá lớn.', 400, { fields: ['qty'] });
      return { sku: line.sku, qty };
    });
    // [U3] Mã đơn do server tự sinh (crypto, không dựa vào đồng hồ) khi client không gửi.
    const intent = { code, customer_id, contract_id, employee_id, created_by, items };
    if (!code) {
      const { newBusinessCode } = require('../../common/codes');
      code = newBusinessCode('DH', 6);
    }
    if (idempotency_key) {
      const dup = await c.get('SELECT * FROM orders WHERE idempotency_key=?', [idempotency_key]);
      if (dup) {
        await assertOrderRetry(c, dup, intent);
        return { id: dup.id, deduped: true };
      }
    }
    const cust = await c.get('SELECT * FROM customers WHERE id=?', [customer_id]);
    if (!cust) throw new AppError('NOT_FOUND', 'Khong tim thay khach hang', 404);
    // Match approval lock order. Never wait on a contract while holding a SKU.
    const contract = contract_id == null ? null
      : await c.lock('SELECT id, customer_id, status FROM contracts WHERE id=?', [contract_id]);
    if (contract_id != null && !contract) throw new AppError('NOT_FOUND', 'Khong tim thay hop dong', 404);
    assertOrderContract({ contract_id, customer_id }, contract, false);
    let amount = 0;
    // TX-02: khoa tat ca SKU theo thu tu alphabet de tranh deadlock khi
    // 2 don cung chay song song (PG: SELECT ... FOR UPDATE).
    // Ton kho da dung cho SKU trong chinh don nay phai duoc truong truoc
    // (truong hop 1 SKU xuat hien nhieu dong trong items).
    const sorted = [...items].sort((a, b) => String(a.sku).localeCompare(String(b.sku)));
    const reserved = new Map();
    const products = new Map();
    for (const it of sorted) {
      const p = products.get(it.sku) || await c.get('SELECT * FROM products WHERE sku=?', [it.sku]);
      if (!p) throw new AppError('NOT_FOUND', `Khong tim thay SKU ${it.sku}`, 404);
      products.set(it.sku, p);
      // TX-02: ton kho phai duoc kiem tra + ghi trong cung transaction,
      // kem khoa dong hang theo SKU de tranh oversell khi 2 don cung chay
      // song song (ca 2 deu thay ton du truoc khi ghi).
      // PHASE 5 (A3): combo khong co ton rieng — kiem tra tung THANH PHAN
      // (truoc day kiem SKU cha => "Kho khong du COMBO-SANG (ton 0)").
      const needs = p.is_combo
        ? (await c.query('SELECT * FROM product_combos WHERE parent_sku=?', [it.sku]))
          .map((pt) => ({ sku: pt.child_sku, qty: Number(pt.qty) * it.qty }))
        : [{ sku: it.sku, qty: it.qty }];
      if (p.is_combo && !needs.length) {
        throw new AppError('VALIDATION', `Combo ${it.sku} chua cau hinh thanh phan`, 400);
      }
      for (const nd of needs) {
        if (!Number.isSafeInteger(nd.qty) || nd.qty <= 0) throw new AppError('VALIDATION', 'So luong thanh phan khong hop le', 400);
        const total = (reserved.get(nd.sku) || 0) + nd.qty;
        if (!Number.isSafeInteger(total)) throw new AppError('VALIDATION', 'Tổng số lượng quá lớn.', 400);
        reserved.set(nd.sku, total);
      }
      amount += Number(p.price) * it.qty;
    }
    // Sort the actual components, since different combos can share SKUs.
    let shortage = null;
    for (const [sku, qty] of [...reserved].sort((a,b) => String(a[0]).localeCompare(String(b[0])))) {
      const onhand = await readOnhand(c, sku);
      if (onhand < qty) {
        // The first submission may have taken the last item while we waited.
        shortage = new AppError('STOCK_SHORTAGE', `Kho khong du ${sku} (ton ${onhand})`, 409);
        break;
      }
    }
    if (idempotency_key) {
      const pre = await c.get('SELECT * FROM orders WHERE idempotency_key=?', [idempotency_key]);
      if (pre) {
        await assertOrderRetry(c, pre, intent);
        return { id: pre.id, amount: pre.amount, status: pre.status, deduped: true };
      }
    }
    if (shortage) throw shortage;
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new AppError('VALIDATION', 'amount phai > 0', 400);
    // cong duyet: contract chua signed hoac so tien >= nguong trong approval-matrix.json
    // [L2] KHONG hardcode 50tr: nguong la 1 nguon (docs/contract/approval-matrix.json
    // amount_routing.order) qua gov.levelForAmount.
    const needsApproval = orderNeedsApproval(amount, contract);
    // PHASE 4 (A1): don chua duyet => CHUA tru kho, CHUA tao shipment/cong no.
    const fulfillment = needsApproval ? 'pending_approval' : 'approved';
    const payment = 'unpaid';
    const status = deriveLegacyStatus(fulfillment, payment);
    const { todayVN } = require('../../common/db');
    // PHASE 1C (C1): insert idempotent 1 cau lenh — khong mau "INSERT roi bat UNIQUE roi SELECT".
    // Van giu SELECT-check truoc de tra nhanh deduped (khong tao audit/scope trung).
    let r; // khai bao 1 lan: 2 nhanh if/else gan cho CUNG bien (no-redeclare)
    if (idempotency_key) {
      const ins = await c.insertIdempotent('orders',
        { code, customer_id, contract_id, employee_id, amount, status, fulfillment_status: fulfillment, payment_status: payment, order_date: todayVN(), created_by, idempotency_key },
        'idempotency_key');
      if (ins.deduped) {
        const dup = ins.row || await c.get('SELECT * FROM orders WHERE idempotency_key=?', [idempotency_key]);
        await assertOrderRetry(c, dup, intent);
        return { id: dup.id, amount: dup.amount, status: dup.status, deduped: true };
      }
      r = { changes: 1, lastInsertRowid: ins.id };
    } else {
      r = await c.run(
        'INSERT INTO orders(code,customer_id,contract_id,employee_id,amount,status,fulfillment_status,payment_status,order_date,created_by,idempotency_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [code, customer_id, contract_id, employee_id, amount, status, fulfillment, payment, todayVN(), created_by, idempotency_key]
      );
    }
    const orderId = insertedId(r, 'orders');
    // Phase 3 (P0-4): gan phong ban cho don (de scope list + IDOR check hoat dong).
    const orderDept = await resolveResourceDept(c, 'orders', { ownerEmployeeId: employee_id });
    await setBusinessScope(c, 'orders', orderId, orderDept, employee_id);
    for (const it of items) {
      const p = products.get(it.sku);
      await c.run('INSERT INTO order_items(order_id,product_sku,qty,price,cost) VALUES(?,?,?,?,?)', [orderId, it.sku, it.qty, p.price, p.cost]);
    }
    await writeAudit(c, actor || 'system', 'create', 'orders', orderId, null, { code, amount, status, fulfillment_status: fulfillment });
    if (needsApproval) {
      // A1/A12: tao yeu cau duyet cho don (ref_type='order'). Chua tru kho.
      const gov = require('../governance/approvals');
      await gov.requestApproval(c, {
        ref_type: 'order', ref_id: orderId,
        requester: created_by, requester_username: requester_username || actor,
        note: `Don ${code} cho duyet`,
      });
      return { id: orderId, amount, status, fulfillment_status: fulfillment, payment_status: payment, awaiting_approval: true };
    }
    // Khong can duyet => release ngay (tru kho + shipment + cong no).
    await releaseOrder(c, orderId, actor, created_by);
    return { id: orderId, amount, status, fulfillment_status: fulfillment, payment_status: payment };
  }, conn);
}

/**
 * PHASE 4 (A1): "giai phong" don da duyet — tru kho, tao van don, tao cong no.
 * Dung CHUNG cho ERP va storefront; idempotent bang `orders.released_at`
 * (khoa dong order nen 2 request song song khong release 2 lan).
 */
async function releaseOrder(conn, orderId, actor = null, actor_id = null) {
  return withTx(async (c) => {
    const o = await lockOrder(c, orderId);
    if (!o) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
    if (o.released_at) return { id: orderId, released: false, deduped: true };
    if (!['approved', 'in_progress'].includes(String(o.fulfillment_status || ''))) {
      throw new AppError('VALIDATION', `Don ${o.code} chua duoc duyet (${o.fulfillment_status})`, 400);
    }
    // Creation and approval already locked the contract first. Do not take
    // another contract lock here, after the order lock.
    if (o.contract_id != null) {
      assertOrderContract(o, await c.get('SELECT id, customer_id, status FROM contracts WHERE id=?', [o.contract_id]));
    }
    const supplyService = require('../supply/service');
    const financeService = require('../finance/service');
    // Tru kho theo ledger (explode combo 1 noi).
    await supplyService.issueStockForOrder(c, {
      order_id: orderId, code: o.code, created_by: actor_id, actor,
      idempotency_key: `rel-${orderId}`,
    });
    // Cong no phai thu + van don.
    const { businessDayVN } = require('../../common/db');
    await financeService.createReceivable(c, {
      customer_id: o.customer_id, order_id: orderId, amount: o.amount,
      due_date: businessDayVN(7), created_by: actor_id, actor, note: `Cong no ${o.code}`,
    });
    await supplyService.createShipment(c, { order_id: orderId, created_by: actor_id, actor });
    const now = require('../../common/db').nowISO();
    const up = await c.run('UPDATE orders SET released_at=? WHERE id=? AND released_at IS NULL', [now, orderId]);
    if (Number(up?.changes || 0) !== 1) throw new AppError('CONFLICT', 'Don vua duoc release boi giao dich khac', 409);
    await writeAudit(c, actor || 'system', 'update', 'orders', orderId, { released_at: null }, { released_at: now });
    // A1: phan bo tien da nhan truoc do (webhook luc don con pending_approval).
    await allocateUnallocated(c, orderId, actor);
    return { id: orderId, released: true };
  }, conn);
}

/**
 * PHASE 4 (A1): phan bo tien "chua phan bo" (webhook den khi don chua duyet)
 * vao cong no cua don. Chay trong tx cua caller.
 */
async function allocateUnallocated(c, orderId, actor = 'system') {
  let order = await lockOrder(c, orderId);
  if (!order) throw new AppError('NOT_FOUND', 'Không tìm thấy đơn hàng.', 404);
  const rows = await c.query("SELECT * FROM unallocated_payments WHERE order_id=? AND status='held' ORDER BY id FOR UPDATE", [orderId]);
  if (!rows.length) return { allocated: 0 };
  const financeService = require('../finance/service');
  let n = 0;
  for (const u of rows) {
    if (n) order = await lockOrder(c, orderId);
    if (order.payment_status === 'paid') {
      await financeService.queueUnallocatedRefund(c, orderId, actor);
      break;
    }
    const amount = Number(u.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new AppError('BALANCE_INVALID', 'Khoản tiền đang giữ không hợp lệ.', 409);
    const { allocated, excess, payment_id, payment_ids } = await financeService.allocateBankCredit(c, order, {
      bankRef: u.bank_ref, amount, method: u.method, actor, held: true,
      note: `Phan bo ${u.bank_ref}`, key: `alloc-${u.id}`, content: `Phan bo ${u.bank_ref}`,
    });
    const status = excess ? 'refund_queued' : 'allocated';
    const up = await c.run("UPDATE unallocated_payments SET status=?, amount=?, payment_id=?, allocated_at=? WHERE id=? AND status='held' AND amount=?",
      [status, excess || allocated, payment_id, require('../../common/db').nowISO(), u.id, u.amount]);
    if (Number(up.changes) !== 1) throw new AppError('CONFLICT', 'Khoan cho phan bo da thay doi', 409);
    await writeAudit(c, actor, 'update', 'unallocated_payments', u.id, { amount: u.amount }, { allocated, payment_ids, status, refund_queued: excess });
    n++;
  }
  return { allocated: n };
}

async function setOrderPaid(conn, orderId, actor) {
  return withTx(async (c) => {
    // P1-9: khoa dong order (FOR UPDATE tren PG) — 2 payment song song
    // cung 1 don se phai cho nhau, khong con "doc status roi ghi lech".
    const o = await lockOrder(c, orderId);
    if (!o) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
    if (['cancelled', 'rejected'].includes(String(o.fulfillment_status || ''))) {
      return { id: orderId, payment_status: o.payment_status };
    }
    // PHASE 4 (A2): tinh lai TU PAYMENTS (nguon su that) va cap nhat truc
    // thanh toan DOC LAP voi giao hang. Don da tra du TRUOC khi giao van
    // phai giao duoc (truoc day bi chan boi ORDER_FLOW cua cot status cu).
    const { paid: paidSum } = await require('../finance/service').orderBalance(c, o);
    const oldPay = String(o.payment_status || 'unpaid');
    // Dong cu truoc backfill co the NULL => coi nhu 'unpaid'.
    const oldPayCol = o.payment_status == null ? null : o.payment_status;
    let ns = oldPay;
    if (paidSum >= Number(o.amount) && Number(o.amount) > 0) ns = 'paid';
    else if (paidSum > 0) ns = 'partial';
    // Khong ha cap o day: hoan tien do refundOrder/refundPayment quyet dinh
    // (unpaid -> partial -> paid la tien, khong lui).
    if (ns === oldPay) return { id: orderId, payment_status: ns, paidSum };
    if (oldPay === 'paid') throw new AppError('CONFLICT', 'Số dư đơn đã thanh toán cần đối soát.', 409);
    assertPaymentTransition(oldPay, ns);
    const legacy = deriveLegacyStatus(o.fulfillment_status, ns);
    const up = await updateIfUnchanged(c, 'orders',
      'payment_status=?, status=?', [ns, legacy], orderId, 'payment_status', oldPayCol);
    if (Number(up?.changes || 0) !== 1) {
      throw new AppError('CONFLICT', 'Don vua bi cap nhat boi giao dich khac — thu lai', 409);
    }
    await writeAudit(c, actor || 'system', 'update', 'orders', orderId,
      { payment_status: oldPay, status: o.status }, { payment_status: ns, status: legacy });
    // OUTBOX: bao AI biet da thu tien (cung transaction) => playbook doi chieu
    // payment_status voi debts/payments, va nhac neu ngan hang chua bao.
    const paidRow = await c.get('SELECT * FROM orders WHERE id=?', [orderId]);
    if (paidRow && ns === 'paid') {
      await require('../../common/order-events').emitOrderEvent(c, paidRow, 'order_paid',
        { paid_sum: paidSum, from: oldPay, to: ns });
    }
    return { id: orderId, payment_status: ns, paidSum };
  }, conn);
}

async function assertUnpaidClosure(c, order) {
  // A supplier disbursement can reference the sale without being a customer receipt.
  const pay = await c.get(`SELECT COUNT(*) c FROM payments p WHERE p.order_id=? AND NOT EXISTS (
    SELECT 1 FROM debts d WHERE d.id=p.debt_id AND d.order_id=p.order_id AND d.type='payable'
  )`, [order.id]);
  if (Number(pay.c) > 0) throw new AppError('VALIDATION', 'Don da co payment — phai refund, khong duoc cancel', 400);
  // Legacy receipts may reference the debt but omit payment.order_id.
  const { paid } = await require('../finance/service').orderBalance(c, order);
  if (paid || (order.payment_status != null && order.payment_status !== 'unpaid') ||
      ['partial', 'paid', 'refunded'].includes(order.status)) {
    throw new AppError('CONFLICT', 'Cần đối chiếu thanh toán trước khi hủy đơn.', 409);
  }
}

async function cancelOrder(conn, orderId, actor, actor_id = null) {
  return withTx(async (c) => {
    // P1-9: khoa dong order truoc khi kiem tra + ghi (chong 2 cancel song song).
    const o = await lockOrder(c, orderId);
    if (!o) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
    await assertUnpaidClosure(c, o);
    const oldFul = String(o.fulfillment_status || 'draft');
    assertFulfillmentTransition(oldFul, 'cancelled');
    const supplyService = require('../supply/service');
    const financeService = require('../finance/service');
    // PHASE 4/5 (A3/A4): hoan kho theo LEDGER (chi phan chua bi dao) +
    // huy van don pending. Don pending_approval chua tru kho => khong co gi hoan.
    await supplyService.reverseStockForOrder(c, { order_id: orderId, code: o.code, actor, actor_id });
    await supplyService.cancelShipmentsForOrder(c, { order_id: orderId, actor, reason: 'order-cancelled' });
    const legacy = deriveLegacyStatus('cancelled', o.payment_status || 'unpaid');
    const up = await updateIfUnchanged(c, 'orders',
      'fulfillment_status=?, status=?', ['cancelled', legacy], orderId, 'fulfillment_status',
      o.fulfillment_status == null ? null : o.fulfillment_status);
    if (Number(up?.changes || 0) !== 1) {
      throw new AppError('CONFLICT', 'Don vua bi cap nhat boi giao dich khac — thu lai', 409);
    }
    await financeService.markDebtCancelled(c, orderId, actor);
    await financeService.queueUnallocatedRefund(c, orderId, actor);
    // [L6] Dong cac approval con PENDING cua don trong CUNG transaction.
    // Truoc day approval pending con treo => nguoi duyet van thay trong danh sach
    // va co the decide tren don da huy.
    await closePendingApprovals(c, 'order', orderId, actor, 'Don da huy');
    await writeAudit(c, actor || 'system', 'update', 'orders', orderId,
      { fulfillment_status: oldFul, status: o.status }, { fulfillment_status: 'cancelled', status: legacy });
    // OUTBOX: AI xac minh hoan kho/huy van don da ghi nhan (cung transaction).
    const cancelledRow = await c.get('SELECT * FROM orders WHERE id=?', [orderId]);
    if (cancelledRow) await require('../../common/order-events').emitOrderEvent(c, cancelledRow, 'order_cancelled');
    return { id: orderId, fulfillment_status: 'cancelled', status: legacy };
  }, conn);
}

/**
 * PHASE 9 (A2/A12): cap nhat truc GIAO HANG tu trang thai van don.
 *
 * Loi: truoc day `setShipment` chi sua dong `shipments`, khong ai day
 * `orders.fulfillment_status` => don khong bao gio toi `delivered` du da giao
 * xong, va `payment_status='paid'` + `delivered` (dieu kien "hoan tat") khong
 * bao gio xay ra. Ham nay la noi DUY NHAT chuyen fulfillment theo van don.
 *
 * Quy tac:
 *   - co van don 'shipping'  => in_progress
 *   - MOI van don 'done'     => delivered
 *   - con van don dang giao  => in_progress (khong tut cap)
 * Khong doi 2 truc con lai; `status` chi la gia tri dan xuat.
 */
async function advanceFulfillmentFromShipments(c, orderId, actor = 'system') {
  const o = await lockOrder(c, orderId);
  if (!o) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
  const cur = String(o.fulfillment_status || '');
  // Chi day tu cac trang thai da release; don huy/tu choi/chua duyet giu nguyen.
  if (!['approved', 'in_progress'].includes(cur)) return { id: orderId, fulfillment_status: cur, changed: false };
  const ships = await c.query('SELECT status FROM shipments WHERE order_id=?', [orderId]);
  const live = ships.filter((s) => s.status !== 'cancelled');
  let next = cur;
  if (live.length && live.every((s) => s.status === 'done')) next = 'delivered';
  else if (ships.some((s) => ['shipping', 'done'].includes(s.status))) next = 'in_progress';
  if (next === cur) return { id: orderId, fulfillment_status: cur, changed: false };
  assertFulfillmentTransition(cur, next);
  const legacy = deriveLegacyStatus(next, o.payment_status);
  const up = await updateIfUnchanged(c, 'orders', 'fulfillment_status=?, status=?', [next, legacy],
    orderId, 'fulfillment_status', o.fulfillment_status == null ? null : o.fulfillment_status);
  if (Number(up?.changes || 0) !== 1) {
    throw new AppError('CONFLICT', 'Don vua bi cap nhat boi giao dich khac — thu lai', 409);
  }
  await writeAudit(c, actor || 'system', 'update', 'orders', orderId,
    { fulfillment_status: cur, status: o.status }, { fulfillment_status: next, status: legacy });
  return { id: orderId, fulfillment_status: next, changed: true };
}

async function refundOrder(conn, orderId, actor, actor_id = null, operationKey = null, amount) {
  const requested = amount === undefined ? undefined : reqIntPos({ amount }, 'amount');
  if ((requested !== undefined || operationKey != null) &&
      (typeof operationKey !== 'string' || !operationKey.trim() || operationKey.length > 128 || operationKey.includes('\0'))) {
    throw new AppError('VALIDATION', 'Cần mã hoàn tiền hợp lệ khi chỉ định số tiền.', 400);
  }
  return withTx(async (c) => {
    const o = await lockOrder(c, orderId);
    if (!o) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
    const financeService = require('../finance/service');
    const key = operationKey == null ? 'order:' + o.id : 'key:' + operationKey;
    // Omitted amount retains the stored request shape for legacy full refunds.
    return financeService.runOperation(c, 'order-refund', key, actor_id ?? actor, { order_id: o.id, amount: requested }, async () => {
      const oldPay = String(o.payment_status || 'unpaid');
      if (!['paid', 'partial'].includes(oldPay) || ['cancelled','refunded','rejected'].includes(o.status) ||
          (o.fulfillment_status != null && !['approved','in_progress','delivered'].includes(o.fulfillment_status))) {
        throw new AppError('VALIDATION', 'Chi refund don da thanh toan (paid/partial)', 400);
      }
      const supplyService = require('../supply/service');
      // [L4] Hang dang giao / da giao => KHONG nhap lai kho tu dong: phai qua
      // luong tra hang (kiem hang, QA, quyet dinh nhap lai).
      const ships = await c.query('SELECT * FROM shipments WHERE order_id=? ORDER BY id FOR UPDATE', [orderId]);
      const outThere = ships.filter((s) => s.status !== 'cancelled' && ['shipping', 'done'].includes(String(s.status)));
      if (outThere.length || o.fulfillment_status === 'delivered') {
        throw new AppError(
          'VALIDATION',
          `Van don ${outThere.map((s) => `${s.id}:${s.status}`).join(', ')} dang giao/da giao — khong the hoan tien truc tiep. Hay tao phieu tra hang (kiem hang ve kho) roi moi hoan tien.`,
          400
        );
      }
      const debts = await c.query("SELECT * FROM debts WHERE order_id=? AND type='receivable' ORDER BY id FOR UPDATE", [orderId]);
      const { paid } = await financeService.orderBalance(c, o);
      if (paid <= 0 || (oldPay === 'paid') !== (paid === Number(o.amount)) ||
          debts.some(d => d.paid == null || Number(d.paid) < 0 || Number(d.paid) > Number(d.amount) ||
            (d.status === 'cancelled' && Number(d.paid) > 0))) {
        throw new AppError('CONFLICT', 'So tien hoan can doi soat lai', 409);
      }
      const refundAmount = requested ?? paid;
      if (refundAmount > paid) throw new AppError('VALIDATION', 'Số tiền hoàn vượt số đã thu còn lại.', 400);
      const full = refundAmount === paid;
      const nextPay = full ? 'refunded' : 'partial';
      assertPaymentTransition(oldPay, nextPay);
      let remaining = refundAmount;
      let firstPaymentId;
      for (const d of debts) {
        if (!remaining) break;
        if (Number(d.paid) > 0) {
          // G.2: ban ghi am chi la BUT TOAN NOI BO. Khong duoc goi la da hoan tien
          // khi chua co bang chung giao dich ngoai (bank_ref / phieu chi).
          const leg = Math.min(Number(d.paid), remaining);
          const reversal = await financeService.reverseReceivable(c, d, o, actor, leg, full ? null : operationKey);
          // A completed refund replays via runOperation above. An existing leg
          // here would leave the current receivable paid while closing the order.
          if (reversal.deduped) throw new AppError('CONFLICT', 'Bút toán hoàn tiền đã tồn tại, cần đối chiếu.', 409);
          firstPaymentId ??= reversal.id;
          remaining -= leg;
        }
      }
      if (remaining || (await financeService.orderBalance(c, o)).paid !== paid - refundAmount)
        throw new AppError('CONFLICT', 'Số dư sau hoàn tiền không khớp sổ đơn hàng.', 409);
      if (full) {
        await supplyService.cancelShipmentsForOrder(c, { order_id: orderId, actor, reason: 'order-refunded' });
        await financeService.queueUnallocatedRefund(c, orderId, actor);
        await supplyService.reverseStockForOrder(c, { order_id: orderId, code: o.code, actor, actor_id });
      }
      const legacy = deriveLegacyStatus(o.fulfillment_status, nextPay);
      // G.2: giu contract payment_status hien co ('refunded') de khong vo CHECK/UI,
      // nhung gan nhan `settlement_evidence='ledger_only'` de verifier va API khong
      // duoc coi but toan am la da chuyen tien that cho khach.
      const up = await updateIfUnchanged(c, 'orders',
        'payment_status=?, status=?', [nextPay, legacy], orderId, 'payment_status',
        o.payment_status == null ? null : o.payment_status);
      if (Number(up?.changes || 0) !== 1) {
        throw new AppError('CONFLICT', 'Don vua bi cap nhat boi giao dich khac — thu lai', 409);
      }
      // G.2: bang chung NOI BO chi la but toan am; khong duoc coi la da chuyen
      // tien cho khach. Luu ro danh muc de verifier/api khong bao "da hoan tien".
      await c.run(
        `INSERT INTO refund_settlement_evidence(order_id,order_code,amount,provider_ref,created_by,note)
         VALUES(?,?,?,?,?,?)`,
        [o.id, o.code, refundAmount, full ? `LEDGER-REFUND-${o.id}` : `LEDGER-PARTIAL-${o.id}-${firstPaymentId}`, actor || 'system',
         `But toan am ${o.code} — can doi chieu bank_ref/phieu chi truoc khi xac nhan da tra tien khach`]
      );
      if (full) await financeService.markDebtCancelled(c, orderId, actor);
      const result = { id: orderId, payment_status: nextPay, status: legacy, settlement_evidence: 'ledger_only',
        refund_amount: refundAmount, paid_remaining: paid - refundAmount };
      await writeAudit(c, actor || 'system', 'update', 'orders', orderId,
        { payment_status: oldPay, status: o.status, paid }, result);
      // The order_refunded playbook verifies a terminal cancellation and stock reversal.
      if (full) {
        const refundedRow = await c.get('SELECT * FROM orders WHERE id=?', [orderId]);
        if (refundedRow) await require('../../common/order-events').emitOrderEvent(c, refundedRow, 'order_refunded', { from: oldPay, settlement_evidence: 'ledger_only' });
      }
      return result;
    });
  }, conn);
}

/**
 * PHASE 4 (A1): tu choi duyet don.
 *   - Don pending_approval CHUA tru kho => chi can huy van don (thuong khong co),
 *     doi trang thai sang rejected va đua tien da nhan vao hang doi hoan.
 *   - Idempotent: goi lai khi da rejected => khong lam gi.
 */
async function rejectOrder(conn, orderId, actor = null, actor_id = null) {
  return withTx(async (c) => {
    const o = await lockOrder(c, orderId);
    if (!o) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
    const oldFul = String(o.fulfillment_status || 'draft');
    if (oldFul === 'rejected') return { id: orderId, fulfillment_status: 'rejected', deduped: true };
    assertFulfillmentTransition(oldFul, 'rejected');
    await assertUnpaidClosure(c, o);
    const supplyService = require('../supply/service');
    const financeService = require('../finance/service');
    // Neu da release (hiem, do duyet bo sung sau) thi phai hoan kho truoc.
    if (o.released_at) {
      await supplyService.reverseStockForOrder(c, { order_id: orderId, code: o.code, actor, actor_id });
      await supplyService.cancelShipmentsForOrder(c, { order_id: orderId, actor, reason: 'order-rejected' });
    }
    const legacy = deriveLegacyStatus('rejected', o.payment_status);
    const up = await updateIfUnchanged(c, 'orders',
      'fulfillment_status=?, status=?', ['rejected', legacy], orderId, 'fulfillment_status',
      o.fulfillment_status == null ? null : o.fulfillment_status);
    if (Number(up?.changes || 0) !== 1) {
      throw new AppError('CONFLICT', 'Don vua bi cap nhat boi giao dich khac — thu lai', 409);
    }
    await financeService.markDebtCancelled(c, orderId, actor);
    // Tien da nhan khi don chua duyet => hang doi hoan (khong nuot).
    await financeService.queueUnallocatedRefund(c, orderId, actor);
    await writeAudit(c, actor || 'system', 'update', 'orders', orderId,
      { fulfillment_status: oldFul }, { fulfillment_status: 'rejected' });
    return { id: orderId, fulfillment_status: 'rejected', status: legacy };
  }, conn);
}

/**
 * [L6] Dong moi approval dang `pending` cua 1 chung tu (cung transaction).
 * Dung state machine cua approvals: `pending -> rejected` (khong xoa dong, de
 * giu vet audit). Ghi decision_note de biet ly do.
 */
async function closePendingApprovals(c, refType, refId, actor, reason) {
  const { nowISO } = require('../../common/db');
  const rows = await c.query("SELECT * FROM approvals WHERE ref_type=? AND ref_id=? AND status='pending'", [refType, refId]);
  for (const ap of rows) {
    const up = await c.run(
      "UPDATE approvals SET status='rejected', decided_at=?, decision_note=? WHERE id=? AND status='pending'",
      [nowISO(), String(reason || 'Chung tu da dong'), ap.id]
    );
    if (Number(up?.changes || 0) === 1) {
      await writeAudit(c, actor || 'system', 'update', 'approvals', ap.id, { status: 'pending' }, { status: 'rejected', reason: String(reason || '') });
    }
  }
  return { closed: rows.length };
}

async function convertLead(conn, leadId, actor) {
  return withTx(async (c) => {
    const lead = await c.get('SELECT * FROM leads WHERE id=?', [leadId]);
    if (!lead) throw new AppError('NOT_FOUND', 'Khong tim thay lead', 404);
    if (lead.stage === 'won' || lead.stage === 'lost') throw new AppError('VALIDATION', 'Lead da chot', 400);
    // PHASE 6 (A11): ma khach khong dua vao dong ho.
    const code = require('../../common/codes').newBusinessCode('KH', 6);
    let customerId;
    const exist = await c.get('SELECT * FROM customers WHERE phone=?', [lead.phone]);
    if (exist) customerId = exist.id;
    else {
      const r = await c.run('INSERT INTO customers(code,name,phone,type,owner_employee_id) VALUES(?,?,?,?,?)', [code, lead.name, lead.phone, 'retail', lead.owner_employee_id]);
      customerId = insertedId(r, 'customers');
      // Phase 3: gan phong ban cho KH vua tao.
      const custDept = await resolveResourceDept(c, 'customers', { ownerEmployeeId: lead.owner_employee_id });
      await setBusinessScope(c, 'customers', customerId, custDept, lead.owner_employee_id);
    }
    await c.run('UPDATE leads SET stage=? WHERE id=?', ['won', leadId]);
    await writeAudit(c, actor || 'system', 'update', 'leads', leadId, { stage: lead.stage }, { stage: 'won', customer_id: customerId });
    return { customer_id: customerId, lead_id: leadId };
  }, conn);
}

module.exports = {
  createOrder, setOrderPaid, cancelOrder, refundOrder, convertLead,
  releaseOrder, rejectOrder, allocateUnallocated, deriveLegacyStatus, assertOrderContract,
  advanceFulfillmentFromShipments,
  ORDER_FLOW, ORDER_STATES, assertOrderTransition, orderTransitionPath, APPROVED_REVENUE_SQL,
  GROSS_REVENUE_SQL, REFUNDED_REVENUE_SQL, revenue30d,
  FULFILLMENT_FLOW, PAYMENT_FLOW, assertFulfillmentTransition, assertPaymentTransition,
};
