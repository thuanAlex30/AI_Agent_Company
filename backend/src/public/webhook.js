// public/webhook.js — P3 webhook VietQR (PAY-01 FIX v7: ky byte tho + timestamp bat buoc + limiter rieng)
// Luong: raw bytes -> verify HMAC("{timestamp}.{rawBody}") -> parse SAU verify -> tx -> 2xx sau commit.
// Ghi ca webhook bi tu choi (signature_ok=0) de doi soat.
const express = require('express');
const crypto = require('crypto');
const { ok, fail, AppError } = require('../common/errors');
const { get, tx, nowISO, insertedId } = require('../common/db');
const { webhookLimiter } = require('./limiters');
const logger = require('../common/logger');

const router = express.Router();
// SEC-03/PAY-01 FIX v7: limiter GAN THEO ROUTE — router.use o day se dem ca route khac
// KHONG dung express.json o day — server.js da mount express.raw() cho duong nay TRUOC json toan cuc.
// req.body la Buffer (byte tho tu NHA CUNG CAP).

function hmacOk(secret, ts, rawBuf, sigHex) {
  const calc = crypto.createHmac('sha256', secret).update(`${ts}.`).update(rawBuf).digest();
  let given;
  try { given = Buffer.from(String(sigHex || '').trim(), 'hex'); } catch { return false; }
  if (!given || given.length !== calc.length) return false;
  try { return crypto.timingSafeEqual(given, calc); } catch { return false; }
}

async function logRejected({ provider, bankRef, payloadHash, note }) {
  try {
    await get('SELECT 1');
    const { run } = require('../common/db');
    await run(
      'INSERT INTO pay_webhook_logs(provider,bank_ref,payload_hash,signature_ok,processed_at,note) VALUES(?,?,?,?,?,?) ON CONFLICT(bank_ref) DO NOTHING',
      [String(provider || 'vietqr').slice(0, 20), String(bankRef || `rej-${Date.now()}-${Math.floor(Math.random() * 1e6)}`), String(payloadHash || ''), false, null, String(note || '').slice(0, 300)]
    );
  } catch (logErr) {
    // PHASE 1 (Gate 1): log ra server thay vi nuot loi — webhook reject van phai tra 401.
    logger.warn('logRejected fail', { msg: String((logErr && logErr.message) || logErr).slice(0, 200), note: String(note || '').slice(0, 100) });
  }
}

