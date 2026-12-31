'use strict';
const crypto = require('node:crypto');
const express = require('express');
const db = require('../common/db');
const { resolvePrice } = require('./price');
const { publicLimiter, publicOrderLimiter, webhookLimiter } = require('./limiters');
const token = require('./vnpay-token');
const isp = require('./vnpay-installment');
const router = express.Router();
const mode = process.env.VNPAY_DEMO_MODE;
const local = mode === 'local';
const tmn = local ? 'LOCALPAY' : process.env.VNPAY_TMN_CODE;
const key = local ? crypto.randomBytes(32) : process.env.VNPAY_HASH_SECRET;
const origin = process.env.VNPAY_PUBLIC_ORIGIN || '';
const enabled = local || (mode === 'sandbox' && /^[A-Za-z0-9]{8}$/.test(tmn || '') &&
  key?.length >= 16 && /^https:\/\/[\w.-]+(?::\d+)?$/.test(origin));
const base = '/api/public/vnpay';
const gateway = 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html';
const encode = s => encodeURIComponent(s).replace(/%20/g, '+');
const serialize = fields => Object.keys(fields).sort().map(k => encode(k)+'='+encode(fields[k])).join('&');
const sign = fields => crypto.createHmac('sha512', key).update(serialize(fields)).digest('hex');
function verify(query) {
  const {vnp_SecureHash: hash, vnp_SecureHashType: _hashType, ...fields} = query;
  if (typeof hash !== 'string' || !/^[a-f0-9]{128}$/i.test(hash) ||
    Object.entries(fields).some(([k,v])=>!/^vnp_[A-Za-z0-9]+$/.test(k) || typeof v !== 'string')) return false;
  return fields.vnp_TmnCode === tmn && crypto.timingSafeEqual(Buffer.from(sign(fields),'hex'),Buffer.from(hash,'hex'));
}
function vnTime(date) {
  return new Date(new Date(date).getTime()+7*3600000).toISOString().slice(0,19).replace(/\D/g,'');
}
function paymentUrl(row, ip) {
  const fields = {
    vnp_Version:'2.1.0', vnp_Command:'pay', vnp_TmnCode:tmn, vnp_CurrCode:'VND', vnp_Locale:'vn',
    vnp_Amount:String(Number(row.amount)*100), vnp_TxnRef:row.ref,
    vnp_OrderInfo:'Thanh toan thu '+row.ref, vnp_OrderType:'other',
    vnp_ReturnUrl:origin+base+'/return', vnp_IpAddr:ip.replace(/^::ffff:/,''),
    vnp_CreateDate:vnTime(row.created_at), vnp_ExpireDate:vnTime(row.expires_at),
  };
  if (row.channel !== 'auto') fields.vnp_BankCode=row.channel;
  return gateway+'?'+serialize(fields)+'&vnp_SecureHash='+sign(fields);
}
function reject(message) { throw Object.assign(new Error(message), {publicError:true}); }
async function quote(c, items) {
  if (!Array.isArray(items) || !items.length || items.length>20) reject('Giỏ hàng không hợp lệ.');
  const needs = new Map(), lines = [], seen = new Set();
  let total = 0;
  for (const item of items) {
    const {sku,qty} = item || {};
    if (typeof sku!=='string' || !sku || sku.length>32 || seen.has(sku) || !Number.isInteger(qty) || qty<1 || qty>100) reject('Mã món hoặc số lượng không hợp lệ.');
    seen.add(sku);
    const p = await c.get('SELECT name,price,is_combo FROM products WHERE sku=? AND is_published IS TRUE',[sku]);
    if (!p) reject('Món không còn trong thực đơn.');
    const price = Number((await resolvePrice(sku,p.price,'web',c)).price);
    if (!Number.isSafeInteger(price) || price<=0) reject('Giá món chưa hợp lệ.');
    total += price*qty;
    const parts = p.is_combo ? await c.query('SELECT child_sku,qty FROM product_combos WHERE parent_sku=?',[sku]) : [{child_sku:sku,qty:1}];
    if (!parts.length) reject('Combo chưa đủ thành phần.');
    for (const part of parts) needs.set(part.child_sku,(needs.get(part.child_sku)||0)+qty*Number(part.qty));
    lines.push({sku,name:p.name,qty,unit_price:price,line_total:price*qty});
  }
  if (!local && total < 5000) reject('VNPAY yêu cầu tối thiểu 5.000 đồng.');
  if (!Number.isSafeInteger(total) || total>9999999999) reject('Tổng tiền vượt giới hạn.');
  for (const [sku,qty] of needs) {
    const stock = await c.get('SELECT COALESCE(SUM(qty),0) AS n FROM stock_moves WHERE product_sku=?',[sku]);
    if (Number(stock.n)<qty) reject('Không đủ số lượng cho món lẻ và combo đã chọn.');
  }
  return {items:lines,total,subtotal:total,discount:0};
}
const wrap = handler => async (req,res) => {
  try { return await handler(req,res); }
  catch (err) {
    if (res.headersSent) return;
    return res.status(err.publicError ? 400 : 503).json({ok:false,error:{code:'DEMO',message:err.publicError ? err.message : 'Chưa thể xử lý thanh toán thử.'}});
  }
};
const result = (res,data) => res.json({ok:true,data});
const validRef = s => typeof s==='string' && /^[a-f0-9]{32}$/.test(s);
const callback = (RspCode,Message) => ({RspCode,Message});

