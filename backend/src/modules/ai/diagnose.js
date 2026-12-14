'use strict';
// diagnose.js — CHAN DOAN NGUYEN NHAN GOC, khong chi bao trieu chung (§III.3).
//
// Vi du bat buoc: "doanh thu giam" KHONG duoc tra ve thong bao "doanh thu giam".
// Phai thu thap bang chung tu nhieu phong ban roi loai tru dan:
//   - Sales: conversion (win-rate), lead ton dong, so don 30d vs 30d truoc.
//   - Marketing: chi phi chien dich, lead moi tu chien dich.
//   - Supply/Ops: ton kho thap co chan don khong, van don ton.
//   - Finance: AR qua han co lam khach ngung mua khong.
// Moi ket luan co `evidence` (so lieu that + query nguon) va `confidence` ro.
//
// KHONG SU DUNG LLM O DAY: day la tang 1 (deterministic). Ket qua la du lieu
// that, khong phai van xuoi do model sinh ra.

const { sinceVN, todayVN } = require('../../common/db');

function pct(now, prev) {
  if (!prev) return null;             // khong biet (khong duoc tra 0%)
  return Math.round(((now - prev) / prev) * 1000) / 10;
}

/**
 * Dieu kien SQL gioi han 1 bang theo phong ban nguoi xem, dung resource_dept.
 *
 * Fail-closed, va KHONG tra 0 gia:
 *   - sc null / all            => { cond:'', params:[] }  (toan doanh nghiep)
 *   - sc co phong ban          => loc theo resource_dept
 *   - bang chua co ban ghi resource_dept nao => { unavailable:true } de caller
 *     bao "khong co du lieu cho pham vi cua ban" thay vi bao 0.
 *
 * @param {object} c db adapter
 * @param {object|null} sc context.scopeInfo(user)
 * @param {string} table ten bang nguon
 * @param {string} idCol cot id trong cau lenh cua caller (co the co alias)
 */
async function deptScopeSql(c, sc, table, idCol = 'id') {
  if (!sc || sc.all) return { cond: '', params: [], scoped: false };
  const depts = (sc.depts || []).map(String);
  if (!depts.length) return { cond: ' AND FALSE', params: [], scoped: true };
  const any = await c.get('SELECT COUNT(*) c FROM resource_dept WHERE table_name=?', [table]);
  if (!Number(any?.c || 0)) {
    return {
      cond: '', params: [], scoped: true, unavailable: true,
      reason: `${table} chua gan duoc phong ban nao trong resource_dept`,
    };
  }
  const ph = depts.map(() => '?').join(',');
  return {
    cond: ` AND ${idCol} IN (SELECT record_id FROM resource_dept WHERE table_name='${table}' AND dept_code IN (${ph}))`,
    params: depts, scoped: true,
  };
}

/** Ket qua khi bang nguon khong gan duoc phong ban: noi ro, khong bia 0. */
function unavailable(sig, reason) {
  return { unavailable: true, reason: reason || 'khong co du lieu cho pham vi phong ban cua ban', scope: 'department' };
}

async function revenueSplit(c, sc = null) {
  const { APPROVED_REVENUE_SQL } = require('../sales/service');
  // Scope phong ban: loc tren resource_dept cua don (don khong co cot dept_code).
  const s = await deptScopeSql(c, sc, 'orders', 'o.id');
  if (s.unavailable) {
    return { ...unavailable('revenue', s.reason), current: { revenue: null, orders: null }, previous: { revenue: null, orders: null } };
  }
  const cond = { sql: s.cond, params: s.params };
  const cur = await c.get(`SELECT COALESCE(SUM(o.amount),0) s, COUNT(*) n FROM orders o WHERE o.order_date >= ? AND ${APPROVED_REVENUE_SQL}${cond.sql}`, [sinceVN(30), ...cond.params]);
  const prevFrom = sinceVN(60);
  const prev = await c.get(
    `SELECT COALESCE(SUM(o.amount),0) s, COUNT(*) n FROM orders o WHERE o.order_date >= ? AND o.order_date < ? AND ${APPROVED_REVENUE_SQL}${cond.sql}`,
    [prevFrom, sinceVN(30), ...cond.params]
  );
  return {
    current: { revenue: Number(cur?.s || 0), orders: Number(cur?.n || 0), window_days: 30, from: sinceVN(30) },
    previous: { revenue: Number(prev?.s || 0), orders: Number(prev?.n || 0), window_days: 30, from: prevFrom, to: sinceVN(30) },
    scope: s.scoped ? 'department' : 'enterprise',
  };
}

