// correlate.js — Tuong quan NGUYEN NHAN XUYEN PHONG BAN (deterministic).
//
// Truoc day Central Intelligence chi ghep findings thanh mot doan van bang LLM:
// moi finding van dung rieng, khong co bang chung nao NOI phong ban A voi B.
// File nay tao lien ket co the kiem chung lai:
//   - Moi cluster chi duoc tao khi findings den tu >= 2 PHONG BAN KHAC NHAU va
//     du BO MA finding bat buoc (required) cua mau do.
//   - Moi cluster chi ra bang chung that (dept + code + message + evidence) va
//     ghi ro con THIEU gi de xac nhan.
//   - Khong co so lieu => khong bia: evidence chi la nhung gi agent da bao.
//   - Findings mau thuan => ghi `conflicts`, KHONG tu chon mot phia.
//
// KHONG goi LLM va KHONG doc DB: ham thuan (findings in -> clusters out) de test duoc.
'use strict';

/**
 * Mau nhan qua lien phong ban. `required` la ma finding BAT BUOC; `optional` lam
 * tang do tin cay. Moi mau phai ke ro CACH mot phong ban gay van de cho phong ban
 * khac (chuoi), khong chi liet ke.
 */
const PATTERNS = [
  {
    id: 'fulfillment_bottleneck',
    title: 'Tac ket giao hang: thieu hang -> giao cham -> ticket tang',
    required: ['shipments_open', 'sla_breach'],
    optional: ['stock_low', 'stock_low_ops', 'sop_overdue'],
    chain: 'ops (van don ton, kho thap) -> cskh (khach phan nan vi giao cham)',
    root_cause: 'Nang luc xuat kho/giao hang khong theo kip don, hoac thieu hang de giao',
    impact: 'Ticket tre SLA tang theo, chi phi cham soc va rui ro mat khach tang',
    owner: 'coo',
    confirm: 'Doi chieu thoi gian giao trung binh voi so ticket tre SLA theo don',
  },
  {
    id: 'cash_constraint',
    title: 'Thieu tien mat: AR qua han -> khong nhap duoc hang',
    required: ['ar_overdue'],
    optional: ['stock_low', 'stock_low_ops', 'po_backlog', 'high_dso'],
    chain: 'finance (AR qua han, DSO cao) -> supply (khong du von nhap hang) -> ops (thieu ton)',
    root_cause: 'Dong tien bi giu trong cong no qua han nen khong tai tro duoc mua hang',
    impact: 'Don co the bi chan do thieu hang trong khi tien da nam o khach no',
    owner: 'cfo',
    confirm: 'So sanh AR qua han voi han muc mua hang con lai trong thang',
    // Neu cac phong ban bao tinh hinh tot thi khong duoc khang dinh "thieu tien".
    contradict: ['ar_healthy'],
  },
  {
    id: 'quality_to_customer',
    title: 'Loi chat luong den khach: defect -> CSAT giam',
    required: ['high_defect_rate', 'low_csat'],
    optional: ['repeat_defects', 'features_stuck', 'low_fcr'],
    chain: 'qa (ty le loi cao) -> product (tinh nang ket) -> cskh (CSAT giam, reopen)',
    root_cause: 'Loi san pham lap lai khong duoc dong o goc nen tiep tuc den khach',
    impact: 'Chi phi bao hanh + mat uy tin; CSAT giam keo theo churn',
    owner: 'director',
    confirm: 'Noi tung khieu nai CSAT voi ma loi QA tuong ung',
  },
  {
    id: 'capacity_overload',
    title: 'Qua tai nguon luc: nhan su giam -> SOP tre -> su co IT tang',
    required: ['high_turnover', 'sop_overdue'],
    optional: ['low_attendance', 'it_open', 'high_mttr'],
    chain: 'hr (nghi viec, cham cong thap) -> ops (SOP tre) -> it (su co ha tang)',
    root_cause: 'Thieu nguoi/ky nang nen quy trinh va ha tang khong duoc duy tri',
    impact: 'Chat luong van hanh giam deu, chi phi tuyen dung va overtime tang',
    owner: 'coo',
    confirm: 'Doi chieu so nguoi nghi voi khoi luong task mo trong cung 30 ngay',
  },
  {
    id: 'demand_supply_mismatch',
    title: 'Cau khong chuyen thanh don: chien dich khong ra don',
    required: ['campaign_no_orders'],
    optional: ['low_win_rate', 'no_revenue', 'zero_revenue', 'low_retention'],
    chain: 'marketing (lead nhung khong don) -> sales (win-rate/doanh thu giam)',
    root_cause: 'Lead kem chat luong hoac xu ly sau ban hang yeu, khong phai chi phi quang cao',
    impact: 'Chi phi chien dich tang trong khi doanh thu khong tuong ung',
    owner: 'ceo',
    confirm: 'So sanh ty le lead->don theo tung chien dich, khong chi tong',
  },
  {
    id: 'approval_chokepoint',
    title: 'Nghen phe duyet: hop dong/PO cho duyet qua lau',
    required: ['approval_backlog'],
    optional: ['contracts_pending', 'po_backlog', 'risks_open'],
    chain: 'legal/supply (ho so cho duyet) -> ceo (hang doi duyet) -> sales/ops (bi chan)',
    root_cause: 'Ho so ton trong hang doi phe duyet lam tre ca ban hang va mua hang',
    impact: 'Doanh thu bi tre va chi phi mua hang bi day gia',
    owner: 'ceo',
    confirm: 'Do tuoi trung binh cua approval dang pending theo cap duyet',
  },
];

