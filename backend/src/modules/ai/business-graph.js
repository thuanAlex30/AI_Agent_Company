'use strict';
// business-graph.js — BUSINESS KNOWLEDGE GRAPH (V15 §9) tren PostgreSQL.
//
// Phan biet RO rang:
//   - Graphify = do thi ma nguon (hieu SOURCE CODE). Khong lien quan file nay.
//   - Business Knowledge Graph = quan he NGHIEP VU (hieu DOANH NGHIEP).
//
// Khong them Neo4j: PostgreSQL hien tai du dap ung (2 bang + index).
//
// VONG DOI DONG BO (V15.2) — nguyen tac:
//   1. MOI lan upsert phan loai duoc: new / updated / unchanged / reopened.
//   2. KHONG BAO GIO dong node/edge chi vi "khong xuat hien trong batch nay".
//      Batch incremental chi chua ban ghi DA THAY DOI, nen "khong thay" khong
//      phai bang chung "da xoa".
//   3. Chi DONG khi co bang chung: truy van lai NGUON va thay ban ghi khong
//      con (hoac khong con hop le, vd employee da nghi). Do la reconcile().
//   4. Khong xac minh duoc (loi truy van, bang khong co khoa) => giu nguyen va
//      dem vao `unverifiable`, KHONG dong.
//   5. Moc dong bo (watermark) luu trong 1 node meta '__sync__' cua chinh do thi,
//      ghi TRONG CUNG transaction => khong bao gio ghi "thanh cong" truoc commit.
//   6. Khoa advisory transaction-level: 2 instance/cron khong chay trung.
//
// Quan he nghiep vu:
//   Employee works_in Department, Employee sells Order, Department owns KPI,
//   Customer places Order, Order contains Product, Product requires Inventory,
//   Supplier supplies PurchaseOrder, Campaign generates Lead, Lead becomes
//   Opportunity, Expense affects Budget, Decision creates Plan, Plan creates
//   Tasks, Task produces Outcome.
//
// PHAM VI (V15.1): moi truy van do thi deu nhan `sc` (context.scopeInfo).
//   - Kiem tra node goc truoc (fail-closed).
//   - Canh khong co dept_code KHONG duoc tra cho nguoi bi gioi han phong ban.
//   - stats() dem theo dung pham vi nguoi xem.

const db = require('../../common/db');
const logger = require('../../common/logger');

// Khoa advisory cho vong dong bo do thi (khac khoa cron 918273645).
const SYNC_LOCK_KEY = 918273646;
// Node meta luu watermark. Khong phai thuc the nghiep vu: bi loai khoi stats /
// neighbors / graphContext (xem isMeta()).
const META_TYPE = '__sync__';
const META_KEY = 'watermark';

function isMeta(nodeType) { return String(nodeType) === META_TYPE; }

/**
 * Upsert 1 node va phan loai trang thai thuc te.
 * Dung CTE: `prev` doc trang thai TRUOC, `up` thuc hien upsert (data-modifying CTE
 * luon chay het), roi so sanh de biet new / updated / unchanged / reopened.
 * @returns {Promise<string>} 'new' | 'updated' | 'unchanged' | 'reopened'
 */
async function upsertNode(c, { node_type, node_key, label = null, dept_code = null, source_table = null, source_id = null, provenance = null }) {
  const key = String(node_key);
  const sid = source_id == null ? null : String(source_id);
  const prov = provenance ? JSON.stringify(provenance).slice(0, 4000) : null;
  const now = new Date().toISOString();
  const r = await c.get(
    `WITH prev AS (
       SELECT id, label, dept_code, source_table, source_id, valid_to
         FROM business_kg_nodes WHERE node_type=? AND node_key=?
     ), up AS (
       INSERT INTO business_kg_nodes(node_type,node_key,label,dept_code,source_table,source_id,provenance,last_seen_at)
       VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(node_type,node_key) DO UPDATE SET
         label=COALESCE(excluded.label,business_kg_nodes.label),
         dept_code=COALESCE(excluded.dept_code,business_kg_nodes.dept_code),
         source_table=COALESCE(excluded.source_table,business_kg_nodes.source_table),
         source_id=COALESCE(excluded.source_id,business_kg_nodes.source_id),
         provenance=COALESCE(excluded.provenance,business_kg_nodes.provenance),
         last_seen_at=excluded.last_seen_at,
         valid_to=NULL
       RETURNING id
     )
     SELECT p.id AS prev_id, p.valid_to AS prev_valid_to, p.label AS prev_label,
            p.dept_code AS prev_dept, p.source_table AS prev_source_table, p.source_id AS prev_source_id,
            (SELECT COUNT(*) FROM up) AS upserted
       FROM (VALUES (1)) v(x) LEFT JOIN prev p ON TRUE`,
    [node_type, key, node_type, key, label, dept_code, source_table, sid, prov, now]
  );
  if (!r || Number(r.upserted || 0) !== 1) throw new Error(`graph upsert node that bai: ${node_type}:${key}`);
  if (r.prev_id == null) return 'new';
  if (r.prev_valid_to != null) return 'reopened';
  // Provenance chi khac o `at` (bookkeeping) => khong tinh la thay doi nghiep vu.
  const same = String(r.prev_label ?? '') === String(label ?? '')
    && String(r.prev_dept ?? '') === String(dept_code ?? '')
    && String(r.prev_source_table ?? '') === String(source_table ?? '')
    && String(r.prev_source_id ?? '') === String(sid ?? '');
  return same ? 'unchanged' : 'updated';
}

