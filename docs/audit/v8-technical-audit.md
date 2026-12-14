# AI_Agent_Company (BizOps AI) — Báo cáo đánh giá kỹ thuật

**Đối tượng:** `github.com/thuanAlex30/AI_Agent_Company`, nhánh `main`, commit `2bced42` ("v11.5nwe12")
**Ngày audit:** 07/11/2026
**Góc nhìn:** kiến trúc sư / reviewer kỹ thuật độc lập — soi logic nghiệp vụ, tính đúng đắn giao dịch, bảo mật, và **sự nhất quán giữa code ↔ tài liệu ↔ cấu hình triển khai**.

---

## 0. Phạm vi và phương pháp (đọc trước để biết mức tin cậy)

GitHub chặn `web_fetch` nên tôi `git clone` repo về sandbox, sau đó:

- Đọc toàn bộ lớp lõi backend: `config`, `server`, `common/{auth,db,security,scope,audit,errors,upload,scheduler}`, `modules/{sales,finance,supply,governance/approvals}`, `routes/{auth,supply}`, `public/{orders,lookup,webhook,price,chat,limiters}`; `agent_svc` (`server`, `config`, `db`, `routes/chat`, `brain/public`); `docker-compose.yml`, 2 file `nginx.conf`, `Dockerfile`, `.env.example`, README, CI.
- `npm install` + chạy **test suite thật** (SQLite) + `scripts/verify.js`.
- Viết **PoC chạy thật** trên DB SQLite tạm cho các lỗi quan trọng nhất.

Ký hiệu mức xác minh ở mỗi phát hiện:

| Ký hiệu | Ý nghĩa |
|---|---|
| ✅ **ĐÃ CHẠY** | Tôi đã tái hiện bằng mã chạy thật (xem Phụ lục A) |
| 🔎 **ĐỌC CODE** | Suy ra chắc chắn từ code, chưa chạy riêng |
| ⚠️ **CẦN XÁC NHẬN** | Suy luận từ cấu hình/hành vi PostgreSQL/Docker; **chưa** chạy trên môi trường thật (tôi không có Docker + PG trong sandbox). Nên kiểm chứng trước khi sửa |

**Chưa review (nói rõ để không hiểu nhầm là "đã sạch"):** ERP frontend (ngoài `api.js`), phần lớn trang storefront, migration 002–006 và seed, các module HR/IT/QA/risk/marketing/helpdesk, 12 skill của agent và `brain/cskh.js`, `Dockerfile.backup`/script backup–restore, `docs/*.md`, `archive/`, `newpromt/`, `prompts/`, test chi tiết từng file. Mọi nhận xét "toàn hệ thống" bên dưới chỉ đúng trong phạm vi đã đọc.

---

## 1. Kết luận tổng thể

**Điểm mạnh thật sự (đáng ghi nhận):** đây là một dự án có kỷ luật kỹ thuật hiếm thấy ở quy mô một người làm: có *contract* (RBAC matrix, approval matrix, state machine, invariants), ADR, ledger tồn kho append-only, audit log ghi cùng transaction, idempotency key, webhook ký HMAC trên byte thô, refresh-token rotation, CSRF double-submit, container hardening. Test suite **chạy xanh 133/134** và `verify.js` **PASS 819 assert**.

**Nhưng nhận định "đã đóng toàn bộ P0 → P2" (README) là chưa đúng.** Tôi tìm thấy một lớp lỗi *logic nghiệp vụ và nhất quán hệ thống* mà test hiện tại không bắt được, vì test chủ yếu: (a) chạy trên SQLite với mutex toàn cục che hết race, (b) kiểm từng module riêng lẻ chứ không kiểm *vòng đời xuyên module* (đơn → kho → công nợ → thanh toán → hủy/hoàn), (c) E2E idempotency gửi **tuần tự**, không đồng thời.

Hai lỗi nặng nhất, cả hai đều đã tái hiện bằng mã chạy:

1. **Đơn web ≥ 50.000.000đ kẹt vĩnh viễn ở `pending_approval`**: không có đường duyệt nào cho đơn không có hợp đồng; khách trả tiền qua webhook → hệ thống ghi nhận `200 paid-recorded`, công nợ `done`, nhưng đơn vẫn `pending_approval`, **không hủy được, không hoàn được**. (A1)
2. **Hủy/hoàn đơn combo hoàn kho sai SKU**: thành phần đã trừ không bao giờ được trả lại, còn SKU cha nhận "tồn ma". Shipment của đơn đã hủy vẫn `pending`. (A3, A4)

---

## 2. Năm nguyên nhân gốc (gom lại — sửa gốc thì hết cả họ lỗi)

| # | Nguyên nhân gốc | Họ lỗi sinh ra |
|---|---|---|
| **R1** | **State machine đơn hàng gộp 2 chiều độc lập** (tiến độ giao hàng + tình trạng thanh toán) vào 1 enum tuyến tính | A1, A2, A8, lookup hiển thị "hoàn tất" sai |
| **R2** | **Không có "đối xứng đảo" cho thao tác kho**: hủy/hoàn tự tính lại thay vì đảo đúng các `stock_moves` đã ghi | A3, A5, A6, A7 |
| **R3** | **Ba "đồng hồ" trộn lẫn**: chuỗi giờ VN (`nowISO`), chuỗi UTC (`toUtcDateTime`), và `CURRENT_TIMESTAMP` của DB; thêm `pg` trả `Date` còn SQLite trả chuỗi | B1, B3, C5, cashflow |
| **R4** | **Lớp DB "tương thích 2 dialect" tự chế bằng regex** + khác biệt ngữ nghĩa transaction giữa SQLite (mutex, re-entrant) và PostgreSQL (aborted-tx, connection riêng) | C1–C4, idempotency trên PG |
| **R5** | **Triển khai thật ≠ giả định trong code**: `TRUST_PROXY=loopback` nhưng proxy là container khác; nginx storefront proxy cả `/api/` ra public; `depends_on` mâu thuẫn "soft dependency" | B6, B7, C-OPS |

---

## 3. Bảng tóm tắt phát hiện

Mức độ: **P0** = sai tiền/kho/phân quyền hoặc chặn vận hành; **P1** = lỗi logic/bảo mật có điều kiện; **P2** = nợ kỹ thuật/nhất quán.

