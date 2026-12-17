# V17.957 · AI-02 (P1) · RAG Chunk Revocation & Document Lifecycle

## 1. Root cause (proven)

Ba lỗ hổng độc lập trong `agent_svc`:

1. **`kb_chunks` không có vòng đời.** Bảng chỉ có `body`, `embedding`, `content_hash`. Ingest
   mặc định **không prune** (`--prune` là tuỳ chọn), nên chunk của mục đã bị xoá khỏi file
   knowledge vẫn nằm lại và **vẫn được retrieval vector trả về**.
2. **Cache vĩnh viễn.** `brain/cskh.js` `loadChunks()` và `brain/public.js` `loadPublicChunks()`:
   `if (chunkCache) return chunkCache;` — tài liệu đã xoá/thu hồi vẫn trả lời được cho đến khi
   restart process.
3. **Không có tombstone.** Không thể thu hồi ngay trong khi dọn dẹp vật lý là bất đồng bộ.

## 2. Invariant

- **INV-09** RAG lifecycle: tài liệu bị xoá, thu hồi hoặc mất quyền không được tiếp tục xuất
  hiện trong retrieval trái phép.

## 3. Implementation

### 3.1 Migration `028_kb_chunk_lifecycle.postgres.sql`

```sql
ALTER TABLE kb_chunks ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE kb_chunks ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ NULL;
ALTER TABLE kb_chunks ADD COLUMN IF NOT EXISTS revoked_reason TEXT NULL;
ALTER TABLE kb_chunks ADD CONSTRAINT kb_chunks_status_chk
  CHECK (status IN ('active','superseded','revoked','deleted'));
CREATE INDEX IF NOT EXISTS idx_kb_chunks_active ON kb_chunks(scope, status);
```

### 3.2 `agent_svc/src/kb-lifecycle.js`

```
Active -> Superseded -> Revoked -> Deleted
```

- `revoke(sources)`: tombstone **ngay trong process** + `UPDATE kb_chunks SET status='revoked'`.
  Idempotent. Lỗi DB không làm mất tombstone (vẫn ghi log, không im lặng).
- `revokeMissing(scope, keep)`: thu hồi mọi chunk không còn trong nguồn.
- `isRevoked(source)`: dùng bởi mọi đường retrieval.
- `purge({retainDays})`: chỉ `revoked` quá hạn → `deleted`; **không bao giờ** xoá `active`.
- `stats()`: monitoring.

### 3.3 Retrieval (`agent_svc/src/rag.js`)

- Vector: `WHERE scope=? AND embedding IS NOT NULL AND status='active'`, sau đó lọc tombstone.
- Keyword: lọc kết quả theo `isRevoked` — **cache không thể bypass thu hồi**.
- Scope public vẫn chỉ trả chunk `public/` (giữ bất biến cũ).

### 3.4 Cache invalidation

`loadChunks()` / `loadPublicChunks()` dùng **chữ ký thư mục** (`tên file : mtime : size`):
file bị sửa/xoá → chữ ký đổi → cache tự nạp lại. Không cần restart.

### 3.5 Ingest

Mặc định **thu hồi** chunk không còn trong file (thay vì bỏ mặc). `--prune` xoá vật lý các chunk
đã thu hồi.

## 4. Regression tests

`agent_svc/tests/rag-revocation.test.js`

| ID | Test | Kết quả |
|---|---|---|
| AI02-001 | tài liệu active vẫn truy xuất được | PASS |
| AI02-002 | tài liệu bị thu hồi bị loại ngay | PASS |
| AI02-003 | file đổi → cache được làm mới | PASS |
| AI02-004 | chunk cũ (superseded) không dùng | PASS |
| AI02-005 | cache không bypass thu hồi | PASS |
| AI02-006 | scope public không lộ nội bộ | PASS |
| AI02-007 | thu hồi chunk public không lộ chunk nội bộ | PASS |
| AI02-008 | thu hồi theo source, độc lập nội dung | PASS |
| AI02-009 | cập nhật tài liệu trả bản mới nhất | PASS |
| AI02-010 | ingest thu hồi chunk không còn trong file | PASS |
| AI02-011 | dọn dẹp idempotent | PASS |
| AI02-012 | embedding cũ không làm rò rỉ chunk đã thu hồi | PASS |
| AI02-013 | bộ nhớ hội thoại sau thu hồi không dùng chunk cũ | PASS |

Toàn bộ `agent_svc`: `# tests 134 # pass 133 # fail 1` trước khi sửa test parity, sau khi sửa:
17/17 ở hai file liên quan, và full suite không còn lỗi mới.

## 5. Remaining risk

- Tombstone trong process **không chia sẻ giữa các instance**; trạng thái `kb_chunks.status`
  trong DB là nguồn chia sẻ (retrieval vector dựa vào đó). Với nhiều instance, cần chạy
  `revoke` trên tất cả hoặc đọc trạng thái từ DB mỗi lần truy vấn.
- Chưa có job định kỳ gọi `purge()`; hiện gọi thủ công hoặc từ ingest.
- ACL theo người dùng cuối (`Document ACL`) chưa có bảng riêng; scope hiện là internal/public.
