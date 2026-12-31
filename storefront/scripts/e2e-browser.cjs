// Checkout and lookup through the storefront origin against an isolated test database.
// Usage: node scripts/e2e-browser.cjs [baseUrl]
const puppeteer = require('puppeteer-core');
const { exerciseIdempotency } = require('./e2e-idempotency.cjs');

const BASE = process.argv[2] || process.env.STOREFRONT_URL || 'http://127.0.0.1:5174';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const CONTACT = '0912345678';
const results = [];

function check(name, pass, detail) {
  results.push({ name, pass });
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

async function readCart(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('bizops-cart-v1') || '[]'));
}

async function verifyCheckout(page) {
  await page.goto(new URL('/san-pham', BASE).href, { waitUntil: 'domcontentloaded' });
  const add = '.commerce-grid:not(.catalog-pending) .pcard-add:not(:disabled)';
  await page.waitForSelector(add, { visible: true });
  check('Thực đơn hiển thị sản phẩm còn hàng', true);
  for (const width of [320, 360, 390, 430, 768, 1024, 1280, 1440, 1920, 2560, 3440]) {
    await page.setViewport({ width, height: 844, deviceScaleFactor: 1 });
    const fits = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return document.documentElement.scrollWidth <= innerWidth;
    });
    check('Thực đơn không tràn ngang ở ' + width + 'px', fits);
  }
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  const input = 'input[type="search"][aria-label="Tìm trong thực đơn"]';
  await page.focus(input);
  const session = await page.createCDPSession();
  try {
    await session.send('Input.imeSetComposition', {text:'tra',selectionStart:3,selectionEnd:3});
    await new Promise(resolve => setTimeout(resolve, 500));
    check('Không tìm từ đang ghép dấu', !new URL(page.url()).searchParams.has('search') &&
      await page.$eval(input, el => el.value === 'tra'));
    await session.send('Input.insertText', {text:'trà'});
    await page.waitForFunction(() => new URL(location.href).searchParams.get('search') === 'trà');
    check('Tìm đúng từ sau khi kết thúc bộ gõ', true);
  } finally { await session.detach(); }
  await page.goto(new URL('/san-pham', BASE).href, {waitUntil:'domcontentloaded'});
  await page.waitForSelector(add, {visible:true});
  const picked = await page.$eval(add, button => button.closest('article').querySelector('.pcard-h').textContent.trim());
  await page.click(add);
  check('Thêm món từ thẻ sản phẩm', true, picked);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('bizops-cart-v1') || '[]').length > 0);
  const cart = await readCart(page);
  check('Giỏ lưu đúng mã và số lượng', cart.length === 1 && Boolean(cart[0].sku) && cart[0].qty === 1);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(add, { visible: true });
  check('Tải lại giữ nguyên giỏ hàng', JSON.stringify(await readCart(page)) === JSON.stringify(cart));

  await page.goto(new URL('/thanh-toan', BASE).href, { waitUntil: 'domcontentloaded' });
  for (const [name, value] of Object.entries({ name: 'Khach E2E', phone: CONTACT, address: '123 Duong E2E' })) {
    const field = `.ck-form [name="${name}"]`;
    await page.waitForSelector(field, { visible: true });
    await page.type(field, value);
  }
  check('Nhập tên, số điện thoại và địa chỉ giao', true);
  const shipping = '.ck-form select[name="shipping_method"]';
  await page.waitForSelector(shipping, { visible: true });
  const method = await page.$eval(shipping, select => [...select.options].find(option => option.value)?.value);
  check('Có phương thức giao hàng đang áp dụng', Boolean(method));
  if (!method) throw new Error('Không chọn được phương thức giao hàng');
  await page.select(shipping, method);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(shipping, { visible: true });
  check('Tải lại giữ thông tin người nhận và phương thức giao', await page.$eval('.ck-form',
    (form, expected) => form.elements.name.value === 'Khach E2E' && form.elements.phone.value === expected.contact
      && form.elements.address.value === '123 Duong E2E' && form.elements.shipping_method.value === expected.method,
    { contact: CONTACT, method }));
  const next = '.ck-form button[type="submit"]:not(:disabled)';
  await page.waitForSelector(next, { visible: true });
  await page.click(next);
  const cash = '.ck-form input[name="pay_method"][value="cash"]';
  await page.waitForSelector(cash, { visible: true });
  check('Tiếp tục sang bước thanh toán', true);
  await page.click(cash);
  await page.click(next);
  await page.waitForFunction(() => /kiểm tra đơn trước khi đặt/i.test(document.querySelector('.ck-form h2')?.textContent ?? ''));
  check('Xem lại đơn hiển thị thông tin người nhận', await page.$eval('.ck-form .purchase-details',
    (details, contact) => details.textContent.includes('Khach E2E') && details.textContent.includes(contact)
      && details.textContent.includes('123 Duong E2E'), CONTACT));

  await page.waitForSelector(next, { visible: true });
  await page.click(next);
  check('Bấm nút đặt hàng khi báo giá sẵn sàng', true);
  await page.waitForFunction(() => location.pathname === '/xac-nhan');
  check('Điều hướng đến trang xác nhận', true);
  await page.waitForSelector('.lookup-result #order-code', { visible: true });
  const orderCode = await page.$eval('.lookup-result #order-code', heading => heading.textContent.trim());
  check('Biên nhận hiển thị mã đơn thật', /^DHW-[A-Z0-9-]+$/.test(orderCode), orderCode);
  check('Trang xác nhận hiển thị trạng thái thanh toán', await page.$eval('.lookup-result', result =>
    [...result.querySelectorAll('.purchase-details dt')].some(term => term.textContent === 'Thanh toán' && term.nextElementSibling?.textContent)));
  check('Đơn đã xác nhận mới dọn giỏ hàng', (await readCart(page)).length === 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.lookup-result #order-code', { visible: true });
  check('Tải lại khôi phục đúng biên nhận',
    await page.$eval('.lookup-result #order-code', heading => heading.textContent.trim()) === orderCode);
  return orderCode;
}

