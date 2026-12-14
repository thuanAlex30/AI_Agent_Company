'use strict';
// decision.js — ENTERPRISE DECISION ENGINE (V15 phase C).
//
// Bien ket qua phan tich thanh QUYET DINH DIEU HANH co cau truc, co the truy vet.
//
// Nguyen tac bat buoc:
//   - Decision object day du truong: objective, problem, evidence, root causes,
//     alternatives, impact, risks, confidence, cost, resources, departments,
//     approval requirements, constraints, owner, status.
//   - Uu tien bang CONG THUC tu du lieu that (khong dua vao "muc do khan cap"
//     do LLM tu danh gia).
//   - Governance 0..4. KHONG tu nang muc tu chu, KHONG de LLM doi approval
//     policy. Muc 3/4 chi de xuat + cho nguoi.
//   - Khong bia so lieu uoc tinh: thieu du lieu => ghi `unknown`/`insufficient`.

const db = require('../../common/db');
const policy = require('./policy');

// ---------------------------------------------------------------------------
// GOVERNANCE LEVELS
// ---------------------------------------------------------------------------
const GOVERNANCE = Object.freeze({
  0: { key: 'observe', label: 'Observe', desc: 'Chi doc du lieu, khong tao thay doi nghiep vu.' },
  1: { key: 'recommend', label: 'Recommend', desc: 'Dua ra de xuat, khong thuc thi.' },
  2: { key: 'prepare', label: 'Prepare', desc: 'Tao draft/task/phuong an; cho xac nhan neu can phe duyet.' },
  3: { key: 'controlled', label: 'Controlled execution', desc: 'Chi hanh dong trong allowlist + policy da phe duyet, co gioi han scope/gia tri/tan suat.' },
  4: { key: 'human', label: 'High-impact human approval', desc: 'Tai chinh, phap ly, nhan su hoac anh huong lon: nguoi co tham quyen phe duyet truoc.' },
});

/**
 * Muc tu chu TOI DA cho 1 hanh dong, suy ra tu policy (nguon su that), khong tu
 * van ban cua AI. Tra 0..4.
 *  - Khong co hanh dong ghi => 0/1 tuy ngu canh.
 *  - Hanh dong can tool Level 3 hoac nam trong NEVER_AUTONOMOUS => 4.
 *  - Tool ghi nghiep vu (Level 2) => 3 (chi khi co nguoi uy quyen hop le).
 *  - Con lai => 2 (chuan bi) hay 1 (de xuat).
 */
function maxGovernanceFor({ tool = null, mutating = false, requiresApproval = false } = {}) {
  if (requiresApproval) return 4;
  if (tool) {
    if (policy.NEVER_AUTONOMOUS.has(tool)) return 4;
    let spec = null;
    try { spec = policy.getToolSpec(tool); } catch { spec = null; }
    if (spec && Number(spec.maxLevel) >= 3) return 4;
    if (spec && spec.mutates) return 3;
    if (spec) return mutating ? 2 : 1;
  }
  return mutating ? 2 : 1;
}

// ---------------------------------------------------------------------------
// PRIORITIZATION (cong thuc, khong cam tinh)
// ---------------------------------------------------------------------------
/**
 * Diem uu tien tu cac yeu to do duoc. Moi yeu to 0..1 (hoac null = khong biet,
 * KHONG tinh la 0 de khong keo diem xuong mot cach sai lech).
 *
 * score = 100 * (0.30*impact + 0.20*urgency + 0.15*risk + 0.15*exposure
 *              + 0.10*customer + 0.10*confidence - 0.15*costOfDelayPenalty?)
 * Trong do cac yeu to null bi loai va trong so duoc chuan hoa lai.
 */
const PRIORITY_WEIGHTS = Object.freeze({
  impact: 0.30, urgency: 0.20, risk: 0.15, exposure: 0.15, customer: 0.10, confidence: 0.10,
});

function prioritize(factors = {}) {
  const parts = {};
  let wsum = 0, acc = 0;
  for (const [k, w] of Object.entries(PRIORITY_WEIGHTS)) {
    const raw = factors[k];
    if (raw === null || raw === undefined) { parts[k] = { value: null, weight: w, note: 'khong biet' }; continue; }
    const v = Math.max(0, Math.min(1, Number(raw)));
    parts[k] = { value: v, weight: w };
    wsum += w; acc += w * v;
  }
  if (!wsum) return { score: 0, factors: parts, note: 'khong co yeu to nao do duoc' };
  const score = Math.round((acc / wsum) * 10000) / 100;
  return { score, factors: parts, note: wsum < 0.9 ? 'thieu du lieu: trong so da chuan hoa' : null };
}