| ID | Mức | Tiêu đề | Xác minh |
|---|---|---|---|
| A1 | P0 | Đơn ≥50tr kẹt `pending_approval`; webhook nuốt lỗi chuyển trạng thái | ✅ |
| A2 | P0 | Enum trạng thái đơn trộn giao hàng + thanh toán; `paid` không thể → `done` | ✅ |
| A3 | P0 | Hủy/hoàn đơn combo hoàn sai SKU (ERP không explode combo, storefront có) | ✅ |
| A4 | P0 | Hủy đơn không hủy shipment; đơn chưa duyệt đã trừ kho + tạo công nợ + shipment | ✅ |
| A5 | P0 | Dòng trùng SKU + idempotency key ⇒ trừ kho thiếu | ✅ |
| A6 | P1 | `adjust` âm không kiểm tồn ⇒ tồn âm | ✅ |
| A7 | P0 | `receivePO` gọi lại ⇒ nhân đôi tồn kho và công nợ phải trả | ✅ |
| A8 | P1 | `recordPayment` không kiểm trạng thái công nợ; hoàn tiền không mở lại; hủy ghi đè công nợ đã trả | 🔎 |
| A9 | P1 | `runReconciliation`: dữ liệu công nợ cũ trong vòng lặp ⇒ throw giữa chừng | 🔎 |
| A10 | P2 | `classifyDebts` code chết, công nợ `cancelled` bị coi `overdue`; KPI doanh thu gồm đơn chưa duyệt | 🔎 |
| A11 | P1 | Mã đơn/khách dựa `Date.now().slice(-n)` ⇒ vòng lặp, va chạm, đoán được | 🔎 |
| A12 | P1 | Duyệt: không có `ref_type='order'`; ghi đè `note`; quyền suy từ chuỗi chức danh tự do; deadlock tiềm ẩn | 🔎 |
| B1 | P0 | Khóa tài khoản: thời hạn phụ thuộc múi giờ server (UTC → ~7 giờ, VN → 0 giây), báo "15 phút" | ✅ |
| B2 | P1 | "Phát hiện tái sử dụng" thu hồi **mọi** session cho bất kỳ token revoked nào + lệch UA | 🔎 |
| B3 | P0 | Trên PG, `isExpired(Date)` luôn `false` ⇒ refresh token hết hạn vẫn dùng được | ✅ (JS) / ⚠️ (PG) |
| B4 | P1 | Token trả cả trong body JSON + `/auth/refresh` miễn CSRF ⇒ httpOnly bị vô hiệu với XSS | 🔎 |
| B5 | P1 | Rate-limit khóa theo UA/Accept-Language (client tự đổi) ⇒ bypass | 🔎 |
| B6 | P0 | `TRUST_PROXY=loopback` sai topology Docker ⇒ mọi người dùng chung 1 IP | ⚠️ |
| B7 | P0 | Nginx storefront proxy toàn bộ `/api/` ra cổng public 5174 (lộ auth + ERP API) | 🔎 |
| B8 | P1 | Lỗi 500 trả nguyên `err.message` (FK, SQL); `/ready` lộ `dbError` | ✅ |
| B9 | P1 | JWT: 2 nguồn secret, fallback đoán được khi `NODE_ENV≠production`; `bumpAuthVersion` không ai gọi | 🔎 |
| B10 | P2 | CSRF guard và `authenticate` phân tích `Bearer` khác nhau | 🔎 |
| B11 | P1 | Webhook: ghi DB trước khi xác thực chữ ký; đọc `process.env` thay vì `config` | ✅ (500 ở dev) / 🔎 |
| B12 | P1 | Chatbot: guard regex trên văn bản đã bỏ dấu — "lương" ≡ "lượng" | 🔎 |
| C1 | P0 | PG: `try/catch` nuốt lỗi trong tx + "bắt UNIQUE rồi SELECT lại" không chạy được | ⚠️ |
| C2 | P1 | Hàm DB module-level trong tx: SQLite re-entrant, PG dùng connection khác | 🔎 |
| C3 | P1 | `normalizeParamsForSql` là parser SQL bằng regex; đổi username → NULL che lỗi gốc | 🔎 |
| C4 | P2 | `withReturning`/`NO_ID_TABLES` thủ công; thiếu `pool.on('error')`, timeout | 🔎 |
| C5 | P1 | Nhiều đồng hồ; `price.js` dùng đúng anti-pattern đã "fix" ở `db.js`; `cashflow` theo ngày UTC | 🔎 |
| C6 | P1 | Scheduler không leader-election; cron dọn refresh_tokens đảo điều kiện | 🔎 |
| C7 | P2 | Chọn dialect theo sự hiện diện của `PG_HOST`; prod không fail-fast | 🔎 |
| D1–D9 | P2 | Nhất quán tài liệu/phiên bản/repo/triển khai (mục 4.D) | ✅/🔎 |

---

## 4. Chi tiết

### A. Logic nghiệp vụ — tiền, kho, trạng thái

#### A1 (P0) ✅ Đơn ≥ 50.000.000đ kẹt vĩnh viễn; thanh toán "thành công" nhưng đơn không tiến

**Bằng chứng**
- `public/orders.js`: `if (amount >= 50000000) status = 'pending_approval'` — nhưng **vẫn** trừ kho, tạo công nợ, tạo shipment, tạo ticket trong cùng tx.
- `grep pending_approval` toàn `backend/src`: lối thoát **duy nhất** là `approvals.js → propagateApproval`: `UPDATE orders SET status='pending' WHERE contract_id=? AND status='pending_approval'`. Đơn storefront **không có `contract_id`**; `requestApproval` chỉ nhận `ref_type ∈ {contract, purchase_order, expense, leave, discount}` — **không có `order`**. Không có route nào duyệt đơn.
- `recordPayment` gọi `salesService.setOrderPaid` trong `try { … } catch {}` (nuốt mọi lỗi). `orderTransitionPath('pending_approval','partial')` = `null` ⇒ `setOrderPaid` ném 400 ⇒ **bị nuốt**.

**PoC (đơn 80.000.000đ, webhook ký đúng):**
```
webhook 200 {"ok":true,"data":{"order_code":"DHW-…","status":"paid-recorded","payment_id":2,"deduped":false}}
order.status = pending_approval | payments = 80000000 | debt = {"paid":80000000,"amount":80000000,"status":"done"}
cancelOrder -> Don da co payment — phai refund, khong duoc cancel
refundOrder -> Chi refund don paid/partial
```
Ngân hàng nhận `200`, tiền đã vào sổ, công nợ `done` — nhưng đơn **không thể hủy, không thể hoàn, không thể giao hợp lệ**. Kho đã bị trừ và shipment đã tạo từ trước.

**Sửa:** (1) thêm `ref_type='order'` vào approval + route duyệt/từ chối đơn; (2) **không** trừ kho/tạo shipment cho đến khi `approved` (hoặc tạo *reservation* tách biệt với *issue*); (3) bỏ `catch {}` — lỗi chuyển trạng thái phải làm rollback cả payment hoặc đẩy vào hàng đợi đối soát có cảnh báo; (4) webhook cho đơn chưa duyệt nên ghi vào "tiền nhận chưa phân bổ" thay vì ghi vào công nợ.

#### A2 (P0) ✅ Trạng thái đơn trộn hai chiều