const payChannels = ['auto','VNPAYQR','VNBANK','INTCARD'];
const linkChannels = ['link01','link02'];
const tokenChannel = ch => linkChannels.includes(ch) || ch === 'token';
const profileCookie = local ? 'vn_trial' : '__Host-vn_trial';
const profileTime = 30*60*1000;
const randomRef = () => crypto.randomBytes(16).toString('hex');
const ownerKey = raw => crypto.createHash('sha256').update(mode+':'+tmn+':'+raw).digest('hex');
function owner(req) {
  const raw = req.cookies?.[profileCookie];
  return validRef(raw) ? ownerKey(raw) : null;
}
async function profile(c,id) {
  if (!id) return null;
  return c.get('SELECT * FROM vnpay_trial_profiles WHERE owner_key=? AND expires_at>now()',[id]);
}
function receiptMatches(row,req) {
  return row && (!row.owner_key || row.owner_key===owner(req));
}
async function receipt(c,ref) {
  if (!validRef(ref)) return null;
  const row = await c.get('SELECT * FROM vnpay_sandbox WHERE ref=? AND mode=? FOR UPDATE',[ref,mode]);
  if (row?.merchant && row.merchant!==tmn) return null;
  if (row?.state==='pending' && new Date(row.expires_at)<=new Date()) {
    await c.query("UPDATE vnpay_sandbox SET state='expired',resolved_at=now() WHERE ref=?",[ref]);
    row.state='expired';
  }
  return row;
}
function callbackFields(q) {
  if (q.vnp_secure_hash != null) {
    if (!token.verify(q)) return null;
    return {vnp_TxnRef:q.vnp_txn_ref,vnp_Amount:q.vnp_amount,vnp_ResponseCode:q.vnp_response_code,
      vnp_TransactionStatus:q.vnp_transaction_status,vnp_TransactionNo:q.vnp_transaction_no,
      vnp_PayDate:q.vnp_pay_date,vnp_BankCode:q.vnp_bank_code,tokenFields:q};
  }
  return verify(q) ? q : null;
}
function matches(row,p) {
  if (!row || p.vnp_Amount!==String(Number(row.amount)*100)) return false;
  const t=p.tokenFields;
  if (tokenChannel(row.channel)) {
    return t && t.vnp_tmn_code===tmn && t.vnp_app_user_id===row.owner_key &&
      t.vnp_command===(row.channel==='token'?'token_pay':'pay_and_create') &&
      (local || t.vnp_curr_code==='VND');
  }
  return !t;
}
async function settle(c,p,source) {
  if (!p) return callback('97','Invalid signature');
  const row = await receipt(c,p.vnp_TxnRef);
  if (!row) return callback('01','Order not found');
  if (!matches(row,p)) return callback('04','Invalid amount or payment channel');
  const code=p.vnp_ResponseCode, status=p.vnp_TransactionStatus;
  const success = code==='00' && status==='00';
  const paidAt=p.vnp_PayDate || '';
  if (row.state!=='pending' && !(row.state==='expired' && !local && success &&
    /^\d{14}$/.test(paidAt) && paidAt>=vnTime(row.created_at) && paidAt<=vnTime(row.expires_at))) {
    return callback('02','Order already confirmed');
  }
  if (!/^\d{2}$/.test(code || '') || !/^\d{2}$/.test(status || '') ||
      (paidAt && !/^\d{14}$/.test(paidAt)) || (success && !/^[1-9]\d{0,14}$/.test(p.vnp_TransactionNo || ''))) {
    return callback('99','Invalid data');
  }
  if (status==='01' || ['05','06','07','09'].includes(status)) return callback('99','Processing');
  const state=success?'success':code==='24'?'cancelled':'failed';
  if (success && linkChannels.includes(row.channel)) {
    const raw = p.tokenFields.vnp_token;
    if (typeof raw==='string' && /^[a-zA-Z0-9]{64}$/.test(raw)) {
      const encrypted=local ? 'simulated' : token.seal(raw,row.owner_key);
      await c.query('UPDATE vnpay_trial_profiles SET saved_token=? WHERE owner_key=? AND link_ref=? AND expires_at>now()',[encrypted,row.owner_key,row.ref]);
    }
  }
  await c.query('UPDATE vnpay_sandbox SET state=?,response_code=?,transaction_no=?,resolved_at=now(),bank_code=?,pay_date=?,confirmed_by=? WHERE ref=?',
    [state,code,p.vnp_TransactionNo||null,p.vnp_BankCode||null,paidAt||null,source,row.ref]);
  return callback('00','Confirm success');
}

