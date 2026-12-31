'use strict';
const crypto = require('node:crypto');
const db = require('../common/db');
const {quote} = require('./vnpay');
const {publicLimiter, publicOrderLimiter, webhookLimiter} = require('./limiters');
const router = require('express').Router();
const {PAYOS_MODE, PAYOS_CLIENT_ID:client, PAYOS_API_KEY:key, PAYOS_CHECKSUM_KEY:checksum,
  PAYOS_PUBLIC_ORIGIN:origin} = process.env;
const live = PAYOS_MODE === 'live' && client && key && checksum &&
  /^https:\/\/[a-z0-9.-]+$/i.test(origin) && typeof require('./webhook').recordCredit === 'function';
const mode = live ? 'live' : PAYOS_MODE === 'local' ? 'local' : 'off';
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const merchant = live ? hash(client) : 'local';
const endpoint = 'https://api-merchant.payos.vn/v2/payment-requests';
function check(ok, message='Thông tin thanh toán không hợp lệ.', status=400) {
  if (!ok) throw Object.assign(new Error(message), {publicError:true,status});
}
function route(fn) {
  return async (req,res) => {
    res.set('Cache-Control','no-store');
    try {
      check(mode !== 'off','payOS chưa được bật.',404);
      res.json({ok:true,data:await fn(req)});
    } catch (e) {
      const message = e.publicError ? e.message : 'Chưa thể xác nhận giao dịch. Vui lòng kiểm tra lại.';
      res.status(e.publicError ? e.status || 400 : 503).json({ok:false,message,error:{message}});
    }
  };
}
function sign(data) {
  const sorted = obj => Object.fromEntries(Object.keys(obj).sort().map(k=>[k,obj[k]]));
  const text = Object.entries(sorted(data)).map(([k,v])=>{
    if (Array.isArray(v)) v = JSON.stringify(v.map(sorted));
    if (v == null || v === 'null' || v === 'undefined') v = '';
    return k+'='+v;
  }).join('&');
  return crypto.createHmac('sha256',checksum).update(text).digest();
}
function verified({data,signature}) {
  check(data && typeof signature === 'string' && /^[\da-f]{64}$/i.test(signature) &&
    crypto.timingSafeEqual(sign(data),Buffer.from(signature,'hex')), 'Chữ ký payOS không hợp lệ.',403);
  return data;
}
async function provider(row,create) {
  const options = {redirect:'error',signal:AbortSignal.timeout(9000),
    headers:{'x-client-id':client,'x-api-key':key,'Content-Type':'application/json'}};
  if (create) {
    const url = origin+'/thanh-toan/payos?ref='+row.ref;
    const fields = {orderCode:Number(row.order_code), amount:Number(row.amount),
      description:'B'+String(row.order_code).slice(-8),returnUrl:url,cancelUrl:url};
    options.method = 'POST';
    options.body = JSON.stringify({...fields,expiredAt:Math.floor(+new Date(row.expires_at)/1000),
      signature:sign(fields).toString('hex')});
  }
  const response = await fetch(create ? endpoint : endpoint+'/'+row.order_code,options);
  const body = await response.json();
  check(response.ok && body.code === '00','Chưa nhận được phản hồi hợp lệ từ payOS.',502);
  const d = verified(body);
  check(d.amount === Number(row.amount) && d.orderCode === Number(row.order_code));
  return d;
}
function view(r) {
  const expired = new Date(r.expires_at).getTime() <= Date.now();
  const state = !live && expired && r.state === 'PENDING' ? 'EXPIRED' : r.state;
  return {mode,ref:r.ref,orderCode:Number(r.order_code),amount:Number(r.amount),state,
    expires:r.expires_at,checkoutUrl:state==='PENDING' && !expired ? r.checkout_url : null};
}
async function lookup(c,ref,lock=false) {
  check(typeof ref==='string' && /^[a-f0-9]{32}$/.test(ref));
  const row = await c.get('SELECT * FROM payos_links WHERE ref=? AND mode=? AND merchant=?'+
    (lock?' FOR UPDATE':''),[ref,mode,merchant]);
  check(row,'Không tìm thấy phiên thanh toán.',404);
  return row;
}
async function payable(c,req) {
  const token = req.get('X-Lookup-Token');
  const {code,expectedTotal} = req.body;
  check(token && token.length<=128 && typeof code==='string' && code.length<=64,'Cần mã xác thực đơn hàng.',403);
  const order = await c.get('SELECT o.*,t.expires_at FROM orders o JOIN order_lookup_tokens t ON t.order_id=o.id WHERE (o.code=? OR o.lookup_code=?) AND t.token_hash=? FOR UPDATE OF o',[code,code,hash(token)]);
  check(order && order.expires_at && !db.isExpired(order.expires_at),'Không thể xác thực đơn hàng.',403);
  check(order.pay_method==='bank' && ['approved','in_progress','delivered'].includes(order.fulfillment_status) &&
    ['pending','approved','in_progress','done','partial'].includes(order.status));
  const balance = await require('./order-balance').orderBalance(order);
  check(balance.remain===expectedTotal && !balance.held_amount,'Số tiền cần thanh toán đã thay đổi.',409);
  const debt = await c.get("SELECT SUM(amount-paid) AS due FROM debts WHERE order_id=? AND type='receivable' AND status IN ('open','overdue')",[order.id]);
  check(Number(debt.due)===expectedTotal,'Đang chờ đối chiếu công nợ.',409);
  return order.id;
}
router.get('/config',publicLimiter,(_req,res)=>res.set('Cache-Control','no-store').json({ok:true,data:{mode}}));
router.post('/quote',publicLimiter,route(req=>{
  check(!live);
  return db.tx(c=>quote(c,req.body?.items));
}));
router.post('/create',publicOrderLimiter,route(async req=>{
  const {requestId,expectedTotal,items} = req.body || {};
  check(typeof requestId==='string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId));
  check(Number.isSafeInteger(expectedTotal) && expectedTotal>0);
  const row = await db.tx(async c=>{
    const order = live ? await payable(c,req) : null;
    const cart = live ? null : await quote(c,items);
    check(live || cart.total===expectedTotal,'Giá đã thay đổi. Vui lòng tải lại giỏ hàng.',409);
    const fingerprint = hash(JSON.stringify([merchant,order,cart,expectedTotal]));
    if (live) {
      const active = await c.get("SELECT * FROM payos_links WHERE order_id=? AND state IN ('PENDING','REVIEW')",[order]);
      if (active) {
        check(active.fingerprint===fingerprint,'Đơn hàng đang chờ đối soát.',409);
        return active;
      }
    }
    const r = await c.get("INSERT INTO payos_links(ref,request_id,order_code,order_id,mode,merchant,fingerprint,amount,expires_at) VALUES(?,?,?,?,?,?,?,?,now()+interval '15 minutes') ON CONFLICT(request_id) DO UPDATE SET request_id=excluded.request_id RETURNING *",
      [crypto.randomBytes(16).toString('hex'),requestId,crypto.randomInt(1e12,1e13),order,mode,merchant,fingerprint,expectedTotal]);
    check(r.fingerprint===fingerprint,'Mã yêu cầu đã được dùng.',409);
    return r;
  });
  if (!live || row.state!=='PENDING' || row.link_id) return view(row);
  let d;
  try { d = await provider(row,true); }
  catch { d = await provider(row,false); }
  const id = d.paymentLinkId || d.id;
  check(typeof id==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id));
  const url = 'https://pay.payos.vn/web/'+id;
  check((!d.checkoutUrl || d.checkoutUrl===url) && (!d.currency || d.currency==='VND'));
  await db.tx(c=>c.query('UPDATE payos_links SET link_id=?,checkout_url=? WHERE ref=? AND link_id IS NULL',[id,url,row.ref]));
  const saved = await lookup(db,row.ref);
  check(saved.link_id===id);
  return d.status==='PENDING' ? view(saved) : reconcile(saved);
}));
router.get('/status/:ref',publicLimiter,route(async req=>view(await lookup(db,req.params.ref))));
router.post('/simulate',publicOrderLimiter,route(req=>db.tx(async c=>{
  const {ref,outcome} = req.body || {};
  check(!live && ['PAID','CANCELLED'].includes(outcome));
  const row = await lookup(c,ref,true);
  if (view(row).state==='PENDING') {
    await c.query('UPDATE payos_links SET state=? WHERE ref=?',[outcome,ref]);
    row.state=outcome;
  }
  return view(row);
})));
async function reconcile(row,event) {
  if (row.state==='PAID' && (!event || event.reference===row.bank_ref)) return view(row);
  const data = await provider(row,false);
  check(row.link_id && data.id===row.link_id);
  return db.tx(async c=>{
    const r = await lookup(c,row.ref,true);
    if (r.state==='PAID' && (!event || event.reference===r.bank_ref)) return view(r);
    const [transfer] = Array.isArray(data.transactions) ? data.transactions : [];
    let state = 'REVIEW';
    let reference = r.bank_ref;
    if (!event && !data.amountPaid && ['PENDING','CANCELLED','EXPIRED'].includes(data.status) && r.state==='PENDING') {
      state=data.status;
    } else if (!reference && data.status==='PAID' && data.amountPaid===data.amount && data.amountRemaining===0 &&
      data.transactions?.length===1 && transfer?.amount===data.amount &&
      typeof transfer.reference==='string' && /^[\w./:-]{1,100}$/.test(transfer.reference) &&
      (!event || (event.amount===data.amount && event.reference===transfer.reference))) {
      const order = await c.get('SELECT code FROM orders WHERE id=?',[r.order_id]);
      const payload = {provider:'payos',method:'bank',currency:'VND',bank_ref:transfer.reference,
        order_code:order.code,amount:data.amount};
      const result = await require('./webhook').recordCredit(c,payload,data.amount,hash(JSON.stringify(payload)));
      reference=transfer.reference;
      if (result.allocated===data.amount && !result.unallocated) state='PAID';
    } else if (event && data.status==='PENDING' && !data.amountPaid) {
      check(false,'Đang chờ ngân hàng xác nhận.',503);
    }
    await c.query('UPDATE payos_links SET state=?,bank_ref=? WHERE ref=?',[state,reference,r.ref]);
    return view({...r,state});
  });
}
router.post('/reconcile',publicOrderLimiter,route(async req=>{
  check(live);
  return reconcile(await lookup(db,req.body?.ref));
}));
router.post('/webhook',webhookLimiter,route(async req=>{
  check(live);
  const d = verified(req.body || {});
  check(req.body.code==='00' && req.body.success===true && d.code==='00' && d.currency==='VND' &&
    Number.isSafeInteger(d.orderCode) && Number.isSafeInteger(d.amount) && d.amount>0);
  const row = await db.get("SELECT * FROM payos_links WHERE order_code=? AND merchant=? AND mode='live'",[d.orderCode,merchant]);
  if (!row) return {ignored:true};
  check(row.link_id && row.link_id===d.paymentLinkId,'Chưa khớp mã liên kết.',409);
  await reconcile(row,d);
  return {received:true};
}));
module.exports = router;
