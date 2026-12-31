import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {
  checkout, checkoutState, pendingOrder, storageKey, readOrderReceipt, readCheckoutDraft, saveCheckoutDraft, clearCheckoutDraft,
} from '../src/services/checkout.js';
import {request} from '../src/services/http.js';

function storage() {
  const values = new Map();
  return {
    values, getItem:k=>values.get(k)??null,
    setItem:(k,v)=>values.set(k,v), removeItem:k=>values.delete(k)
  };
}
const response = data => new Response(JSON.stringify({ok:true,data}));

test('coordinated checkout retains the attempt until the confirmation is applied', async t => {
  const original = globalThis.fetch;
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  t.after(() => { globalThis.fetch = original; delete globalThis.localStorage; delete globalThis.sessionStorage; });
  let release, entered;
  const settling = new Promise(resolve => { release = resolve; });
  const applying = new Promise(resolve => { entered = resolve; });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return response({code:'confirmed',lookup_token:'receipt'}); };
  const confirmed = checkout(7, {expected_account:7}, () => 'cart', () => true, async result => {
    entered();
    await settling;
    return result.acknowledge();
  });
  await applying;
  assert.equal(pendingOrder(7), true);
  await assert.rejects(checkout(7, null, () => 'cart'), {code:'OTHER_TAB'});
  release();
  assert.equal((await confirmed).receiptSaved, true);
  assert.equal(pendingOrder(7), false);
  assert.equal(calls, 1);
});

test('automatic cart cleanup preserves newer revisions and requires a cross-tab lock', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const navigator = { locks: { request: async (name, options, run) => run({ name }) } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigator });
  globalThis.window = new EventTarget();
  globalThis.localStorage = storage();
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
    delete globalThis.window;
    delete globalThis.localStorage;
  });
  const { addToCart, getCart, getCartVersion, clearCartIfUnchanged } = await import('../src/store/cart.js');
  await addToCart('coffee');
  const ordered = getCart(), revision = getCartVersion();
  localStorage.setItem('bizops-cart-revision', 'new-tab-mutation');
  assert.equal(await clearCartIfUnchanged(ordered, '', revision, () => true), false);
  assert.deepEqual(getCart(), [{sku:'coffee',qty:1}]);
  const latest = getCartVersion();
  delete navigator.locks;
  assert.equal(await clearCartIfUnchanged(ordered, '', latest, () => true), false);
  navigator.locks = { request: async (name, options, run) => run({ name }) };
  assert.equal(await clearCartIfUnchanged(ordered, '', latest, () => false), false);
  assert.equal(await clearCartIfUnchanged(ordered, '', latest, () => true), true);
  assert.deepEqual(getCart(), []);
});

test('cart changes are isolated across accounts including delayed writes and checkout handoff', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = new EventTarget();
  globalThis.localStorage = storage();
  let queued;
  const navigator = {};
  Object.defineProperty(globalThis, 'navigator', { configurable:true, value:navigator });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis,'navigator',descriptor);
    else delete globalThis.navigator;
    delete globalThis.window;
    delete globalThis.localStorage;
  });
  const {addToCart, getCart, getCoupon, setCoupon, selectCartAccount} = await import('../src/store/cart.js');
  await addToCart('guest');
  await setCoupon('tea');
  selectCartAccount(7, {resumeCheckout:true});
  assert.deepEqual(getCart(), [{sku:'guest',qty:1}]);
  assert.equal(getCoupon(), 'TEA');
  navigator.locks = { request: (_, __, run) => new Promise(resolve => { queued = () => resolve(run({})); }) };
  const late = addToCart('stale');
  selectCartAccount(8);
  queued();
  assert.equal(await late, false);
  assert.deepEqual(getCart(), []);
  assert.equal(getCoupon(), '');
  selectCartAccount(7);
  assert.deepEqual(getCart(), [{sku:'guest',qty:1}]);
  selectCartAccount(null);
  assert.deepEqual(getCart(), []);
});