/** Chuyen so lieu van de thanh yeu to uu tien (0..1) tu du lieu that. */
function factorsFrom(rca, { severity = null, impact = null } = {}) {
  const sev = String(severity || rca.severity || 'unknown');
  const sevMap = { high: 0.9, medium: 0.6, low: 0.3, unknown: null, critical: 1 };
  const best = rca.likely_causes && rca.likely_causes[0];
  const confMap = { verified: 1, strong: 0.8, weak: 0.45, hypothesis: 0.2, unknown: null };
  return {
    impact: impact != null && impact.quantified ? 0.7 : (rca.is_problem ? 0.6 : 0.3),
    urgency: sevMap[sev] ?? null,
    risk: rca.conflicts && rca.conflicts.length ? 0.8 : 0.4,
    exposure: num01(best && best.evidence && (best.evidence.overdue ?? best.evidence.amount ?? best.evidence.value)),
    customer: best && ['cskh', 'sales'].includes(String(best.dept)) ? 0.8 : 0.4,
    confidence: confMap[rca.confidence?.label] ?? null,
  };
}

function num01(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return v == null ? null : 0;
  // Chuan hoa logarit: 1 trieu -> ~0.2, 1 ty -> ~0.65.
  return Math.max(0, Math.min(1, Math.log10(n + 1) / 10));
}

// ---------------------------------------------------------------------------
// ALTERNATIVES
// ---------------------------------------------------------------------------
/**
 * Tao cac phuong an tu du lieu that. KHONG dua ra so lieu uoc tinh khong co co so:
 * moi phuong an co `benefit`/`cost` chi khi tinh duoc tu du lieu, nguoc lai
 * `insufficient: true` + ly do.
 */
function buildAlternatives(rca, { context = null } = {}) {
  const depts = [...new Set((rca.likely_causes || []).map((x) => x.dept).filter(Boolean))];
  const out = [];
  // A: giam thiet hai/thu hoi (no qua han, ton kho chan don)
  out.push({
    key: 'A', title: 'Xu ly nguyen nhan truc tiep da xac dinh',
    depts: depts.slice(0, 2),
    expected_benefit: rca.likely_causes?.[0]?.cause || null,
    cost: null, insufficient: true, why: 'Chua dinh luong duoc chi phi tu du lieu hien co',
    risks: rca.conflicts.length ? ['Du lieu mau thuan, hanh dong co the sai huong'] : [],
    dependencies: [], time_to_impact: 'ngan (1-3 ngay)',
  });
  // B: tang dong luan chuyen (ban hang/thu tien)
  out.push({
    key: 'B', title: 'Tang dong luc chuyen (ban hang / thu hoi cong no)',
    depts: depts.filter((d) => ['sales', 'finance', 'marketing'].includes(d)),
    expected_benefit: context && context.state?.metrics?.ar_overdue?.value != null
      ? `AR qua han ${context.state.metrics.ar_overdue.value} la nguon nguon luc tuc thoi` : null,
    cost: null, insufficient: true, why: 'Chi phi huy dong chua co trong du lieu',
    risks: ['Co the lam xau quan he khach hang neu nhac no sai doi tuong'],
    dependencies: ['A'], time_to_impact: 'trung (1-4 tuan)',
  });
  // C: phan bo lai nguon luc
  out.push({
    key: 'C', title: 'Phan bo lai nguon luc / tai phan cong',
    depts: depts.slice(0, 3),
    expected_benefit: 'Giam tai cho phong ban qua tai (do tu ai_tasks, workforce.deptWorkload)',
    cost: null, insufficient: false, why: 'Chi phi co hoi = tieu hao nguon luc hien co, khong them ngan sach',
    risks: ['Chuyen viec sai chuyen mon'], dependencies: [], time_to_impact: 'ngan (1-7 ngay)',
  });
  // D: ket hop
  out.push({
    key: 'D', title: 'Ket hop nhieu giai phap',
    depts: [...new Set(out.flatMap((x) => x.depts || []))],
    expected_benefit: 'Bao phu nhieu nguyen nhan', cost: null, insufficient: true,
    why: 'Khong the so sanh khi thieu chi phi tung phuong an',
    risks: ['Phoi hop nhieu phong ban => rui ro thuc thi'], dependencies: ['A', 'B', 'C'],
    time_to_impact: 'dai (2-6 tuan)',
  });
  return out;
}