`ORDER_FLOW` có `draft → pending → approved → in_progress → done` (giao hàng) **và** `partial → paid → refunded` (thanh toán) trong cùng một enum.

**PoC:**
```
in_progress -> paid : [ 'partial', 'paid' ]
paid -> done        : null
pending_approval -> partial : null
```
Hệ quả: khách trả đủ trước khi giao (kịch bản chính của storefront ví/ngân hàng) ⇒ đơn thành `paid` và **không bao giờ tới `done`** (`paid` chỉ đi tiếp được tới `refunded`). Trong `public/lookup.js`, `['paid','partial','done'] → bước "done"` nên **khách thấy "hoàn tất" ngay sau khi trả tiền dù chưa giao**. Bản thân tên `partial` bị dùng cho 2 nghĩa (trả một phần / trả đủ nhưng chưa giao — xem ADR-0015).

**Sửa (gốc R1):** tách `fulfillment_status` (`draft/pending_approval/approved/in_progress/delivered/cancelled`) và `payment_status` (`unpaid/partial/paid/refunded`). Hai máy trạng thái độc lập, mỗi cái có bảng transition riêng; "đơn hoàn tất" = `delivered ∧ paid`.

#### A3 (P0) ✅ Combo: hủy/hoàn trả sai SKU; ERP và storefront xử lý combo khác nhau

- Storefront: lưu `order_items` theo SKU **cha** nhưng trừ kho các SKU **thành phần** (`stockOuts` explode combo).
- `cancelOrder`/`refundOrder`: lặp `order_items` rồi `moveStock('in', it.product_sku)` ⇒ hoàn vào SKU **cha**.
- ERP `createOrder`: **không** explode combo, trừ thẳng SKU cha.

**PoC:**
```
components before/mid/after cancel: {"BANH-01":105,"CF-SUA-01":150} {"BANH-01":103,"CF-SUA-01":148} {"BANH-01":103,"CF-SUA-01":148}
parent stock before/after cancel: 0 2   <- SKU cha có "tồn ma", thành phần KHÔNG được hoàn
```
**Sửa (gốc R2):** hủy/hoàn phải **đảo đúng các `stock_moves` có `ref_code = <mã đơn>`** (tạo move ngược dấu), không tái tính từ `order_items`. Cách này tự đúng cho combo, cho đơn sửa dòng, và cho mọi thay đổi tương lai.

#### A4 (P0) ✅ Hủy đơn không hủy shipment; "đặt trước" thực chất là xuất kho

- PoC: sau `cancelOrder`, `shipments.status` vẫn `pending` ⇒ vẫn có thể bị giao cho đơn đã hủy.
- `createShipment` không kiểm trạng thái đơn (tạo được cho đơn `cancelled`/`pending_approval`).
- Cả `createOrder` (ERP) và storefront trừ kho + tạo công nợ + shipment **trước** khi đơn được duyệt. Khi hợp đồng bị `rejected`, `propagateApproval` chỉ đổi trạng thái hợp đồng — các đơn con, tồn kho đã trừ, công nợ, shipment **không được dọn**.
- `cancelOrder` hoàn kho vô điều kiện kể cả khi hàng đã `shipping`/`done`.

**Sửa:** tách *reserve* (giữ chỗ) và *issue* (xuất kho khi shipment `shipping`); `cancelOrder` phải hủy shipment `pending` và chặn nếu đã `shipping/done` (chuyển sang luồng trả hàng).

#### A5 (P0) ✅ Dòng trùng SKU + idempotency key ⇒ trừ kho thiếu

ERP `createOrder` chủ động cho phép trùng SKU (có `reserved` map) nhưng khoá idempotency của `moveStock` là `stk-${key}-${sku}` — **giống nhau cho hai dòng cùng SKU**, nên dòng thứ hai bị coi là *deduped*.

**PoC:** đặt 3 + 4 = 7 đơn vị cùng SKU với `idempotency_key` ⇒ `stock deducted = 3 (expected 7)` — **oversell 4 đơn vị, im lặng**. (Storefront đã gộp SKU trước nên không dính — thêm một điểm lệch giữa hai kênh.)
**Sửa:** gộp theo SKU trước khi trừ, hoặc dùng khoá `stk-${key}-${sku}-${lineNo}`.

#### A6 (P1) ✅ `adjust` âm bỏ qua kiểm tồn

`moveStock` chỉ kiểm `onhand + qty < 0` khi `type === 'out'`. PoC: `adjust -9999` ⇒ `onhand = -6902`. Mâu thuẫn trực tiếp với `invariants.sql` ("tồn kho âm"). Ngoài ra `in`/`adjust` không khoá dòng sản phẩm. **Sửa:** áp dùng chung điều kiện không âm cho mọi move âm (hoặc `adjust` phải qua duyệt + lý do).

#### A7 (P0) ✅ `receivePO` có thể gọi lặp ⇒ nhân đôi tồn kho và công nợ

Điều kiện chặn: `if (po.status !== 'approved' && po.status !== 'sent') { yêu cầu có approval row 'approved' }`. PO đã `received` mà vẫn còn approval row ⇒ **qua được**. Không có kiểm `status === 'received'`, không có idempotency key.

**PoC (PO 2.000.000đ, nhận 10 SKU, gọi 2 lần):** `stock +20 (PO items were 10) | payables = 2 total 4000000 (PO amount 2,000,000)`.

Thêm: `items` do client gửi tự do (không đối chiếu dòng PO — không có 3-way match); công nợ phải trả luôn = `po.amount` bất kể thực nhận; nhận một phần không được hỗ trợ (status nhảy thẳng `received`). SKU không tồn tại ⇒ lỗi FK **500** kèm thông điệp DB thô (xem B8).
**Sửa:** `UPDATE purchase_orders SET status='received' WHERE id=? AND status IN ('approved','sent')` có điều kiện + kiểm `changes === 1`; bảng `purchase_order_items`; trạng thái `partially_received`.

#### A8 (P1) 🔎 Công nợ/thanh toán

- `recordPayment` không kiểm `d.status` ⇒ nhận tiền cho công nợ `cancelled`/`done`; webhook sau khi đơn bị hủy vẫn ghi `payments`.
- Hoàn tiền (amount âm) chỉ cập nhật `status` khi `newPaid >= amount`; công nợ `done` được hoàn một phần vẫn là `done`.
- `markDebtCancelled` ghi đè **mọi** debt của đơn (kể cả đã trả đủ `done`) thành `cancelled`, còn `paid > 0`; đồng thời cũng đánh `cancelled` cả debt `payable` cùng `order_id`. `financeKpis.ar` loại `cancelled` nhưng `thu` (từ `payments`) vẫn tính ⇒ báo cáo lệch.
- Khối chi phí (`expense`) kiểm "có approval `approved`" nhưng không kiểm approval đó còn khớp số tiền hiện tại của chi phí. (Cần xem route sửa chi phí để xác nhận có thể sửa sau duyệt.)

