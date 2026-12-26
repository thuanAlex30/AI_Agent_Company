'use strict';
// Central daily AI token budget. PostgreSQL is the ONLY source of truth:
// process-local counters cannot enforce a shared limit across instances.
// Fail-safe: when accounting storage is unavailable, deny the call rather
// than letting an unmetered request through.
const db = require('../db');
const { getPool, todayVN } = db;

const DAILY_LIMIT = () => Number(process.env.AI_DAILY_TOKEN_BUDGET || 0);
const ACTOR = () => String(process.env.AI_BUDGET_ACTOR || 'agent_svc').slice(0, 80);
const COST_PER_MILLION_MICRO_USD = () => Math.max(0, Number(process.env.AI_COST_MICRO_USD_PER_MILLION || 0));
const ESTIMATED_CHARS_PER_TOKEN = () => Math.max(1, Number(process.env.AI_ESTIMATED_CHARS_PER_TOKEN || 4));

function usageOf(usage, messages, maxTokens) {
  const p = usage?.prompt_tokens;
  const c = usage?.completion_tokens;
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  if (valid(p) && valid(c)) return { input: p, output: c, estimated: false };
  // Safe estimate ONLY when the provider does not report usage.
  const chars = Array.isArray(messages) ? messages.reduce((s, m) => s + String(m?.content || '').length, 0) : 0;
  return {
    input: valid(p) ? p : Math.ceil(chars / ESTIMATED_CHARS_PER_TOKEN()),
    output: valid(c) ? c : Math.max(0, Number(maxTokens) || 0),
    estimated: true,
  };
}

/** Reserve budget atomically before a provider request. Returns {ok, used, limit, inserted}. */
async function reserve({ requestKey, model, task, inputTokens = 0, maxTokens = 0 }) {
  const limit = DAILY_LIMIT();
  const day = todayVN();
  if (!Number.isSafeInteger(limit) || limit < 0 || !requestKey) throw new Error('Invalid AI budget configuration');
  if (!limit) return { ok: true, unlimited: true, day, used: 0, limit };
  const actor = ACTOR();
  const total = inputTokens + maxTokens;
  if (![inputTokens, maxTokens, total].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Invalid token reservation');
  }
  return db.tx(async (conn) => {
    // Serialize admission per actor/day across workers. Read the sum after acquiring
    // the lock so READ COMMITTED sees the previous worker's committed reservation.
    await conn.query('SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))', ['ai-budget:' + actor, day]);
    const row = await conn.get(
      'SELECT COALESCE(SUM(total_tokens),0) AS used FROM ai_token_usage_daily WHERE usage_day=? AND actor_key=?',
      [day, actor]
    );
    const used = Number(row.used);
    if (!Number.isSafeInteger(used) || used + total > limit) return { ok: false, used, limit, day };
    await conn.query(
      'INSERT INTO ai_token_usage_daily(usage_day, actor_key, model, task, request_key, input_tokens, output_tokens, total_tokens, estimated) VALUES (?,?,?,?,?,?,?,?,TRUE)',
      [day, actor, String(model).slice(0,120), String(task).slice(0,60), requestKey, inputTokens, maxTokens, total]
    );
    return { ok: true, used: used + total, limit, inserted: true, day };
  });
}

/** Record actual usage after the call, correcting the reservation estimate. */
async function settle({ requestKey, model, task, usage, messages, maxTokens, day = todayVN() }) {
  if (!requestKey) return false;
  const u = usageOf(usage, messages, maxTokens);
  const costMicro = Math.ceil(((u.input + u.output) * COST_PER_MILLION_MICRO_USD()) / 1e6);
  const r = await getPool().query(
    `INSERT INTO ai_token_usage_daily(usage_day, actor_key, model, task, request_key, input_tokens, output_tokens, total_tokens, cost_millicents, estimated)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (usage_day, request_key) DO UPDATE SET
       input_tokens=EXCLUDED.input_tokens, output_tokens=EXCLUDED.output_tokens,
       total_tokens=EXCLUDED.total_tokens, cost_millicents=EXCLUDED.cost_millicents,
       estimated=EXCLUDED.estimated`,
    [day, ACTOR(), String(model || 'unknown').slice(0, 120), String(task || 'reasoning').slice(0, 60),
      String(requestKey).slice(0, 200), u.input, u.output, u.input + u.output, costMicro, u.estimated]
  );
  return Number(r?.rowCount || 0) > 0;
}

/** Release a failed/cancelled reservation so it does not consume the daily cap. */
async function release({ requestKey, day = todayVN() }) {
  if (!requestKey) return false;
  const r = await getPool().query(
    'DELETE FROM ai_token_usage_daily WHERE usage_day=$1 AND actor_key=$2 AND request_key=$3',
    [day, ACTOR(), String(requestKey).slice(0, 200)]
  );
  return Number(r?.rowCount || 0) > 0;
}

module.exports = { reserve, settle, release, usageOf, DAILY_LIMIT };
