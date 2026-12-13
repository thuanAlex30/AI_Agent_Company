// definitions.js — 12 DEPARTMENT AI AGENTS: identity, mission, KPI, tool allowlist
// va nang luc chan doan. Dung CHUNG runtime (runtime.js) + overview chung.
//
// Nguyen tac: moi ket luan phai co BANG CHUNG tu du lieu that trong `ov`.
// Thieu du lieu => `gap()` (data_gaps), KHONG duoc coi la 0 / binh thuong.
'use strict';

const n = (v) => (v === null || v === undefined ? null : Number(v));
const fmt = (v) => (v == null ? '?' : Number(v).toLocaleString('vi-VN'));

const AGENTS = [
  {
    key: 'ceo', dept: 'ceo',
    mission: 'Chien luoc + dieu hanh toan cong ty: tong hop 12 khoi, phat hien diem nghen lien phong ban, uu tien xu ly.',
    kpis: ['revenue30d', 'win_rate', 'retention', 'approvals_pending'],
    tools: ['task.create', 'task.assign', 'approval.request', 'notification.send'],
    handoff: ['sales', 'marketing', 'finance', 'ops', 'cskh', 'supply', 'hr', 'it', 'legal', 'qa', 'product'],
    async diagnose({ ov, push, propose, gap }) {
      const appr = n(ov.ceo?.approvals_pending);
      if (appr == null) gap('approvals_pending', 'Khong doc duoc approvals');
      else if (appr > 0) {
        push({ code: 'approval_backlog', severity: appr >= 20 ? 'high' : 'medium', dept: 'ceo',
          message: `${appr} phe duyet dang pending — chan tien do cac phong ban`, evidence: { approvals_pending: appr } });
        propose({ tool: 'task.create', level: 1, why: `Duyet ${appr} chung tu ton`,
          args: { objective: `Xu ly ${appr} approval pending`, dept_code: 'ceo', priority: appr >= 20 ? 'high' : 'normal',
            verification_method: 'approvals pending = 0', idempotency_key: `approval-backlog:${appr}` } });
      }
      const rev = n(ov.sales?.revenue30d);
      if (rev != null && rev === 0) push({ code: 'no_revenue', severity: 'high', dept: 'sales', message: 'Khong co doanh thu da duyet trong 30 ngay', evidence: { revenue30d: rev } });
    },
  },
  {
    key: 'sales', dept: 'sales',
    mission: 'Lead, khach hang, bao gia, hop dong, doanh so. Phan biet "khong co don" voi "khong co du lieu".',
    kpis: ['revenue30d', 'orders30d', 'win_rate', 'retention'],
    tools: ['task.create', 'task.assign', 'notification.send'],
    handoff: ['marketing', 'finance', 'supply'],
    async diagnose({ ov, push, propose, gap }) {
      const wr = n(ov.sales?.win_rate);
      const rev = n(ov.sales?.revenue30d);
      const orders = n(ov.sales?.orders30d);
      if (wr == null) gap('win_rate', 'win_rate khong tinh duoc');
      else if (wr < 20) {
        push({ code: 'low_win_rate', severity: wr < 10 ? 'high' : 'medium', dept: 'sales',
          message: `Ty le chot ${wr}% (< 20%)`, evidence: { win_rate: wr } });
        // Phoi hop: khong tu ket luan tang truong khi bo qua marketing/supply.
        propose({ tool: 'task.create', why: 'Ra soat pipeline vi win-rate thap',
          args: { objective: `Ra soat lead/pipeline (win-rate ${wr}%)`, dept_code: 'sales', priority: 'high',
            instructions: 'Kiem tra chat luong lead, thoi gian phan hoi, va gia tri don bi mat.',
            verification_method: 'win_rate 30 ngay sau >= 20% hoac co giai thich du lieu', idempotency_key: `win-rate:${wr}` } });
      }
      if (rev != null && rev === 0) push({ code: 'zero_revenue', severity: 'high', dept: 'sales', message: 'Doanh thu 30d = 0', evidence: { revenue30d: 0, orders30d: orders } });
      const ret = n(ov.sales?.retention);
      if (ret != null && ret < 30 && orders != null && orders > 0) {
        push({ code: 'low_retention', severity: 'medium', dept: 'sales', message: `Retention ${ret}% — khach khong mua lai`, evidence: { retention: ret } });
      }
    },
  },
  {
    key: 'marketing', dept: 'marketing',
    mission: 'Chien dich, ngan sach, hieu qua chuyen doi. Khong dot tien khi khong ra don.',
    kpis: ['campaigns', 'leads', 'orders', 'cost'],
    tools: ['task.create', 'notification.send'],
    handoff: ['sales'],
    async diagnose({ ov, push, propose, gap }) {
      const m = ov.marketing || {};
      const cost = n(m.cost), orders = n(m.orders), leads = n(m.leads);
      if (cost == null) return gap('cost', 'Khong doc duoc chi phi chien dich');
      if (cost > 0 && (orders || 0) === 0) {
        push({ code: 'campaign_no_orders', severity: 'high', dept: 'marketing',
          message: `Chi ${fmt(cost)}d chien dich nhung 0 don`, evidence: { cost, leads, orders } });
        propose({ tool: 'task.create', why: 'Dung/tối ưu chien dich khong ra don',
          args: { objective: 'Ra soat chien dich co chi phi nhung khong ra don', dept_code: 'marketing', priority: 'high',
            verification_method: 'cost/order co so lieu hoac da dung chien dich', idempotency_key: `campaign-cost:${cost}` } });
      } else if (cost > 0 && orders > 0) {
        const cpo = Math.round(cost / orders);
        push({ code: 'campaign_efficiency', severity: cpo > 2000000 ? 'medium' : 'info', dept: 'marketing',
          message: `Chi phi / don = ${fmt(cpo)}d`, evidence: { cost, orders, cost_per_order: cpo } });
      } else if (cost === 0 && (leads || 0) > 0) {
        push({ code: 'untracked_campaign_cost', severity: 'low', dept: 'marketing', message: 'Co lead nhung khong co chi phi chien dich nao duoc ghi', evidence: { leads } });
      }
    },
  },
  {
    key: 'cskh', dept: 'cskh',
    mission: 'Ticket, SLA, CSAT, cham soc khach hang. Uu tien ticket tre SLA.',
    kpis: ['open', 'sla_breach', 'csat_avg', 'fcr'],
    tools: ['task.create', 'task.assign', 'notification.send'],
    handoff: ['qa', 'product', 'it'],
    async diagnose({ ov, push, propose, gap }) {
      const c = ov.cskh || {};
      const breach = n(c.sla_breach), open = n(c.open);
      if (breach == null) gap('sla_breach', 'Khong doc duoc v_sla_breach');
      else if (breach > 0) {
        push({ code: 'sla_breach', severity: breach >= 10 ? 'high' : 'medium', dept: 'cskh',
          message: `${breach} ticket tre SLA`, evidence: { sla_breach: breach, open } });
        propose({ tool: 'task.create', why: 'Ticket tre SLA',
          args: { objective: `Xu ly ${breach} ticket tre SLA`, dept_code: 'cskh', priority: 'high',
            verification_method: 'sla_breach = 0', idempotency_key: `sla-breach:${breach}` } });
      }
      const csat = n(c.csat_avg);
      if (csat == null) gap('csat_avg', 'Chua co rating');
      else if (csat > 0 && csat < 4) push({ code: 'low_csat', severity: 'medium', dept: 'cskh', message: `CSAT ${csat}/5`, evidence: { csat_avg: csat } });
      const fcr = n(c.fcr);
      if (fcr != null && fcr < 70) push({ code: 'low_fcr', severity: 'low', dept: 'cskh', message: `FCR ${fcr}% (reopen nhieu)`, evidence: { fcr } });
    },
  },
  {
    key: 'ops', dept: 'ops',
    mission: 'Nang suat, tien do, quy trinh, nguon luc van hanh theo don va van don.',
    kpis: ['stock_low', 'shipments_open', 'sop_overdue'],
    tools: ['task.create', 'task.assign', 'sop.create', 'notification.send'],
    handoff: ['supply', 'cskh'],
    async diagnose({ ov, push, propose, gap }) {
      const o = ov.ops || {};
      const ship = n(o.shipments_open), sop = n(o.sop_overdue), low = n(o.stock_low);
      if (ship == null) gap('shipments_open', 'Khong doc duoc van don');
      else if (ship > 0) {
        push({ code: 'shipments_open', severity: ship >= 20 ? 'high' : 'medium', dept: 'ops',
          message: `${ship} van don chua giao xong`, evidence: { shipments_open: ship } });
        propose({ tool: 'task.create', why: 'Van don ton dong',
          args: { objective: `Day ${ship} van don con tre`, dept_code: 'ops', priority: ship >= 20 ? 'high' : 'normal',
            verification_method: 'shipments_open giam', idempotency_key: `ship-open:${ship}` } });
      }
      if (sop == null) gap('sop_overdue', 'Khong doc duoc SOP');
      else if (sop > 0) {
        push({ code: 'sop_overdue', severity: 'medium', dept: 'ops', message: `${sop} SOP qua han`, evidence: { sop_overdue: sop } });
        propose({ tool: 'task.create', why: 'SOP qua han',
          args: { objective: `Xu ly ${sop} SOP qua han`, dept_code: 'ops', priority: 'normal',
            verification_method: 'sop_overdue = 0', idempotency_key: `sop-overdue:${sop}` } });
      }
      if (low != null && low > 0) push({ code: 'stock_low_ops', severity: 'medium', dept: 'supply', message: `${low} SKU duoi nguong ton`, evidence: { stock_low: low } });
    },
  },
  {
    key: 'supply', dept: 'supply',
    mission: 'Mua hang, nha cung cap, kho, logistics. Tang ton kho chi khi co nhu cau that.',
    kpis: ['po_open', 'suppliers', 'stock_low'],
    tools: ['task.create', 'po.create', 'approval.request'],
    handoff: ['ops', 'finance'],
    async diagnose({ ov, push, propose, gap }) {
      const s = ov.supply || {};
      const po = n(s.po_open);
      const low = n(ov.ops?.stock_low);
      if (po == null) gap('po_open', 'Khong doc duoc PO');
      if (low == null) return gap('stock_low', 'Khong doc duoc ton kho');
      if (low > 0) {
        push({ code: 'stock_low', severity: low >= 5 ? 'high' : 'medium', dept: 'supply',
          message: `${low} SKU duoi nguong ton`, evidence: { stock_low: low, po_open: po } });
        // PO level 2: phai qua gateway (RBAC + han muc + scope), agent chi de xuat.
        propose({ tool: 'po.create', level: 2, why: 'Nhap bu ton kho duoi nguong',
          args: { code: null, amount: null,
            note: 'Can nguoi/AI xac dinh so luong va gia truoc khi tao PO — agent khong bia so tien' } });
        propose({ tool: 'task.create', why: 'Kiem tra nhu cau truoc khi mua',
          args: { objective: `Kiem tra nhu cau cho ${low} SKU duoi nguong va de xuat so luong`, dept_code: 'supply', priority: 'high',
            verification_method: 'co de xuat mua hang co so luong + gia tu du lieu', idempotency_key: `stock-low:${low}` } });
      }
      if (po != null && po >= 10) push({ code: 'po_backlog', severity: 'medium', dept: 'supply', message: `${po} PO dang mo`, evidence: { po_open: po } });
    },
  },
  {
    key: 'finance', dept: 'finance',
    mission: 'Dong tien, cong no, ngan sach, chi phi. Phan biet no den han / qua han / chua den han.',
    kpis: ['ar_total', 'ar_overdue', 'ar_due_soon', 'dso'],
    tools: ['task.create', 'task.assign', 'reminder.send', 'approval.request'],
    handoff: ['sales', 'cskh'],
    async diagnose({ ov, push, propose, gap }) {
      const f = ov.finance || {};
      const total = n(f.ar_total ?? f.ar), overdue = n(f.ar_overdue), dueSoon = n(f.ar_due_soon), dso = n(f.dso), odCount = n(f.ar_overdue_count);
      if (total == null) gap('ar_total', 'Khong doc duoc cong no');
      // QUAN TRONG: AR > 0 KHONG phai la no qua han.
      if (overdue != null && overdue > 0) {
        push({ code: 'ar_overdue', severity: overdue > 50000000 ? 'high' : 'medium', dept: 'finance',
          message: `${odCount || '?'} khoan qua han ${fmt(overdue)}d / tong ${fmt(total)}d`, evidence: { ar_total: total, ar_overdue: overdue, ar_overdue_count: odCount } });
        propose({ tool: 'reminder.send', level: 2, why: 'Nhac no qua han',
          args: { scope: 'overdue' } });
        propose({ tool: 'task.create', why: 'Thu hoi no qua han',
          args: { objective: `Thu hoi ${fmt(overdue)}d qua han (${odCount || '?'} khoan)`, dept_code: 'finance', priority: 'high',
            verification_method: 'ar_overdue giam', idempotency_key: `ar-overdue:${overdue}` } });
      } else if (overdue != null && overdue === 0) {
        push({ code: 'ar_healthy', severity: 'info', dept: 'finance', message: `Khong co no qua han (tong AR ${fmt(total)}d)`, evidence: { ar_total: total, ar_due_soon: dueSoon } });
      }
      if (dso == null) gap('dso', 'Khong tinh duoc DSO (chua co doanh thu 30 ngay)');
      else if (dso > 60) push({ code: 'high_dso', severity: 'high', dept: 'finance', message: `DSO ${dso} ngay (> 60)`, evidence: { dso } });
      if (dueSoon != null && dueSoon > 0) push({ code: 'ar_due_soon', severity: 'low', dept: 'finance', message: `${fmt(dueSoon)}d den han trong 7 ngay`, evidence: { ar_due_soon: dueSoon } });
    },
  },
  {
    key: 'hr', dept: 'hr',
    mission: 'Nhan su, cham cong, dinh bien, tuyen dung. Tai phan bo theo tai that.',
    kpis: ['headcount', 'present_today', 'turnover_30d'],
    tools: ['task.create', 'task.assign', 'notification.send'],
    handoff: ['ceo'],
    async diagnose({ ov, push, propose, gap }) {
      const h = ov.hr || {};
      const hc = n(h.headcount), present = n(h.present_today), turnover = n(h.turnover_30d);
      if (hc == null) return gap('headcount', 'Khong doc duoc nhan su');
      if (present == null) gap('present_today', 'Khong doc duoc cham cong hom nay');
      else if (hc > 0 && present / hc < 0.7) {
        const rate = Math.round(present / hc * 1000) / 10;
        push({ code: 'low_attendance', severity: rate < 50 ? 'high' : 'medium', dept: 'hr',
          message: `Chi ${rate}% nhan su co mat hom nay (${present}/${hc})`, evidence: { present_today: present, headcount: hc } });
        propose({ tool: 'task.create', why: 'Thieu nguon luc hom nay',
          args: { objective: `Kiem tra thieu nguoi (${present}/${hc} co mat) va tai phan bo`, dept_code: 'hr', priority: 'high',
            verification_method: 'xac dinh duoc nguoi vang + task nao bi anh huong', idempotency_key: `attendance:${present}:${hc}` } });
      }
      if (turnover != null && turnover > 5) push({ code: 'high_turnover', severity: turnover > 10 ? 'high' : 'medium', dept: 'hr', message: `Turnover 30d ${turnover}%`, evidence: { turnover_30d: turnover } });
    },
  },
  {
    key: 'it', dept: 'it',
    mission: 'Ha tang, su co, tai khoan, bao mat. Khong bia uptime khi chua co monitoring.',
    kpis: ['open', 'p1_open', 'mttr_min'],
    tools: ['task.create', 'task.assign', 'it.incident_update', 'notification.send'],
    handoff: ['ceo', 'qa'],
    async diagnose({ ov, push, propose, gap }) {
      const it = ov.it || {};
      const open = n(it.open), p1 = n(it.p1_open), mttr = n(it.mttr_min);
      if (open == null) return gap('open', 'Khong doc duoc su co IT');
      if (p1 != null && p1 > 0) {
        push({ code: 'p1_open', severity: 'critical', dept: 'it', message: `${p1} su co P1 dang mo`, evidence: { p1_open: p1, open } });
        propose({ tool: 'task.create', why: 'Su co P1',
          args: { objective: `Xu ly ${p1} su co P1`, dept_code: 'it', priority: 'urgent',
            verification_method: 'p1_open = 0 va mttr duoc ghi', idempotency_key: `p1-open:${p1}` } });
      } else if (open > 0) {
        push({ code: 'it_open', severity: 'medium', dept: 'it', message: `${open} su co IT dang mo`, evidence: { open } });
      }
      if (open > 0 && mttr == null) gap('mttr_min', 'Chua co su co nao duoc ghi MTTR');
      else if (mttr != null && mttr > 240) push({ code: 'high_mttr', severity: 'medium', dept: 'it', message: `MTTR ${mttr} phut`, evidence: { mttr_min: mttr } });
      if (it.uptime_estimate == null) gap('uptime', 'Chua co monitoring uptime that');
    },
  },
  {
    key: 'legal', dept: 'legal',
    mission: 'Hop dong, tuan thu, rui ro phap ly. Khong tu ket luan phap ly khi thieu ho so.',
    kpis: ['contracts_pending', 'risks_open'],
    tools: ['task.create', 'approval.request', 'notification.send'],
    handoff: ['ceo', 'sales'],
    async diagnose({ ov, push, propose, gap }) {
      const l = ov.legal || {};
      const ct = n(l.contracts_pending), risk = n(l.risks_open);
      if (ct == null) return gap('contracts_pending', 'Khong doc duoc hop dong');
      if (ct > 0) {
        push({ code: 'contracts_pending', severity: ct >= 5 ? 'high' : 'medium', dept: 'legal',
          message: `${ct} hop dong cho duyet/ra soat phap ly`, evidence: { contracts_pending: ct } });
        propose({ tool: 'task.create', why: 'Hop dong ton',
          args: { objective: `Ra soat ${ct} hop dong dang cho`, dept_code: 'legal', priority: 'normal',
            verification_method: 'contracts_pending = 0', idempotency_key: `contracts:${ct}` } });
      }
      if (risk != null && risk > 0) push({ code: 'risks_open', severity: 'medium', dept: 'legal', message: `${risk} rui ro dang mo`, evidence: { risks_open: risk } });
    },
  },
  {
    key: 'qa', dept: 'qa',
    mission: 'Chat luong, defect, kiem soat, CAPA. Chi so chat luong phai tu kiem tra that.',
    kpis: ['total', 'fail', 'defect_rate', 'repeat'],
    tools: ['task.create', 'qa.record', 'notification.send'],
    handoff: ['product', 'ops', 'it'],
    async diagnose({ ov, push, propose, gap }) {
      const q = ov.qa || {};
      const total = n(q.total), failCount = n(q.fail), rate = n(q.defect_rate), repeat = n(q.repeat);
      if (total == null) return gap('total', 'Khong doc duoc QA checks');
      if (total === 0) { gap('qa_checks', 'Chua co lan kiem tra chat luong nao'); return; }
      if (rate != null && rate >= 10) {
        push({ code: 'high_defect_rate', severity: rate >= 25 ? 'critical' : 'high', dept: 'qa',
          message: `Ty le loi ${rate}% (${failCount}/${total})`, evidence: { defect_rate: rate, fail: failCount, total } });
        propose({ tool: 'task.create', why: 'Ty le loi cao',
          args: { objective: `Phan tich ${failCount} loi QA (CAPA)`, dept_code: 'qa', priority: 'high',
            verification_method: 'defect_rate giam', idempotency_key: `defect:${failCount}:${total}` } });
      }
      if (repeat != null && repeat > 0) push({ code: 'repeat_defects', severity: 'medium', dept: 'qa', message: `${repeat} loi lap lai (kiem tra lai van loi)`, evidence: { repeat } });
    },
  },
  {
    key: 'product', dept: 'product',
    mission: 'Tinh nang, san pham, nghien cuu va cai tien. Khong de tinh nang ket trong warehouse.',
    kpis: ['total', 'by_stage'],
    tools: ['task.create', 'notification.send'],
    handoff: ['qa', 'sales'],
    async diagnose({ ov, push, propose, gap }) {
      const p = ov.product || {};
      const total = n(p.total);
      const byStage = p.by_stage || {};
      if (total == null) return gap('total', 'Khong doc duoc product features');
      if (total === 0) { gap('features', 'Chua co tinh nang nao duoc ghi'); return; }
      // Ket qua: tinh nang o stage dau qua lau => khong co nguoi day.
      const stuck = Number(byStage.idea || 0) + Number(byStage.backlog || 0);
      if (stuck > 0 && stuck / total >= 0.5) {
        push({ code: 'features_stuck', severity: 'medium', dept: 'product',
          message: `${stuck}/${total} tinh nang chua duoc lam`, evidence: { by_stage: byStage, stuck } });
        propose({ tool: 'task.create', why: 'Tinh nang ket',
          args: { objective: `Uu tien ${stuck} tinh nang dang cho`, dept_code: 'product', priority: 'normal',
            verification_method: 'co quyet dinh uu tien (lam/bo) cho tung tinh nang', idempotency_key: `features-stuck:${stuck}` } });
      }
      const shipped = Number(byStage.shipped || byStage.done || 0);
      push({ code: 'feature_mix', severity: 'info', dept: 'product', message: `${shipped}/${total} tinh nang da ban giao`, evidence: { by_stage: byStage } });
    },
  },
];

const BY_KEY = new Map(AGENTS.map((a) => [a.key, a]));
function get(key) { return BY_KEY.get(String(key || '')) || null; }
function keys() { return AGENTS.map((a) => a.key); }

module.exports = { AGENTS, get, keys, BY_KEY };