#### A9 (P1) 🔎 `runReconciliation`

`debts` nạp 1 lần trước vòng lặp; sau khi khớp giao dịch #1 vào công nợ X, `d.paid` trong bộ nhớ không cập nhật ⇒ giao dịch #2 có thể khớp lại X, `recordPayment` ném "Vượt remain" và **làm sập toàn bộ lần đối soát** (không có `try/catch` từng giao dịch). Ngoài ra `dbConn(conn, db)` trả module `db` (có `.run`) khi không truyền `conn`, khiến `withTx` hiểu nhầm đó là connection và **chạy không có transaction** — hiện tại route luôn bọc `tx` nên chưa nổ, nhưng đây là bẫy.

#### A10 (P2) 🔎
`classifyDebts`: `bucket = d.due_date < today ? 'overdue' : bucket` nằm trong `if (… due_date < today …)` (nhánh else chết); công nợ `cancelled` bị coi `overdue`; không có aging bucket 30/60/90. `financeKpis.revenue30d` gồm đơn `pending_approval`/`pending`.

#### A11 (P1) 🔎 Sinh mã dựa đồng hồ
`'DHW-' + String(Date.now()).slice(-8)`: 8 chữ số cuối của epoch-ms ⇒ **lặp lại sau ~27,8 giờ**, va chạm khi 2 đơn cùng ms; `KH-WEB-` + 6 chữ số + 2 số ngẫu nhiên: chu kỳ **~16,7 phút**. Mã đơn lại chính là `lookup_code` (yếu tố 1 của tra cứu 2 yếu tố) — đoán được theo thời điểm. **Sửa:** sequence DB / ULID + checksum; `lookup_code` ngẫu nhiên riêng.

#### A12 (P1) 🔎 Duyệt (`approvals.js`)
1. **Không có `ref_type='order'`** (xem A1).
2. `decideApproval` ghi đè `approvals.note` bằng ghi chú của **người duyệt** (có thể null) ⇒ mất ghi chú rủi ro/pháp lý của người yêu cầu; sau đó `propagateApproval` dùng `allNotes` ghép từ các dòng đã duyệt để quyết định có cần `legal` ⇒ điều kiện pháp lý có thể "biến mất".
3. Cấp duyệt suy từ `employees.title` bằng `includes('manager'|'ceo'|'cfo'|'truong'…)` — **quyền hạn dựa trên chuỗi tự do do HR nhập** (leo thang đặc quyền bằng cách sửa chức danh).
4. `decideApproval(conn, …)` luôn gọi `db.tx(...)` mới, bỏ qua `conn`: nếu ai đó truyền connection đang trong tx thì SQLite **treo vĩnh viễn** (mutex tự chờ chính nó).
5. Hợp đồng bị `rejected` không xử lý đơn con (A4). `riskInNote` khai báo không dùng và regex `rui ro|phap ly|kien` **hardcode lại** thứ vốn phải đọc từ `approval-matrix.json` (vi phạm INV-6 tự đề ra).
6. `needsLegal` đúng nhưng **không tự tạo** approval `legal`; hợp đồng có thể treo nếu người yêu cầu không biết phải xin thêm.

---

### B. Xác thực, phiên, bảo mật

#### B1 (P0) ✅ Khóa tài khoản phụ thuộc múi giờ
`login()` đặt `locked_until = nowISO()` — **không cộng thời gian** và `nowISO()` là giờ **VN** dạng chuỗi. Kiểm tra lại bằng `new Date(user.locked_until) > new Date()` — `new Date('YYYY-MM-DD HH:mm:ss')` được hiểu theo múi giờ **của server**.

**PoC (sandbox UTC):** sau 6 lần sai: `failed_attempts=5, locked_until='2026-11-07 23:33:42'` trong khi `now=` cùng giá trị ⇒ chuỗi giờ VN bị đọc như UTC ⇒ **tài khoản bị khóa ~7 giờ**, thông báo lại nói "thử lại sau 15 phút". Nếu server đặt `TZ=Asia/Ho_Chi_Minh` thì khóa = **0 giây** (không khóa). Hệ quả kép: (a) kẻ tấn công khóa được admin 7 giờ chỉ với 5 request sai; (b) trên host VN thì brute-force không bị chặn ngoài rate-limit.
**Sửa:** lưu `locked_until` UTC (`nowPlusMinutesISO(15)` đã có sẵn — chưa ai dùng), so sánh bằng cùng một hàm; hoặc dùng `TIMESTAMPTZ` + tham số `Date`.

#### B2 (P1) 🔎 "Reuse detection" quá rộng
`refresh()` coi **mọi** token `revoked` là bị tái sử dụng và thu hồi **toàn bộ session** của user — kể cả token bị revoke vì `session_limit` (đăng nhập thiết bị thứ 6), `logout`, `password_change`, `expired`. Thiết bị cũ vô tình refresh ⇒ **đá văng tất cả thiết bị mới**. Thêm: so sánh `user_agent` chặt ⇒ **trình duyệt tự cập nhật phiên bản là bị thu hồi toàn bộ session**; mà UA lại là thứ kẻ cắp token sao chép được ⇒ lợi ích bảo mật thấp, tỷ lệ báo động nhầm cao.
**Sửa:** chỉ coi là reuse khi `revoked_reason='rotated'`; bỏ ràng buộc UA cứng (chỉ ghi cảnh báo).

#### B3 (P0) ✅ (JS) / ⚠️ (PG) `isExpired(Date)` luôn `false`
Cột `expires_at` trên PG là `TIMESTAMPTZ`; parser tùy biến trong `getPool()` chỉ xử lý int/numeric/bool, còn lại trả `Date` mặc định của `pg`. `isExpired(value)` làm `String(value)…` ⇒ chuỗi kiểu `"Sat Nov 07 2026 …"` ⇒ so sánh từ điển với `"2026-…"` luôn sai.

**PoC:** `isExpired(new Date(<3 ngày trước>), nowISO()) = false (expected true)`.
Hệ quả trên PG: refresh token hết hạn chỉ bị loại khi cron 03:30 xoá; trong lúc đó vẫn dùng được. (Chưa chạy trên PG thật — nhưng cơ chế parser là chắc.) Ngoài ra API trả `Date` ISO trên PG vs chuỗi `YYYY-MM-DD HH:mm:ss` trên SQLite ⇒ **hợp đồng response khác nhau theo dialect**.

#### B4 (P1) 🔎 Token trong body + `/refresh` miễn CSRF
`/login` và `/refresh` trả `{ token, refresh, csrf_token }` trong JSON **và** set cookie httpOnly. `/api/auth/refresh` nằm trong `CSRF_EXEMPT_PATHS`. Một XSS chỉ cần `fetch('/api/auth/refresh',{method:'POST',credentials:'include'})` rồi đọc `refresh` từ body ⇒ lấy được token sống 7 ngày, làm vô hiệu mục đích của `httpOnly`. **Sửa:** không trả token trong body khi dùng cookie; yêu cầu header CSRF cho `/refresh`.

