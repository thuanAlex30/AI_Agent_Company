# V17.957 · F-06 (P1/P2) · Lease Renewal & Task Liveness

## 1. Root cause

Trong V17.956, lease chi duoc set mot lan luc claim (`claim_expires_at`, `LEASE_MINUTES = 10`).
Khong co heartbeat: task chay lau hon lease (tool cham, cho nguoi, nhieu buoc) bi coi la "chet"
va bi worker khac claim lai **trong khi van dang chay** -> hai worker cung thuc thi mot task,
side effect co the bi tao hai lan.

Them vao do, moi so sanh het han deu dung dong ho cua worker (`new Date()` trong Node) lam tham so,
nen lech dong ho giua cac may lam lease ket thuc som/muon khong xac dinh.

## 2. Invariant

- **INV-01/02** (xem F-01): gia han chi thanh cong khi owner + generation con dung.
- **INV-12** Recovery: lease het han phai duoc thu hoi va task phai chay lai duoc.

## 3. Implementation (`backend/src/modules/ai/worker.js`)

### 3.1 Heartbeat co fence

```js
async function heartbeat(task) {
  const f = fenceOf(task);
  if (!f) return false;
  const r = await db.run(
    `UPDATE ai_tasks SET claim_expires_at=?, lease_heartbeat_at=?, updated_at=?
      WHERE id=? AND claimed_by=? AND claim_generation=? AND claim_expires_at IS NOT NULL
        AND claim_expires_at > NOW()`, ...);
  if (!Number(r?.changes || 0)) { await markStale(task, 'heartbeat'); return false; }
  return true;
}
```

- `claim_expires_at > NOW()`: worker da het han KHONG duoc tu gia han (khong the giu task vinh vien).
- `claimed_by` + `claim_generation`: worker bi claim lai KHONG duoc gia han lease cua chu moi.
- Dong ho DB (`NOW()`) la nguon su that cho viec so sanh han.

### 3.2 Heartbeat tu dong khi thuc thi

`withLeaseHeartbeat(task, fn)` chay `heartbeat` moi `LEASE_MINUTES/3` trong khi tool dang chay.
Mat quyen so huu => dung, danh dau `lost`, va `runTask` tra `status: 'stale'` thay vi ghi ket qua.

### 3.3 Dong ho DB cho claim / reclaim / queue

`claimTask`, `reclaimExpiredLeases`, `runOnce` so sanh `claim_expires_at < NOW()` va
`next_retry_at <= NOW()` thay cho tham so thoi gian do worker tinh.

### 3.4 Reclaim tang generation

`reclaimExpiredLeases` gio cung tang `claim_generation` khi thu hoi claim chet. Nho vay worker cu
bi chan ngay ca khi chua co ai claim lai (khong co khe giua "bi thu hoi" va "chu moi claim").

## 4. Regression tests (`backend/tests/worker-fencing.test.js`)

| Case | Test |
|---|---|
| F06-001 valid heartbeat | `F01-011/012` |
| F06-002 heartbeat after expiration | `F01-011/012`, `F06-002/003` |
| F06-003 heartbeat after reassignment | `F06-002/003` |
| F06-004 long-running task | `withLeaseHeartbeat` trong `runTask` (interval = lease/3) |
| F06-005 stalled worker | `F01-013 / F06-008` (lease het han -> reclaim) |
| F06-006 worker shutdown | `F06-006 / F06-009` (nha claim dung chu, worker khac tiep nhan) |
| F06-007 clock drift | so sanh bang `NOW()` cua DB trong claim/heartbeat/reclaim |
| F06-008 recovery after lease expiration | `F01-013 / F06-008` |
| F06-009 concurrent heartbeat | `F06-006 / F06-009` (2 heartbeat song song cung chu deu thanh cong) |

Ket qua: `# tests 10  # pass 10  # fail 0`.

## 5. Cau hinh

- `AI_TASK_LEASE_MINUTES` (mac dinh 10), `AI_TASK_MAX_ATTEMPTS` (mac dinh 3).
- Heartbeat interval = `LEASE_MINUTES / 3` (toi thieu 1s) => chiu duoc tre mang ngan.

## 6. Trang thai

**FIXED** cho lease renewal / fencing / recovery tren PostgreSQL.
Khong dung test mock DB: fencing va locking chi chung minh duoc tren PostgreSQL that.