async function verifyLookup(page, orderCode) {
  await page.goto(new URL('/tra-cuu', BASE).href, { waitUntil: 'domcontentloaded' });
  const form = '.lookup-form';
  await page.waitForSelector(form + ' input', { visible: true });
  const inputs = await page.$$(form + ' input');
  check('Tra cứu có trường mã đơn và thông tin liên hệ', inputs.length === 2);
  if (inputs.length !== 2) throw new Error('Không tìm thấy trường tra cứu');
  await inputs[0].type(orderCode);
  await inputs[1].type(CONTACT);
  await page.click(form + ' button[type="submit"]');
  check('Gửi tra cứu bằng mã đơn và số điện thoại', true);
  await page.waitForSelector('.lookup-result #order-code', { visible: true });
  check('Tra cứu trả về đúng đơn',
    await page.$eval('.lookup-result #order-code', heading => heading.textContent.trim()) === orderCode);
  check('Tra cứu thành công không báo lỗi', !await page.$('.order-page [role="alert"].err'));
}

(async () => {
  const deadline = Date.now() + 45000;
  while (true) {
    try {
      const response = await fetch(new URL('/api/public/products?limit=1', BASE), { signal: AbortSignal.timeout(4000) });
      if (response.ok && Array.isArray((await response.json()).data?.items)) break;
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    if (Date.now() >= deadline) throw Error('API sản phẩm chưa sẵn sàng sau 45 giây');
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--disable-gpu', '--hide-scrollbars'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, devicePixelRatio: 1 });
    const consoleErrors = [];
    page.on('console', message => {
      if (message.type() === 'error') {
        consoleErrors.push(`${message.text()} ${message.location().url ?? ''}`.trim().slice(0, 240));
      }
    });
    page.on('pageerror', error => consoleErrors.push('PAGEERROR: ' + error.message));
    const guestAccountRequests = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/public/customer/')) guestAccountRequests.push(request.url());
    });

    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    const apiProbe = await page.evaluate(async () => {
      const response = await fetch('/api/public/products?limit=1');
      const contentType = response.headers.get('content-type') || '';
      return { status: response.status, contentType, ok: (await response.json().catch(() => null))?.ok };
    });
    check('API sản phẩm cùng origin trả JSON', apiProbe.contentType.includes('application/json'),
      'HTTP ' + apiProbe.status);
    check('API danh sách có wrapper thành công', apiProbe.ok === true);
    const orderCode = await verifyCheckout(page);
    await verifyLookup(page, orderCode);

    const idem = await page.evaluate(exerciseIdempotency, BASE);
    check('Năm yêu cầu đồng thời cùng khóa tạo đúng một đơn', idem.deduplicated, JSON.stringify(idem.results));
    check('Tra cứu đúng đơn tạo qua yêu cầu đồng thời', idem.lookup);
    check('Khách không gọi API tài khoản', guestAccountRequests.length === 0, guestAccountRequests.join(' | '));
    check('Không có lỗi trình duyệt trong luồng khách', consoleErrors.length === 0, consoleErrors.slice(0, 4).join(' | '));

    // These deliberately rejected requests run after the console check.
    const negative = await page.evaluate(async code => {
      const attempt = async key => {
        const response = await fetch('/api/public/orders/' + encodeURIComponent(key), {
          headers: { 'X-Lookup-Token': 'token-sai-hoan-toan' },
        });
        return { status: response.status, body: await response.json() };
      };
      return Promise.all([attempt(code), attempt('DHW-DOES-NOT-EXIST')]);
    }, orderCode);
    check('Token sai không lộ đơn thật và trả lỗi như mã không tồn tại',
      negative.every(result => result.status === 404 && result.body.ok === false
        && !result.body.data && result.body.error?.code === 'NOT_FOUND')
      && JSON.stringify(negative[0].body) === JSON.stringify(negative[1].body)
      && !/0912345678|Khach E2E/i.test(JSON.stringify(negative)));
  } catch (error) {
    check('E2E hoàn thành', false, error.message);
  } finally {
    await browser.close();
  }

  const passed = results.filter(result => result.pass).length;
  console.log(`\nKẾT QUẢ ${passed}/${results.length} PASS`);
  process.exitCode = passed === results.length ? 0 : 1;
})().catch(error => {
  console.error('LỖI:', error.message);
  process.exitCode = 1;
});
