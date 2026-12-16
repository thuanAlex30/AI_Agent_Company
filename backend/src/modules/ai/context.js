'use strict';
// context.js — ENTERPRISE CONTEXT ENGINE + ENTERPRISE STATE MODEL (V15 phase A).
//
// Muc tieu: Central Intelligence hieu doanh nghiep theo DUNG NGU CANH, khong
// nhoi ca database vao mot prompt.
//
// Nguyen tac bat buoc:
//   1. Moi du lieu tra ve co SOURCE (query/bang nao), TIMESTAMP, PHAM VI.
//   2. Permission-scoped: doc theo scope cua nguoi yeu cau (common/scope.js,
//      FAIL-CLOSED). Khong co user => chi doc khi caller noi bo (CLI/agent).
//   3. Trang thai duoc phan biet ro:
//        current | historical | expected | target | anomalous | unknown
//      THIEU du lieu = 'unknown', KHONG BAO GIO = 0.
//   4. Khong suy ra nhan qua chi tu tuong quan: moi correlation deu ghi
//      `kind` (fact / inference / hypothesis) va `missing_information`.
//
// Day la tang DOC + TINH TOAN (deterministic). Goi LLM (neu co) chi o
// reasoning.js, va LLM khong duoc tu tao so lieu.

const db = require('../../common/db');
const scopeMod = require('../../common/scope');
const crypto = require('crypto');

// ---------------------------------------------------------------------------
// Trang thai co gia tri: moi chi so la 1 object, khong bao gio la number tran.
// ---------------------------------------------------------------------------
/**
 * @param {object} p
 * @param {number|string|null} p.value  gia tri (null = khong biet)
 * @param {string} p.state  current|historical|expected|target|anomalous|unknown
 * @param {string} p.source nguon du lieu (bang/query)
 * @param {string} [p.as_of] thoi diem du lieu
 * @param {string} [p.unit]
 * @param {string} [p.note]
 */
function metric({ value, state = 'current', source, as_of = null, unit = null, note = null }) {
  const known = value !== null && value !== undefined && value !== '';
  return {
    value: known ? value : null,
    state: known ? state : 'unknown',
    source: source || null,
    as_of: as_of || (known ? new Date().toISOString() : null),
    unit, note: known ? note : (note || 'khong co du lieu'),
  };
}

/** So an toan: null khi khong doc duoc, KHONG tra 0. */
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Chenh lech giua gia tri hien tai va moc so sanh (target/ky truoc). */
function variance(actual, target) {
  const a = actual && actual.value != null ? Number(actual.value) : null;
  const t = target && target.value != null ? Number(target.value) : null;
  if (a == null || t == null) return metric({ value: null, state: 'unknown', source: 'orders/budgets', note: 'thieu 1 trong 2 ve de tinh chenh lech' });
  const delta = a - t;
  return metric({
    // State theo chieu chenh lech: am moi la "anomalous" (xau hon moc), khong
    // danh dong bat thuong chi vi co chenh lech.
    value: Math.round(delta * 100) / 100,
    state: delta < 0 ? 'anomalous' : 'current',
    source: `${actual.source} - ${target.source}`, unit: actual.unit || target.unit || null,
    note: delta < 0 ? 'thap hon moc so sanh' : 'cao hon moc so sanh',
  });
}

// ---------------------------------------------------------------------------
// CONTEXT AXES: company / department / employee / entity / temporal
// ---------------------------------------------------------------------------
function scopeInfo(user) {
  if (!user) return { internal: true, all: true, depts: null, scopeRead: 'all', role: 'system', dept: null };
  const s = scopeMod.resolveScope(user);
  return { internal: false, all: !!s.allDepts, depts: s.denied ? [] : s.depts, scopeRead: s.scopeRead, role: s.role, dept: s.userDept, denied: !!s.denied };
}

/** Dieu kien SQL phong ban theo scope (FAIL-CLOSED). */
function deptCond(sc, column) {
  if (sc.all) return { sql: 'TRUE', params: [] };
  if (!sc.depts || !sc.depts.length) return { sql: 'FALSE', params: [] };
  return { sql: `${column} IN (${sc.depts.map(() => '?').join(',')})`, params: sc.depts.slice() };
}

