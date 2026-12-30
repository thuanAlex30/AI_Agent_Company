'use strict';
// PostgreSQL serializes admission across workers. Calls use an opaque, random
// request key. Neither completion nor cancellation can overwrite a final row.
const db = require('../db');

function setting(name, fallback, min = 1) {
  const raw = process.env[name] ?? String(fallback);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min)
    throw new Error('Invalid AI budget configuration');
  return Number(raw);
}
const DAILY_LIMIT = () => setting('AI_DAILY_TOKEN_BUDGET', 100000, 0);
function settings() {
  const actor = (process.env.AI_BUDGET_ACTOR ?? 'agent_svc').trim();
  if (!actor || actor.length > 80) throw new Error('Invalid AI budget configuration');
  return {
    actor, limit: DAILY_LIMIT(),
    cost: setting('AI_COST_MICRO_USD_PER_MILLION', 0, 0),
    chars: setting('AI_ESTIMATED_CHARS_PER_TOKEN', 4),
  };
}
const valid = n => Number.isSafeInteger(n) && n >= 0;
function usageOf(usage, messages, maxTokens) {
  const p = usage?.prompt_tokens, c = usage?.completion_tokens;
  // A larger reported total includes usage missing from the breakdown.
  if (valid(p) && valid(c) && valid(p + c) && !(valid(usage.total_tokens) && usage.total_tokens > p + c))
    return { input: p, output: c, estimated: false };
  const chars = Array.isArray(messages) ? messages.reduce((s, m) => s + String(m?.content || '').length, 0) : 0;
  const input = valid(p) ? p : Math.ceil(chars / settings().chars);
  let output = valid(c) ? c : maxTokens;
  if (valid(usage?.total_tokens) && usage.total_tokens > input + output) output = usage.total_tokens - input;
  return { input, output, estimated: true };
}

async function reserve({ requestKey, model, task, inputTokens = 0, maxTokens = 0 }) {
  const { actor, limit } = settings();
  const day = db.todayVN();
  const total = inputTokens + maxTokens;
  if (!requestKey || !total || ![inputTokens, maxTokens, total].every(valid)) throw new Error('Invalid token reservation');
  if (!limit) return { ok: false, used: 0, limit, day };
  const row = await db.get('SELECT ok, used FROM public.agent_budget_reserve(?,?,?,?,?,?,?,?)',
    [day, actor, requestKey, model, task, inputTokens, maxTokens, limit]);
  if (typeof row?.ok !== 'boolean' || !valid(row.used)) throw new Error('Invalid AI budget response');
  return { ok: row.ok, used: row.used, limit, inserted: row.ok, day, actor };
}

async function settle({ requestKey, usage, messages, maxTokens, day = db.todayVN(), actor = settings().actor }) {
  const u = usageOf(usage, messages, maxTokens);
  if (!requestKey || !valid(u.input + u.output)) throw new Error('Invalid token usage');
  const cost = (BigInt(u.input + u.output) * BigInt(settings().cost) + 999999n) / 1000000n;
  const row = await db.get('SELECT public.agent_budget_settle(?,?,?,?,?,?,?) AS ok',
    [day, actor, requestKey, u.input, u.output, cost.toString(), u.estimated]);
  if (row?.ok !== true) throw new Error('AI budget reservation not settled');
  return true;
}

// Only before dispatch, or after an explicit non-billable rejection.
async function release({ requestKey, day = db.todayVN(), actor = settings().actor }) {
  if (!requestKey) throw new Error('Invalid token reservation');
  const row = await db.get('SELECT public.agent_budget_release(?,?,?) AS ok', [day, actor, requestKey]);
  if (row?.ok !== true) throw new Error('AI budget reservation not released');
  return true;
}

module.exports = { reserve, settle, release, usageOf, DAILY_LIMIT, settings };