function localPlans(amount) {
  return [3,6].map(periods=>({id:'local'+periods,issuerName:'Ngân hàng mô phỏng',issuerCode:'LOCAL',
    scheme:'VISA',periods,frequency:'MONTHLY',recurringAmount:Math.floor(amount/periods),total:amount,fee:0}));
}
router.use((req,res,next)=>{
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  if (req.method==='POST' && (!req.is('application/json') || req.get('sec-fetch-site')==='cross-site')) return res.sendStatus(403);
  next();
});
router.get('/config',publicLimiter,wrap(async(req,res)=>{
  if (!enabled) return result(res,{mode:'off',channels:[],hasToken:false});
  let id=owner(req);
  if (!id) {
    const raw=randomRef();
    res.cookie(profileCookie,raw,{httpOnly:true,secure:!local,sameSite:'lax',path:'/',maxAge:profileTime});
    id=ownerKey(raw);
  }
  const hasToken=!!(await profile(db,id))?.saved_token;
  const channels=[...payChannels,...linkChannels];
  if (hasToken) channels.push('token');
  if (local || isp.enabled()) channels.push('installment');
  return result(res,{mode,channels,hasToken});
}));
router.use((_req,res,next)=>enabled ? next() : res.sendStatus(404));
router.post('/forget',publicOrderLimiter,wrap(async(req,res)=>{
  const id=owner(req);
  if (id && !local && req.body?.revoke===true) {
    const saved=await profile(db,id);
    if (!saved?.saved_token || !await token.remove(id,saved.saved_token,req.socket.localAddress)) reject('VNPAY chưa xác nhận hủy liên kết.');
    const removed=await db.query('DELETE FROM vnpay_trial_profiles WHERE owner_key=? AND saved_token=? AND link_ref=? RETURNING owner_key',[id,saved.saved_token,saved.link_ref]);
    if (!removed.length) reject('Phiên lưu thẻ đã thay đổi. Vui lòng tải lại trang.');
  } else if (id) await db.query('DELETE FROM vnpay_trial_profiles WHERE owner_key=?',[id]);
  res.clearCookie(profileCookie,{path:'/',secure:!local,httpOnly:true,sameSite:'lax'});
  return result(res,{forgotten:true});
}));
router.post('/quote',publicLimiter,wrap(async(req,res)=>result(res,await db.tx(c=>quote(c,req.body?.items)))));
router.post('/plans',publicOrderLimiter,wrap(async(req,res)=>{
  if (!local && !isp.enabled()) return res.sendStatus(404);
  const {total}=await db.tx(c=>quote(c,req.body?.items));
  return result(res,{plans:local ? localPlans(total) : await isp.plans(total)});
}));
router.post('/create',publicOrderLimiter,wrap(async(req,res)=>{
  const {items,requestId,expectedTotal,channel='auto',planId,customer,consent} = req.body || {};
  if (typeof requestId!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(requestId)) reject('Mã yêu cầu không hợp lệ.');
  const installment=channel==='installment';
  if (!payChannels.includes(channel) && !tokenChannel(channel) && !installment) reject('Kênh thanh toán không hợp lệ.');
  if (installment && ((!local && !isp.enabled()) || typeof planId!=='string' || !planId || planId.length>100)) reject('Vui lòng chọn kỳ hạn.');
  const user=tokenChannel(channel) ? owner(req) : null;
  if (tokenChannel(channel) && !user) reject('Phiên thử đã hết hạn. Vui lòng tải lại trang.');
  if (linkChannels.includes(channel) && consent!==true) reject('Cần đồng ý lưu mã thanh toán cho phiên thử.');
  const ref=randomRef();
  const row = await db.tx(async c=>{
    const data = await quote(c,items);
    if (data.total!==expectedTotal) reject('Giá vừa thay đổi. Vui lòng kiểm tra lại.');
    if (local && installment && !localPlans(data.total).some(p=>p.id===planId)) reject('Kỳ hạn không hợp lệ.');
    if (channel==='token' && !(await profile(c,user))?.saved_token) reject('Không tìm thấy mã thanh toán đã lưu.');
    await c.query('INSERT INTO vnpay_sandbox(ref,mode,request_id,amount,items,channel,owner_key,merchant,plan_id) VALUES(?,?,?,?,?::jsonb,?,?,?,?) ON CONFLICT(request_id) DO NOTHING',
      [ref,mode,requestId,data.total,JSON.stringify(data.items),channel,user,tmn,installment?planId:null]);
    const prior = await c.get('SELECT ref,items,channel,owner_key,plan_id FROM vnpay_sandbox WHERE request_id=? AND mode=?',[requestId,mode]);
    if (!prior || prior.channel!==channel || prior.owner_key!==user || prior.plan_id!==(installment?planId:null) ||
        prior.items.length!==items.length || prior.items.some((p,i)=>p.sku!==items[i].sku || p.qty!==items[i].qty || p.unit_price!==data.items[i].unit_price)) reject('Phiên thanh toán không còn phù hợp.');
    if (prior.ref===ref && linkChannels.includes(channel)) {
      await c.query('DELETE FROM vnpay_trial_profiles WHERE expires_at<=now()');
      await c.query("INSERT INTO vnpay_trial_profiles(owner_key,link_ref,expires_at) VALUES(?,?,now()+interval '30 minutes') ON CONFLICT(owner_key) DO UPDATE SET link_ref=EXCLUDED.link_ref,expires_at=EXCLUDED.expires_at",[user,ref]);
    }
    return receipt(c,prior.ref);
  });
  if (!row) reject('Phiên đã thay đổi.');
  const response={ref:row.ref,url:null};
  if (!local && row.state==='pending') {
    const ip=req.ip.replace(/^::ffff:/,'');
    if (installment) {
      if (ref!==row.ref) return result(res,response);
      response.form=await isp.init({row,planId,customer,ip,userAgent:req.get('user-agent')||'Browser'});
    } else if (channel==='token') response.launch=true;
    else response.url=linkChannels.includes(channel)?token.buildUrl({row,ip}):paymentUrl(row,ip);
  }
  return result(res,response);
}));
router.get('/status/:ref',publicLimiter,wrap(async(req,res)=>{
  const row = await db.tx(c=>receipt(c,req.params.ref));
  if (!receiptMatches(row,req)) return res.sendStatus(404);
  const saved=await profile(db,row.owner_key);
  return result(res,{mode,ref:row.ref,amount:Number(row.amount),items:row.items,state:row.state,expires:row.expires_at,
    transaction:row.transaction_no,channel:row.channel,code:row.response_code,bank:row.bank_code,payDate:row.pay_date,
    linked:!!saved?.saved_token && saved.link_ref===row.ref && row.state==='success'});
}));
if (local) {
  router.post('/simulate',publicOrderLimiter,wrap(async(req,res)=>{
    const {ref,outcome} = req.body || {};
    if (!['00','24','51'].includes(outcome)) reject('Kết quả không hợp lệ.');
    const answer = await db.tx(async c=>{
      const row = await receipt(c,ref);
      if (!receiptMatches(row,req)) reject('Không tìm thấy giao dịch.');
      const fields = {vnp_TmnCode:tmn,vnp_TxnRef:ref,vnp_Amount:String(Number(row.amount)*100),vnp_PayDate:vnTime(new Date()),
        vnp_TransactionNo:String(crypto.randomInt(1000000000,9999999999)),vnp_ResponseCode:outcome,vnp_TransactionStatus:outcome==='00'?'00':'02'};
      const params=callbackFields({...fields,vnp_SecureHash:sign(fields)});
      if (tokenChannel(row.channel)) {
        const saved=await profile(c,row.owner_key);
        if (!saved || (row.channel==='token' && !saved.saved_token)) reject('Phiên lưu mã không còn hiệu lực.');
        params.tokenFields={vnp_tmn_code:tmn,vnp_app_user_id:row.owner_key,vnp_command:row.channel==='token'?'token_pay':'pay_and_create',vnp_token:randomRef()+randomRef()};
      }
      return settle(c,params,'simulator');
    });
    return result(res,answer);
  }));
} else {
  router.get('/launch/:ref',publicOrderLimiter,wrap(async(req,res)=>{
    const row=await db.tx(c=>receipt(c,req.params.ref));
    if (!receiptMatches(row,req) || row.channel!=='token' || row.state!=='pending') return res.sendStatus(404);
    const saved=await profile(db,row.owner_key);
    if (!saved?.saved_token) return res.sendStatus(404);
    const url=token.buildUrl({row,ip:req.ip.replace(/^::ffff:/,''),token:token.open(saved.saved_token,row.owner_key)});
    res.status(303).set('Location',url).end();
  }));
  router.get('/ipn',webhookLimiter,async(req,res)=>{
    try { return res.json(await db.tx(c=>settle(c,callbackFields(req.query),'ipn'))); }
    catch { return res.json(callback('99','Processing error')); }
  });
  router.get('/return',publicLimiter,wrap(async(req,res)=>{
    const params=callbackFields(req.query);
    const row=params && await db.tx(c=>receipt(c,params.vnp_TxnRef));
    if (!params || !matches(row,params)) return res.status(400).send('Phản hồi VNPAY không hợp lệ.');
    return res.redirect(303,'/thanh-toan/vnpay?ref='+row.ref);
  }));
  router.post('/reconcile',publicOrderLimiter,wrap(async(req,res)=>{
    const ref=req.body?.ref;
    const row=await db.tx(async c=>{
      const current=await receipt(c,ref);
      if (!current || !payChannels.includes(current.channel)) reject('Không tìm thấy giao dịch Pay.');
      if (!['pending','expired'].includes(current.state)) return null;
      const claimed=await c.query("UPDATE vnpay_sandbox SET last_query_at=now() WHERE ref=? AND (last_query_at IS NULL OR last_query_at<now()-interval '30 seconds') RETURNING ref",[ref]);
      if (!claimed.length) reject('Vui lòng chờ 30 giây trước khi kiểm tra lại.');
      return current;
    });
    if (!row) return result(res,{checked:true});
    const params=await queryPayment(row,req.socket.localAddress.replace(/^::ffff:/,''));
    if (!params) reject('VNPAY chưa xác nhận được giao dịch. Vui lòng thử lại sau.');
    const reply=await db.tx(c=>settle(c,params,'querydr'));
    if (!['00','02'].includes(reply.RspCode)) reject('Giao dịch vẫn đang được xử lý.');
    return result(res,{checked:true});
  }));
}

