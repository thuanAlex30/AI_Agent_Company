// provider.test.js — AI provider dung chung: retry/backoff, phan loai loi,
// do luong, cat input, va khong bao gio retry loi khong the sua (auth/400).
//
// Mock fetch (khong goi mang, khong can key that): provider._setFetch.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const provider = require('../src/ai/provider');
// Provider fixtures must never write synthetic usage into the configured PostgreSQL ledger.
const budget = require('../src/ai/budget');
test.beforeEach((t) => {
  t.mock.method(budget, 'reserve', async () => ({ ok: true, unlimited: true }));
  t.mock.method(budget, 'settle', async () => true);
});

/** fetch gia: `impl(url, init)` tra {ok, status, headers, text()}. */
function mockFetch(impl) {
  provider._setFetch(impl);
  return () => { provider._setFetch(null); provider._reset(); };
}

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  return Promise.resolve().then(fn).finally(() => {
    for (const k of Object.keys(vars)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
}

const okResp = (content) => ({
  ok: true, status: 200, headers: new Map2({}),
  text: async () => JSON.stringify({ model: 'mock-model', choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
});
// headers.get() nhu fetch that
class Map2 { constructor(o) { this.o = o; } get(k) { return this.o[String(k).toLowerCase()] ?? null; } }
const errResp = (status, retryAfter = null) => ({
  ok: false, status, headers: new Map2(retryAfter ? { 'retry-after': String(retryAfter) } : {}),
  text: async () => JSON.stringify({ error: { code: 'mock_error', message: 'loi ' + status } }),
});

test('pv1: khong co key => not_configured, khong goi mang', async () => {
  await withEnv({ OPENROUTER_API_KEY: undefined }, async () => {
    let called = 0;
    const restore = mockFetch(async () => { called++; return okResp('x'); });
    try {
      const r = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
      assert.equal(r.ok, false);
      assert.equal(r.error.kind, 'not_configured');
      assert.equal(provider.isConfigured(), false);
      assert.equal(called, 0, 'khong goi mang khi chua co key');
    } finally { restore(); }
  });
});

test('pv2: thanh cong => tra text, model, usage; ghi metrics; goi dung URL OpenRouter', async () => {
  let seen = null;
  const restore = mockFetch(async (url, init) => { seen = { url, init }; return okResp('{"a":1}'); });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1', OPENROUTER_MAX_RETRIES: '2' }, async () => {
      const r = await provider.chat({ task: 'reasoning', json: true, messages: [{ role: 'user', content: 'x' }] });
      assert.equal(r.ok, true);
      assert.equal(r.text, '{"a":1}');
      assert.equal(r.usage.total_tokens, 15);
      assert.equal(r.retries, 0);
      assert.equal(seen.url, 'https://openrouter.ai/api/v1/chat/completions');
      assert.equal(seen.init.headers.Authorization, 'Bearer k');
      const body = JSON.parse(seen.init.body);
      assert.equal(body.model, provider.DEFAULT_MODEL);
      assert.deepEqual(body.response_format, { type: 'json_object' });
      const m = provider.getMetrics();
      assert.equal(m.calls, 1);
      assert.equal(m.ok, 1);
      assert.equal(m.total_tokens, 15);
      assert.ok(m.by_task.reasoning, 'co thong ke theo task');
    });
  } finally { restore(); }
});

test('pv3: loi 500 => retry co backoff roi moi bo (khong retry vo han)', async () => {
  let calls = 0;
  const restore = mockFetch(async () => { calls++; return errResp(500); });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '2', OPENROUTER_RETRY_BASE_MS: '1' }, async () => {
      const r = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
      assert.equal(r.ok, false);
      assert.equal(r.error.kind, 'server');
      assert.equal(calls, 3, 'dung 3 lan thu (1 + 2 retry)');
      assert.equal(r.retries, 2);
      assert.equal(provider.getMetrics().by_error.server, 1);
    });
  } finally { restore(); }
});