test('queued quantity steps use the latest cart and enforce the product limit', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const queued = [];
  const navigator = {};
  Object.defineProperty(globalThis, 'navigator', { configurable:true, value:navigator });
  globalThis.window = new EventTarget();
  globalThis.localStorage = storage();
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
    delete globalThis.window;
    delete globalThis.localStorage;
  });
  const {addToCart, getCart, stepQty} = await import('../src/store/cart.js');
  await addToCart('coffee');
  navigator.locks = {request: (_, __, run) => new Promise(resolve => queued.push(() => resolve(run({}))))};

  const steps = [stepQty('coffee', 1, 4), stepQty('coffee', 1, 4), stepQty('coffee', 1, 4)];
  localStorage.setItem('bizops-cart-v1', JSON.stringify([{sku:'coffee',qty:2}]));
  queued.forEach(run => run());

  assert.deepEqual(await Promise.all(steps), [true, true, false]);
  assert.deepEqual(getCart(), [{sku:'coffee',qty:4}]);
});

test('checkout handoff reads the newest guest cart and preserves a concurrently populated account', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const queued = [];
  globalThis.window = new EventTarget();
  globalThis.localStorage = storage();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    locks: { request: (_, __, run) => new Promise(resolve => queued.push(() => resolve(run({})))) },
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
    delete globalThis.window;
    delete globalThis.localStorage;
  });
  const { getCart, selectCartAccount } = await import('../src/store/cart.js');
  selectCartAccount(null);
  selectCartAccount(7, { resumeCheckout: true });
  localStorage.setItem('bizops-cart-v1', JSON.stringify([{sku:'fresh-guest',qty:2}]));
  localStorage.setItem('bizops-cart-revision', 'newer-guest');
  localStorage.setItem('bizops-cart-v1:7', JSON.stringify([{sku:'other-tab',qty:1}]));
  queued.shift()();
  assert.deepEqual(getCart(), [{sku:'other-tab',qty:1}]);
  assert.equal(localStorage.getItem('bizops-cart-revision'), 'newer-guest');

  selectCartAccount(null);
  selectCartAccount(8, { resumeCheckout: true });
  localStorage.setItem('bizops-cart-v1', JSON.stringify([{sku:'fresh-guest',qty:3}]));
  localStorage.setItem('bizops-cart-revision', 'latest-guest');
  queued.shift()();
  assert.deepEqual(getCart(), [{sku:'fresh-guest',qty:3}]);
  assert.equal(localStorage.getItem('bizops-cart-v1'), null);
  selectCartAccount(null);
});

test('storefront renders and multiplies whole đồng without rounding unsafe values', async () => {
  const { fmtVND, lineAmount } = await import('../src/utils/format.js');
  assert.equal(fmtVND(lineAmount('9007199254740993', 2)), '18.014.398.509.481.986đ');
  assert.equal(fmtVND(9007199254740992), '—');
  assert.equal(fmtVND('0'), '0đ');
  assert.equal(fmtVND(null), '—');
});

test('checkout refresh restores a draft within its tab and current account', t => {
  globalThis.sessionStorage = storage();
  globalThis.localStorage = storage();
  t.after(() => { delete globalThis.sessionStorage; delete globalThis.localStorage; });
  const draft = { name: 'Khach E2E', pay_method: 'cash', delivery_type: 'delivery', shipping_method: 'standard' };
  saveCheckoutDraft(7, draft);
  assert.deepEqual(readCheckoutDraft(7), draft);
  assert.equal(readCheckoutDraft(null), null);
  assert.equal(readCheckoutDraft(8), null);
  assert.equal(localStorage.values.size, 0);
  clearCheckoutDraft(7);
  assert.equal(readCheckoutDraft(7), null);
});

test('guest storefront bootstrap does not request protected session endpoints', async t => {
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; return response({}); };
  t.after(() => { globalThis.fetch = original; });
  const { bootAuth } = await import('../src/store/auth.js');
  await bootAuth();
  assert.equal(requests, 0);
});

test('lost response reconciles the original attempt without persisting contacts or clearing a new cart',async t=>{
  if (!globalThis.crypto) globalThis.crypto=webcrypto;
  globalThis.localStorage=storage();
  globalThis.sessionStorage=storage();
  const original = globalThis.fetch;
  t.after(()=>{globalThis.fetch=original; delete globalThis.localStorage; delete globalThis.sessionStorage;});
  const payload={name:'Private recipient',expected_account:null};
  let key;
  globalThis.fetch=async(path,opts)=>{
    key=opts.headers.get('Idempotency-Key');
    throw new TypeError('offline');
  };
  await assert.rejects(checkout(null,payload,()=> 'first'),{code:'NETWORK'});
  assert.equal(pendingOrder(null),true);
  assert.equal(pendingOrder(1),false);
  assert.ok(!Array.from(localStorage.values.values()).join('').includes(payload.name));
  let call;
  globalThis.fetch=async(path,opts)=>{
    call={path,opts};
    return response({code:'confirmed',lookup_token:'lookup'});
  };
  const result=await checkout(null,null,()=> 'changed');
  assert.equal(call.path,'/api/public/orders/reconcile');
  assert.equal(call.opts.headers.get('Idempotency-Key'),key);
  assert.equal(result.unchanged,false);
  assert.equal(pendingOrder(null),true);
  result.acknowledge();
  assert.equal(pendingOrder(null),false);
  assert.equal(readOrderReceipt(null,'confirmed'),'lookup');
  assert.equal(readOrderReceipt(1,'confirmed'),'');
});

