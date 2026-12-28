const { AppError } = require('./errors');

// Dat ngay sau express.raw/json. Khong tra ve noi dung request nam trong loi parser.
function normalizeBodyError(err, req, res, next) {
  switch (err.type) {
    case 'entity.parse.failed':
      return next(new AppError('VALIDATION', 'JSON khong hop le', 400));
    case 'entity.too.large':
      return next(new AppError('VALIDATION', 'Noi dung yeu cau qua lon', 413));
    case 'charset.unsupported':
    case 'encoding.unsupported':
      return next(new AppError('VALIDATION', 'Ma hoa noi dung khong duoc ho tro', 415));
    default:
      return next(err);
  }
}

function validateBody(req, res, next) {
  if (!req.body || Buffer.isBuffer(req.body)) return next();
  const stack = [[req.body, 0]];
  let fields = 0;
  while (stack.length) {
    const [node, depth] = stack.pop();
    const keys = Object.keys(node);
    fields += keys.length;
    if (depth > 24 || fields > 20000 || (Array.isArray(node) && node.length > 5000))
      return next(new AppError('VALIDATION', 'Dữ liệu quá lớn hoặc lồng quá sâu.', 413));
    for (const key of keys) {
      if (['__proto__','constructor','prototype'].includes(key))
        return next(new AppError('VALIDATION', 'Tên trường không hợp lệ.', 400));
      if (node[key] && typeof node[key] === 'object') stack.push([node[key],depth+1]);
    }
  }
  return next();
}

function reqStr(body, field, opts = {}) {
  const v = body?.[field];
  if (v != null && typeof v !== 'string' && typeof v !== 'number') {
    throw new AppError('VALIDATION', `Truong ${field} khong hop le`, 400, { fields: [field] });
  }
  if (v == null || String(v).trim() === '') {
    if (opts.optional) return undefined;
    throw new AppError('VALIDATION', `Thieu truong ${field}`, 400, { fields: [field] });
  }
  const s = String(v).trim();
  if (opts.max && s.length > opts.max) throw new AppError('VALIDATION', `Truong ${field} qua dai`, 400, { fields: [field] });
  if (opts.enum && !opts.enum.includes(s)) throw new AppError('VALIDATION', `Truong ${field} khong hop le`, 400, { fields: [field], allowed: opts.enum });
  return s;
}
function reqIntPos(body, field, opts = {}) {
  const raw = body?.[field];
  const v = typeof raw === 'string' ? raw.trim() : raw;
  if (v == null || v === '') {
    if (opts.optional) return undefined;
    throw new AppError('VALIDATION', `Thieu truong ${field}`, 400, { fields: [field] });
  }
  // Khong ep true, mang hoac chuoi so thuc thanh so nguyen.
  const n = typeof v === 'string' && /^[0-9]+$/.test(v) ? Number(v) : v;
  // allowZero: cho phep 0 (vi du chi phi tuyen dung = 0).
  // So am van bi tu choi (chi phi/so luong khong the am).
  if (!Number.isSafeInteger(n) || n < 0 || (!opts.allowZero && n === 0)) {
    throw new AppError('VALIDATION', `Truong ${field} phai la so nguyen duong (${opts.allowZero ? '>= 0' : '> 0'})`, 400, { fields: [field] });
  }
  return n;
}
function optionalDate(body, field) {
  const value = reqStr(body, field, { optional: true });
  if (!value) return null;
  const date = new Date(value + 'T00:00:00Z');
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000-') ||
      !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new AppError('VALIDATION', 'Ngày không hợp lệ (YYYY-MM-DD)', 400, { fields: [field] });
  }
  return value;
}

function reqCode(body, field = 'code') {
  const s = reqStr(body, field, { max: 32 });
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new AppError('VALIDATION', `Ma ${field} chi gom chu/so/-/ _`, 400, { fields: [field] });
  return s;
}
async function employeeIdByCode(dbOrConn, employeeCode) {
  const row = await dbOrConn.get('SELECT id FROM employees WHERE code=?', [employeeCode]);
  if (!row) throw new AppError('VALIDATION', `Khong tim thay nhan vien ${employeeCode}`, 400, { fields: ['employee_code'] });
  return row.id;
}

module.exports = { normalizeBodyError, validateBody, reqStr, reqIntPos, reqCode, optionalDate, employeeIdByCode };
