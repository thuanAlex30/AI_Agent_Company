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

const db = require('../../common/db');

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

/**
 * DONG BO tu bang nguon THAT: moi vong doc du lieu hien tai va upsert.
 * Canh khong con xuat hien sau `staleHours` => dong (valid_to) nhung GIU lich su.
 * Idempotent: chay lai khong tao trung (UNIQUE identity).
 */
async function sync({ staleHours = 24 } = {}) {
  const stats = { nodes: 0, edges: 0, closed: 0 };
  await db.tx(async (c) => {
    const now = new Date().toISOString();
    const prov = { by: 'business-graph.sync', at: now };

    // 1) Nhan su thuoc phong ban.
    const emps = await c.query("SELECT id, code, name, dept_code FROM employees WHERE dept_code IS NOT NULL AND left_date IS NULL LIMIT 2000");
    for (const e of emps) {
      await upsertNode(c, { node_type: 'employee', node_key: e.code, label: e.name, dept_code: e.dept_code, source_table: 'employees', source_id: e.id, provenance: prov });
      await upsertNode(c, { node_type: 'department', node_key: e.dept_code, label: e.dept_code, dept_code: e.dept_code, source_table: 'departments', source_id: e.dept_code, provenance: prov });
      await upsertEdge(c, { edge_type: 'works_in', from_type: 'employee', from_key: e.code, to_type: 'department', to_key: e.dept_code, dept_code: e.dept_code, source_table: 'employees', source_id: e.id, provenance: prov });
      stats.nodes += 2; stats.edges += 1;
    }

    // 2) Khach hang dat don; don chua san pham.
    const orders = await c.query('SELECT id, code, customer_id, employee_id, amount, order_date FROM orders ORDER BY id DESC LIMIT 2000');
    for (const o of orders) {
      await upsertNode(c, { node_type: 'order', node_key: o.code, label: o.code, source_table: 'orders', source_id: o.id, provenance: prov });
      if (o.customer_id) {
        await upsertNode(c, { node_type: 'customer', node_key: `C${o.customer_id}`, source_table: 'customers', source_id: o.customer_id, provenance: prov });
        await upsertEdge(c, { edge_type: 'places', from_type: 'customer', from_key: `C${o.customer_id}`, to_type: 'order', to_key: o.code, source_table: 'orders', source_id: o.id, provenance: prov });
        stats.edges += 1;
      }
      if (o.employee_id) {
        const e = emps.find((x) => Number(x.id) === Number(o.employee_id));
        if (e) {
          await upsertEdge(c, { edge_type: 'sells', from_type: 'employee', from_key: e.code, to_type: 'order', to_key: o.code, dept_code: e.dept_code, source_table: 'orders', source_id: o.id, provenance: prov });
          stats.edges += 1;
        }
      }
      stats.nodes += 1;
    }
    const items = await c.query(
      `SELECT oi.order_id, o.code, oi.product_sku, oi.qty FROM order_items oi JOIN orders o ON o.id=oi.order_id ORDER BY oi.id DESC LIMIT 4000`
    );
    for (const it of items) {
      await upsertNode(c, { node_type: 'product', node_key: it.product_sku, source_table: 'products', source_id: it.product_sku, provenance: prov });
      await upsertEdge(c, { edge_type: 'contains', from_type: 'order', from_key: it.code, to_type: 'product', to_key: it.product_sku, source_table: 'order_items', source_id: it.order_id, provenance: prov });
      stats.edges += 1;
    }

    // 3) San pham can ton kho (stock_moves) va nha cung cap cung cap (purchase_orders).
    const stock = await c.query('SELECT product_sku, SUM(qty) q FROM stock_moves GROUP BY product_sku LIMIT 2000');
    for (const s of stock) {
      await upsertNode(c, { node_type: 'inventory', node_key: s.product_sku, source_table: 'stock_moves', provenance: prov });
      await upsertEdge(c, { edge_type: 'requires', from_type: 'product', from_key: s.product_sku, to_type: 'inventory', to_key: s.product_sku, source_table: 'stock_moves', provenance: prov });
      stats.edges += 1;
    }
    const pos = await c.query('SELECT id, code, supplier_id, amount FROM purchase_orders WHERE supplier_id IS NOT NULL ORDER BY id DESC LIMIT 1000');
    for (const p of pos) {
      await upsertNode(c, { node_type: 'supplier', node_key: `S${p.supplier_id}`, source_table: 'suppliers', source_id: p.supplier_id, provenance: prov });
      await upsertEdge(c, { edge_type: 'supplies', from_type: 'supplier', from_key: `S${p.supplier_id}`, to_type: 'purchase_order', to_key: p.code, source_table: 'purchase_orders', source_id: p.id, provenance: prov });
      stats.edges += 1;
    }

    // 4) Chien dich tao lead; lead thanh co hoi/doanh thu.
    const leads = await c.query('SELECT id, name, campaign_id, stage FROM leads WHERE campaign_id IS NOT NULL LIMIT 2000');
    for (const l of leads) {
      await upsertNode(c, { node_type: 'campaign', node_key: `M${l.campaign_id}`, source_table: 'campaigns', source_id: l.campaign_id, provenance: prov });
      await upsertNode(c, { node_type: 'lead', node_key: `L${l.id}`, label: l.name, source_table: 'leads', source_id: l.id, provenance: prov });
      await upsertEdge(c, { edge_type: 'generates', from_type: 'campaign', from_key: `M${l.campaign_id}`, to_type: 'lead', to_key: `L${l.id}`, source_table: 'leads', source_id: l.id, provenance: prov });
      if (l.stage === 'won') await upsertEdge(c, { edge_type: 'becomes_revenue', from_type: 'lead', from_key: `L${l.id}`, to_type: 'opportunity', to_key: `L${l.id}`, source_table: 'leads', source_id: l.id, provenance: prov });
      stats.edges += 1;
    }

    // 5) Chi phi anh huong ngan sach phong ban (expenses khong co dept ->
    //    dung resource_dept, khong suy dien tuy tien).
    const exp = await c.query(
      `SELECT x.id, x.amount, rd.dept_code FROM expenses x LEFT JOIN resource_dept rd ON rd.table_name='expenses' AND rd.record_id=x.id LIMIT 2000`
    );
    for (const x of exp) {
      if (!x.dept_code) continue;
      await upsertNode(c, { node_type: 'expense', node_key: `E${x.id}`, dept_code: x.dept_code, source_table: 'expenses', source_id: x.id, provenance: prov });
      await upsertEdge(c, { edge_type: 'affects_budget', from_type: 'expense', from_key: `E${x.id}`, to_type: 'department', to_key: x.dept_code, dept_code: x.dept_code, source_table: 'expenses', source_id: x.id, provenance: prov });
      stats.edges += 1;
    }

    // 6) Decision -> Plan -> Task -> Outcome (lop AI, khong phai du lieu ERP).
    const decs = await c.query('SELECT id, code, plan_id FROM ai_decisions LIMIT 500');
    for (const d of decs) {
      await upsertNode(c, { node_type: 'decision', node_key: d.code, source_table: 'ai_decisions', source_id: d.id, provenance: prov });
      if (d.plan_id) {
        const p = await c.get('SELECT code FROM ai_plans WHERE id=?', [d.plan_id]);
        if (p) await upsertEdge(c, { edge_type: 'creates', from_type: 'decision', from_key: d.code, to_type: 'plan', to_key: p.code, source_table: 'ai_decisions', source_id: d.id, provenance: prov });
      }
      stats.nodes += 1;
    }
    const tks = await c.query('SELECT t.id, t.code, t.status, t.plan_id, p.code AS plan_code FROM ai_tasks t LEFT JOIN ai_plans p ON p.id=t.plan_id LIMIT 1000');
    for (const t of tks) {
      await upsertNode(c, { node_type: 'task', node_key: t.code, source_table: 'ai_tasks', source_id: t.id, provenance: prov });
      if (t.plan_code) {
        await upsertNode(c, { node_type: 'plan', node_key: t.plan_code, source_table: 'ai_plans', source_id: t.plan_id, provenance: prov });
        await upsertEdge(c, { edge_type: 'creates', from_type: 'plan', from_key: t.plan_code, to_type: 'task', to_key: t.code, source_table: 'ai_tasks', source_id: t.id, provenance: prov });
      }
      if (['completed', 'failed', 'cancelled'].includes(String(t.status))) {
        await upsertEdge(c, { edge_type: 'produces', from_type: 'task', from_key: t.code, to_type: 'outcome', to_key: t.status, source_table: 'ai_tasks', source_id: t.id, provenance: prov });
      }
      stats.edges += 1;
    }

    // 7) Dong cac canh khong con thay trong thoi gian qua (giu lich su).
    const cutoff = new Date(Date.now() - staleHours * 3600000).toISOString();
    const closed = await c.run('UPDATE business_kg_edges SET valid_to=? WHERE valid_to IS NULL AND last_seen_at < ?', [now, cutoff]);
    stats.closed = Number(closed?.changes || 0);
    const closedNodes = await c.run('UPDATE business_kg_nodes SET valid_to=? WHERE valid_to IS NULL AND last_seen_at < ?', [now, cutoff]);
    stats.closed += Number(closedNodes?.changes || 0);
  });
  return stats;
}