// ---------------------------------------------------------------------------
// DECISION OBJECT
// ---------------------------------------------------------------------------
function newCode() {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `DEC-${ymd}-${require('crypto').randomBytes(3).toString('hex').toUpperCase()}`;
}

/**
 * Tao decision object tu RCA + context, GHI vao ai_decisions.
 *
 * Governance: muc de xuat = max(1, min(maxGovernanceFor(...), 2)) cho hanh dong
 * tu dong chuan bi; neu co hanh dong can phe duyet thi 3/4 va `required_approval`.
 * Khong bao gio > max ma policy cho phep.
 */
async function createDecision(conn, { rca, context = null, objectiveId = null, planId = null, deptCode = null, tool = null, actor = null }) {
  const c = conn || db;
  const maxGov = maxGovernanceFor({ tool, mutating: !!tool, requiresApproval: false });
  // AI chi duoc de xuat/chuan bi (toi da 2) tru khi policy cho phep level 3
  // VA co nguoi uy quyen that. Muc 4 luon cho nguoi.
  const proposed = maxGov >= 4 ? 4 : (maxGov >= 3 ? 3 : 2);
  const requiredApproval = proposed >= 3;
  const prio = prioritize(factorsFrom(rca, { impact: rca.business_impact }));
  const alternatives = buildAlternatives(rca, { context });
  const impact = rca.business_impact || null;

  const code = newCode();
  const evidence = {
    findings: (rca.findings || []).slice(0, 20).map((f) => ({ code: f.code, kind: f.kind, finding: f.finding, dept: f.dept, source: f.source_system })),
    conflicts: rca.conflicts || [],
    missing_information: rca.missing_information || [],
  };
  const chosen = alternatives[0] ? { key: alternatives[0].key, title: alternatives[0].title } : null;

  const r = await c.run(
    `INSERT INTO ai_decisions(code,objective_id,plan_id,dept_code,problem,evidence,root_causes,alternatives,chosen,impact,risks,confidence,governance_level,required_approval,priority_score,owner_user,status,decision_source,reason)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [code, objectiveId, planId, deptCode,
      String(rca.symptoms?.[0] || `${rca.issue} (do tin cay ${rca.confidence?.label || 'unknown'})`).slice(0, 1000),
      JSON.stringify(evidence).slice(0, 20000),
      JSON.stringify((rca.likely_causes || []).slice(0, 10)).slice(0, 20000),
      JSON.stringify(alternatives).slice(0, 20000),
      chosen ? JSON.stringify(chosen) : null,
      impact ? JSON.stringify(impact).slice(0, 4000) : null,
      JSON.stringify({ conflicts: rca.conflicts, missing: rca.missing_information }).slice(0, 4000),
      rca.confidence?.label || 'unknown',
      proposed, requiredApproval ? 1 : 0, prio.score,
      actor && actor.id ? actor.id : null,
      requiredApproval ? 'needs_human' : 'proposed',
      'central_ai',
      `uu tien ${prio.score} tu ${Object.keys(prio.factors).length} yeu to`]
  );
  const id = db.insertedId(r, 'ai_decisions');
  return c.get('SELECT * FROM ai_decisions WHERE id=?', [id]);
}

/** Ghi findings cua 1 lan reasoning vao ai_findings (co lock de tranh trung). */
async function recordFindings(conn, { planId = null, decisionId = null, findings = [] }) {
  const c = conn || db;
  let n = 0;
  for (const f of findings.slice(0, 40)) {
    try {
      await c.run(
        `INSERT INTO ai_findings(plan_id,decision_id,dept_code,agent_key,finding,code,kind,confidence,evidence,source_system,entity_type,entity_id,observed_at,missing_information,alternatives,conflict_group,created_by)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [planId, decisionId, f.dept || null, f.agent || null, String(f.finding || '').slice(0, 1000), f.code || null,
          f.kind || 'strong_inference', f.confidence, f.evidence ? JSON.stringify(f.evidence).slice(0, 8000) : null,
          f.source_system || null, null, null, f.observed_at || new Date().toISOString(),
          f.missing_information ? JSON.stringify(f.missing_information).slice(0, 2000) : null,
          f.alternatives ? JSON.stringify(f.alternatives).slice(0, 2000) : null, f.conflict_group || null,
          'central_ai']
      );
      n += 1;
    } catch (e) {
      require('../../common/logger').warn('record finding fail', { msg: String(e.message).slice(0, 150) });
    }
  }
  return n;
}

