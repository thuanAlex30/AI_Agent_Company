'use strict';
const crypto = require('node:crypto');
const { isIP } = require('node:net');

const gateway = 'https://sandbox.vnpayment.vn/token_ui/';
const tmn = process.env.VNPAY_TMN_CODE;
const secret = process.env.VNPAY_HASH_SECRET;
const origin = process.env.VNPAY_PUBLIC_ORIGIN;
const configured = /^[a-z0-9]{8}$/i.test(tmn || '') && secret?.length >= 16;
const validOwner = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const validToken = value => typeof value === 'string' && /^[a-z0-9]{64}$/i.test(value);

// TOKEN 2.1.0 uses lower-case names. Sign the exact sorted form sent to VNPAY.
function serialize(fields) {
  const params = new URLSearchParams(fields);
  params.sort();
  return params.toString();
}
function sign(data) {
  return crypto.createHmac('sha512', secret).update(data).digest();
}

function buildUrl({row, ip, token}) {
  if (!configured || !/^https:\/\/[\w.-]+(?::\d+)?$/.test(origin || '')) throw new Error('Invalid VNPAY configuration');
  const reuse = row.channel === 'token';
  const address = ip.replace(/^::ffff:/i, '');
  const amount = Number(row.amount);
  if (!validOwner(row.owner_key) || !/^[a-z0-9]{1,100}$/i.test(row.ref || '') ||
      !isIP(address) || !Number.isSafeInteger(amount) || amount < 1 || amount > 9999999999 ||
      (reuse ? !validToken(token) : !['link01','link02'].includes(row.channel))) {
    throw new Error('Invalid VNPAY token payment');
  }
  const created = new Date(new Date(row.created_at).getTime() + 7 * 3600000);
  const fields = {
    vnp_version: '2.1.0', vnp_command: reuse ? 'token_pay' : 'pay_and_create',
    vnp_tmn_code: tmn, vnp_app_user_id: row.owner_key, vnp_locale: 'vn',
    vnp_txn_ref: row.ref, vnp_txn_desc: 'Thanh toan thu ' + row.ref,
    vnp_amount: String(amount * 100), vnp_curr_code: 'VND', vnp_ip_addr: address,
    vnp_create_date: created.toISOString().slice(0,19).replace(/\D/g,''),
    vnp_return_url: origin + '/api/public/vnpay/return',
    vnp_cancel_url: origin + '/thanh-toan/vnpay?ref=' + row.ref,
  };
  if (reuse) fields.vnp_token = token;
  else {
    fields.vnp_card_type = row.channel.slice(-2);
    fields.vnp_store_token = '1';
  }
  const data = serialize(fields);
  const path = reuse ? 'payment-token.html' : 'pay-create-token.html';
  return gateway + path + '?' + data + '&vnp_secure_hash=' + sign(data).toString('hex');
}

function verify(query) {
  if (!configured || !query || typeof query !== 'object') return false;
  const {vnp_secure_hash: hash, ...fields} = query;
  if (typeof hash !== 'string' || !/^[a-f0-9]{128}$/i.test(hash) || fields.vnp_tmn_code !== tmn ||
      !['pay_and_create','token_pay'].includes(fields.vnp_command) ||
      typeof fields.vnp_response_code !== 'string' || !/^\d{2}$/.test(fields.vnp_response_code) ||
      Object.entries(fields).some(([k,v]) => !/^vnp_[a-z0-9_]+$/.test(k) || typeof v !== 'string')) return false;
  return crypto.timingSafeEqual(sign(serialize(fields)), Buffer.from(hash, 'hex'));
}

// Derive a sandbox-only encryption key independent of the wire MAC.
function vaultKey(ownerKey) {
  if (!configured || !validOwner(ownerKey)) throw new Error('Invalid VNPAY vault context');
  return crypto.hkdfSync('sha256', secret, tmn, 'vnpay/sandbox/token/v1', 32);
}
function seal(token, ownerKey) {
  if (!validToken(token)) throw new Error('Invalid VNPAY token');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', vaultKey(ownerKey), iv);
  cipher.setAAD(Buffer.from(ownerKey));
  const body = Buffer.concat([cipher.update(token, 'ascii'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
}
function open(cipher, ownerKey) {
  const data = Buffer.from(cipher, 'base64url');
  // 12-byte nonce, 64-byte token, 16-byte authentication tag.
  if (data.length !== 92 || data.toString('base64url') !== cipher) throw new Error('Invalid VNPAY ciphertext');
  const decipher = crypto.createDecipheriv('aes-256-gcm', vaultKey(ownerKey), data.subarray(0,12));
  decipher.setAAD(Buffer.from(ownerKey));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(12,-16)), decipher.final()]).toString('ascii');
}

async function remove(ownerKey, cipher, serverIp) {
  const ip = serverIp.replace(/^::ffff:/i, '');
  if (!configured || !isIP(ip)) throw Error('Invalid token removal configuration');
  const fields = {
    vnp_version:'2.1.0', vnp_command:'token_remove', vnp_tmn_code:tmn,
    vnp_app_user_id:ownerKey, vnp_token:open(cipher,ownerKey),
    vnp_txn_ref:crypto.randomBytes(16).toString('hex'), vnp_txn_desc:'Xoa lien ket thu',
    vnp_create_date:new Date(Date.now()+7*3600000).toISOString().slice(0,19).replace(/\D/g,''),
    vnp_ip_addr:ip,
  };
  const data=serialize(fields);
  const res=await fetch(gateway+'remove-token.html?'+data+'&vnp_secure_hash='+sign(data).toString('hex'),{
    redirect:'error',signal:AbortSignal.timeout(8000),cache:'no-store'
  });
  return res.ok && (await res.json()).vnp_response_code==='00';
}

module.exports = {buildUrl, verify, seal, open, remove};