#### B5 (P1) 🔎 Rate-limit bằng chữ ký do client kiểm soát
`publicKey = IP + hash(User-Agent + Accept-Language)`. Đổi User-Agent ⇒ **bucket mới** ⇒ bypass `publicOrderLimiter` (30/15p), `publicChatLimiter`, `publicLookupLimiter`, `webhookLimiter`. Bộ nhớ store của `express-rate-limit` là in-memory: mất khi restart và không dùng chung giữa nhiều instance. **Sửa:** key theo IP đã tin cậy (và/hoặc cookie/thiết bị ký bởi server), đặt trần tổng theo IP; dùng Redis/PG store khi scale.

#### B6 (P0) ⚠️ `TRUST_PROXY=loopback` không khớp Docker
`.env.example`/README ghi: "nginx CÙNG host ⇒ `loopback`". Nhưng trong `docker-compose.yml`, nginx là **container khác** (storefront/frontend) và kết nối tới `backend` qua bridge network ⇒ peer của backend là `172.x.x.x`, **không** phải loopback ⇒ Express **không tin** `X-Forwarded-For` ⇒ `req.ip` = IP container nginx **cho mọi người dùng**.

Hậu quả dây chuyền (nếu xác nhận): `loginLimiter` 10 lần/15 phút **cho cả công ty** (kể cả đăng nhập thành công — không có `skipSuccessfulRequests`), `apiLimiter` 300 req/15p cho cả ERP, và `x-client-ip` mà backend gửi sang agent cũng là IP nginx ⇒ chatbot public bị giới hạn **10 tin/5 phút cho toàn bộ khách** — chính là lỗi mà mã "AVAIL-01 FIX" định sửa. **Cách xác nhận (2 phút):** `docker compose up`, gọi `/api/health` qua nginx từ 2 máy khác nhau và log `req.ip` trong backend. **Sửa:** `TRUST_PROXY` = số hop thật hoặc CIDR của docker network (ví dụ `172.16.0.0/12`).

#### B7 (P0) 🔎 Nginx storefront proxy toàn bộ `/api/` ra cổng public
`storefront/nginx.conf`: `location /api/ { proxy_pass http://backend:3000; }` và `ports: "5174:80"` (không bind 127.0.0.1). Tức **`/api/auth/*`, mọi route ERP, `/api/ready`** đều reachable từ internet qua cổng storefront — trong khi README/SEC-03 khẳng định backend/ERP "không public". CSP/ACL không có. **Sửa:** `location /api/public/ { … }` + `location /api/ { return 404; }` ở nginx storefront (ERP có nginx riêng, bind localhost/VPN).

#### B8 (P1) ✅ Lộ thông điệp lỗi nội bộ
`errors.js → fail()` nhánh cuối trả `err.message` nguyên bản cho mọi lỗi không phải `AppError`. PoC: `FOREIGN KEY constraint failed` trả ra ngoài (A7). Trên PG sẽ là thông điệp cú pháp/tên cột/constraint. `/api/ready` và `/ready` trả `dbError` không cần xác thực. Đồng thời **UNIQUE violation không được ánh xạ** thành 409 (`DUPLICATE` có trong `CODES` nhưng không dùng) ⇒ retry idempotent đồng thời trả 500.

#### B9 (P1) 🔎 JWT/phiên
- `config.js` có `JWT_SECRET` (fail-fast ≥32 ký tự, fallback `dev-only-…`) nhưng `auth.js` **không dùng nó**, tự đọc `process.env.JWT_SECRET || 'dev-secret-khong-dung-prod'` ⇒ hai nguồn sự thật; môi trường staging/UAT không đặt `NODE_ENV=production` sẽ **ký bằng secret công khai trong repo** ⇒ giả mạo token.
- Không pin `algorithms: ['HS256']` khi `jwt.verify`.
- `authenticate` thực hiện 2 truy vấn DB mỗi request và **nuốt lỗi** (`auth_version check fail` chỉ log rồi `next()`) ⇒ fail-open khi DB chập chờn.
- `bumpAuthVersion` **không được gọi ở đâu** (chỉ `changePassword` tự tăng); không có API đổi role/khóa user ⇒ khẳng định "vô hiệu token khi đổi role/khóa" chưa có thật.
- `x-user-code` nhánh dev: `req.userDev` không được ai dùng; ở production **bất kỳ request nào có header này bị 403** (dễ gây nhầm).
- Đăng nhập: user không tồn tại trả lỗi **trước** khi `bcrypt.compare` ⇒ lệch thời gian (dò username); thông báo "tài khoản bị khóa" lộ sự tồn tại tài khoản.
- `change-password` không có rate-limit riêng.

#### B10 (P2) 🔎
`csrfGuard` bỏ qua khi header khớp `/^Bearer\s+\S+/` (không phân biệt hoa thường); `authenticate` chỉ nhận `/^Bearer (.+)$/` (phân biệt hoa thường) rồi **rơi về cookie**. Header `bearer x` ⇒ qua CSRF nhưng xác thực bằng cookie. Cần kẻ tấn công cùng-site đặt được header tuỳ ý nên mức thấp, nhưng là mâu thuẫn rõ giữa hai nơi.

#### B11 (P1) ✅/🔎 Webhook
- Đúng: HMAC trên byte thô, cửa sổ ±5 phút, tách `express.raw`. Tốt.
- `logRejected` ghi DB cho request **chưa xác thực** (`rej-<ts>-<rand>`) ⇒ spam bảng `pay_webhook_logs`, kết hợp B5.
- Đọc `process.env.WEBHOOK_SECRET` trực tiếp thay vì `config.WEBHOOK_SECRET` ⇒ ở dev (không đặt biến) **mọi webhook trả 500** (tôi gặp đúng lỗi này khi chạy PoC) trong khi `config.js` có fallback — hai nguồn không khớp.
- `try { INSERT transactions … } catch {}` bên trong tx: trên PG một lệnh lỗi làm tx *aborted* ⇒ lệnh kế tiếp (`UPDATE pay_webhook_logs`) lỗi ⇒ **rollback cả payment** (ngân hàng retry); trên SQLite lỗi bị nuốt im lặng. Hành vi khác nhau giữa dialect (C1).
- Chỉ log cảnh báo khi `amount != remain`; không có ngưỡng từ chối/ghi nhận "tiền thừa".