test('pv4: 500 lan dau roi thanh cong => retry va tra ket qua', async () => {
  let calls = 0;
  const restore = mockFetch(async () => { calls++; if (calls === 1) return errResp(500); return okResp('ok'); });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '2', OPENROUTER_RETRY_BASE_MS: '1' }, async () => {
      const r = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
      assert.equal(r.ok, true);
      assert.equal(r.retries, 1);
      assert.equal(calls, 2);
    });
  } finally { restore(); }
});

test('pv5: loi auth (401) KHONG retry - retry chi ton them thoi gian', async () => {
  let calls = 0;
  const restore = mockFetch(async () => { calls++; return errResp(401); });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '2', OPENROUTER_RETRY_BASE_MS: '1' }, async () => {
      const r = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
      assert.equal(r.error.kind, 'auth');
      assert.equal(calls, 1, 'chi goi 1 lan');
      assert.equal(r.retries, 0);
    });
  } finally { restore(); }
});

test('pv6: 400 invalid_request cung khong retry', async () => {
  let calls = 0;
  const restore = mockFetch(async () => { calls++; return errResp(400); });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '2', OPENROUTER_RETRY_BASE_MS: '1' }, async () => {
      const r = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
      assert.equal(r.error.kind, 'invalid_request');
      assert.equal(calls, 1);
    });
  } finally { restore(); }
});

test('pv6b: 429 ton trong Retry-After va duoc retry', async () => {
  let calls = 0;
  const restore = mockFetch(async () => { calls++; if (calls === 1) return errResp(429, 0.05); return okResp('ok'); });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '2', OPENROUTER_RETRY_BASE_MS: '1' }, async () => {
      const t0 = Date.now();
      const r = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
      assert.equal(r.ok, true);
      assert.ok(Date.now() - t0 >= 40, 'cho theo Retry-After');
      assert.equal(calls, 2);
    });
  } finally { restore(); }
});

test('pv7: responseSchema sai => ok:false, khong tra du lieu sai', async () => {
  const restore = mockFetch(async () => okResp('khong phai json'));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '0' }, async () => {
      const schemas = require('../src/ai/schemas');
      const r = await provider.chat({ json: true, messages: [{ role: 'user', content: 'x' }], responseSchema: schemas.actionPlan });
      assert.equal(r.ok, false);
      assert.equal(r.data, undefined, 'khong tra du lieu chua validate');
    });
  } finally { restore(); }
});

test('pv8: clampInput cat bot message cu, giu system + message moi nhat', () => {
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'a'.repeat(100) },
    { role: 'user', content: 'b'.repeat(100) },
    { role: 'user', content: 'MOI_NHAT' },
  ];
  const saved = process.env.OPENROUTER_MAX_INPUT_CHARS;
  process.env.OPENROUTER_MAX_INPUT_CHARS = '120';
  try {
    const out = provider.clampInput(msgs);
    assert.equal(out[0].content, 'sys', 'giu system');
    assert.equal(out[out.length - 1].content, 'MOI_NHAT', 'giu message moi nhat');
    assert.ok(out.some((m) => /da luoc/.test(m.content)), 'noi ro da luoc');
    assert.ok(!out.some((m) => m.content === 'a'.repeat(100)), 'bo message cu');
  } finally { if (saved === undefined) delete process.env.OPENROUTER_MAX_INPUT_CHARS; else process.env.OPENROUTER_MAX_INPUT_CHARS = saved; }
});

