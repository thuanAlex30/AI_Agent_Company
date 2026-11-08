// A6 (P1) — adjust âm bỏ qua kiểm tồn => tồn âm.
// Audit Phụ lục A: moveStock adjust -9999 => onhand = -6902.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../setup');
const { get } = require('../../src/common/db');
const supplyService = require('../../src/modules/supply/service');
const { ensureStockAll } = require('../helpers/stock');

test.before(async () => {
  await ensureStockAll(['TRA-DAO-01'], 500);
});

test('A6: adjust âm vượt tồn phải bị từ chối (hiện tại chấp nhận => ĐỎ)', async () => {
  const on = Number((await get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', ['TRA-DAO-01']))?.s || 0);
  await assert.rejects(
    () => supplyService.moveStock(null, { sku: 'TRA-DAO-01', type: 'adjust', qty: -(on + 9999), ref_code: 'A6-TEST', actor: 'test-a6' }),
    (e) => e.code === 'STOCK_SHORTAGE' || /kho|tồn|shortage/i.test(e.message || ''),
    `adjust -${on + 9999} khi tồn ${on} phải bị từ chối`
  );
});