/** Upsert 1 edge (identity = edge_type + 2 dau) va phan loai trang thai. */
async function upsertEdge(c, { edge_type, from_type, from_key, to_type, to_key, dept_code = null, source_table = null, source_id = null, provenance = null }) {
  const fk = String(from_key), tk = String(to_key);
  const sid = source_id == null ? null : String(source_id);
  const prov = provenance ? JSON.stringify(provenance).slice(0, 4000) : null;
  const now = new Date().toISOString();
  const r = await c.get(
    `WITH prev AS (
       SELECT id, dept_code, source_table, source_id, valid_to FROM business_kg_edges
        WHERE edge_type=? AND from_type=? AND from_key=? AND to_type=? AND to_key=?
     ), up AS (
       INSERT INTO business_kg_edges(edge_type,from_type,from_key,to_type,to_key,dept_code,source_table,source_id,provenance,last_seen_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(edge_type,from_type,from_key,to_type,to_key) DO UPDATE SET
         dept_code=COALESCE(excluded.dept_code,business_kg_edges.dept_code),
         source_table=COALESCE(excluded.source_table,business_kg_edges.source_table),
         source_id=COALESCE(excluded.source_id,business_kg_edges.source_id),
         provenance=COALESCE(excluded.provenance,business_kg_edges.provenance),
         last_seen_at=excluded.last_seen_at,
         valid_to=NULL
       RETURNING id
     )
     SELECT p.id AS prev_id, p.valid_to AS prev_valid_to, p.dept_code AS prev_dept,
            p.source_table AS prev_source_table, p.source_id AS prev_source_id,
            (SELECT COUNT(*) FROM up) AS upserted
       FROM (VALUES (1)) v(x) LEFT JOIN prev p ON TRUE`,
    [edge_type, from_type, fk, to_type, tk, edge_type, from_type, fk, to_type, tk, dept_code, source_table, sid, prov, now]
  );
  if (!r || Number(r.upserted || 0) !== 1) throw new Error(`graph upsert edge that bai: ${edge_type}`);
  if (r.prev_id == null) return 'new';
  if (r.prev_valid_to != null) return 'reopened';
  const same = String(r.prev_dept ?? '') === String(dept_code ?? '')
    && String(r.prev_source_table ?? '') === String(source_table ?? '')
    && String(r.prev_source_id ?? '') === String(sid ?? '');
  return same ? 'unchanged' : 'updated';
}

/** Cong don trang thai upsert vao stats.detail. */
function tally(stats, kind, state) {
  stats[kind] += 1;
  stats.detail[state] = (stats.detail[state] || 0) + 1;
}

// ---------------------------------------------------------------------------
// WATERMARK (moc dong bo) - luu trong node meta, GHI TRONG CUNG TRANSACTION.
// ---------------------------------------------------------------------------
async function readWatermark(c) {
  const r = await (c || db).get('SELECT label FROM business_kg_nodes WHERE node_type=? AND node_key=?', [META_TYPE, META_KEY]);
  return r && r.label ? r.label : null;
}