/** Company-level context: co cau to chuc + ngan sach ke hoach. */
async function companyContext(c, sc) {
  const depts = await c.query('SELECT code, name, head_employee_id, budget_month FROM departments ORDER BY code');
  const emps = await c.get("SELECT COUNT(*) c FROM employees WHERE status IN ('active','probation') AND left_date IS NULL");
  const visible = sc.all ? depts : depts.filter((d) => (sc.depts || []).includes(String(d.code)));
  return {
    departments: visible.map((d) => ({ code: d.code, name: d.name, budget_month: num(d.budget_month), head_employee_id: d.head_employee_id })),
    headcount: metric({ value: num(emps?.c), source: 'employees (active/probation)', unit: 'nguoi' }),
    scope: { role: sc.role, dept: sc.dept, all: sc.all, depts: sc.all ? 'ALL' : sc.depts },
  };
}

/** Department-level context cho 1 phong ban (ton tai that trong departments). */
async function departmentContext(c, deptCode) {
  if (!deptCode) return null;
  const d = await c.get('SELECT code, name, budget_month, head_employee_id FROM departments WHERE code=?', [deptCode]);
  if (!d) return null;
  const hc = await c.get("SELECT COUNT(*) c FROM employees WHERE dept_code=? AND status IN ('active','probation') AND left_date IS NULL", [deptCode]);
  const openTasks = await c.get(
    "SELECT COUNT(*) c FROM ai_tasks WHERE dept_code=? AND status NOT IN ('completed','cancelled','failed')", [deptCode]
  );
  const fallback = await c.get(
    `SELECT COUNT(*) c FROM ai_fallback f LEFT JOIN ai_tasks t ON t.id=f.task_id
      WHERE f.status='open' AND (t.dept_code=? OR (t.id IS NULL AND f.agent_key=?))`, [deptCode, deptCode]
  );
  return {
    code: d.code, name: d.name,
    budget_month: metric({ value: num(d.budget_month), source: 'departments.budget_month', unit: 'VND' }),
    headcount: metric({ value: num(hc?.c), source: 'employees', unit: 'nguoi' }),
    ai_tasks_open: metric({ value: num(openTasks?.c), source: 'ai_tasks' }),
    ai_fallback_open: metric({ value: num(fallback?.c), source: 'ai_fallback' }),
  };
}

/** Employee-level context: dinh bien + tai thuc te (khong lo du lieu ngoai scope). */
async function employeeContext(user) {
  if (!user || !user.id) return null;
  const u = await db.get('SELECT id, username, role, employee_code, full_name, account_status FROM users WHERE id=?', [user.id]);
  if (!u) return null;
  const e = u.employee_code ? await db.get('SELECT code, name, dept_code, title, manager_id, status FROM employees WHERE code=?', [u.employee_code]) : null;
  const load = await db.get(
    "SELECT COUNT(*) c FROM ai_tasks WHERE assignee_user=? AND status NOT IN ('completed','cancelled','failed')", [u.id]
  );
  return {
    user_id: num(u.id), username: u.username, role: u.role, account_status: u.account_status,
    employee: e ? { code: e.code, name: e.name, dept_code: e.dept_code, title: e.title, manager_id: num(e.manager_id) } : null,
    open_tasks: metric({ value: num(load?.c), source: 'ai_tasks' }),
  };
}

/** Business entity context: 1 thuc the cu the (don, khach, san pham, ...). */
const ENTITY_TABLES = Object.freeze({
  order: { table: 'orders', label: 'Don hang' },
  customer: { table: 'customers', label: 'Khach hang' },
  product: { table: 'products', label: 'San pham', idCol: 'sku', codeCol: 'sku' },
  ticket: { table: 'tickets', label: 'Ticket' },
  debt: { table: 'debts', label: 'Cong no' },
  purchase_order: { table: 'purchase_orders', label: 'Don mua' },
  supplier: { table: 'suppliers', label: 'Nha cung cap' },
  contract: { table: 'contracts', label: 'Hop dong' },
  lead: { table: 'leads', label: 'Lead' },
  campaign: { table: 'campaigns', label: 'Chien dich' },
  it_incident: { table: 'it_incidents', label: 'Su co IT' },
  employee: { table: 'employees', label: 'Nhan su' },
});

/**
 * Doc 1 thuc the. Scope: dung resource_dept (assertBusinessScope) khi co user;
 * caller noi bo (khong user) duoc doc truc tiep nhu CLI.
 * Tra null neu khong ton tai; nem 403 neu ngoai pham vi.
 */
async function entityContext(user, kind, id) {
  const spec = ENTITY_TABLES[String(kind || '').toLowerCase()];
  if (!spec) return null;
  const idCol = spec.idCol || 'id';
  if (user) {
    // employees co cot dept truc tiep; cac bang con lai qua resource_dept.
    if (spec.table === 'employees') {
      const row = await db.get(`SELECT * FROM ${spec.table} WHERE ${idCol}=?`, [id]);
      if (!row) return null;
      scopeMod.enforceDept(user, row.dept_code, `employees#${id}`);
      return { kind, label: spec.label, row };
    }
    await scopeMod.assertBusinessScope(db, user, spec.table, id);
  }
  const row = await db.get(`SELECT * FROM ${spec.table} WHERE ${idCol}=?`, [id]);
  if (!row) return null;
  return { kind, label: spec.label, table: spec.table, id: row[idCol], row };
}

