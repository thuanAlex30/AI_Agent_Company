// agent.js — lop Department AI Agents cua agent_svc.
// 12 skill (key/run) chay tren runtime chung; brief la bao cao dieu hanh co cau truc.
// Khong cron o day: scheduler backend goi qua HTTP.
const fs = require('fs');
const path = require('path');

async function runAll(conn) {
  const dir = path.join(__dirname, 'skills');
  const out = {};
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js') && !x.startsWith('_'))) {
    const skill = require(path.join(dir, f));
    try { out[skill.key] = await skill.run(conn); }
    catch (e) { out[skill.key] = { status: 'error', message: String(e.message).slice(0, 120) }; }
  }
  return out;
}

/** Brief dieu hanh co cau truc (finding + hanh dong + thieu du lieu), khong chi KPI. */
async function brief(conn) {
  const { briefMarkdown } = require('./agents');
  return briefMarkdown(conn);
}

/** Chay 1 hoac nhieu agent cu the (dung cho API /agents/:key). */
async function runAgents(conn, opts = {}) {
  const { runAgents: run } = require('./agents');
  return run(conn, opts);
}

/** Trang thai AI service (provider/model/circuit/embedding) cho UI + /ready. */
function aiStatus() {
  const provider = require('./ai/provider');
  return {
    available: provider.isConfigured(),
    degraded: !provider.isConfigured(),
    ...provider.health(),
  };
}

module.exports = { runAll, brief, runAgents, aiStatus };
