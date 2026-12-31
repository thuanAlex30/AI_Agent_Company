'use strict';
require('dotenv').config();
const { tx, closePool } = require('./src/common/db');

// SKU, slug, tên, nhóm, đơn vị, giá bán, giá vốn, ngưỡng đặt lại, ảnh, mô tả, thành phần.
const menu = [
  ['CF-BX350','bac-xiu-da','Bạc xỉu đá','cafe','ly',39000,13800,12,'photo-1461023058943-07fcbe16d735.jpg','Ly 350 ml. Cà phê phin rót trên sữa tươi và sữa đặc, vị sữa nổi bật, hậu cà phê nhẹ. Có sữa.'],
  ['CF-AM240','americano-nong','Americano nóng','cafe','ly',32000,9100,10,'photo-1514432324607-a09d9b4aefdd.jpg','Ly 240 ml. Hai shot espresso pha nước nóng, vị đậm, không thêm đường hay sữa.'],
  ['CF-LT300','latte-nong','Latte nóng','cafe','ly',45000,16700,10,'photo-1541167760496-1628856ab772.jpg','Ly 300 ml. Espresso kết hợp sữa tươi đánh nóng, phủ lớp bọt sữa mỏng. Có sữa.'],
  ['CF-CP180','cappuccino','Cappuccino','cafe','ly',42000,14900,8,'photo-1572442388796-11668a67e53d.jpg','Tách 180 ml. Espresso với sữa nóng và lớp bọt dày, vị cà phê rõ hơn latte. Có sữa.'],
  ['CF-SD350','ca-phe-sua-da-phin','Cà phê sữa đá phin','cafe','ly',35000,11200,12,'photo-1517701604599-bb29b565090c.jpg','Ly 350 ml. Cà phê phin đậm, khuấy cùng sữa đặc và dùng với đá viên. Có sữa.'],
  ['TE-MT250','matcha-latte-nong','Matcha latte nóng','tra','ly',49000,19200,8,'photo-1515823064-d6e0c04616a7.jpg','Ly 250 ml. Bột trà xanh đánh mịn với nước ấm và sữa tươi, vị chát dịu. Có sữa và caffeine.'],
  ['TE-TC450','tra-den-chanh-tuoi','Trà đen chanh tươi','tra','ly',36000,10400,10,'photo-1556679343-c7306c1976bc.jpg','Ly 450 ml. Trà đen ủ đậm, chanh tươi, đường mía và đá. Vị chua nhẹ, hậu trà rõ.'],
  ['TE-OL400','tra-o-long-am','Trà ô long ấm','tra','ấm',48000,13600,6,'photo-1576092768241-dec231879fc3.jpg','Ấm 400 ml cho một đến hai người. Lá ô long ủ nóng, hương rang nhẹ, không thêm đường.'],
  ['TE-HH300','tra-hoa-qua-do','Trà hoa quả đỏ','tra','ly',39000,12500,6,'photo-1597318181409-cf64d0b5d8a2.jpg','Ly 300 ml. Đài hoa atisô đỏ ủ cùng táo khô và vỏ cam, dùng nóng, vị chua thanh.'],
  ['JU-XO400','sinh-to-xoai','Sinh tố xoài','do-uong','ly',49000,20300,6,'photo-1525385133512-2f3bdd039054.jpg','Ly 400 ml. Xoài chín xay cùng sữa chua, sữa đặc và đá, kết cấu sánh mịn. Có sữa.'],
  ['JU-CB400','chanh-bac-ha','Chanh bạc hà','do-uong','ly',35000,10800,8,'photo-1551024709-8f23befc6f87.jpg','Ly 400 ml. Nước cốt chanh tươi, lá bạc hà, đường mía và đá viên, không chứa cà phê.'],
  ['BK-CR075','croissant-bo','Croissant bơ','banh','chiếc',32000,14700,5,'photo-1555507036-ab1f4038808a.jpg','Một chiếc khoảng 75 g. Bánh sừng bò nhiều lớp, vỏ giòn, ruột mềm thơm bơ. Có lúa mì, trứng và sữa.'],
  ['BK-DA110','banh-kem-dau','Bánh kem dâu','banh','miếng',52000,23900,4,'photo-1565958011703-44f9829ba187.jpg','Một miếng khoảng 110 g. Cốt bánh bông lan xen lớp kem và dâu tươi, dùng lạnh. Có lúa mì, trứng và sữa.'],
  ['BK-MN120','banh-mi-nuong-bo','Bánh mì nướng bơ','banh','phần',36000,14200,5,'photo-1528735602780-2552fd46c7af.jpg','Hai lát bánh mì nướng giòn kèm bơ lạt, khoảng 120 g mỗi phần. Có lúa mì và sữa.'],
  ['FD-RA280','salad-bo-dau-ga','Salad bơ đậu gà','do-an','phần',69000,30400,4,'photo-1512621776951-a57141f2eefd.jpg','Phần 280 g gồm bơ, đậu gà, rau lá, cà chua bi và ớt chuông. Sốt chanh dầu ô liu để riêng.'],
  ['FD-TR300','salad-trung-bo','Salad trứng và bơ','do-an','phần',72000,32600,4,'photo-1490645935967-10de6ba17061.jpg','Phần 300 g gồm trứng luộc, bơ, rau xanh, cà chua và dưa leo, kèm sốt chanh. Có trứng.'],
  ['SET-LT02','latte-doi','Latte đôi','combo','bộ',84000,33400,0,'photo-1495474472287-4d71bcdd2085.jpg','Hai ly latte nóng 300 ml. Giá mua riêng 90.000 đồng, tiết kiệm 6.000 đồng. Có sữa.',[['CF-LT300',2]]],
  ['SET-CB02','cap-chanh-bac-ha','Cặp chanh bạc hà','combo','bộ',65000,21600,0,'photo-1551024709-8f23befc6f87.jpg','Hai ly chanh bạc hà 400 ml. Giá mua riêng 70.000 đồng, tiết kiệm 5.000 đồng.',[['JU-CB400',2]]],
];
const image = file => '/media/cafe/' + file;
const services = [
  ['TB-HOP10','Tiệc trà cho nhóm 10 người','teabreak',720000,'gói','Gồm 10 bánh croissant bơ, 5 trà đen chanh và 5 cà phê sữa đá. Cần xác nhận thời gian và tình trạng nguyên liệu trước khi nhận đặt.'],
  ['TB-BOX06','Hộp bánh cho cuộc họp','other',192000,'hộp','Một hộp 6 croissant bơ, đóng gói riêng từng chiếc. Có lúa mì, sữa và trứng. Liên hệ để xác nhận ngày nhận bánh.'],
];
const banners = [
  ['bac-xiu-phin','Bạc xỉu đá · 39.000 ₫','photo-1461023058943-07fcbe16d735.jpg','/san-pham/bac-xiu-da'],
  ['banh-nuong-bo','Croissant bơ nhiều lớp','photo-1555507036-ab1f4038808a.jpg','/san-pham/croissant-bo'],
  ['tra-am','Một ấm ô long cho hai người','photo-1576092768241-dec231879fc3.jpg','/san-pham/tra-o-long-am'],
];