async function writeWatermark(c, iso) {
  await c.get(
    `INSERT INTO business_kg_nodes(node_type,node_key,label,source_table,last_seen_at,provenance)
     VALUES(?,?,?,'business-graph.sync',?,?)
     ON CONFLICT(node_type,node_key) DO UPDATE SET label=excluded.label, last_seen_at=excluded.last_seen_at, provenance=excluded.provenance
     RETURNING id`,
    [META_TYPE, META_KEY, iso, iso, JSON.stringify({ by: 'business-graph.sync', at: iso })]
  );
}

/** Moc dong bo gan nhat (watermark da commit; fallback du lieu cu). */
async function lastSyncAt() {
  const w = await readWatermark(db);
  if (w) return w;
  const r = await db.get('SELECT MAX(last_seen_at) m FROM business_kg_nodes WHERE node_type<>?', [META_TYPE]);
  return r && r.m ? r.m : null;
}

// ---------------------------------------------------------------------------
// NGUON SU THAT: moi loai node co 1 dieu kien "con ton tai" doc tu bang nguon.
// Khong suy dien: chi nhung gi truy van duoc tren du lieu that.
// ---------------------------------------------------------------------------
const NODE_SOURCES = Object.freeze({
  employee: "EXISTS (SELECT 1 FROM employees x WHERE x.code=n.node_key AND x.left_date IS NULL)",
  department: 'EXISTS (SELECT 1 FROM departments x WHERE x.code=n.node_key)',
  order: 'EXISTS (SELECT 1 FROM orders x WHERE x.code=n.node_key)',
  customer: "EXISTS (SELECT 1 FROM customers x WHERE n.node_key ~ '^C[0-9]+$' AND x.id = CAST(substring(n.node_key from 2) AS BIGINT))",
  product: 'EXISTS (SELECT 1 FROM products x WHERE x.sku=n.node_key)',
  inventory: 'EXISTS (SELECT 1 FROM stock_moves x WHERE x.product_sku=n.node_key)',
  supplier: "EXISTS (SELECT 1 FROM suppliers x WHERE n.node_key ~ '^S[0-9]+$' AND x.id = CAST(substring(n.node_key from 2) AS BIGINT))",
  purchase_order: 'EXISTS (SELECT 1 FROM purchase_orders x WHERE x.code=n.node_key)',
  campaign: "EXISTS (SELECT 1 FROM campaigns x WHERE n.node_key ~ '^M[0-9]+$' AND x.id = CAST(substring(n.node_key from 2) AS BIGINT))",
  lead: "EXISTS (SELECT 1 FROM leads x WHERE n.node_key ~ '^L[0-9]+$' AND x.id = CAST(substring(n.node_key from 2) AS BIGINT))",
  expense: "EXISTS (SELECT 1 FROM expenses x WHERE n.node_key ~ '^E[0-9]+$' AND x.id = CAST(substring(n.node_key from 2) AS BIGINT))",
  decision: 'EXISTS (SELECT 1 FROM ai_decisions x WHERE x.code=n.node_key)',
  plan: 'EXISTS (SELECT 1 FROM ai_plans x WHERE x.code=n.node_key)',
  task: 'EXISTS (SELECT 1 FROM ai_tasks x WHERE x.code=n.node_key)',
});

/**
 * Bang chung con ton tai cho TUNG LOAI canh. Cung nguyen tac: chi dong khi
 * cau truy van nay chay duoc va tra ve "khong con".
 */
const EDGE_SOURCE_CHECKS = Object.freeze([
  { edge_type: 'works_in', sql: 'EXISTS (SELECT 1 FROM employees x WHERE x.code=e.from_key AND x.left_date IS NULL)' },
  { edge_type: 'places', sql: 'EXISTS (SELECT 1 FROM orders x WHERE x.code=e.to_key AND x.customer_id IS NOT NULL)' },
  { edge_type: 'sells', sql: 'EXISTS (SELECT 1 FROM orders x WHERE x.code=e.to_key AND x.employee_id IS NOT NULL)' },
  { edge_type: 'contains', sql: 'EXISTS (SELECT 1 FROM order_items x JOIN orders o ON o.id=x.order_id WHERE o.code=e.from_key AND x.product_sku=e.to_key)' },
  { edge_type: 'requires', sql: 'EXISTS (SELECT 1 FROM stock_moves x WHERE x.product_sku=e.to_key)' },
  { edge_type: 'supplies', sql: 'EXISTS (SELECT 1 FROM purchase_orders x WHERE x.code=e.to_key AND x.supplier_id IS NOT NULL)' },
  { edge_type: 'generates', sql: "EXISTS (SELECT 1 FROM leads x WHERE 'L'||x.id = e.to_key AND 'M'||x.campaign_id = e.from_key)" },
  { edge_type: 'becomes_revenue', sql: "EXISTS (SELECT 1 FROM leads x WHERE 'L'||x.id = e.from_key AND x.stage='won')" },
  { edge_type: 'affects_budget', sql: "EXISTS (SELECT 1 FROM expenses x WHERE 'E'||x.id = e.from_key)" },
  { edge_type: 'creates', sql: `(
      (EXISTS (SELECT 1 FROM ai_decisions x WHERE x.code=e.from_key) AND EXISTS (SELECT 1 FROM ai_plans p WHERE p.code=e.to_key))
      OR (EXISTS (SELECT 1 FROM ai_plans p WHERE p.code=e.from_key) AND EXISTS (SELECT 1 FROM ai_tasks t2 WHERE t2.code=e.to_key)))` },
  { edge_type: 'produces', sql: 'EXISTS (SELECT 1 FROM ai_tasks x WHERE x.code=e.from_key AND x.status=e.to_key)' },
]);

