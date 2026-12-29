// message-provider.test.js — hop dong trang thai giao tin cua adapter email/SMS.
//
// Khong goi provider that (khong co credentials trong repo): thay `globalThis.fetch`
// de kiem tra CHINH logic cua adapter (retry, timeout, phan loai trang thai).
// Khong co test nao o day khang dinh "da gui thanh cong" khi provider chua xac nhan.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const mp = require('../src/common/message-provider');

const ENV = ['EMAIL_PROVIDER_URL', 'EMAIL_PROVIDER_KEY', 'SMS_PROVIDER_URL', 'SMS_PROVIDER_KEY', 'MESSAGE_PROVIDER_RETRIES'];
function withEnv(vars, fn) {
  const prev = {};
  for (const k of ENV) prev[k] = process.env[k];
  Object.assign(process.env, vars);
  return Promise.resolve().then(fn).finally(() => {
    for (const k of ENV) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  });
}
function withFetch(impl, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = impl;
  return Promise.resolve().then(fn).finally(() => { globalThis.fetch = prev; });
}

test('V29 lost delivery acknowledgement cannot trigger a blind retry', async () => {
  let calls = 0;
  await withEnv({ SMS_PROVIDER_URL:'http://stub', SMS_PROVIDER_KEY:'k' }, () => withFetch(async () => {
    calls++;
    throw Object.assign(new Error('lost'), {code:'ECONNRESET'});
  }, async () => {
    const r = await mp.sendSms({to:'0901234567',text:'test'});
    assert.equal(r.delivery,'unknown');
    assert.equal(calls,1);
  }));
});

test('V29 agent request limits streamed bytes, hides upstream errors and detaches listeners', async () => {
  const { agentRequest } = require('../src/common/agent-request');
  const res = new (require('node:events').EventEmitter)();
  for (const body of ['private diagnostic', 'x'.repeat(1024 * 1024 + 1)]) {
    let options;
    await withFetch(async (url, opts) => {
      options = opts;
      return new Response(body);
    }, () => assert.rejects(agentRequest('/chat', { key:'local', res }), e =>
      e.code === 'AGENT' && e.status === 502 && !e.message.includes('private')));
    assert.equal(options.redirect,'error');
    assert.equal(options.signal.aborted,true);
    assert.equal(res.listenerCount('close'),0);
  }
});

test('m1: thieu cau hinh => not_configured, KHONG bao da gui', async () => {
  await withEnv({ EMAIL_PROVIDER_URL: '', EMAIL_PROVIDER_KEY: '' }, async () => {
    const r = await mp.sendEmail({ to: 'a@b.c', subject: 's', text: 't' });
    assert.equal(r.sent, false);
    assert.equal(r.delivery, 'not_configured');
  });
});

test('m2: provider 2xx => accepted/sent, co Idempotency-Key', async () => {
  await withEnv({ EMAIL_PROVIDER_URL: 'http://stub', EMAIL_PROVIDER_KEY: 'k' }, () => withFetch(async (url, init) => {
    assert.equal(url, 'http://stub');
    assert.ok(init.headers['Idempotency-Key'], 'phai gui Idempotency-Key de retry khong tao tin trung');
    return { ok: true, status: 202 };
  }, async () => {
    const r = await mp.sendEmail({ to: 'a@b.c', subject: 's', text: 't' });
    assert.equal(r.sent, true);
    assert.equal(r.delivery, 'accepted');
    assert.equal(r.channel, 'email');
  }));
});

test('m3: 4xx (vinh vien) => failed VA KHONG retry', async () => {
  let calls = 0;
  await withEnv({ EMAIL_PROVIDER_URL: 'http://stub', EMAIL_PROVIDER_KEY: 'k' }, () => withFetch(async () => {
    calls++;
    return { ok: false, status: 400 };
  }, async () => {
    const r = await mp.sendEmail({ to: 'a@b.c', subject: 's', text: 't' });
    assert.equal(r.sent, false);
    assert.equal(r.delivery, 'failed');
    assert.equal(calls, 1, 'khong duoc retry loi 4xx');
  }));
});

test('m4: 5xx => retry co gioi han roi tra failed', async () => {
  let calls = 0;
  await withEnv({ EMAIL_PROVIDER_URL: 'http://stub', EMAIL_PROVIDER_KEY: 'k', MESSAGE_PROVIDER_RETRIES: '1' }, () => withFetch(async () => {
    calls++;
    return { ok: false, status: 503 };
  }, async () => {
    const r = await mp.sendEmail({ to: 'a@b.c', subject: 's', text: 't' });
    assert.equal(r.sent, false);
    assert.equal(r.delivery, 'failed');
    assert.equal(calls, 2, '1 lan dau + 1 retry');
  }));
});

test('m5: timeout => unknown (KHONG retry, khong tuyen bo da gui)', async () => {
  let calls = 0;
  await withEnv({ EMAIL_PROVIDER_URL: 'http://stub', EMAIL_PROVIDER_KEY: 'k', MESSAGE_PROVIDER_RETRIES: '2' }, () => withFetch(async () => {
    calls++;
    const e = new Error('aborted');
    e.name = 'AbortError';
    throw e;
  }, async () => {
    const r = await mp.sendEmail({ to: 'a@b.c', subject: 's', text: 't' });
    assert.equal(r.sent, false, 'timeout khong duoc coi la da gui');
    assert.equal(r.delivery, 'unknown');
    assert.equal(calls, 1, 'timeout KHONG retry (co the da gui)');
  }));
});

test('m6: mat ket noi => failed va retry duoc', async () => {
  let calls = 0;
  await withEnv({ SMS_PROVIDER_URL: 'http://stub', SMS_PROVIDER_KEY: 'k', MESSAGE_PROVIDER_RETRIES: '1' }, () => withFetch(async () => {
    calls++;
    const e = new Error('ECONNREFUSED');
    e.name = 'TypeError';
    throw e;
  }, async () => {
    const r = await mp.sendSms({ to: '0901234567', text: 't' });
    assert.equal(r.sent, false);
    assert.equal(r.delivery, 'failed');
    assert.equal(r.reason, 'provider_unreachable');
    assert.equal(calls, 2);
  }));
});

test('m7: thieu nguoi nhan => failed, khong goi mang', async () => {
  await withEnv({ EMAIL_PROVIDER_URL: 'http://stub', EMAIL_PROVIDER_KEY: 'k' }, () => withFetch(async () => {
    throw new Error('khong duoc goi mang');
  }, async () => {
    const r = await mp.sendEmail({ to: '', subject: 's', text: 't' });
    assert.equal(r.sent, false);
    assert.equal(r.reason, 'missing_recipient');
  }));
});

