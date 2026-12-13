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
  return { generated_at: new Date().toISOString(), summary, agents: results };
}

/** Markdown dieu hanh co cau truc (thay cho brief chi liet ke KPI). */
async function briefMarkdown(conn, opts = {}) {
  const out = await runAgents(conn, opts);
  const L = [];
  L.push(`# AI Operating Brief — ${out.generated_at.slice(0, 16).replace('T', ' ')}`);
  L.push('');
  L.push(`**Trang thai:** ${out.summary.agents} agent | critical: ${out.summary.critical.length} | attention: ${out.summary.attention.length} | chua du du lieu: ${out.summary.unknown.length}`);
  L.push(`**Viec cho xu ly:** ${out.summary.actions_pending} tu dong duoc | ${out.summary.actions_human} can nguoi | ${out.summary.data_gaps} diem thieu du lieu`);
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

module.exports = { runAgents, briefMarkdown, definitions };