/**
 * Cap nhat trang thai decision khi nguoi quyet dinh. Chi nguoi co quyen
 * (policy.roleHas user 'ai.takeover' / approvals.decide) duoc doi.
 */
async function decide(conn, id, { user, decision, note = null }) {
  const c = conn || db;
  const { AppError } = require('../../common/errors');
  if (!user || !user.id) throw new AppError('AUTH', 'Chua dang nhap', 401);
  const row = await c.get('SELECT * FROM ai_decisions WHERE id=?', [id]);
  if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay decision', 404);
  const can = policy.roleHas(user.role, 'ai.takeover') || policy.roleHas(user.role, 'approvals.decide');
  if (!can) throw new AppError('FORBIDDEN', `Vai ${user.role} khong duoc quyet dinh`, 403);
  const allowed = ['accepted', 'rejected', 'cancelled'];
  if (!allowed.includes(String(decision))) throw new AppError('VALIDATION', `decision phai la ${allowed.join('/')}`, 400);
  // Nguoi quyet dinh phai trong pham vi phong ban cua decision (neu co dept).
  if (row.dept_code) {
    const scope = require('../../common/scope');
    scope.enforceDept(user, row.dept_code, `ai_decisions#${id}`);
  }
  // Chi 1 nguoi thang (UPDATE co dieu kien).
  const r = await c.run(
    "UPDATE ai_decisions SET status=?, owner_user=?, decided_at=?, reason=? WHERE id=? AND status IN ('proposed','needs_human')",
    [String(decision), user.id, new Date().toISOString(), note ? String(note).slice(0, 500) : row.reason, id]
  );
  if (!Number(r?.changes || 0)) throw new AppError('CONFLICT', `Decision da duoc xu ly (${row.status})`, 409);
  // NOI MODULE: quyet dinh duoc chap nhan la dieu kien de plan lien quan duoc chay.
  // Chi mo plan dang cho approval (proposed/needs_human) -> running, khong dung den
  // plan da dong. Tu choi => huy plan cho, khong de task treo.
  let planStatus = null;
  if (row.plan_id) {
    const target = decision === 'accepted' ? 'running' : 'cancelled';
    const u = await c.run(
      "UPDATE ai_plans SET status=?, updated_at=? WHERE id=? AND status IN ('proposed','needs_human')",
      [target, new Date().toISOString(), row.plan_id]
    );
    if (Number(u?.changes || 0)) planStatus = target;
    if (decision === 'accepted') {
      // Decision da duoc duyet => chuyen trang thai decision sang executing (co that).
      await c.run("UPDATE ai_decisions SET status='executing' WHERE id=? AND status='accepted'", [id]);
    }
  }
  // Ghi hoc: nguoi dong y hay tu choi la du lieu that cho decision acceptance rate.
  // KHONG dung outcome 'success': chap nhan khong co nghia la da thanh cong (chua
  // thuc thi, chua xac minh). Ghi 'partial' khi duoc chap nhan (cho ket qua that),
  // 'abandoned' khi bi tu choi.
  try {
    await c.run(
      'INSERT INTO ai_learnings(plan_id,outcome,predicted,actual,notes,agent_key,dept_code,outcome_kind) VALUES(?,?,?,?,?,?,?,?)',
      [row.plan_id || null, decision === 'accepted' ? 'partial' : 'abandoned',
        JSON.stringify({ governance: row.governance_level, priority: row.priority_score, confidence: row.confidence }).slice(0, 4000),
        JSON.stringify({ human_decision: decision, by: user.username || user.id, plan_status: planStatus }).slice(0, 4000),
        `Nguoi quyet dinh ${row.code}: ${decision}`, 'orchestrator', row.dept_code || null, 'decision_acceptance']
    );
  } catch (e) { require('../../common/logger').warn('decision learning fail', { msg: String(e.message).slice(0, 120) }); }
  const out = await c.get('SELECT * FROM ai_decisions WHERE id=?', [id]);
  return { ...out, plan_status: planStatus };
}

module.exports = {
  GOVERNANCE, maxGovernanceFor, PRIORITY_WEIGHTS, prioritize, factorsFrom,
  buildAlternatives, createDecision, recordFindings, decide, newCode,
};