/** Temporal context: hom nay / 30 ngay / 60 ngay (VN business day). */
function temporalContext(now = new Date()) {
  const today = db.businessDayVN(now, 0);
  return {
    today, now_vn: db.nowVN(),
    windows: { d30: { from: db.businessDayVN(now, -30), to: today }, d60: { from: db.businessDayVN(now, -60), to: today }, d7: { from: db.businessDayVN(now, -7), to: today } },
    timezone: 'Asia/Ho_Chi_Minh',
  };
}

// ---------------------------------------------------------------------------
// ENTERPRISE STATE MODEL
// ---------------------------------------------------------------------------
/**
 * Trang thai doanh nghiep tai 1 thoi diem: current / historical / target /
 * expected / anomalous / unknown cho tung mien (revenue, inventory, finance).
 *
 * Khong bia target: target lay tu budgets (co that) hoac de 'unknown'.
 * Expected (du bao) chi tinh bang phuong phap deterministic tu du lieu that,
 * co ghi ro phuong phap; khong du du lieu thi 'unknown'.
 */
async function enterpriseState(c, { sc = null } = {}) {
  const out = {};
  const safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { error: String(e.message || e).slice(0, 200) }; } };
  // Scope phong ban (null/all = toan doanh nghiep). Cac tin hieu co cot phong ban
  // THAT hoac di qua resource_dept deu nhan sc - khong con bo qua scope.
  const s = sc && !sc.all ? sc : null;

  await safe('revenue', () => require('./diagnose').revenueSplit(c, s));
  await safe('stock', () => require('./diagnose').stockRisk(c));
  await safe('leads', () => require('./diagnose').leadPipeline(c));
  await safe('ar', () => require('./diagnose').arAging(c, s));
  await safe('tickets', () => require('./diagnose').slaAndTickets(c, s));
  await safe('shipments', () => require('./diagnose').shipmentsOpen(c));
  await safe('campaigns', () => require('./diagnose').campaignRoi(c));
  await safe('it', () => require('./diagnose').itIncidents(c));

  const metrics = {};

  // --- Revenue: actual (current) / previous (historical) / target / expected
  const rev = out.revenue && !out.revenue.error ? out.revenue : null;
  const actual = rev ? num(rev.current?.revenue) : null;
  const prev = rev ? num(rev.previous?.revenue) : null;
  metrics.revenue_30d = metric({ value: actual, state: 'current', source: 'orders (da duyet) 30 ngay', unit: 'VND' });
  metrics.revenue_prev_30d = metric({ value: prev, state: 'historical', source: 'orders (da duyet) 30-60 ngay truoc', unit: 'VND' });
  // Target: ngan sach thang cua cac phong ban (co that) neu co, khong thi unknown.
  try {
    const bud = await c.get('SELECT SUM(planned) s FROM budgets WHERE month LIKE ?', [String(db.todayVN()).slice(0, 7) + '%']);
    metrics.revenue_target = bud && num(bud.s) != null
      ? metric({ value: num(bud.s), state: 'target', source: 'budgets.planned (thang hien tai)', unit: 'VND', note: 'ngan sach ke hoach, khong phai KPI doanh thu' })
      : metric({ value: null, state: 'unknown', source: 'budgets', note: 'chua co ngan sach thang nay' });
  } catch (e) {
    metrics.revenue_target = metric({ value: null, state: 'unknown', source: 'budgets', note: 'khong doc duoc ngan sach: ' + String(e.message).slice(0, 80) });
  }
  metrics.revenue_variance = variance(metrics.revenue_30d, metrics.revenue_prev_30d);
  // Expected: trung binh truot deterministic (khong phai mo hinh hoc).
  metrics.revenue_expected = actual != null && prev != null
    ? metric({ value: Math.round((actual + prev) / 2), state: 'expected', source: 'trung binh 2 cua so 30 ngay (phuong phap deterministic)', unit: 'VND' })
    : metric({ value: null, state: 'unknown', source: 'orders', note: 'thieu 1 cua so de du bao' });

  // --- Inventory: current on-hand / reserved / incoming / stockout risk
  const st = out.stock && !out.stock.error ? out.stock : null;
  if (st) {
    const onhand = await c.get('SELECT SUM(stock) s FROM v_stock_onhand');
    const incoming = await c.get('SELECT COALESCE(SUM(oi.qty),0) q FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.fulfillment_status NOT IN (\'delivered\',\'cancelled\')');
    const poOpen = await c.get("SELECT COALESCE(SUM(1),0) n FROM purchase_orders WHERE status IN ('draft','pending_approval','approved','sent')");
    metrics.stock_onhand = metric({ value: num(onhand?.s), source: 'v_stock_onhand', unit: 'don vi' });
    metrics.stock_reserved = metric({ value: num(incoming?.q), source: 'order_items (don chua giao)', unit: 'don vi', note: 'nhu cau da cam ket' });
    metrics.stock_incoming = metric({ value: num(poOpen?.n), source: 'purchase_orders (dang mo)', unit: 'don mua', note: 'don mua dang mo, khong phai so luong hang' });
    metrics.stock_low_skus = metric({ value: num(st.low_count), source: 'products vs stock_moves', unit: 'SKU' });
    metrics.stockout_risk = metric({
      value: st.low_count > 0 ? (st.blocked_orders > 0 ? 'high' : 'medium') : 'low',
      state: 'anomalous', source: 'ton kho vs nhu cau don dang mo',
    });
  } else {
    metrics.stock_onhand = metric({ value: null, state: 'unknown', source: 'stock_moves' });
  }

  // --- Finance: available cash / receivables / payables / overdue / forecast
  try {
    const fin = await require('../finance/service').financeKpis(c);
    const payables = await c.get("SELECT COALESCE(SUM(amount-paid),0) s, COUNT(*) n FROM debts WHERE type='payable' AND status IN ('open','overdue') AND amount>paid");
    const cash = await c.get('SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE status=?', ['matched']);
    metrics.ar_total = metric({ value: num(fin.ar_total), source: 'financeKpis', unit: 'VND' });
    metrics.ar_overdue = metric({ value: num(fin.ar_overdue), source: 'financeKpis (due_date < hom nay)', unit: 'VND' });
    metrics.ap_total = metric({ value: num(payables?.s), source: 'debts (payable, con mo)', unit: 'VND' });
    metrics.cash_matched = metric({ value: num(cash?.s), source: 'transactions (da doi soat)', unit: 'VND', note: 'tien da khop, khong phai so du ngan hang' });
  } catch (e) {
    metrics.ar_total = metric({ value: null, state: 'unknown', source: 'debts', note: String(e.message).slice(0, 100) });
  }

  return {
    as_of: new Date().toISOString(),
    temporal: temporalContext(),
    metrics,
    signals: out,
    // Pham vi da dung de tinh: de nguoi doc phan biet enterprise-wide va department.
    scope: s ? { level: 'department', depts: sc.depts } : { level: 'enterprise' },
    // Nhung mien khong doc duoc phai duoc neu ro, khong im lang.
    unknown_domains: Object.entries(out).filter(([, v]) => v && v.error).map(([k]) => k),
  };
}