/**
 * RECONCILIATION co bang chung: dong node/edge ma NGUON da khong con.
 *
 * Khac hoan toan cach cu (`last_seen_at < cutoff`): viec "khong duoc doc lai"
 * khong phai bang chung "da xoa". Moi loai duoc xac minh bang truy van nguon;
 * loi truy van => giu nguyen, dem vao `unverifiable` (khong dong mu).
 *
 * @returns {{closed_nodes:number, closed_edges:number, unverifiable:string[], verified:string[]}}
 */
async function reconcile(c, { now = new Date().toISOString(), limit = 5000 } = {}) {
  const out = { closed_nodes: 0, closed_edges: 0, unverifiable: [], verified: [] };
  const cap = Math.max(1, Math.min(Number(limit) || 5000, 20000));

  // 1) Edge truoc: dong canh mo co dau mut khong con hop le, hoac nguon da xoa.
  try {
    const orphan = await c.run(
      `UPDATE business_kg_edges e SET valid_to=?
        WHERE e.valid_to IS NULL
          AND EXISTS (SELECT 1 FROM business_kg_nodes n
                       WHERE n.valid_to IS NOT NULL
                         AND ((n.node_type=e.from_type AND n.node_key=e.from_key)
                           OR (n.node_type=e.to_type AND n.node_key=e.to_key)))`,
      [now]
    );
    out.closed_edges += Number(orphan?.changes || 0);
    out.verified.push('edge:endpoints');
  } catch (e) {
    out.unverifiable.push(`edge:endpoints (${String(e.message).slice(0, 80)})`);
  }

  // 2) Edge theo nguon: tung loai canh co dieu kien that.
  for (const rule of EDGE_SOURCE_CHECKS) {
    try {
      const r = await c.run(
        `UPDATE business_kg_edges e SET valid_to=?
          WHERE e.valid_to IS NULL AND e.edge_type=? AND NOT (${rule.sql})`,
        [now, rule.edge_type]
      );
      out.closed_edges += Number(r?.changes || 0);
      out.verified.push(`edge:${rule.edge_type}`);
    } catch (e) {
      out.unverifiable.push(`edge:${rule.edge_type} (${String(e.message).slice(0, 80)})`);
    }
  }

  // 3) Node: chi dong khi truy van nguon xac nhan ban ghi da mat.
  for (const [type, sql] of Object.entries(NODE_SOURCES)) {
    try {
      const r = await c.run(
        `UPDATE business_kg_nodes n SET valid_to=?
          WHERE n.valid_to IS NULL AND n.node_type=? AND NOT (${sql})`,
        [now, type]
      );
      out.closed_nodes += Number(r?.changes || 0);
      out.verified.push(`node:${type}`);
    } catch (e) {
      out.unverifiable.push(`node:${type} (${String(e.message).slice(0, 80)})`);
    }
  }

  // 4) Node 'outcome' la ban ghi DAN XUAT: khong co bang nguon rieng, chi hop le
  //    khi con canh 'produces' tro toi.
  try {
    const r = await c.run(
      `UPDATE business_kg_nodes n SET valid_to=?
        WHERE n.valid_to IS NULL AND n.node_type='outcome'
          AND NOT EXISTS (SELECT 1 FROM business_kg_edges e
                           WHERE e.valid_to IS NULL AND e.to_type='outcome' AND e.to_key=n.node_key)`,
      [now]
    );
    out.closed_nodes += Number(r?.changes || 0);
    out.verified.push('node:outcome');
  } catch (e) {
    out.unverifiable.push(`node:outcome (${String(e.message).slice(0, 80)})`);
  }

  // 5) Loai node khong co nguon xac minh => bao ro, khong dong.
  const types = await c.query('SELECT DISTINCT node_type FROM business_kg_nodes WHERE valid_to IS NULL');
  for (const t of types) {
    if (isMeta(t.node_type) || t.node_type === 'outcome') continue;
    if (!NODE_SOURCES[t.node_type]) out.unverifiable.push(`node:${t.node_type} (khong co truy van nguon)`);
  }
  void cap;
  return out;
}

