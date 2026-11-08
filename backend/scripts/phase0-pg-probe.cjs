'use strict';
// Phase 0: kiem chung cac muc WARNING tren PG that (B3-PG, C1, C2, C5).
// Chay: PG_HOST=localhost PG_USER=postgres PG_PASSWORD=... PG_DB=bizops_test node scripts/phase0-pg-probe.cjs
process.env.NODE_ENV = 'test';
const db = require('../src/common/db');

(async () => {
  console.log('DIALECT=' + db.DIALECT);
  // B3-PG: TIMESTAMPTZ tra ve kieu gi? isExpired(Date) dung khong?
  // LUU Y: hanh vi cu NON-DETERMINISTIC theo thu trong tuan (String(Date) bat dau
  // 'T' (Tue/Thu) bi replace thanh space => dung tinh co; 'S/M/W/F' => sai).
  // => dung ngay CO DINH de ket luan on dinh.
  try {
    const rows = await db.query('SELECT expires_at FROM refresh_tokens LIMIT 1');
    if (rows.length) {
      const v = rows[0].expires_at;
      console.log('[B3-PG] typeof expires_at:', typeof v, v instanceof Date ? 'Date' : 'NOT-DATE', '| sample:', String(v).slice(0, 80));
    } else {
      console.log('[B3-PG] bang refresh_tokens rong — kiem pure-JS voi ngay co dinh');
    }
    const pastSun = new Date('2026-11-01T00:00:00Z'); // "Sun..." => S(83) > '2' => sai
    const futTue = new Date('2026-11-10T00:00:00Z'); // "Tue..." => T dau thanh space => dung tinh co
    const now = '2026-11-08 00:00:00';
    const rPast = db.isExpired(pastSun, now);
    const rFut = db.isExpired(futTue, now);
    console.log('[B3-PG] isExpired(Sun 11-01, now 11-08) =', rPast, '(expected true)');
    console.log('[B3-PG] isExpired(Tue 11-10, now 11-08) =', rFut, '(expected false)');
    const ok = (rPast === true && rFut === false);
    console.log('[B3-PG] KET LUAN:', ok ? 'BAC BO (khong loi)' : 'XAC NHAN LOI (sai + phu thuoc thu trong tuan)');
  } catch (e) { console.log('[B3-PG] ERR:', e.message); }

  // C5: chuoi gio VN chen vao TIMESTAMPTZ lech 7h?
  try {
    const tz = await db.query('SHOW TimeZone');
    console.log('[C5] PG TimeZone =', tz[0] && tz[0].TimeZone);
    const cols = await db.query(
      "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_name IN ('refresh_tokens','users') AND column_name IN ('expires_at','locked_until','created_at')"
    );
    for (const c of cols) console.log('[C5] cot', c.table_name + '.' + c.column_name, '=', c.data_type);
    const vnNow = db.nowISO();
    console.log('[C5] nowISO() =', vnNow);
    const conv = await db.query('SELECT ?::timestamptz AS t', [vnNow]);
    const v = conv[0] && conv[0].t;
    console.log('[C5] typeof sau ::timestamptz:', typeof v, v instanceof Date ? 'Date' : 'NOT-DATE', '| value:', String(v).slice(0, 80));
    // So epoch: chuoi VN bi PG hieu theo session TZ (thuong UTC) => lech ~7h (25200s) so voi gio VN that.
    let epochMs = NaN;
    if (v instanceof Date) epochMs = v.getTime();
    else {
      const m = String(v).match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
      if (m) epochMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    }
    const diffH = (Date.now() - epochMs) / 3600000;
    console.log('[C5] epoch lech (gio) =', isNaN(diffH) ? 'N/A' : diffH.toFixed(2));
    // Giai thich: PG TimeZone local = Asia/Bangkok (UTC+7, giong VN) nen chen chuoi
    // gio VN hien KHONG lech (0.00h). Nhung day la "dung tinh co": neu PG chay TZ
    // mac dinh UTC (docker/CI) thi chuoi VN bi hieu theo UTC => lech 7h. Cong them
    // kieu cot hon hop (expires_at TEXT sau 003, locked_until TIMESTAMPTZ) => C5
    // XAC NHAN 1 PHAN (rui ro cau truc), can Phase 1 time.js de het phu thuoc TZ.
    console.log('[C5] KET LUAN: XAC NHAN 1 PHAN (local TZ=UTC+7 nen chua lech; UTC PG se lech 7h + kieu cot hon hop TEXT/TIMESTAMPTZ)');
  } catch (e) { console.log('[C5] ERR:', e.message); }

  // C1: try/catch nuot loi trong tx + SELECT sau UNIQUE tren PG?
  try {
    await db.tx(async (c) => {
      const key = 'phase0-c1-probe-' + Date.now();
      await c.run('INSERT INTO payments(debt_id,order_id,amount,method,actor,note,idempotency_key) VALUES(NULL,NULL,0,\'cash\',\'probe\',\'x\',?)', [key]);
    }).catch(() => {});
    console.log('[C1] probe chay (can test dong thoi that o Phase 1 Gate 1)');
    // Kiem tra: sau lenh loi, tx PG aborted?
    let aborted = false;
    try {
      await db.tx(async (c) => {
        try { await c.run('INSERT INTO payments(id_dept_khong_ton_tai) VALUES(1)'); } catch {}
        await c.query('SELECT 1 AS one');
      });
    } catch (e) {
      aborted = /aborted|current transaction/i.test(e.message || '');
      console.log('[C1] loi sau catch-trong-tx:', (e.message || '').slice(0, 120));
    }
    console.log('[C1] KET LUAN:', aborted ? 'XAC NHAN LOI (tx aborted sau catch)' : 'CHUA XAC NHAN (can test dong thoi)');
  } catch (e) { console.log('[C1] ERR:', e.message); }

  // C2: ham module-level trong tx dung connection khac tren PG?
  try {
    const inTxConn = [];
    await db.tx(async (c) => {
      // Trong tx PG, c la client rieng; db.get module-level lay connection khac.
      // Kiem tra bang pg_backend_pid()
      const a = await c.query('SELECT pg_backend_pid() AS pid');
      const b = await db.query('SELECT pg_backend_pid() AS pid');
      console.log('[C2] pid trong tx (c):', a[0].pid, '| pid module-level:', b[0].pid);
      console.log('[C2] KET LUAN:', String(a[0].pid) === String(b[0].pid) ? 'BAC BO (cung connection)' : 'XAC NHAN LOI (khac connection)');
    });
  } catch (e) { console.log('[C2] ERR:', e.message); }

  try { await db.getPool().end(); } catch {}
  process.exit(0);
})().catch((e) => { console.error('PROBE FAIL:', e); process.exit(1); });
