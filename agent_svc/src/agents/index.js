// index.js — entrypoint cua lop 12 Department AI Agents (agent_svc).
//
// Doc 1 lan overview (context chung), roi chay tung agent tren runtime chung.
// Tra ve bao cao co cau truc de Central Orchestrator (backend) dieu phoi tiep.
'use strict';

const ov = require('../overview');
const definitions = require('./definitions');
const { runAgent } = require('./runtime');

/**
 * @param {object} [conn] ket noi DB (agent_svc read-only)
 * @param {object} [opts] { only: 'sales' | ['sales','finance'], signals: overview co san }
 */
async function runAgents(conn, opts = {}) {
  const context = opts.signals || await ov.getOverview(conn);
  const only = opts.only ? (Array.isArray(opts.only) ? opts.only : [opts.only]) : null;
  const results = {};
  for (const def of definitions.AGENTS) {
    if (only && !only.includes(def.key)) continue;
    try {
      results[def.key] = await runAgent(def, { ov: context, signal: context });
    } catch (e) {
      // 1 agent loi khong duoc lam sap ca 12.
      results[def.key] = { key: def.key, dept: def.dept, status: 'error', message: String(e.message || e).slice(0, 200), findings: [], actions: [] };
    }
  }

  // Tong hop cho Central AI: agent nao can chu y, co bao nhieu hanh dong cho cho.
  const list = Object.values(results);
  const summary = {
    agents: list.length,
    critical: list.filter((r) => r.status === 'critical').map((r) => r.key),
    attention: list.filter((r) => r.status === 'attention').map((r) => r.key),
    unknown: list.filter((r) => r.status === 'unknown').map((r) => r.key),
    ok: list.filter((r) => r.status === 'ok').map((r) => r.key),
    actions_pending: list.reduce((s, r) => s + (r.actions ? r.actions.filter((a) => !a.requires_human).length : 0), 0),
    actions_human: list.reduce((s, r) => s + (r.actions ? r.actions.filter((a) => a.requires_human).length : 0), 0),
    data_gaps: list.reduce((s, r) => s + (r.data_gaps ? r.data_gaps.length : 0), 0),
  };
  // Central Intelligence (Gemma): chi tong hop finding DA CO, loi => null.
  let intelligence = null;
  try { intelligence = await require('./runtime').synthesizeIntelligence({ agents: results, issue: opts.issue || null }); }
  catch (e) { intelligence = null; }
  return { generated_at: new Date().toISOString(), summary, agents: results, intelligence };
}

/** AI service availability (khong co key/prompt) cho ERP UI va /ready. */
function aiStatus() {
  const provider = require('../ai/provider');
  const configured = provider.isConfigured();
  // Trang thai TUNG tinh nang AI (khong chi "provider co key hay khong"): mot
  // flag bat nhung thieu key van la degraded, va flag tat la disabled - de
  // nguoi van hanh khong tuong nham la da bat.
  const feature = (flag) => {
    const enabled = process.env[flag] === '1';
    const state = !enabled ? 'disabled' : (!configured ? 'degraded' : 'enabled');
    return { configured, enabled, state };
  };
  return {
    available: configured,
    degraded: !configured,
    features: {
      CSKH_LLM: feature('CSKH_LLM'),
      PUBLIC_LLM: feature('PUBLIC_LLM'),
      AGENT_LLM_PLAN: feature('AGENT_LLM_PLAN'),
    },
    ...provider.health(),
  };
}

/** Markdown dieu hanh co cau truc (thay cho brief chi liet ke KPI). */
async function briefMarkdown(conn, opts = {}) {
  return renderBrief(await runAgents(conn, opts));
}

function renderBrief(out) {
  const L = [];
  const when = new Date(out.generated_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' });
  L.push(`# AI Operating Brief — ${when} (VN)`);
  L.push('');
  L.push(`**Trang thai:** ${out.summary.agents} agent | critical: ${out.summary.critical.length} | attention: ${out.summary.attention.length} | chua du du lieu: ${out.summary.unknown.length}`);
  L.push(`**Viec cho xu ly:** ${out.summary.actions_pending} tu dong duoc | ${out.summary.actions_human} can nguoi | ${out.summary.data_gaps} diem thieu du lieu`);
  // Ket luan Central Intelligence (neu model chay duoc): tach RO fact / gia dinh.
  const intel = out.intelligence;
  if (intel) {
    L.push('');
    L.push(`## Ket luan dieu hanh (${intel.model || 'model'}, do tin cay ${Math.round((intel.confidence || 0) * 100)}%)`);
    L.push('**Nhan dinh cua mo hinh**', intel.summary);
    if (intel.cross_dependencies.length) { L.push('**Phu thuoc cheo:**'); for (const x of intel.cross_dependencies) L.push(`- ${x}`); }
    if (intel.priority_risks.length) { L.push('**Rui ro uu tien:**'); for (const x of intel.priority_risks) L.push(`- ${x}`); }
    if (intel.conflicts.length) { L.push('**Mau thuan:**'); for (const x of intel.conflicts) L.push(`- ${x}`); }
    if (intel.strategic_recommendations.length) { L.push('**Khuyen nghi:**'); for (const x of intel.strategic_recommendations) L.push(`- ${x}`); }
    if (intel.fact_evidence?.length) {
      L.push('**Du kien da doi chieu**');
      for (const f of intel.fact_evidence) L.push(`- [${f.dept}/${f.evidence_code}] ${f.claim}`);
    }
    if (intel.calculations?.length) { L.push('**Phep tinh cua mo hinh (chua doi chieu)**'); for (const x of intel.calculations) L.push(`- ${x}`); }
    if (intel.inferences?.length) { L.push('**Suy luan**'); for (const x of intel.inferences) L.push(`- ${x}`); }
    if (intel.assumptions.length) { L.push('**Gia dinh (chua kiem chung):**'); for (const x of intel.assumptions) L.push(`- ${x}`); }
    if (intel.needs_human_approval.length) { L.push('**Can nguoi quyet dinh:**'); for (const x of intel.needs_human_approval) L.push(`- ${x}`); }
  } else {
    L.push('');
    L.push('_Central Intelligence: khong co ket luan tu model (chua cau hinh hoac loi) - chi co phan tich rule ben duoi._');
  }
  L.push('');
  const order = ['critical', 'attention', 'unknown', 'ok'];
  const label = { critical: 'CAN XU LY NGAY', attention: 'THEO DOI', unknown: 'CHUA DU DU LIEU', ok: 'BINH THUONG' };
  for (const st of order) {
    const group = Object.values(out.agents).filter((a) => a.status === st);
    if (!group.length) continue;
    L.push(`## ${label[st]} (${group.length})`);
    for (const a of group) {
      L.push(`### ${a.key}${a.dept ? ` (${a.dept})` : ''}`);
      for (const f of a.findings || []) L.push(`- [${f.severity}] ${f.message}${f.evidence ? ` \`${JSON.stringify(f.evidence).slice(0, 200)}\`` : ''}`);
      for (const g of a.data_gaps || []) L.push(`- _thieu du lieu:_ ${g.metric || g.tool || g.kind}${g.reason ? ` (${g.reason})` : ''}`);
      for (const act of a.actions || []) L.push(`- -> \`${act.tool}\` ${act.requires_human ? '(CAN NGUOI)' : `(L${act.level})`}: ${act.why}`);
    }
    L.push('');
  }
  L.push('_Chi so lay tu du lieu that trong DB. Muc "thieu du lieu" KHONG duoc coi la 0._');
  return L.join('\n');
}

module.exports = { runAgents, briefMarkdown, renderBrief, aiStatus, definitions };