test('pv9: model routing theo task, tat ca tu env; co token budget theo task', async () => {
  await withEnv({
    OPENROUTER_MODEL: 'm-reason', OPENROUTER_MODEL_PLAN: 'm-plan',
    OPENROUTER_MODEL_SUMMARY: 'm-sum', OPENROUTER_MODEL_INTELLIGENCE: 'm-intel',
  }, async () => {
    assert.equal(provider.modelFor('reasoning'), 'm-reason');
    assert.equal(provider.modelFor('planning'), 'm-plan');
    assert.equal(provider.modelFor('summary'), 'm-sum');
    assert.equal(provider.modelFor('cskh'), 'm-sum');
    assert.equal(provider.modelFor('intelligence'), 'm-intel');
    assert.equal(provider.modelFor('khong-ton-tai'), 'm-reason', 'mac dinh reasoning');
    // Ngan sach token KHAC nhau theo tac vu.
    assert.ok(provider.budgetFor('cskh') < provider.budgetFor('reasoning'));
    assert.ok(provider.budgetFor('reasoning') < provider.budgetFor('intelligence'));
  });
});

test('pv10: classifyError phan loai dung cac nhom', () => {
  const err = (status, code) => Object.assign(new Error('loi ' + status), { status, code });
  assert.equal(provider.classifyError(err(401)), 'auth');
  assert.equal(provider.classifyError(err(403)), 'auth');
  assert.equal(provider.classifyError(err(429)), 'rate_limit');
  assert.equal(provider.classifyError(err(402)), 'quota');
  assert.equal(provider.classifyError(err(400)), 'invalid_request');
  assert.equal(provider.classifyError(err(503)), 'server');
  assert.equal(provider.classifyError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })), 'timeout');
  assert.equal(provider.classifyError(Object.assign(new Error('x'), { code: 'ECONNRESET' })), 'network');
  assert.equal(provider.classifyError(new Error('la')), 'unknown');
  // Chi cac nhom tam thoi moi retry.
  assert.ok(provider.RETRYABLE.has('rate_limit') && provider.RETRYABLE.has('server'));
  assert.ok(!provider.RETRYABLE.has('auth') && !provider.RETRYABLE.has('invalid_request') && !provider.RETRYABLE.has('quota'));
});

test('V29 embedding rejects duplicate indices, nonnumeric values and endpoint leaks', async t => {
  const embeddings = require('../src/ai/embeddings');
  let data;
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response(JSON.stringify({ data }));
  await withEnv({ EMBEDDING_PROVIDER:'http', EMBEDDING_BASE_URL:'http://stub.invalid/?key=private-value',
    EMBEDDING_DIM:'2', EMBEDDING_BATCH:'2' }, async () => {
    assert.equal(JSON.stringify(provider.health()).includes('private-value'), false);
    data = [{index:0, embedding:[1,2]}, {index:0, embedding:[3,4]}];
    await assert.rejects(embeddings.embedBatch(['a','b']), {code:'BAD_JSON'});
    data[1] = {index:1, embedding:['3',4]};
    await assert.rejects(embeddings.embedBatch(['a','b']), {code:'BAD_JSON'});
    data[1].embedding = [3,4];
    data.reverse();
    assert.deepEqual((await embeddings.embedBatch(['a','b'])).vectors, [[1,2],[3,4]]);
  });
});

test('V29 transport loss after stream dispatch settles the reserved budget', async () => {
  const restore = mockFetch(async () => { throw new Error('connection lost'); });
  try {
    await withEnv({ OPENROUTER_API_KEY:'k' }, async () => {
      const stream = provider.streamChat({messages:[{role:'user',content:'test'}]});
      await assert.rejects(stream.next(), /connection lost/);
      assert.equal(budget.settle.mock.callCount(),1);
      assert.equal(provider.health().concurrency.active,0);
    });
  } finally { restore(); }
});

test('pv11: embed dung model embedding rieng (khong di qua LLM), sai chieu => ok:false', async () => {
  let llmCalls = 0;
  const restore = mockFetch(async () => { llmCalls++; return okResp('x'); });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', EMBEDDING_DIM: '64' }, async () => {
      const r = await provider.embed({ input: ['chinh sach doi tra', 'giao hang'] });
      assert.equal(r.ok, true);
      assert.equal(r.vectors.length, 2);
      assert.equal(r.vectors[0].length, 64);
      assert.equal(llmCalls, 0, 'embedding KHONG goi chat completion');
    });
  } finally { restore(); }
});