#### B12 (P1) 🔎 Chatbot public (`agent_svc/brain/public.js`)
- Guard hoạt động trên văn bản đã `norm()` (bỏ dấu), nên **"lương" (salary) ≡ "lượng" (quantity/quality)**. Regex `luong` không có ranh giới từ ⇒ "**chất lượng** thế nào?", "**số lượng** tối thiểu?" bị coi là hỏi lương ⇒ từ chối + **tạo ticket CSKH**. `guardPublic` còn thay **mọi con số** trong câu trả lời bằng `[giá nội bộ]` khi thấy `luong`.
- Nhánh "2. Hỏi nợ cá nhân" lặp y hệt nhánh `0e` (không bao giờ tới được — code chết do vá chồng vá).
- Mỗi tin nhắn bị gắn cờ tạo 1 ticket với nội dung do kẻ lạ kiểm soát; rate-limit bypass được (B5) ⇒ **spam hàng đợi CSKH**.
- `logPub` lưu nguyên văn tin nhắn (có SĐT/email khách tự gõ) vào `messages`, không che, không hạn lưu.
- Trạng thái đơn trả nguyên enum (`pending_approval`) cho khách trong khi trang Tra cứu ánh xạ sang timeline ⇒ **hai kênh hiển thị khác nhau cho cùng một đơn**; xác thực contact ở agent so sánh chuỗi chính xác, ở backend `normContact` (bỏ khoảng trắng, hạ chữ) ⇒ **hai ngữ nghĩa xác thực**.
- Agent kết nối PG bằng **cùng tài khoản** `PG_USER` với backend (toàn quyền) dù là thành phần tiếp xúc khách. **Sửa:** role chỉ-đọc cho phần public, ghi ticket qua API backend.
- Bản chất: đây là **rule-engine + RAG trùng-từ**, không có LLM (`OPENAI_*` trong `.env.example` không được dùng ở đâu trong code đã đọc). Tên "AI agent" trong README/tài liệu lớn hơn thực tế — nên nói thẳng để mục tiêu "nâng cấp v7.0" có đúng điểm xuất phát.

---

### C. Lớp DB, đa dialect, thời gian, vận hành

#### C1 (P0) ⚠️ Ngữ nghĩa transaction PostgreSQL bị bỏ qua
SQLite không có trạng thái "transaction aborted"; PostgreSQL có: sau **bất kỳ** lệnh lỗi trong tx, mọi lệnh tiếp theo đến `ROLLBACK` đều thất bại (`current transaction is aborted…`). Code có nhiều chỗ dựa vào hành vi SQLite:

- `recordPayment`: `try { INSERT payments } catch (e) { if (isUniqueViolation(e)) { SELECT … lấy bản ghi cũ } }` ⇒ trên PG, `SELECT` trong `catch` **cũng lỗi**; cơ chế "TX-04: retry cùng key trả bản ghi cũ" **không hoạt động trên PG**. Tương tự `createOrder`.
- `public/orders.js`: `try { UPDATE tickets SET order_id … } catch {}`; `webhook.js`: `try { INSERT transactions … } catch {}`; `recordPayment`: `try { setOrderPaid } catch {}`.
- Đơn storefront trùng `Idempotency-Key` **đồng thời**: nhánh kiểm `SELECT … WHERE idempotency_key` đều qua, tx thứ hai chờ unique-index rồi ném 23505 ⇒ lỗi 500 (và nội dung lỗi lộ ra, B8), trái với README "retry cùng key trả đúng bản ghi cũ".

**Vì sao test không thấy:** `e2e-idempotency.cjs` gửi 5 request **tuần tự** (`for … await`), `race-concurrency.test.js` chạy SQLite có mutex toàn cục. **Sửa:** `INSERT … ON CONFLICT (idempotency_key) DO NOTHING RETURNING id` (rồi `SELECT` nếu 0 dòng) hoặc `SAVEPOINT`/`ROLLBACK TO SAVEPOINT` quanh lệnh có thể lỗi; thêm test **đồng thời thật** (20 request song song) chạy trong job PG của CI.

#### C2 (P1) 🔎 Hàm DB module-level trong tx
Trong `tx(cb)`: SQLite dùng `AsyncLocalStorage` nên `run()/get()` module-level **tự đi cùng transaction** (re-entrant); PG thì `run()/get()` module-level lấy **connection khác trong pool** ⇒ chạy **ngoài** tx. Ví dụ `resolvePrice` (đọc `product_prices` bằng `all` module-level) trong tx đặt hàng. Hôm nay vô hại vì chỉ đọc, nhưng bất kỳ ghi nào đi nhầm đường này sẽ **không rollback trên PG** và **có rollback trên SQLite** — loại lỗi không thể thấy bằng test SQLite.

#### C3 (P1) 🔎 `normalizeParamsForSql` — parser SQL bằng regex
Ánh xạ tham số `?` ↔ tên cột bằng regex `col\s*=\s*\?` (UPDATE) và quét token `?|'literal'|$n` (INSERT). Lệch ngay khi có `COALESCE(?, col)`, `IN (?,?)`, `LIKE ?`, `col = col + ?`, hàm trong `VALUES(...)`. Tệ hơn về *ngữ nghĩa*: **chuỗi không phải số ở cột định danh người bị chuyển thành `NULL` một cách im lặng** (ví dụ `created_by='alice'` → `NULL`), tức là *che* lỗi gốc (gọi sai `actorId`) và **làm mất dấu người thao tác** thay vì báo lỗi. **Sửa:** bỏ lớp này; để PG/SQLite lỗi to; thêm lint/test để mọi `created_by` đều qua `actorId()`.

#### C4 (P2) 🔎
`withReturning` thêm `RETURNING id` cho **mọi** INSERT/UPDATE/DELETE trừ danh sách tay `NO_ID_TABLES` (bảng mới không có cột `id` sẽ làm gãy PG-only); không xử lý dấu `;` cuối câu; `lastInsertRowid` của UPDATE/DELETE là `id` dòng đầu — gây hiểu nhầm. Thay `?` → `$n` bằng regex toàn chuỗi (hỏng với `?` trong literal/toán tử JSONB). Pool PG: không `max`, `idleTimeoutMillis`, `statement_timeout`, **không `pool.on('error')`** (lỗi idle client làm sập tiến trình); `ROLLBACK` thất bại vẫn `client.release()` thay vì `release(err)`; không retry deadlock/serialization (`40P01`/`40001`). Mức cô lập mặc định READ COMMITTED: các luồng "đọc rồi ghi" chỉ an toàn khi nhớ gọi `c.lock(...)` — `c.get` không khoá.