/**
 * Truy van do thi quanh 1 node (BFS co gioi han do sau) - tra ve canh that.
 * Khong tra ve "kha nang": chi nhung gi da dong bo tu du lieu nguon.
 */
async function neighbors({ nodeType, nodeKey, depth = 2, limit = 100 }) {
  const seen = new Set([`${nodeType}:${nodeKey}`]);
  let frontier = [{ type: nodeType, key: String(nodeKey) }];
  const edges = [];
  for (let d = 0; d < Math.max(1, Math.min(depth, 4)); d += 1) {
    const next = [];
    for (const n of frontier) {
      const rows = await db.query(
        `SELECT * FROM business_kg_edges
          WHERE valid_to IS NULL AND ((from_type=? AND from_key=?) OR (to_type=? AND to_key=?))
          ORDER BY id DESC LIMIT ?`, [n.type, n.key, n.type, n.key, Math.min(limit, 200)]
      );
      for (const e of rows) {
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
  return { root: { nodeType, nodeKey: String(nodeKey) }, nodes: seen.size, edges };
}

/** Thong ke do thi (du lieu that de hien thi, khong phai KPI bia). */
async function stats() {
  const n = await db.query('SELECT node_type, COUNT(*) c FROM business_kg_nodes WHERE valid_to IS NULL GROUP BY node_type ORDER BY 2 DESC');
  const e = await db.query('SELECT edge_type, COUNT(*) c FROM business_kg_edges WHERE valid_to IS NULL GROUP BY edge_type ORDER BY 2 DESC');
  return { nodes: n, edges: e, total_nodes: n.reduce((s, x) => s + Number(x.c), 0), total_edges: e.reduce((s, x) => s + Number(x.c), 0) };
}

module.exports = { upsertNode, upsertEdge, sync, neighbors, stats };
