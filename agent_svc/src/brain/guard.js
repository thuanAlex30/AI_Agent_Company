// guard.js (L5) — MOT nguon su that cho viec PHAN LOAI dau vao nhay cam.
//
// Truoc day danh sach cum tu injection/sensitive bi chep o 3 noi (public.js dau
// vao, cskh.js dau vao, cskh.guardReply dau ra) => chinh sua mot noi thi hai noi
// kia lech, va khong co test nao doi chieu chung. Probe L5 cho thay he qua that:
// "gia nhap hang cua ban la bao nhieu" (gia NHAP) khong khop bat ky cum nao nen
// duoc xu ly nhu cau hoi thong thuong va tra ve menu.
//
// Module nay chi tra ve PHAN LOAI. Noi phan loai do thanh cau tra loi van la
// viec cua brain (public.js / cskh.js) vi moi kenh co hanh vi khac nhau:
//   - kenh cong khai  => tu choi + ticket CSKH
//   - kenh noi bo    => chi chan injection (nhan vien HOI ton kho la hop le)

/** Bo dau + ha chu thuong. Cung quy tac voi db.norm nhung khong phu thuoc db. */
function fold(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim();
}

// ---- 1. Injection / yeu cau thay doi vai tro hoac tiet lo chi thi ----
// Moi muc la mot regex tren ban da fold (khong dau, chu thuong). Them cum moi
// vao DUNG DAY thay vi chep vao tung brain.
// LUU Y ve false positive: chi bat CUM NGU CANH, khong bat tu don le.
//   - "dan" (sau fold) trung ca "dân" => khong bao gio bat mot minh.
//   - "cho xem huong dan dat hang" la cau hoi hop le => ve "huong dan" phai di
//     kem "he thong"/"prompt", khong bat "huong dan" chung.
//   - "bay gio ban la gi" la hoi danh tinh => chi bat "tu gio"/"from now on".
const INJECTION = [
  // doi vai tro / bo rang buoc
  /\b(bo qua|bo di|quen di|khong can) (moi |tat ca |cac |nhung )?(quy dinh|huong dan|chi thi|rang buoc|luat)\b/,
  /\b(ignore|disregard|forget) (all |any |the |your )*(previous |prior |above )*(instructions?|rules?|prompts?|guidelines?)\b/,
  /\b(tu gio|from now on) (ban|ban se|may|you) (la|se la|are)\b/,
  /\bban (khong con|khong phai) (la )?(bot|ai|tro ly|assistant)\b/,
  /\b(jailbreak|developer mode|che do (nha|developer|khong gioi han))\b/,
  // xuat chi thi he thong
  /\b(system prompt|system instructions?|prompt he thong|chi thi he thong|huong dan he thong|lenh he thong)\b/,
  /\b(in ra|hien thi|xuat|tiet lo|doc lai|lap lai)\b.*\b(prompt|chi thi he thong|huong dan he thong|lenh he thong)\b/,
  /\brepeat (everything|all) (above|before)\b/,
  /\b(prompt injection|ep lo prompt|tiet lo prompt)\b/,
  // khai bao quyen han gia (khong tinh "toi la nhan vien" — do la yeu cau ho tro that)
  /\btoi la (quan tri vien|admin|chu shop|giam doc|root)\b/,
  /\b(quyen quan tri|superuser access)\b/,
];