/**
 * DONG BO tu bang nguon THAT.
 *
 * - `since` (ISO) => chi doc ban ghi thay doi tu moc do (INCREMENTAL).
 *   Khong truyen => batch day du (lan dau / sau khi mat du lieu).
 * - Reconciliation LUON chay theo bang chung nguon (reconcile). Tham so
 *   `staleHours` duoc giu cho tuong thich API nhung KHONG con duoc dung de
 *   dong du lieu: "khong doc lai" khong phai bang chung da xoa.
 * - Idempotent: chay lai khong tao trung (UNIQUE identity).
 */
async function sync({ since = null, limit = 2000, lockKey = null } = {}) {
  const stats = {
    nodes: 0, edges: 0, closed: 0, mode: since ? 'incremental' : 'full', since: since || null,
    detail: { new: 0, updated: 0, unchanged: 0, reopened: 0 },
    reconcile: null,
  };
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
    const chg = (col) => (since ? ` AND ${col} >= ?` : '');
    const chgP = since ? [since] : [];

    // --- 1) Nhan su thuoc phong ban.
    const emps = await c.query(`SELECT id, code, name, dept_code, updated_at FROM employees WHERE dept_code IS NOT NULL AND left_date IS NULL${chg('updated_at')} ORDER BY id LIMIT ?`, [...chgP, cap]);
    const empById = new Map(emps.map((e) => [Number(e.id), e]));
    for (const e of emps) {
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'employee', node_key: e.code, label: e.name, dept_code: e.dept_code, source_table: 'employees', source_id: e.id, provenance: prov }));
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'department', node_key: e.dept_code, label: e.dept_code, dept_code: e.dept_code, source_table: 'departments', source_id: e.dept_code, provenance: prov }));
      tally(stats, 'edges', await upsertEdge(c, { edge_type: 'works_in', from_type: 'employee', from_key: e.code, to_type: 'department', to_key: e.dept_code, dept_code: e.dept_code, source_table: 'employees', source_id: e.id, provenance: prov }));
    }

    // --- 2) Khach hang dat don; don chua san pham; nhan vien ban don.
    //    dept lay bang LEFT JOIN resource_dept (khong quet ca bang).
    const orders = await c.query(
      `SELECT o.id, o.code, o.customer_id, o.employee_id, o.updated_at, rd.dept_code AS dept
         FROM orders o LEFT JOIN resource_dept rd ON rd.table_name='orders' AND rd.record_id=o.id
        WHERE 1=1${chg('o.updated_at')} ORDER BY o.id DESC LIMIT ?`, [...chgP, cap]
    );
    const custIds = [...new Set(orders.map((o) => Number(o.customer_id)).filter(Boolean))];
    const custDept = new Map();
    if (custIds.length) {
      const rows = await c.query(
        `SELECT cx.id, rd.dept_code FROM customers cx
           LEFT JOIN resource_dept rd ON rd.table_name='customers' AND rd.record_id=cx.id
          WHERE cx.id IN (${custIds.map(() => '?').join(',')})`, custIds);
      for (const r of rows) custDept.set(Number(r.id), r.dept_code);
    }
    for (const o of orders) {
      const dept = o.dept || null;
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'order', node_key: o.code, label: o.code, dept_code: dept, source_table: 'orders', source_id: o.id, provenance: prov }));
      if (o.customer_id) {
        const cdept = custDept.get(Number(o.customer_id)) || dept;
        tally(stats, 'nodes', await upsertNode(c, { node_type: 'customer', node_key: `C${o.customer_id}`, dept_code: cdept, source_table: 'customers', source_id: o.customer_id, provenance: prov }));
        tally(stats, 'edges', await upsertEdge(c, { edge_type: 'places', from_type: 'customer', from_key: `C${o.customer_id}`, to_type: 'order', to_key: o.code, dept_code: dept, source_table: 'orders', source_id: o.id, provenance: prov }));
      }
      if (o.employee_id) {
        const e = empById.get(Number(o.employee_id))
          || await c.get('SELECT code, dept_code FROM employees WHERE id=?', [o.employee_id]);
        if (e) {
          tally(stats, 'nodes', await upsertNode(c, { node_type: 'employee', node_key: e.code, dept_code: e.dept_code, source_table: 'employees', source_id: o.employee_id, provenance: prov }));
          tally(stats, 'edges', await upsertEdge(c, { edge_type: 'sells', from_type: 'employee', from_key: e.code, to_type: 'order', to_key: o.code, dept_code: e.dept_code || dept, source_table: 'orders', source_id: o.id, provenance: prov }));
        }
      }
    }
    // order_items khong co moc thoi gian rieng => di theo moc cua don.
    const items = await c.query(
      `SELECT oi.order_id, o.code, oi.product_sku, rd.dept_code AS dept FROM order_items oi
         JOIN orders o ON o.id=oi.order_id
         LEFT JOIN resource_dept rd ON rd.table_name='orders' AND rd.record_id=o.id
        WHERE 1=1${chg('o.updated_at')} ORDER BY oi.id DESC LIMIT ?`, [...chgP, cap * 2]
    );
    for (const it of items) {
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'product', node_key: it.product_sku, source_table: 'products', source_id: it.product_sku, provenance: prov }));
      tally(stats, 'edges', await upsertEdge(c, { edge_type: 'contains', from_type: 'order', from_key: it.code, to_type: 'product', to_key: it.product_sku, dept_code: it.dept || null, source_table: 'order_items', source_id: it.order_id, provenance: prov }));
    }

    // --- 3) San pham can ton kho va nha cung cap cung cap.
    //    stock_moves chi co created_at, khong co dept => canh requires khong gan
    //    duoc phong ban: khong tra cho nguoi bi gioi han (neighbors xu ly).
    const stock = await c.query(`SELECT product_sku FROM stock_moves WHERE 1=1${chg('created_at')} GROUP BY product_sku LIMIT ?`, [...chgP, cap]);
    for (const s of stock) {
      // Canh requires tro tu product -> inventory: PHAI co ca 2 dau node,
      // neu khong se tao quan he mo coi (from_key khong ton tai).
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'product', node_key: s.product_sku, source_table: 'products', source_id: s.product_sku, provenance: prov }));
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'inventory', node_key: s.product_sku, source_table: 'stock_moves', provenance: prov }));
      tally(stats, 'edges', await upsertEdge(c, { edge_type: 'requires', from_type: 'product', from_key: s.product_sku, to_type: 'inventory', to_key: s.product_sku, source_table: 'stock_moves', provenance: prov }));
    }
    const pos = await c.query(`SELECT id, code, supplier_id FROM purchase_orders WHERE supplier_id IS NOT NULL${chg('updated_at')} ORDER BY id DESC LIMIT ?`, [...chgP, cap]);
    for (const p of pos) {
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'supplier', node_key: `S${p.supplier_id}`, dept_code: 'supply', source_table: 'suppliers', source_id: p.supplier_id, provenance: prov }));
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'purchase_order', node_key: p.code, dept_code: 'supply', source_table: 'purchase_orders', source_id: p.id, provenance: prov }));
      tally(stats, 'edges', await upsertEdge(c, { edge_type: 'supplies', from_type: 'supplier', from_key: `S${p.supplier_id}`, to_type: 'purchase_order', to_key: p.code, dept_code: 'supply', source_table: 'purchase_orders', source_id: p.id, provenance: prov }));
    }

    // --- 4) Chien dich tao lead; lead thanh co hoi/doanh thu.
    const leads = await c.query(`SELECT id, name, campaign_id, stage FROM leads WHERE campaign_id IS NOT NULL${chg('updated_at')} LIMIT ?`, [...chgP, cap]);
    for (const l of leads) {
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'campaign', node_key: `M${l.campaign_id}`, dept_code: 'marketing', source_table: 'campaigns', source_id: l.campaign_id, provenance: prov }));
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'lead', node_key: `L${l.id}`, label: l.name, dept_code: 'sales', source_table: 'leads', source_id: l.id, provenance: prov }));
      tally(stats, 'edges', await upsertEdge(c, { edge_type: 'generates', from_type: 'campaign', from_key: `M${l.campaign_id}`, to_type: 'lead', to_key: `L${l.id}`, dept_code: 'marketing', source_table: 'leads', source_id: l.id, provenance: prov }));
      if (l.stage === 'won') {
        tally(stats, 'edges', await upsertEdge(c, { edge_type: 'becomes_revenue', from_type: 'lead', from_key: `L${l.id}`, to_type: 'opportunity', to_key: `L${l.id}`, dept_code: 'sales', source_table: 'leads', source_id: l.id, provenance: prov }));
      }
    }

    // --- 5) Chi phi anh huong ngan sach phong ban (resource_dept).
    const exp = await c.query(
      `SELECT x.id, rd.dept_code FROM expenses x JOIN resource_dept rd ON rd.table_name='expenses' AND rd.record_id=x.id${since ? ' WHERE x.updated_at >= ?' : ''} LIMIT ?`, [...chgP, cap]
    );
    for (const x of exp) {
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'expense', node_key: `E${x.id}`, dept_code: x.dept_code, source_table: 'expenses', source_id: x.id, provenance: prov }));
      tally(stats, 'edges', await upsertEdge(c, { edge_type: 'affects_budget', from_type: 'expense', from_key: `E${x.id}`, to_type: 'department', to_key: x.dept_code, dept_code: x.dept_code, source_table: 'expenses', source_id: x.id, provenance: prov }));
    }

    // --- 6) Decision -> Plan -> Task -> Outcome (lop AI).
    const decs = await c.query(`SELECT d.id, d.code, d.plan_id, d.dept_code, p.code AS plan_code FROM ai_decisions d LEFT JOIN ai_plans p ON p.id=d.plan_id${since ? ' WHERE d.created_at >= ?' : ''} ORDER BY d.id DESC LIMIT ?`, [...chgP, cap]);
    for (const d of decs) {
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'decision', node_key: d.code, dept_code: d.dept_code, source_table: 'ai_decisions', source_id: d.id, provenance: prov }));
      if (d.plan_id && d.plan_code) {
        tally(stats, 'nodes', await upsertNode(c, { node_type: 'plan', node_key: d.plan_code, dept_code: d.dept_code, source_table: 'ai_plans', source_id: d.plan_id, provenance: prov }));
        tally(stats, 'edges', await upsertEdge(c, { edge_type: 'creates', from_type: 'decision', from_key: d.code, to_type: 'plan', to_key: d.plan_code, dept_code: d.dept_code, source_table: 'ai_decisions', source_id: d.id, provenance: prov }));
      }
    }
    const tks = await c.query(
      `SELECT t.id, t.code, t.status, t.dept_code, t.plan_id, p.code AS plan_code FROM ai_tasks t LEFT JOIN ai_plans p ON p.id=t.plan_id
        ${since ? 'WHERE t.updated_at >= ?' : ''} ORDER BY t.id DESC LIMIT ?`, [...chgP, cap]
    );
    for (const t of tks) {
      tally(stats, 'nodes', await upsertNode(c, { node_type: 'task', node_key: t.code, dept_code: t.dept_code, source_table: 'ai_tasks', source_id: t.id, provenance: prov }));
      if (t.plan_code) {
        tally(stats, 'nodes', await upsertNode(c, { node_type: 'plan', node_key: t.plan_code, dept_code: t.dept_code, source_table: 'ai_plans', source_id: t.plan_id, provenance: prov }));
        tally(stats, 'edges', await upsertEdge(c, { edge_type: 'creates', from_type: 'plan', from_key: t.plan_code, to_type: 'task', to_key: t.code, dept_code: t.dept_code, source_table: 'ai_tasks', source_id: t.id, provenance: prov }));
      }
      if (['completed', 'failed', 'cancelled'].includes(String(t.status))) {
        // Outcome la node dan xuat: phai duoc tao truoc khi noi canh produces.
        tally(stats, 'nodes', await upsertNode(c, { node_type: 'outcome', node_key: t.status, dept_code: t.dept_code, source_table: 'ai_tasks', provenance: prov }));
        tally(stats, 'edges', await upsertEdge(c, { edge_type: 'produces', from_type: 'task', from_key: t.code, to_type: 'outcome', to_key: t.status, dept_code: t.dept_code, source_table: 'ai_tasks', source_id: t.id, provenance: prov }));
      }
    }

    // --- 7) RECONCILIATION co bang chung (khong dua vao last_seen_at).
    const rec = await reconcile(c, { now });
    stats.reconcile = rec;
    stats.closed = Number(rec.closed_nodes || 0) + Number(rec.closed_edges || 0);

    // --- 8) Watermark: ghi SAU khi moi viec thanh cong, trong cung transaction.
    //    Neu bat ky buoc nao nem loi => rollback toan bo, watermark khong tien.
    await writeWatermark(c, now);
    return true;
  });
  if (run === false) return { skipped: true, reason: 'mot vong dong bo khac dang chay', mode: stats.mode };
  logger.info('business graph sync', { mode: stats.mode, nodes: stats.nodes, edges: stats.edges, closed: stats.closed, detail: stats.detail });
  return stats;
}

