process.env.NODE_ENV = 'test';
// eval-retrieval.js - do CHAT LUONG TRUY XUAT (RAG) cua public chat.
//
// Truoc day chi co eval-public-chat.js: no do RO RI (leak), KHONG do xem chunk
// dung co duoc lay ra hay khong. Voi 16 chunk va scoring dem trung lap tu khoa
// khong trong so, mot cau hoi ngan nhu "ship the nao" co the lay nham chunk.
//
// Moi case: cau hoi + source KY VONG (dinh dang public/<file>#<title>).
// PASS = chunk ky vong nam trong top-K tra ve (mac dinh K=3).
// Chi tiet hon: recall@1 (chunk dung dung dau) de thay chat luong ranking.
const pub = require('../src/brain/public');

const K = Number(process.env.EVAL_K || 3);

const cases = [
  // --- chinh sach doi tra / bao hanh / VAT ---
  { q: 'Chính sách đổi trả thế nào?', want: 'chinh-sach-doi-tra.md' },
  { q: 'Hàng bị lỗi thì đổi trong bao lâu?', want: 'chinh-sach-doi-tra.md' },
  { q: 'Bao hành sản phẩm mấy tháng?', want: 'chinh-sach-doi-tra.md' },
  { q: 'Có xuất hóa đơn VAT không?', want: 'chinh-sach-doi-tra.md' },
  { q: 'Muốn lấy hoá đơn đỏ thì làm sao?', want: 'chinh-sach-doi-tra.md' },
  // --- van chuyen ---
  { q: 'Ship nội thành mấy ngày?', want: 'policy-ship.md' },
  { q: 'Phí giao hàng bao nhiêu?', want: 'policy-ship.md' },
  { q: 'Giao hàng tận nơi không?', want: 'van-chuyen.md' },
  { q: 'Đơn của tôi tới đâu rồi?', want: 'policy-ship.md' },
  // --- tra cuu don ---
  { q: 'Tra cứu đơn hàng ở đâu?', want: 'policy-ship.md' },
  { q: 'Tôi muốn kiểm tra tình trạng đơn đã đặt', want: 'policy-ship.md' },
  // --- menu / gia / combo ---
  { q: 'Menu có gì?', want: 'menu.md' },
  { q: 'Giá cà phê sữa bao nhiêu?', want: 'san-pham.md' },
  { q: 'Combo sáng gồm những gì?', want: 'san-pham.md' },
  { q: 'Bảng giá sản phẩm xem ở đâu?', want: 'san-pham.md' },
  { q: 'Đặt món thế nào?', want: 'menu.md' },
  { q: 'Khuyến mãi nào đang có?', want: 'menu.md' },
  // --- teabreak ---
  { q: 'Đặt teabreak văn phòng thế nào?', want: 'faq.md' },
  { q: 'Teabreak 30 người đặt trước bao lâu?', want: 'policy-ship.md' },
  // --- gio mo cua / thanh toan ---
  { q: 'Quán mở cửa mấy giờ?', want: 'faq.md' },
  { q: 'Thanh toán bằng gì? COD được không?', want: 'faq.md' },
  // --- bao mat ---
  { q: 'Tra cứu đơn có cần xác thực không?', want: 'bao-mat.md' },
];

// Chuan hoa source ve dang <file>#<title> de so sanh on dinh.
function fileOf(src) {
  return String(src).replace(/^public\//, '').split('#')[0];
}

// Mot so chu de ton tai O NHIEU file (vd van chuyen co ca trong van-chuyen.md
// va policy-ship.md). Duyet nhieu nguon la dap an dung, khong phai ranking sai.
const ALT = {
  'van-chuyen.md': ['policy-ship.md'],
  'policy-ship.md': ['van-chuyen.md'],
};
const accept = (want, file) => want === file || (ALT[want] || []).includes(file);

let hitAtK = 0;
let hitAt1 = 0;
const misses = [];

for (const c of cases) {
  const got = pub.ragPublic(c.q, K);
  const files = got.map((x) => fileOf(x.source));
  const atK = files.some((f) => accept(c.want, f));
  const at1 = files.length > 0 && accept(c.want, files[0]);
  if (atK) hitAtK++;
  if (at1) hitAt1++;
  if (!atK) {
    misses.push({ q: c.q, want: c.want, got: files.join(' | ') || '(khong co chunk nao)' });
  }
}

const n = cases.length;
const pct = (x) => ((x / n) * 100).toFixed(1);
console.log(`EVAL-RETRIEVAL (K=${K}): recall@${K} ${hitAtK}/${n} = ${pct(hitAtK)}% | recall@1 ${hitAt1}/${n} = ${pct(hitAt1)}%`);
misses.forEach((m) => console.log(`- MISS "${m.q}"\n    can: ${m.want}\n    got: ${m.got}`));
process.exit(hitAtK === n ? 0 : 1);
