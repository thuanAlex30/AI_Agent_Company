# V17.10–V17.13 FINAL REPORT

Repo: `thuanAlex30/AI_Agent_Company` · workspace `D:\Du_An_2026` · branch `main` · HEAD `a8fffea v17.9`
Ngày: 2026-12-16 · Node v20.12.2 · PostgreSQL 18.6 · Windows 10.0.26200

Tài liệu chi tiết: [BASELINE](./V17_10_13_BASELINE.md) · [RBAC](./V17_10_RBAC_MATRIX.md) ·
[AI](./V17_11_AI_EVALUATION.md) · [AGENT](./V17_12_AGENT_WORKFLOW.md) ·
[ACCEPTANCE](./V17_13_PRODUCTION_ACCEPTANCE.md) · [TEST MATRIX](./V17_10_13_TEST_MATRIX.md)

---

## A. Tổng số test

| Lớp | Tổng | PASS | FAIL | BLOCKED | SKIPPED |
|---|---:|---:|---:|---:|---:|
| Backend suite (`npm test`, DB `bizops_v1710_fresh`) | 360 | 360 | 0 | 0 | 0 |
| Backend regression P0 (tách riêng) | 12 | 12 | 0 | 0 | 0 |
| Agent service | 121 | 121 | 0 | 0 | 0 |
| Frontend unit/component | 120 | 120 | 0 | 0 | 0 |
| Full-stack E2E (Playwright) | 9 | 9 | 0 | 0 | 0 |
| Contract asserts (`verify.js`) | 1026 | 1026 | 0 | 0 | 0 |
| AI chat eval | 100 | 100 | 0 | 0 | 0 |
| AI public chat + injection | 50 | 50 | 0 | 0 | 0 |
| RAG retrieval cases | 72 | 72 (có chunk đúng trong top-3) | 0 | 0 | 0 |
| Docker build/smoke | 1 | — | — | **1** | 0 |
| Coverage (FE/BE) | 2 | — | — | **2** | 0 |

**Test tự động đã chạy và PASS: 613** (360 + 12 + 121 + 120) · **FAIL: 0** · E2E 9/9.
Không có test nào bị `skip`/`only` (đã kiểm tra toàn repo: 0 kết quả).

## B. Độ nghiêm trọng còn lại

**P0: 0 · P1: 0** · P2: 1 (đã sửa, xem C) · P3: 3 · P4: 0

| ID | Sev | Trạng thái |
|---|---|---|
| V1711-RAG-003 | P2 | **ĐÃ SỬA** + regression test `rt9` |
| V1713-LINT-001 (lint agent_svc 3 error) | P3 | Chưa sửa (nợ kỹ thuật, CI không chặn) |
| V1713-PERF-001 (đo sai endpoint lần đầu) | P3 | Đã đo lại; số cũ bị loại |
| Soak 24h chưa chạy | P3 | BLOCKED theo thời gian |

## C. Lỗi đã sửa

**V1711-RAG-003 (P2) — truy xuất rỗng cho câu hỏi trong phạm vi**

- **Tái hiện:** `"Đặt món như thế nào?"` → `[]` trong khi `menu.md#Thực đơn` đạt 0.327 > ngưỡng 0.30.
- **Nguyên nhân gốc:** ranker keyword xếp theo *số từ trùng*, trả top-K=3 không chứa chunk tốt nhất.
  Ngưỡng áp trên max của tập 3 đó → loại cả câu hỏi dù bằng chứng đúng tồn tại ở hạng 5.
- **File sửa:** `agent_svc/src/rag.js` (pool ứng viên rộng hơn + xếp hạng lại theo overlap IDF rồi cắt topK).
- **Regression test:** `rt9` trong `agent_svc/tests/rag-threshold.test.js`.
- **Xác minh:** RAG eval 72 câu: recall@3 **98.4% → 100.0%**, MRR 0.914 → 0.919, wrong@3 giữ 10.0%;
  agent suite **121/121 PASS**; chat eval **100/100**; public chat **50/50, leaks=0**.

