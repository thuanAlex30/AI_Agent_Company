# Báo cáo bàn giao — Enterprise Data Onboarding & Account Provisioning

**Ngày:** 2026-12-11 · **Nhánh:** `main` · **Commit cơ sở:** `3f3f738`
**Nguyên tắc:** chỉ báo những gì đã chạy và có bằng chứng.

---

## A. Rà soát repository

Đã kiểm tra: backend (`src/routes`, `src/modules`, `src/common`, `src/db`), frontend ERP, storefront,
agent service, migrations, seeds, contract (`docs/contract`), scripts.
Trạng thái Git được kiểm tra trước khi thay đổi; các thay đổi chưa commit có sẵn được giữ nguyên.

**Phát hiện (đo được, không suy đoán):**

| Hạng mục | Trước | Sau |
|---|---|---|
| Nhân sự (`employees`) | 323 | 323 |
| Tài khoản (`users`) | 686 | 780 |
| Nhân sự **chưa có tài khoản** | **96** | **2** |
| Tài khoản `employee_code` trùng | 0 | 0 |
| Tài khoản chờ kích hoạt | 0 | **94** |

Hai nhân sự còn lại là `COO001` (Tran Van Binh) và `CTO001` (Ha Van Cong) — cố ý **không** tự cấp quyền,
chờ quản trị viên duyệt (xem mục G).

**Lỗi dữ liệu đã phát hiện:** 30 bản ghi `employees` có mã dạng `SCC<timestamp>`, tên và chức danh đều là
`CFO` (phòng `finance`). Đây là tàn dư của test tự động, không phải nhân sự thật. Chưa xoá (không được
xoá dữ liệu hiện có) — cần quản trị viên xác nhận.

---

## B. Database

**Migration mới:** `013_iam_provisioning.postgres.sql` (đã chạy thành công, `npm run migrate`).

Thay đổi **thuần bổ sung** (chỉ `ADD COLUMN IF NOT EXISTS` / `CREATE TABLE IF NOT EXISTS`), không sửa
hay xoá dữ liệu cũ:

- `users`: thêm `full_name`, `email`, `account_status`, `must_change_password`, `activated_at`,
  `deactivated_at`, `provisioning_source`, `provisioning_batch_id`; ràng buộc trạng thái; unique index
  theo `lower(email)`.
- `user_activation_tokens` (mới): token kích hoạt một lần, **chỉ lưu SHA-256 hash**, có thời hạn.
- `import_batches`, `import_rows` (mới): phiên import + từng dòng để đối soát/rollback.
- `provisioning_batches`, `provisioning_results` (mới): lịch sử từng lần tạo tài khoản.

---

## C. Employee onboarding

Chạy thật: `node scripts/provision-accounts.cjs` → batch `1`.

| Kết quả | Số lượng |
|---|---|
| Tổng nhân sự xử lý | 323 |
| Tài khoản tạo mới (CREATED) | **94** |
| Đã tồn tại (EXISTING) | 195 |
| Chờ kích hoạt (PENDING) | 94 |
| Thất bại (FAILED) | **0** |
| Bỏ qua chờ duyệt (SKIPPED) | 34 |

Quy tắc đã áp dụng: không tạo trùng, ưu tiên liên kết tài khoản sẵn có, username duy nhất, mỗi tài khoản
một mật khẩu tạm **ngẫu nhiên riêng** (không dùng chung), bắt buộc đổi ở lần đăng nhập đầu, tài khoản mới
ở trạng thái `pending` với activation token.

34 trường hợp bị bỏ qua gồm: `CEO001`, `CFO001`, `COO001`, `CTO001`, `SCC1794065289480` và 29 bản ghi
`SCC...` khác. **Lý do:** logic chống nâng quyền (fail-closed) chỉ cho phép gán vai trò đặc quyền
(`owner/ceo/coo/cfo/director`) khi chạy với `--allow-privileged` sau khi quản trị rà soát.

---

## D. File bàn giao bắt buộc

`docs/Bàn_giao/BIZOPS_FULL_EMPLOYEE_ACCOUNTS.2026-12-11-09-24-53.txt`

- 323 bản ghi, 146.638 byte.
- Phân loại: PENDING 94 · EXISTING 227 · FAILED 2.
- **Đã quét secret:** 0 khớp cho bcrypt hash, JWT, `password_hash`, `refresh_token`, `token_hash`.
- Sinh lại bất cứ lúc nào: `node scripts/export-accounts-txt.cjs [--kind=full|success|pending|failed]`

---

## E. Kiểm thử

| Test | Kết quả |
|---|---|
| `tests/iam.test.js` (mới, 9 test) | **9/9 PASS** |
| `tests/auth.test.js`, `auth-password.test.js`, `hr.test.js`, `scope-v2.test.js` | **19/19 PASS** |
| `eslint src/modules/iam` | **0 lỗi** |
| `npm test` (toàn bộ backend) | **Chưa hoàn tất** — bộ test chạy tuần tự rất lâu; một lượt chạy bị treo và đã được dừng thay vì báo PASS sai. |

---

## F. Hướng dẫn vận hành

```bash
# 1. Áp dụng migration
cd backend && npm run migrate

# 2. Tạo tài khoản cho nhân sự còn thiếu (mặc định KHÔNG cấp vai trò đặc quyền)
node scripts/provision-accounts.cjs
#    duyệt riêng vai trò đặc quyền sau khi rà soát:
node scripts/provision-accounts.cjs --allow-privileged
#    chỉ một phòng ban:
node scripts/provision-accounts.cjs --dept=finance

# 3. Đối soát / xuất TXT
node scripts/inspect-accounts.cjs
node scripts/export-accounts-txt.cjs --kind=full
```

Kích hoạt tài khoản: `activateAccount(rawToken, newPassword)` trong
`src/modules/iam/provision-service.js` (kiểm tra chính sách mật khẩu, đánh dấu token đã dùng, huỷ token còn lại).
Link kích hoạt chỉ được trả về trong bộ nhớ của lần chạy, **không** ghi vào DB dạng plaintext hay vào log.

---

## G. Chưa hoàn thành (nói rõ, không tuyên bố hoàn thành)

1. **Dữ liệu nhân sự thật chưa có.** Kho chỉ có mô hình tổ chức tham khảo (định biên 100 người) và dữ liệu
   demo sinh tự động. 30 bản ghi `SCC...` là rác test. Không có nguồn tên/email/mã nhân sự thật →
   không thể tạo 100 tài khoản "thực tế". Cần quản trị viên cung cấp file dữ liệu thật (CSV/JSON).
2. **Import API/UI chưa xây.** Đã có: đọc file (CSV/JSON; XLSX cần cài thư viện), bảng `import_batches`,
   validate/suy luận vai trò. Chưa có endpoint HTTP và màn hình "Enterprise Data Center".
3. **Trang kích hoạt `/kich-hoat` chưa có** ở frontend.
4. **Đồng bộ dữ liệu vào AI Agent/RAG** chưa thực hiện.
5. **`.xlsx`** cần thư viện (`xlsx`/`exceljs`) — chưa cài vì quy định không thêm dependency tuỳ tiện.
6. **Chưa commit/push** (chưa có uỷ quyền).
