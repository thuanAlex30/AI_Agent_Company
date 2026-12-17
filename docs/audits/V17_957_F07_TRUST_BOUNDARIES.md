# V17.957 · F-07 (P1) · Trust Boundary & Dev Identity Header

## 1. Root cause (proven)

`backend/src/common/auth.js`:

```js
async function authenticate(req, res, next) {  // dev-only: x-user-code (cam o prod)
  if (req.headers['x-user-code'] && process.env.NODE_ENV !== 'production') {
    req.userDev = String(req.headers['x-user-code']);
  }
  if (req.headers['x-user-code'] && process.env.NODE_ENV === 'production') {
    return next(new AppError('FORBIDDEN', 'x-user-code bi cam o production', 403));
  }
```

Vấn đề: **chỉ dựa vào `NODE_ENV`**.

- Mọi môi trường không phải production (staging, demo, máy dev mở cổng, container quên đặt
  `NODE_ENV`) đều chấp nhận header này từ **bất kỳ client nào**.
- Không có bật tường minh: một khi `NODE_ENV` khác `production`, header tự động được tin.
- Không có test nào chứng minh production từ chối header.
- `verify.js` chỉ kiểm tra bằng regex sự tồn tại của guard `NODE_ENV !== 'production'` — tức là
  kiểm tra hình thức, không kiểm tra hành vi.

Ghi chú: `x-user-code` **chưa** được dùng để gán `req.user` (chỉ `req.userDev`), nên chưa có
đường chiếm quyền trực tiếp trong code hiện tại. Nhưng đó là bẫy: bất kỳ route/middleware nào
sau này đọc `req.userDev` sẽ nhận identity do client tự khai.

## 2. Invariant

- **INV-10** Context integrity: agent chỉ được dùng context, identity và tool permissions hợp lệ
  do backend xác lập.

## 3. Implementation

`backend/src/config.js`:

```js
const DEV_IDENTITY_ENABLED = String(process.env.DEV_IDENTITY_HEADER || '0') === '1';
if (DEV_IDENTITY_ENABLED && prod) {
  throw new Error('[config] DEV_IDENTITY_HEADER bi cam o production (x-user-code co the gia mao identity)');
}
cfg.DEV_IDENTITY_ENABLED = DEV_IDENTITY_ENABLED && !prod;
```

- **Mặc định TẮT** (trước đây mặc định BẬT ở mọi môi trường khác production).
- Production + bật → **startup fail**, không chỉ 403 lúc chạy.
- `backend/src/common/auth.js`: nếu có header mà không được bật tường minh → **403 ngay**,
  không đặt `req.userDev`, không xét token tiếp.
- `backend/scripts/verify.js`: kiểm tra mới yêu cầu sự tồn tại của `DEV_IDENTITY_ENABLED`
  thay vì chỉ regex `NODE_ENV`.

Đã kiểm tra thêm `trust proxy` (F-07 phạm vi proxy header): `resolveTrustProxy()` mặc định
`loopback`, không tin `X-Forwarded-For` tuỳ tiện — không cần sửa.

## 4. Regression tests

`backend/tests/trust-boundary.test.js`

| ID | Test | Kết quả |
|---|---|---|
| F07-001 | không bật → từ chối dev identity header (403) | PASS |
| F07-002 | bị từ chối trước khi xét token, không đặt `req.userDev` | PASS |
| F07-003 | giả mạo user ID qua header không có hiệu lực | PASS |
| F07-004 | giả mạo tenant/phòng ban qua header bị chặn | PASS |
| F07-005 | không có token thật → vẫn 401 (header không thay thế auth) | PASS |
| F07-006 | token hợp lệ vẫn đi qua bình thường | PASS |
| F07-007 | token giả mạo (sai chữ ký) bị từ chối | PASS |
| F07-008 | `DEV_IDENTITY_ENABLED` mặc định TẮT trong config | PASS |
| F07-009 | `trust proxy` không tin `X-Forwarded-For` tuỳ tiện | PASS |

F07-006 dùng user riêng (không dùng `admin`) để không phụ thuộc trạng thái DB dùng chung
của các suite khác.

## 5. Remaining risk

- `agent_svc` có các đường xác thực riêng (`AGENT_INTERNAL_KEY`, `AGENT_PUBLIC_KEY`) — không
  nằm trong phạm vi header này, nhưng cần rà soát tương tự ở đợt tiếp theo.
- Service-to-service identity hiện dùng shared key; chưa có mTLS.
