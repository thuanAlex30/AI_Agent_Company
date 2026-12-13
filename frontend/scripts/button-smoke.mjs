// Smoke kiem tra nut that tren trinh duyet that: khong co console error, nut co
// accessible name, menu dong bang Escape va tra focus, chip loc doi trang thai.
import { chromium } from 'playwright';

const BASE = 'http://localhost:5174';
const errors = [];
const results = [];

function check(name, pass, detail = '') {
  results.push({ name, pass, detail });
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

// ---- 1. Trang chu: nut dieu huong co ten truy cap ----
await page.goto(BASE + '/', { waitUntil: 'networkidle' });
const unnamed = await page.$$eval('button', (btns) => btns
  .filter((b) => !(b.getAttribute('aria-label') || b.title || b.textContent.trim()))
  .map((b) => b.outerHTML.slice(0, 80)));
check('Trang chủ: mọi <button> đều có tên truy cập', unnamed.length === 0, unnamed.join(' | '));

// ---- 2. Menu marketing: mo bang click, dong bang Escape, focus tra ve trigger ----
const trigger = page.locator('.nav-trigger').first();
await trigger.click();
await page.waitForTimeout(150);
const expandedAfterClick = await trigger.getAttribute('aria-expanded');
check('NavMenu: click mở menu (aria-expanded=true)', expandedAfterClick === 'true', `aria-expanded=${expandedAfterClick}`);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
const expandedAfterEsc = await trigger.getAttribute('aria-expanded');
const focusAfterEsc = await page.evaluate(() => document.activeElement?.className || '');
check('NavMenu: Escape đóng menu', expandedAfterEsc === 'false', `aria-expanded=${expandedAfterEsc}`);
check('NavMenu: Escape trả focus về trigger', String(focusAfterEsc).includes('nav-trigger'), `activeElement.class=${focusAfterEsc}`);

// ---- 3. Chip filter: aria-pressed doi dung ----
await page.goto(BASE + '/san-pham', { waitUntil: 'networkidle' });
const chip = page.locator('.chip-row .chip').nth(1);
await chip.click();
await page.waitForTimeout(400);
const pressed = await chip.getAttribute('aria-pressed');
check('Chip lọc: bấm thì aria-pressed=true', pressed === 'true', `aria-pressed=${pressed}`);

// ---- 4. Nut khong bi tran ngang o 390px ----
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(BASE + '/', { waitUntil: 'networkidle' });
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('Mobile 390px: không tràn ngang', overflow <= 0, `overflow=${overflow}px`);

// ---- 5. Nut chat: mo/đong co aria-expanded ----
const chatBtn = page.locator('.fab button').first();
await chatBtn.click();
await page.waitForTimeout(250);
const chatExpanded = await chatBtn.getAttribute('aria-expanded');
check('Chat FAB: aria-expanded=true khi mở', chatExpanded === 'true', `aria-expanded=${chatExpanded}`);
const chatBox = await page.locator('#chat-panel').count();
check('Chat FAB: panel có id liên kết aria-controls', chatBox === 1, `#chat-panel count=${chatBox}`);

// ---- 6. Vung cham: nut icon >= 44px tren mobile ----
const smallTargets = await page.$$eval('button', (btns) => btns
  .map((b) => ({ r: b.getBoundingClientRect(), cls: b.className || '' }))
  .filter((x) => x.r.width > 0 && (x.r.height < 40 || x.r.width < 40))
  .map((x) => `${x.cls.toString().slice(0, 40)} ${Math.round(x.r.width)}x${Math.round(x.r.height)}`));
check('Mobile: không còn nút < 40px', smallTargets.length === 0, smallTargets.slice(0, 6).join(' | '));

await browser.close();

console.log('\n=== KET QUA KIEM TRA NUT (browser that) ===');
let failed = 0;
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
  if (!r.pass) failed++;
}
console.log(`\n${results.length - failed}/${results.length} kiểm tra đạt`);
console.log('Console errors: ' + (errors.length ? errors.join('\n  ') : 'không có'));
process.exit(failed ? 1 : 0);
