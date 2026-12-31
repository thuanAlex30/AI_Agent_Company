'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

// Each node:test file runs in an isolated process. Never use deployment credentials.
const secret = 'unit-test-only-secret';
const origin = 'https://merchant.example';
process.env.VNPAY_TMN_CODE = 'TEST0001';
process.env.VNPAY_HASH_SECRET = secret;
process.env.VNPAY_PUBLIC_ORIGIN = origin;
const {buildUrl, verify, seal, open} = require('../src/public/vnpay-token');

const row = {
  ref: '9'.repeat(32), amount: '125000', created_at: new Date('2026-01-01T23:45:12Z'),
  owner_key: 'a'.repeat(64), channel: 'link01',
};
const token = 'Abc1'.repeat(16);
const ip = '::ffff:192.0.2.7';
const mac = data => crypto.createHmac('sha512', secret).update(data).digest('hex');

for (const type of ['01','02']) {
  test('pay_and_create signs sorted, form-encoded fields for card ' + type, () => {
    const url = new URL(buildUrl({row: {...row, channel: 'link' + type}, ip}));
    assert.equal(url.origin + url.pathname, 'https://sandbox.vnpayment.vn/token_ui/pay-create-token.html');
    const expected = [
      'vnp_amount=12500000', 'vnp_app_user_id=' + row.owner_key,
      'vnp_cancel_url=https%3A%2F%2Fmerchant.example%2Fthanh-toan%2Fvnpay%3Fref%3D' + row.ref,
      'vnp_card_type=' + type, 'vnp_command=pay_and_create', 'vnp_create_date=20260102064512',
      'vnp_curr_code=VND', 'vnp_ip_addr=192.0.2.7', 'vnp_locale=vn',
      'vnp_return_url=https%3A%2F%2Fmerchant.example%2Fapi%2Fpublic%2Fvnpay%2Freturn',
      'vnp_store_token=1', 'vnp_tmn_code=TEST0001', 'vnp_txn_desc=Thanh+toan+thu+' + row.ref,
      'vnp_txn_ref=' + row.ref, 'vnp_version=2.1.0',
    ].join('&');
    assert.equal(url.search, '?' + expected + '&vnp_secure_hash=' + mac(expected));
    assert.equal(verify(Object.fromEntries(url.searchParams)), false);
  });
}

test('token_pay sends only the saved token and omits card enrollment fields', () => {
  const url = new URL(buildUrl({row: {...row, channel: 'token'}, ip, token}));
  assert.equal(url.pathname, '/token_ui/payment-token.html');
  assert.equal(url.searchParams.get('vnp_command'), 'token_pay');
  assert.equal(url.searchParams.get('vnp_token'), token);
  assert.equal(url.searchParams.has('vnp_store_token'), false);
  assert.equal(url.searchParams.has('vnp_card_type'), false);
  const [data, hash] = url.search.slice(1).split('&vnp_secure_hash=');
  assert.equal(hash, mac(data));
});

test('invalid payment details fail before signing', () => {
  for (const bad of [{amount: 1.5}, {amount: 0}, {amount: 1e10}, {channel: 'token'},
    {channel: 'link03'}, {owner_key: ''}, {ref: 'a&b'}]) {
    assert.throws(() => buildUrl({row: {...row, ...bad}, ip}));
  }
});

test('verify accepts signed lower-case callback fields in any order and rejects tampering', () => {
  const signed = (command, merchant = 'TEST0001') => {
    const data = ['vnp_amount=12500000', 'vnp_app_user_id=' + row.owner_key, 'vnp_command=' + command,
      'vnp_curr_code=VND', 'vnp_response_code=00', 'vnp_tmn_code=' + merchant, 'vnp_token=' + token,
      'vnp_transaction_no=123456', 'vnp_transaction_status=00', 'vnp_txn_desc=Thanh+toan+thu',
      'vnp_txn_ref=' + row.ref].join('&');
    return {...Object.fromEntries([...new URLSearchParams(data)].reverse()), vnp_secure_hash: mac(data)};
  };
  const query = signed('pay_and_create');
  assert.equal(verify(query), true);
  assert.equal(verify(signed('token_pay')), true);
  assert.equal(verify(signed('token_pay', 'TEST0002')), false);
  assert.equal(verify(signed('token_remove')), false);
  for (const bad of [{vnp_amount: '1'}, {vnp_token: token.toLowerCase()}, {vnp_app_user_id: 'b'.repeat(64)},
    {vnp_txn_ref: [row.ref]}, {vnp_secure_hash: [query.vnp_secure_hash]}, {vnp_secure_hash: 'abc'},
    {vnp_ResponseCode: '00'}, {vnp_command: 'token_pay'}]) {
    assert.equal(verify({...query, ...bad}), false);
  }
});

test('vault randomizes ciphertext and authenticates both token and owner', () => {
  const encrypted = seal(token, row.owner_key);
  assert.equal(open(encrypted, row.owner_key), token);
  assert.notEqual(seal(token, row.owner_key), encrypted);
  assert.equal(encrypted.includes(token), false);
  assert.throws(() => seal('invalid', row.owner_key));
  assert.throws(() => open(encrypted, 'b'.repeat(64)));
  assert.throws(() => open(encrypted.slice(1), row.owner_key));
  for (const pos of [0, 12, 91]) {
    const bytes = Buffer.from(encrypted, 'base64url');
    bytes[pos] ^= 1;
    assert.throws(() => open(bytes.toString('base64url'), row.owner_key));
  }
});