test('a successful response after leaving checkout stays recoverable until acknowledged', async t => {
  if (!globalThis.crypto) globalThis.crypto=webcrypto;
  globalThis.localStorage=storage();
  globalThis.sessionStorage=storage();
  const original=globalThis.fetch;
  t.after(()=>{ globalThis.fetch=original; delete globalThis.localStorage; delete globalThis.sessionStorage; });
  const calls=[];
  globalThis.fetch=async(path,opts)=>{
    calls.push([path,opts.headers.get('Idempotency-Key')]);
    return response({code:'placed',lookup_token:'receipt'});
  };
  const first=await checkout(7,{expected_account:7},()=> 'cart');
  assert.equal(pendingOrder(7),true);
  assert.equal(readOrderReceipt(7,'placed'),'');
  const recovered=await checkout(7,null,()=> 'cart');
  assert.deepEqual(calls,[['/api/public/orders',calls[0][1]],['/api/public/orders/reconcile',calls[0][1]]]);
  assert.equal(recovered.unchanged,true);
  recovered.acknowledge();
  assert.equal(pendingOrder(7),false);
  assert.equal(readOrderReceipt(7,'placed'),'receipt');
  assert.equal(readOrderReceipt(null,'placed'),'');
  await checkout(7,{expected_account:7},()=> 'new cart');
  first.acknowledge();
  assert.equal(pendingOrder(7),true);
});

test('checkout retains proofs for uncertain conflicts and releases definitive quote rejections', async t => {
  if (!globalThis.crypto) globalThis.crypto=webcrypto;
  globalThis.localStorage=storage();
  const original=globalThis.fetch;
  t.after(()=>{ globalThis.fetch=original; delete globalThis.localStorage; });
  const rejectWith = (code, status) => new Response(JSON.stringify({ok:false,error:{code}}),{status});
  globalThis.fetch=async()=>rejectWith('CONFLICT',409);
  await assert.rejects(checkout(null,{},()=> 'cart'),{code:'CONFLICT'});
  assert.equal(pendingOrder(null),true);
  globalThis.fetch=async()=>rejectWith('QUOTE_CHANGED',409);
  await assert.rejects(checkout(7,{expected_account:7},()=> 'cart'),{code:'QUOTE_CHANGED'});
  assert.equal(pendingOrder(7),false);
});

test('aborting one consumer does not cancel shared public GET',async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  let finish, count=0;
  globalThis.fetch=()=>new Promise(resolve=>{count++;finish=resolve;});
  const ctrl=new AbortController();
  const first=request('/api/public/products',{signal:ctrl.signal});
  const second=request('/api/public/products');
  ctrl.abort();
  await assert.rejects(first,{code:'ABORTED'});
  finish(response({items:[]}));
  assert.deepEqual(await second,{items:[]});
  assert.equal(count,1);
});

test('invalid JSON, HTTP 503 and Retry-After dates retain their meaning',async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  const send=()=>request('/api/public/orders',{method:'POST'});
  globalThis.fetch=async()=>new Response('invalid');
  await assert.rejects(send(),{code:'INVALID_RESPONSE'});
  globalThis.fetch=async()=>new Response('unavailable',{status:503});
  await assert.rejects(send(),{status:503});
  globalThis.fetch=async()=>new Response('',{status:429,headers:{'Retry-After':new Date(Date.now()+60000).toUTCString()}});
  await assert.rejects(send(),e=>e.status===429 && e.retryAfter>0 && e.retryAfter<=60);
});