router.post('/payments/webhook', webhookLimiter, async (req, res) => {
  const rawBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf8');
  try {
    // PHASE 2 (B11-secret): doc tu config (1 nguon), KHONG process.env truc tiep.
    const cfgKeys = require('../config');
    const secret = String(cfgKeys.WEBHOOK_SECRET || '');
    if (!secret) throw new AppError('VALIDATION', 'Webhook chua cau hinh (thieu WEBHOOK_SECRET)', 500);
    // 1. timestamp BAT BUOC, cua so ±5 phut (chong replay). Qua han -> 401 (khong 200 deduped).
    const tsRaw = String(req.headers['x-timestamp'] || '').trim();
    if (!tsRaw) {
      await logRejected({ bankRef: null, payloadHash: crypto.createHash('sha256').update(rawBuf).digest('hex'), note: 'missing-timestamp' });
      throw new AppError('AUTH', 'Thieu x-timestamp', 401);
    }
    const tsNum = Number(tsRaw);
    if (!Number.isFinite(tsNum)) {
      await logRejected({ bankRef: null, payloadHash: crypto.createHash('sha256').update(rawBuf).digest('hex'), note: 'bad-timestamp' });
      throw new AppError('AUTH', 'x-timestamp khong hop le', 401);
    }
    const tsMs = String(tsRaw).length <= 10 ? tsNum * 1000 : tsNum;
    if (Math.abs(Date.now() - tsMs) > 5 * 60 * 1000) {
      await logRejected({ bankRef: null, payloadHash: crypto.createHash('sha256').update(rawBuf).digest('hex'), note: 'timestamp-skew-replay' });
      throw new AppError('AUTH', 'Webhook het han (replay)', 401);
    }
    // 2. verify HMAC tren BYTE THO (khong phai JSON.stringify sau parse)
    const sig = req.headers['x-signature'] || req.headers['x-webhook-signature'] || '';
    if (!hmacOk(secret, tsRaw, rawBuf, sig)) {
      await logRejected({ bankRef: null, payloadHash: crypto.createHash('sha256').update(rawBuf).digest('hex'), note: 'bad-signature' });
      throw new AppError('AUTH', 'Chu ky webhook khong hop le', 401);
    }
    // 3. Chi parse SAU khi xac thuc
    let payload;
    try { payload = JSON.parse(rawBuf.toString('utf8')); }
    catch { throw new AppError('VALIDATION', 'Webhook body khong phai JSON', 400); }
    const { bank_ref, order_code, amount, provider } = payload || {};
    if (typeof bank_ref !== 'string' || !bank_ref.trim() || bank_ref !== bank_ref.trim() || bank_ref.length > 128 ||
        typeof order_code !== 'string' || !order_code.trim() || order_code.length > 64 || amount == null) throw new AppError('VALIDATION', 'Webhook can bank_ref + order_code + amount', 400);
    // Kiem tra TINH HOP LE cua so lieu truoc khi cham vao nghiep vu:
    //  - amount phai la so duong huu han (khong tin chuoi tu provider).
    //  - currency (neu provider gui) phai la VND.
    //  - tai khoan nhan (neu cau hinh VIETQR_ACCOUNT_NO) phai khop: webhook cua
    //    merchant khac khong duoc cong tien vao don cua minh.
    if (typeof amount === 'string' && !/^[0-9]+$/.test(amount)) throw new AppError('VALIDATION', 'amount khong hop le', 400);
    const amountNum = Number(amount);
    if (!['number','string'].includes(typeof amount) || !Number.isSafeInteger(amountNum) || amountNum <= 0) throw new AppError('VALIDATION', 'amount khong hop le', 400);
    if (payload.currency != null && String(payload.currency).toUpperCase() !== 'VND') {
      throw new AppError('VALIDATION', 'currency khong ho tro', 400);
    }
    const expectedAccount = String(process.env.VIETQR_ACCOUNT_NO || '').trim();
    if (expectedAccount && String(payload.account_no ?? '').trim() !== expectedAccount) {
      logger.warn('webhook account-mismatch', { bank_ref: String(bank_ref) });
      throw new AppError('AUTH', 'Webhook khong thuoc tai khoan nhan da cau hinh', 401);
    }
    const payloadHash = crypto.createHash('sha256').update(rawBuf).digest('hex');
    const out = await tx(c => recordCredit(c, payload, amountNum, payloadHash));
    // Chi tra 2xx SAU khi commit (tx resolve = da commit)
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

module.exports = router;

async function recordCredit(c, payload, amountNum, payloadHash) {
    const { bank_ref, order_code, provider } = payload;
    const finance = require('../modules/finance/service');
    const source = provider || 'vietqr';
    if (!['vietqr', 'payos', 'bank', 'cod'].includes(source))
      throw new AppError('VALIDATION', 'Nhà cung cấp không hợp lệ.', 400);
    // Keep the raw hash for the signed audit record. A retry may serialize
    // equivalent JSON in a different order. Never persist the account payload.
    const canonical = JSON.stringify({ ...payload, amount: amountNum, provider: source },
      (_, value) => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
    const request = { digest: crypto.createHash('sha256').update(canonical).digest('hex') };
    return finance.runOperation(c, 'webhook', bank_ref, source, request, async () => {
      // CHONG TRUNG + CHONG RACE: chen/lay khoa dong pay_webhook_logs theo bank_ref
      // NGAY trong transaction. ON CONFLICT DO UPDATE giu row lock toi khi commit,
      // nen 2 webhook cung bank_ref den dong thoi se XEP HANG (truoc day ca hai deu
      // doc thay processed_at=NULL roi cung xu ly => tien bi phan bo 2 lan / sinh
      // unallocated "ma"). Dong da xu ly xong => dedupe.
      // Dong bi TU CHOI (signature_ok=FALSE, processed_at NULL) khong chan webhook
      // that: no chi giu cho va duoc ghi de khi xac thuc thanh cong.
      const gate = await c.get(
        `INSERT INTO pay_webhook_logs(provider,bank_ref,payload_hash,signature_ok,processed_at,note)
         VALUES(?,?,?,?,?,?) ON CONFLICT(bank_ref) DO UPDATE SET payload_hash=CASE WHEN pay_webhook_logs.processed_at IS NULL THEN EXCLUDED.payload_hash ELSE pay_webhook_logs.payload_hash END
         RETURNING id, processed_at, payload_hash`,
        [String(provider || 'vietqr').slice(0, 20), String(bank_ref), payloadHash, false, null, 'in-flight']
      );
      if (gate && gate.processed_at) {
        if (gate.payload_hash !== payloadHash) throw new AppError('CONFLICT', 'bank_ref da su dung voi noi dung khac', 409);
        return { deduped: true };
      }
      const orders = await c.query('SELECT * FROM orders WHERE code=? OR lookup_code=? ORDER BY id FOR UPDATE', [order_code, order_code]);
      if (!orders.length) throw new AppError('NOT_FOUND', 'Khong tim thay don cho webhook', 404);
      if (orders.length !== 1) throw new AppError('CONFLICT', 'Mã giao dịch khớp nhiều đơn hàng.', 409);
      const [order] = orders;
      const { writeAudit } = require('../common/audit');
      const method = ['cash', 'bank', 'ewallet'].includes(payload.method) ? payload.method : 'bank';
      const allocation = await finance.allocateBankCredit(c, order, {
        bankRef: bank_ref, amount: amountNum, method, actor: 'webhook',
        key: `webhook-${bank_ref}`, note: `Webhook ${bank_ref}`, content: `Webhook ${bank_ref} ${order.code}`,
      });
      const { allocated, excess, payment_id, payment_ids } = allocation;
      const ful = order.fulfillment_status;
      if (excess > 0) {
        const refund = ['rejected', 'cancelled'].includes(ful) || order.payment_status === 'refunded';
        const status = refund ? 'refund_queued' : 'held';
        const result = await c.run(
          'INSERT INTO unallocated_payments(bank_ref,order_id,amount,method,status,note) VALUES(?,?,?,?,?,?)',
          [bank_ref, order.id, excess, method, status, `Webhook ${order.code}: nhận ${amountNum}, phân bổ ${allocated}`]
        );
        await writeAudit(c, 'webhook', 'create', 'unallocated_payments', insertedId(result, 'unallocated_payments'),
          null, { bank_ref, order: order.code, amount: amountNum, allocated, excess, status });
      }
      await c.run('UPDATE pay_webhook_logs SET processed_at=?, signature_ok=TRUE, note=? WHERE id=?',
        [nowISO(), `order=${order.code} amount=${amountNum} allocated=${allocated}`, gate.id]);
      await writeAudit(c, 'webhook', 'create', 'pay_webhook_logs', gate.id, null, { bank_ref, order: order.code, amount: amountNum, payment_ids });
      return {
        order_code: order.code, order_status: ful, payment_id, payment_ids, allocated, unallocated: excess,
        status: !allocated ? 'unallocated' : excess ? 'partially-allocated' : 'paid-recorded', deduped: false,
      };
    });
}
module.exports.recordCredit = recordCredit;
