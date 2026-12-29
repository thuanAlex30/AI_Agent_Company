const { todayVN, sinceVN } = require('../../common/db');

// overview 12 khoi + ceo. Moi khoi try/catch rieng — 1 skill loi khong sap overview.
//
// Phase 3 (P0-5): KHONG ai duoc xem toan bo du lieu cong ty.
//   - `getOverview(conn, user)` — moi khoi co guard theo phong ban/scope.
//   - Vai toan cuc (owner/ceo) => xem het.
//   - Vai theo khoi (director/manager/leader) => chi khoi cua minh.
//   - accountant/cfo => tai chinh + KPI tai chinh, KHONG thay luong/ton kho chi tiet.
//   - staff => CHI ticket cua minh + IT incident cua minh + QA cua minh.
const scopeMod = require('../../common/scope');

// 1 khoi loi -> tra placeholder (khong lo du lieu)
async function safe(fn) {
  try { return await fn(); }
  catch { return { status: 'error', message: 'Chưa tải được số liệu phòng ban.' }; }
}

const HIDDEN = { hidden: true };

async function getOverview(conn, user) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  const out = {};
  const sections = [];
  function collect(name, read) {
    out[name] = null;
    sections.push(async () => { out[name] = await safe(read); });
  }
  // `user` = null => goi NỘI BỘ (CLI/agent) khong gắn user => xem het
  // (tuong thich ham goc). Route HTTP LUON truyen req.user => co scope that.
  const internal = !user;
  const s = scopeMod.resolveScope(user || { role: 'owner' });
  const want = (dept) => (internal ? true : scopeMod.canAccessDept(user || {}, dept));
  const isGlobal = internal || s.allDepts;
  // Scope the input to each aggregate, including nested customer counts.
  const one = async (table, sql, args = []) => isGlobal
    ? c.get(sql, args)
    : (await scopeMod.scopedList(c, user, table, sql, args))[0];
  const byDept = (sql, args = [], all = isGlobal) => all
    ? c.get(sql, args)
    : c.get(sql + ' AND dept_code = ANY(?::text[])', [...args, s.depts]);

  let salesTotals;
  const revenue = () => (salesTotals ??= require('../sales/service').revenue30d(c, user));
  // --- CEO: chi owner/ceo/director (khoi) ---------------------------------
  if (isGlobal || want('ceo')) {
    collect('ceo', async () => {
      const emp = await byDept("SELECT COUNT(*) c FROM employees WHERE status IN ('active','probation')");
      // PHASE 4 (A10): doanh thu chi tinh don DA DUYET (khong tinh don cho duyet).
      const rev = await revenue();
      const appr = await one('approvals', "SELECT COUNT(*) c FROM approvals a WHERE status='pending'");
      return { headcount: Number(emp?.c || 0), revenue30d: rev.revenue30d, approvals_pending: Number(appr?.c || 0) };
    });
  } else {
    out.ceo = HIDDEN;
  }

  // --- SALES --------------------------------------------------------------
  if (want('sales')) {
    collect('sales', async () => {
      // PHASE 4 (A10): chi tinh don DA DUYET.
      const rev = await revenue();
      const leads = await one('leads', `SELECT COUNT(*) FILTER (WHERE stage='won') AS won,
        COUNT(*) FILTER (WHERE stage='lost') AS lost FROM leads l WHERE stage IN ('won','lost')`);
      const w = Number(leads?.won || 0), l = Number(leads?.lost || 0);
      const win_rate = (w + l) ? Math.round(w / (w + l) * 1000) / 10 : null;
      // retention = khach >=2 don / khach >=1 don (glossary v6.1)
      // PHASE 4 (A10): cung dieu kien "da duyet" cho retention.
      const revSql = require('../sales/service').APPROVED_REVENUE_SQL;
      const customers = await one('orders', `SELECT COUNT(customer_id) AS total,
        COUNT(*) FILTER (WHERE n >= 2) AS returning_count
        FROM (SELECT customer_id, COUNT(*) AS n FROM orders o WHERE ${revSql} GROUP BY customer_id) AS customer_orders`);
      const retention = Number(customers?.total) ? Math.round(Number(customers.returning_count) / Number(customers.total) * 1000) / 10 : null;
      return { revenue30d: rev.revenue30d, orders30d: rev.orders30d, win_rate, retention };
    });
  } else {
    out.sales = HIDDEN;
  }

  // --- MARKETING ----------------------------------------------------------
  if (want('marketing')) {
    collect('marketing', async () => {
      return one('campaigns', `SELECT COUNT(*) AS campaigns, COALESCE(SUM(v.leads),0) AS leads,
         COALESCE(SUM(v.orders),0) AS orders, COALESCE(SUM(v.cost),0) AS cost
         FROM campaigns m JOIN v_campaign_roi v ON v.campaign_id=m.id`);
    });
  } else {
    out.marketing = HIDDEN;
  }

  // --- CSKH ---------------------------------------------------------------
  if (want('cskh')) {
    collect('cskh', async () => {
      const tickets = await one('tickets', `SELECT COUNT(*) FILTER (WHERE status IN ('open','processing')) AS open_count,
        COUNT(*) FILTER (WHERE status IN ('resolved','closed')) AS resolved,
        SUM(reopen_count) FILTER (WHERE status IN ('resolved','closed')) AS reopened FROM tickets t`);
      const breach = await one('tickets', 'SELECT COUNT(*) c FROM tickets t JOIN v_sla_breach v ON v.id=t.id');
      const csat = isGlobal ? await c.get('SELECT AVG(stars) a, COUNT(*) c FROM ratings')
        : await one('tickets', 'SELECT AVG(r.stars) a, COUNT(*) c FROM tickets t JOIN ratings r ON r.ticket_id=t.id');
      const rc = Number(tickets?.resolved || 0), rs = Number(tickets?.reopened || 0);
      const fcr = rc ? Math.round((rc - Math.min(rs, rc)) / rc * 1000) / 10 : null;
      return { open: Number(tickets?.open_count || 0), sla_breach: Number(breach?.c || 0), csat_avg: csat?.a != null ? Math.round(Number(csat.a) * 100) / 100 : null, fcr };
    });
  } else {
    out.cskh = HIDDEN;
  }

  // --- OPS (van hanh) -----------------------------------------------------
  if (want('ops')) {
    collect('ops', async () => {
      // Stock belongs to supply. An operations-only department can still see
      // its shipments, without receiving company-wide inventory indicators.
      const alerts = want('supply') ? await one('stock_moves', `WITH stock AS (
        SELECT s.product_sku, SUM(s.qty) AS qty FROM stock_moves s WHERE TRUE GROUP BY s.product_sku
      ) SELECT COUNT(*) AS low FROM products p LEFT JOIN stock ON stock.product_sku=p.sku
        WHERE COALESCE(stock.qty,0) <= p.stock_alert`) : null;
      const ship = await one('shipments', "SELECT COUNT(*) c FROM shipments sh WHERE status IN ('pending','shipping')");
      const sop = await byDept("SELECT COUNT(*) c FROM sop_tasks WHERE status='overdue'");
      return { stock_low: alerts ? Number(alerts.low) : null, shipments_open: Number(ship?.c || 0), sop_overdue: Number(sop?.c || 0) };
    });
  } else {
    out.ops = HIDDEN;
  }

  // --- SUPPLY -------------------------------------------------------------
  if (want('supply')) {
    collect('supply', async () => {
      const po = await one('purchase_orders', "SELECT COUNT(*) c FROM purchase_orders po WHERE status IN ('draft','pending_approval','approved','sent')");
      const sup = await one('suppliers', 'SELECT COUNT(*) c FROM suppliers sp');
      return { po_open: Number(po?.c || 0), suppliers: Number(sup?.c || 0) };
    });
  } else {
    out.supply = HIDDEN;
  }

  // --- FINANCE ------------------------------------------------------------
  // Chinh sach: ke toan/CFO xem KPI tai chinh toan cong ty. Nhung KHONG duoc
  // thay luong hay ton kho chi tiet (phan `hr`/`ops` xu ly rieng).
  if (want('finance')) {
    collect('finance', async () => {
      const financeService = require('../finance/service');
      // P0-05: truyen `user` de KPI tai chinh cung bi loc theo phong ban.
      // Truoc day goi financeKpis(c) khong user => bat ke ai (ke toan phong ban
      // A) cung doc duoc AR / doanh thu / thu chi TOAN CONG TY qua overview.
      return financeService.financeKpis(c, internal ? null : user);
    });
  } else {
    out.finance = HIDDEN;
  }

  // --- HR -----------------------------------------------------------------
  // HR theo chinh sach nhan su PHẢI thay toan cong ty (scope_read='all'), nhung
  // CHI cot luong cho role duoc quyen (field_filter).
  const hrRole = user && user.role;
  const hrScopeAll = isGlobal || hrRole === 'hr' || want('hr');
  if (hrScopeAll) {
    collect('hr', async () => {
      const allHr = isGlobal || scopeMod.canReadAllDepts(user);
      const employees = await byDept(`SELECT COUNT(*) FILTER (WHERE status IN ('active','probation')) AS headcount,
        COUNT(*) FILTER (WHERE left_date IS NOT NULL AND left_date >= ?) AS departed FROM employees WHERE TRUE`, [sinceVN(30)], allHr);
      const t = Number(employees?.headcount || 0);
      const turnover = t ? Math.round(Number(employees?.departed || 0) / t * 1000) / 10 : 0;
      const today = todayVN();
      const present = await byDept("SELECT COUNT(*) c FROM attendance a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.status IN ('present','late')", [today], allHr);
      return { headcount: t, turnover_30d: turnover, present_today: Number(present?.c || 0) };
    });
  } else {
    out.hr = HIDDEN;
  }

  // --- IT -----------------------------------------------------------------
  if (want('it')) {
    collect('it', async () => {
      const itService = require('../it/service');
      return itService.health(c, user);
    });
  } else {
    out.it = HIDDEN;
  }

  // --- LEGAL --------------------------------------------------------------
  if (want('legal')) {
    collect('legal', async () => {
      const pend = await one('contracts', "SELECT COUNT(*) c FROM contracts ct WHERE status IN ('pending_approval','legal_review')");
      const risks = await one('risks', "SELECT COUNT(*) c FROM risks rk WHERE status='open'");
      return { contracts_pending: Number(pend?.c || 0), risks_open: Number(risks?.c || 0) };
    });
  } else {
    out.legal = HIDDEN;
  }

  // --- QA -----------------------------------------------------------------
  if (want('qa')) {
    collect('qa', async () => {
      const qaService = require('../qa/service');
      return qaService.stats(c, user);
    });
  } else {
    out.qa = HIDDEN;
  }

  // --- PRODUCT ------------------------------------------------------------
  if (want('product')) {
    collect('product', async () => {
      const sql = 'SELECT stage, COUNT(*) c FROM product_features pf GROUP BY stage';
      const rows = isGlobal ? await c.query(sql) : await scopeMod.scopedList(c, user, 'product_features', sql);
      const byStage = {};
      for (const r of rows) byStage[r.stage] = Number(r.c);
      return { by_stage: byStage, total: rows.reduce((s, r) => s + Number(r.c), 0) };
    });
  } else {
    out.product = HIDDEN;
  }

  // Bound pool use per dashboard. A transaction owns only one client.
  async function consume() {
    while (sections.length) await sections.shift()();
  }
  await Promise.all(Array.from({ length: conn ? 1 : Math.min(4, sections.length) }, consume));

  // agent_suggestion: viec can lam THAT, moi viec co RACI + api + deadline.
  // P0-05: KHONG duoc doan noi dung.
  //   - Truoc day: `ar > 0` => "Thu hoi AR qua han" (sai: no chua den han cung
  //     kich hoat) va khi thieu du lieu thi DAP THEM "Kiem ke dinh ky" cho du 5
  //     dong => 5 viec trong nhu day du nhung 3 viec la gia.
  //   - Nay: chi dua vao khoan QUA HAN that / ton kho that / SLA that..., va tra
  //     ve DUNG so viec tim thay (co the it hon 5, co the 0).
  const suggestions = [];
  if (Number(out.finance?.ar_overdue || 0) > 0) suggestions.push({ title: 'Thu hoi AR qua han', why: `${out.finance.ar_overdue_count || 0} khoan qua han, con ${Number(out.finance.ar_overdue).toLocaleString('vi-VN')}d`, raci: { R: 'accountant', A: 'cfo' }, api: 'POST /api/debts/remind-all', deadline: 'hom nay 17h' });
  if (Number(out.ops?.stock_low || 0) > 0) suggestions.push({ title: 'Nhap bu ton kho do', why: `${out.ops.stock_low} SKU duoi nguong`, raci: { R: 'warehouse', A: 'coo' }, api: 'POST /api/stock/in', deadline: 'trong 48h' });
  if (Number(out.cskh?.sla_breach || 0) > 0) suggestions.push({ title: 'Xu ly ticket tre SLA', why: `${out.cskh.sla_breach} ticket breach`, raci: { R: 'cskh', A: 'manager' }, api: 'GET /api/cskh/sla', deadline: 'trong 4h' });
  if (Number(out.ceo?.approvals_pending || 0) > 0) suggestions.push({ title: 'Duyet chung tu ton', why: `${out.ceo.approvals_pending} approval pending`, raci: { R: 'manager', A: 'ceo' }, api: 'POST /api/approvals/:id/decide', deadline: 'hom nay' });
  if (Number(out.marketing?.leads || 0) > 0) suggestions.push({ title: 'Cham lead moi', why: `${out.marketing.leads} leads can cham`, raci: { R: 'sales', A: 'manager' }, api: 'POST /api/leads/:id/convert', deadline: 'trong 24h' });
  out.agent_suggestion = suggestions.slice(0, 5);
  out.generated_at = new Date().toISOString();
  out.scope = { role: s.role, dept: s.userDept, depts: s.allDepts ? 'ALL' : s.depts };
  return out;
}