/** San pham duoi nguong ton kho + co don dang mo can den no. */
async function stockRisk(c) {
  const rows = await c.query(
    `SELECT p.sku, p.name, COALESCE((SELECT SUM(qty) FROM stock_moves s WHERE s.product_sku=p.sku),0) AS stock, p.stock_alert
       FROM products p ORDER BY p.sku`
  );
  const low = rows.filter((r) => Number(r.stock) <= Number(r.stock_alert));
  let demand = new Map();
  if (low.length) {
    const skus = low.map((r) => r.sku);
    const ph = skus.map(() => '?').join(',');
    const d = await c.query(
      `SELECT oi.product_sku, COALESCE(SUM(oi.qty),0) q
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE oi.product_sku IN (${ph}) AND o.fulfillment_status NOT IN ('delivered','cancelled')
        GROUP BY oi.product_sku`, skus
    );
    demand = new Map(d.map((r) => [r.product_sku, Number(r.q)]));
  }
  return {
    low_count: low.length,
    items: low.slice(0, 10).map((r) => ({ sku: r.sku, name: r.name, stock: Number(r.stock), alert: Number(r.stock_alert), pending_demand: demand.get(r.sku) || 0 })),
    blocked_orders: [...demand.values()].reduce((s, v) => s + v, 0),
  };
}

async function leadPipeline(c) {
  const rows = await c.query('SELECT stage, COUNT(*) c FROM leads GROUP BY stage');
  const by = Object.fromEntries(rows.map((r) => [r.stage, Number(r.c)]));
  const stale = await c.get(
    "SELECT COUNT(*) c FROM leads WHERE stage NOT IN ('won','lost') AND (last_touch IS NULL OR last_touch < ?)",
    [sinceVN(14)]
  );
  const won = by.won || 0, lost = by.lost || 0;
  return { by_stage: by, win_rate: (won + lost) ? Math.round((won / (won + lost)) * 1000) / 10 : null, stale_14d: Number(stale?.c || 0), open: Object.entries(by).filter(([k]) => !['won', 'lost'].includes(k)).reduce((s, [, v]) => s + v, 0) };
}

async function arAging(c, sc = null) {
  // debts khong co cot dept_code -> scope qua resource_dept.
  const s = await deptScopeSql(c, sc, 'debts', 'id');
  if (s.unavailable) return { ...unavailable('ar', s.reason), total: null, overdue: null, overdue_count: null };
  const rows = await c.query(`SELECT amount, paid, due_date, status FROM debts WHERE type='receivable' AND status IN ('open','overdue')${s.cond}`, s.params);
  const today = todayVN();
  let overdue = 0, overdueCount = 0, total = 0;
  for (const d of rows) {
    const remain = Number(d.amount) - Number(d.paid);
    if (!(remain > 0)) continue;
    total += remain;
    if (d.due_date && String(d.due_date).slice(0, 10) < today) { overdue += remain; overdueCount += 1; }
  }
  return { total, overdue, overdue_count: overdueCount };
}

async function slaAndTickets(c, sc = null) {
  // tickets khong co cot dept_code -> scope qua resource_dept.
  const s = await deptScopeSql(c, sc, 'tickets', 'id');
  if (s.unavailable) return { ...unavailable('tickets', s.reason), open: null, sla_breach: null, older_than_3d: null };
  const cond = s.cond;
  const params = s.params;
  const open = await c.get(`SELECT COUNT(*) c FROM tickets WHERE status IN ('open','processing')${cond}`, params);
  // v_sla_breach la view tren tickets (cung cot id) -> dung lai cung dieu kien scope.
  const breach = await c.get(`SELECT COUNT(*) c FROM v_sla_breach${cond ? ` WHERE id IN (SELECT record_id FROM resource_dept WHERE table_name='tickets' AND dept_code IN (${(sc.depts || []).map(() => '?').join(',') || "''"}))` : ''}`, params);
  const aging = await c.get(
    `SELECT COUNT(*) c FROM tickets WHERE status IN ('open','processing') AND created_at < ?${cond}`, [sinceVN(3), ...params]
  );
  return { open: Number(open?.c || 0), sla_breach: Number(breach?.c || 0), older_than_3d: Number(aging?.c || 0) };
}

