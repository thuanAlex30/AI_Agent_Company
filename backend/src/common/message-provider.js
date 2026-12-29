// common/message-provider.js — ADAPTER GUI TIN RA BEN NGOAI (email/SMS).
//
// Vi sao can adapter ro rang:
//   - Repo nay KHONG kem SDK mail/SMS nao. Neu "gia lap gui thanh cong" thi
//     nguoi dung cho mot email khong bao gio toi, va he thong tuong da xu ly.
//   - Moi noi goi phai biet CHAC chan ket qua: `status` chi la ACCEPTED khi
//     provider da nhan (HTTP 2xx). Khong co provider => NOT_CONFIGURED.
//
// TRANG THAI GIAO TIN (khong danh dong chung "sent"):
//   accepted   provider da nhan yeu cau (HTTP 2xx) — CHUA chac da toi hop thu may
//   failed     provider tu choi / khong ket noi duoc / qua thoi gian -> chac chan KHONG gui
//   unknown    provider nhan roi nhung khong tra loi ro (vd 2xx khong co du lieu xac nhan)
//              => co the da gui: KHONG duoc tu dong retry (se gui trung)
//   not_configured  thieu cau hinh => khong gui
//
// `sent: true` chi khi accepted (tuong thich nguoc voi hop dong cu). Caller quan tam
// do chac chan phai doc `delivery`.
//
// Cau hinh (env, khong hardcode):
//   EMAIL_PROVIDER_URL   endpoint HTTP nhan POST JSON {from,to,subject,text}
//   EMAIL_PROVIDER_KEY   bearer key cua provider
//   EMAIL_FROM           dia chi gui (mac dinh no-reply@...)
//   SMS_PROVIDER_URL / SMS_PROVIDER_KEY (tuy chon, cung hop dong)
//   MESSAGE_PROVIDER_TIMEOUT_MS (mac dinh 8000), MESSAGE_PROVIDER_RETRIES (mac dinh 1)
//
// Khong log noi dung tin (co the chua token/link dat lai mat khau).

const TIMEOUT_MS = Number(process.env.MESSAGE_PROVIDER_TIMEOUT_MS || 8000);
// Retry CHI cho loi co the khac phuc (ket noi/timeout/5xx), va CHI khi provider
// chac chan chua xu ly. 429/5xx la "chua xu ly", 4xx khac la loi vinh vien.
const MAX_RETRIES = Math.max(0, Math.min(2, Number(process.env.MESSAGE_PROVIDER_RETRIES ?? 1)));

function emailConfig() {
  const url = String(process.env.EMAIL_PROVIDER_URL || '').trim();
  const key = String(process.env.EMAIL_PROVIDER_KEY || '').trim();
  const from = String(process.env.EMAIL_FROM || 'no-reply@bizops.local').trim();
  return { url, key, from, configured: Boolean(url && key) };
}

function smsConfig() {
  const url = String(process.env.SMS_PROVIDER_URL || '').trim();
  const key = String(process.env.SMS_PROVIDER_KEY || '').trim();
  return { url, key, configured: Boolean(url && key) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 1 lan goi HTTP. Tra {delivery, status, reason, retryable}. */
async function postOnce(url, key, payload, idempotencyKey) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
    // Idempotency-Key: provider nao ho tro se khong gui trung khi retry.
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const res = await fetch(url, { method: 'POST', redirect: 'manual', headers, body: JSON.stringify(payload), signal: ctrl.signal });
    await res.body?.cancel?.().catch(() => {});
    // Khong doc body cua provider vao log (co the phan hoi lai noi dung tin).
    if (res.ok) return { delivery: 'accepted', status: res.status, reason: null, retryable: false };
    // 4xx (tru 408/429) = provider tu choi vinh vien: retry khong the sua.
    const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
    return { delivery: 'failed', status: res.status, reason: `provider_http_${res.status}`, retryable };
  } catch (e) {
    const aborted = e && e.name === 'AbortError';
    // Timeout = KHONG BIET provider da xu ly hay chua => khong retry (co the gui trung).
    if (aborted) return { delivery: 'unknown', status: 0, reason: 'provider_timeout', retryable: false };
    const code = e?.cause?.code || e?.code || e?.message;
    if (!['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH'].includes(code)) {
      return { delivery: 'unknown', status: 0, reason: 'provider_unconfirmed', retryable: false };
    }
    // Khong ket noi duoc: chac chan provider chua nhan => retry duoc.
    return { delivery: 'failed', status: 0, reason: 'provider_unreachable', retryable: true };
  } finally {
    clearTimeout(timer);
  }
}

async function postJson(url, key, payload, idempotencyKey) {
  let last = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    last = await postOnce(url, key, payload, idempotencyKey);
    if (!last.retryable) return last;
    if (attempt < MAX_RETRIES) await sleep(200 * Math.pow(2, attempt)); // backoff co gioi han
  }
  return last;
}

function idemKey(channel, payload) {
  // Key on dinh theo noi dung: retry cua CUNG mot tin khong tao 2 tin.
  return require('crypto').createHash('sha256')
    .update(channel + '|' + String(payload.to || '') + '|' + String(payload.subject || '') + '|' + String(payload.text || ''))
    .digest('hex').slice(0, 32);
}

/** Gui email. LUON tra {sent, channel, delivery, ...} — khong bao gio nem loi ra caller. */
async function sendEmail({ to, subject, text }) {
  const cfg = emailConfig();
  if (!cfg.configured) return { sent: false, channel: 'email', delivery: 'not_configured', reason: 'not_configured' };
  if (!to) return { sent: false, channel: 'email', delivery: 'failed', reason: 'missing_recipient' };
  const payload = { from: cfg.from, to, subject, text };
  const r = await postJson(cfg.url, cfg.key, payload, idemKey('email', payload));
  return { ...r, sent: r.delivery === 'accepted', channel: 'email' };
}

/** Gui SMS. Cung hop dong voi sendEmail. */
async function sendSms({ to, text }) {
  const cfg = smsConfig();
  if (!cfg.configured) return { sent: false, channel: 'sms', delivery: 'not_configured', reason: 'not_configured' };
  if (!to) return { sent: false, channel: 'sms', delivery: 'failed', reason: 'missing_recipient' };
  const payload = { to, text };
  const r = await postJson(cfg.url, cfg.key, payload, idemKey('sms', payload));
  return { ...r, sent: r.delivery === 'accepted', channel: 'sms' };
}

/** Kenh gui dat lai mat khau kha dung: email truoc, SMS du phong. */
function resetChannelAvailable() {
  return emailConfig().configured || smsConfig().configured;
}

module.exports = { sendEmail, sendSms, emailConfig, smsConfig, resetChannelAvailable };
