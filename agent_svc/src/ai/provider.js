// provider.js — DIEM VAO DUY NHAT de goi LLM trong Agent service.
//
// Provider: OpenRouter (API tuong thich OpenAI Chat Completions) voi model
// `google/gemma-4-26b-a4b-it:free`. KHONG dung SDK `openai`: chi `fetch` cua
// Node, de khong con phu thuoc OpenAI o bat ky tang nao.
//
// File nay gom: 1 client (khong state ngoai), model routing theo TAC VU,
// timeout + huy request, retry co gioi hạn + exponential backoff (ton trong
// Retry-After), phan loai loi, correlation id, do usage/latency, structured
// logging, circuit breaker, gioi han dong thoi, dedupe request dang bay, va
// cache ket qua cho phan tich lap lai duoc.
//
// KHONG: khong log prompt/cau tra loi/API key. Chi log task, model, so token,
// latency va ma loi.
//
// Embedding KHONG di qua LLM: xem ./embeddings.js (model rieng, chay local
// hoac qua dich vu embedding tuong thich OpenAI).

'use strict';

const crypto = require('crypto');
const { setTimeout: delay } = require('node:timers/promises');
const logger = require('../logger');
const budget = require('./budget');
const embeddings = require('./embeddings');

// ---------------------------------------------------------------------------
// Cau hinh (tat ca tu environment, khong hardcode model cho toan bo he thong)
// ---------------------------------------------------------------------------
const DEFAULT_MODEL = 'google/gemma-4-26b-a4b-it:free';
const BASE_URL = () => String(process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
const API_KEY = () => String(process.env.OPENROUTER_API_KEY || '').trim();

const REASONING_MODEL = () => process.env.OPENROUTER_MODEL || DEFAULT_MODEL;
const PLAN_MODEL = () => process.env.OPENROUTER_MODEL_PLAN || REASONING_MODEL();
const SUMMARY_MODEL = () => process.env.OPENROUTER_MODEL_SUMMARY || REASONING_MODEL();
const INTELLIGENCE_MODEL = () => process.env.OPENROUTER_MODEL_INTELLIGENCE || REASONING_MODEL();

const TIMEOUT_MS = () => Math.max(1000, bounded(process.env.OPENROUTER_TIMEOUT_MS, 30000, 3600000));
const MAX_ATTEMPTS = () => 1 + Math.min(8, Math.max(0, Math.trunc(Number(process.env.OPENROUTER_MAX_RETRIES ?? 2)) || 0));
const BASE_DELAY_MS = () => Math.max(0, Number(process.env.OPENROUTER_RETRY_BASE_MS || 500));
const MAX_DELAY_MS = () => Math.max(0, Number(process.env.OPENROUTER_RETRY_MAX_MS || 8000));
const bounded = (value, fallback, max) => Math.min(max, Math.max(1, Math.trunc(Number(value)) || fallback));
const MAX_INPUT_CHARS = () => bounded(process.env.OPENROUTER_MAX_INPUT_CHARS, 24000, 1000000);
const MAX_RESPONSE_BYTES = () => bounded(process.env.OPENROUTER_MAX_RESPONSE_BYTES, 1048576, 16777216);
const validTokenLimit = n => Number.isSafeInteger(n) && n > 0 && n <= 1048576;
const MAX_QUEUE = () => Math.min(4096, Math.max(0, Math.trunc(Number(process.env.OPENROUTER_MAX_QUEUE ?? 64)) || 0));
const QUEUE_TIMEOUT_MS = () => bounded(process.env.OPENROUTER_QUEUE_TIMEOUT_MS, 10000, 3600000);
const STREAM_IDLE_MS = () => bounded(process.env.OPENROUTER_STREAM_IDLE_MS, 15000, 3600000);
const MAX_CONCURRENT = () => Math.min(128, Math.max(1, Math.trunc(Number(process.env.OPENROUTER_MAX_CONCURRENT || process.env.OPENROUTER_MAX_CONCURRENCY)) || 4));
const CIRCUIT_THRESHOLD = () => bounded(process.env.AI_CIRCUIT_FAIL_THRESHOLD, 5, 1000);
const CIRCUIT_RESET_MS = () => Math.max(1000, bounded(process.env.AI_CIRCUIT_RESET_MS, 60000, 86400000));
const CACHE_TTL_MS = () => Math.max(0, Number(process.env.AI_CACHE_TTL_MS || 0));

/**
 * Model theo TAC VU. Tac vu don gian (phan loai/tom tat ngan) khong nen dung
 * model dat nhat. Tat ca deu doi duoc bang env.
 */
const TASK_MODEL = {
  reasoning: REASONING_MODEL,
  planning: PLAN_MODEL,
  summary: SUMMARY_MODEL,
  cskh: SUMMARY_MODEL,
  public_chat: SUMMARY_MODEL,
  analysis: REASONING_MODEL,
  intelligence: INTELLIGENCE_MODEL,
};

/**
 * Token budget theo TAC VU: cau tra loi CSKH ngan, reasoning phong ban vua,
 * intelligence doanh nghiep dai nhat. Goi y (khong bat buoc) khi caller khong
 * truyen maxTokens.
 */
const TASK_BUDGET = Object.freeze({
  cskh: 250,
  public_chat: 250,
  summary: 300,
  reasoning: 400,
  analysis: 400,
  planning: 500,
  intelligence: 900,
});

function modelFor(task) {
  const f = Object.hasOwn(TASK_MODEL, task) ? TASK_MODEL[task] : TASK_MODEL.reasoning;
  return f();
}

function budgetFor(task) {
  return Object.hasOwn(TASK_BUDGET, task) ? TASK_BUDGET[task] : TASK_BUDGET.reasoning;
}

// ---------------------------------------------------------------------------
// fetch: mac dinh la fetch cua Node; test thay duoc bang _setFetch (khong mock
// module, khong goi mang).
// ---------------------------------------------------------------------------
let fetchImpl = (...args) => globalThis.fetch(...args);
function _setFetch(fn) { fetchImpl = typeof fn === 'function' ? fn : (...args) => globalThis.fetch(...args); }

// ---------------------------------------------------------------------------
// Correlation id: gan cho ca luong (chat -> rag -> reasoning) de log noi duoc
// voi nhau ma khong can truyen tham so qua moi ham.
// ---------------------------------------------------------------------------
const { AsyncLocalStorage } = require('async_hooks');
const corrStore = new AsyncLocalStorage();

/** Chay fn trong 1 correlation id (tao moi neu chua co). */
function withCorrelation(id, fn) {
  const cid = id || corrStore.getStore() || crypto.randomBytes(6).toString('hex');
  return corrStore.run(cid, fn);
}
function correlationId() { return corrStore.getStore() || null; }

// ---------------------------------------------------------------------------
// Phan loai loi: quyet dinh retry hay khong, va bao cao ra sao.
// ---------------------------------------------------------------------------
function classifyError(e) {
  const status = Number(e && e.status) || 0;
  const code = String((e && e.code) || '');
  const name = String((e && e.name) || '');
  if (status === 401 || status === 403 || code === 'invalid_api_key') return 'auth';
  if (status === 402 || code === 'insufficient_quota') return 'quota';
  if (['model_not_found', 'invalid_model'].includes(code)) return 'invalid_model';
  if (code === 'context_length_exceeded') return 'context_overflow';
  if (code === 'invalid_tool_arguments') return 'invalid_tool_arguments';
  if (status === 429) return 'rate_limit';
  if (status === 408 || name === 'TimeoutError') return 'timeout';
  if (['BAD_JSON', 'STREAM_ERROR', 'RESPONSE_TOO_LARGE'].includes(code)) return 'invalid_response';
  if (code === 'STREAM_TRUNCATED') return 'truncated';
  if (code === 'STREAM_IDLE') return 'stream_idle';
  if (code === 'ABORT_ERR' || name === 'AbortError') return 'cancelled';
  if (status === 400 || status === 404 || status === 422) return 'invalid_request';
  if (status >= 500) return 'server';
  if (code === 'ETIMEDOUT' || /timeout|timed out/i.test(String(e && e.message || ''))) return 'timeout';
  if (['ECONNRESET', 'ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'EPIPE'].includes(code) || /fetch failed/i.test(String(e && e.message || ''))) return 'network';
  return 'unknown';
}

// Loi tam thoi moi retry. `auth`, `quota` va `invalid_request` retry chi ton them thoi gian.
const RETRYABLE = new Set(['rate_limit', 'server', 'timeout', 'network']);
const CIRCUIT_COUNTED = new Set([...RETRYABLE, 'unknown', 'invalid_response', 'stream_idle', 'truncated', 'invalid_model']);

function backoffMs(attempt, retryAfterMs = null) {
  if (retryAfterMs != null && retryAfterMs > 0) return Math.min(MAX_DELAY_MS(), retryAfterMs);
  const exp = Math.min(MAX_DELAY_MS(), BASE_DELAY_MS() * (2 ** (attempt - 1)));
  // Jitter de nhieu worker khong retry cung mot nhip.
  return Math.round(exp * (0.5 + Math.random() * 0.5));
}

function requestDeadline(timeoutMs, signal) {
  const timeout = AbortSignal.timeout(Math.max(1, Math.min(3600000, Math.trunc(timeoutMs) || 30000)));
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// Do not expose an upstream error payload or arbitrary fields in metrics.
function tokenUsage(raw) {
  if (!raw) return null;
  const valid = (n) => Number.isSafeInteger(n) && n >= 0;
  const p = raw.prompt_tokens, c = raw.completion_tokens;
  const usage = {};
  if (valid(p)) usage.prompt_tokens = p;
  if (valid(c)) usage.completion_tokens = c;
  if (valid(p) && valid(c)) usage.total_tokens = p + c;
  else if (valid(raw.total_tokens)) usage.total_tokens = raw.total_tokens;
  return usage;
}

// ---------------------------------------------------------------------------
// Circuit breaker (provider la FREE endpoint: co the 429/chet hang loat).
//   closed -> (du loi) open -> (het cooldown) half_open (DUNG 1 lan thu) -> closed
// ---------------------------------------------------------------------------
// Model names come from the configured task routes only. Replace the object
// for a probe so completions admitted before the outage cannot settle it.
const circuits = new Map();
function admitModel(model) {
  let circuit = circuits.get(model);
  if (!circuit) {
    circuit = { state: 'closed', fails: 0, openedAt: 0 };
    circuits.set(model, circuit);
  }
  if (circuit.state === 'closed') return circuit;
  if (circuit.state !== 'open' || Date.now() - circuit.openedAt < CIRCUIT_RESET_MS()) return null;
  const probe = { ...circuit, state: 'half_open' };
  circuits.set(model, probe);
  return probe;
}
function circuitSuccess(circuit) {
  if (circuit.state === 'open') return;
  circuit.state = 'closed'; circuit.fails = 0; circuit.openedAt = 0;
}
function circuitFailure(circuit, kind) {
  if (circuit.state === 'open' || (circuit.state !== 'half_open' && !CIRCUIT_COUNTED.has(kind))) return;
  circuit.fails += 1;
  if (circuit.state === 'half_open' || circuit.fails >= CIRCUIT_THRESHOLD()) {
    circuit.state = 'open'; circuit.openedAt = Date.now();
  }
}

// ---------------------------------------------------------------------------
// Gioi han dong thoi (bounded concurrency) + hang doi backpressure.
// Slot duoc CHUYEN TIEP: release dua slot cho waiter, khong ha roi tang lai.
// ---------------------------------------------------------------------------
let active = 0;
const waiters = [];
async function acquire(signal, caller) {
  if (signal.aborted) return caller?.aborted ? 'cancelled' : 'timeout';
  if (active < MAX_CONCURRENT()) { active++; return null; }
  if (waiters.length >= MAX_QUEUE()) return 'queue_full';
  return new Promise((resolve) => {
    const take = (error = null) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      resolve(error);
    };
    const cancel = () => {
      const index = waiters.indexOf(take);
      if (index !== -1) waiters.splice(index, 1);
      take(caller?.aborted ? 'cancelled' : 'queue_timeout');
    };
    const timer = setTimeout(cancel, QUEUE_TIMEOUT_MS());
    signal.addEventListener('abort', cancel, { once: true });
    waiters.push(take);
  });
}
function release() {
  const next = waiters.shift();
  if (next) next(); else active = Math.max(0, active - 1);
}

// ---------------------------------------------------------------------------
// Dedupe request dang bay + cache ket qua (chi khi bat AI_CACHE_TTL_MS).
// Nhieu agent chay cung luc co the hoi cung mot cau: chi goi provider 1 lan.
// ---------------------------------------------------------------------------
const inflight = new Map();
const resultCache = new Map();
let cacheSeq = 0;

function requestKey(req) {
  return crypto.createHash('sha1')
    .update(JSON.stringify([req.model, req.messages, req.max_tokens, req.temperature, req.json || false]))
    .digest('hex');
}
function cacheGet(key) {
  const hit = resultCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) { resultCache.delete(key); return null; }
  return hit.value;
}
function cacheSet(key, value, ttl) {
  if (!(ttl > 0)) return;
  // Gioi han 200 muc: tranh giu prompt cua khach hang mai mai trong RAM.
  if (resultCache.size >= 200) {
    const [oldest] = resultCache.keys();
    if (oldest) resultCache.delete(oldest);
  }
  cacheSeq += 1;
  resultCache.set(key, { value, expiresAt: Date.now() + ttl, seq: cacheSeq });
}
function pruneCache() {
  const now = Date.now();
  for (const [k, v] of resultCache) if (v.expiresAt <= now) resultCache.delete(k);
}
void pruneCache; // giu utility cho test/ops; eslint khong bao unused

// ---------------------------------------------------------------------------
// Do luong (moi process): so lan goi, loi theo loai, token, latency.
// ---------------------------------------------------------------------------
function emptyStats() {
  return { calls: 0, ok: 0, failed: 0, retries: 0, deduped: 0, cached: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, latency_ms_sum: 0, by_task: {}, by_error: {} };
}
let stats = emptyStats();
function bumpTask(task) {
  if (!Object.hasOwn(TASK_MODEL, task)) task = 'other';
  if (!stats.by_task[task]) stats.by_task[task] = emptyStats();
  return stats.by_task[task];
}
function record({ task, model, usage, latencyMs, errorKind, retries, deduped, cached }) {
  if (deduped) { stats.deduped++; return; }
  if (cached) { stats.cached++; return; }
  stats.calls++;
  stats.latency_ms_sum += latencyMs;
  stats.retries += retries || 0;
  const t = bumpTask(task);
  t.calls++; t.latency_ms_sum += latencyMs; t.retries += retries || 0;
  if (usage) {
    for (const k of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
      stats[k] += Number(usage[k] || 0);
      t[k] += Number(usage[k] || 0);
    }
  }
  if (errorKind) {
    stats.failed++; t.failed++;
    stats.by_error[errorKind] = (stats.by_error[errorKind] || 0) + 1;
    t.by_error[errorKind] = (t.by_error[errorKind] || 0) + 1;
  } else { stats.ok++; t.ok++; }
  // 1 dong log co cau truc cho moi lan goi (khong co noi dung prompt).
  logger.info('ai call', {
    task, model, ok: !errorKind, error: errorKind || undefined,
    prompt_tokens: usage?.prompt_tokens, completion_tokens: usage?.completion_tokens,
    latency_ms: latencyMs, retries: retries || undefined, corr: correlationId() || undefined,
  });
}

/** Thong ke da do trong process nay (khong chua du lieu nhay cam). */
function getMetrics() { return JSON.parse(JSON.stringify(stats)); }
function resetMetrics() { stats = emptyStats(); }

/** Xoa cache/client state (test, hoac sau khi doi key/model). */
function _reset() {
  resetMetrics();
  circuits.clear();
  inflight.clear(); resultCache.clear(); active = 0; waiters.length = 0;
}

// ---------------------------------------------------------------------------
// Cat bot input qua dai: khong gui toan bo lich su hoi thoai / database.
// ---------------------------------------------------------------------------
function clampInput(messages) {
  if (!Array.isArray(messages) || messages.length > 512 || messages.some((m) =>
    !['system', 'user', 'assistant'].includes(m?.role) || typeof m.content !== 'string')) {
    throw Object.assign(new Error('Invalid provider messages'), { code: 'INVALID_INPUT' });
  }
  messages = messages.map(({ role, content }) => ({ role, content }));
  const max = MAX_INPUT_CHARS();
  let total = 0;
  const out = [];
  // Giu system message dau tien, uu tien cac message MOI NHAT.
  const sys = messages.filter((m) => m.role === 'system');
  const rest = messages.filter((m) => m.role !== 'system');
  for (const m of sys) { out.push(m); total += String(m.content || '').length; }
  const kept = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const len = String(rest[i].content || '').length;
    if (total + len > max) break;
    kept.unshift(rest[i]); total += len;
  }
  if (total > max || (rest.length && !kept.length)) {
    throw Object.assign(new Error('Provider input too large'), { code: 'INVALID_INPUT' });
  }
  if (kept.length < rest.length) {
    const content = `[da luoc ${rest.length - kept.length} message cu de tiet kiem token]`;
    while (kept.length > 1 && total + content.length > max) total -= kept.shift().content.length;
    if (total + content.length <= max) out.push({ role: 'system', content: `[da luoc ${rest.length - kept.length} message cu de tiet kiem token]` });
  }
  return out.concat(kept);
}

// ---------------------------------------------------------------------------
// 1 lan goi HTTP that: timeout + huy + parse.
// ---------------------------------------------------------------------------
function retryAfterMs(res) {
  const v = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n * 1000;
  const d = Date.parse(v);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : null;
}

async function* boundedBody(body, signal) {
  let bytes = 0;
  const limit = MAX_RESPONSE_BYTES();
  for await (const chunk of body) {
    signal.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > limit) throw Object.assign(new Error('Provider response too large'), { code: 'RESPONSE_TOO_LARGE' });
    yield chunk;
  }
}

