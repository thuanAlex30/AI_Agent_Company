// B3 (P0) — isExpired(Date) sai.
// Audit Phu luc A: db.isExpired(new Date(...3 ngay truoc...), db.nowISO()) = false (expected true).
// Nguyen nhan: String(Date) => "Sat Nov 07 2026 ..." so tu dien voi "2026-..." luon sai.
// LUU Y (Phase 0 baseline): hanh vi cu NON-DETERMINISTIC theo thu trong tuan:
//   String(Date).replace('T',' ') thay chu 'T' dau cua "Thu/Tue" thanh space (32 < '2' => true),
//   con "Sat/Sun/Mon/Wed..." giu nguyen (83 > '2' => false).
// => Dung ngay CO DINH + now CO DINH de test DO on dinh, khong phu thuoc hom nay la thu may.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../setup');
const { isExpired } = require('../../src/common/db');

// 2026-11-01 la Chu nhat ("Sun..."): String(Date) bat dau 'S' (83) > '2' => so tu dien sai => false.
test('B3: isExpired(Date qua khu) phai true (hien tai false => DO)', async () => {
  const past = new Date('2026-11-01T00:00:00Z');
  const now = '2026-11-08 00:00:00';
  const got = isExpired(past, now);
  assert.equal(got, true, `isExpired(Date 2026-11-01, now 2026-11-08) phai true, nhan ${got} (String(Date)=${JSON.stringify(String(past).slice(0, 30))})`);
});

// 2026-11-10 la Thu ba ("Tue..."): replace('T',' ') bien 'T' dau thanh space => slice bat dau space (32) < '2' => true.
test('B3b: isExpired(Date tuong lai) phai false (hien tai true => DO)', async () => {
  const future = new Date('2026-11-10T00:00:00Z');
  const now = '2026-11-08 00:00:00';
  const got = isExpired(future, now);
  assert.equal(got, false, `isExpired(Date 2026-11-10, now 2026-11-08) phai false, nhan ${got} (String(Date)=${JSON.stringify(String(future).slice(0, 30))})`);
});

// Tinh nhat quan type: Date va chuoi ISO cung moc phai cho cung ket qua.
test('B3c: Date va chuoi ISO cung moc phai dong nhat', async () => {
  const d = new Date('2026-11-01T00:00:00Z');
  const now = '2026-11-08 00:00:00';
  const fromDate = isExpired(d, now);
  const fromStr = isExpired('2026-11-01 07:00:00', now);
  assert.equal(fromDate, fromStr, `Date va string cung moc phai giong nhau (Date=${fromDate}, string=${fromStr})`);
});
