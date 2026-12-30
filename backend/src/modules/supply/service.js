const { AppError } = require('../../common/errors');
const { reqIntPos, reqStr, optionalDate } = require('../../common/validate');
const { writeAudit } = require('../../common/audit');
const { asNumericId, insertedId } = require('../../common/db');
const { setBusinessScope, resolveResourceDept } = require('../../common/scope');

async function withTx(fn, conn) {
  const db = require('../../common/db');
  if (conn && typeof conn.run === 'function') return fn(conn);
  return db.tx(fn);
}

// NOTE: supply so huu products/purchase_orders/shipments/stock_moves/sop_tasks/suppliers.
// Payable di qua financeService.createPayable (khong INSERT bang cua finance).

// The order_items foreign key already holds KEY SHARE. NO KEY UPDATE
// serializes stock writers without forcing concurrent checkouts to upgrade
// each other's foreign-key locks. Read the sum in a NEW statement after waiting.
async function lockStockSku(c, sku) {
  const row = await c.get('SELECT sku FROM products WHERE sku=? FOR NO KEY UPDATE', [sku]);
  if (!row) throw new AppError('NOT_FOUND', 'Không tìm thấy sản phẩm.', 404);
}

async function readOnhand(c, sku) {
  if (typeof c.lock === 'function') await lockStockSku(c, sku);
  const row = await c.get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', [sku]);
  const qty = Number(row?.s ?? 0);
  if (!Number.isSafeInteger(qty)) throw new AppError('CONFLICT', 'Tồn kho vượt giới hạn số nguyên an toàn.', 409);
  return qty;
}