async function responseText(res, signal) {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES()) throw Object.assign(new Error('Provider response too large'), { code: 'RESPONSE_TOO_LARGE' });
    return text;
  }
  const chunks = [];
  for await (const chunk of boundedBody(res.body, signal)) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function providerError(res, text) {
  let code;
  try {
    const { error } = JSON.parse(text);
    code = [error?.code, error?.type].find((value) => ['invalid_api_key', 'insufficient_quota',
      'model_not_found', 'invalid_model', 'context_length_exceeded', 'invalid_tool_arguments'].includes(value));
  } catch { /* Keep only the HTTP status. */ }
  return Object.assign(new Error(`provider HTTP ${res.status}`), {
    status: res.status, code: code || String(res.status), retryAfter: retryAfterMs(res),
  });
}

async function postJson(path, body, { timeoutMs, signal, ledger } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => ctrl.abort(signal.reason || new Error('aborted'));
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); throw Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }); }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY()}`,
    };
    // OpenRouter khuyen nghi gui 2 header nay (chi la nhan dien ung dung, khong phai secret).
    if (process.env.OPENROUTER_SITE_URL) headers['HTTP-Referer'] = process.env.OPENROUTER_SITE_URL;
    if (process.env.OPENROUTER_APP_NAME) headers['X-Title'] = process.env.OPENROUTER_APP_NAME;
    // Until a rejection is received, transport loss leaves usage unknown.
    ledger.billable = true;
    const res = await fetchImpl(BASE_URL() + path, {
      method: 'POST', redirect: 'error', headers, body: JSON.stringify(body), signal: ctrl.signal,
    });
    ledger.billable = res.ok;
    const text = await responseText(res, ctrl.signal);
    ctrl.signal.throwIfAborted();
    if (!res.ok) throw providerError(res, text);
    try { return JSON.parse(text); } catch (e) {
      throw Object.assign(new Error('provider tra ve khong phai JSON'), { code: 'BAD_JSON' });
    }
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// ---------------------------------------------------------------------------
// chat(): retry/backoff, do luong, circuit, semaphore, dedupe, fallback mem.
// ---------------------------------------------------------------------------
/**
 * Goi chat completion. KHONG BAO GIO nem loi ra ngoai: tra {ok:false, error}.
 *
 * @param {{task?:string, messages:Array, maxTokens?:number, temperature?:number,
 *          json?:boolean, responseSchema?:{parse:(s:string)=>any},
 *          timeoutMs?:number, signal?:AbortSignal, cacheTtlMs?:number}} opts
 * @returns {Promise<{ok:boolean, data?:any, text?:string, model?:string,
 *                    usage?:object, latencyMs:number, error?:{kind:string,code?:string}, retries:number}>}
 */
async function chat(opts = {}) {
  const { task = 'reasoning', messages, maxTokens = budgetFor(task), temperature = 0, json = false, responseSchema = null, timeoutMs = TIMEOUT_MS(), signal = null, cacheTtlMs = CACHE_TTL_MS() } = opts;
  if (!validTokenLimit(maxTokens)) return { ok:false, latencyMs:0, retries:0, error:{ kind:'invalid_request' } };

  if (!API_KEY()) return { ok: false, latencyMs: 0, retries: 0, error: { kind: 'not_configured' } };

  const model = modelFor(task);
  let input;
  try { input = clampInput(messages || []); }
  catch { return { ok: false, latencyMs: 0, retries: 0, error: { kind: 'invalid_request' } }; }
  const req = { model, messages: input, max_tokens: maxTokens, temperature };
  if (json) req.json = true;
  if (signal?.aborted) return { ok: false, latencyMs: 0, retries: 0, error: { kind: 'cancelled' } };
  // Cancellation and schema validation belong to one caller only.
  const key = signal || responseSchema ? crypto.randomUUID() : task + ':' + timeoutMs + ':' + requestKey(req);
  const ledger = { requestKey: crypto.randomUUID(), model, task, messages: input, maxTokens };

  const cachedValue = cacheGet(key);
  if (cachedValue) {
    record({ task, model, usage: null, latencyMs: 0, cached: true });
    return { ...cachedValue, cached: true };
  }
  const flying = inflight.get(key);
  if (flying) {
    const shared = await flying;
    record({ task, model, usage: null, latencyMs: 0, deduped: true });
    return { ...shared, deduped: true };
  }

  // H.1: daily budget that truoc khi goi provider. Ledger la PostgreSQL (dung
  // chung moi instance). Storage hong => tu choi (fail-safe), khong goi free.
  //
  // QUAN TRONG: promise duoc tao va dang ky vao `inflight` NGAY (khong await o
  // giua), nen 2 caller cung prompt van chi goi provider 1 lan (pv16). Moi thu
  // ben trong (reserve -> goi -> settle) chay 1 lan cho ca nhom dedupe.
  const p = (async () => {
    const started = Date.now();
    const deadline = requestDeadline(timeoutMs, signal);
    const rejected = await acquire(deadline, signal);
    if (rejected) {
      const latencyMs = Date.now() - started;
      record({ task, model, latencyMs, errorKind: rejected });
      return { ok: false, latencyMs, retries: 0, error: { kind: rejected } };
    }
    try {
      let reserved = null;
      try {
        reserved = await budget.reserve({ ...ledger, inputTokens: budget.usageOf(null, input, maxTokens).input });
        ledger.day = reserved.day;
        if (!reserved.ok) {
          record({ task, model, usage: null, latencyMs: 0, errorKind: 'budget_exceeded' });
          return { ok: false, latencyMs: 0, retries: 0, error: { kind: 'budget_exceeded', used: reserved.used, limit: reserved.limit } };
        }
      } catch (e) {
        record({ task, model, usage: null, latencyMs: 0, errorKind: 'budget_unavailable' });
        return { ok: false, latencyMs: 0, retries: 0, error: { kind: 'budget_unavailable', code: String((e && e.code) || 'ERR') } };
      }

      const out = await doChat({ task, model, req, responseSchema, timeoutMs, signal: deadline, caller: signal, ledger });
      if (out.ok && !signal && !responseSchema) cacheSet(key, out, cacheTtlMs);
      // Actual usage (hoac estimate an toan) luon duoc ghi lai de cap dung
      // tong thuc te, khong phai tong gia dinh luc reserve.
      try {
        if (ledger.billable) await budget.settle({ ...ledger, usage: out.usage });
        else if (reserved.inserted) await budget.release(ledger);
      } catch (e) {
        logger.warn('budget settle fail', { task });
      }
      return out;
    } finally { release(); }
  })();
  inflight.set(key, p);
  try {
    return await p;
  } finally {
    inflight.delete(key);
  }
}

async function doChat({ task, model, req, responseSchema, timeoutMs, signal, caller, ledger }) {
  const t0 = Date.now();
  const circuit = admitModel(model);
  if (!circuit) {
    record({ task, model, usage: null, latencyMs: 0, errorKind: 'circuit_open' });
    return { ok: false, latencyMs: 0, retries: 0, error: { kind: 'circuit_open', code: circuits.get(model).state } };
  }
  let attempt = 0;
  let lastKind = 'unknown';
  let lastCode;
  while (attempt < MAX_ATTEMPTS()) {
    attempt++;
    try {
      const body = { model, messages: req.messages, temperature: req.temperature, max_tokens: req.max_tokens };
      if (req.json) body.response_format = { type: 'json_object' };
      const r = await postJson('/chat/completions', body, { timeoutMs, signal, ledger });
      const text = r?.choices?.[0]?.message?.content;
      const usage = tokenUsage(r?.usage);
      const latencyMs = Date.now() - t0;
      let data = text;
      try {
        const choice = r?.choices?.[0];
        if (r?.error || typeof text !== 'string' || !text.trim() || choice.message.tool_calls || choice.message.function_call
            || (choice.finish_reason != null && choice.finish_reason !== 'stop')) throw new Error();
        if (responseSchema) data = responseSchema.parse(text);
        else if (req.json) JSON.parse(text);
      } catch {
        circuitFailure(circuit, 'invalid_response');
        record({ task, model, usage, latencyMs, errorKind: 'invalid_response', retries: attempt - 1 });
        return { ok: false, billable: true, usage, latencyMs, retries: attempt - 1, error: { kind: 'invalid_response' } };
      }
      circuitSuccess(circuit);
      record({ task, model, usage, latencyMs, retries: attempt - 1 });
      return { ok: true, data, text, model: r?.model || model, usage, latencyMs, retries: attempt - 1 };
    } catch (e) {
      if (signal?.aborted) {
        lastKind = caller?.aborted ? 'cancelled' : 'timeout';
        circuitFailure(circuit, lastKind);
        break;
      }
      lastKind = classifyError(e);
      lastCode = String((e && e.code) || (e && e.status) || '');
      circuitFailure(circuit, lastKind);
      const retryable = !ledger.billable && circuit.state === 'closed' && RETRYABLE.has(lastKind) && attempt < MAX_ATTEMPTS();
      if (!retryable) break;
      // Longer Retry-After values cannot be honored inside this budget.
      if (e?.retryAfter > MAX_DELAY_MS()) break;
      try { await delay(backoffMs(attempt, e?.retryAfter), undefined, { signal }); }
      catch { lastKind = caller?.aborted ? 'cancelled' : 'timeout'; break; }
      if (circuit.state !== 'closed') break;
    }
  }
  const latencyMs = Date.now() - t0;
  record({ task, model, usage: null, latencyMs, errorKind: lastKind, retries: attempt - 1 });
  return { ok: false, latencyMs, retries: attempt - 1, error: { kind: lastKind, code: lastCode } };
}

/**
 * Chat dang stream (SSE cua OpenRouter). Tra async generator tung doan text.
 * Caller phai bao guardrail truoc khi hien thi cho nguoi dung cuoi.
 *
 * Khong retry giua stream (da gui mot phan cho nguoi dung). Circuit chi duoc
 * tinh la THANH CONG khi stream ket thuc hop le: loi/timeout/ngat giua chung
 * deu duoc ghi nhan la that bai, va slot dong thoi luon duoc tra lai.
 */
async function* streamChat(opts = {}) {
  if (!API_KEY()) throw Object.assign(new Error('provider chua cau hinh'), { code: 'NOT_CONFIGURED' });
  if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'ABORT_ERR' });
  const task = opts.task || 'cskh';
  const messages = clampInput(opts.messages || []);
  const maxTokens = opts.maxTokens ?? budgetFor(task);
  if (!validTokenLimit(maxTokens)) throw Object.assign(new Error('Invalid token budget'), { code:'INVALID_REQUEST' });
  const ledger = { requestKey: crypto.randomUUID(), model: modelFor(task), task, messages, maxTokens };
  const deadline = requestDeadline(opts.timeoutMs ?? TIMEOUT_MS(), opts.signal);
  const started = Date.now();
  const rejected = await acquire(deadline, opts.signal);
  if (rejected) {
    record({ task, model: ledger.model, latencyMs: Date.now() - started, errorKind: rejected });
    throw Object.assign(new Error(rejected), { code: rejected === 'cancelled' ? 'ABORT_ERR' : rejected.toUpperCase() });
  }
  try {
    let reservation;
    try {
      reservation = await budget.reserve({ ...ledger, inputTokens: budget.usageOf(null, messages, maxTokens).input });
    } catch {
      throw Object.assign(new Error('AI budget unavailable'), { code: 'BUDGET_UNAVAILABLE' });
    }
    if (!reservation.ok) throw Object.assign(new Error('AI budget exceeded'), { code: 'BUDGET_EXCEEDED' });
    ledger.day = reservation.day;
    try {
      deadline.throwIfAborted();
      yield* streamReserved({ ...opts, task, maxTokens, deadline }, ledger);
    } finally {
      try {
        if (ledger.billable) await budget.settle(ledger);
        else if (reservation.inserted) await budget.release(ledger);
      } catch {
        logger.warn('stream budget settle fail', { task });
      }
    }
  } finally { release(); }
}

async function* streamPayloads(body, signal) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of boundedBody(body, signal)) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    if (buffer.length > 1048576) throw Object.assign(new Error('SSE frame too large'), { code: 'BAD_JSON' });
    for (const raw of lines) {
      const line = raw.trim();
      if (line.startsWith('data:') && line.slice(5).trim()) yield line.slice(5).trim();
    }
  }
  const line = (buffer + decoder.decode()).trim();
  if (line.startsWith('data:') && line.slice(5).trim()) yield line.slice(5).trim();
}

async function* streamReserved(opts, ledger) {
  const { task, maxTokens, temperature = 0, deadline, signal = null } = opts;
  if (!API_KEY()) throw Object.assign(new Error('provider chua cau hinh'), { code: 'NOT_CONFIGURED' });
  const model = modelFor(task);
  const input = ledger.messages;
  const t0 = Date.now();
  const ctrl = new AbortController();
  const streamSignal = AbortSignal.any([deadline, ctrl.signal]);
  const circuit = admitModel(model);
  if (!circuit) {
    record({ task, model, latencyMs: Date.now() - t0, errorKind: 'circuit_open' });
    throw Object.assign(new Error('provider tam ngung (circuit open)'), { code: 'CIRCUIT_OPEN' });
  }
  let usage = null;
  let finished = false;
  let errorKind = null;
  let idleTimer;
  let terminal = false;
  try {
    let res;
    try {
      ledger.billable = true;
      res = await fetchImpl(BASE_URL() + '/chat/completions', {
        method: 'POST', redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY()}`,
          ...(process.env.OPENROUTER_SITE_URL ? { 'HTTP-Referer': process.env.OPENROUTER_SITE_URL } : {}),
          ...(process.env.OPENROUTER_APP_NAME ? { 'X-Title': process.env.OPENROUTER_APP_NAME } : {}),
        },
        body: JSON.stringify({ model, messages: input, temperature, max_tokens: maxTokens, stream: true, stream_options: { include_usage: true } }),
        signal: streamSignal,
      });
    } catch (e) {
      errorKind = signal?.aborted ? 'cancelled' : classifyError(e);
      if (errorKind !== 'cancelled' || circuit.state === 'half_open') circuitFailure(circuit, errorKind);
      throw e;
    }
    ledger.billable = res.ok;
    if (!res.ok || !res.body) {
      await res.body?.cancel?.().catch(() => {});
      const e = new Error(`provider HTTP ${res.status}`);
      e.status = res.status;
      e.retryAfter = retryAfterMs(res);
      errorKind = classifyError(e);
      circuitFailure(circuit, errorKind);
      throw e;
    }
    try {
      idleTimer = setTimeout(() => ctrl.abort(Object.assign(new Error('Provider stream idle'), { code: 'STREAM_IDLE' })), STREAM_IDLE_MS());
      for await (const payload of streamPayloads(res.body, streamSignal)) {
        streamSignal.throwIfAborted();
        idleTimer.refresh();
        if (payload === '[DONE]') { finished = true; return; }
        let frame;
        try { frame = JSON.parse(payload); }
        catch { throw Object.assign(new Error('Invalid SSE JSON'), { code: 'BAD_JSON' }); }
        const choice = frame?.choices?.[0];
        if (frame?.error || (!choice && !frame?.usage) || (choice && terminal) ||
            (choice?.finish_reason != null && choice.finish_reason !== 'stop')) {
          throw Object.assign(new Error('Provider stream error'), { code: 'STREAM_ERROR' });
        }
        if (choice?.finish_reason === 'stop') terminal = true;
        if (frame?.usage) usage = tokenUsage(frame.usage);
        const content = frame?.choices?.[0]?.delta?.content;
        if (content != null && typeof content !== 'string') {
          throw Object.assign(new Error('Invalid SSE delta'), { code: 'BAD_JSON' });
        }
        if (content) yield content;
      }
      streamSignal.throwIfAborted();
      throw Object.assign(new Error('Provider stream incomplete'), { code: 'STREAM_TRUNCATED' });
    } catch (e) {
      const failure = streamSignal.aborted && !signal?.aborted ? streamSignal.reason : e;
      errorKind = signal?.aborted ? 'cancelled' : classifyError(failure);
      if (errorKind !== 'cancelled' || circuit.state === 'half_open') circuitFailure(circuit, errorKind);
      throw failure;
    }
  } finally {
    clearTimeout(idleTimer);
    ctrl.abort();
    ledger.usage = usage;
    if (!finished && !errorKind) {
      errorKind = 'cancelled';
      if (circuit.state === 'half_open') circuitFailure(circuit, errorKind);
    }
    // Chi success khi stream ket thuc hop le (da gap [DONE]).
    if (finished && !errorKind) circuitSuccess(circuit);
    record({ task, model, usage, latencyMs: Date.now() - t0, errorKind });
  }
}

