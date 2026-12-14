'use strict';
// business-graph.js — BUSINESS KNOWLEDGE GRAPH (V15 §9) tren PostgreSQL.
//
// Phan biet RO rang:
//   - Graphify = do thi ma nguon (hieu SOURCE CODE). Khong lien quan file nay.
//   - Business Knowledge Graph = quan he NGHIEP VU (hieu DOANH NGHIEP).
//
// Khong them Neo4j: PostgreSQL hien tai du dap ung (2 bang + index).
// Khong luu ban sao khong dong bo duoc: moi node/edge co:
//   - Entity/relationship identity (node_type+node_key, edge_type+from+to)
//   - Source reference (source_table, source_id)
//   - Validity period (valid_from/valid_to)
//   - Provenance (jsonb: ai/viec gi tao ra)
//   - Department scope
//   - Update strategy: upsert theo identity + dong cac canh khong con thay
//     (last_seen_at < cutoff => valid_to duoc set, khong xoa lich su).
//
// Quan he nghiep vu co y nghia (khong phai danh sach bang):
//   Employee works_in Department, Employee owns Task, Department owns KPI,
//   Customer places Order, Order contains Product, Product requires Inventory,
//   Supplier provides Product, Campaign generates Lead, Lead becomes Opportunity,
//   Opportunity generates Revenue, Expense affects Budget, Decision creates Plan,
//   Plan creates Tasks, Task produces Outcome.
//
// PHAM VI (V15.1): moi truy van do thi deu nhan `sc` (context.scopeInfo).
//   - Kiem tra node goc truoc (fail-closed).
//   - Canh khong co dept_code KHONG duoc tra cho nguoi bi gioi han phong ban
//     (du lieu khong goc duoc phong ban thi khong the khang dinh la duoc phep).
//   - stats() dem theo dung pham vi nguoi xem.

const db = require('../../common/db');

// Khoa advisory cho vong dong bo do thi (khac khoa cron 918273645).
const SYNC_LOCK_KEY = 918273646;

/** Upsert 1 node, tra ve id. */
async function upsertNode(c, { node_type, node_key, label = null, dept_code = null, source_table = null, source_id = null, provenance = null }) {
  await c.run(
    `INSERT INTO business_kg_nodes(node_type,node_key,label,dept_code,source_table,source_id,provenance,last_seen_at)
     VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(node_type,node_key) DO UPDATE SET
       label=COALESCE(excluded.label,business_kg_nodes.label),
       dept_code=COALESCE(excluded.dept_code,business_kg_nodes.dept_code),
       source_table=COALESCE(excluded.source_table,business_kg_nodes.source_table),
       source_id=COALESCE(excluded.source_id,business_kg_nodes.source_id),
       provenance=COALESCE(excluded.provenance,business_kg_nodes.provenance),
       last_seen_at=excluded.last_seen_at,
       valid_to=NULL`,
    [node_type, String(node_key), label, dept_code, source_table, source_id == null ? null : String(source_id),
      provenance ? JSON.stringify(provenance).slice(0, 4000) : null, new Date().toISOString()]
  );
  return { node_type, node_key: String(node_key) };
}

/** Upsert 1 edge (identity = edge_type + 2 dau). */
async function upsertEdge(c, { edge_type, from_type, from_key, to_type, to_key, dept_code = null, source_table = null, source_id = null, provenance = null }) {
  await c.run(
    `INSERT INTO business_kg_edges(edge_type,from_type,from_key,to_type,to_key,dept_code,source_table,source_id,provenance,last_seen_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(edge_type,from_type,from_key,to_type,to_key) DO UPDATE SET
       dept_code=COALESCE(excluded.dept_code,business_kg_edges.dept_code),
       last_seen_at=excluded.last_seen_at, valid_to=NULL`,
    [edge_type, from_type, String(from_key), to_type, String(to_key), dept_code, source_table,
      source_id == null ? null : String(source_id), provenance ? JSON.stringify(provenance).slice(0, 4000) : null,
      new Date().toISOString()]
  );
}

/** Moc dong bo gan nhat (tu du lieu that, khong can bang trang thai rieng). */
async function lastSyncAt() {
  const r = await db.get('SELECT MAX(last_seen_at) m FROM business_kg_nodes');
  return r && r.m ? r.m : null;
}