#### C5 (P1) 🔎 Ba đồng hồ
- `nowISO()`/`toSqlDateTime()` = chuỗi giờ VN; `toUtcDateTime()`/`nowPlusMinutesISO()` = chuỗi UTC; cột `DEFAULT CURRENT_TIMESTAMP` (`TIMESTAMPTZ` trên PG, UTC text trên SQLite).
- Chuỗi giờ VN chèn vào `TIMESTAMPTZ` sẽ được PG hiểu theo múi giờ phiên (thường UTC) ⇒ lệch 7 giờ so với thời điểm thật; mỗi cột "đúng" chỉ khi mọi chỗ cùng sai như nhau.
- `isExpired` giả định mọi giá trị cùng định dạng chuỗi (B3).
- `public/price.js → nowMinutesVN()` dùng `new Date(new Date().toLocaleString('en-US',{timeZone}))` — **chính anti-pattern** mà ghi chú đầu `db.js` nói đã bỏ (INV-5), phụ thuộc định dạng locale.
- `finance.cashflow()` gom theo `substr(CAST(paid_at AS TEXT),1,10)` = **ngày UTC**, không phải ngày kinh doanh VN ⇒ thanh toán 00:00–07:00 giờ VN rơi vào ngày hôm trước.
**Sửa (gốc R3):** lưu mọi thời điểm tuyệt đối là `TIMESTAMPTZ`/ISO-UTC; chỉ "ngày kinh doanh" là chuỗi VN (`DATE`); một module `time.js` duy nhất; cấm `new Date(string)` bằng lint.

#### C6 (P1) 🔎 Scheduler
- Mọi instance backend đều chạy cron (không advisory lock/leader election) ⇒ nhân bản nhắc nợ khi `replicas > 1`.
- Cron dọn token: `DELETE … WHERE expires_at < ? OR (revoked IS NOT TRUE AND created_at < ?)` — chú thích nói "xóa token **đã thu hồi** quá 30 ngày", nhưng điều kiện xóa token **chưa thu hồi** tạo trước 30 ngày (đảo logic): nếu `REFRESH_DAYS > 30` sẽ xóa session còn hiệu lực. So sánh `TIMESTAMPTZ` với chuỗi giờ VN (C5).
- `remindAll` chạy **một transaction cho mọi công nợ**; nhắc "in-app" chỉ ghi log (chưa gửi thật). Nhãn log "8h07" vs lịch `0 8`.

#### C7 (P2) 🔎
`DIALECT = process.env.PG_HOST ? 'pg' : 'sqlite'` — thiếu biến môi trường âm thầm chuyển sang SQLite; không `fail-fast` khi `NODE_ENV=production` mà không có `PG_HOST` (README khẳng định "không dùng SQLite ở production").

---

### D. Nhất quán hệ thống: tài liệu ↔ code ↔ cấu hình

| ID | Mâu thuẫn | Bằng chứng |
|---|---|---|
| D1 | **Phiên bản không có "1 nguồn"** | README `v11.1`; `APP_VERSION` mặc định `11.1.0`; **4 `package.json` = `8.0.0`**; agent hardcode `'8.0.0'` 2 lần trong `server.js`; CSS frontend `v6.1`; commit message `v11.5nwe12`; docs ADR nói v8.1. `config.js` tự ghi "1 nguồn version" |
| D2 | Số liệu test cũ | README "110 test, 688 assertion" — thực tế **134 test (133 pass, 1 skip)** và **verify 819 assert** |
| D3 | **Clone mới `npm test` hỏng** | ✅ `pre-bootstrap FAIL: ENOENT … /data/bizops-test.db.bootstrap.lock` vì thư mục `data/` (gốc repo) không tồn tại; sau `mkdir data` mới xanh. `.gitignore` chặn `data/*.db*` nhưng không có `data/.gitkeep` |
| D4 | `.env.example` lỗi thời | `OPENAI_API_KEY`, `OPENAI_MODEL`, `REMINDER_CRON`, `COMPANY_NAME` **không được dùng** ở backend/agent; `DATABASE_PATH` là SQLite trong khi README bảo dùng PG |
| D5 | Compose mâu thuẫn "soft dependency" | `/api/ready` ghi agent là phụ thuộc mềm (`degraded`, tránh restart loop), nhưng `backend.depends_on.agent: service_healthy` ⇒ agent chết lúc khởi động thì **backend không lên** |
| D6 | "ERP nội bộ, không public" | frontend bind `127.0.0.1:5173` nhưng storefront (public `5174`) proxy toàn bộ `/api/` (B7). Không có TLS/HSTS trong repo trong khi cookie `Secure` bật ở production (truy cập HTTP qua IP máy chủ ⇒ cookie bị trình duyệt bỏ) |
| D7 | Rác trong repo | 3 thư mục build `storefront/dist-with-preload`, `dist-no-preload`, `dist-variant` (364 KB mỗi cái; `.gitignore` chỉ chặn `dist/`), `archive/` (102 file), `storefront/tmp_lh*.cjs`, `backend/tmp-norm-check.cjs`, `lighthouse-report.json`, `css-dead.json`, `ui-check-report.json` |
| D8 | **Nhân bản code** | `backend/src/common/db.js` ↔ `agent_svc/src/db.js` và `config.js` ↔ `agent_svc/src/config.js` là bản sao tay (agent thiếu `normalizeParamsForSql`…); contract `docs/contract/` copy tay 3 nơi (hash hiện giống nhau — tốt — nhưng cơ chế là kiểm tra, không phải một nguồn) |
| D9 | Hygiene phụ thuộc/build | `supertest` nằm ở `dependencies` backend; Dockerfile `npm install --omit=dev` (CI dùng `npm ci`) ⇒ build không tái lập; `/api/health` báo version nhưng `compose` mặc định `APP_VERSION=11.1.0` cố định |
| D10 | Hai nguồn xác thực/hiển thị đơn | Tra cứu backend vs chatbot agent: ngữ nghĩa so khớp contact và hiển thị trạng thái khác nhau (B12) |
| D11 | "Phân quyền phòng ban fail-closed" | `scope.js`: `canAccessDept(null)` ⇒ `false` nhưng `enforceDept(user, null)` ⇒ `return true` (fail-**open**); `SCOPE_DEPT_SUBTREE` hardcode trong JS dù contract nói `roles-permissions.json` là nguồn sự thật |

---

### E. Ghi nhận điểm tốt (để giữ lại khi nâng cấp)

- **Ledger tồn kho append-only** + khoá dòng SKU theo thứ tự alphabet — hướng đúng; chỉ cần thêm đối xứng đảo (R2).
- **Cập nhật có điều kiện** (`UPDATE … WHERE paid=?`, `WHERE status=?`) cho thanh toán, trạng thái đơn, duyệt — nền tảng chống lost-update tốt.
- **Audit cùng transaction**, `writeAudit` ném lỗi nếu thiếu `conn` — kỷ luật hiếm có.
- **Webhook**: HMAC trên byte thô + timestamp + `timingSafeEqual` + dedupe theo `bank_ref` + idempotency key.
- **Refresh rotation + session limit + `auth_version`** — ý tưởng đúng (cần sửa B1–B3).
- **Contract-first** (`docs/contract/*`, `invariants.sql`, ADR) + `verify.js` đọc được; CI có nhiều job (PG, E2E, browser E2E).
- **Frontend `api.js`** có single-flight refresh và giữ nguyên `Idempotency-Key` khi retry; token tra cứu chỉ ở `sessionStorage`, không đưa lên URL.
- **Nginx**: tắt `server_tokens`, header bảo mật cơ bản, cache `immutable` cho asset hash.
- Container: user không root, `cap_drop: ALL`, `read_only`, `no-new-privileges`.

