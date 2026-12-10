// s1-agent-keys.test.js — [S1] Khoa agent phai fail-fast o MOI moi truong khong
// phai test (truoc day chi 'production'), va so sanh key bang timingSafeEqual.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function runConfig(cfgPath, envExtra = {}) {
  const script = `try{require(${JSON.stringify(cfgPath)});console.log('LOADED_NO_THROW')}catch(e){console.log('THROW:'+e.message)}`;
  const env = { ...process.env, ...envExtra };
  delete env.AGENT_INTERNAL_KEY; delete env.AGENT_PUBLIC_KEY;
  delete env.AGENT_INTERNAL_KEY_OLD; delete env.AGENT_PUBLIC_KEY_OLD;
  return execFileSync(process.execPath, ['-e', script], { env, encoding: 'utf8' });
}
const BACKEND_CFG = path.join(__dirname, '..', 'src', 'config.js');
const AGENT_CFG = path.join(__dirname, '..', '..', 'agent_svc', 'src', 'config.js');
const JWT_OK = { JWT_SECRET: 'test-jwt-secret-32-ky-tu-cho-ci-du-dai-x' };

test('s1a: backend config fail-fast khi thieu agent key o NODE_ENV=development', () => {
  const out = runConfig(BACKEND_CFG, { NODE_ENV: 'development', ...JWT_OK });
  assert.match(out, /THROW:.*AGENT_INTERNAL_KEY/, 'phai throw vi thieu AGENT_INTERNAL_KEY: ' + out);
});

test('s1b: agent config fail-fast khi thieu agent key o NODE_ENV=staging', () => {
  const out = runConfig(AGENT_CFG, { NODE_ENV: 'staging', ...JWT_OK });
  assert.match(out, /THROW:.*AGENT_INTERNAL_KEY/, 'phai throw vi thieu AGENT_INTERNAL_KEY: ' + out);
});

test('s1c: key yeu (<32) bi tu choi o moi truong ngoai test', () => {
  const out = runConfig(AGENT_CFG, { NODE_ENV: 'development', AGENT_INTERNAL_KEY: 'short', AGENT_PUBLIC_KEY: 'x'.repeat(40) });
  assert.match(out, /THROW:.*AGENT_INTERNAL_KEY/, out);
});

test('s1d: 2 key giong nhau bi tu choi ngoai test', () => {
  const k = 'k'.repeat(40);
  const out = runConfig(AGENT_CFG, { NODE_ENV: 'development', AGENT_INTERNAL_KEY: k, AGENT_PUBLIC_KEY: k });
  assert.match(out, /THROW:/, out);
});

test('s1e: checkInternalKey/checkPublicKey dung timingSafeEqual (2 service)', () => {
  for (const p of [BACKEND_CFG, AGENT_CFG]) {
    const src = fs.readFileSync(p, 'utf8');
    assert.match(src, /timingSafeEqual/, p + ' phai dung crypto.timingSafeEqual');
    assert.equal(/given\s*===\s*cfg\./.test(src), false, p + ' khong duoc so sanh key bang ===');
  }
});
