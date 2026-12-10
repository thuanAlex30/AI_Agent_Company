/**
 * Sinh ma nghiep vu (order/ticket/customer...) KHONG dua vao dong ho.
 *
 * PHASE 6 (A11) fix: truoc day `'DHW-' + String(Date.now()).slice(-8)` lap lai
 * sau ~27,8 gio (KH-WEB-: ~16,7 phut) va va cham khi 2 request cung ms.
 * Ma don lai chinh la `lookup_code` (yeu to 1 cua tra cuu 2 yeu to) => doan duoc
 * theo thoi diem.
 *
 * Nay: ngau nhien tu crypto (khong doan duoc, khong lap theo chu ky) + 1 ky tu
 * checksum de bat loi go sai ma khi khach doc ma tren hoa don.
 *
 * Alphabet bo cac ky tu de nham (0/O, 1/I/L) de doc/chep tay chinh xac hon.
 */
const crypto = require('crypto');

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 31 ky tu, khong 0/O/1/I/L
const BASE = ALPHABET.length;

function randChars(n) {
  const out = [];
  // Rejection sampling de phan bo deu (khong lech do 256 % 31).
  const limit = Math.floor(256 / BASE) * BASE;
  while (out.length < n) {
    for (const b of crypto.randomBytes(n * 2)) {
      if (b >= limit) continue;
      out.push(ALPHABET[b % BASE]);
      if (out.length === n) break;
    }
  }
  return out.join('');
}

/** Checksum mod-BASE tren cac ky tu (bat loi go sai 1 ky tu / dao 2 ky tu). */
function checksum(str) {
  let sum = 0;
  for (let i = 0; i < str.length; i++) {
    const v = ALPHABET.indexOf(str[i]);
    if (v < 0) continue;
    sum = (sum * 2 + v * (i + 1)) % BASE;
  }
  return ALPHABET[sum];
}

/**
 * Tao ma dang `PREFIX-XXXXX-C`.
 * @param {string} prefix vi du 'DHW', 'KH', 'TCK'
 * @param {number} len so ky tu ngau nhien (mac dinh 6)
 */
function newBusinessCode(prefix, len = 6) {
  const body = randChars(len);
  return `${prefix}-${body}-${checksum(body)}`;
}

/** Kiem tra ma co dung checksum khong (phat hien go sai ma). */
function isValidBusinessCode(code) {
  const m = /^([A-Z]+)-([A-Z0-9]+)-([A-Z0-9])$/.exec(String(code || '').toUpperCase());
  if (!m) return false;
  return checksum(m[2]) === m[3];
}

/**
 * Ma tra cuu (yeu to 1) TACH RIENG khoi ma don: 8 ky tu ngau nhien + checksum.
 * Khong suy ra duoc tu ma don va nguoc lai.
 */
function newLookupCode() {
  return newBusinessCode('LK', 8);
}

module.exports = { newBusinessCode, newLookupCode, isValidBusinessCode, checksum, ALPHABET };
