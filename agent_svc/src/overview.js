// overview read-only cho agent_svc — tong hop 12 khoi tu DB chung (khong ghi, khong cron).
// Moi khoi try/catch rieng — 1 khoi loi khong sap overview.
const { todayVN, sinceVN } = require('./db');
// [L8] Doanh thu: 1 nguon dinh nghia (giong backend APPROVED_REVENUE_SQL).
const { APPROVED_REVENUE_SQL } = require('./revenue');

async function safe(fn) {
  try { return await fn(); }
  catch (e) { return { status: e.code === '42501' ? 'forbidden' : 'unavailable' }; }
}

async function getOverview(conn) {
  const db = require('./db');
  const c = (conn && conn.run) ? conn : db;
  const out = {};

  // Privileged signals are available only via the backend's scoped context.
  out.ceo = { status: 'forbidden' };
  out.finance = { status: 'forbidden' };
  out.hr = { status: 'forbidden' };

  out.sales = await safe(async () => {
    const rev = await c.get('SELECT COALESCE(SUM(amount),0) s, COUNT(*) co FROM orders WHERE order_date >= ? AND ' + APPROVED_REVENUE_SQL, [sinceVN(30)]);
    const {won, lost} = await c.get(`SELECT COUNT(*) FILTER (WHERE stage='won') AS won,
      COUNT(*) FILTER (WHERE stage='lost') AS lost FROM leads`);
    const win_rate = won + lost ? Math.round(won / (won + lost) * 1000) / 10 : null;
    const {customers, returning_customers} = await c.get(`SELECT COUNT(*) AS customers,
      COUNT(*) FILTER (WHERE orders_count >= 2) AS returning_customers FROM (
      SELECT customer_id, COUNT(*) AS orders_count FROM orders
      WHERE customer_id IS NOT NULL AND ${APPROVED_REVENUE_SQL} GROUP BY customer_id
    ) counts`);
    const retention = customers ? Math.round(returning_customers / customers * 1000) / 10 : null;
    return { revenue30d: rev.s, orders30d: rev.co, win_rate, retention };
  });

  out.marketing = await safe(async () => {
    return c.get(`SELECT COUNT(*) AS campaigns, COALESCE(SUM(cost),0) AS cost,
      COALESCE(SUM(l.n),0) AS leads, COALESCE(SUM(l.won),0) AS orders FROM campaigns c
      LEFT JOIN (SELECT campaign_id, COUNT(*) AS n, COUNT(*) FILTER (WHERE stage='won') AS won
                 FROM leads GROUP BY campaign_id) l ON l.campaign_id=c.id`);
  });

  out.cskh = await safe(async () => {
    const stats = await c.get(`SELECT COUNT(*) FILTER (WHERE status IN ('open','processing')) AS open,
      COUNT(*) FILTER (WHERE status IN ('open','processing') AND sla_due < statement_timestamp()) AS sla_breach,
      COUNT(*) FILTER (WHERE status IN ('resolved','closed')) AS resolved,
      COUNT(*) FILTER (WHERE status IN ('resolved','closed') AND reopen_count > 0) AS reopened,
      (SELECT AVG(stars) FROM ratings) AS csat FROM tickets`);
    const {open, sla_breach, resolved, reopened, csat} = stats;
    const fcr = resolved ? Math.round((resolved - reopened) / resolved * 1000) / 10 : null;
    return { open, sla_breach, csat_avg:csat == null ? null : Math.round(Number(csat) * 100) / 100, fcr };
  });

  out.ops = await safe(async () => {
    const { low } = await c.get(`SELECT COUNT(*) AS low FROM products p LEFT JOIN
      (SELECT product_sku,SUM(qty) AS stock FROM stock_moves GROUP BY product_sku) s
      ON s.product_sku=p.sku WHERE COALESCE(s.stock,0)<=p.stock_alert`);
    const ship = await c.get("SELECT COUNT(*) c FROM shipments WHERE status IN ('pending','shipping')");
    const sop = await c.get("SELECT COUNT(*) c FROM sop_tasks WHERE status='overdue'");
    return { stock_low: low, shipments_open: Number(ship?.c || 0), sop_overdue: Number(sop?.c || 0) };
  });

  out.supply = await safe(async () => {
    const po = await c.get("SELECT COUNT(*) c FROM purchase_orders WHERE status IN ('draft','pending_approval','approved','sent')");
    const sup = await c.get('SELECT COUNT(*) c FROM suppliers');
    return { po_open: Number(po?.c || 0), suppliers: Number(sup?.c || 0) };
  });

  out.it = await safe(async () => {
    const {open, p1_open, mttr} = await c.get(`SELECT
      COUNT(*) FILTER (WHERE status IN ('open','fixing')) AS open,
      COUNT(*) FILTER (WHERE severity='p1' AND status IN ('open','fixing')) AS p1_open,
      AVG(mttr_min) AS mttr FROM it_incidents`);
    // P0-05: bo cong thuc uptime tu nghi ra (truoc day Math.max(90, 100 - ...)).
    // Khong co du lieu monitoring => null, khong bia con so.
    return { open, p1_open, mttr_min: mttr == null ? null : Math.round(Number(mttr)), uptime_estimate: null, note: 'Chua co du lieu uptime that (can monitoring).' };
  });

  out.legal = await safe(async () => {
    const pend = await c.get("SELECT COUNT(*) c FROM contracts WHERE status IN ('pending_approval','legal_review')");
    const risks = await c.get("SELECT COUNT(*) c FROM risks WHERE status='open'");
    return { contracts_pending: Number(pend?.c || 0), risks_open: Number(risks?.c || 0) };
  });

  out.qa = await safe(async () => {
    const {total,fail,repeat} = await c.get(`SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE result='fail') AS fail,
      COUNT(*) FILTER (WHERE repeat_of IS NOT NULL) AS repeat FROM qa_checks`);
    return { total, fail, defect_rate:total ? Math.round(fail / total * 1000) / 10 : null, repeat };
  });

  out.product = await safe(async () => {
    const rows = await c.query('SELECT stage, COUNT(*) c FROM product_features GROUP BY stage');
    const byStage = {};
    for (const r of rows) byStage[r.stage] = Number(r.c);
    return { by_stage: byStage, total: rows.reduce((s, r) => s + Number(r.c), 0) };
  });

  const suggestions = [];
  // P0-05: chi dua tren so lieu THAT (khong pad cho du 5).
  if (Number(out.finance?.ar_overdue || 0) > 0) suggestions.push({ title: 'Thu hoi AR qua han', why: `${out.finance.ar_overdue_count || 0} khoan qua han, con ${Number(out.finance.ar_overdue).toLocaleString('vi-VN')}d`, raci: { R: 'accountant', A: 'cfo' }, api: 'POST /api/debts/remind-all', deadline: 'hom nay 17h' });
  if (Number(out.ops?.stock_low || 0) > 0) suggestions.push({ title: 'Nhap bu ton kho do', why: `${out.ops.stock_low} SKU duoi nguong`, raci: { R: 'warehouse', A: 'coo' }, api: 'POST /api/stock/in', deadline: 'trong 48h' });
  if (Number(out.cskh?.sla_breach || 0) > 0) suggestions.push({ title: 'Xu ly ticket tre SLA', why: `${out.cskh.sla_breach} ticket breach`, raci: { R: 'cskh', A: 'manager' }, api: 'GET /api/cskh/sla', deadline: 'trong 4h' });
  if (Number(out.ceo?.approvals_pending || 0) > 0) suggestions.push({ title: 'Duyet chung tu ton', why: `${out.ceo.approvals_pending} approval pending`, raci: { R: 'manager', A: 'ceo' }, api: 'POST /api/approvals/:id/decide', deadline: 'hom nay' });
  if (Number(out.marketing?.leads || 0) > 0) suggestions.push({ title: 'Cham lead moi', why: `${out.marketing.leads} leads can cham`, raci: { R: 'sales', A: 'manager' }, api: 'POST /api/leads/:id/convert', deadline: 'trong 24h' });
  out.agent_suggestion = suggestions.slice(0, 5);
  out.generated_at = new Date().toISOString();
  out.business_day = todayVN();
  return out;
}

