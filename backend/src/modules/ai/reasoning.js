'use strict';
// reasoning.js — CENTRAL REASONING ENGINE (V15 phase B).
//
// Central Intelligence KHONG duoc chi tong hop bao cao tu cac agent. No phai:
//   1. Phat hien van de.
//   2. Xac dinh domain lien quan (khong goi ca 12 agent cho moi van de).
//   3. Hoi agent phu hop (o day: chay playbook deterministic cua phong ban tren
//      du lieu THAT; agent_svc la noi trinh bay, backend la noi tinh toan).
//   4. Thu thap findings.
//   5. So sanh bang chung.
//   6. Xac dinh mau thuan.
//   7. Danh gia nguyen nhan co kha nang nhat.
//   8. Danh gia do tin cay.
//   9. Ket luan co bang chung.
//  10. De xuat hanh dong.
//
// Nguyen tac bang chung: moi finding co `kind`:
//   fact             - doc truc tiep tu 1 bang/so lieu
//   strong_inference - nhieu bang chung cung chieu, co so lieu
//   weak_inference   - suy luan nhieu buoc / thieu du lieu
//   hypothesis       - gia thuyet chua kiem chung
//   unknown          - khong du du lieu de ket luan
// KHONG BAO GIO trinh bay gia thuyet nhu su that.
//
// Khong LLM o day: tang 1 deterministic. LLM (neu co) chi duoc dung de tong
// hop van xuoi tu findings DA CO (reasoning explain), khong tao so lieu.

const db = require('../../common/db');

// ---------------------------------------------------------------------------
// DOMAIN RELEVANCE: van de -> cac domain can tham gia, co ly do + uu tien.
// Thu tu = thu tu phu thuoc (domain truoc cung cap bang chung cho domain sau).
// ---------------------------------------------------------------------------
const ISSUE_DOMAINS = {
  revenue_drop: [
    { dept: 'sales', why: 'Conversion va pipeline truc tiep tao doanh thu', order: 1 },
    { dept: 'marketing', why: 'Nguon lead va hieu qua chi phi chien dich', order: 2 },
    { dept: 'cskh', why: 'Retention / churn anh huong doanh thu lap lai', order: 3 },
    { dept: 'supply', why: 'Thieu hang chan don', order: 4 },
    { dept: 'ops', why: 'SLA giao hang anh huong trai nghiem', order: 5 },
    { dept: 'finance', why: 'Chinh sach tin dung / AR qua han', order: 6 },
  ],
  stock_out_risk: [
    { dept: 'supply', why: 'Mua hang va nha cung cap', order: 1 },
    { dept: 'ops', weight: 1, why: 'Ton kho va giao nhan', order: 2 },
    { dept: 'sales', why: 'Nhu cau don dang mo', order: 3 },
    { dept: 'marketing', why: 'Chien dich co the day nhu cau', order: 4 },
    { dept: 'finance', weight: 1, why: 'Von bi giu trong ton kho / han muc mua', order: 5 },
  ],
  cash_gap: [
    { dept: 'finance', why: 'Cong no, dong tien, han muc', order: 1 },
    { dept: 'sales', why: 'AR phat sinh tu don va chinh sach ban', order: 2 },
    { dept: 'ceo', why: 'Quyet dinh han muc / phuong an', order: 3 },
  ],
  sla_breach: [
    { dept: 'cskh', why: 'Xu ly ticket va SLA', order: 1 },
    { dept: 'ops', why: 'Giao hang anh huong ticket', order: 2 },
    { dept: 'it', why: 'Su co ha tang chan xu ly', order: 3 },
  ],
  it_incident: [
    { dept: 'it', why: 'Ha tang va su co he thong', order: 1 },
    { dept: 'ops', why: 'Van hanh bi anh huong', order: 2 },
  ],
  approval_backlog: [
    { dept: 'ceo', why: 'Nguoi duyet cap cao nhat', order: 1 },
    { dept: 'finance', why: 'Chung tu tai chinh ton', order: 2 },
    { dept: 'legal', why: 'Hop dong can phap che', order: 3 },
  ],
};

