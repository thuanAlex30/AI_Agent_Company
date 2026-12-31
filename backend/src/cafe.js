'use strict';

// Single-process Render entry point. No migration, worker, Agent or ERP listener.
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const {once} = require('node:events');
const express = require('express');
const helmet = require('helmet');

const LOOPBACK = '127.0.0.1';
const MAX_BODY = 1024 * 1024;
const FORWARD = [
  'accept','accept-language','user-agent','origin','content-type','content-encoding',
  'cookie','authorization','sec-fetch-site','idempotency-key','x-csrf-token','x-contact',
  'x-lookup-token','x-signature','x-timestamp','x-webhook-signature',
  'access-control-request-method','access-control-request-headers',
];
const HOP = new Set(['connection','keep-alive','transfer-encoding','upgrade','trailer',
  'proxy-authenticate','proxy-authorization','te','server','x-powered-by']);

function fail(res,status) {
  if (res.headersSent || res.destroyed) return res.destroy();
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','application/json');
  res.statusCode = status;
  res.end('{"ok":false}');
}

function proxy(req,res,port,target,timeout) {
  const headers = {};
  for (const key of FORWARD) if (req.headers[key] !== undefined) headers[key] = req.headers[key];
  // Only the local hop is trusted by Express. Never trust a client-supplied chain.
  headers['x-forwarded-for'] = req.socket.remoteAddress;
  headers['x-forwarded-proto'] = 'https';
  if (Number(req.headers['content-length']) > MAX_BODY) return fail(res,413);
  const chunks = [];
  let size = 0;
  req.on('error',()=>res.destroy());
  req.on('data',chunk=>{
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
    else if (!res.writableEnded) fail(res,413);
  });
  req.on('end',()=>{
    if (res.destroyed || res.writableEnded) return;
    if (size) headers['content-length'] = size;
    const upstream = http.request({host:LOOPBACK,port,path:target,method:req.method,headers,agent:false},reply=>{
      res.statusCode = reply.statusCode;
      for (const [key,value] of Object.entries(reply.headers)) {
        if (!HOP.has(key) && value !== undefined) res.setHeader(key,value);
      }
      res.setHeader('Cache-Control','private, no-store');
      reply.on('error',()=>fail(res,502));
      reply.pipe(res);
    });
    const timer = setTimeout(()=>{
      fail(res,504);
      upstream.destroy();
    },timeout);
    res.once('close',()=>{ clearTimeout(timer); upstream.destroy(); });
    upstream.on('error',()=>{if (!res.writableEnded) fail(res,502);});
    upstream.end(Buffer.concat(chunks,size));
  });
}

