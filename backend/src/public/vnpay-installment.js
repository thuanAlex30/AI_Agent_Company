'use strict';
const crypto = require('node:crypto');
const { isIP } = require('node:net');

const service = 'https://sandbox.vnpayment.vn/isp-svc';
const env = process.env;

function enabled() {
  return env.VNPAY_DEMO_MODE === 'sandbox' && /^[a-z0-9]{8}$/i.test(env.VNPAY_TMN_CODE || '') &&
    env.VNPAY_HASH_SECRET?.length >= 16 && /^https:\/\/[\w.-]+(?::\d+)?$/.test(env.VNPAY_PUBLIC_ORIGIN || '') &&
    !!(env.VNPAY_ISP_CLIENT_ID && env.VNPAY_ISP_USERNAME && env.VNPAY_ISP_PASSWORD);
}

function reject(message) {
  throw Object.assign(new Error(message), { publicError: true });
}

function sign(fields) {
  return crypto.createHmac('sha512', env.VNPAY_HASH_SECRET).update(fields.join('|')).digest('hex');
}

async function request(path, authorization, body) {
  const headers = {};
  if (authorization) headers.Authorization = authorization;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(service + path, {
    method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  if (!response.ok) throw new Error('ISP unavailable');
  // Node 20 rounds unquoted 18-digit transaction IDs before a JSON reviver runs.
  const raw = await response.text();
  const result = JSON.parse(raw.replace(/("id"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"'));
  if (result?.rspCode !== '00') throw new Error('ISP request failed');
  return result;
}

function minorUnits(value) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 9999999999) reject('Số tiền trả góp không hợp lệ.');
  return amount * 100;
}

async function quote(amountVnd) {
  if (!enabled()) throw new Error('ISP disabled');
  const amount = minorUnits(amountVnd);
  const tmnCode = env.VNPAY_TMN_CODE;
  const { data: auth } = await request('/oauth/authenticate', null, {
    clientId: env.VNPAY_ISP_CLIENT_ID, username: env.VNPAY_ISP_USERNAME,
    password: env.VNPAY_ISP_PASSWORD, clientSecret: env.VNPAY_ISP_CLIENT_SECRET || undefined,
  });
  if (auth?.tokenType !== 'Bearer' || !auth.accessToken) throw new Error('Invalid ISP token');
  const authorization = auth.tokenType + ' ' + auth.accessToken;
  const query = new URLSearchParams({ tmnCode, amount, currCode: 'VND', secureHash: sign([tmnCode, amount, 'VND']) });
  const result = await request('/category/get-installment-info?' + query, authorization);
  // VNPAY publishes no checksum formula for the catalogue response. Treat it as
  // a quote only and verify the signed payment response before issuing a form.
  if (!Array.isArray(result.data) || !/^[a-f0-9]{128}$/i.test(result.secureHash || '')) {
    throw new Error('Invalid ISP catalogue');
  }
  const offers = [];
  for (const { issuerCode, issuerName, schemes } of result.data) {
    for (const { scheme, recurringInfo } of schemes) {
      for (const info of recurringInfo) {
        const periods = Number(info.recurringNumberOfIsp);
        const frequency = info.recurringFrequency;
        const recurring = Number(info.recurringAmount), total = Number(info.totalIspAmount), fee = Number(info.feeAmount);
        if (info.currCode !== 'VND' || Number(info.amount) !== amount || ![3, 6, 9, 12].includes(periods) ||
            ![issuerCode, scheme, frequency].every(s => typeof s === 'string' && /^[a-z0-9_]{1,20}$/i.test(s)) ||
            ![recurring, total, fee].every(Number.isSafeInteger) || fee < 0 || total !== amount + fee ||
            recurring !== Math.round(total / periods)) continue;
        const transaction = {
          issuerCode, scheme, recurringFrequency: frequency, recurringNumberOfIsp: periods,
          amount, totalIspAmount: total, recurringAmount: recurring, currCode: 'VND',
        };
        // A bank or fee change between the two requests requires a new selection.
        const id = crypto.createHash('sha256').update(JSON.stringify(transaction)).digest('hex');
        const plan = {
          id, issuerName: issuerName || issuerCode, issuerCode, scheme, periods, frequency,
          recurringAmount: recurring / 100, total: total / 100, fee: fee / 100,
        };
        offers.push({ plan, transaction, fee });
      }
    }
  }
  return { authorization, offers };
}

async function plans(amountVnd) {
  return (await quote(amountVnd)).offers.map(offer => offer.plan);
}

function customerInfo(customer) {
  const ascii = value => typeof value === 'string' ? value.normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/\s+/g, ' ').trim() : '';
  const forename = ascii(customer?.forename), surname = ascii(customer?.surname);
  const address = ascii(customer?.address), city = ascii(customer?.city);
  const mobile = ascii(customer?.mobile).replace(/[ ().-]/g, '').replace(/^\+84/, '84');
  const email = typeof customer?.email === 'string' ? customer.email.trim() : '';
  if (![forename, surname].every(name => /^[a-z ]{1,100}$/i.test(name)) ||
      ![address, city].every(value => /^[ -~]{1,255}$/.test(value) && !value.includes('|')) ||
      !/^\d{10,20}$/.test(mobile) || email.length < 10 || email.length > 255 ||
      !/^[^@\s|]+@[^@\s|]+\.[^@\s|]+$/.test(email) || !/^[!-~]+$/.test(email)) {
    reject('Vui lòng kiểm tra họ tên, số điện thoại, email và địa chỉ trả góp.');
  }
  return { forename, surname, mobile, email, address, city, country: 'VN' };
}

async function init({ row, planId, customer, ip, userAgent }) {
  const c = customerInfo(customer);
  const ipAddr = String(ip || '').replace(/^::ffff:/, '');
  if (!isIP(ipAddr) || ipAddr.length > 30) reject('Địa chỉ IP không được VNPAY hỗ trợ.');
  const agent = String(userAgent || '').replace(/[^ -~]|\|/g, ' ').trim().slice(0, 255) || 'Unknown';
  const { authorization, offers } = await quote(row.amount);
  const offer = offers.find(item => item.plan.id === planId);
  if (!offer) reject('Kỳ hạn hoặc phí trả góp đã thay đổi. Vui lòng chọn lại.');
  const reqId = crypto.randomInt(100000000000000, 300000000000000);
  const tmnCode = env.VNPAY_TMN_CODE, origin = env.VNPAY_PUBLIC_ORIGIN;
  const order = { orderReference: row.ref, orderInfo: 'Thanh toan tra gop ' + row.ref };
  const t = {
    ...offer.transaction,
    returnUrl: origin + '/api/public/vnpay/return',
    cancelUrl: origin + '/thanh-toan/vnpay?ref=' + encodeURIComponent(row.ref),
    mcDate: new Date(new Date(row.created_at).getTime() + 7 * 3600000).toISOString().slice(0, 19).replace(/\D/g, ''),
  };
  const version = '2.1.0', locale = 'vn';
  const secureHash = sign([
    reqId, order.orderReference, order.orderInfo, tmnCode, t.issuerCode, t.scheme, t.recurringAmount,
    t.recurringFrequency, t.recurringNumberOfIsp, t.amount, t.totalIspAmount, t.currCode,
    '', '', c.forename, c.surname, c.mobile, c.email, c.address, c.city, c.country,
    ipAddr, agent, t.returnUrl, t.cancelUrl, version, locale, t.mcDate,
  ]);
  const result = await request('/payment/init', authorization, {
    reqId, tmnCode, order, transaction: t, customerInfo: c, ipAddr, userAgent: agent, version, locale, secureHash,
  });
  const { rspCode, rspMsg, transaction: tx, addData, dataKey } = result;
  if (typeof tx?.id !== 'string' || !/^\d{18}$/.test(tx.id) || String(tx.amount) !== String(t.amount) ||
      String(tx.feeAmount) !== String(offer.fee) ||
      tx.currCode !== 'VND' || typeof dataKey !== 'string' || !dataKey || dataKey.includes('|') ||
      !/^[a-f0-9]{128}$/i.test(result.secureHash || '')) throw new Error('Invalid ISP transaction');
  const expected = sign([rspCode, rspMsg, tx.id, tx.amount, tx.feeAmount, tx.currCode, addData, dataKey]);
  if (!crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(result.secureHash, 'hex'))) {
    throw new Error('Invalid ISP signature');
  }
  return { ispTxnId: tx.id, dataKey, tmnCode };
}

module.exports = { enabled, plans, init };
