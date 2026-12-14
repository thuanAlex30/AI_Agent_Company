'use strict';
// roles.js — NGUON DUY NHAT cho danh sach vai tro tai khoan (`users.role`).
//
// Truoc day danh sach nay bi lap o 3 noi (auth.js, iam/role-mapping.js va CHECK
// constraint cua bang users) nen de lech nhau. Va co 4 vai duoc dung xuyen suot
// trong contract phan quyen (marketing, it, qa, product) nhung KHONG ton tai
// trong `users.role`:
//   - Tai khoan phong Marketing/IT/QA/Product khong the mang dung vai cua minh
//     => bi gan thanh 'staff' => mat quyen doc module phong ban.
//   - Matrix cap quyen cho vai khong ton tai => quyen do "khong ai dung duoc".
// Nay 1 danh sach, dung chung cho validate (auth.js), IAM provisioning
// (role-mapping.js) va migration SQL (017_role_identity).
//
// Luu y: vai tro tai khoan KHONG dong nhat voi chuc danh nhan su hay phong ban.
// Mot nhan su Marketing co the mang vai 'marketing'; chuc danh ("truong phong")
// the hien qua employees.title, con pham vi du lieu qua employees.dept_code.

const VALID_ROLES = Object.freeze([
  // Quan tri / dieu hanh
  'owner', 'ceo', 'coo', 'cfo', 'director',
  // Quan ly theo cap
  'manager', 'leader',
  // Vai nghiep vu theo phong ban
  'legal', 'hr', 'accountant', 'warehouse', 'sales', 'cskh',
  'marketing', 'it', 'qa', 'product',
  // Nhan vien chung (quyen toi thieu, pham vi theo phong ban)
  'staff',
]);

const ROLE_SET = new Set(VALID_ROLES);

/** Nhan hien thi (UI) cho vai tro. */
const ROLE_LABEL = Object.freeze({
  owner: 'Chủ sở hữu', ceo: 'Giám đốc điều hành', coo: 'Giám đốc vận hành',
  cfo: 'Giám đốc tài chính', director: 'Giám đốc khối',
  manager: 'Trưởng phòng', leader: 'Trưởng nhóm',
  legal: 'Pháp chế', hr: 'Nhân sự', accountant: 'Kế toán', warehouse: 'Kho vận',
  sales: 'Kinh doanh', cskh: 'Chăm sóc khách hàng', marketing: 'Marketing',
  it: 'Công nghệ', qa: 'Chất lượng', product: 'Sản phẩm', staff: 'Nhân viên',
});

/** Vai tro dieu hanh cap cong ty: duoc xem toan bo pham vi (scope_read='all'). */
const EXEC_ROLES = Object.freeze(['owner', 'ceo', 'coo', 'cfo', 'director']);

function isValidRole(role) { return ROLE_SET.has(String(role || '')); }

module.exports = { VALID_ROLES, ROLE_SET, ROLE_LABEL, EXEC_ROLES, isValidRole };