// P1 rut gon cho tab CEO 03a: chi sales/supply/finance + approvals ton
async function getOverviewP1(conn, user) {
  const full = await getOverview(conn, user);
  return { sales: full.sales, supply: full.supply, finance: full.finance, approvals_pending: full.ceo?.approvals_pending ?? 0, generated_at: full.generated_at };
}

function dailyBrief(ov) {
  const L = [];
  L.push(`# Daily Brief — ${String(ov.generated_at || '').slice(0, 10)}`);
  L.push(``);
  L.push(`- Doanh thu 30d: ${ov.sales?.revenue30d?.toLocaleString('vi-VN') ?? '—'}d | Don: ${ov.sales?.orders30d ?? '—'} | Win-rate: ${ov.sales?.win_rate ?? '—'}% | Retention: ${ov.sales?.retention ?? '—'}%`);
  // P0-05: AR tong KHONG phai AR qua han. In ro tung phan de nguoi doc khong
  // tuong "con no" la "no xau". DSO khong biet (thieu doanh thu) in "—" thay vi 0.
  const f = ov.finance || {};
  const anyAr = f.ar_total != null || f.ar != null;
  L.push(`- AR: ${anyAr ? Number(f.ar_total ?? f.ar ?? 0).toLocaleString('vi-VN') : '?'}d (qua han ${Number(f.ar_overdue || 0).toLocaleString('vi-VN')}d, den han 7 ngay ${Number(f.ar_due_soon || 0).toLocaleString('vi-VN')}d) | DSO: ${f.dso == null ? '—' : f.dso + ' ngay'} | Ton kho do: ${ov.ops?.stock_low ?? 0} | Ticket tre SLA: ${ov.cskh?.sla_breach ?? 0}`);
  L.push(`- Nhan su: ${ov.hr?.headcount ?? 0} (present hom nay ${ov.hr?.present_today ?? 0}, turnover 30d ${ov.hr?.turnover_30d ?? 0}%) | QA fail: ${ov.qa?.fail ?? 0} | IT mo: ${ov.it?.open ?? 0}`);
  L.push(``);
  const jobs = (ov.agent_suggestion || []).slice(0, 5);
  L.push(`## Viec hom nay (${jobs.length})`);
  // Khong dong nao = khong co viec that su can lam (khong bao gio pad cho du 5).
  if (!jobs.length) L.push(`_Khong phat hien viec can xu ly tu du lieu hien tai._`);
  jobs.forEach((s, i) => {
    L.push(`${i + 1}. ${s.title} — ${s.why} (R:${s.raci?.R}/A:${s.raci?.A}, ${s.api}, han: ${s.deadline})`);
  });
  L.push(``);
  L.push(`_Doc 2 phut. Chi tiet: GET /api/departments/overview_`);
  return L.join('\n');
}

module.exports = { getOverview, getOverviewP1, dailyBrief };
