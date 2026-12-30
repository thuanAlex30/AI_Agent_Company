const express = require('express');
const { authenticate, requirePerm, actorId } = require('../common/auth');
const { ok, fail, AppError } = require('../common/errors');
const { all, get, tx, insertedId } = require('../common/db');
const { reqStr, reqIntPos, reqCode, optionalDate } = require('../common/validate');
const { writeAudit } = require('../common/audit');
const notify = require('../common/notify');
const {
  requireScoped, scopedList, assertBusinessScope, enforceDept,
  setBusinessScope, scopeFilter,
} = require('../common/scope');
const supplyService = require('../modules/supply/service');
const db = require('../common/db');

const router = express.Router();
router.use(authenticate);

// GET /products — catalog noi bo: doc TOAN BO la OK (chinh sach).
router.get('/products', requireScoped('products.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'stock_moves', `SELECT p.*, COALESCE(s.stock,0) AS stock FROM products p
      LEFT JOIN (SELECT product_sku, SUM(qty) AS stock FROM stock_moves GROUP BY product_sku) s
      ON s.product_sku=p.sku ORDER BY p.sku`);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/products', requirePerm('products.write'), async (req, res) => {
  try {
    const sku = reqCode(req.body, 'sku');
    const name = reqStr(req.body, 'name', { max: 200 });
    const price = reqIntPos(req.body, 'price');
    const cost = reqIntPos(req.body, 'cost');
    // P1-14: tx + audit (INV-2: audit phai cung tx voi du lieu nghiep vu).
    const out = await tx(async (c) => {
      // BUG (PG-DB-01): `products` khoa chinh la `sku` (TEXT), KHONG co cot `id`.
      // `insertedId()` se nem loi fail-fast tren PG (adapter tra null vi
      // `RETURNING id` khong ap dung) => route 500 khong tao duoc san pham.
      // Audit stores the original SKU in record_key.
      const r = await c.run('INSERT INTO products(sku,name,price,cost) VALUES(?,?,?,?)', [sku, name, price, cost]);
      if (!r.changes) throw new AppError('VALIDATION', 'Khong tao duoc san pham', 400);
      await writeAudit(c, req.user.username, 'create', 'products', sku, null, { sku, name, price, cost });
      return { id: sku, sku };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

function stockHandler(type) {
  return async (req, res) => {
    try {
      enforceDept(req.user, 'supply', 'stock');
      const qty = type === 'adjust' ? req.body.qty : reqIntPos(req.body, 'qty');
      if (type === 'adjust' && !req.headers['idempotency-key']?.trim())
        throw new AppError('VALIDATION', 'Thiếu Idempotency-Key.', 400);
      return ok(res, await supplyService.moveStock(null, {
        sku: reqCode(req.body, 'sku'), type, qty: type === 'out' ? -qty : qty,
        ref_code: reqStr(req.body, 'ref_code', { optional: type !== 'adjust', max: 200 }) ?? null,
        created_by: actorId(req.user), actor: req.user.username,
        idempotency_key: req.headers['idempotency-key'] || null,
      }));
    } catch (e) { return fail(res, e); }
  };
}
router.post('/stock/in', requireScoped('stock.write'), stockHandler('in'));
router.post('/stock/out', requireScoped('stock.write'), stockHandler('out'));
router.post('/stock/adjust', requireScoped('stock.write'), stockHandler('adjust'));

router.get('/stock/movements', requireScoped('ops.alerts.read'), async (req, res) => {
  try {
    enforceDept(req.user, 'supply', 'stock');
    const page = reqIntPos(req.query, 'page', { optional: true }) ?? 1;
    const limit = Math.min(100, reqIntPos(req.query, 'limit', { optional: true }) ?? 20);
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) throw new AppError('VALIDATION', 'Trang không hợp lệ.', 400);
    const rows = await scopedList(null, req.user, 'stock_moves',
      `SELECT s.id,s.product_sku,s.type,s.qty,s.ref_code,s.created_at,s.order_id,COUNT(*) OVER() AS total
       FROM stock_moves s ORDER BY s.id DESC LIMIT ? OFFSET ?`, [limit, offset]);
    const total = rows[0]?.total ?? (offset ? (await scopedList(null, req.user, 'stock_moves',
      'SELECT COUNT(*) AS total FROM stock_moves s'))[0]?.total : 0);
    return ok(res, { items: rows.map(({ total, ...item }) => item), page, limit, total });
  } catch (e) { return fail(res, e); }
});

// Phase 3: ops/alerts — ton kho thuoc phong ban supply/ops => loc theo scope.
// `products` khong co `id` => khong JOIN resource_dept truc tiep; tach phan ton
// kho (stock_moves, co resource_dept) roi ghep voi danh muc products.
router.get('/ops/alerts', requireScoped('ops.alerts.read'), async (req, res) => {
  try {
    enforceDept(req.user, 'supply', 'stock');
    const moves = await scopedList(null, req.user, 'stock_moves',
      'SELECT s.product_sku AS sku, SUM(s.qty) AS qty FROM stock_moves s GROUP BY s.product_sku');
    const stock = new Map();
    for (const m of moves) {
      const k = m.sku;
      stock.set(k, (stock.get(k) ?? 0) + Number(m.qty));
    }
    const products = await all('SELECT sku, name, stock_alert FROM products ORDER BY sku');
    const rows = products
      .map((p) => ({ sku: p.sku, name: p.name, stock_alert: p.stock_alert, stock: stock.get(p.sku) ?? 0 }))
      .filter((r) => r.stock <= Number(r.stock_alert));
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.get('/suppliers', requireScoped('suppliers.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'suppliers',
      'SELECT s.* FROM suppliers s ORDER BY s.id DESC LIMIT 200');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/suppliers', requireScoped('po.write'), async (req, res) => {
  try {
    enforceDept(req.user, 'supply', 'supplier');
    const code = reqCode(req.body, 'code');
    const name = reqStr(req.body, 'name', { max: 200 });
    // Phase 3: ghi resource_dept (supplier thuoc phong ban supply) + audit trong
    // CUNG transaction (GOV-01).
    const out = await tx(async (c) => {
      const r = await c.run('INSERT INTO suppliers(code,name,phone) VALUES(?,?,?)', [code, name, reqStr(req.body, 'phone', { optional: true }) ?? null]);
      const id = insertedId(r, 'suppliers');
      await setBusinessScope(c, 'suppliers', id, 'supply');
      await writeAudit(c, req.user.username, 'create', 'suppliers', id, null, { code, name });
      return { id, code };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.get('/purchase-orders', requireScoped('purchase_orders.read'), async (req, res) => {
  try {
    // Read approval and outstanding lines at the same snapshot. Only resolve
    // quantities for the bounded set of orders visible to the current actor.
    const rows = await db.tx(async c => {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const orders = await scopedList(c, req.user, 'purchase_orders',
        'SELECT p.id,p.code,p.supplier_id,p.amount,p.status,p.need_date,p.created_by,p.created_at,p.updated_at FROM purchase_orders p ORDER BY p.id DESC LIMIT 200');
      if (!orders.length) return [];
      const byId = new Map(orders.map(po => [String(po.id), []]));
      const items = await c.query(`SELECT purchase_order_id,sku,qty,received_qty FROM purchase_order_quantities
        WHERE purchase_order_id=ANY(?::bigint[]) ORDER BY purchase_order_id,sku`, [orders.map(po => po.id)]);
      for (const { purchase_order_id, ...item } of items) byId.get(String(purchase_order_id)).push(item);
      return orders.map(po => ({ ...po, items:byId.get(String(po.id)) }));
    });
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/purchase-orders', requireScoped('po.write'), async (req, res) => {
  try {
    enforceDept(req.user, 'supply', 'purchase order');
    const supplier_id = reqIntPos(req.body, 'supplier_id', { optional: true }) ?? null;
    const input = {
      code: reqCode(req.body, 'code'), supplier_id, items:req.body?.items,
      amount: reqIntPos(req.body, 'amount'), need_date: optionalDate(req.body, 'need_date'),
      created_by: actorId(req.user), actor: req.user.username,
      idempotency_key: req.headers['idempotency-key'] || null,
    };
    return ok(res, await db.tx(async c => {
      if (supplier_id) await assertBusinessScope(c, req.user, 'suppliers', supplier_id);
      return supplyService.createPO(c, input);
    }));
  } catch (e) { return fail(res, e); }
});
router.post('/purchase-orders/:id/receive', requireScoped('po.write'), async (req, res) => {
  try {
    // Phase 3 (P0-4): khong nhan PO cua phong ban khac.
    const id = reqIntPos(req.params, 'id');
    return ok(res, await db.tx(async c => {
      await assertBusinessScope(c, req.user, 'purchase_orders', id);
      return supplyService.receivePO(c, id, {
        items: req.body?.items, actor: req.user.username, actor_id: actorId(req.user),
        idempotency_key: req.headers['idempotency-key'] || null,
      });
    }));
  } catch (e) { return fail(res, e); }
});

router.get('/shipments', requireScoped('shipments.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'shipments',
      'SELECT s.* FROM shipments s ORDER BY s.id DESC LIMIT 200');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/shipments', requireScoped('shipments.write'), async (req, res) => {
  try {
    // Phase 3 (P0-4): van don thuoc don => don phai trong scope.
    const order_id = reqIntPos(req.body, 'order_id');
    await assertBusinessScope(null, req.user, 'orders', order_id);
    return ok(res, await supplyService.createShipment(null, { order_id, carrier: reqStr(req.body, 'carrier', { optional: true }) ?? null, created_by: actorId(req.user), actor: req.user.username }));
  } catch (e) { return fail(res, e); }
});
router.patch('/shipments/:id', requireScoped('shipments.write'), async (req, res) => {
  try {
    // Phase 3 (P0-4): IDOR — doi URL id van don cua phong ban khac.
    const id = reqIntPos(req.params, 'id');
    await assertBusinessScope(null, req.user, 'shipments', id);
    const shipBefore = await get('SELECT * FROM shipments WHERE id=?', [id]);
    const out = await supplyService.setShipment(null, id, {
      status: reqStr(req.body, 'status', { enum: ['shipping', 'done', 'failed', 'cancelled'] }),
      tracking_code: reqStr(req.body, 'tracking_code', { optional: true }) ?? null, carrier: reqStr(req.body, 'carrier', { optional: true }) ?? null,
    }, req.user.username);
    // REALTIME: bao trang thai van don cho kho trong scope (loi thong bao khong
    // lam hong nghiep vu da commit).
    if (shipBefore && out) {
      try {
        await tx(async (c) => notify.onShipmentUpdated(c, {
          shipment: shipBefore, status: out.status, actorUsername: req.user.username,
        }));
        await notify.flushOutbox();
      } catch (notifyErr) {
        require('../common/logger').warn('thong bao van don that bai', { msg: String(notifyErr.message || notifyErr).slice(0, 200) });
      }
    }
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.get('/qa-checks', requireScoped('qa.checks.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'qa_checks',
      'SELECT q.* FROM qa_checks q ORDER BY q.id DESC LIMIT 200');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/qa-checks', requireScoped('qa.write'), async (req, res) => {
  try {
    const refType = reqStr(req.body, 'ref_type', { enum: ['order', 'shipment', 'product'] });
    const refId = refType === 'product' ? reqStr(req.body, 'ref_id') : reqIntPos(req.body, 'ref_id');
    // P2-21 / DATA-08: phai validate `ref_id` TON TAI theo `ref_type` (route
    // truoc day INSERT thang, bo qua validate cua service `qaService.create`):
    //   - `ref_type='product'` -> `ref_id` la SKU (TEXT), kiem tra bang `sku`
    //   - `ref_type='order'|'shipment'` -> `ref_id` la ID (so)
    // => dung service (co validate + audit trong cung tx).
    const qaService = require('../modules/qa/service');
    // Phase 3: QA thuoc phong ban qa; ghi resource_dept + audit trong cung tx.
    const out = await tx(async (c) => {
      // A.3: tham chieu cua QA check (order/shipment) phai nam trong scope.
      if (refType === 'order' || refType === 'shipment') {
        await assertBusinessScope(c, req.user, refType === 'order' ? 'orders' : 'shipments', refId);
      }
      const r = await qaService.create(c, {
        ref_type: refType, ref_id: refId,
        result: reqStr(req.body, 'result', { enum: ['pass', 'fail'] }),
        defect: reqStr(req.body, 'defect', { optional: true }) ?? null,
        checker: actorId(req.user), actor: req.user.username,
      });
      await setBusinessScope(c, 'qa_checks', r.id, 'qa');
      return r;
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.get('/sop-tasks', requireScoped('sop.read'), async (req, res) => {
  try {
    // sop_tasks co cot dept_code that -> scopeFilter (fail-closed).
    const rows = scopeFilter(req.user, await all('SELECT * FROM sop_tasks ORDER BY id DESC LIMIT 200'), 'dept_code');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/sop-tasks', requireScoped('sop.write'), async (req, res) => {
  try {
    const dept = reqStr(req.body, 'dept_code');
    // Phase 3: chi tao SOP trong phong ban trong scope.
    enforceDept(req.user, dept, 'SOP');
    const title = reqStr(req.body, 'title', { max: 300 });
    const owner = reqIntPos(req.body, 'owner', { optional: true }) ?? null;
    const dueDate = optionalDate(req.body, 'due_date');
    // GOV-01: ghi du lieu + audit trong CUNG transaction.
    const out = await tx(async (c) => {
      const r = await c.run('INSERT INTO sop_tasks(dept_code,title,owner,due_date,status) VALUES(?,?,?,?,\'todo\')',
        [dept, title, owner, dueDate]);
      const id = insertedId(r, 'sop_tasks');
      await setBusinessScope(c, 'sop_tasks', id, dept);
      await writeAudit(c, req.user.username, 'create', 'sop_tasks', id, null, { dept, title });
      return { id };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

module.exports = router;
