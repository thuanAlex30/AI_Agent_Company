// Run against a storefront origin or a backend connected to an isolated test database.
// The function also runs inside Chrome from e2e-browser.cjs.
async function exerciseIdempotency(base, attempts = 5) {
  const contact = '0912345678';
  const url = path => new URL('/api/public' + path, base);
  async function request(path, { body, headers } = {}) {
    const response = await fetch(url(path), {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    return { status: response.status, ...result };
  }
  const hex = bytes => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const digest = async value => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [catalog, shipping] = await Promise.all([
    request('/products?limit=50'),
    request('/shipping-methods'),
  ]);
  const pick = catalog.data?.items.find(item => !item.is_combo && item.stock === 'in_stock' && item.max_quantity > 0);
  if (!pick) throw new Error('Không tìm được món còn hàng, HTTP ' + catalog.status);
  const method = shipping.data?.items.find(item => item.code && item.code !== 'pickup');
  if (!method) throw new Error('Không tìm được phương thức giao, HTTP ' + shipping.status);

  const basket = {
    items: [{ sku: pick.sku, qty: 1 }],
    delivery_type: 'delivery',
    shipping_method: method.code,
  };
  const quote = await request('/orders/quote', { body: basket });
  if (!quote.data?.complete || !quote.data.quote_id) {
    throw new Error('Không nhận được báo giá giao hàng, HTTP ' + quote.status + ' ' + (quote.error?.code || ''));
  }

  const order = {
    ...basket,
    expected_account: null,
    name: 'Khach E2E Idem',
    phone: contact,
    address: '123 Duong E2E',
    pay_method: 'cash',
    quote_id: quote.data.quote_id,
  };
  const proof = hex(crypto.getRandomValues(new Uint8Array(32)));
  const fingerprint = await digest(JSON.stringify(order));
  const key = await digest(proof + fingerprint);
  const replies = await Promise.all(Array.from({ length: attempts }, () =>
    request('/orders', { body: { ...order, proof }, headers: { 'Idempotency-Key': key } })));
  const results = replies.map(({ status, data, error }) => ({
    status, code: data?.code, id: data?.id, deduped: data?.deduped === true, error: error?.code,
  }));
  const codes = [...new Set(results.map(result => result.code).filter(Boolean))];
  const ids = [...new Set(results.map(result => result.id).filter(Boolean))];
  const created = results.filter(result => !result.deduped);
  const deduplicated = results.every(result => [200, 201].includes(result.status) && result.code && result.id)
    && created.length === 1 && codes.length === 1 && ids.length === 1
    && replies.every(reply => typeof reply.data?.lookup_token === 'string' && reply.data.lookup_token.length > 0);
  const winner = replies.find(reply => reply.data?.code && !reply.data.deduped)?.data;
  const lookup = winner?.code && await request('/orders/' + encodeURIComponent(winner.code), {
    headers: winner.lookup_token ? { 'X-Lookup-Token': winner.lookup_token } : { 'X-Contact': contact },
  });
  return {
    sku: pick.sku,
    results,
    deduplicated,
    lookup: lookup?.status === 200 && lookup.ok === true && lookup.data?.code === winner.code,
  };
}

module.exports = { exerciseIdempotency };

if (require.main === module) {
  globalThis.crypto ||= require('node:crypto').webcrypto;
  const base = process.argv[2] || 'http://127.0.0.1:3000';
  exerciseIdempotency(base).then(({ sku, results, deduplicated, lookup }) => {
    console.log('SKU:', sku);
    console.table(results);
    console.log(deduplicated ? 'PASS: 5 yêu cầu đồng thời tạo đúng một đơn.' : 'FAIL: Lỗi idempotency hoặc HTTP.');
    console.log(lookup ? 'PASS: Tra cứu đúng đơn vừa tạo.' : 'FAIL: Không xác minh được đơn vừa tạo.');
    process.exitCode = deduplicated && lookup ? 0 : 1;
  }, error => {
    console.error('LỖI:', error.message);
    process.exitCode = 1;
  });
}