test('pv12: embed rong => ok, khong goi API', async () => {
  let calls = 0;
  const restore = mockFetch(async () => { calls++; return okResp('x'); });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      const r = await provider.embed({ input: [] });
      assert.equal(r.ok, true);
      assert.equal(calls, 0);
    });
  } finally { restore(); }
});

test('pv13: correlation id duoc giu qua async va khong ro ri giua cac lan chay', async () => {
  assert.equal(provider.correlationId(), null);
  await provider.withCorrelation('abc123', async () => {
    assert.equal(provider.correlationId(), 'abc123');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(provider.correlationId(), 'abc123', 'giu qua await');
  });
  assert.equal(provider.correlationId(), null, 'ket thuc thi het');
  await provider.withCorrelation(null, async () => assert.match(provider.correlationId(), /^[0-9a-f]{12}$/));
});

test('pv14: circuit breaker mo sau nhieu loi lien tiep, chan goi tiep, roi half-open thu 1 lan', async () => {
  let calls = 0;
  const restore = mockFetch(async () => { calls++; return errResp(500); });
  try {
    await withEnv({
      OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '0', AI_CIRCUIT_FAIL_THRESHOLD: '2', AI_CIRCUIT_RESET_MS: '1000',
    }, async () => {
      await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
      await provider.chat({ messages: [{ role: 'user', content: 'y' }] });
      assert.equal(calls, 2);
      // Circuit da mo => khong goi mang nua.
      const blocked = await provider.chat({ messages: [{ role: 'user', content: 'z' }] });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.error.kind, 'circuit_open');
      assert.equal(calls, 2, 'khong goi mang khi circuit mo');
      // Het cooldown => half-open cho dung 1 lan thu.
      await new Promise((r) => setTimeout(r, 1050));
      await provider.chat({ messages: [{ role: 'user', content: 'w' }] });
      assert.equal(calls, 3, 'co dung 1 lan thu lai');
    });
  } finally { restore(); }
});

test('pv15: gioi han dong thoi - khong vuot OPENROUTER_MAX_CONCURRENCY', async () => {
  let active = 0;
  let peak = 0;
  const restore = mockFetch(async () => {
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 10));
    active--;
    return okResp('ok');
  });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_CONCURRENCY: '2' }, async () => {
      await Promise.all(Array.from({ length: 6 }, (_, i) => provider.chat({ messages: [{ role: 'user', content: String(i) }] })));
      assert.ok(peak <= 2, 'peak ' + peak + ' phai <= 2');
    });
  } finally { restore(); }
});

test('pv16: request dang bay duoc dedupe (cung prompt => 1 lan goi provider)', async () => {
  let calls = 0;
  const restore = mockFetch(async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 10));
    return okResp('ok');
  });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      const msgs = [{ role: 'user', content: 'cung mot cau hoi' }];
      const [a, b] = await Promise.all([provider.chat({ messages: msgs }), provider.chat({ messages: msgs })]);
      assert.equal(calls, 1, 'chi 1 lan goi mang');
      assert.equal(a.ok, true);
      assert.equal(b.ok, true);
      assert.ok(a.deduped || b.deduped, 'lan thu 2 dung ket qua dang bay');
    });
  } finally { restore(); }
});

test('pv17: cache ket qua khi bat AI_CACHE_TTL_MS', async () => {
  let calls = 0;
  const restore = mockFetch(async () => { calls++; return okResp('ok'); });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', AI_CACHE_TTL_MS: '60000' }, async () => {
      const msgs = [{ role: 'user', content: 'phan tich lap lai' }];
      await provider.chat({ messages: msgs });
      const second = await provider.chat({ messages: msgs });
      assert.equal(calls, 1, 'lan 2 lay tu cache');
      assert.equal(second.cached, true);
    });
  } finally { restore(); }
});

