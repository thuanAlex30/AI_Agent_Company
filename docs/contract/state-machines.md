# State machines v6.1 (nguồn duy nhất, UI vẽ dropdown từ đây, backend enforce)

> INV-8: Mọi chuyển trạng thái đi qua bảng transition. Chuyển sai ⇒ `400 VALIDATION`, **không** update lệch.
> Backend enforce tại: `src/modules/sales/service.js` (ORDER_FLOW), `src/modules/helpdesk/service.js`
> (TICKET_FLOW), `src/modules/supply/service.js` (SHIP_FLOW), `src/modules/it/service.js` (IT_FLOW).

## orders (2 trục độc lập — PHASE 4, src/modules/sales/service.js)

> **A2/A12**: giao hàng và thanh toán là **2 máy trạng thái độc lập**. Cột `status` (cũ) chỉ còn là
> **giá trị dẫn xuất** (`deriveLegacyStatus`) cho UI/báo cáo cũ — không ai được ghi trực tiếp.

```
# fulfillment_status (FULFILLMENT_FLOW)          # payment_status (PAYMENT_FLOW)
draft            → pending_approval|approved|…    unpaid   → partial | paid
pending_approval → approved | rejected | cancelled         (hoặc → paid khi trả đủ 1 lần)
approved         → in_progress | cancelled        partial  → paid | refunded
in_progress      → delivered | cancelled          paid     → refunded | (partial khi hoàn 1 phần)
delivered        → (terminal, doi chieu QA)        refunded → (terminal)
cancelled        → (terminal)
rejected         → (terminal)
```

- **A1 (đơn cần duyệt)**: `amount >= 50tr` hoặc hợp đồng chưa `signed` ⇒ đơn tạo ra ở
  `pending_approval`: **chưa trừ kho, chưa có vận đơn, chưa có công nợ**. Duyệt xong mới
  `releaseOrder` (trừ kho + tạo phiếu thu + vận đơn + phân bổ tiền đã nhận).
- **A2**: trả đủ tiền **trước** khi giao ⇒ `payment_status='paid'` nhưng `fulfillment_status`
  vẫn đi tiếp `approved → in_progress → delivered`. Không còn bắt đi vòng qua `partial`.
- **A1 (tiền về khi chưa duyệt)**: webhook ghi vào `unallocated_payments` (`status='held'`),
  **không** ghi công nợ, **không** đặt `debts.status='done'`. Khi duyệt ⇒ `allocateUnallocated`;
  khi từ chối ⇒ `queueUnallocatedRefund` (hàng đợi hoàn tiền).
- **A10**: doanh thu/KPI/retention chỉ tính đơn đã duyệt (`APPROVED_REVENUE_SQL`).
- `cancelled` chỉ khi **chưa có payment** nào; `refunded` chỉ từ `paid`/`partial`
  (payments âm + hoàn kho theo ledger).
- `delivered` khi mọi shipments `done` + qa `pass`.

## debts
```
open     → done | overdue | cancelled
overdue  → done | cancelled
done     → (terminal)
cancelled→ (terminal)
```
- `cancelled` khi order bị `cancelled`/`refunded`.

## shipments (SHIP_FLOW — src/modules/supply/service.js)
```
pending  → shipping | cancelled
shipping → done | failed | cancelled
failed   → shipping (attempt+1) | cancelled
```

## purchase_orders
```
draft → pending_approval → approved → sent → received (stock in + payable)
      | rejected | cancelled
```

## contracts
```
draft → pending_approval → legal_review → approved → signed
      | rejected | terminated
```
- `signed` yêu cầu approval `approved` ở **cấp chính** (`amount_routing.contract` trong
  `approval-matrix.json`) **và** cấp bổ sung `legal` nếu `contract_extra_legal` khớp.
- `signed_date` được set khi chuyển sang `signed`.

## leads
```
new → mql → sql → quoted → negotiating → won | lost
```

## tickets (TICKET_FLOW — src/modules/helpdesk/service.js)
```
open      → processing | closed
processing→ resolved | closed
resolved  → open (reopen_count+1) | closed
```

## it_incidents (IT_FLOW — src/modules/it/service.js)
```
open     → fixing | closed
fixing   → resolved | closed
resolved → closed | open
closed   → open
```

## approvals
```
pending → approved | rejected
```
- Cấm chuyển tiếp sau `decided` (mọi transition còn lại ⇒ `400`).
- Cấp duyệt **luôn tính từ** `docs/contract/approval-matrix.json`
  (`amount_routing.expense_po`, `amount_routing.contract`, `contract_extra_legal`);
  client **không** được ép cấp (`400` nếu `level` gửi lên ≠ cấp bắt buộc).

## SLA
- Tính theo **GIỜ LỊCH** (calendar hours): `sla_due = created + sla_hours`
  (`manifest.conventions.sla_hours`), lưu UTC, hiển thị `Asia/Ho_Chi_Minh`.
- `SLA_BREACH` dùng ở `helpdesk.listSLA` + alert.