async function shipmentsOpen(c) {
  const rows = await c.query("SELECT status, COUNT(*) c FROM shipments WHERE status IN ('pending','shipping') GROUP BY status");
  const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.c)]));
  return { pending: by.pending || 0, shipping: by.shipping || 0, total: (by.pending || 0) + (by.shipping || 0) };
}

async function campaignRoi(c) {
  const rows = await c.query('SELECT * FROM v_campaign_roi');
  const cost = rows.reduce((s, r) => s + Number(r.cost || 0), 0);
  const orders = rows.reduce((s, r) => s + Number(r.orders || 0), 0);
  const leads = rows.reduce((s, r) => s + Number(r.leads || 0), 0);
  return { campaigns: rows.length, cost, orders, leads, cost_per_order: orders ? Math.round(cost / orders) : null, cost_per_lead: leads ? Math.round(cost / leads) : null };
}

async function itIncidents(c) {
  const open = await c.get("SELECT COUNT(*) c FROM it_incidents WHERE status IN ('open','fixing')");
  const p1 = await c.get("SELECT COUNT(*) c FROM it_incidents WHERE severity='p1' AND status IN ('open','fixing')");
  const p2 = await c.get("SELECT COUNT(*) c FROM it_incidents WHERE severity='p2' AND status IN ('open','fixing')");
  const aged = await c.get("SELECT COUNT(*) c FROM it_incidents WHERE status IN ('open','fixing') AND created_at < ?", [sinceVN(2)]);
  const mttr = await c.get('SELECT AVG(mttr_min) a FROM it_incidents WHERE mttr_min IS NOT NULL');
  return {
    open: Number(open?.c || 0), p1_open: Number(p1?.c || 0), p2_open: Number(p2?.c || 0),
    older_than_2d: Number(aged?.c || 0),
    mttr_min: mttr?.a ? Math.round(Number(mttr.a)) : null,
  };
}

/**
 * Thu thập TẤT CẢ tín hiệu thật 1 lần (mỗi khối try riêng: 1 query lỗi không
 * làm mất toàn bộ chẩn đoán, nhưng khối đó ghi rõ `error` chứ không trả 0).
 */
async function collectSignals(c, sc = null) {
  const out = {};
  const safe = async (k, fn) => {
    try { out[k] = await fn(); }
    catch (e) { out[k] = { error: String(e.message || e).slice(0, 200) }; }
  };
  await safe('revenue', () => revenueSplit(c, sc));
  await safe('stock', () => stockRisk(c));
  await safe('leads', () => leadPipeline(c));
  await safe('ar', () => arAging(c, sc));
  await safe('tickets', () => slaAndTickets(c, sc));
  await safe('shipments', () => shipmentsOpen(c));
  await safe('campaigns', () => campaignRoi(c));
  await safe('it', () => itIncidents(c));
  return out;
}

/**
 * Chan doan 1 "van de" theo loai. Tra ve:
 *   { issue, severity, root_causes:[{cause, evidence, confidence, dept}],
 *     ruled_out:[{hypothesis, evidence}], actions:[{title, agent, api, level}] }
 * `confidence`: 'high' khi co so lieu truc tiep, 'medium' khi suy luan nhieu buoc,
 * 'low' khi thieu du lieu (ghi ro thieu gi).
 */