/**
 * DONG BO tu bang nguon THAT.
 *
 * - `since` (ISO) => chi doc ban ghi thay doi tu moc do (INCREMENTAL). Khong
 *   truyen => batch day du co gioi han (lan dau / sau khi mat du lieu).
 * - Canh khong con xuat hien sau `staleHours` => dong (valid_to) nhung GIU lich su.
 * - Idempotent: chay lai khong tao trung (UNIQUE identity).
 * - dept_code duoc giai tu du lieu that (cot dept_code hoac resource_dept).
 */
async function sync({ staleHours = 24, since = null, limit = 2000, lockKey = null } = {}) {
  const stats = { nodes: 0, edges: 0, closed: 0, mode: since ? 'incremental' : 'full', since: since || null };
  const cap = Math.max(1, Math.min(Number(limit) || 2000, 5000));
  const run = await db.tx(async (c) => {
    // Khoa advisory trong CHINH transaction nay: 2 vong dong bo chong nhau
    // (cron + API) khong duoc chay cung luc, va khoa tu nha khi xong.
    if (lockKey != null) {
      const lock = await c.get('SELECT pg_try_advisory_xact_lock(?) AS ok', [Number(lockKey)]);
      if (!lock || !lock.ok) return false;
    }
    const now = new Date().toISOString();
    const prov = { by: 'business-graph.sync', at: now, mode: stats.mode };
    // Dieu kien thoi gian cho bang co updated_at/created_at (da kiem tra schema).
    const chg = (col) => (since ? ` AND ${col} >= ?` : '');
    const chgP = since ? [since] : [];

    // --- 0) Ban do phong ban cua don va khach (resource_dept la nguon that).
    const orderDept = new Map();
    const rdOrders = await c.query("SELECT record_id, dept_code FROM resource_dept WHERE table_name='orders'");
    for (const r of rdOrders) orderDept.set(Number(r.record_id), r.dept_code);
    const custDept = new Map();
    const rdCust = await c.query("SELECT record_id, dept_code FROM resource_dept WHERE table_name='customers'");
    for (const r of rdCust) custDept.set(Number(r.record_id), r.dept_code);

    // --- 1) Nhan su thuoc phong ban.
    const emps = await c.query(`SELECT id, code, name, dept_code, updated_at FROM employees WHERE dept_code IS NOT NULL AND left_date IS NULL${chg('updated_at')} ORDER BY id LIMIT ?`, [...chgP, cap]);
    const empById = new Map(emps.map((e) => [Number(e.id), e]));
    for (const e of emps) {
      await upsertNode(c, { node_type: 'employee', node_key: e.code, label: e.name, dept_code: e.dept_code, source_table: 'employees', source_id: e.id, provenance: prov });
      await upsertNode(c, { node_type: 'department', node_key: e.dept_code, label: e.dept_code, dept_code: e.dept_code, source_table: 'departments', source_id: e.dept_code, provenance: prov });
      await upsertEdge(c, { edge_type: 'works_in', from_type: 'employee', from_key: e.code, to_type: 'department', to_key: e.dept_code, dept_code: e.dept_code, source_table: 'employees', source_id: e.id, provenance: prov });
      stats.nodes += 2; stats.edges += 1;
    }

    // --- 2) Khach hang dat don; don chua san pham; nhan vien ban don.
    const orders = await c.query(`SELECT id, code, customer_id, employee_id, amount, order_date, updated_at FROM orders WHERE 1=1${chg('updated_at')} ORDER BY id DESC LIMIT ?`, [...chgP, cap]);
    for (const o of orders) {
      const dept = orderDept.get(Number(o.id)) || null;
      await upsertNode(c, { node_type: 'order', node_key: o.code, label: o.code, dept_code: dept, source_table: 'orders', source_id: o.id, provenance: prov });
      if (o.customer_id) {
        const cdept = custDept.get(Number(o.customer_id)) || dept;
        await upsertNode(c, { node_type: 'customer', node_key: `C${o.customer_id}`, dept_code: cdept, source_table: 'customers', source_id: o.customer_id, provenance: prov });
        await upsertEdge(c, { edge_type: 'places', from_type: 'customer', from_key: `C${o.customer_id}`, to_type: 'order', to_key: o.code, dept_code: dept, source_table: 'orders', source_id: o.id, provenance: prov });
        stats.edges += 1;
      }
      if (o.employee_id) {
        const e = empById.get(Number(o.employee_id))
          || await c.get('SELECT code, dept_code FROM employees WHERE id=?', [o.employee_id]);
        if (e) {
          await upsertNode(c, { node_type: 'employee', node_key: e.code, dept_code: e.dept_code, source_table: 'employees', source_id: o.employee_id, provenance: prov });
          await upsertEdge(c, { edge_type: 'sells', from_type: 'employee', from_key: e.code, to_type: 'order', to_key: o.code, dept_code: e.dept_code || dept, source_table: 'orders', source_id: o.id, provenance: prov });
          stats.edges += 1;
        }
      }
      stats.nodes += 1;
    }
    // order_items khong co moc thoi gian rieng => di theo moc cua don.
    const items = await c.query(
      `SELECT oi.order_id, o.code, oi.product_sku FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE 1=1${since ? ' AND o.updated_at >= ?' : ''} ORDER BY oi.id DESC LIMIT ?`, [...chgP, cap * 2]
    );
    for (const it of items) {
      const dept = orderDept.get(Number(it.order_id)) || null;
      await upsertNode(c, { node_type: 'product', node_key: it.product_sku, source_table: 'products', source_id: it.product_sku, provenance: prov });
      await upsertEdge(c, { edge_type: 'contains', from_type: 'order', from_key: it.code, to_type: 'product', to_key: it.product_sku, dept_code: dept, source_table: 'order_items', source_id: it.order_id, provenance: prov });
      stats.edges += 1;
    }

    // --- 3) San pham can ton kho va nha cung cap cung cap.
    // stock_moves chi co created_at (khong co updated_at, khong co dept) =>
    // canh requires khong gan duoc phong ban: khong tra cho nguoi bi gioi han.
    const stock = await c.query(`SELECT product_sku FROM stock_moves WHERE 1=1${chg('created_at')} GROUP BY product_sku LIMIT ?`, [...chgP, cap]);
    for (const s of stock) {
      await upsertNode(c, { node_type: 'inventory', node_key: s.product_sku, source_table: 'stock_moves', provenance: prov });
      await upsertEdge(c, { edge_type: 'requires', from_type: 'product', from_key: s.product_sku, to_type: 'inventory', to_key: s.product_sku, source_table: 'stock_moves', provenance: prov });
      stats.edges += 1;
    }
    const pos = await c.query(`SELECT id, code, supplier_id FROM purchase_orders WHERE supplier_id IS NOT NULL${chg('updated_at')} ORDER BY id DESC LIMIT ?`, [...chgP, cap]);
    for (const p of pos) {
      await upsertNode(c, { node_type: 'supplier', node_key: `S${p.supplier_id}`, dept_code: 'supply', source_table: 'suppliers', source_id: p.supplier_id, provenance: prov });
      await upsertNode(c, { node_type: 'purchase_order', node_key: p.code, dept_code: 'supply', source_table: 'purchase_orders', source_id: p.id, provenance: prov });
      await upsertEdge(c, { edge_type: 'supplies', from_type: 'supplier', from_key: `S${p.supplier_id}`, to_type: 'purchase_order', to_key: p.code, dept_code: 'supply', source_table: 'purchase_orders', source_id: p.id, provenance: prov });
      stats.edges += 1;
    }

    // --- 4) Chien dich tao lead; lead thanh co hoi/doanh thu.
    const leads = await c.query(`SELECT id, name, campaign_id, stage FROM leads WHERE campaign_id IS NOT NULL${chg('updated_at')} LIMIT ?`, [...chgP, cap]);
    for (const l of leads) {
      await upsertNode(c, { node_type: 'campaign', node_key: `M${l.campaign_id}`, dept_code: 'marketing', source_table: 'campaigns', source_id: l.campaign_id, provenance: prov });
      await upsertNode(c, { node_type: 'lead', node_key: `L${l.id}`, label: l.name, dept_code: 'sales', source_table: 'leads', source_id: l.id, provenance: prov });
      await upsertEdge(c, { edge_type: 'generates', from_type: 'campaign', from_key: `M${l.campaign_id}`, to_type: 'lead', to_key: `L${l.id}`, dept_code: 'marketing', source_table: 'leads', source_id: l.id, provenance: prov });
      if (l.stage === 'won') {
        await upsertEdge(c, { edge_type: 'becomes_revenue', from_type: 'lead', from_key: `L${l.id}`, to_type: 'opportunity', to_key: `L${l.id}`, dept_code: 'sales', source_table: 'leads', source_id: l.id, provenance: prov });
      }
      stats.edges += 1;
    }

    // --- 5) Chi phi anh huong ngan sach phong ban (resource_dept).
    const exp = await c.query(
      `SELECT x.id, rd.dept_code FROM expenses x JOIN resource_dept rd ON rd.table_name='expenses' AND rd.record_id=x.id${since ? ' WHERE x.updated_at >= ?' : ''} LIMIT ?`, [...chgP, cap]
    );
    for (const x of exp) {
      await upsertNode(c, { node_type: 'expense', node_key: `E${x.id}`, dept_code: x.dept_code, source_table: 'expenses', source_id: x.id, provenance: prov });
      await upsertEdge(c, { edge_type: 'affects_budget', from_type: 'expense', from_key: `E${x.id}`, to_type: 'department', to_key: x.dept_code, dept_code: x.dept_code, source_table: 'expenses', source_id: x.id, provenance: prov });
      stats.edges += 1;
    }

    // --- 6) Decision -> Plan -> Task -> Outcome (lop AI).
    const decs = await c.query(`SELECT d.id, d.code, d.plan_id, d.dept_code, p.code AS plan_code FROM ai_decisions d LEFT JOIN ai_plans p ON p.id=d.plan_id${since ? ' WHERE d.created_at >= ?' : ''} ORDER BY d.id DESC LIMIT ?`, [...chgP, cap]);
    for (const d of decs) {
      await upsertNode(c, { node_type: 'decision', node_key: d.code, dept_code: d.dept_code, source_table: 'ai_decisions', source_id: d.id, provenance: prov });
      if (d.plan_id && d.plan_code) {
        await upsertNode(c, { node_type: 'plan', node_key: d.plan_code, dept_code: d.dept_code, source_table: 'ai_plans', source_id: d.plan_id, provenance: prov });
        await upsertEdge(c, { edge_type: 'creates', from_type: 'decision', from_key: d.code, to_type: 'plan', to_key: d.plan_code, dept_code: d.dept_code, source_table: 'ai_decisions', source_id: d.id, provenance: prov });
        stats.edges += 1;
      }
      stats.nodes += 1;
    }
    const tks = await c.query(
      `SELECT t.id, t.code, t.status, t.dept_code, t.plan_id, p.code AS plan_code FROM ai_tasks t LEFT JOIN ai_plans p ON p.id=t.plan_id
        ${since ? 'WHERE t.updated_at >= ?' : ''} ORDER BY t.id DESC LIMIT ?`, [...chgP, cap]
    );
    for (const t of tks) {
      await upsertNode(c, { node_type: 'task', node_key: t.code, dept_code: t.dept_code, source_table: 'ai_tasks', source_id: t.id, provenance: prov });
      if (t.plan_code) {
        await upsertNode(c, { node_type: 'plan', node_key: t.plan_code, dept_code: t.dept_code, source_table: 'ai_plans', source_id: t.plan_id, provenance: prov });
        await upsertEdge(c, { edge_type: 'creates', from_type: 'plan', from_key: t.plan_code, to_type: 'task', to_key: t.code, dept_code: t.dept_code, source_table: 'ai_tasks', source_id: t.id, provenance: prov });
        stats.edges += 1;
      }
      if (['completed', 'failed', 'cancelled'].includes(String(t.status))) {
        await upsertEdge(c, { edge_type: 'produces', from_type: 'task', from_key: t.code, to_type: 'outcome', to_key: t.status, dept_code: t.dept_code, source_table: 'ai_tasks', source_id: t.id, provenance: prov });
        stats.edges += 1;
      }
    }

    // --- 7) Dong cac canh/node khong con thay trong thoi gian qua (giu lich su).
    const cutoff = new Date(Date.now() - staleHours * 3600000).toISOString();
    const closed = await c.run('UPDATE business_kg_edges SET valid_to=? WHERE valid_to IS NULL AND last_seen_at < ?', [now, cutoff]);
    stats.closed = Number(closed?.changes || 0);
    const closedNodes = await c.run('UPDATE business_kg_nodes SET valid_to=? WHERE valid_to IS NULL AND last_seen_at < ?', [now, cutoff]);
    stats.closed += Number(closedNodes?.changes || 0);
    return true;
  });
  if (run === false) return { skipped: true, reason: 'mot vong dong bo khac dang chay', mode: stats.mode };
  return stats;
}