const SEV_RANK = { unknown: 0, info: 1, low: 2, medium: 3, high: 4, critical: 5 };

/** Gom finding theo ma, giu finding nghiem trong nhat cho moi ma. */
function indexByCode(groups) {
  const byCode = new Map();
  for (const g of groups) {
    for (const f of (g.findings || [])) {
      if (!f || !f.code) continue;
      const dept = f.dept || g.dept || null;
      const cur = byCode.get(f.code);
      // Giu ban nghiem trong nhat; hoa thi giu ban dau (on dinh khi test).
      if (!cur || (SEV_RANK[f.severity] || 0) > (SEV_RANK[cur.severity] || 0)) {
        byCode.set(f.code, { code: f.code, dept, severity: f.severity || 'medium', message: f.message || '', evidence: f.evidence || null });
      }
    }
  }
  return byCode;
}

function pick(byCode, codes) {
  return codes.filter((c) => byCode.has(c)).map((c) => byCode.get(c));
}

/**
 * Do tin cay cua cluster tu du lieu that: so phong ban lien quan, so ma bat buoc
 * khop, va co evidence so lieu hay khong. Khong cam tinh.
 */
function scoreCluster({ matchedRequired, totalRequired, matchedOptional, depts, hasEvidence, hasConflict }) {
  let s = 0.35;
  s += 0.25 * (matchedRequired / Math.max(1, totalRequired));
  s += 0.10 * Math.min(2, depts.length - 1);       // >= 2 phong ban la dieu kien
  s += 0.05 * Math.min(3, matchedOptional);
  if (hasEvidence) s += 0.10;
  if (hasConflict) s -= 0.25;                       // mau thuan => khong duoc tu tin
  s = Math.max(0, Math.min(0.95, Math.round(s * 100) / 100));
  const label = s >= 0.8 ? 'strong' : s >= 0.55 ? 'medium' : 'weak';
  return { score: s, label };
}

/**
 * Tim cac cum nguyen nhan xuyen phong ban tu ket qua cac department agent.
 *
 * FAIL-CLOSED: thieu ma bat buoc, hoac findings chi den tu 1 phong ban => khong
 * tao cluster (khong duoc suy dien quan he khi chua co bang chung 2 phia).
 *
 * @param {Object<string,{dept?:string,findings?:Array}>} agents
 * @returns {Array<object>} clusters, sap theo do tin cay giam dan
 */
function correlateFindings(agents = {}) {
  const groups = Object.entries(agents || {})
    .filter(([, r]) => r && Array.isArray(r.findings))
    .map(([key, r]) => ({ key, dept: r.dept || key, findings: r.findings }));
  if (groups.length < 2) return [];

  const byCode = indexByCode(groups);
  const out = [];

  for (const p of PATTERNS) {
    const matchedRequired = p.required.filter((c) => byCode.has(c));
    if (matchedRequired.length !== p.required.length) continue;   // thieu bang chung bat buoc

    const evidence = pick(byCode, [...p.required, ...(p.optional || [])]);
    // Bang chung phai den tu >= 2 phong ban KHAC NHAU: 1 phong ban bao het thi
    // do la van de noi bo, khong phai tuong quan xuyen phong ban.
    const depts = [...new Set(evidence.map((e) => e.dept).filter(Boolean))];
    if (depts.length < 2) continue;

    // Mau thuan: finding khac cua cung he thong noi nguoc lai cau chuyen.
    const conflicts = (p.contradict || []).filter((c) => byCode.has(c)).map((c) => {
      const f = byCode.get(c);
      return { code: c, dept: f.dept, message: f.message };
    });

    const matchedOptional = (p.optional || []).filter((c) => byCode.has(c)).length;
    const hasEvidence = evidence.some((e) => e.evidence && typeof e.evidence === 'object' && Object.keys(e.evidence).length);
    const confidence = scoreCluster({
      matchedRequired: matchedRequired.length, totalRequired: p.required.length,
      matchedOptional, depts, hasEvidence, hasConflict: conflicts.length > 0,
    });

    // Cac ma da co trong mau nhung thieu: ghi ro de nguoi doc biet can gi.
    const missing = [...p.required, ...(p.optional || [])].filter((c) => !byCode.has(c));

    out.push({
      id: p.id,
      title: p.title,
      root_cause: p.root_cause,
      chain: p.chain,
      depts,
      owner: p.owner,
      impact: p.impact,
      confidence,
      evidence: evidence.map((e) => ({ dept: e.dept, code: e.code, severity: e.severity, message: String(e.message).slice(0, 200), evidence: e.evidence })),
      evidence_codes: evidence.map((e) => e.code),
      conflicts,
      missing_evidence: missing,
      confirm_with: p.confirm,
      needs_human_approval: true,   // moi cluster chi la DE XUAT: nguoi quyet dinh
      source: 'deterministic_correlation',
    });
  }

  return out
    .sort((a, b) => b.confidence.score - a.confidence.score || a.id.localeCompare(b.id))
    .slice(0, 6);
}

/** Tom tat 1 dong cho prompt/UI (khong chua so lieu bia). */
function summarizeClusters(clusters = []) {
  return clusters.map((c) => ({
    id: c.id, title: c.title, root_cause: c.root_cause, chain: c.chain,
    depts: c.depts, confidence: c.confidence.label, evidence_codes: c.evidence_codes,
    conflicts: c.conflicts.map((x) => x.code),
  }));
}

module.exports = { PATTERNS, correlateFindings, summarizeClusters, scoreCluster };
