const test = require('node:test');
const assert = require('node:assert/strict');
const { quoteCart, availability, evaluatePromotion } = require('../src/public/pricing-engine');

function catalog() {
  const fixture = {price:25000, fee:15000, stock:4};
  fixture.query = async sql => {
    if (sql.includes('FROM products ')) return [{sku:'A',price:fixture.price,cost:10000}];
    if (sql.includes('FROM product_prices')) return [];
    if (sql.includes('FROM product_combos')) return [{parent_sku:'combo',child_sku:'A',qty:2}];
    if (sql.includes('FROM stock_moves')) return [{product_sku:'A',qty:fixture.stock}];
    throw Error(sql);
  };
  fixture.get = async (sql,params) => {
    if (sql.includes('FROM shipping_methods')) return {code:params?.[0] || 'pickup',fee:fixture.fee};
    if (sql.includes('FROM promotions')) return {id:1,discount_type:'amount',discount_value:100,per_customer_limit:1,is_active:true};
    throw Error(sql);
  };
  return fixture;
}

test('delivery requires a real method and ignores supplied prices',async()=>{
  const db=catalog(), lines=[{sku:'A',qty:2,price:1}];
  const partial=await quoteCart(db,{lines});
  assert.equal(partial.complete,false);
  assert.equal(partial.shipping.fee,null);
  await assert.rejects(quoteCart(db,{lines,shippingMethod:'pickup'}),{code:'SHIPPING_UNAVAILABLE',status:409});
  const quote=()=>quoteCart(db,{lines,shippingMethod:'standard'});
  const first=await quote();
  assert.equal(first.total,65000);
  assert.equal(first.complete,true);
  for(const field of ['stock','price','fee']){
    db[field]++;
    assert.notEqual((await quote()).quote_id,first.quote_id);
    db[field]--;
  }
});

test('one SKU cannot bypass limits through multiple rows or combo ingredients',async()=>{
  const db=catalog();
  await assert.rejects(quoteCart(db,{lines:[{sku:'A',qty:1},{sku:'A',qty:1}]}),{code:'VALIDATION'});
  await assert.rejects(quoteCart(db,{lines:[{sku:'A',qty:1.5}]}),{code:'VALIDATION'});
  await assert.rejects(quoteCart(db,{lines:[{sku:'A',qty:1,modifiers:['extra']}] }),{code:'VALIDATION'});
  await assert.rejects(availability(db,[{sku:'combo',is_combo:true,qty:2},{sku:'A',qty:1}],true),{code:'OUT_OF_STOCK'});
});

test('a guest cannot redeem an account-limited promotion',async()=>{
  const promo=await evaluatePromotion(catalog(),{code:'ONLY',lines:[{sku:'A',qty:1,price:500}],subtotal:500});
  assert.equal(promo.ok,false);
  assert.match(promo.reason,/email/);
});
