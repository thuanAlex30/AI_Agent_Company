// common/message-provider.js — ADAPTER GUI TIN RA BEN NGOAI (email/SMS).
//
// Vi sao can adapter ro rang:
//   - Repo nay KHONG kem SDK mail/SMS nao. Neu "gia lap gui thanh cong" thi
//     nguoi dung cho mot email khong bao gio toi, va he thong tuong da xu ly.
//   - Moi noi goi phai biet CHAC chan ket qua: { sent: true } chi khi provider
//     da nhan (HTTP 2xx). Khong co provider => { sent: false, reason: 'not_configured' }.
//
// Cau hinh (env, khong hardcode):
//   EMAIL_PROVIDER_URL   endpoint HTTP nhan POST JSON {from,to,subject,text}
//   EMAIL_PROVIDER_KEY   bearer key cua provider
//   EMAIL_FROM           dia chi gui (mac dinh no-reply@...)
//   SMS_PROVIDER_URL / SMS_PROVIDER_KEY (tuy chon, cung hop dong)
//
// Khong log noi dung tin (co the chua token/link dat lai mat khau).

const TIMEOUT_MS = 8000;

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

async function postJson(url, key, payload) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    // Khong doc body cua provider vao log (co the phan hoi lai noi dung tin).
    return { sent: res.ok, status: res.status, reason: res.ok ? null : `provider_http_${res.status}` };
  } catch (e) {
    const reason = e && e.name === 'AbortError' ? 'provider_timeout' : 'provider_unreachable';
    return { sent: false, status: 0, reason };
  } finally {
    clearTimeout(timer);
  }
}

/** Gui email. LUON tra {sent:boolean,...} — khong bao gio nem loi ra caller. */
async function sendEmail({ to, subject, text }) {
  const cfg = emailConfig();
  if (!cfg.configured) return { sent: false, channel: 'email', reason: 'not_configured' };
  if (!to) return { sent: false, channel: 'email', reason: 'missing_recipient' };
  const r = await postJson(cfg.url, cfg.key, { from: cfg.from, to, subject, text });
  return { ...r, channel: 'email' };
}

/** Gui SMS. Cung hop dong voi sendEmail. */
async function sendSms({ to, text }) {
  const cfg = smsConfig();
  if (!cfg.configured) return { sent: false, channel: 'sms', reason: 'not_configured' };
  if (!to) return { sent: false, channel: 'sms', reason: 'missing_recipient' };
  const r = await postJson(cfg.url, cfg.key, { to, text });
  return { ...r, channel: 'sms' };
}

/** Kenh gui dat lai mat khau kha dung: email truoc, SMS du phong. */
function resetChannelAvailable() {
  return emailConfig().configured || smsConfig().configured;
}

module.exports = { sendEmail, sendSms, emailConfig, smsConfig, resetChannelAvailable };