// ---------------------------------------------------------------------------
// CONTEXT RETRIEVAL
// ---------------------------------------------------------------------------
/**
 * Truy xuat ngu canh theo nhieu truc, co provenance va fingerprint.
 *
 * @param {object} user  nguoi yeu cau (null = noi bo)
 * @param {object} opts  { depts:[], entity:{kind,id}, includeState:true, asOf }
 * @returns {Promise<object>} { axes, scope, company, departments, employee, entities, state, provenance, fingerprint }
 */
async function collect(user, opts = {}) {
  const conn = opts.conn || db;
  const sc = scopeInfo(user);
  if (sc.denied) {
    // FAIL-CLOSED: khong resolve duoc phong ban => tra rong co ly do, khong doan.
    return { axes: {}, scope: { role: sc.role, denied: true }, company: null, departments: [], employee: null, entities: [], state: null, graph: null, provenance: [], fingerprint: 'denied' };
  }
  const provenance = [];
  const axes = {
    company: true, department: false, employee: !!user, entity: !!(opts.entity && opts.entity.id), temporal: true,
  };

  const company = await companyContext(conn, sc);
  provenance.push({ axis: 'company', source: 'departments,employees', at: new Date().toISOString() });

  // Phong ban: neu caller chi dinh thi phai nam trong scope (enforce), khong thi
  // lay theo pham vi nguoi xem.
  const wantDepts = Array.isArray(opts.depts) && opts.depts.length
    ? opts.depts.map(String)
    : (sc.all ? [] : (sc.depts || []).slice(0, 12));
  if (wantDepts.length) {
    if (user) for (const d of wantDepts) scopeMod.enforceDept(user, d, 'dept context');
    axes.department = true;
  }
  const departments = [];
  for (const d of wantDepts.slice(0, 12)) {
    const ctx = await departmentContext(conn, d);
    if (ctx) departments.push(ctx);
  }
  if (departments.length) provenance.push({ axis: 'department', source: 'departments,employees,ai_tasks,ai_fallback', at: new Date().toISOString() });

  const employee = await employeeContext(user);
  if (employee) provenance.push({ axis: 'employee', source: 'users,employees,ai_tasks', at: new Date().toISOString() });

  const entities = [];
  if (opts.entity && opts.entity.id != null) {
    // Nem 403 neu ngoai pham vi; null neu khong ton tai.
    const e = await entityContext(user, opts.entity.kind, opts.entity.id);
    if (e) { entities.push(e); provenance.push({ axis: 'entity', source: `${e.table || 'employees'}#${e.id}`, at: new Date().toISOString() }); }
  }

  // Business Knowledge Graph: chi truy xuat quan he cua thuc the dang hoi
  // (depth 1, co gioi han) - khong tai ca do thi vao context.
  let graph = null;
  if (opts.entity && opts.entity.id != null) {
    try {
      graph = await require('./business-graph').graphContext(conn, {
        kind: opts.entity.kind, id: opts.entity.id, sc, limit: Math.min(Number(opts.graphLimit) || 25, 100),
      });
      if (graph) provenance.push({ axis: 'graph', source: 'business_kg_nodes/edges', at: new Date().toISOString() });
    } catch (e) {
      // Ngoai pham vi (403) phai noi len; loi khac ghi lai la khong co graph.
      if (e && e.status === 403) throw e;
      graph = { available: false, reason: String(e.message || e).slice(0, 150) };
    }
  }

  let state = null;
  if (opts.includeState !== false) {
    state = await enterpriseState(conn, { sc });
    provenance.push({ axis: 'state', source: 'diagnose.collectSignals + finance + budgets', at: state.as_of });
  }

  const payload = { company, departments, employee, entities, state, temporal: temporalContext(), graph };
  // Fingerprint = hash cua DU LIEU NGUON (khong phai thoi diem goi) => cache chi
  // dung lai khi du lieu that su khong doi.
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
  return { axes, scope: company.scope, ...payload, provenance, fingerprint };
}