/**
 * Dong bo tang dan: moc = lan dong bo truoc (tru 1 gio an toan de khong bo sot
 * ban ghi ghi giua 2 lan chay). Khong co moc => batch day du.
 * Khoa advisory nam trong transaction cua sync() nen khong bao gio chay trung.
 */
async function syncIncremental({ staleHours = 24, overlapHours = 1 } = {}) {
  const last = await lastSyncAt();
  const since = last ? new Date(new Date(last).getTime() - overlapHours * 3600000).toISOString() : null;
  return sync({ staleHours, since, lockKey: SYNC_LOCK_KEY });
}

/**
 * Truy van do thi quanh 1 node (BFS co gioi han do sau) - tra ve canh that.
 *
 * @param {object} p { nodeType, nodeKey, depth, limit, sc }
 *   `sc` = context.scopeInfo(user). Fail-closed:
 *   - node goc ngoai pham vi => nem 403.
 *   - canh co dept_code ngoai pham vi => bo.
 *   - canh khong co dept_code => chi tra cho nguoi co pham vi toan doanh nghiep.
 */
async function neighbors({ nodeType, nodeKey, depth = 2, limit = 100, sc = null }) {
  const root = await db.get('SELECT * FROM business_kg_nodes WHERE node_type=? AND node_key=?', [nodeType, String(nodeKey)]);
  if (!root) {
    const { AppError } = require('../../common/errors');
    throw new AppError('NOT_FOUND', 'Khong tim thay node trong do thi nghiep vu', 404);
  }
  const scopeAll = !sc || sc.all;
  const allowed = new Set(scopeAll ? [] : (sc.depts || []));
  if (!scopeAll && (!root.dept_code || !allowed.has(String(root.dept_code)))) {
    const { AppError } = require('../../common/errors');
    throw new AppError('FORBIDDEN', `Node thuoc phong ban ${root.dept_code || 'khong xac dinh'}, ngoai pham vi cua ban`, 403);
  }
  const edgeVisible = (e) => scopeAll || (e.dept_code != null && allowed.has(String(e.dept_code)));

  const seen = new Set([`${nodeType}:${nodeKey}`]);
  let frontier = [{ type: nodeType, key: String(nodeKey) }];
  const edges = [];
  const maxDepth = Math.max(1, Math.min(Number(depth) || 1, 3));
  const maxEdges = Math.max(1, Math.min(Number(limit) || 100, 200));
  for (let d = 0; d < maxDepth && edges.length < maxEdges; d += 1) {
    const next = [];
    for (const n of frontier) {
      if (edges.length >= maxEdges) break;
      const rows = await db.query(
        `SELECT * FROM business_kg_edges
          WHERE valid_to IS NULL AND ((from_type=? AND from_key=?) OR (to_type=? AND to_key=?))
          ORDER BY id DESC LIMIT ?`, [n.type, n.key, n.type, n.key, maxEdges]
      );
      for (const e of rows) {
        if (edges.length >= maxEdges) break;
        if (!edgeVisible(e)) continue;
        edges.push(e);
        for (const [t, k] of [[e.from_type, e.from_key], [e.to_type, e.to_key]]) {
          const id = `${t}:${k}`;
          if (!seen.has(id)) { seen.add(id); next.push({ type: t, key: k }); }
        }
      }
    }
    frontier = next;
    if (!frontier.length) break;
  }
  return {
    root: { nodeType, nodeKey: String(nodeKey), dept_code: root.dept_code || null },
    nodes: seen.size, edges,
    scope: sc ? { level: scopeAll ? 'enterprise' : 'department', depts: scopeAll ? 'ALL' : sc.depts } : { level: 'enterprise' },
    // Canh bi an vi ngoai pham vi duoc dem de nguoi doc biet du lieu khong day du.
    truncated: edges.length >= maxEdges,
  };
}

