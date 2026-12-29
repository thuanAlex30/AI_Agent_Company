const logger = (() => { try { return require('./logger'); } catch { return console; } })();

class AppError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
const CODES = {
  VALIDATION: 400, AUTH: 401, FORBIDDEN: 403, APPROVAL_REQUIRED: 403,
  NOT_FOUND: 404, STOCK_SHORTAGE: 409, DUPLICATE: 409, CONFLICT: 409, SLA_BREACH: 422,
  INVALID_REFERENCE: 422, RATE_LIMITED: 429,
};

/**
 * PHASE 1B (B8): anh xa loi rang buoc DB sang AppError co ma ro, khong lo chi tiet noi bo.
 *  - UNIQUE (SQLITE_CONSTRAINT_UNIQUE / PG 23505 / duplicate key) -> 409 DUPLICATE
 *  - FK (PG 23503 / FOREIGN KEY constraint failed) -> 422 INVALID_REFERENCE (khong lo ten bang/cot)
 *  - CHECK (PG 23514 / CHECK constraint failed) -> 422 VALIDATION
 */
function mapDbError(err) {
  if (!err || err instanceof AppError) return err;
  const code = String(err.code || '');
  if (err.name === 'MulterError') return new AppError('VALIDATION', 'Tệp tải lên không hợp lệ hoặc quá lớn.', code === 'LIMIT_FILE_SIZE' ? 413 : 400);
  if (['Query read timeout', 'timeout exceeded when trying to connect',
    'Connection terminated due to connection timeout', 'Connection terminated unexpectedly'].includes(err.message) ||
      ['57014','55P03','57P01','57P03','53300','40001','40P01','ECONNRESET','ECONNREFUSED','ETIMEDOUT'].includes(code) || /^08[0-9A-Z]{3}$/.test(code)) {
    return new AppError('DB_UNAVAILABLE', 'Dịch vụ dữ liệu tạm thời không khả dụng.', 503);
  }
  const msg = String(err.message || '');
  if (code === '23505' || code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
    || /unique constraint|duplicate key|UNIQUE constraint failed/i.test(msg)) {
    return new AppError('DUPLICATE', 'Du lieu da ton tai (trung khoa)', 409);
  }
  if (code === '23503' || /foreign key constraint|FOREIGN KEY constraint failed/i.test(msg)) {
    return new AppError('INVALID_REFERENCE', 'Tham chieu khong hop le', 422);
  }
  if (code === '23514' || /check constraint|CHECK constraint failed/i.test(msg)) {
    return new AppError('VALIDATION', 'Gia tri vi pham rang buoc', 422);
  }
  return err;
}

function fail(res, err) {
  const mapped = mapDbError(err);
  if (mapped instanceof AppError) {
    return res.status(mapped.status).json({ ok: false, error: { code: mapped.code, message: mapped.message, details: mapped.details || undefined } });
  }
  // cho phep proxy goi fail voi object thuong {status, code, message} (agent offline...)
  if (mapped && typeof mapped === 'object' && (mapped.status || mapped.code) && !(mapped instanceof Error)) {
    return res.status(mapped.status || 500).json({ ok: false, error: { code: mapped.code || 'INTERNAL', message: mapped.message || 'Loi he thong' } });
  }
  if (mapped && mapped.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ ok: false, error: { code: 'VALIDATION', message: 'File qua lon (toi da 2MB)' } });
  }
  // PHASE 1B: loi noi bo -> 500 message chung + request_id; chi tiet chi log server.
  try {
    const rid = (logger && logger.currentRequestId && logger.currentRequestId()) || null;
    (logger.error || console.error).call(logger, 'INTERNAL error', {
      request_id: rid,
      code: (err && err.code) || null,
      name: err?.name || 'Error',
      stack: String(err?.stack || '').split('\n').filter(line => /^\s+at /.test(line)).slice(0,8).join('\n'),
    });
    const body = { ok: false, error: { code: 'INTERNAL', message: 'Loi he thong' } };
    if (rid) body.error.request_id = rid;
    return res.status(500).json(body);
  } catch {
    return res.status(500).json({ ok: false, error: { code: 'INTERNAL', message: 'Loi he thong' } });
  }
}
// Express error handler: PHAI du 4 tham so (err, req, res, next) thi Express moi
// nhan dien la error middleware -> `next` khong dung la co y, khong phai dead code.
// (config eslint da dat args:none nen khong bi bao unused.)
function errorHandler(err, req, res, next) {
  return fail(res, err);
}
function ok(res, data) { return res.json({ ok: true, data }); }

module.exports = { AppError, CODES, fail, errorHandler, ok, mapDbError };