test('pv18: abort signal huy request', async () => {
  const restore = mockFetch(async (url, init) => {
    await new Promise((res, rej) => {
      init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })));
      setTimeout(res, 5000);
    });
    return okResp('qua muon');
  });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '0' }, async () => {
      const ctrl = new AbortController();
      const p = provider.chat({ messages: [{ role: 'user', content: 'x' }], signal: ctrl.signal });
      ctrl.abort();
      const r = await p;
      assert.equal(r.ok, false);
      assert.equal(r.error.kind, 'cancelled', 'phai phan biet huy chu dong va timeout');
      assert.equal(provider.getMetrics().by_error.cancelled, 1);
    });
  } finally { restore(); }
});

test('V26: an aborted chat and stream leave the wait queue without starting HTTP', async () => {
  let finish;
  let calls = 0;
  const restore = mockFetch(async () => {
    calls++;
    return new Promise((resolve) => { finish = () => resolve(okResp('done')); });
  });
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_CONCURRENT: '1' }, async () => {
      const first = provider.chat({ messages: [{ role: 'user', content: 'first' }] });
      const ctrl = new AbortController();
      const second = provider.chat({ messages: [], signal: ctrl.signal });
      const stream = collect(provider.streamChat({ messages: [], signal: ctrl.signal }));
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(provider.health().concurrency.queued, 2);
      ctrl.abort();
      await assert.rejects(stream, { code: 'ABORT_ERR' });
      assert.equal((await second).error.kind, 'cancelled');
      assert.equal(provider.health().concurrency.queued, 0);
      finish();
      assert.equal((await first).ok, true);
      assert.equal(calls, 1);
      assert.equal(provider.health().concurrency.active, 0);
    });
  } finally { finish?.(); restore(); }
});

test('V26: cancellation interrupts rate-limit backoff and long Retry-After never retries early', async () => {
  let calls = 0;
  const restore = mockFetch(async () => errResp(429, ++calls === 1 ? 2 : 90));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '2', OPENROUTER_RETRY_MAX_MS: '3000' }, async () => {
      const ctrl = new AbortController();
      const pending = provider.chat({ messages: [], signal: ctrl.signal });
      await new Promise((resolve) => setImmediate(resolve));
      ctrl.abort();
      assert.equal((await pending).error.kind, 'cancelled');
      assert.equal(calls, 1);
      const next = await provider.chat({ messages: [] });
      assert.equal(next.error.kind, 'rate_limit');
      assert.equal(next.retries, 0);
      assert.equal(calls, 2);
    });
  } finally { restore(); }
});

test('V26: malformed SSE must fail even when followed by DONE and cannot expose the provider body', async () => {
  const restore = mockFetch(async () => sseResp(['data: private-content\ndata: [DONE]\n']));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      await assert.rejects(collect(provider.streamChat({ messages: [] })), { code: 'BAD_JSON', message: 'Invalid SSE JSON' });
      assert.equal(provider.getMetrics().by_error.invalid_response, 1);
      assert.equal(provider.health().concurrency.active, 0);
    });
  } finally { restore(); }
});

test('V27: queue admission and timeout happen before reserving token budget', async () => {
  let finish;
  const restore = mockFetch(() => new Promise((resolve) => { finish = () => resolve(okResp('ok')); }));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_CONCURRENT: '1', OPENROUTER_MAX_QUEUE: '1', OPENROUTER_QUEUE_TIMEOUT_MS: '30' }, async () => {
      const running = provider.chat({ messages: [] });
      const waiting = provider.chat({ messages: [{ role: 'user', content: 'queued' }] });
      await assert.rejects(provider.streamChat({ messages: [] }).next(), { code: 'QUEUE_FULL' });
      assert.equal((await waiting).error.kind, 'queue_timeout');
      assert.equal(budget.reserve.mock.callCount(), 1);
      assert.equal(provider.health().concurrency.queued, 0);
      finish();
      assert.equal((await running).ok, true);
      assert.equal(provider.health().concurrency.active, 0);
    });
  } finally { finish?.(); restore(); }
});