/** Thong ke do thi theo dung pham vi nguoi xem (khong phai KPI bia). */
async function stats({ sc = null } = {}) {
  const scopeAll = !sc || sc.all;
  const allowed = scopeAll ? [] : (sc.depts || []);
  if (!scopeAll && !allowed.length) return { nodes: [], edges: [], total_nodes: 0, total_edges: 0, scope: { level: 'department', depts: [] } };
  const ph = allowed.map(() => '?').join(',');
  const n = scopeAll
    ? await db.query('SELECT node_type, COUNT(*) c FROM business_kg_nodes WHERE valid_to IS NULL GROUP BY node_type ORDER BY 2 DESC')
    : await db.query(`SELECT node_type, COUNT(*) c FROM business_kg_nodes WHERE valid_to IS NULL AND dept_code IN (${ph}) GROUP BY node_type ORDER BY 2 DESC`, allowed);
  const e = scopeAll
    ? await db.query('SELECT edge_type, COUNT(*) c FROM business_kg_edges WHERE valid_to IS NULL GROUP BY edge_type ORDER BY 2 DESC')
    : await db.query(`SELECT edge_type, COUNT(*) c FROM business_kg_edges WHERE valid_to IS NULL AND dept_code IN (${ph}) GROUP BY edge_type ORDER BY 2 DESC`, allowed);
  const last = await lastSyncAt();
  return {
    nodes: n, edges: e,
    total_nodes: n.reduce((s, x) => s + Number(x.c), 0),
    total_edges: e.reduce((s, x) => s + Number(x.c), 0),
    last_sync_at: last,
    scope: { level: scopeAll ? 'enterprise' : 'department', depts: scopeAll ? 'ALL' : allowed },
  };
}