Các lỗi Stage 0 (đã sửa trước): V1710-LINT-001, V1710-CONTRACT-001, V1710-TEST-002, V1710-TEST-003.

## D. Bằng chứng

- Lệnh: `npm test` (backend/agent), `node scripts/run-tests.cjs --regression`, `npx vitest run`,
  `npx playwright test`, `npm run eval`, `npm run eval:rag`, `node scripts/eval-public-chat.js`,
  `node scripts/verify.js`, `pg_dump`/`pg_restore`, load + soak probe.
- 613 test PASS, 9 E2E PASS, 1026 contract asserts PASS, 1779 assertion thực trong test code.
- Coverage: **chưa đo được** (thiếu provider) → không tuyên bố đạt 85%/90%.
- CI: **không có run mới** (không commit/push khi chưa được cho phép).
- Performance: p95 47–410 ms cho endpoint đọc; peak/spike 0 lỗi; soak 3 phút 34 824 req 0 lỗi.
- Backup/restore: 72/72 bảng khớp row count.

## E. Rủi ro còn lại / BLOCKED

1. Docker build + container smoke — **BLOCKED** (daemon không chạy).
2. Coverage số học (frontend/backend) — **BLOCKED** (thiếu `@vitest/coverage-v8`, `c8`/`nyc`).
3. Soak 24h, stress tới điểm gãy, multi-instance, memory/CPU/queue metrics — **chưa đo**.
4. E2E mới phủ RBAC; CRUD/upload/export/approval/AI chat qua browser chưa có spec.
5. Không có LLM key thật → chất lượng sinh câu trả lời của model thật chưa được đánh giá.
6. Lint `agent_svc`: 3 error `no-unused-vars` + 1 warning (CI chỉ lint backend).
7. Không có CI run xanh cho các thay đổi trong phiên.

## F. Quyết định production

**`NOT READY FOR PRODUCTION`**

Lý do: mọi hạng mục đã chạy đều PASS (0 FAIL, 0 P0/P1), nhưng tiêu chí bắt buộc trong Definition of Done
chưa hoàn tất: Docker smoke, coverage, soak, CI run và phủ E2E nghiệp vụ.
Không tự chuyển sang `PRODUCTION READY`.

## G. Git

| Mục | Giá trị |
|---|---|
| Branch | `main` |
| HEAD | `a8fffea v17.9` |
| Working tree | Có thay đổi chưa commit (danh sách dưới) |
| Commit | **Không commit** (chưa được cho phép) |
| Push | **Không push** |
| Remote sync | Không kiểm tra `git fetch` trong phiên này |

File đã sửa (đã có từ trước + trong phiên):

```
 M agent_svc/docs/contract/traceability.csv
 M agent_svc/eval/questions.vi.jsonl
 M agent_svc/eval/results/latest.json
 M agent_svc/scripts/eval-retrieval.js
 M agent_svc/src/rag.js
 M agent_svc/tests/rag-threshold.test.js
 M backend/docs/contract/traceability.csv
 M backend/src/modules/ai/order-playbook.js
 M backend/tests/ai-hardening.test.js
 M backend/tests/overview.test.js
 M docs/contract/traceability.csv
?? agent_svc/eval/questions.vi.jsonl.bak
?? backend/scripts/_tmp_seed_e2e_roles.cjs
?? docs/audits/
```

`backend/scripts/_tmp_seed_e2e_roles.cjs` là script tạm (chỉ chạy trên DB test, có chặn tên DB non-test)
dùng để tạo 3 tài khoản vai cho E2E; không nên commit vào repo.

## H. Điểm production readiness

**7.5 / 10**

Điểm cộng: không có P0/P1, toàn bộ 613 test PASS, RBAC/tenant/security được kiểm chứng bằng test thật,
backup restore đối chiếu 72 bảng, fault injection đúng thiết kế degraded, AI eval có số liệu thực và
lỗi RAG được sửa tận gốc kèm regression.
Điểm trừ: Docker/coverage/soak/CI chưa có bằng chứng, E2E nghiệp vụ mỏng, chưa đánh giá với LLM thật.
