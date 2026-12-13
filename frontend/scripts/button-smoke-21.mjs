// Smoke cho BUTTON EXPERIENCE 2.1: kiem tra tren trinh duyet that nhung hanh vi
// ma unit test (jsdom) khong chung minh duoc: hover chuyen tiep, focus trap,
// focus restoration, va khong co pageerror khi bam link trong nav pop.
//
// Chay: node scripts/button-smoke-21.mjs   (can dev server ERP :5173 va storefront :5174)
import { chromium } from 'playwright';

const SF = 'http://localhost:5174';
const ERP = 'http://localhost:5173';
const USER = process.env.ERP_USER || 'sale';
const PASS = process.env.ERP_PASS || '68TkKo5oO39SU6cWP2mQ';

const results = [];
const errors = [];
const check = (name, pass, detail = '') => results.push({ name, pass, detail });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
// 401 tren trang dang nhap la phan hoi dung cua may chu voi phien chua dang nhap
// (GET /api/auth/me) — khong phai loi giao dien.
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  if (/401 \(Unauthorized\)/.test(m.text())) return;
  errors.push('console: ' + m.text());
});

const active = () => page.evaluate(() => ({
  cls: String(document.activeElement?.className || ''),
  label: document.activeElement?.getAttribute?.('aria-label') || '',
  text: (document.activeElement?.textContent || '').trim().slice(0, 40),
}));

/* ================= STOREFRONT ================= */
await page.goto(SF + '/', { waitUntil: 'networkidle' });
const trigger = page.locator('.nav-trigger').first();

// 1. Hover mo menu, di chuyen vao noi dung menu khong bi dong.
await trigger.hover();
await page.waitForTimeout(200);
check('NavMenu: hover mở menu', await trigger.getAttribute('aria-expanded') === 'true');
const firstItem = page.locator('.nav-pop:not([hidden]) .nav-pop-item').first();
await firstItem.hover();
await page.waitForTimeout(200);
check('NavMenu: hover sang nội dung không đóng menu', await trigger.getAttribute('aria-expanded') === 'true');

// 2. Roi chuot ra ngoai => dong.
await page.mouse.move(5, 500);
await page.waitForTimeout(200);
check('NavMenu: rời chuột thì đóng', await trigger.getAttribute('aria-expanded') === 'false');

// 3. Ban phim: Enter mo, ArrowDown vao link dau, Escape dong + tra focus.
await trigger.focus();
await page.keyboard.press('Enter');
await page.waitForTimeout(150);
check('NavMenu: Enter mở menu', await trigger.getAttribute('aria-expanded') === 'true');
await page.keyboard.press('ArrowDown');
await page.waitForTimeout(100);
let a = await active();
check('NavMenu: ArrowDown vào link đầu tiên', a.cls.includes('nav-pop-item'), a.cls);
// Tab 2 lan: van con trong menu (chua ra khoi vung).
await page.keyboard.press('Tab');
await page.keyboard.press('Tab');
await page.waitForTimeout(150);
a = await active();
const stillOpenAfterTabs = await trigger.getAttribute('aria-expanded');
check('NavMenu: Tab giữa các link vẫn ở trong menu và menu mở', stillOpenAfterTabs === 'true' && a.cls.includes('nav-pop-item'), `expanded=${stillOpenAfterTabs} active=${a.cls}`);
// Tab ra khoi vung: menu dong (khong de menu mo che noi dung ben duoi).
for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
await page.waitForTimeout(150);
check('NavMenu: Tab ra ngoài thì menu đóng', await trigger.getAttribute('aria-expanded') === 'false');
await trigger.focus();
await page.keyboard.press('Enter');
await page.waitForTimeout(150);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
a = await active();
check('NavMenu: Escape đóng + trả focus về trigger', (await trigger.getAttribute('aria-expanded')) === 'false' && a.cls.includes('nav-trigger'), a.cls);

// 4. Bam link trong menu: KHONG duoc co pageerror (loi setOpen truoc day), va menu dong.
await trigger.click();
await page.waitForTimeout(150);
const target = page.locator('.nav-pop:not([hidden]) .nav-pop-item').first();
const href = await target.getAttribute('href');
await target.click();
await page.waitForTimeout(600);
check('NavMenu: bấm link không ném lỗi runtime', errors.length === 0, errors.join(' | '));
check('NavMenu: bấm link thì menu đóng', await trigger.getAttribute('aria-expanded') === 'false', String(href));

// 5. Drawer di dong: focus trap + tra focus + bo khoa scroll.
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(SF + '/', { waitUntil: 'networkidle' });
const menuBtn = page.locator('.menu-toggle');
await menuBtn.click();
await page.waitForTimeout(250);
const drawer = page.locator('#site-drawer');
check('Drawer: mở và có aria-modal', await drawer.count() === 1 && await drawer.getAttribute('aria-modal') === 'true');
a = await active();
check('Drawer: focus được đưa vào trong drawer', await page.evaluate(() => !!document.getElementById('site-drawer')?.contains(document.activeElement)), a.cls);
check('Drawer: khoá scroll nền', await page.evaluate(() => document.body.style.overflow) === 'hidden');
// Shift+Tab tu phan tu dau phai nhay xuong cuoi (trap).
await page.keyboard.press('Shift+Tab');
await page.waitForTimeout(100);
check('Drawer: Shift+Tab ở đầu vòng xuống cuối', await page.evaluate(() => !!document.getElementById('site-drawer')?.contains(document.activeElement)));
for (let i = 0; i < 25; i++) await page.keyboard.press('Tab');
await page.waitForTimeout(100);
check('Drawer: Tab nhiều lần vẫn không thoát ra ngoài', await page.evaluate(() => !!document.getElementById('site-drawer')?.contains(document.activeElement)));
await page.keyboard.press('Escape');
await page.waitForTimeout(250);
check('Drawer: Escape đóng', await page.locator('#site-drawer').count() === 0);
check('Drawer: bỏ khoá scroll sau khi đóng', await page.evaluate(() => document.body.style.overflow) === '');
a = await active();
check('Drawer: focus trả về nút menu', a.cls.includes('menu-toggle'), a.cls);

