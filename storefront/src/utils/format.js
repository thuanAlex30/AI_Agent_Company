// utils/format.js — Format tieng Viet. QUAN TRONG: dung Intl.NumberFormat CACHE,
// khong tao moi moi lan render.
//
// Vấn đề đo được (scripts/cpu-profile.cjs, CPU throttling 4x):
//   `Number(x).toLocaleString('vi-VN')` tao MOT Intl.NumberFormat moi O LAN GOC
//   moi ~ 40–80us tren may nay. ProductCard render 12 the -> 24 lan (gia + gia goc)
//   -> ~242ms self-time trong `PriceTag` (nhin duoi day: function `ze` trong bundle).
//   Day la nguon lon nhat cua "Script Evaluation" (608ms) -> TBT > 200ms.
//
// Cách sửa: tao Intl.NumberFormat 1 LAN o module scope, dung lai cho moi so.
//   `Intl.NumberFormat` la stateless & reusable -> dung chung an toan.
const VND = new Intl.NumberFormat('vi-VN');

export function wholeVND(value) {
  if (typeof value === 'bigint') return value;
  if (Number.isSafeInteger(value) || (typeof value === 'string' && /^-?\d+$/.test(value.trim()))) return BigInt(value);
  return null;
}

export function fmtVND(n) {
  const value = wholeVND(n);
  return value == null ? '—' : VND.format(value) + 'đ';
}

export function lineAmount(price, qty) {
  const amount = wholeVND(price);
  const count = wholeVND(qty);
  return amount == null || count == null ? null : amount * count;
}

// [U6] Chuẩn hoá SĐT VN: bỏ space/chấm/gạch/ngoặc, +84|84 -> 0
export function normalizePhoneVN(s = '') {
  let v = String(s || '').trim().replace(/[\s.\-()]/g, '');
  if (v.startsWith('+84')) v = '0' + v.slice(3);
  else if (/^84\d{9,10}$/.test(v)) v = '0' + v.slice(2);
  return v;
}
export function isPhoneVN(s = '') {
  return /^0\d{9,10}$/.test(normalizePhoneVN(s));
}
// [U6] Lỗi thân thiện cho khách: không lộ SKU/tồn kho/jargon kỹ thuật
export function friendlyOrderError(e) {
  const code = (e && e.code) || '';
  const msg = (e && e.message) || '';
  if (code === 'NOT_FOUND' || /SKU|ngừng bán/i.test(msg)) return 'Món bạn chọn đã ngừng bán. Vui lòng chọn món khác rồi đặt lại.';
  if (code === 'VALIDATION') return /địa chỉ/i.test(msg) ? 'Vui lòng nhập địa chỉ giao hàng đầy đủ (số nhà, đường, quận/huyện).' : (/số điện thoại|SDT/i.test(msg) ? 'Số điện thoại chưa đúng. Ví dụ: 0901234567' : (msg || 'Thông tin chưa đầy đủ, vui lòng kiểm tra lại.'));
  if (code === 'RATE_LIMIT' || /nhanh/i.test(msg)) return 'Bạn thao tác hơi nhanh, vui lòng thử lại sau ít phút.';
  if ((e && e.status >= 500) || /mạng|kết nối|máy chủ/i.test(msg)) return 'Mạng chậm hoặc hệ thống đang bận. Vui lòng thử lại sau ít phút — đơn sẽ không bị trùng.';
  return msg && !/\bSKU\b|webhook|HMAC|pending_approval|unpaid/i.test(msg) ? msg : 'Đặt hàng chưa thành công. Vui lòng kiểm tra lại thông tin rồi thử lại — đơn sẽ không bị trùng.';
}
export const ORDER_STATUS_VN = {
  pending: 'Chờ duyệt', pending_approval: 'Đang chờ duyệt', draft: 'Đang chờ duyệt',
  approved: 'Đã duyệt', in_progress: 'Đang chuẩn bị', delivered: 'Đã giao',
  paid: 'Đã thanh toán', partial: 'Đã thanh toán một phần', unpaid: 'Chưa thanh toán',
  shipping: 'Đang giao', failed: 'Giao chưa thành công', closed: 'Đã đóng', done: 'Hoàn tất', cancelled: 'Đã hủy', rejected: 'Đã bị từ chối', refunded: 'Đã ghi nhận yêu cầu hoàn tiền',
};
export function statusVN(s) { return ORDER_STATUS_VN[String(s || '')] || 'Đang xử lý'; }
const PAYMENT_STATUS_VN = {
  pending:'Đang chờ xác nhận thanh toán', confirmed:'Đã xác nhận thanh toán',
  paid:ORDER_STATUS_VN.paid, partial:ORDER_STATUS_VN.partial, unpaid:ORDER_STATUS_VN.unpaid,
  failed:'Thanh toán chưa thành công', expired:'Phiên thanh toán đã hết hạn', refunded:ORDER_STATUS_VN.refunded,
};
export function paymentStatusVN(status) {
  return Object.hasOwn(PAYMENT_STATUS_VN, status) ? PAYMENT_STATUS_VN[status] : 'Chưa xác định trạng thái thanh toán';
}

export function norm(s = '') {
  return String(s).toLowerCase().normalize('NFD')
    .replace(/[đ]/g, 'd').replace(/[Đ]/g, 'd')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
export function uuid() {
  return (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(16).slice(2));
}
// [U6] VietQR helpers: chi dung khi backend da cau hinh tai khoan that
export const PAY_METHOD_VN = { bank: 'Chuyển khoản VietQR', cash: 'COD (tiền mặt khi nhận)', ewallet: 'Ví điện tử' };
export const DELIVERY_TYPE_VN = { delivery: 'Giao hàng', pickup: 'Nhận tại quán' };
export function payMethodVN(v) { return PAY_METHOD_VN[v] || 'Thanh toán'; }
export function deliveryTypeVN(v) { return DELIVERY_TYPE_VN[v] || 'Nhận tại quán'; }

// Ngay hom nay theo GIO DIA PHUONG dang YYYY-MM-DD.
// Khong dung toISOString(): no la UTC, nen tu 00:00 den 07:00 gio VN se tra ve
// NGAY HOM QUA -> min cua o chon ngay cho phep dat lich da qua.
export function todayISO(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// dem nguoc den 9h sang hom nay (flash-sale combo)
export function flashLeft() {
  const now = new Date();
  const end = new Date(now);
  end.setHours(9, 0, 0, 0);
  if (end <= now) end.setDate(end.getDate() + 1);
  const s = Math.floor((end - now) / 1000);
  const h = String(Math.floor(s / 3600)).padStart(2, '0');
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${h}:${m}:${ss}`;
}
