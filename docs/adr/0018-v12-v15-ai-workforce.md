# ADR-0018: AI workforce v12–v15 (orchestrator, business graph, scope guard, failover, lease)

Ngày: 2026-12-14 | Trạng thái: chấp nhận | Liên quan: `backend/src/modules/ai/`, `docs/AUTONOMOUS_AI_V13_IMPLEMENTATION_REPORT.md`

## Bối cảnh

Từ v12 đến v15, phần AI mở rộng từ "chatbot + vài skill" thành một lực lượng lao động AI
có điều phối. Các commit trong khoảng này (`ver 10.x` → `upgarde v15.2`) không tự mô tả
quyết định thiết kế, nên ADR này ghi lại những gì **đọc được từ code hiện tại** và từ
báo cáo `docs/AUTONOMOUS_AI_V13_IMPLEMENTATION_REPORT.md`.

## Quyết định (tóm tắt)

1. **Central Orchestrator** (`ai/orchestrator.js`) chạy một vòng lặp có tên bước rõ ràng:
   OBSERVE → UNDERSTAND → DIAGNOSE → DECIDE → PLAN → DELEGATE → EXECUTE → VERIFY → LEARN.
   Nguyên tắc chi phí: mặc định chỉ Tầng 1 (deterministic) + Tầng 2 nhẹ; **không gọi LLM
   để làm việc mà code làm được**.

2. **Policy là nơi duy nhất quyết định quyền thực thi** (`ai/policy.js`). Model/agent
   không bao giờ tự đặt quyền; policy đọc contract RBAC + hạn mức (env) + phạm vi phòng
   ban. FAIL-CLOSED khi thiếu thông tin. Ba mức tự chủ: Level 1 autonomous, Level 2
   bounded (trong hạn mức), Level 3 restricted (tiền/hợp đồng/quyền/xoá ⇒ cần người).

3. **Business knowledge graph trên PostgreSQL** (`ai/business-graph.js`, 2 bảng + index),
   **không** thêm Neo4j. Đồng bộ theo vòng đời (new/updated/unchanged/reopened): không bao
   giờ đóng node/edge chỉ vì "không xuất hiện trong batch này" — chỉ đóng khi truy vấn lại
   nguồn và thấy bản ghi không còn. Phân biệt rõ với Graphify (đồ thị mã nguồn).

4. **Scope guard** (`ai/scope-guard.js`) làm ABAC ở tầng service/route, bù cho RBAC của
   `requirePerm` (vốn không biết bản ghi thuộc phòng ban nào ⇒ IDOR khi đổi `:id`).
   v15.2 siết lại: `dept_code IS NULL` **không** còn là "dữ liệu công khai" — chỉ thấy khi
   có bằng chứng quyền truy cập (owner/assignee). ADR-0017 ghi chi tiết nguyên tắc này.

5. **Failover** (`ai/failover.js`): doanh nghiệp phải tiếp tục chạy khi AI sự cố. Bất biến:
   không đánh dấu task "hoàn thành giả", không thực thi một hành động hai lần
   (idempotency key của gateway), không mất sự kiện chưa xử lý (`ai_events` giữ
   pending/dead), không tự mở quyền để "chạy tiếp", đánh dấu chính xác task bị gián đoạn
   (`interrupted`), chuyển việc phù hợp sang người (`ai_fallback`), và khi AI phục hồi thì
   đối soát trước, không ghi đè kết quả của người. Circuit breaker có ngưỡng lỗi + thời
   gian reset cấu hình bằng env.

6. **Lease + claim nguyên tử** (`ai/worker.js`): mỗi task được CLAIM bằng `UPDATE` có điều
   kiện (chỉ một worker thắng) kèm lease `claim_expires_at`; worker chết ⇒ lease hết hạn ⇒
   worker khác tiếp tục. Có retry giới hạn + backoff, hết lượt thì fallback cho người.
   Danh tính thực thi lấy từ người được uỷ quyền, không bao giờ từ payload do AI sinh.

7. **Workforce assignment dựa trên tổ chức thật** (`ai/workforce.js`): đúng phòng ban →
   còn hoạt động → khối lượng thấp nhất → nếu không có ai thì trả `null` và orchestrator
   mở fallback/escalate, không giao bừa.

## Hệ quả

- AI chỉ đề xuất/xin tool; quyền và phạm vi do code quyết định, không do prompt.
- Mọi hành động đi qua Tool Execution Gateway và được xác minh từ dữ liệu thật trước khi
  task đóng.
- Điểm chưa xác minh (theo báo cáo v13): lý luận chéo phòng ban, tự lập kế hoạch lại,
  mở rộng learning/memory và UI giám sát mới chỉ ở mức một phần.