---

## 5. Chấm điểm nhất quán (chủ quan, thang 10, chỉ trong phạm vi đã đọc)

| Chiều | Điểm | Lý do chính |
|---|---:|---|
| Phân lớp & ranh giới module | 7 | Ownership bảng + service/route tách rõ; nhưng agent ghi trực tiếp DB, nhân bản db/config |
| Tài liệu / contract | 8 | Rất đầy đủ; số liệu & version bị trôi (D1–D2) |
| Đúng đắn nghiệp vụ xuyên module | **4** | A1–A8: lỗi vòng đời đơn/kho/tiền (R1, R2) |
| Bảo mật — **thiết kế** | 7 | Đủ lớp (rotation, CSRF, HMAC, scope) |
| Bảo mật — **thực thi/triển khai** | **4** | B1–B3, B6–B7, B4 làm vô hiệu nhiều lớp đã thiết kế |
| Tương đương SQLite ↔ PostgreSQL | **4** | C1–C5: test chủ yếu trên SQLite |
| Vận hành / triển khai | 5 | Hardening tốt; mâu thuẫn compose, proxy, TLS, clone-fresh |
| Kiểm thử | 6 | Nhiều (134 + 819 assert) nhưng tuần tự, đơn module, SQLite |

---

## 6. Lộ trình sửa đề xuất (đưa vào prompt nâng cấp v7.0)

**P0 — chặn trước khi chạy tiền thật**
1. Tách `fulfillment_status` / `payment_status` (R1) → sửa A1, A2, A8, lookup timeline.
2. Thêm luồng duyệt đơn (`ref_type='order'`) và **không** trừ kho/tạo shipment trước khi duyệt; bỏ mọi `catch {}` quanh chuyển trạng thái.
3. Hủy/hoàn = **đảo các `stock_moves` theo `ref_code`** + hủy shipment `pending` (R2) → A3–A5.
4. `receivePO` có điều kiện trạng thái + `purchase_order_items` (A7); chặn tồn âm cho mọi move âm (A6).
5. Sửa `locked_until` + một module thời gian duy nhất (R3) → B1, B3, C5; thay `isExpired` bằng so sánh `Date`/`TIMESTAMPTZ`.
6. Sửa `TRUST_PROXY` theo topology thật; nginx storefront chỉ proxy `/api/public/` (B6–B7); xác minh bằng `docker compose` thật.

**P1**
7. Idempotency đúng nghĩa trên PG: `ON CONFLICT … RETURNING` / `SAVEPOINT`; ánh xạ UNIQUE → 409; thêm **test đồng thời thật** chạy trên PG (C1).
8. Bỏ `normalizeParamsForSql`, bỏ `catch {}` im lặng, thêm `pool.on('error')`, timeout, retry deadlock (C3–C4).
9. Reuse-detection chỉ với `reason='rotated'`; bỏ ràng buộc UA cứng; không trả token trong body; CSRF cho `/refresh` (B2, B4).
10. Rate-limit theo IP tin cậy + store dùng chung; thống nhất một nguồn secret (B5, B9); `fail()` che thông điệp nội bộ (B8).
11. Mã đơn/khách bằng sequence/ULID; `lookup_code` ngẫu nhiên (A11).
12. Chatbot: guard theo từ có dấu/ranh giới từ hoặc phân loại ý định; dùng role DB chỉ-đọc; ghi ticket qua API; che PII log (B12).

**P2**
13. Một nguồn phiên bản (đọc `package.json` hoặc build-arg); cập nhật README (134 test / 819 assert); thêm `data/.gitkeep`; dọn `dist-*`, `archive/`, `tmp_*`; làm sạch `.env.example` (D1–D9).
14. Đóng gói `common/{db,time,config}` thành package dùng chung cho backend + agent (D8); sinh `openapi`/enums từ code hoặc ngược lại + test đồng bộ.
15. Leader election cho cron; sửa cron dọn token (C6).
16. Bộ **test vòng đời xuyên module** (tạo đơn → trả tiền → hủy/hoàn → kiểm kho/công nợ/shipment bất biến) chạy trên cả SQLite và PG — đây là loại test sẽ bắt ngay A1–A8.

---

## Phụ lục A — Cách tái hiện (rút gọn)

Môi trường: Node 22, `cd backend && npm install`, `mkdir -p ../data data`, DB tạm `DATABASE_PATH=/tmp/poc.db`, `NODE_ENV=test`, `DISABLE_CRON=1`, `WEBHOOK_SECRET=<≥32 ký tự>`; `node src/db/migrate.js --seed && node seed-storefront.cjs`.

| PoC | Thao tác | Kết quả quan sát |
|---|---|---|
| B1 | `auth.login(user,'sai')` × 6 | `failed_attempts=5`, `locked_until == nowISO()` (chuỗi VN) ⇒ khóa theo múi giờ server |
| B3 | `db.isExpired(new Date(Date.now()-3*864e5), db.nowISO())` | `false` |
| A2 | `sales.orderTransitionPath('in_progress','paid')`, `('paid','done')`, `('pending_approval','partial')` | `['partial','paid']`, `null`, `null` |
| A3/A4 | `POST /api/public/orders` (combo ×2) → `sales.cancelOrder` | Thành phần −2 không hoàn; SKU cha +2; shipment vẫn `pending` |
| A1 | `POST /api/public/orders` (20 dòng × 100 → 80.000.000đ) → webhook ký HMAC đúng | `200 paid-recorded`; `orders.status=pending_approval`; `debts.status=done`; `cancelOrder`/`refundOrder` đều bị từ chối |
| A5 | `sales.createOrder` 2 dòng cùng SKU (3 + 4) với `idempotency_key` | Trừ kho 3 (kỳ vọng 7) |
| A6 | `supply.moveStock({type:'adjust', qty:-9999})` | Chấp nhận, tồn = −6902 |
| A7 | PO có approval row `approved`; gọi `receivePO` 2 lần (10 SKU) | Tồn +20; 2 công nợ phải trả, tổng 4.000.000đ cho PO 2.000.000đ |
| D3 | `npm test` trên clone mới | `ENOENT … data/bizops-test.db.bootstrap.lock`; sau `mkdir data`: 133/134 pass |

**Chưa chạy được trong sandbox** (⚠️): hành vi `docker compose` thật (B6/B7/D5), PostgreSQL (B3 phần PG, C1, C2, C5). Nên chạy lại các PoC này trên stack PG trước khi sửa để xác nhận.