/** Domain lien quan cho 1 van de (khong goi het 12 agent). */
function domainsFor(issue) {
  return (ISSUE_DOMAINS[issue] || []).slice().sort((a, b) => (a.order || 9) - (b.order || 9));
}

// ---------------------------------------------------------------------------
// EVIDENCE HELPERS
// ---------------------------------------------------------------------------
function finding({ code, finding, kind = 'strong_inference', confidence = null, evidence = null, dept = null, agent = null, source = null, missing = null, alternatives = null, conflictGroup = null, cause = true }) {
  return {
    code: code || null, finding: String(finding || '').slice(0, 600), kind,
    confidence: confidence == null ? null : Math.max(0, Math.min(1, Number(confidence))),
    evidence: evidence || null, dept, agent: agent || null,
    source_system: source || 'backend.db', observed_at: new Date().toISOString(),
    missing_information: missing || null, alternatives: alternatives || null,
    conflict_group: conflictGroup || null,
    // `cause`: finding nay la UNG VIEN NGUYEN NHAN hay chi la quan sat.
    // Quan sat (vd "ty le chot 100%") khong duoc xep vao nguyen nhan kha nang nhat.
    cause: cause !== false,
  };
}

/**
 * Do tin cay tong hop tu findings THAT:
 *  - fact tang manh nhat, hypothesis yeu nhat.
 *  - co mau thuan => ha muc tin cay va ghi ro.
 * Khong doan cam tinh.
 */
const KIND_WEIGHT = { fact: 1.0, strong_inference: 0.75, weak_inference: 0.45, hypothesis: 0.2, unknown: 0 };

function assessConfidence(findings = [], conflicts = []) {
  const usable = findings.filter((f) => f && KIND_WEIGHT[f.kind] != null);
  if (!usable.length) return { label: 'unknown', score: null, reason: 'khong co finding nao co bang chung' };
  const best = Math.max(...usable.map((f) => (f.confidence != null ? Number(f.confidence) : KIND_WEIGHT[f.kind])));
  const penalty = Math.min(0.5, conflicts.length * 0.15);
  const score = Math.max(0, Math.round((best - penalty) * 100) / 100);
  const label = score >= 0.8 ? 'verified' : score >= 0.6 ? 'strong' : score >= 0.35 ? 'weak' : 'hypothesis';
  return { label, score, reason: `${usable.length} finding, ${conflicts.length} mau thuan` };
}