function gateway(root,port,timeout,ready) {
  const site = express();
  site.disable('x-powered-by');
  site.use(helmet({
    contentSecurityPolicy:{useDefaults:false,directives:{
      defaultSrc:["'self'"], scriptSrc:["'self'"], styleSrc:["'self'","'unsafe-inline'"],
      imgSrc:["'self'",'data:','blob:','https://img.vietqr.io'], fontSrc:["'self'"],
      connectSrc:["'self'"], frameAncestors:["'self'"], baseUri:["'self'"], objectSrc:["'none'"],
    }},
    referrerPolicy:{policy:'strict-origin-when-cross-origin'},
  }));
  site.use((req,res,next)=>{
    res.set('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    res.set('Cache-Control','private, no-store');
    const raw = req.url.split('?')[0];
    if (!raw.startsWith('/') || /[\\#]|\/\/|%2f|%5c|%25/i.test(raw)) return fail(res,400);
    let route;
    try { route = decodeURIComponent(raw); } catch { return fail(res,400); }
    if (/[\x00-\x1f\x7f\\?#]|\/\./.test(route)) return fail(res,400);
    const read = req.method==='GET' || req.method==='HEAD';
    if (raw==='/api/health' && read) {
      return ready().then(ok=>ok ? res.json({ok:true}) : fail(res,503),()=>fail(res,503));
    }
    if (raw.startsWith('/api/public/') && ['GET','HEAD','OPTIONS','POST','PATCH','DELETE'].includes(req.method)) {
      return proxy(req,res,port,req.url,timeout);
    }
    if (/^\/api(?:\/|$)/i.test(route)) return fail(res,404);
    if (!read) return fail(res,405);
    if (/^\/(?:assets|media|img|fonts)\/|^\/(?:shell\.js|favicon\.svg|robots\.txt)$/.test(route)) return next();
    if (route!=='/index.html' && /\.[a-z0-9]+$/i.test(route)) return fail(res,404);
    res.set('Cache-Control','no-cache');
    res.sendFile('index.html',{root,cacheControl:false},err=>{if (err) fail(res,503);});
  });
  site.use(express.static(root,{index:false,redirect:false,cacheControl:false,setHeaders(res,file){
    if (file.startsWith(path.join(root,'assets')+path.sep)) res.setHeader('Cache-Control','public, max-age=31536000, immutable');
    else if (file.startsWith(path.join(root,'fonts')+path.sep)) res.setHeader('Cache-Control','public, max-age=86400');
  }}));
  site.use((_req,res)=>fail(res,404));
  site.use((err,_req,res,_next)=>fail(res,err.status===404 ? 404 : 500));
  return site;
}

function listener(handler) {
  return http.createServer({headersTimeout:15000,requestTimeout:60000,keepAliveTimeout:5000},handler);
}
function stop(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise(resolve=>{ server.close(resolve); server.closeIdleConnections(); });
}

async function serve({app,root,port,host='0.0.0.0',timeout=60000,readyTimeout=4000,closePool,onFailure}) {
  const api = listener(app);
  let web, closing;
  function close() {
    // Drain the gateway before the upstream, then release PostgreSQL connections.
    return closing ||= (async()=>{ await stop(web); await stop(api); await closePool(); })();
  }
  function failed() { if (!closing) onFailure(); }
  try {
    fs.accessSync(path.join(root,'index.html'),fs.constants.R_OK);
    api.listen(0,LOOPBACK);
    await once(api,'listening');
    api.on('error',failed);
    api.on('close',failed);
    const internal = api.address().port;
    // Coalesce concurrent probes and keep Render health polls within the API quota.
    let probe, expires = 0;
    async function ready() {
      if (closing || !api.listening || !fs.existsSync(path.join(root,'index.html'))) return false;
      if (!probe || Date.now() >= expires) {
        expires = Date.now()+5000;
        probe = fetch('http://'+LOOPBACK+':'+internal+'/api/ready',
          {signal:AbortSignal.timeout(readyTimeout),redirect:'error',headers:{connection:'close'}})
          .then(async response=>response.ok && (await response.json()).ok===true);
      }
      return probe;
    }
    if (!await ready()) throw Error('Backend not ready');
    web = listener(gateway(root,internal,timeout,ready));
    web.listen(port,host);
    await once(web,'listening');
    web.on('error',failed);
    web.on('close',failed);
    return {web,api,close};
  } catch (err) { await close(); throw err; }
}

function run(options) {
  let stopping = false;
  function shutdown(code) {
    if (stopping) return;
    stopping = true;
    const timer = setTimeout(()=>process.exit(1),20000);
    timer.unref();
    started.then(service=>service.close()).then(()=>process.exit(code),()=>process.exit(1));
  }
  const started = serve({...options,onFailure:()=>shutdown(1)});
  process.on('SIGTERM',()=>shutdown(0));
  process.on('SIGINT',()=>shutdown(0));
  started.catch(()=>{ console.error('Café startup failed'); process.exit(1); });
  return started;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 10000);
  if (!Number.isInteger(port) || port<1 || port>65535 || process.env.NODE_ENV!=='production') {
    console.error('Invalid Café runtime configuration');
    process.exit(1);
  }
  Object.assign(process.env,{BIZOPS_CAFE_ONLY:'1',DISABLE_CRON:'1',AI_REALTIME_KICK:'0',TRUST_PROXY:'loopback'});
  const app = require('./server');
  run({app,port,root:path.resolve(__dirname,'../dist'),closePool:require('./db/database').closePool});
}
module.exports = {serve,run};
