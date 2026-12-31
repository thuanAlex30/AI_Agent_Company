'use strict';

// For the local Café stack whose backend image predates the full Compose file.
// Run from a shell with the sandbox credentials exported. Never log the environment.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const root = path.resolve(__dirname, '..');
const yaml = require(require.resolve('js-yaml', {paths:[path.join(root,'backend')]}));

function sandboxConfig(env) {
  const {VNPAY_TMN_CODE: code, VNPAY_HASH_SECRET: secret, VNPAY_PUBLIC_ORIGIN: origin} = env;
  if (!/^[A-Za-z0-9]{8}$/.test(code || '') || !secret || secret.length < 16 || /\s/.test(secret))
    throw Error('Thiếu hoặc sai VNPAY_TMN_CODE hoặc VNPAY_HASH_SECRET.');
  let url;
  try { url = new URL(origin); } catch { /* Report the variable name only. */ }
  if (!url || url.protocol !== 'https:' || url.origin !== origin || !url.hostname.includes('.') ||
      net.isIP(url.hostname) || /\.(local|localhost|invalid|test)$/.test(url.hostname))
    throw Error('VNPAY_PUBLIC_ORIGIN cần tên miền HTTPS công khai, không có đường dẫn hoặc dấu / cuối.');
  const isp = ['VNPAY_ISP_CLIENT_ID','VNPAY_ISP_USERNAME','VNPAY_ISP_PASSWORD','VNPAY_ISP_CLIENT_SECRET'];
  const extra = {};
  if (isp.some(k=>env[k])) {
    if (isp.slice(0,3).some(k=>!env[k])) throw Error('Thiếu VNPAY_ISP_CLIENT_ID, VNPAY_ISP_USERNAME hoặc VNPAY_ISP_PASSWORD.');
    for (const k of isp) extra[k]=env[k]||'';
  }
  return {VNPAY_DEMO_MODE:'sandbox', VNPAY_TMN_CODE:code, VNPAY_HASH_SECRET:secret, VNPAY_PUBLIC_ORIGIN:origin,...extra};
}

function docker(args,input) {
  const proc = spawnSync('docker',args,{cwd:root,input,encoding:'utf8',windowsHide:true,timeout:90000});
  if (proc.status !== 0) throw Error('Không thể thực hiện Docker ' + args[0] + '.');
  return proc.stdout;
}

function apply(config) {
  const inspect = () => JSON.parse(docker(['inspect','du_an_2026-backend-1']))[0];
  const active = inspect();
  const {backend} = yaml.load(fs.readFileSync(path.join(root,'docker-compose.yml'),'utf8')).services;
  if (!['bizops-backend:vnpay-v2','bizops-backend:payos-v1'].includes(active.Config.Image) || active.HostConfig.NetworkMode !== 'du_an_2026_default' ||
      active.Mounts.length !== 1 || active.Mounts[0].Destination !== '/app/logs' ||
      !backend.read_only || !backend.cap_drop.includes('ALL') || !backend.security_opt.includes('no-new-privileges:true'))
    throw Error('Không đúng stack Café local. Hãy cấu hình dịch vụ backend bằng Compose của dự án.');
  if (JSON.parse(docker(['image','inspect',active.Config.Image]))[0].Id !== active.Image)
    throw Error('Image local đã thay đổi. Dừng để giữ nguyên phiên bản đang chạy.');
  delete backend.build;
  delete backend.depends_on;
  backend.image = active.Config.Image;
  const args = ['compose','-p','du_an_2026','-f','-'];
  function prepare(env) {
    backend.environment = env.map(value=>value.replaceAll('$','$$$$'));
    const input = JSON.stringify({services:{backend}});
    const resolved = JSON.parse(docker([...args,'config','--format','json'],input)).services.backend;
    const entries = Object.entries(resolved.environment).map(([k,v])=>k+'='+v);
    if (entries.length!==env.length || !entries.every(v=>env.includes(v)) ||
        resolved.ports.length!==1 || resolved.ports[0].host_ip!=='127.0.0.1')
      throw Error('Docker Compose đã thay đổi cấu hình. Dừng trước khi triển khai.');
    return input;
  }
  const original = active.Config.Env;
  const next = original.filter(v=>!Object.hasOwn(config,v.split('=')[0]))
    .concat(Object.entries(config).map(([k,v])=>k+'='+v));
  const input = prepare(next);
  if (process.argv.includes('--check')) return;
  const up = data=>docker([...args,'up','--no-deps','--no-build','--pull','never','-d','--wait','--wait-timeout','60','backend'],data);
  try {
    up(input);
    const now = inspect();
    if (now.State.Health.Status!=='healthy' || !next.every(v=>now.Config.Env.includes(v)))
      throw Error('Backend chưa nhận đủ cấu hình.');
    docker(['exec','du_an_2026-backend-1','node','-e',
      "fetch('http://127.0.0.1:3000/api/public/vnpay/config').then(r=>r.json()).then(r=>process.exit(r.data?.mode==='sandbox'?0:1)).catch(()=>process.exit(1))"]);
  } catch {
    up(prepare(original));
    throw Error('Không kích hoạt được Sandbox. Đã khôi phục cấu hình trước.');
  }
}

if (require.main === module) {
  try {
    const config = sandboxConfig(process.env);
    apply(config);
    console.log(process.argv.includes('--check') ? 'Cấu hình hợp lệ. Chưa đổi dịch vụ.' : 'Đã bật VNPAY Sandbox.');
    console.log('IPN URL',config.VNPAY_PUBLIC_ORIGIN+'/api/public/vnpay/ipn');
    console.log('Return URL',config.VNPAY_PUBLIC_ORIGIN+'/api/public/vnpay/return');
  } catch (err) {
    console.error(err.message);
    process.exitCode=1;
  }
}
module.exports={sandboxConfig};