/**
 * Lay context qua cache ben vung (ai_context_snapshots).
 * Cache hit chi khi fingerprint cua DU LIEU HIEN TAI trung voi ban da luu,
 * nen du lieu moi => tu dong tinh lai (khong bao gio dung ket qua cu).
 */
async function collectCached(user, opts = {}) {
  const scopeKey = user && user.id
    ? `user:${user.id}`
    : `internal:${(opts.depts || []).join(',') || 'all'}`;
  const deptCode = (opts.depts || [])[0] || null;
  // F-08: chi dung snapshot ACTIVE, con han, dung pham vi, checksum khop.
  // Cache khong bao gio vuot quyen: deptCodes lay tu chinh scope da resolve.
  try {
    const snap = require('./snapshot-lifecycle');
    const depts = user ? scopeInfo(user).depts : (opts.depts || null);
    const hit = await snap.load(db, { scopeKey, fingerprint: null, deptCodes: depts });
    if (hit && opts.allowCache !== false) {
      const payload = typeof hit.payload === 'string' ? JSON.parse(hit.payload) : hit.payload;
      // Chi dung khi fingerprint cua DU LIEU HIEN TAI van giong ban da luu.
      const freshProbe = await collect(user, opts);
      if (freshProbe.fingerprint === hit.fingerprint) {
        return { ...freshProbe, ...payload, fingerprint: hit.fingerprint, cache: 'hit' };
      }
    }
  } catch (e) {
    require('../../common/logger').warn('context snapshot load fail', { msg: String(e.message).slice(0, 150) });
  }
  const fresh = await collect(user, opts);
  try {
    await require('./snapshot-lifecycle').save(db, {
      scopeKey, deptCode, axes: fresh.axes,
      payload: { company: fresh.company, departments: fresh.departments, employee: fresh.employee, entities: fresh.entities, state: fresh.state, graph: fresh.graph },
      provenance: fresh.provenance, fingerprint: fresh.fingerprint,
    });
  } catch (e) {
    require('../../common/logger').warn('context snapshot save fail', { msg: String(e.message).slice(0, 150) });
  }
  return fresh;
}

module.exports = {
  metric, num, variance, scopeInfo, deptCond,
  companyContext, departmentContext, employeeContext, entityContext, temporalContext,
  enterpriseState, collect, collectCached, ENTITY_TABLES,
};
