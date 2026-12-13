'use strict';
// role-mapping.js — Ánh xạ phòng ban + chức vụ của nhân sự sang vai trò hệ thống.
//
// Nguyên tắc:
//   1. FAIL-CLOSED: không khớp được thì trả `staff` (quyền thấp nhất), KHÔNG bao giờ tự
//      gán `owner`/`ceo` cho người chưa được xác nhận.
//   2. Chỉ vai trò thuộc danh sách hợp lệ của schema (`users.role` CHECK) mới được trả.
//   3. Vai trò đặc quyền (owner/ceo/cfo/director) chỉ suy ra được từ chức danh ĐIỀU HÀNH
//      thực sự, và luôn được ghi lý do để người quản trị rà lại trước khi commit.

/** Vai trò hợp lệ theo ràng buộc CHECK của bảng users. */
const VALID_ROLES = [
  'owner', 'ceo', 'coo', 'cfo', 'director', 'manager', 'leader', 'legal', 'hr',
  'accountant', 'warehouse', 'sales', 'cskh', 'staff',
];

/** Vai trò có quyền cao: không bao giờ tự sinh hàng loạt mà không rà soát. */
const PRIVILEGED_ROLES = new Set(['owner', 'ceo', 'cfo', 'director', 'coo']);

/** Vai trò mặc định theo phòng ban (khi chức danh không phải quản lý). */
// P0-06: ánh xạ phòng ban -> vai trò CHỈ trong CÙNG miền nghiệp vụ.
//   LỖI CŨ: marketing -> 'sales' => nhân viên Marketing thừa hưởng orders.write /
//   leads.write / customers.write của Sales (vượt miền, không phải quyền của họ).
//   Nay marketing -> 'staff' (quyền tối thiểu, scope vẫn theo phòng ban của họ
//   qua employees.dept_code). Vai 'marketing' là role chỉ-phòng-ban, chưa gán
//   được cho tài khoản (users.role CHECK) => không dùng để map.
//   Các phòng ban khác giữ ánh xạ cùng miền: supply -> warehouse (kho),
//   finance -> accountant (kế toán), cskh -> cskh, legal -> legal, hr -> hr.
const DEPT_ROLE = {
  ceo: 'ceo',
  sales: 'sales',
  marketing: 'staff',
  cskh: 'cskh',
  ops: 'staff',
  supply: 'warehouse',
  finance: 'accountant',
  hr: 'hr',
  it: 'staff',
  legal: 'legal',
  qa: 'staff',
  product: 'staff',
};

const C_LEVEL = [
  { re: /(^|\b)(CEO|tổng giám đốc)(\b|$)/i, role: 'ceo' },
  { re: /(^|\b)(COO|giám đốc vận hành)(\b|$)/i, role: 'coo' },
  { re: /(^|\b)(CFO|giám đốc tài chính)(\b|$)/i, role: 'cfo' },
  { re: /(^|\b)(CTO|CIO|giám đốc (công nghệ|thông tin))(\b|$)/i, role: 'director' },
  { re: /(^|\b)(CHRO|giám đốc nhân sự)(\b|$)/i, role: 'director' },
];

const MANAGER_RE = /(^|\b)(manager|trưởng phòng|trưởng bộ phận|head of|chief of staff|giám đốc)(\b|$)/i;
const LEADER_RE = /(^|\b)(leader|team lead|supervisor|giám sát|tổ trưởng|phó phòng|deputy)(\b|$)/i;

/**
 * Suy ra vai trò cho một nhân sự.
 * @param {{ dept_code?: string, title?: string }} emp
 * @returns {{ role: string, reason: string, privileged: boolean }}
 */
function roleForEmployee(emp) {
  const dept = String(emp.dept_code || '').toLowerCase();
  const title = String(emp.title || '');

  for (const c of C_LEVEL) {
    if (c.re.test(title)) return finish(c.role, `chức danh điều hành: ${title} (${dept})`);
  }
  if (MANAGER_RE.test(title)) {
    return finish('manager', `chức danh quản lý: ${title} (${dept})`);
  }
  if (LEADER_RE.test(title)) {
    return finish('leader', `chức danh giám sát: ${title} (${dept})`);
  }
  const base = DEPT_ROLE[dept] || 'staff';
  return finish(base, `vai trò nghiệp vụ theo phòng ban: ${dept || 'không rõ'}`);
}

function finish(role, reason) {
  const safe = VALID_ROLES.includes(role) ? role : 'staff';
  return { role: safe, reason, privileged: PRIVILEGED_ROLES.has(safe) };
}

/**
 * Sinh username duy nhất từ họ tên + mã nhân sự.
 * Bỏ dấu tiếng Việt, chỉ giữ [a-z0-9], và luôn kèm hậu tố mã nhân sự để ổn định.
 * @param {string} name
 * @param {string} code
 * @param {(u: string) => boolean} [isTaken]
 */
function usernameForEmployee(name, code, isTaken) {
  const slug = String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  const suffix = String(code || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
  let base = [slug, suffix].filter(Boolean).join('.') || ('user.' + (suffix || 'x'));
  if (!isTaken) return base;
  let candidate = base;
  let n = 2;
  while (isTaken(candidate)) { candidate = base + n; n += 1; }
  return candidate;
}

module.exports = {
  VALID_ROLES,
  PRIVILEGED_ROLES,
  DEPT_ROLE,
  roleForEmployee,
  usernameForEmployee,
};