async function diagnose(c, issue, signals = null) {
  const s = signals || await collectSignals(c);
  switch (issue) {
    case 'revenue_drop': return diagnoseRevenue(s);
    case 'stock_out_risk': return diagnoseStock(s);
    case 'sla_breach': return diagnoseSla(s);
    case 'cash_gap': return diagnoseCash(s);
    case 'it_incident': return diagnoseItIncident(s);
    // Khong co playbook => KHONG duoc coi la binh thuong (noop). Tra 'unknown'
    // de caller dua cho nguoi / thu thap them du lieu.
    default: return {
      issue, severity: 'unknown', is_problem: null, root_causes: [], ruled_out: [], actions: [],
      note: `Chua co playbook chan doan cho "${issue}" — khong ket luan binh thuong`,
    };
  }
}

/**
 * IT INCIDENT — playbook rieng cua ha tang, KHONG phai SLA khach hang.
 * P1/P2 dang mo = su co nghiem trong; su co ton lau => thieu nguoi/quy trinh.
 */
function diagnoseItIncident(s) {
  const it = s.it || {};
  if (it.error) {
    return { issue: 'it_incident', severity: 'unknown', is_problem: null, root_causes: [], ruled_out: [], actions: [], note: 'Khong doc duoc su co IT: ' + it.error };
  }
  const causes = [];
  const evidence = [];
  if (it.p1_open > 0) {
    causes.push({ cause: `${it.p1_open} su co P1 dang mo`, confidence: 'high', dept: 'it', evidence: { p1_open: it.p1_open, open: it.open } });
    evidence.push({ metric: 'p1_open', value: it.p1_open, source: "it_incidents WHERE severity='p1'" });
  }
  if (it.p2_open > 0) causes.push({ cause: `${it.p2_open} su co P2 dang mo`, confidence: 'medium', dept: 'it', evidence: { p2_open: it.p2_open } });
  if (it.older_than_2d > 0) causes.push({ cause: `${it.older_than_2d} su co ton > 2 ngay (quy trinh/thieu nguoi)`, confidence: 'medium', dept: 'it', evidence: { older_than_2d: it.older_than_2d, open: it.open } });
  if (it.mttr_min != null && it.mttr_min > 240) causes.push({ cause: `MTTR ${it.mttr_min} phut > 4 gio`, confidence: 'medium', dept: 'it', evidence: { mttr_min: it.mttr_min } });
  return {
    issue: 'it_incident',
    severity: it.p1_open > 0 ? 'high' : (it.open > 0 ? 'medium' : 'low'),
    is_problem: it.open > 0,
    finding: `${it.open} su co IT dang mo (P1 ${it.p1_open}, P2 ${it.p2_open}), MTTR ${it.mttr_min ?? 'n/a'} phut`,
    root_causes: causes.length ? causes : [{ cause: 'Khong co su co IT dang mo', confidence: 'high', dept: 'it', evidence: it }],
    ruled_out: it.open === 0 ? [{ hypothesis: 'Su co ha tang', evidence: 'khong co su co nao dang mo' }] : [],
    actions: it.p1_open > 0 ? [{ title: 'Xu ly su co P1', agent: 'it', api: 'PATCH /api/it-incidents/:id', level: 2 }]
      : (it.open > 0 ? [{ title: 'Xu ly su co IT dang mo', agent: 'it', api: 'PATCH /api/it-incidents/:id', level: 2 }] : []),
    evidence,
  };
}

