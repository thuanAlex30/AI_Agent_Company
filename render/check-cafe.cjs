'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {once} = require('node:events');
const {fork} = require('node:child_process');
const http = require('node:http');
const {createHash} = require('node:crypto');
const {serve,run} = require('../backend/src/cafe');
const root = path.resolve(__dirname,'../storefront/dist');
const host = '127.0.0.1';
const opts = {root,port:0,host,closePool:async()=>{},onFailure:()=>assert.fail('unexpected close')};
function fixture(req,res) {
  if (req.url==='/api/ready') return res.end('{"ok":true}');
  if (req.url==='/api/public/reset') return req.socket.destroy();
  if (req.url==='/api/public/hang') return;
  if (req.url==='/api/public/slow') {
    process.send('in-flight');
    return setTimeout(()=>res.end('finished'),250);
  }
  const body=[];
  req.on('data',chunk=>body.push(chunk));
  req.on('end',()=>{
    res.setHeader('Set-Cookie',['one=1; HttpOnly','two=2; Secure']);
    res.end(JSON.stringify({url:req.url,body:Buffer.concat(body).toString(),ip:req.headers['x-forwarded-for'],
      proto:req.headers['x-forwarded-proto'],key:req.headers['idempotency-key']}));
  });
}

if (process.argv[2]==='child' || process.argv[2]==='lost') {
  run({...opts,app:fixture,closePool:()=>new Promise(resolve=>process.send('closed',resolve))})
    .then(({web,api})=>{
      if (process.argv[2]==='lost') api.close();
      else process.send(web.address().port);
    });
} else {
  const test = require('node:test');
  async function lab(t,settings={}) {
    const service = await serve({...opts,app:fixture,...settings});
    t.after(()=>service.close());
    assert.equal(service.api.address().address,host);
    const base='http://'+host+':'+service.web.address().port;
    return {...service,base,request:(uri,init)=>fetch(base+uri,init)};
  }

  test('SPA deep links, JS, font policy, no filesystem or staff API fallback',async t=>{
    const {request}=await lab(t);
    const home=await request('/');
    assert.equal(home.status,200);
    const html=await home.text();
    assert.match(html,/BizOps/);
    for (const page of ['/gio','/san-pham','/thanh-toan/vnpay?ref=demo','/tai-khoan/dang-nhap']) {
      const res=await request(page);
      assert.equal(await res.text(),html);
      const policy=res.headers.get('content-security-policy');
      for (const rule of ["script-src 'self'","connect-src 'self'","frame-ancestors 'self'","object-src 'none'","img-src 'self' data: blob: https://img.vietqr.io"]) assert.ok(policy.includes(rule));
      assert.equal(res.headers.get('x-content-type-options'),'nosniff');
      assert.match(res.headers.get('strict-transport-security'),/max-age=/);
    }
    const asset=html.match(/src="(\/assets\/[^"]+\.js)"/)[1];
    const js=await request(asset);
    assert.equal(js.status,200);
    assert.match(js.headers.get('cache-control'),/immutable/);
    for (const uri of ['/api','/api/ready','/api/auth/login','/api/orders','/api/ai/me','/api/transactions','/api/publicity','/API/auth','/assets/missing.js','/src/server.js']) {
      assert.equal((await request(uri)).status,404,uri);
    }
    for (const uri of ['/api/public/%2forders','/api/public/%252e%252e/admin','//internal','/.env','/api/public/%5Ctest','/api/public/%zz']) {
      assert.equal((await request(uri)).status,400,uri);
    }
    assert.equal((await request('/gio',{method:'POST'})).status,405);
  });

  test('raw callback bytes, query, multiple cookies, no forged proxy chain, size limit',async t=>{
    const {request}=await lab(t);
    const url='/api/public/payments/webhook?foo=a%2Bb&foo=two';
    const body='{ "note": "thử" }\n';
    const response=await request(url,{method:'POST',body,headers:{'x-forwarded-for':'192.0.2.1','x-forwarded-proto':'http','idempotency-key':'attempt'}});
    assert.deepEqual(await response.json(),{url,body,ip:host,proto:'https',key:'attempt'});
    assert.equal(response.headers.getSetCookie().length,2);
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.equal((await request(url,{method:'POST',body:'x'.repeat(1048577)})).status,413);
  });

  test('failed readiness, missing bundle, occupied public port all release the pool',async t=>{
    const {web}=await lab(t);
    let calls=0;
    for (const overrides of [{app:(_req,res)=>res.writeHead(503).end()}, {root:path.join(root,'missing')}, {port:web.address().port}]) {
      await assert.rejects(serve({...opts,app:fixture,closePool:async()=>{calls++;},...overrides}));
    }
    assert.equal(calls,3);
  });

  test('upstream errors and timeouts fail closed, health tracks backend failure',async t=>{
    let online=true;
    const {request}=await lab(t,{timeout:150,app:(req,res)=>online?fixture(req,res):res.writeHead(503).end()});
    assert.equal((await request('/api/health')).status,200);
    assert.equal((await request('/api/public/reset')).status,502);
    assert.equal((await request('/api/public/hang')).status,504);
    online=false;
    await new Promise(resolve=>setTimeout(resolve,5100));
    assert.equal((await request('/api/health')).status,503);
  });

  test('shutdown drains an active request before pool close, then exits cleanly',{timeout:10000},async t=>{
    const child=fork(__filename,['child'],{stdio:['ignore','ignore','inherit','ipc']});
    t.after(()=>{if(child.exitCode==null) child.kill('SIGKILL');});
    const [port]=await once(child,'message');
    const busy=once(child,'message');
    const response=fetch('http://'+host+':'+port+'/api/public/slow');
    assert.equal((await busy)[0],'in-flight');
    const closed=once(child,'message'),exit=once(child,'exit');
    child.kill('SIGTERM');
    assert.equal(await (await response).text(),'finished');
    assert.equal((await closed)[0],'closed');
    assert.deepEqual(await exit,[0,null]);
  });

  test('unexpected internal listener loss shuts down the public listener and exits nonzero',{timeout:10000},async t=>{
    const child=fork(__filename,['lost'],{stdio:['ignore','ignore','inherit','ipc']});
    t.after(()=>{if(child.exitCode==null) child.kill('SIGKILL');});
    const exit=once(child,'exit');
    assert.equal((await once(child,'message'))[0],'closed');
    assert.deepEqual(await exit,[1,null]);
  });

  test('real Café router with empty DB adapter rejects missing SKU without writing',async t=>{
    Object.assign(process.env,{NODE_ENV:'test',BIZOPS_CAFE_ONLY:'1',DISABLE_CRON:'1',AI_REALTIME_KICK:'0',
      DATABASE_URL:'',PG_HOST:'',PG_USER:'',PG_DB:'',VNPAY_DEMO_MODE:'off',PAYOS_MODE:'off'});
    const db=require('../backend/src/common/db');
    const statements=[];
    db.all=db.query=async sql=>{statements.push(sql);return [];};
    db.get=async sql=>{statements.push(sql);return null;};
    db.tx=async fn=>fn(db);
    db.getPool=()=>{throw Error('Unexpected pool access');};
    require('../backend/src/common/readiness').createDatabaseReady=()=>async()=>({db:true,schema:true});
    const app=require('../backend/src/server');
    const {api,request}=await lab(t,{app});
    for (const uri of ['/api/orders','/api/ai/me','/api/auth/me']) {
      assert.equal((await fetch('http://'+host+':'+api.address().port+uri)).status,404);
    }
    assert.equal((await request('/api/public/chat',{method:'POST'})).status,503);
    assert.equal((await request('/api/public/vnpay/config')).status,200);
    assert.equal((await request('/api/public/payos/config')).status,200);
    const menu=await (await request('/api/public/products')).json();
    assert.deepEqual(menu.data.items,[]);
    const payload={name:'Fixture',email:'customer@example.invalid',delivery_type:'pickup',pay_method:'cash',items:[{sku:'NONE',qty:1}],expected_account:null};
    const hash=s=>createHash('sha256').update(s).digest('hex'),proof='0'.repeat(64);
    const init={method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':hash(proof+hash(JSON.stringify(payload)))},body:JSON.stringify({...payload,proof})};
    const quote=await request('/api/public/orders/quote',init);
    assert.equal(quote.status,404);
    const order=await request('/api/public/orders',init);
    assert.equal(order.status,409);
    assert.equal((await order.json()).error.code,'QUOTE_CHANGED');
    assert.ok(statements.filter(sql=>sql.includes('FROM products')).length>=3);
    assert.ok(statements.every(sql=>/^\s*SELECT/i.test(sql)));
  });
}