function dailyBrief(ov) {
  const L = [];
  L.push(`# Daily Brief — ${ov.business_day || todayVN()}`);
  L.push(``);
  const field = (part, key, suffix = '') => {
    if (part?.status === 'forbidden') return 'không có quyền';
    if (part?.status === 'stale') return 'đã cũ';
    if (!part || part.status === 'unavailable') return 'không khả dụng';
    const value = part[key];
    if (value == null || value === '') return 'chưa có dữ liệu';
    const numeric = typeof value === 'string' && /^-?\d+$/.test(value) ? BigInt(value) : Number(value);
    return typeof numeric === 'bigint' || Number.isFinite(numeric) ? numeric.toLocaleString('vi-VN') + suffix : 'không khả dụng';
  };
  L.push(`- Doanh thu 30 ngày ${field(ov.sales,'revenue30d','đ')} | Đơn ${field(ov.sales,'orders30d')} | Win-rate ${field(ov.sales,'win_rate','%')} | Retention ${field(ov.sales,'retention','%')}`);
  L.push(`- AR ${field(ov.finance,'ar_total','đ')} | Quá hạn ${field(ov.finance,'ar_overdue','đ')} | DSO ${field(ov.finance,'dso',' ngày')} | Tồn thấp ${field(ov.ops,'stock_low')} | Trễ SLA ${field(ov.cskh,'sla_breach')}`);
  L.push(`- Nhân sự ${field(ov.hr,'headcount')} | Có mặt ${field(ov.hr,'present_today')} | Turnover ${field(ov.hr,'turnover_30d','%')} | QA lỗi ${field(ov.qa,'fail')} | IT mở ${field(ov.it,'open')}`);
  L.push(``);
  L.push(`## 5 viec hom nay`);
  (ov.agent_suggestion || []).slice(0, 5).forEach((s, i) => {
    L.push(`${i + 1}. ${s.title} — ${s.why} (R:${s.raci?.R}/A:${s.raci?.A}, ${s.api}, han: ${s.deadline})`);
  });
  L.push(``);
  L.push(`_Doc 2 phut. Chi tiet: GET /api/departments/overview_`);
  return L.join('\n');
}

module.exports = { getOverview, dailyBrief };