// 6. Backdrop dong drawer + sua lai scroll.
await menuBtn.click();
await page.waitForTimeout(200);
await page.locator('.site-scrim').click({ position: { x: 10, y: 400 } });
await page.waitForTimeout(250);
check('Drawer: bấm backdrop đóng + bỏ khoá scroll', await page.locator('#site-drawer').count() === 0 && await page.evaluate(() => document.body.style.overflow) === '');

/* ================= ERP ================= */
await page.setViewportSize({ width: 1440, height: 900 });
await page.goto(ERP + '/', { waitUntil: 'networkidle' });
if (await page.locator('#login-u').count()) {
  await page.fill('#login-u', USER);
  await page.fill('#login-p', PASS);
  await page.locator('button[type="submit"]').click();
  await page.waitForSelector('.erp-top', { timeout: 20000 });
}
check('ERP: đăng nhập được', await page.locator('.erp-top').count() === 1);

// 7. Notification center: mo bang Enter, dieu huong bang phim, Escape tra focus.
const bell = page.locator('.notif-btn');
await bell.focus();
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
const panel = page.locator('.popover-notif');
check('Notif: Enter mở panel', await panel.count() === 1);
check('Notif: panel là dialog có tên (không dùng role=menu)', await panel.getAttribute('role') === 'dialog' && (await panel.getAttribute('aria-label')) === 'Thông báo gần đây');
check('Notif: trigger aria-haspopup=dialog + aria-controls', await bell.getAttribute('aria-haspopup') === 'dialog' && !!(await bell.getAttribute('aria-controls')));
await page.keyboard.press('ArrowDown');
await page.waitForTimeout(120);
check('Notif: ArrowDown đưa focus vào panel', await page.evaluate(() => !!document.querySelector('.popover-notif')?.contains(document.activeElement)));
await page.keyboard.press('End');
await page.waitForTimeout(120);
let endText = await active();
await page.keyboard.press('Home');
await page.waitForTimeout(120);
let homeText = await active();
check('Notif: End/Home tới cuối và đầu danh sách', endText.text !== homeText.text, `${homeText.text} <> ${endText.text}`);
await page.keyboard.press('Escape');
await page.waitForTimeout(250);
check('Notif: Escape đóng panel', await page.locator('.popover-notif').count() === 0);
check('Notif: Escape trả focus về chuông', (await active()).cls.includes('notif-btn'), (await active()).cls);

// 8. Account menu: Escape tra focus ve trigger.
const acc = page.locator('.account-btn');
await acc.focus();
await page.keyboard.press('Enter');
await page.waitForTimeout(250);
check('Account menu: mở bằng Enter', await page.locator('#account-menu').count() === 1);
await page.keyboard.press('Escape');
await page.waitForTimeout(250);
check('Account menu: Escape đóng + trả focus', await page.locator('#account-menu').count() === 0 && (await active()).cls.includes('account-btn'), (await active()).cls);

// 9. Command palette: Escape tra focus ve noi da mo.
await page.keyboard.press('Control+k');
await page.waitForTimeout(350);
check('Palette: Ctrl+K mở', await page.locator('.cmdk').count() === 1);
await page.keyboard.press('Escape');
await page.waitForTimeout(350);
check('Palette: Escape đóng + không bỏ focus lại ở body', await page.evaluate(() => document.activeElement !== document.body), await active().then((x) => x.cls));

// 10. Sidebar di dong (<=1024px): focus vao trong, Escape dong + tra focus, link an khong con trong tab order.
await page.setViewportSize({ width: 900, height: 800 });
await page.waitForTimeout(250);
const erpMenuBtn = page.locator('.menu-btn');
await erpMenuBtn.click();
await page.waitForTimeout(350);
check('ERP mobile: sidebar mở', await page.locator('#app-sidebar.mobile-open').count() === 1);
check('ERP mobile: focus vào trong sidebar', await page.evaluate(() => !!document.getElementById('app-sidebar')?.contains(document.activeElement)), (await active()).cls);
await page.keyboard.press('Escape');
await page.waitForTimeout(350);
check('ERP mobile: Escape đóng sidebar', await page.locator('#app-sidebar.mobile-open').count() === 0);
check('ERP mobile: focus trả về nút menu', (await active()).cls.includes('menu-btn'), (await active()).cls);
const hiddenTab = await page.evaluate(() => {
  const btn = document.querySelector('#app-sidebar .nav-item');
  return btn ? getComputedStyle(document.getElementById('app-sidebar')).visibility : 'no-sidebar';
});
check('ERP mobile: sidebar đóng thì ẩn khỏi tab order (visibility:hidden)', hiddenTab === 'hidden', hiddenTab);
await page.setViewportSize({ width: 1440, height: 900 });

await browser.close();

console.log('\n=== BUTTON EXPERIENCE 2.1 — KIEM TRA TRINH DUYET THAT ===');
let failed = 0;
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
  if (!r.pass) failed++;
}
console.log(`\n${results.length - failed}/${results.length} kiểm tra đạt`);
console.log('Lỗi runtime/console: ' + (errors.length ? '\n  ' + errors.join('\n  ') : 'không có'));
process.exit(failed ? 1 : 0);