// Phase 1 (P0-1): quy uoc moi cho signature:
//   - `created_by` = ID NGUOI (SO) -> cot BIGINT
//   - `actor`      = USERNAME (TEXT) -> audit_log.actor
// Mac dinh created_by = null (nghiep vu tu dong: cron/webhook/storefront).
async function moveStock(conn, { sku, type, qty, ref_code = null, created_by = null, actor = null, idempotency_key = null, reversal_of = null, order_id = null }) {
  return withTx(async (c) => {
    sku = reqStr({ sku }, 'sku');
    if (typeof qty === 'string' && /^-?[0-9]+$/.test(qty.trim())) qty = Number(qty);
    if (!Number.isSafeInteger(qty) || qty === 0) {
      throw new AppError('VALIDATION', 'Số lượng kho phải là số nguyên khác 0', 400, { fields: ['qty'] });
    }
    if (!['in', 'out', 'adjust'].includes(type)) throw new AppError('VALIDATION', 'type kho khong hop le', 400);
    if (type === 'in' && qty <= 0) throw new AppError('VALIDATION', 'in phai qty>0', 400);
    if (type === 'out' && qty >= 0) throw new AppError('VALIDATION', 'out phai qty<0', 400);
    if (order_id != null && (order_id = asNumericId(order_id)) == null)
      throw new AppError('VALIDATION', 'Mã đơn hàng không hợp lệ.', 400);
    if (reversal_of != null && (reversal_of = asNumericId(reversal_of)) == null)
      throw new AppError('VALIDATION', 'Mã biến động kho không hợp lệ.', 400);
    const sameMove = row => row.product_sku === sku && Number(row.qty) === qty && row.type === type &&
      row.ref_code === ref_code && String(row.reversal_of) === String(reversal_of) &&
      String(row.order_id) === String(order_id) && (order_id != null || String(row.created_by) === String(created_by));
    if (idempotency_key) {
      // A retry can arrive while the first writer is still waiting for the SKU.
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', ['stock:' + idempotency_key]);
      const dup = await c.get('SELECT * FROM stock_moves WHERE idempotency_key=?', [idempotency_key]);
      if (dup) {
        if (!sameMove(dup)) {
          throw new AppError('CONFLICT', 'Idempotency-Key da dung cho bien dong kho khac', 409);
        }
        return { id: dup.id, deduped: true };
      }
    }
    // PHASE 5 (A3): 1 move goc chi bi dao 1 lan (UNIQUE reversal_of).
    if (reversal_of) {
      const original = await c.lock('SELECT * FROM stock_moves WHERE id=?', [reversal_of]);
      const sourceOrder = original?.order_id ?? (await c.get('SELECT order_id FROM order_stock_moves WHERE id=?', [reversal_of]))?.order_id;
      if (!original || original.reversal_of != null || original.product_sku !== sku || original.type !== 'out' ||
          type !== 'in' || qty !== -Number(original.qty) || order_id == null || String(sourceOrder) !== String(order_id)) {
        throw new AppError('CONFLICT', 'Bút toán đảo không khớp lần xuất kho.', 409);
      }
      const dupRev = await c.get('SELECT * FROM stock_moves WHERE reversal_of=?', [reversal_of]);
      if (dupRev && !sameMove(dupRev)) throw new AppError('CONFLICT', 'Lần xuất kho đã được đảo với nội dung khác.', 409);
      if (dupRev) return { id: dupRev.id, deduped: true };
    }
    // PHASE 5 (A6): moi move AM ('out' va 'adjust' am) deu phai giu onhand >= 0.
    // Truoc day chi 'out' duoc kiem tra => adjust am co the day ton kho xuong am.
    // Khoa dong SKU cho ca 'in'/'adjust' de ton kho doc/ghi atomic.
    if (type === 'out' || (type === 'adjust' && qty < 0)) {
      const onhand = await readOnhand(c, sku);
      if (onhand + qty < 0) throw new AppError('STOCK_SHORTAGE', `Kho khong du ${sku} (ton ${onhand})`, 409);
    } else {
      // khoa dong san pham de dong bo voi cac giao dich tru kho cung SKU.
      await lockStockSku(c, sku);
    }
    const r = await c.run(
      'INSERT INTO stock_moves(product_sku,type,qty,ref_code,created_by,idempotency_key,reversal_of,order_id) VALUES(?,?,?,?,?,?,?,?)',
      [sku, type, qty, ref_code, created_by, idempotency_key, reversal_of || null, order_id]
    );
    const id = insertedId(r, 'stock_moves');
    // Phase 3: stock_moves thuoc phong ban supply.
    await setBusinessScope(c, 'stock_moves', id, 'supply');
    await writeAudit(c, actor || 'system', 'create', 'stock_moves', id, null, { sku, type, qty, ref_code, order_id, reversal_of: reversal_of || null });
    return { id };
  }, conn);
}

/**
 * PHASE 4/5 (A1/A3): xuat kho cho don hang — DUNG CHUNG cho ERP va storefront
 * (explode combo o dung MOT noi => het lech kenh).
 * Gop dong trung SKU truoc khi tru (A5); idempotency theo ref_code+sku+lineNo.
 */