/**
 * Ngu canh do thi cho 1 thuc the nghiep vu, dung trong Enterprise Context Engine.
 * Chi lay quan he truc tiep (depth 1) co gioi han, khong tai ca do thi.
 * Tra ve node goc + canh that (kem source/provenance), hoac ly do cu the neu
 * thuc the chua duoc dong bo (khong bia quan he).
 */
async function graphContext(c, { kind, id, sc = null, limit = 25 } = {}) {
  const k = String(kind || '');
  let nodeType = null;
  let nodeKey = null;
  const { AppError } = require('../../common/errors');
  if (k === 'order') {
    const o = await c.get('SELECT code FROM orders WHERE id=?', [id]);
    if (!o) return null;
    nodeType = 'order'; nodeKey = o.code;
  } else if (k === 'customer') {
    if (!Number(id)) throw new AppError('VALIDATION', 'customer id khong hop le', 400);
    nodeType = 'customer'; nodeKey = `C${id}`;
  } else if (k === 'employee') {
    const e = await c.get('SELECT code FROM employees WHERE id=?', [id]);
    if (!e) return null;
    nodeType = 'employee'; nodeKey = e.code;
  } else if (k === 'product') {
    nodeType = 'product'; nodeKey = String(id);
  } else if (k === 'expense') {
    nodeType = 'expense'; nodeKey = `E${id}`;
  } else {
    return null;
  }
  const exists = await c.get('SELECT 1 x FROM business_kg_nodes WHERE node_type=? AND node_key=?', [nodeType, String(nodeKey)]);
  if (!exists) return { available: false, reason: 'chua dong bo vao do thi nghiep vu', node: { nodeType, nodeKey } };
  const nb = await neighbors({ nodeType, nodeKey, depth: 1, limit, sc });
  return {
    available: true, root: nb.root,
    related: nb.edges.map((e) => ({
      edge: e.edge_type,
      from: `${e.from_type}:${e.from_key}`,
      to: `${e.to_type}:${e.to_key}`,
      dept_code: e.dept_code,
      source: e.source_table ? `${e.source_table}#${e.source_id}` : null,
      provenance: e.provenance || null,
    })),
    truncated: nb.truncated,
  };
}

module.exports = { upsertNode, upsertEdge, sync, syncIncremental, lastSyncAt, neighbors, stats, graphContext };