test('V27: oversized system instructions and cumulative body limits fail closed', async () => {
  const restore = mockFetch(async () => new Response('a'.repeat(65)));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_INPUT_CHARS: '10', OPENROUTER_MAX_RESPONSE_BYTES: '64' }, async () => {
      assert.equal((await provider.chat({ messages: [{ role: 'system', content: 'a'.repeat(11) }] })).error.kind, 'invalid_request');
      assert.equal((await provider.chat({ messages: [] })).error.code, 'RESPONSE_TOO_LARGE');
      provider._setFetch(async () => sseResp([':'.repeat(33), ':'.repeat(33)]));
      await assert.rejects(collect(provider.streamChat()), { code: 'RESPONSE_TOO_LARGE' });
      assert.equal(provider.health().concurrency.active, 0);
    });
  } finally { restore(); }
});

test('V27: an idle stream aborts transport and returns its slot', async () => {
  const restore = mockFetch(async (_, { signal }) => ({
    ok: true, body: (async function* () {
      yield Buffer.from(': keepalive\n');
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    })(),
  }));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_STREAM_IDLE_MS: '20' }, async () => {
      await assert.rejects(collect(provider.streamChat()), { code: 'STREAM_IDLE' });
      assert.equal(provider.getMetrics().by_error.stream_idle, 1);
      assert.equal(provider.health().concurrency.active, 0);
    });
  } finally { restore(); }
});

test('pv19: health bao provider/model/circuit ma khong lo key', async () => {
  await withEnv({ OPENROUTER_API_KEY: 'super-secret-key', OPENROUTER_MODEL: 'm-x' }, async () => {
    const h = provider.health();
    assert.equal(h.provider, 'openrouter');
    assert.equal(h.configured, true);
    assert.equal(h.model, 'm-x');
    assert.ok(!JSON.stringify(h).includes('super-secret-key'), 'khong lo key');
    assert.ok(h.embedding && h.embedding.model, 'co thong tin embedding');
  });
});

// --- Streaming (SSE) -------------------------------------------------------
// body gia: async iterable tung chunk Buffer, giong ReadableStream cua fetch.
function sseResp(lines) {
  return {
    ok: true, status: 200, headers: new Map2({}),
    body: (async function* gen() {
      for (const l of lines) yield Buffer.from(l, 'utf8');
    })(),
  };
}

async function collect(it) {
  const out = [];
  for await (const s of it) out.push(s);
  return out.join('');
}

test('pv20: streamChat ghep delta qua nhieu chunk bi chia nho', async () => {
  const restore = mockFetch(async () => sseResp([
    'data: {"choices":[{"delta":{"content":"Xin "}}]}\n',
    'data: {"choices":[{"delta":{"content":"ch', // dong bi cat giua 2 packet
    'ao"}}]}\n\ndata: {"choices":[{"delta":{"content":" em"}}]}\n',
    'data: [DONE]\n',
  ]));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      const text = await collect(provider.streamChat({ messages: [{ role: 'user', content: 'x' }] }));
      assert.equal(text, 'Xin chao em');
      assert.equal(provider.getMetrics().calls, 1, 'stream duoc do luong');
      assert.equal(provider.getMetrics().failed, 0);
    });
  } finally { restore(); }
});

