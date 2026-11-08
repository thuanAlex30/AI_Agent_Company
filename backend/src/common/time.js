'use strict';
// common/time.js — PHASE 1A (R3): mot module thoi gian duy nhat.
//
// QUY UOC CUNG:
//   - Thoi diem tuyet doi: Date / ISO-UTC ('...Z'). API tra ISO-UTC cho CA 2 dialect
//     (hop dong response khong khac nhau theo dialect).
//   - "Ngay kinh doanh" (businessDay): chuoi 'YYYY-MM-DD' theo Asia/Ho_Chi_Minh,
//     tinh bang Intl.DateTimeFormat, KHONG dung new Date(toLocaleString()).
//   - isExpired(value, now): so sanh Date-voi-Date. Nhan Date | chuoi SQLite
//     'YYYY-MM-DD HH:mm:ss' (tuong thich nguoc: hieu la gio VN) | ISO.
const VN_TZ = 'Asia/Ho_Chi_Minh';
const VN_OFFSET_MS = 7 * 3600 * 1000;

function pad2(n) { return String(n).padStart(2, '0'); }

/** Trich Y/M/D/H/M/S theo gio VN, khong qua Date/UTC cho phan "ngay". */
function vnParts(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: VN_TZ,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(dt);
  const g = (t) => parts.find((p) => p.type === t).value;
  // Intl co the tra hour='24' luc nua dem — chuan hoa ve '00'.
  let hh = g('hour');
  if (hh === '24') hh = '00';
  return { y: g('year'), m: g('month'), d: g('day'), hh, mm: g('minute'), ss: g('second') };
}

/** Ngay kinh doanh theo gio VN: 'YYYY-MM-DD'. Ho tro offset ngay. */
function businessDayVN(date = new Date(), offsetDays = 0) {
  const t = vnParts(date);
  if (!offsetDays) return `${t.y}-${t.m}-${t.d}`;
  const baseUtc = Date.UTC(Number(t.y), Number(t.m) - 1, Number(t.d)) + offsetDays * 86400000;
  return new Date(baseUtc).toISOString().slice(0, 10);
}

/** So phut tu 00:00 VN (dung cho price.js — thay anti-pattern toLocaleString). */
function nowMinutesVN(date = new Date()) {
  const t = vnParts(date);
  return Number(t.hh) * 60 + Number(t.mm);
}

/** Thoi diem hien tai (tuyet doi). */
function nowUtc(date = new Date()) {
  return date instanceof Date ? date : new Date(date);
}

/** ISO-UTC cho API/DB: 'YYYY-MM-DDTHH:mm:ss.sssZ'. */
function nowUtcISO(date = new Date()) {
  return new Date(date).toISOString();
}

/** Cong tru phut tren mot moc (tra Date). */
function addMinutes(d, n) {
  const base = toDate(d);
  if (!base) return null;
  return new Date(base.getTime() + Number(n) * 60000);
}

/**
 * Chuan hoa moi dang gia tri thoi gian ve Date (hoac null neu rong/khong parse duoc).
 *  - Date -> giu nguyen (clone)
 *  - number -> new Date(number)
 *  - string ISO co TZ ('Z' hoac ±hh:mm) -> new Date(s)
 *  - 'YYYY-MM-DD HH:mm:ss' (du lieu cu gio VN, khong TZ) -> hieu la gio VN (UTC+7)
 *  - 'YYYY-MM-DDTHH:mm:ss' (khong TZ) -> hieu la gio VN (tuong thich nguoc)
 *  - 'YYYY-MM-DD' -> 00:00 gio VN ngay do
 */
function toDate(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : new Date(value.getTime());
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  const s = String(value).trim();
  if (!s) return null;
  // ISO co TZ ro rang -> de Date tu parse.
  if (/[zZ]$/.test(s) || /[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
  if (m) {
    const [, Y, Mo, D, H, Mi, Se = '00'] = m;
    const utcMs = Date.UTC(Number(Y), Number(Mo) - 1, Number(D), Number(H), Number(Mi), Number(Se)) - VN_OFFSET_MS;
    const d = new Date(utcMs);
    return isNaN(d.getTime()) ? null : d;
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const [, Y, Mo, D] = m;
    const d = new Date(Date.UTC(Number(Y), Number(Mo) - 1, Number(D)) - VN_OFFSET_MS);
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Het han chua? So sanh Date-voi-Date (khong so chuoi).
 *  - value rong/null -> coi nhu KHONG het han (giong hanh vi cu cho locked_until:
 *    null nghia la khong bi khoa). Rieng refresh expires_at luon co gia tri nen
 *    khong anh huong.
 *  - value co gia tri nhung khong parse duoc -> coi nhu HET HAN (fail-closed).
 */
function isExpired(value, now = new Date()) {
  if (value == null || value === '') return false;
  const v = toDate(value);
  if (!v) return true;
  const n = toDate(now) || new Date();
  return v.getTime() < n.getTime();
}

module.exports = {
  VN_TZ,
  vnParts,
  businessDayVN,
  nowMinutesVN,
  nowUtc,
  nowUtcISO,
  addMinutes,
  toDate,
  isExpired,
};