/**
 * Dong bo tang dan: moc = watermark da commit (tru `overlapHours` de khong bo
 * sot ban ghi commit trong luc vong truoc dang chay). Khong co moc => full.
 * Khoa advisory nam trong transaction cua sync() nen khong bao gio chay trung.
 */
async function syncIncremental({ overlapHours = 2, limit = 2000 } = {}) {
  const last = await lastSyncAt();
  const since = last ? new Date(new Date(last).getTime() - overlapHours * 3600000).toISOString() : null;
  return sync({ since, limit, lockKey: SYNC_LOCK_KEY });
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
  const { AppError } = require('../../common/errors');
  // Node meta (watermark) khong phai du lieu nghiep vu: khong bao gio traversal.
  if (isMeta(nodeType)) throw new AppError('FORBIDDEN', 'Node noi bo, khong truy cap duoc', 403);
  const root = await db.get('SELECT * FROM business_kg_nodes WHERE node_type=? AND node_key=?', [nodeType, String(nodeKey)]);
  if (!root) throw new AppError('NOT_FOUND', 'Khong tim thay node trong do thi nghiep vu', 404);
  const scopeAll = !sc || sc.all;
  const allowed = new Set(scopeAll ? [] : (sc.depts || []));
  if (!scopeAll && (!root.dept_code || !allowed.has(String(root.dept_code)))) {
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
    ? await db.query('SELECT node_type, COUNT(*) c FROM business_kg_nodes WHERE valid_to IS NULL AND node_type<>? GROUP BY node_type ORDER BY 2 DESC', [META_TYPE])
    : await db.query(`SELECT node_type, COUNT(*) c FROM business_kg_nodes WHERE valid_to IS NULL AND node_type<>? AND dept_code IN (${ph}) GROUP BY node_type ORDER BY 2 DESC`, [META_TYPE, ...allowed]);
  const e = scopeAll
    ? await db.query('SELECT edge_type, COUNT(*) c FROM business_kg_edges WHERE valid_to IS NULL GROUP BY edge_type ORDER BY 2 DESC')
    : await db.query(`SELECT edge_type, COUNT(*) c FROM business_kg_edges WHERE valid_to IS NULL AND dept_code IN (${ph}) GROUP BY edge_type ORDER BY 2 DESC`, allowed);
  const last = await lastSyncAt();
  // Do "tuoi" du lieu de nguoi doc biet graph con dung khong (khong bia).
  const ageMin = last ? Math.round((Date.now() - new Date(last).getTime()) / 60000) : null;
  return {
    nodes: n, edges: e,
    total_nodes: n.reduce((s, x) => s + Number(x.c), 0),
    total_edges: e.reduce((s, x) => s + Number(x.c), 0),
    last_sync_at: last, age_minutes: ageMin,
    scope: { level: scopeAll ? 'enterprise' : 'department', depts: scopeAll ? 'ALL' : allowed },
  };
}

/**
 * Ngu canh do thi cho 1 thuc the nghiep vu, dung trong Enterprise Context Engine.
 * Chi lay quan he truc tiep (depth 1) co gioi han, khong tai ca do thi.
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

module.exports = {
  upsertNode, upsertEdge, sync, syncIncremental, reconcile, lastSyncAt,
  neighbors, stats, graphContext, SYNC_LOCK_KEY, META_TYPE, NODE_SOURCES, EDGE_SOURCE_CHECKS,
};