test('pv21: loi giua stream => nem loi, circuit tinh that bai, slot duoc tra', async () => {
  const restore = mockFetch(async () => sseResp([
    'data: {"choices":[{"delta":{"content":"mot phan"}}]}\n',
    'data: {"error":{"code":"server_error","message":"noi bo hong"}}\n',
  ]));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_CONCURRENCY: '1' }, async () => {
      await assert.rejects(() => collect(provider.streamChat({ messages: [{ role: 'user', content: 'x' }] })));
      const h = provider.health();
      assert.equal(h.concurrency.active, 0, 'slot dong thoi da duoc tra');
      assert.ok(h.circuit.failures >= 1, 'loi giua stream phai tinh vao circuit');
      assert.equal(provider.getMetrics().failed, 1);
      // semaphore khong bi ro: request tiep theo van chay duoc
      provider._setFetch(async () => sseResp(['data: [DONE]\n']));
      await collect(provider.streamChat({ messages: [{ role: 'user', content: 'y' }] }));
    });
  } finally { restore(); }
});

test('pv22: HTTP loi khi mo stream => circuit mo sau nguong, khong treo', async () => {
  const restore = mockFetch(async () => errResp(503));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', AI_CIRCUIT_FAIL_THRESHOLD: '1' }, async () => {
      await assert.rejects(() => collect(provider.streamChat({ messages: [{ role: 'user', content: 'x' }] })));
      assert.equal(provider.health().circuit.state, 'open');
      await assert.rejects(() => collect(provider.streamChat({ messages: [{ role: 'user', content: 'y' }] })), /circuit|ngung/);
      assert.equal(provider.health().concurrency.active, 0);
    });
  } finally { restore(); }
});

test('pv23: streamChunk khong co key => NOT_CONFIGURED, khong goi mang', async () => {
  let calls = 0;
  const restore = mockFetch(async () => { calls++; return sseResp(['data: [DONE]\n']); });
  try {
    await withEnv({ OPENROUTER_API_KEY: undefined }, async () => {
      await assert.rejects(() => collect(provider.streamChat({ messages: [{ role: 'user', content: 'x' }] })), /cau hinh/);
      assert.equal(calls, 0);
    });
  } finally { restore(); }
});

test('pv24: task routing public_chat/analysis dung model cau hinh va co budget', async () => {
  await withEnv({ OPENROUTER_MODEL: 'm-base', OPENROUTER_MODEL_SUMMARY: 'm-sum' }, async () => {
    assert.equal(provider.modelFor('public_chat'), 'm-sum', 'public_chat di qua model summary');
    assert.equal(provider.modelFor('analysis'), 'm-base');
    assert.ok(provider.budgetFor('public_chat') > 0);
    assert.ok(provider.budgetFor('intelligence') > provider.budgetFor('public_chat'), 'intelligence duoc nhieu token hon');
  });
});

test('pv25: stream het body ma khong co [DONE] => KHONG tinh la thanh cong', async () => {
  const restore = mockFetch(async () => sseResp([
    'data: {"choices":[{"delta":{"content":"mot phan"}}]}\n',
    // khong co [DONE]: stream bi cat
  ]));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', AI_CIRCUIT_FAIL_THRESHOLD: '1' }, async () => {
      const stream = provider.streamChat({ messages: [{ role: 'user', content: 'x' }] });
      assert.deepEqual(await stream.next(), { value: 'mot phan', done: false });
      await assert.rejects(stream.next(), { code: 'STREAM_TRUNCATED' });
      const m = provider.getMetrics();
      assert.equal(m.ok, 0, 'khong duoc ghi nhan thanh cong');
      assert.equal(m.failed, 1, 'ghi nhan truncated la that bai');
      assert.ok(m.by_error.truncated >= 1);
      assert.equal(provider.health().circuit.state, 'open', 'stream cut phai tinh vao circuit');
    });
  } finally { restore(); }
});

test('pv26: dong cuoi khong co \\n van duoc xu ly (buffer con lai)', async () => {
  const restore = mockFetch(async () => sseResp([
    'data: {"choices":[{"delta":{"content":"A"}}]}\n',
    'data: {"choices":[{"delta":{"content":"B"}}]}', // khong \n
    '\ndata: [DONE]\n',
  ]));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      assert.equal(await collect(provider.streamChat({ messages: [{ role: 'user', content: 'x' }] })), 'AB');
    });
  } finally { restore(); }
});