async function publish(c) {
  await c.get("SELECT pg_advisory_xact_lock(hashtext('storefront:catalog'))");
  const changes = [];
  // A new database also needs the department keys used by order and inventory scopes.
  for (const [code, name] of [
    ['ceo','Văn phòng CEO'], ['sales','Kinh doanh'], ['marketing','Marketing'],
    ['cskh','Chăm sóc khách hàng'], ['ops','Vận hành'], ['supply','Mua hàng và kho'],
    ['finance','Tài chính kế toán'], ['hr','Nhân sự'], ['it','Công nghệ'],
    ['legal','Pháp chế'], ['qa','Chất lượng'], ['product','Sản phẩm'],
  ]) {
    await c.run('INSERT INTO departments(code,name) VALUES(?,?) ON CONFLICT(code) DO NOTHING',[code,name]);
  }
  const keyed = await c.get("SELECT 1 AS ok FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='audit_log' AND column_name='record_key'");
  async function record(table, action, before, after) {
    const item = after || before;
    if (keyed && (item.id || table === 'products')) {
      const { writeAudit } = require('./src/common/audit');
      await writeAudit(c, 'catalog', action, table, item.id || item.sku, before, after);
    }
    changes.push({ table, action, before, after });
  }
  for (const [sku, slug, name] of [
    ['CF-SUA-01','ca-phe-sua','Ca phe sua'], ['TRA-DAO-01','tra-dao','Tra dao'],
    ['BANH-01','banh-ngot','Banh ngot'], ['COMBO-SANG','combo-sang','Combo sang (ca phe + banh)'],
  ]) {
    const old = await c.get('SELECT * FROM products WHERE sku=? AND slug=? AND name=? AND is_published IS TRUE FOR UPDATE',[sku,slug,name]);
    if (old) {
      const row = await c.get('UPDATE products SET is_published=FALSE,updated_at=CURRENT_TIMESTAMP WHERE sku=? RETURNING *',[sku]);
      await record('products','update',old,row);
      if (sku === 'CF-SUA-01') {
        for (const predicate of [
          "channel='web' AND start_time='07:00' AND end_time='09:00' AND price=32000 AND priority=10",
          "channel='delivery' AND start_time IS NULL AND end_time IS NULL AND price=40000 AND priority=5",
        ]) {
          const rule = await c.get('DELETE FROM product_prices WHERE sku=? AND ' + predicate + ' RETURNING *',[sku]);
          if (rule) await record('product_prices','delete',rule,null);
        }
      }
    }
  }
  for (const [slug,title] of [['hero-combo-sang','Combo sang sieu tiet kiem'],['hero-teabreak','Teabreak van phong tron goi']]) {
    const old = await c.get('DELETE FROM banners WHERE slug=? AND title=? RETURNING *',[slug,title]);
    if (old) await record('banners','delete',old,null);
  }
  for (const [code,name] of [['DV-TEABREAK','Tiec teabreak van phong'],['DV-GIAO-TAN-NOI','Giao hang tan noi'],['DV-HOA-DON-VAT','Xuat HD VAT + hop dong']]) {
    const old = await c.get('SELECT * FROM services WHERE code=? AND name=? AND is_published IS TRUE FOR UPDATE',[code,name]);
    if (!old) continue;
    if (await c.get('SELECT 1 FROM service_requests WHERE service_id=? LIMIT 1',[old.id])) {
      await c.run('UPDATE services SET is_published=FALSE WHERE id=?',[old.id]);
      await record('services','update',old,{...old,is_published:false});
    } else {
      await c.run('DELETE FROM services WHERE id=?',[old.id]);
      await record('services','delete',old,null);
    }
  }
  const promo = await c.get("SELECT * FROM promotions WHERE code='KM-SANG' AND title='Giam 5k combo truoc 9h' AND is_active IS TRUE FOR UPDATE");
  if (promo && !promo.discount_type) {
    if (promo.used_count != null) {
      await c.run('UPDATE promotions SET is_active=FALSE WHERE id=?',[promo.id]);
      await record('promotions','update',promo,{...promo,is_active:false});
    } else {
      await c.run('DELETE FROM promotions WHERE id=?',[promo.id]);
      await record('promotions','delete',promo,null);
    }
  }
  for (const [i,[sku,slug,name,category,unit,price,cost,alert,pic,description,parts]] of menu.entries()) {
    const row = await c.get(
      `INSERT INTO products(sku,slug,name,category,unit,price,cost,stock_alert,images_json,description,badge,sort_order,is_published,is_combo)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,TRUE,?) ON CONFLICT(sku) DO NOTHING RETURNING *`,
      [sku,slug,name,category,unit,price,cost,alert,JSON.stringify([image(pic)]),description,parts?'combo':'moi',i+1,!!parts]);
    if (!row) {
      if (!await c.get('SELECT 1 FROM products WHERE sku=? AND slug=? AND is_combo=?',[sku,slug,!!parts])) throw Error('Trùng mã hàng: '+sku);
      continue;
    }
    await record('products','create',null,row);
    for (const [child,qty] of parts || []) {
      const part = await c.get('INSERT INTO product_combos(parent_sku,child_sku,qty) VALUES(?,?,?) RETURNING *',[sku,child,qty]);
      await record('product_combos','create',null,part);
    }
  }
  for (const [i,fields] of services.entries()) {
    const row = await c.get('INSERT INTO services(code,name,type,price,unit,description,is_published,sort_order) VALUES(?,?,?,?,?,?,TRUE,?) ON CONFLICT(code) DO NOTHING RETURNING *',[...fields,i+1]);
    if (row) await record('services','create',null,row);
  }
  for (const [i,[slug,title,pic,link]] of banners.entries()) {
    const row = await c.get('INSERT INTO banners(slug,title,image_url,link,sort_order,is_active) VALUES(?,?,?,?,?,TRUE) ON CONFLICT(slug) DO NOTHING RETURNING *',[slug,title,image(pic),link,i+1]);
    if (row) await record('banners','create',null,row);
  }
  // Older installations have numeric audit keys only. Anchor the batch to its lead banner.
  const batch = changes.filter(x => !keyed || (x.table !== 'products' && !(x.after || x.before).id));
  if (batch.length) {
    const banner = await c.get('SELECT id FROM banners WHERE slug=?',[banners[0][0]]);
    await c.run("INSERT INTO audit_log(actor,action,table_name,record_id,old_json,new_json) VALUES('catalog','update','banners',?,?,?)",
      [banner.id,JSON.stringify(batch.map(x=>x.before)),JSON.stringify(batch)]);
  }
  return changes.length;
}

tx(publish).then(count => console.log('Catalog changes:',count))
  .catch(err => { console.error(err.message); process.exitCode = 1; })
  .finally(() => closePool());

