import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {checkout,pendingOrder} from '../src/services/checkout.js';
import {request} from '../src/services/http.js';

function storage() {
  const values = new Map();
  return {
    values, getItem:k=>values.get(k)??null,
    setItem:(k,v)=>values.set(k,v), removeItem:k=>values.delete(k)
  };
}
const response = data => new Response(JSON.stringify({ok:true,data}));

test('lost response reconciles the original attempt without persisting contacts or clearing a new cart',async t=>{
  if (!globalThis.crypto) globalThis.crypto=webcrypto;
  globalThis.localStorage=storage();
  globalThis.sessionStorage=storage();
  const original = globalThis.fetch;
  t.after(()=>{globalThis.fetch=original; delete globalThis.localStorage; delete globalThis.sessionStorage;});
  const payload={name:'Private recipient',expected_account:null};
  let key;
  globalThis.fetch=async(path,opts)=>{
    key=opts.headers['Idempotency-Key'];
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
  assert.equal(call.opts.headers['Idempotency-Key'],key);
  assert.equal(result.unchanged,false);
  assert.equal(pendingOrder(null),false);
  assert.equal(sessionStorage.getItem('bizops-lookup:confirmed'),'lookup');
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
