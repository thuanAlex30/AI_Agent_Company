-- 017_role_identity.postgres.sql
-- V14 P1: dong bo DANH TINH VAI TRO tai khoan voi contract phan quyen.
--
-- Van de: contract (roles-permissions.json) va frontend da dung cac vai
-- 'marketing','it','qa','product' nhung users.role CHECK khong cho phep.
-- => Tai khoan phong Marketing/IT/QA/Product chi co the mang vai 'staff'
--    (mat quyen doc module cua phong minh), trong khi cac dong quyen danh cho
--    vai do khong ai dung duoc.
--
-- Thuan bo sung: chi MO RONG tap gia tri hop le, khong doi du lieu hien co,
-- khong xoa cot. Idempotent (DROP CONSTRAINT IF EXISTS + ADD lai).

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN (
    'owner','ceo','coo','cfo','director','manager','leader','legal','hr',
    'accountant','warehouse','sales','cskh','marketing','it','qa','product','staff'
  ));

-- Ghi chu: khong tu dong doi vai cua tai khoan hien co. Viec gan vai dung
-- phong ban thuoc IAM provisioning (backend/scripts, cần người có quyền chạy).