/** So sanh bang chung: tim cap findings trai nguoc nhau trong cung nhom. */
function detectConflicts(findings = []) {
  const groups = new Map();
  for (const f of findings) {
    if (!f || !f.conflict_group) continue;
    const g = groups.get(f.conflict_group) || [];
    g.push(f);
    groups.set(f.conflict_group, g);
  }
  const out = [];
  for (const [group, list] of groups) {
    if (list.length < 2) continue;
    // Mau thuan khi khac `kind` HOAC evidence.kpi khac gia tri thuc do.
    const kinds = new Set(list.map((f) => f.kind));
    const vals = new Set(list.map((f) => JSON.stringify(f.evidence && f.evidence.value !== undefined ? f.evidence.value : null)));
    if (kinds.size > 1 || vals.size > 1) {
      out.push({
        group, findings: list.map((f) => ({ code: f.code, kind: f.kind, dept: f.dept })),
        // Gia tri thuc do tung ben de nguoi doc thay ro mau thuan, khong phai doan.
        sides: list.map((f) => `${f.dept || f.agent || '?'}:${f.code || '?'}=${f.evidence && f.evidence.value !== undefined ? f.evidence.value : 'n/a'} (${f.kind})`),
        resolution: 'Giu ca hai phia, khong tu chon du lieu thuan tien; can kiem tra nguon.',
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// CROSS-DEPARTMENT REASONING
// ---------------------------------------------------------------------------
/**
 * Hoi agent phu hop cho 1 domain (khong goi LLM, khong bia).
 * Tra findings tu du lieu that cua phong ban; neu khong co du lieu => 'unknown'
 * finding co ly do ro rang (khong im lang).
 */
async function consultDomain(c, dept, issue, state, sc = null) {
  const reg = require('./registry');
  const agent = reg.agentForDept(dept);
  const out = [];
  const s = state || {};
  const push = (f) => out.push({ ...f, dept, agent: agent ? agent.key : null });

  try {
    switch (dept) {
      case 'sales': {
        const l = s.leads;
        if (l && !l.error) {
          if (l.stale_14d > 0) push(finding({ code: 'stale_leads', finding: `${l.stale_14d} lead chua cham > 14 ngay`, kind: 'fact', confidence: 0.9, evidence: { stale_14d: l.stale_14d, open: l.open }, source: 'leads.last_touch' }));
          if (l.win_rate != null) push(finding({ code: 'win_rate', finding: `Ty le chot ${l.win_rate}%`, kind: 'fact', confidence: 0.85, evidence: { value: l.win_rate, by_stage: l.by_stage }, source: 'leads.stage', conflictGroup: issue === 'revenue_drop' ? 'sales_conversion' : null, cause: false }));
          else push(finding({ code: 'win_rate', finding: 'Chua co lead won/lost de tinh ty le chot', kind: 'unknown', confidence: 0, missing: ['lead da chot hoac mat'] }));
        } else push(finding({ code: 'leads_unreadable', finding: 'Khong doc duoc pipeline lead: ' + String(l && l.error).slice(0, 100), kind: 'unknown' }));
        break;
      }
      case 'marketing': {
        const m = s.campaigns;
        if (m && !m.error) {
          push(finding({ code: 'campaign_cost', finding: `Chi phi chien dich ${m.cost}, lead ${m.leads}, don ${m.orders}`, kind: 'fact', confidence: 0.8, evidence: { cost: m.cost, leads: m.leads, orders: m.orders, cost_per_order: m.cost_per_order }, source: 'v_campaign_roi' }));
          if (m.cost > 0 && m.orders === 0) push(finding({ code: 'campaign_no_order', finding: 'Chi phi chien dich chua tao ra don nao', kind: 'strong_inference', confidence: 0.6, evidence: { cost: m.cost, orders: 0 } }));
        } else push(finding({ code: 'campaign_unreadable', finding: 'Khong doc duoc hieu qua chien dich', kind: 'unknown' }));
        break;
      }
      case 'cskh': {
        const t = s.tickets;
        if (t && !t.error) push(finding({ code: 'ticket_sla', finding: `${t.sla_breach} ticket vuot SLA / ${t.open} dang mo (ton >3 ngay: ${t.older_than_3d})`, kind: 'fact', confidence: 0.85, evidence: { ...t }, source: 'tickets + v_sla_breach' }));
        else push(finding({ code: 'ticket_unreadable', finding: 'Khong doc duoc ticket', kind: 'unknown' }));
        break;
      }
      case 'supply': {
        const st = s.stock;
        if (st && !st.error) push(finding({ code: 'stock_low', finding: `${st.low_count} SKU duoi nguong ton, nhu cau don dang mo ${st.blocked_orders}`, kind: 'fact', confidence: 0.9, evidence: { low_count: st.low_count, blocked_orders: st.blocked_orders, items: st.items }, source: 'products vs stock_moves vs order_items' }));
        else push(finding({ code: 'stock_unreadable', finding: 'Khong doc duoc ton kho', kind: 'unknown' }));
        break;
      }
      case 'ops': {
        const sh = s.shipments;
        if (sh && !sh.error) push(finding({ code: 'shipments_open', finding: `${sh.total} van don chua giao xong (cho ${sh.pending}, dang giao ${sh.shipping})`, kind: 'fact', confidence: 0.8, evidence: sh, source: 'shipments' }));
        break;
      }
      case 'finance': {
        const ar = s.ar;
        if (ar && !ar.error) push(finding({ code: 'ar_overdue', finding: `AR con ${ar.total}, qua han ${ar.overdue} (${ar.overdue_count} khoan)`, kind: 'fact', confidence: 0.9, evidence: ar, source: 'debts (receivable)' }));
        break;
      }
      case 'it': {
        const it = s.it;
        if (it && !it.error) push(finding({ code: 'it_open', finding: `${it.open} su co IT dang mo (P1 ${it.p1_open}), MTTR ${it.mttr_min ?? 'n/a'} phut`, kind: 'fact', confidence: 0.9, evidence: it, source: 'it_incidents' }));
        break;
      }
      case 'ceo': {
        const ap = await c.get("SELECT COUNT(*) c FROM approvals WHERE status='pending'");
        push(finding({ code: 'approvals_pending', finding: `${Number(ap?.c || 0)} chung tu cho duyet`, kind: 'fact', confidence: 0.95, evidence: { pending: Number(ap?.c || 0) }, source: 'approvals' }));
        break;
      }
      case 'legal': {
        // contracts khong co cot dept_code -> scope qua resource_dept.
        const cond = sc && !sc.all
          ? ` AND id IN (SELECT record_id FROM resource_dept WHERE table_name='contracts' AND dept_code IN (${(sc.depts || []).map(() => '?').join(',') || "''"}))`
          : '';
        const ct = await c.get(`SELECT COUNT(*) c FROM contracts WHERE status IN ('pending_approval','legal_review')${cond}`, sc && !sc.all ? (sc.depts || []) : []);
        push(finding({ code: 'contracts_pending', finding: `${Number(ct?.c || 0)} hop dong cho duyet/phap che`, kind: 'fact', confidence: 0.9, evidence: { pending: Number(ct?.c || 0) }, source: 'contracts' }));
        break;
      }
      default:
        // Domain khong co bo dem nghiep vu rieng: khong bia finding.
        push(finding({ code: `${dept}_no_probe`, finding: `Chua co dau do du lieu cho ${dept}`, kind: 'unknown', missing: ['probe du lieu'] }));
    }
  } catch (e) {
    push(finding({ code: `${dept}_error`, finding: `Loi khi thu thap ${dept}: ${String(e.message).slice(0, 120)}`, kind: 'unknown' }));
  }
  return out;
}

/**
 * Root Cause Analysis: symptoms -> potential causes -> evidence for/against ->
 * dependency chain -> business impact -> confidence -> recommended investigation.
 *
 * Ket hop deterministic analytics (diagnose.js) va reasoning xuyen phong ban.
 * Khong danh dong "da xac dinh nguyen nhan" khi chi co tuong quan.
 */
/**
 * Phan tich nguyen nhan goc cho 1 van de.
 *
 * @param {object} c  db adapter
 * @param {string} issue  loai van de
 * @param {object} opts { state, diagnosis, maxDomains, sc }
 *   `sc` = pham vi phong ban cua nguoi yeu cau (context.scopeInfo). Bo trong =
 *   noi bo toan doanh nghiep. Moi truy van co cot phong ban THAT (hoac di qua
 *   resource_dept) deu nhan sc, va chi domain trong pham vi moi duoc hoi.
 *
 * Ket hop deterministic analytics (diagnose.js) va reasoning xuyen phong ban.
 * Khong danh dong "da xac dinh nguyen nhan" khi chi co tuong quan.
 */
async function analyzeRootCause(c, issue, { state = null, diagnosis = null, maxDomains = 6, sc = null } = {}) {
  const s = state || await require('./context').enterpriseState(c, { sc });
  const diag = diagnosis || await require('./diagnose').diagnose(c, issue, s.signals || s);

  // Chi hoi domain ma nguoi xem duoc phep thay; domain ngoai scope bi ghi ro
  // la "khong hoi" chu khong lang le bo qua.
  const allDomains = domainsFor(issue);
  const allowed = allDomains.filter((d) => !sc || sc.all || (sc.depts || []).includes(String(d.dept)));
  const skipped = allDomains.filter((d) => !allowed.includes(d)).map((d) => d.dept);
  const domains = allowed.slice(0, maxDomains);
  const consulted = [];
  const findings = [];
  for (const d of domains) {
    const fs = await consultDomain(c, d.dept, issue, s.signals || s, sc);
    consulted.push({ dept: d.dept, why: d.why, findings: fs.length });
    findings.push(...fs);
  }
  // Bang chung tu playbook trung tam (da tinh tren du lieu that).
  // Chi giu nguyen nhan thuoc domain nguoi xem duoc thay: khong trinh bay
  // phat hien cua phong ban ngoai pham vi.
  const inScope = (dept) => !sc || sc.all || !dept || (sc.depts || []).includes(String(dept));
  const core = (diag.root_causes || []).filter((rc) => inScope(rc.dept)).map((rc, i) => finding({
    code: `rca_${i + 1}`, finding: String(rc.cause || '').slice(0, 400),
    kind: rc.confidence === 'high' ? 'strong_inference' : rc.confidence === 'medium' ? 'weak_inference' : 'hypothesis',
    confidence: rc.confidence === 'high' ? 0.8 : rc.confidence === 'medium' ? 0.55 : 0.25,
    evidence: rc.evidence || null, dept: rc.dept || null,
    conflictGroup: rc.dept ? `${rc.dept}_cause` : null,
  }));
  findings.push(...core);

  const conflicts = detectConflicts(findings);
  // Do tin cay: tinh tren TOAN BO finding cua van de (core + domain da hoi),
  // vi mau thuan giua cac phong ban la bang chung that ve chat luong ket luan.
  const confidence = assessConfidence(core.length ? core : findings, conflicts);

  // Nguyen nhan kha nang nhat: uu tien finding co kind manh nhat + evidence so lieu.
  const ranked = [...findings]
    .filter((f) => f.kind !== 'unknown' && f.cause !== false)
    .sort((a, b) => (KIND_WEIGHT[b.kind] - KIND_WEIGHT[a.kind]) || ((b.confidence || 0) - (a.confidence || 0)));

  // Chuoi phu thuoc: domain nao tao dieu kien cho domain sau.
  const chain = domains.map((d) => d.dept);

  return {
    issue,
    symptoms: diag.finding ? [diag.finding] : [],
    severity: diag.severity || 'unknown',
    is_problem: diag.is_problem === true,
    domains: consulted,
    findings,
    conflicts,
    likely_causes: ranked.slice(0, 5).map((f) => ({
      cause: f.finding, dept: f.dept, kind: f.kind, confidence: f.confidence, evidence: f.evidence,
      // Bang chung ung ho / phan bac: chi lay tu du lieu da quan sat.
      evidence_for: f.evidence ? [f.code || f.dept || 'finding'] : [],
      evidence_against: conflicts.filter((x) => x.group && x.group === f.conflict_group).flatMap((x) => x.sides || []),
      alternatives: f.alternatives || null,
    })),
    ruled_out: diag.ruled_out || [],
    confidence,
    dependency_chain: chain,
    business_impact: impactFor(issue, diag, s),
    recommended_investigation: investigationFor(issue, ranked.slice(0, 5)),
    missing_information: [...new Set(findings.flatMap((f) => f.missing_information || []))],
    // Domain bi bo qua vi ngoai pham vi: neu ro, khong gia vo da hoi du.
    skipped_domains: skipped,
    scope: sc ? { level: sc.all ? 'enterprise' : 'department', depts: sc.all ? 'ALL' : sc.depts } : { level: 'enterprise' },
    method: 'deterministic',
    generated_at: new Date().toISOString(),
  };
}

/** Tac dong nghiep vu: tinh tu so lieu that khi co, neu khong thi ghi 'chua dinh luong duoc'. */
function impactFor(issue, diag, s) {
  const out = { area: issue, quantified: false, note: null };
  if (issue === 'revenue_drop') {
    const cur = diag?.finding || null;
    out.note = cur;
    out.quantified = /%/.test(String(cur || ''));
  } else if (issue === 'stock_out_risk') {
    const st = s.signals?.stock || s.stock || {};
    out.note = `${st.blocked_orders ?? '?'} don dang cho hang`;
    out.quantified = st.blocked_orders != null;
  } else if (issue === 'cash_gap') {
    const ar = s.signals?.ar || s.ar || {};
    out.note = `AR qua han ${ar.overdue ?? '?'}`;
    out.quantified = ar.overdue != null;
  } else if (issue === 'sla_breach') {
    const t = s.signals?.tickets || s.tickets || {};
    out.note = `${t.sla_breach ?? '?'} ticket vuot SLA`;
    out.quantified = t.sla_breach != null;
  } else {
    out.note = 'Chua co cong thuc dinh luong cho van de nay';
  }
  return out;
}

/** Dieu tra tiep theo: cu the, lam duoc, khong chung chung. */
function investigationFor(issue, ranked) {
  const out = [];
  for (const f of ranked) {
    if (f.dept === 'sales') out.push('Doi chieu pipeline theo tung giai doan va thoi gian cham lead (leads.last_touch)');
    if (f.dept === 'marketing') out.push('So chi phi chien dich voi so don quy duoc (v_campaign_roi) truoc khi tang ngan sach');
    if (f.dept === 'supply') out.push('Kiem tra SKU duoi nguong va don mua dang mo truoc khi mo them don');
    if (f.dept === 'finance') out.push('Phan biet AR chua den han va AR qua han truoc khi nhac no');
    if (f.dept === 'cskh') out.push('So ticket ton > 3 ngay / tong mo de phan biet qua tai hay quy trinh');
    if (f.dept === 'ops') out.push('Kiem tra van don pending co bi chan boi ton kho hay doi tac');
  }
  if (!out.length) out.push(`Thu thap them du lieu cho ${issue} truoc khi ket luan`);
  return [...new Set(out)];
}

/**
 * Reasoning giai thich bang van xuoi: CHI tu findings da co.
 * Khong goi LLM o day (khong co provider trong backend); van xuat duoc tao
 * bang template deterministic de khong bao gio bia so lieu.
 */
function explain(rca) {
  const L = [];
  L.push(`Van de: ${rca.issue} (muc do: ${rca.severity}).`);
  if (rca.symptoms.length) L.push(`Trieu chung: ${rca.symptoms.join('; ')}.`);
  L.push(`Do tin cay tong hop: ${rca.confidence.label}${rca.confidence.score != null ? ` (${rca.confidence.score})` : ''} — ${rca.confidence.reason}.`);
  if (rca.likely_causes.length) {
    L.push('Nguyen nhan kha nang nhat:');
    rca.likely_causes.forEach((x, i) => L.push(`  ${i + 1}. [${x.kind}] ${x.cause}${x.dept ? ` (${x.dept})` : ''}`));
  } else {
    L.push('Chua du bang chung de xac dinh nguyen nhan.');
  }
  if (rca.conflicts.length) L.push(`Mau thuan du lieu: ${rca.conflicts.map((x) => x.group).join(', ')} — giu ca hai phia, khong tu chon.`);
  if (rca.missing_information.length) L.push(`Thong tin con thieu: ${rca.missing_information.join(', ')}.`);
  if (rca.skipped_domains && rca.skipped_domains.length) L.push(`Khong hoi (ngoai pham vi): ${rca.skipped_domains.join(', ')}.`);
  L.push(`Pham vi: ${rca.scope?.level || 'enterprise'}${rca.scope && rca.scope.depts !== 'ALL' && Array.isArray(rca.scope?.depts) ? ` (${rca.scope.depts.join(',')})` : ''}.`);
  L.push(`Da hoi: ${rca.domains.map((d) => d.dept).join(' -> ')}.`);
  return L.join('\n');
}

module.exports = {
  ISSUE_DOMAINS, domainsFor, finding, assessConfidence, detectConflicts,
  consultDomain, analyzeRootCause, explain, impactFor, investigationFor, KIND_WEIGHT,
};