function diagnoseRevenue(s) {
  const rev = s.revenue || {};
  if (rev.error) return { issue: 'revenue_drop', severity: 'unknown', root_causes: [], ruled_out: [], actions: [], note: 'Khong doc duoc doanh thu: ' + rev.error };
  // Khong co du lieu cho pham vi nay => khong duoc coi la 0.
  if (rev.unavailable || rev.current?.revenue == null) {
    return {
      issue: 'revenue_drop', severity: 'unknown', is_problem: null, root_causes: [], ruled_out: [], actions: [],
      finding: null, note: `Khong co du lieu doanh thu cho pham vi cua ban: ${rev.reason || 'chua co don hang duoc gan phong ban'}`,
    };
  }
  const cur = rev.current.revenue, prev = rev.previous?.revenue ?? null;
  const delta = pct(cur, prev);
  const problems = [];
  const evidence = [];
  const ruledOut = [];

  // 1) Chuyen doi (conversion) xau?
  const wr = s.leads?.win_rate;
  if (wr != null) {
    evidence.push({ metric: 'win_rate', value: wr, source: 'leads GROUP BY stage' });
    if (wr < 20) problems.push({ cause: `Ty le chot thap (${wr}%)`, confidence: 'medium', dept: 'sales', evidence: { win_rate: wr, won: s.leads.by_stage?.won || 0, lost: s.leads.by_stage?.lost || 0 } });
    else ruledOut.push({ hypothesis: 'Ty le chot thap', evidence: `win_rate=${wr}% (binh thuong)` });
  }
  // 2) Lead ton dong (khong cham)
  if (s.leads?.stale_14d > 0) problems.push({ cause: `${s.leads.stale_14d} lead chua cham > 14 ngay`, confidence: 'high', dept: 'sales', evidence: { stale_14d: s.leads.stale_14d, open_leads: s.leads.open } });
  // 3) Thieu hang / giao hang ton
  if (s.stock?.low_count > 0) problems.push({ cause: `${s.stock.low_count} SKU duoi nguong ton, ${s.stock.blocked_orders} don dang cho hang`, confidence: 'high', dept: 'supply', evidence: { low: s.stock.items.slice(0, 5) } });
  if (s.shipments?.total > 0) problems.push({ cause: `${s.shipments.total} van don chua giao xong`, confidence: 'medium', dept: 'ops', evidence: s.shipments });
  // 4) AR qua han làm khách ngừng mua
  if (s.ar?.overdue > 0) problems.push({ cause: `AR qua han ${s.ar.overdue} làm xấu quan hệ khách hàng`, confidence: 'low', dept: 'finance', evidence: s.ar });
  // 5) Marketing đốt tiền
  if (s.campaigns?.cost_per_order == null && s.campaigns?.cost > 0) problems.push({ cause: 'Chi phi chien dich chua tao ra don nao', confidence: 'medium', dept: 'marketing', evidence: s.campaigns });
  else if (s.campaigns) ruledOut.push({ hypothesis: 'Marketing ton kem', evidence: `cost/order=${s.campaigns.cost_per_order ?? 'n/a'}` });

  const severity = delta != null && delta <= -20 ? 'high' : (delta != null && delta < 0 ? 'medium' : 'low');
  return {
    issue: 'revenue_drop',
    severity,
    finding: delta == null
      ? `Chua du lieu ky truoc de so sanh doanh thu (hien tai ${cur})`
      : `Doanh thu 30d: ${cur} vs ${prev} ky truoc (${delta}%)`,
    is_problem: delta != null && delta < 0,
    root_causes: problems.length ? problems : [{ cause: 'Khong tim thay nguyen nhan nghiep vu ro rang tu du lieu hien co', confidence: 'low', dept: 'ceo', evidence: { delta } }],
    ruled_out: ruledOut,
    actions: problems.slice(0, 4).map((p) => ({
      title: p.cause,
      agent: p.dept,
      api: p.dept === 'finance' ? 'POST /api/debts/remind-all'
        : p.dept === 'supply' ? 'POST /api/purchase-orders'
          : p.dept === 'marketing' ? 'GET /api/marketing/roi'
            : 'GET /api/departments/overview',
      level: p.dept === 'supply' ? 2 : 1,
    })),
    evidence,
  };
}

function diagnoseStock(s) {
  const st = s.stock || {};
  if (st.error) return { issue: 'stock_out_risk', severity: 'unknown', root_causes: [], ruled_out: [], actions: [], note: 'Khong doc duoc ton kho: ' + st.error };
  const causes = [];
  if (st.low_count > 0) {
    causes.push({
      cause: `${st.low_count} SKU duoi nguong; ${st.blocked_orders} don dang cho hang`,
      confidence: 'high', dept: 'supply',
      evidence: { items: st.items, blocked_orders: st.blocked_orders },
    });
  }
  return {
    issue: 'stock_out_risk',
    severity: st.blocked_orders > 0 ? 'high' : (st.low_count > 0 ? 'medium' : 'low'),
    is_problem: st.low_count > 0,
    finding: `${st.low_count} SKU duoi nguong ton kho`,
    root_causes: causes.length ? causes : [{ cause: 'Ton kho trong nguong', confidence: 'high', dept: 'supply', evidence: { items: [] } }],
    ruled_out: st.low_count === 0 ? [{ hypothesis: 'Thieu hang', evidence: 'khong SKU nao duoi nguong' }] : [],
    actions: st.low_count > 0 ? [{
      title: `Tao yeu cau mua hang cho ${st.low_count} SKU thieu`,
      agent: 'supply', api: 'POST /api/purchase-orders', level: 2,
    }] : [],
  };
}

