// public/webhook.js — P3 webhook VietQR (PAY-01 FIX v7: ky byte tho + timestamp bat buoc + limiter rieng)
// Luong: raw bytes -> verify HMAC("{timestamp}.{rawBody}") -> parse SAU verify -> tx -> 2xx sau commit.
// Ghi ca webhook bi tu choi (signature_ok=0) de doi soat.
const express = require('express');
const crypto = require('crypto');
const { ok, fail, AppError } = require('../common/errors');
const { get, tx, nowISO, todayVN } = require('../common/db');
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
    const out = await tx(async (c) => {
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
      const order = await c.lock('SELECT * FROM orders WHERE code=? OR lookup_code=?', [String(order_code), String(order_code)]);
      if (!order) throw new AppError('NOT_FOUND', 'Khong tim thay don cho webhook', 404);
      const checkImported = async () => {
        // An imported bank transaction may already have been reconciled independently.
        const imported = await c.lock('SELECT amount, status, matched_order_id FROM transactions WHERE bank_ref=?', [String(bank_ref)]);
        if (imported && (Number(imported.amount) !== amountNum || imported.status !== 'unmatched' || imported.matched_order_id != null)) {
          throw new AppError('CONFLICT', 'Giao dich da doi soat hoac sai so tien', 409);
        }
      };
      const method0 = ['cash', 'bank', 'ewallet'].includes(payload.method) ? payload.method : 'bank';
      // PHASE 4 (A1): don CHUA duyet => tien vao "chua phan bo", KHONG ghi cong no
      // va KHONG dat debts.status='done'. Se phan bo khi don duoc duyet
      // (allocateUnallocated trong releaseOrder); neu bi tu choi => hang doi hoan.
      const ful = String(order.fulfillment_status || '');
      if (['pending_approval', 'draft', 'rejected', 'cancelled'].includes(ful)) {
        await c.run(
          'INSERT INTO pay_webhook_logs(provider,bank_ref,payload_hash,signature_ok,processed_at,note) VALUES(?,?,?,?,?,?) ON CONFLICT(bank_ref) DO NOTHING',
          [String(provider || 'vietqr').slice(0, 20), String(bank_ref), payloadHash, true, null, `order=${order.code} unallocated amount=${amount}`]
        );
        await c.run(
          "INSERT INTO unallocated_payments(bank_ref,order_id,amount,method,status,note) VALUES(?,?,?,?,'held',?) ON CONFLICT(bank_ref) DO NOTHING",
          [String(bank_ref), order.id, Number(amount), method0, `Webhook cho don ${order.code} (${ful})`]
        );
        if (['rejected','cancelled'].includes(ful)) await require('../modules/finance/service').queueUnallocatedRefund(c, order.id, 'webhook');
        // Ghi giao dich ngan hang nguon (unmatched) de tien khong bi "vo chu":
        // allocateUnallocated se danh dau matched khi don duoc duyet (I5).
        await checkImported();
        await c.insertIdempotent('transactions',
          { trans_date: todayVN(), amount: Number(amount), content: `Webhook ${String(bank_ref)} ${order.code}`, bank_ref: String(bank_ref), matched_order_id: null, status: 'unmatched' },
          'bank_ref');
        await c.run('UPDATE pay_webhook_logs SET processed_at=?, signature_ok=TRUE WHERE bank_ref=?', [nowISO(), String(bank_ref)]);
        const { writeAudit } = require('../common/audit');
        await writeAudit(c, 'webhook', 'create', 'unallocated_payments', order.id, null, { bank_ref, order: order.code, amount });
        return { order_code: order.code, status: 'unallocated', order_status: ful };
      }
      const debt = await c.lock("SELECT * FROM debts WHERE order_id=? AND type='receivable' ORDER BY id LIMIT 1", [order.id]);
      // [L3] Tien den khi KHONG the phan bo (khong con no / no da dong / don da
      // hoan) KHONG phai loi cua ngan hang => khong nem 4xx. Ghi vao
      // unallocated_payments de ke toan xu ly, log webhook, tra 2xx.
      const remain = debt ? Math.max(0, Number(debt.amount) - Number(debt.paid)) : 0;
      const debtClosed = !debt || ['done', 'cancelled'].includes(String(debt.status));
      const orderRefunded = String(order.payment_status || '') === 'refunded';
      if (debtClosed || orderRefunded || Number(amount) > remain) {
        const allocAmount = (debtClosed || orderRefunded) ? 0 : remain;
        if (Number(amount) !== remain && allocAmount === remain) {
          logger.warn('webhook amount-mismatch', { bank_ref: String(bank_ref), order: order.code, amount: Number(amount), remain });
        }
        await c.run(
          'INSERT INTO pay_webhook_logs(provider,bank_ref,payload_hash,signature_ok,processed_at,note) VALUES(?,?,?,?,?,?) ON CONFLICT(bank_ref) DO NOTHING',
          [String(provider || 'vietqr').slice(0, 20), String(bank_ref), payloadHash, true, null, `order=${order.code} amount=${amount} remain=${remain} excess`]
        );
        let pay = null;
        if (allocAmount > 0) {
          const financeService0 = require('../modules/finance/service');
          pay = await financeService0.recordPayment(c, {
            debt_id: debt.id, order_id: order.id, amount: allocAmount,
            method: method0, actor: 'webhook', note: `Webhook ${bank_ref} (phan bo mot phan)`, idempotency_key: `webhook-${bank_ref}-alloc`,
          });
        }
        const excess = Number(amount) - allocAmount;
        if (excess > 0) {
          await c.run(
            "INSERT INTO unallocated_payments(bank_ref,order_id,amount,method,status,note) VALUES(?,?,?,?,'held',?) ON CONFLICT(bank_ref) DO NOTHING",
            [String(bank_ref), order.id, excess, method0, `Tien du/thua cua don ${order.code}: nhan ${amount}, phan bo ${allocAmount}, du ${excess}`]
          );
        }
        if (orderRefunded) await require('../modules/finance/service').queueUnallocatedRefund(c, order.id, 'webhook');
        await checkImported();
        await c.insertIdempotent('transactions',
          { trans_date: todayVN(), amount: Number(amount), content: `Webhook ${String(bank_ref)} ${order.code}`, bank_ref: String(bank_ref), matched_order_id: allocAmount > 0 ? order.id : null, status: allocAmount > 0 ? 'matched' : 'unmatched' },
          'bank_ref');
        await c.run('UPDATE pay_webhook_logs SET processed_at=?, signature_ok=TRUE WHERE bank_ref=?', [nowISO(), String(bank_ref)]);
        const { writeAudit } = require('../common/audit');
        await writeAudit(c, 'webhook', 'create', 'unallocated_payments', order.id, null, { bank_ref, order: order.code, amount, allocated: allocAmount, excess });
        return {
          order_code: order.code, status: excess > 0 ? 'partially-allocated' : 'unallocated',
          payment_id: pay && pay.id, allocated: allocAmount, unallocated: excess,
        };
      }
      // PAY-01: canh bao khi amount != so con lai
      if (Number(amount) !== remain) {
        logger.warn('webhook amount-mismatch', { bank_ref: String(bank_ref), order: order.code, amount: Number(amount), remain });
      }
      await c.run(
        'INSERT INTO pay_webhook_logs(provider,bank_ref,payload_hash,signature_ok,processed_at,note) VALUES(?,?,?,?,?,?) ON CONFLICT(bank_ref) DO NOTHING',
        [String(provider || 'vietqr').slice(0, 20), String(bank_ref), payloadHash, true, null, `order=${order.code} amount=${amount}`]
      );
      const financeService = require('../modules/finance/service');
      const method = ['cash', 'bank', 'ewallet'].includes(payload.method) ? payload.method : 'bank';
      const pay = await financeService.recordPayment(c, {
        debt_id: debt.id, order_id: order.id, amount: Number(amount),
        method, actor: 'webhook', note: `Webhook ${bank_ref}`, idempotency_key: `webhook-${bank_ref}`,
      });
      // PHASE 1 (Gate 1): dung insertIdempotent cho transactions — khong nuot loi.
      await checkImported();
      await c.insertIdempotent('transactions',
        { trans_date: todayVN(), amount: Number(amount), content: `Webhook ${String(bank_ref)} ${order.code}`, bank_ref: String(bank_ref), matched_order_id: order.id, status: 'matched' },
        'bank_ref');
      await c.run("UPDATE transactions SET status='matched', matched_order_id=? WHERE bank_ref=?", [order.id, String(bank_ref)]);
      await c.run('UPDATE pay_webhook_logs SET processed_at=?, signature_ok=TRUE WHERE bank_ref=?', [nowISO(), String(bank_ref)]);
      const { writeAudit } = require('../common/audit');
      await writeAudit(c, 'webhook', 'create', 'pay_webhook_logs', order.id, null, { bank_ref, order: order.code, amount });
      return { order_code: order.code, status: 'paid-recorded', payment_id: pay.id, deduped: !!pay.deduped };
    });
    // Chi tra 2xx SAU khi commit (tx resolve = da commit)
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

module.exports = router;