test('concurrent checkout rejects the second submit and only sends one request', async t => {
  const original = globalThis.fetch;
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  t.after(() => { globalThis.fetch = original; delete globalThis.localStorage; delete globalThis.sessionStorage; });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return response({code:'ok', lookup_token:'receipt'}); };
  const submitted = checkout(8, {expected_account:8}, () => 'cart');
  await assert.rejects(checkout(8, {expected_account:8}, () => 'cart'), {code:'OTHER_TAB'});
  const result = await submitted;
  assert.equal(calls,1);
  assert.equal(pendingOrder(8), true);
  result.acknowledge();
  assert.equal(pendingOrder(8), false);
});

test('receipt storage failure preserves the proof while this tab can still show the confirmation', async t => {
  const original = globalThis.fetch;
  globalThis.localStorage = storage();
  globalThis.sessionStorage = { ...storage(), setItem() { throw new DOMException('Quota', 'QuotaExceededError'); } };
  t.after(() => { globalThis.fetch = original; delete globalThis.localStorage; delete globalThis.sessionStorage; });
  const calls = [];
  globalThis.fetch = async (path, opts) => {
    calls.push([path, opts.headers.get('Idempotency-Key')]);
    return response({ code: 'placed', lookup_token: 'private-token' });
  };
  const basket = () => 'cart';
  const result = await checkout(5, { expected_account: 5 }, basket);
  assert.equal(result.acknowledge(), false);
  assert.equal(readOrderReceipt(5, 'placed'), 'private-token');
  assert.equal(readOrderReceipt(6, 'placed'), '');
  assert.equal(pendingOrder(5), true);
  assert.ok(!localStorage.getItem(storageKey(5)).includes('private-token'));
  await assert.rejects(checkout(5, { expected_account: 5 }, basket), { code: 'OTHER_TAB' });

  globalThis.sessionStorage = storage();
  const resumed = await checkout(5, null, basket);
  assert.equal(resumed.acknowledge(), true);
  assert.equal(pendingOrder(5), false);
  assert.deepEqual(calls, [['/api/public/orders', calls[0][1]], ['/api/public/orders/reconcile', calls[0][1]]]);
});

test('checkout blocks without durable storage or a readable pending proof', async t => {
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; return response({}); };
  globalThis.localStorage = { ...storage(), setItem() { throw new DOMException('Quota', 'QuotaExceededError'); } };
  t.after(() => { globalThis.fetch = original; delete globalThis.localStorage; });
  const payload = { expected_account: 5 };
  await assert.rejects(checkout(5, payload, () => 'cart'), { code: 'CHECKOUT_STORAGE' });
  globalThis.localStorage = storage();
  localStorage.setItem(storageKey(5), '{broken');
  assert.equal(checkoutState(5), 'unreadable');
  await assert.rejects(checkout(5, null, () => 'cart'), { code: 'CHECKOUT_PROOF' });
  await assert.rejects(checkout(5, payload, () => 'cart'), { code: 'CHECKOUT_PROOF' });
  assert.equal(localStorage.getItem(storageKey(5)), '{broken');
  assert.equal(requests, 0);
});

test('pending refunds and payment failures remain distinct from fulfillment', async () => {
  const {paymentStatusVN} = await import('../src/utils/format.js');
  const {ongoing} = await import('../src/hooks/useOrderWatch.js');
  assert.equal(ongoing({status:'cancelled', refund_queued:1000}), true);
  assert.equal(ongoing({timeline:{complete:true}, held_amount:'1'}), true);
  assert.match(paymentStatusVN('failed'), /Thanh toán/);
  assert.match(paymentStatusVN('pending'), /thanh toán/);
  assert.match(paymentStatusVN('expired'), /hết hạn/);
  assert.match(paymentStatusVN(null), /Chưa xác định/);
});

test('watch distinguishes payment and fulfillment and respects retry-after', async () => {
  const {ongoing, retryWindow} = await import('../src/hooks/useOrderWatch.js');
  assert.equal(ongoing(null),false);
  assert.equal(ongoing({payment_status:'paid', fulfillment_status:'shipping'}),true);
  assert.equal(ongoing({payment_status:'unpaid', fulfillment_status:'delivered'}),true);
  assert.equal(ongoing({payment_status:'paid', fulfillment_status:'delivered'}),false);
  assert.equal(ongoing({status:'cancelled'}),false);
  const before = Date.now();
  assert.ok(retryWindow(null, {retryAfter:700}).until >= before + 700000);
});