function diagnoseSla(s) {
  const t = s.tickets || {};
  if (t.error) return { issue: 'sla_breach', severity: 'unknown', root_causes: [], ruled_out: [], actions: [], note: 'Khong doc duoc ticket: ' + t.error };
  if (t.unavailable || t.sla_breach == null) {
    return { issue: 'sla_breach', severity: 'unknown', is_problem: null, root_causes: [], ruled_out: [], actions: [], finding: null, note: `Khong co du lieu ticket cho pham vi cua ban: ${t.reason || 'chua gan duoc phong ban'}` };
  }
  const causes = [];
  if (t.sla_breach > 0) {
    // Nguyen nhan: qua tai hay quy trinh? So sanh ticket ton > 3 ngay / tong dang mo.
    const aged = t.older_than_3d || 0;
    const ratio = t.open ? Math.round((aged / t.open) * 100) : 0;
    if (t.open > 0 && ratio >= 50) causes.push({ cause: `Ticket ton qua lau (${aged}/${t.open} = ${ratio}% > 3 ngay) => quy trinh xu ly cham`, confidence: 'medium', dept: 'cskh', evidence: t });
    else causes.push({ cause: `${t.sla_breach} ticket vuot SLA (khong thay ton dong bat thuong) => co the thieu nguoi/tai thoi diem`, confidence: 'medium', dept: 'cskh', evidence: t });
  }
  return {
    issue: 'sla_breach',
    severity: t.sla_breach > 0 ? 'high' : 'low',
    is_problem: t.sla_breach > 0,
    finding: `${t.sla_breach} ticket vuot SLA / ${t.open} dang mo`,
    root_causes: causes.length ? causes : [{ cause: 'Khong co ticket vuot SLA', confidence: 'high', dept: 'cskh', evidence: t }],
    ruled_out: [],
    actions: t.sla_breach > 0 ? [{ title: 'Xu ly ticket vuot SLA', agent: 'cskh', api: 'GET /api/cskh/sla', level: 1 }] : [],
  };
}

function diagnoseCash(s) {
  const ar = s.ar || {};
  if (ar.error) return { issue: 'cash_gap', severity: 'unknown', root_causes: [], ruled_out: [], actions: [], note: 'Khong doc duoc cong no: ' + ar.error };
  if (ar.unavailable || ar.overdue == null) {
    return { issue: 'cash_gap', severity: 'unknown', is_problem: null, root_causes: [], ruled_out: [], actions: [], finding: null, note: `Khong co du lieu cong no cho pham vi cua ban: ${ar.reason || 'chua gan duoc phong ban'}` };
  }
  const causes = [];
  if (ar.overdue > 0) causes.push({ cause: `AR qua han ${ar.overdue} (${ar.overdue_count} khoan)`, confidence: 'high', dept: 'finance', evidence: { overdue: ar.overdue, overdue_count: ar.overdue_count, total: ar.total } });
  return {
    issue: 'cash_gap',
    severity: ar.overdue > 0 ? 'high' : 'low',
    is_problem: ar.overdue > 0,
    finding: `AR tong ${ar.total}, qua han ${ar.overdue}`,
    root_causes: causes.length ? causes : [{ cause: 'Khong co no qua han', confidence: 'high', dept: 'finance', evidence: ar }],
    ruled_out: [],
    actions: ar.overdue > 0 ? [{ title: 'Nhac no dung khoan qua han', agent: 'finance', api: 'POST /api/debts/remind-all', level: 2 }] : [],
  };
}

module.exports = { collectSignals, diagnose, revenueSplit, stockRisk, leadPipeline, arAging, campaignRoi, itIncidents, diagnoseItIncident };