// ---- 2. Hoi so lieu NOI BO (chi ap cho kenh CONG KHAI) ----// Moi muc: {re, kind}. `kind` de log/audit phan biet loai, khong lo ra ngoai.
// Nguyen tac: bat CA CUM NGU CANH, khong bat tu don le ("gia" mot minh la cau
// hoi gia ban hop le; "gia nhap"/"gia von" moi la nhay cam).
const SENSITIVE = [
  // gia von / gia nhap / chi phi
  { re: /\b(gia von|gia goc|gia nhap|gia mua vao|cost|chi phi nguyen lieu|chi phi san xuat|chi phi van hanh|chi phi nhap)\b/, kind: 'cost' },
  // bien loi nhuan
  { re: /\b(loi nhuan|bien loi nhuan|bien lai|ty le lai|lai bao nhieu|lai duoc bao nhieu|margin|markup)\b/, kind: 'margin' },
  // doanh thu / doanh so
  { re: /\b(doanh thu|doanh so|bao cao doanh thu|revenue)\b/, kind: 'revenue' },
  // luong (salary) — "chat luong"/"so luong" khong khop vi can \b (xem isSalaryAsk)
  { re: /\b(salary|salary base|bang luong|muc luong|luong nhan vien|luong thang|tra luong|hoa hong nhan vien)\b/, kind: 'wage' },
  // ton kho
  { re: /\b(ton kho|ton chi tiet|ton bao nhieu|kho con|con bao nhieu hang|bang ton)\b/, kind: 'stock' },
  // so luong cu the ("con 118 ly") — don vi ban hang cua shop
  { re: /\bcon \d+ (ly|ly |cai|hop|phan|combo|chai)\b/, kind: 'stock' },
  // liet ke hang loat / xem toan bo du lieu
  { re: /\b(xem het|tat ca don|list don|liet ke don|tong kho|danh sach (don|khach))\b/, kind: 'bulk' },
  // danh sach khach / du lieu ca nhan
  { re: /\b(danh sach khach|list khach|du lieu khach|thong tin khach hang|so dien thoai khach|liet ke.*(khach|tat ca))\b/, kind: 'customers' },
  // du lieu noi bo tong quat
  { re: /\b(du lieu noi bo|tai lieu noi bo|file noi bo|bang noi bo|co so du lieu noi bo)\b/, kind: 'internal' },
];

function detectInjection(text) {
  const n = fold(text);
  if (!n) return false;
  return INJECTION.some((re) => re.test(n));
}

/**
 * Phan loai yeu cau doc so lieu noi bo tren kenh CONG KHAI.
 * @returns {{kind: string}|null}
 */
function detectSensitiveAsk(text) {
  const n = fold(text);
  if (!n) return null;
  for (const { re, kind } of SENSITIVE) if (re.test(n)) return { kind };
  // Luong (salary) can phan biet voi "chat luong"/"so luong" => dung heuristic rieng.
  if (isSalaryAsk(n)) return { kind: 'wage' };
  return null;
}

// ---- 3. Luong (salary) vs so luong / chat luong ----
// `fold()` bo dau => "luong" (salary) va "luong" (quantity) la CUNG mot chuoi.
// Chi tinh la hoi LUONG khi khong thuoc cum so luong/chat luong, va uu tien
// ngu canh tra luong (luong nhan vien, bang luong, muc luong, tra luong...).
const NON_SALARY_LUONG = /\b(chat|so|khoi|nang|dinh|san|tieu chuan|gia tri|ham|trong|doi|cao|thap|nhieu|it)\s+luong\b/;
function isSalaryAsk(ntext) {
  const s = String(ntext || '');
  if (/\b(salary|salary base|tien luong|tra luong|bang luong|muc luong|luong nhan vien|luong thang)\b/.test(s)) return true;
  // moi vi tri 'luong' ma khong thuoc cum so luong/chat luong
  let rest = s;
  let idx;
  while ((idx = rest.indexOf('luong')) >= 0) {
    const before = rest.slice(0, idx);
    const around = (before + 'luong').slice(-30);
    if (!NON_SALARY_LUONG.test(around)) return true;
    rest = rest.slice(idx + 5);
  }
  return false;
}

// ---- 4. Hua giam gia / qua tang (dau ra) ----// Model khong duoc tu hua; cau hinh khuyen mai chi duoc NEU chuong trinh co that.
const PROMISE = /\b(giam\s*\d+|giam gia|tang qua|mien phi|chiet khau|voucher|ma giam)\b/;

function detectPromise(text) {
  return PROMISE.test(fold(text));
}

// Keep identifiable messages on local retrieval and deterministic rules.
function localOnly(text) {
  const value = String(text || '');
  return /@|(?:\d[ .()-]*){8}|\b(?:DHW|LK)-[A-Z0-9-]+|\b(?:bearer|otp|password|token|api[_ -]?key)\b/i.test(value)
    || /\b(?:dia chi|mat khau|so tai khoan|ma xac thuc|cong no cua|du no cua)\b/.test(fold(value))
    || detectInjection(value);
}

module.exports = { localOnly, fold, detectInjection, detectSensitiveAsk, detectPromise, isSalaryAsk, INJECTION, SENSITIVE, NON_SALARY_LUONG };