async function queryPayment(row,ip) {
  const fields={vnp_RequestId:randomRef(),vnp_Version:'2.1.0',vnp_Command:'querydr',vnp_TmnCode:tmn,
    vnp_TxnRef:row.ref,vnp_TransactionDate:vnTime(row.created_at),vnp_CreateDate:vnTime(new Date()),
    vnp_IpAddr:ip,vnp_OrderInfo:'Kiem tra giao dich '+row.ref};
  const digest = parts => crypto.createHmac('sha512',key).update(parts.join('|')).digest();
  fields.vnp_SecureHash=digest(Object.values(fields)).toString('hex');
  const response=await fetch('https://sandbox.vnpayment.vn/merchant_webapi/api/transaction',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fields),
    signal:AbortSignal.timeout(8000),redirect:'error'
  });
  if (!response.ok) return null;
  const p=await response.json();
  const keys=['ResponseId','Command','ResponseCode','Message','TmnCode','TxnRef','Amount','BankCode','PayDate','TransactionNo','TransactionType','TransactionStatus','OrderInfo','PromotionCode','PromotionAmount'];
  if (!/^[a-f0-9]{128}$/i.test(p.vnp_SecureHash||'') || p.vnp_Command!=='querydr' || p.vnp_ResponseCode!=='00' ||
      p.vnp_TmnCode!==tmn || p.vnp_TxnRef!==row.ref || String(p.vnp_Amount)!==String(Number(row.amount)*100) ||
      !crypto.timingSafeEqual(digest(keys.map(k=>p['vnp_'+k]??'')),Buffer.from(p.vnp_SecureHash,'hex'))) return null;
  return {...p,vnp_Amount:String(p.vnp_Amount),vnp_TransactionNo:String(p.vnp_TransactionNo||'')};
}
module.exports = {router,quote};

