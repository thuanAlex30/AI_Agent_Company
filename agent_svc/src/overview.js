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
    const won = await c.get("SELECT COUNT(*) c FROM leads WHERE stage='won'");
    const lost = await c.get("SELECT COUNT(*) c FROM leads WHERE stage='lost'");
    const w = Number(won?.c || 0), l = Number(lost?.c || 0);
    const win_rate = (w + l) ? Math.round(w / (w + l) * 1000) / 10 : null;
    const r1 = await c.get('SELECT COUNT(DISTINCT customer_id) c FROM orders WHERE ' + APPROVED_REVENUE_SQL);
    const r2 = await c.get('SELECT COUNT(*) c FROM (SELECT customer_id FROM orders WHERE ' + APPROVED_REVENUE_SQL + ' GROUP BY customer_id HAVING COUNT(*) >= 2) AS repeat_customers');
    const retention = Number(r1?.c || 0) ? Math.round(Number(r2?.c || 0) / Number(r1.c) * 1000) / 10 : null;
    return { revenue30d: Number(rev?.s || 0), orders30d: Number(rev?.co || 0), win_rate, retention };
  });

  out.marketing = await safe(async () => {
    return c.get(`SELECT COUNT(*) AS campaigns, COALESCE(SUM(cost),0) AS cost,
      COALESCE(SUM(l.n),0) AS leads, COALESCE(SUM(l.won),0) AS orders FROM campaigns c
      LEFT JOIN (SELECT campaign_id, COUNT(*) AS n, COUNT(*) FILTER (WHERE stage='won') AS won
                 FROM leads GROUP BY campaign_id) l ON l.campaign_id=c.id`);
  });

  out.cskh = await safe(async () => {
    const open = await c.get("SELECT COUNT(*) c FROM tickets WHERE status IN ('open','processing')");
    // Compare TIMESTAMPTZ against the database instant at this read, even in a long transaction.
    const breach = await c.get("SELECT COUNT(*) c FROM tickets WHERE status IN ('open','processing') AND sla_due < statement_timestamp()");
    const csat = await c.get('SELECT AVG(stars) a, COUNT(*) c FROM ratings');
    const res = await c.get("SELECT COUNT(*) c, COALESCE(SUM(reopen_count),0) s FROM tickets WHERE status IN ('resolved','closed')");
    const rc = Number(res?.c || 0), rs = Number(res?.s || 0);
    const fcr = rc ? Math.round((rc - Math.min(rs, rc)) / rc * 1000) / 10 : null;
    return { open: Number(open?.c || 0), sla_breach: Number(breach?.c || 0), csat_avg: csat?.a ? Math.round(Number(csat.a) * 100) / 100 : null, fcr };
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
    const open = await c.get("SELECT COUNT(*) c FROM it_incidents WHERE status IN ('open','fixing')");
    const p1 = await c.get("SELECT COUNT(*) c FROM it_incidents WHERE severity='p1' AND status IN ('open','fixing')");
    const mttr = await c.get('SELECT AVG(mttr_min) a FROM it_incidents WHERE mttr_min IS NOT NULL');
    // P0-05: bo cong thuc uptime tu nghi ra (truoc day Math.max(90, 100 - ...)).
    // Khong co du lieu monitoring => null, khong bia con so.
    return { open: Number(open?.c || 0), p1_open: Number(p1?.c || 0), mttr_min: mttr?.a ? Math.round(Number(mttr.a)) : null, uptime_estimate: null, note: 'Chua co du lieu uptime that (can monitoring).' };
  });

  out.legal = await safe(async () => {
    const pend = await c.get("SELECT COUNT(*) c FROM contracts WHERE status IN ('pending_approval','legal_review')");
    const risks = await c.get("SELECT COUNT(*) c FROM risks WHERE status='open'");
    return { contracts_pending: Number(pend?.c || 0), risks_open: Number(risks?.c || 0) };
  });

  out.qa = await safe(async () => {
    const total = await c.get('SELECT COUNT(*) c FROM qa_checks');
    const fail = await c.get("SELECT COUNT(*) c FROM qa_checks WHERE result='fail'");
    const repeat = await c.get('SELECT COUNT(*) c FROM qa_checks WHERE repeat_of IS NOT NULL');
    const t = Number(total?.c || 0);
    return { total: t, fail: Number(fail?.c || 0), defect_rate: t ? Math.round(Number(fail?.c || 0) / t * 1000) / 10 : 0, repeat: Number(repeat?.c || 0) };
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
    return part[key] == null ? 'chưa có dữ liệu' : Number(part[key]).toLocaleString('vi-VN') + suffix;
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