/**
 * Embedding (batch). KHONG dung LLM: di qua ./embeddings.js.
 * @returns {Promise<{ok:boolean, vectors?:number[][], model?:string, latencyMs:number, error?:object}>}
 */
async function embed({ input } = {}) {
  const t0 = Date.now();
  const texts = (Array.isArray(input) ? input : [input]).map((x) => String(x || '').slice(0, MAX_INPUT_CHARS()));
  if (!texts.length || texts.every((t) => !t.trim())) return { ok: true, vectors: texts.map(() => null), latencyMs: 0 };
  try {
    const out = await embeddings.embedBatch(texts);
    return { ok: true, vectors: out.vectors, model: out.model, latencyMs: Date.now() - t0 };
  } catch (e) {
    const kind = classifyError(e);
    logger.warn('embedding that bai', { kind });
    return { ok: false, latencyMs: Date.now() - t0, error: { kind, code: String((e && e.code) || '') } };
  }
}

/** Co du dieu kien goi LLM khong (key da cau hinh). Khong kiem tra key dung. */
function isConfigured() { return Boolean(API_KEY()); }

/** Co the tao embedding khong (local luon san sang; dich vu HTTP neu duoc cau hinh). */
function canEmbed() { return embeddings.isAvailable(); }

/** Trang thai provider de hien thi (khong co key/prompt). */
function health() {
  const circuit = circuits.get(modelFor('reasoning')) || { state: 'closed', fails: 0 };
  return {
    provider: 'openrouter',
    configured: isConfigured(),
    base_url: null,
    model: modelFor('reasoning'),
    models: {
      reasoning: modelFor('reasoning'), planning: modelFor('planning'),
      cskh: modelFor('cskh'), intelligence: modelFor('intelligence'),
    },
    embedding: embeddings.info(),
    circuit: { state: circuit.state, failures: circuit.fails, opened_at: circuit.openedAt || null },
    concurrency: { active, queued: waiters.length, max: MAX_CONCURRENT(), max_queue: MAX_QUEUE() },
    metrics: getMetrics(),
  };
}

module.exports = {
  chat, streamChat, embed, isConfigured, canEmbed, modelFor, budgetFor, classifyError,
  withCorrelation, correlationId, getMetrics, resetMetrics, health, clampInput,
  _reset, _setFetch, RETRYABLE, TASK_MODEL, TASK_BUDGET, DEFAULT_MODEL,
};