async function issueStockForOrder(conn, { order_id, code, created_by = null, actor = null, idempotency_key = null }) {
  return withTx(async (c) => {
    const lines = await c.query(`SELECT i.product_sku, i.qty, p.is_combo, pc.child_sku, pc.qty AS part_qty
      FROM order_items i JOIN products p ON p.sku=i.product_sku
      LEFT JOIN product_combos pc ON p.is_combo AND pc.parent_sku=p.sku
      WHERE i.order_id=? ORDER BY i.id`, [order_id]);
    if (!lines.length) throw new AppError('VALIDATION', `Don ${code} khong co dong hang`, 400);
    // Gop theo SKU (A5) — 2 dong cung SKU 3+4 => tru dung 7.
    const agg = new Map();
    for (const ln of lines) {
      const sku = ln.is_combo ? ln.child_sku : ln.product_sku;
      if (!sku) throw new AppError('VALIDATION', `Combo ${ln.product_sku} chua cau hinh thanh phan`, 400);
      const qty = Number(ln.qty) * (ln.is_combo ? Number(ln.part_qty) : 1);
      if (!Number.isSafeInteger(qty) || qty <= 0) throw new AppError('VALIDATION', 'Số lượng xuất kho không hợp lệ.', 400);
      const total = (agg.get(sku) ?? 0) + qty;
      if (!Number.isSafeInteger(total)) throw new AppError('VALIDATION', 'Tổng số lượng quá lớn.', 400);
      agg.set(sku, total);
    }
    // Sap xep alphabet => thu tu khoa on dinh (tranh deadlock).
    const sorted = [...agg.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    let lineNo = 0;
    for (const [sku, qty] of sorted) {
      lineNo++;
      if (qty <= 0) continue;
      const keyBase = idempotency_key || `ord-${order_id}`;
      await moveStock(c, {
        sku, type: 'out', qty: -Math.abs(qty), ref_code: code, order_id,
        created_by, actor, idempotency_key: `stk-${keyBase}-${sku}-${lineNo}`,
      });
    }
    return { issued: lineNo };
  }, conn);
}

/**
 * PHASE 4/5 (A3): hoan kho cho don theo LEDGER — dao dung nhung move goc
 * chua bi dao (KHONG tinh lai tu order_items => khong lech khi don da dao).
 */
async function reverseStockForOrder(conn, { order_id, code, actor = null, actor_id = null }) {
  return withTx(async (c) => {
    const rows = await c.query(
      `SELECT m.* FROM order_stock_moves m
       WHERE m.order_id = ?
         AND m.type='out' AND m.qty<0
         AND m.reversal_of IS NULL
         AND NOT EXISTS (SELECT 1 FROM stock_moves r WHERE r.reversal_of = m.id)
       ORDER BY m.id`,
      [order_id]
    );
    let n = 0;
    for (const m of rows.sort((a,b) => String(a.product_sku).localeCompare(String(b.product_sku)))) {
      const revQty = -Number(m.qty);
      if (!revQty) continue;
      const result = await moveStock(c, {
        sku: m.product_sku,
        type: revQty > 0 ? 'in' : 'out',
        qty: revQty,
        ref_code: `REV-${code}`, order_id,
        created_by: actor_id, actor,
        idempotency_key: `rev-${m.id}`,
        reversal_of: m.id,
      });
      if (!result.deduped) n++;
    }
    return { reversed: n, order_id };
  }, conn);
}

/** PHASE 4 (A4): huy cac van don chua giao cua don hang. */
async function cancelShipmentsForOrder(conn, { order_id, actor = null, reason = 'order-cancelled' }) {
  return withTx(async (c) => {
    const ships = await c.query('SELECT * FROM shipments WHERE order_id=?', [order_id]);
    let n = 0;
    for (const s of ships) {
      if (['done', 'shipping'].includes(String(s.status))) {
        // Dang giao/da giao => cancel se lam mat hang. Phai di luong tra hang.
        throw new AppError('VALIDATION',
          `Don da co van don ${s.status} (id=${s.id}) — khong the huy, hay tao phieu tra hang`, 400);
      }
      if (s.status === 'cancelled') continue;
      const up = await c.run("UPDATE shipments SET status='cancelled' WHERE id=? AND status IN ('pending','failed')", [s.id]);
      if (Number(up?.changes || 0) === 1) {
        await writeAudit(c, actor || 'system', 'update', 'shipments', s.id, { status: s.status }, { status: 'cancelled', reason });
        n++;
      }
    }
    return { cancelled: n };
  }, conn);
}


async function createShipment(conn, { order_id, carrier = null, created_by = null, actor = null, dept = null }) {
  return withTx(async (c) => {
    const o = await c.lock('SELECT * FROM orders WHERE id=?', [order_id]);
    if (!o) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
    // PHASE 4 (A4): chi tao van don cho don DA DUYET (chua duyet khong duoc giao).
    const ful = String(o.fulfillment_status || '');
    if (o.payment_status === 'refunded' || !['approved', 'in_progress'].includes(ful)) {
      throw new AppError('VALIDATION', `Don ${o.code} chua duyet (${ful}) — khong tao van don`, 400);
    }
    const ex = await c.get('SELECT * FROM shipments WHERE order_id=? ORDER BY id DESC LIMIT 1', [order_id]);
    if (ex && ['pending', 'shipping'].includes(ex.status)) return { id: ex.id, deduped: true };
    const r = await c.run("INSERT INTO shipments(order_id,carrier,status,ship_fee,attempt) VALUES(?,?,'pending',0,1)", [order_id, carrier]);
    const id = insertedId(r, 'shipments');
    // Phase 3: shipment theo don (neu co) — fallback supply.
    const shipDept = dept || await resolveResourceDept(c, 'shipments', { orderId: order_id });
    await setBusinessScope(c, 'shipments', id, shipDept);
    await writeAudit(c, actor || 'system', 'create', 'shipments', id, null, { order_id });
    return { id };
  }, conn);
}

const SHIP_FLOW = { pending: ['shipping', 'cancelled'], shipping: ['done', 'failed'], failed: ['shipping', 'cancelled'] };

async function setShipment(conn, id, { status, tracking_code = null, carrier = null }, actor) {
  return withTx(async (c) => {
    // Lock the order first, as cancellation and refund do.
    const peek = await c.get('SELECT order_id FROM shipments WHERE id=?', [id]);
    if (!peek) throw new AppError('NOT_FOUND', 'Khong tim thay van don', 404);
    if (peek.order_id != null) {
      const parent = await c.lock('SELECT * FROM orders WHERE id=?', [peek.order_id]);
      if (!parent || parent.payment_status === 'refunded' || !['approved','in_progress'].includes(parent.fulfillment_status)) {
        throw new AppError('CONFLICT', 'Trang thai don khong cho phep giao hang', 409);
      }
    }
    const s = await c.lock('SELECT * FROM shipments WHERE id=?', [id]);
    if (s && String(s.order_id) !== String(peek.order_id)) throw new AppError('CONFLICT', 'Van don da doi don hang', 409);
    if (!s) throw new AppError('NOT_FOUND', 'Khong tim thay van don', 404);
    if (!(SHIP_FLOW[s.status] || []).includes(status)) throw new AppError('VALIDATION', `Chuyen ${s.status}->${status} khong hop le`, 400);
    const attempt = status === 'shipping' && s.status === 'failed' ? Number(s.attempt) + 1 : s.attempt;
    await c.run('UPDATE shipments SET status=?, tracking_code=COALESCE(?,tracking_code), carrier=COALESCE(?,carrier), attempt=? WHERE id=?', [status, tracking_code, carrier, attempt, id]);
    await writeAudit(c, actor || 'system', 'update', 'shipments', id, { status: s.status }, { status });
    // PHASE 9 (A2/A12): day truc giao hang cua don theo van don (shipping =>
    // in_progress, moi van don done => delivered). Truoc day khong ai cap nhat
    // => don khong bao gio dat 'delivered'.
    const salesService = require('../sales/service');
    const order = s.order_id
      ? await salesService.advanceFulfillmentFromShipments(c, s.order_id, actor)
      : null;
    // OUTBOX: bao AI biet van don doi trang thai (failed/delayed => mo ticket CSKH).
    if (s.order_id) {
      const orderRow = await c.get('SELECT * FROM orders WHERE id=?', [s.order_id]);
      if (orderRow) {
        await require('../../common/order-events').emitOrderEvent(c, orderRow, 'shipment_status',
          { shipment_id: id, shipment_status: status, from: s.status, tracking_code: tracking_code || s.tracking_code || null },
          { suffix: `${id}:${attempt}:${status}` });
      }
    }
    await require('../../common/notify').onShipmentUpdated(c, {
      shipment: { id, attempt }, status, actorUsername: actor,
    });
    return { id, status, order };
  }, conn);
}

function purchaseQuantities(items) {
  if (!Array.isArray(items) || !items.length) {
    throw new AppError('VALIDATION', 'Cần danh sách hàng (items)', 400, { fields: ['items'] });
  }
  const totals = new Map();
  for (const item of items) {
    const sku = reqStr(item, 'sku');
    const qty = (totals.get(sku) ?? 0) + reqIntPos(item, 'qty');
    if (!Number.isSafeInteger(qty)) throw new AppError('VALIDATION', 'Tổng số lượng không hợp lệ.', 400);
    totals.set(sku, qty);
  }
  return totals;
}

function receiptComplete(ordered, totals) {
  const remaining = new Map();
  for (const row of ordered) {
    const qty = reqIntPos(row, 'qty');
    const received = reqIntPos(row, 'received_qty', { allowZero: true });
    if (received > qty) throw new AppError('CONFLICT', 'Lịch sử nhập hàng không hợp lệ.', 409);
    remaining.set(row.sku, qty - received);
  }
  for (const [sku, qty] of totals) {
    if (!remaining.has(sku) || qty > remaining.get(sku)) {
      throw new AppError('CONFLICT', `Số lượng nhận vượt phần còn lại của ${sku}.`, 409);
    }
    remaining.set(sku, remaining.get(sku) - qty);
  }
  return [...remaining.values()].every(qty => qty === 0);
}

async function createPO(conn, { code, supplier_id = null, amount, items, need_date = null, created_by = null, actor = null, idempotency_key = null }) {
  return withTx(async (c) => {
    code = reqStr({ code }, 'code');
    amount = reqIntPos({ amount }, 'amount');
    supplier_id = reqIntPos({ supplier_id }, 'supplier_id', { optional: true }) ?? null;
    need_date = optionalDate({ need_date }, 'need_date');
    const totals = items === undefined ? new Map() : purchaseQuantities(items);
    if (idempotency_key) {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', ['po-create:' + idempotency_key]);
      const dup = await c.get(`SELECT id, code, supplier_id, amount, need_date::text AS need_date, created_by,
        EXISTS(SELECT 1 FROM purchase_order_items i WHERE i.purchase_order_id=p.id) AS itemized
        FROM purchase_orders p WHERE idempotency_key=?`, [idempotency_key]);
      if (dup) {
        const saved = dup.itemized ? await c.query('SELECT product_sku,qty FROM purchase_order_items WHERE purchase_order_id=?', [dup.id]) : [];
        if (saved.length !== totals.size || saved.some(row => totals.get(row.product_sku) !== Number(row.qty)) ||
            dup.code !== code || String(dup.amount) !== String(amount) || String(dup.supplier_id) !== String(supplier_id)
            || dup.need_date !== need_date || String(dup.created_by) !== String(created_by)) {
          throw new AppError('CONFLICT', 'Khóa yêu cầu đã được dùng cho đơn mua khác', 409);
        }
        return { id: dup.id, deduped: true };
      }
    }
    const r = await c.run(
      "INSERT INTO purchase_orders(code,supplier_id,amount,status,need_date,created_by,idempotency_key) VALUES(?, ?,?, 'draft',?,?,?)",
      [code, supplier_id, amount, need_date, created_by, idempotency_key]
    );
    const id = insertedId(r, 'purchase_orders');
    if (totals.size) {
      const products = await c.query('SELECT sku FROM products WHERE sku=ANY(?::text[]) ORDER BY sku FOR KEY SHARE', [[...totals.keys()]]);
      if (products.length !== totals.size) throw new AppError('VALIDATION', 'Đơn mua có SKU không tồn tại.', 400);
      await c.query('INSERT INTO purchase_order_items(purchase_order_id,product_sku,qty) SELECT ?,* FROM unnest(?::text[],?::bigint[])',
        [id, [...totals.keys()], [...totals.values()]]);
    }
    // Phase 3: PO thuoc phong ban supply.
    await setBusinessScope(c, 'purchase_orders', id, 'supply');
    await writeAudit(c, actor || 'system', 'create', 'purchase_orders', id, null, { code, amount });
    return { id };
  }, conn);
}

async function receivePO(conn, id, { items = [], actor = null, actor_id = null, idempotency_key = null }) {
  return withTx(async (c) => {
    // PHASE 5 (A7): khoa dong PO => 2 lan goi song song khong cung "thay approved".
    const po = typeof c.lock === 'function'
      ? await c.lock('SELECT * FROM purchase_orders WHERE id=?', [id])
      : await c.get('SELECT * FROM purchase_orders WHERE id=?', [id]);
    if (!po) throw new AppError('NOT_FOUND', 'Khong tim thay PO', 404);
    const totals = purchaseQuantities(items);
    const ordered = await c.query('SELECT sku,qty,received_qty FROM purchase_order_quantities WHERE purchase_order_id=?', [id]);
    if (ordered.length && !idempotency_key?.trim()) throw new AppError('VALIDATION', 'Cần khóa yêu cầu cho mỗi lần nhận hàng.', 400);
    const lines = Array.from(totals, ([sku, qty]) => ({ sku, qty }));
    const receipt = { actor_id, items: [...totals].sort(([a], [b]) => a.localeCompare(b)) };
    // Kiem tra dedupe TRUOC khi ket luan 409: retry dung key cua lan dau (mang
    // dut giua chung) la hop le va phai tra lai ket qua cu.
    if (idempotency_key) {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', ['po-receive:' + idempotency_key]);
      const recorded = await c.get(`SELECT purchase_order_id AS id,id AS receipt_id,status,receipt_request=?::jsonb AS same
        FROM purchase_receipts WHERE receipt_key=?
        UNION ALL SELECT id,NULL,'received',receipt_request=?::jsonb FROM purchase_orders WHERE receipt_key=?`,
        [JSON.stringify(receipt), idempotency_key, JSON.stringify(receipt), idempotency_key]);
      if (recorded) {
        if (String(recorded.id) !== String(id) || !recorded.same)
          throw new AppError('CONFLICT', 'Khóa nhận hàng đã dùng cho yêu cầu khác.', 409);
        return { id, status: recorded.status, deduped:true, ...(recorded.receipt_id ? { receipt_id: recorded.receipt_id } : {}),
          ...(recorded.status !== 'received' ? { partial:true } : {}) };
      }
      if (po.receipt_key) throw new AppError('CONFLICT', 'Đơn mua đã được nhận.', 409);
    }
    if (idempotency_key && !ordered.length) {
      // Match the exact line keys and receipt, even when a key contains SQL wildcards.
      const keys = lines.map((it, i) => `po-${idempotency_key}-${it.sku}-${i + 1}`);
      const prior = await c.query("SELECT idempotency_key, ref_code, product_sku, qty, created_by FROM stock_moves WHERE idempotency_key=ANY(?::text[]) OR (ref_code=? AND type='in')", [keys, po.code]);
      if (prior.length) {
        const moves = new Map(prior.map(row => [row.idempotency_key, row]));
        if (po.status !== 'received' || prior.length !== lines.length || !keys.every((key, i) => {
          const row = moves.get(key);
          return row && String(row.created_by ?? null) === String(actor_id) && row.ref_code === po.code && row.product_sku === lines[i].sku && Number(row.qty) === lines[i].qty;
        })) throw new AppError('CONFLICT', 'Du lieu nhan PO khong trung khop', 409);
        return { id, status: po.status, deduped: true };
      }
    }
    // Khong phai retry => PO da nhan thi 409, vi im lang tra "thanh cong" se
    // khien nguoi dung tuong da nhan them hang.
    if (String(po.status) === 'received') {
      throw new AppError('CONFLICT', `PO ${po.code || id} da duoc nhan truoc do`, 409);
    }
    if (['rejected', 'cancelled'].includes(po.status)) throw new AppError('CONFLICT', 'PO da dong', 409);
    if (po.status !== 'approved' && po.status !== 'sent') {
      if (ordered.length) throw new AppError('APPROVAL_REQUIRED', 'Đơn mua chưa được duyệt.', 403);
      const appr = await c.get("SELECT * FROM approvals WHERE ref_type='purchase_order' AND ref_id=? AND status='approved' ORDER BY id DESC LIMIT 1 FOR SHARE", [id]);
      if (!appr) throw new AppError('APPROVAL_REQUIRED', 'PO chua duyet (can approval approved)', 403);
    }
    const complete = !ordered.length || receiptComplete(ordered, totals);
    const receiptId = ordered.length ? insertedId(await c.run(
      'INSERT INTO purchase_receipts(purchase_order_id,receipt_key,receipt_request,status) VALUES(?,?,?::jsonb,?)',
      [id, idempotency_key, JSON.stringify(receipt), complete ? 'received' : po.status]), 'purchase_receipts') : null;
    for (const [i, it] of [...lines.entries()].sort((a, b) => a[1].sku.localeCompare(b[1].sku))) {
      const movement = await moveStock(c, {
        sku: it.sku, type: 'in', qty: it.qty, ref_code: po.code,
        created_by: actor_id, actor,
        // A7: khoa idempotency theo PO => khong the ghi 2 lan cung 1 dong.
        idempotency_key: receiptId ? `receipt-${receiptId}-${i + 1}` : `po-${idempotency_key || po.code}-${it.sku}-${i + 1}`,
      });
      if (movement.deduped) throw new AppError('CONFLICT', 'Biến động kho đã được ghi nhận.', 409);
      if (receiptId) await c.query('INSERT INTO purchase_receipt_items(receipt_id,stock_move_id) VALUES(?,?)', [receiptId, movement.id]);
    }
    if (!complete) {
      await writeAudit(c, actor || 'system', 'update', 'purchase_orders', id, { status:po.status },
        { status:po.status, partial:true, receipt_id:receiptId });
      return { id, status:po.status, partial:true, receipt_id:receiptId };
    }
    // A7: chi chuyen received khi con dung trang thai da doc (CAS, khong ghi de).
    const up = await c.run("UPDATE purchase_orders SET status='received',receipt_key=?,receipt_request=?::jsonb WHERE id=? AND status<>'received'",
      [receiptId ? null : idempotency_key, JSON.stringify(receipt), id]);
    if (Number(up?.changes || 0) !== 1) {
      throw new AppError('CONFLICT', 'PO vua duoc nhan boi giao dich khac', 409);
    }
    await writeAudit(c, actor || 'system', 'update', 'purchase_orders', id, { status: po.status }, { status: 'received' });
    // payable qua module finance (giu bien ownership)
    const financeService = require('../finance/service');
    await financeService.createPayable(c, {
      order_id: null, amount: po.amount, created_by: actor_id, actor,
      // [L12] Truyen idempotency_key => createPayable dedupe theo PO, khong tao
      // cong no thu 2 khi PO duoc nhan lai (retry sau loi mang / rollback mot phan).
      idempotency_key: `payable-po-${id}`,
      note: `Payable ${po.code} [payable-po-${id}]`,
    });
    return { id, status: 'received', ...(receiptId ? { receipt_id:receiptId } : {}) };
  }, conn);
}

module.exports = {
  readOnhand, moveStock, createShipment, setShipment, createPO, receivePO, SHIP_FLOW,
  issueStockForOrder, reverseStockForOrder, cancelShipmentsForOrder,
};
