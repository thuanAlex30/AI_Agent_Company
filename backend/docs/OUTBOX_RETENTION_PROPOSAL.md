# Outbox retention / archival proposal (READ-ONLY)

**Trang thai: CHO ADMINISTRATOR PHE DUYET. Chua co thay doi nao duoc ap dung.**

Khong co DELETE / TRUNCATE / archive / bulk update nao duoc chay. Tai lieu nay chi
trinh bay du lieu de nguoi quan tri quyet dinh.

## 1. Snapshot do luc 2026-12-18T00:31Z (db bizops @ localhost)

| status  | so dong | min_id | max_id |
|---------|---------|--------|--------|
| pending | 409,893 | 365,295 | 775,231 |
| sent    | 36,100  | 1       | 773,352 |

- pending cu nhat: 2026-12-15T11:00Z (~61.5 gio)
- pending moi nhat: 2026-12-17T16:30Z
- Theo ngay tao: 2026-12-14 (144,787) · 2026-12-15 (60,545) · 2026-12-16 (204,561)

So dong tang giua cac lan do (~403k -> ~409.9k), tuc backlog van dang tang.

## 2. Y nghia (khong phai mat du lieu)

`notifications` la event log ben vung, chi ghi them, khong bao gio bi xoa boi
outbox. `notification_outbox` chi la hang doi dispatch realtime.

Mot dong `pending` nghia la **chua duoc day realtime** (thuong vi user khong co
ket noi SSE nao tai thoi diem do), KHONG phai thong bao bi mat: khi user mo lai
stream, route replay tu `notifications` theo `Last-Event-ID`.

Vi vay `pending` la "chua gui truc tiep", con du lieu thi van con nguyen.

## 3. Phuong an de administrator chon

### A. Giu nguyen (mac dinh hien tai)
- Khong mat lich su, replay day du.
- Chi phi: bang to dan, backup to dan, chi phi index.

### B. Archival (chua implement; phai DISABLED mac dinh)
- Chuyen cac dong `sent` cu hon N ngay sang bang archive (hoac file), khong xoa
  `notifications`.
- Tac dong: giam kich thuoc bang hoat dong, tang do phuc tap restore.
- Can: job dinh ky, kiem tra tinh toan ven, va duong doc lai khi can audit.

### C. Danh 'archived' cho dong pending qua cu (KHONG xoa notification)
- Chi doi trang thai outbox, giu nguyen `notifications`.
- Rui ro: neu doi trang thai sai, realtime dispatch co the bo sot -> CHI lam sau
  khi co test chung minh replay van giao duoc.

### D. Xoa dong outbox da sent (KHONG de xuat hien tai)
- Nho nhat nhung mat kha nang phan tich dispatch; `notifications` van con.
- Can duyet ro rang va backup truoc.

## 4. Anh huong uoc tinh

| yeu to | A giu nguyen | B archival |
|--------|--------------|------------|
| Kich thuoc bang hoat dong | tang | giam |
| Backup / restore | day du | phai restore ca archive |
| Replay theo Last-Event-ID | khong doi | khong doi (doc tu notifications) |
| Do phuc tap van hanh | thap | cao hon |

## 5. Can administrator quyet dinh

1. Chon phuong an (A / B / C / D).
2. Neu B/C: nguong tuoi (vi du 30 / 90 ngay).
3. Co can doc lai archive de audit khong?

Moi tinh nang archival se duoc implement voi co mac dinh **OFF** cho den khi co
phe duyet bang van ban.
