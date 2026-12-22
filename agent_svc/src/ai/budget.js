'use strict';
// Central daily AI token budget. PostgreSQL is the ONLY source of truth:
// process-local counters cannot enforce a shared limit across instances.
// Fail-safe: when accounting storage is unavailable, deny the call rather
// than letting an unmetered request through.
const { getPool, todayVN } = require('../db');

const DAILY_LIMIT = () => Math.max(0, Number(process.env.AI_DAILY_TOKEN_BUDGET || 0));
const ACTOR = () => String(process.env.AI_BUDGET_ACTOR || 'agent_svc').slice(0, 80);
const COST_PER_MILLION_MICRO_USD = () => Math.max(0, Number(process.env.AI_COST_MICRO_USD_PER_MILLION || 0));
const ESTIMATED_CHARS_PER_TOKEN = () => Math.max(1, Number(process.env.AI_ESTIMATED_CHARS_PER_TOKEN || 4));

function usageOf(usage, messages, maxTokens) {
  const p = Number(usage?.prompt_tokens);
  const c = Number(usage?.completion_tokens);
  if (Number.isFinite(p) && Number.isFinite(c)) return { input: Math.max(0, p), output: Math.max(0, c), estimated: false };
  // Safe estimate ONLY when the provider does not report usage.
  const chars = Array.isArray(messages) ? messages.reduce((s, m) => s + String(m?.content || '').length, 0) : 0;
  return {
    input: Math.ceil(chars / ESTIMATED_CHARS_PER_TOKEN()),
    output: Math.max(0, Number(maxTokens) || 0),
    estimated: true,
  };
}

/** Reserve budget atomically before a provider request. Returns {ok, used, limit, inserted}. */
async function reserve({ requestKey, model, task, inputTokens = 0, maxTokens = 0 }) {
  const limit = DAILY_LIMIT();
  if (!limit || !requestKey) return { ok: true, unlimited: !limit, used: 0, limit };
  const day = todayVN();
  const p = getPool();
  // One statement: insert-or-update and check the new total in the same row lock.
  // `xmax = 0` = dong vua duoc INSERT (khong phai UPDATE) => caller biet co the
  // xoa khi bi tu choi ma khong xoa mat usage that cua lan goi truoc.
  const r = await p.query(
    `INSERT INTO ai_token_usage_daily(usage_day, actor_key, model, task, request_key, input_tokens, output_tokens, total_tokens, cost_millicents, estimated)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (usage_day, request_key) DO UPDATE SET
       input_tokens=EXCLUDED.input_tokens, output_tokens=EXCLUDED.output_tokens,
       total_tokens=EXCLUDED.total_tokens, cost_millicents=EXCLUDED.cost_millicents,
       estimated=EXCLUDED.estimated
     RETURNING total_tokens, (xmax = 0) AS inserted`,
    [day, ACTOR(), String(model || 'unknown').slice(0, 120), String(task || 'reasoning').slice(0, 60),
      String(requestKey).slice(0, 200), Math.max(0, Number(inputTokens) || 0), Math.max(0, Number(maxTokens) || 0),
      Math.max(0, (Number(inputTokens) || 0) + (Number(maxTokens) || 0)), 0, false]
  );
  const used = Number(r.rows[0]?.total_tokens || 0);
  const inserted = r.rows[0]?.inserted === true;
  return { ok: used <= limit, used, limit, inserted };
}

/** Record actual usage after the call, correcting the reservation estimate. */
async function settle({ requestKey, model, task, usage, messages, maxTokens }) {
  if (!requestKey) return false;
  const day = todayVN();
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
async function release({ requestKey }) {
  if (!requestKey) return false;
  const r = await getPool().query(
    'DELETE FROM ai_token_usage_daily WHERE usage_day=$1 AND actor_key=$2 AND request_key=$3',
    [todayVN(), ACTOR(), String(requestKey).slice(0, 200)]
  );
  return Number(r?.rowCount || 0) > 0;
}

module.exports = { reserve, settle, release, usageOf, DAILY_LIMIT };
