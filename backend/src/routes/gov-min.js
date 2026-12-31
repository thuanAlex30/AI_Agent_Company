const express = require('express');
const { authenticate, requirePerm } = require('../common/auth');
const { ok, fail, AppError } = require('../common/errors');
const { all, tx, asNumericId } = require('../common/db');
const {
  requireScoped, scopedList, assertBusinessScope,
  parsePagination, setPaginationHeaders, paginateSql,
} = require('../common/scope');
const gov = require('../modules/governance/approvals');
const notify = require('../common/notify');

const router = express.Router();
router.use(authenticate);

// Phase 3 (P0-5): GET /approvals — chi thay approval lien quan phong ban minh.
// [U2] Bo sung thong tin chung tu (ma, so tien) + nguoi de xuat de UI khong phai doan.
const REF_CODE_TABLES = {
  order: 'orders', purchase_order: 'purchase_orders', expense: 'expenses',
  contract: 'contracts', discount: 'quotes',
};
// Bo sung ma chung tu + so tien + username nguoi de xuat (dung chung cho
// /approvals va /approvals/mine — khong lap logic).
async function enrichApprovals(rows, user) {
  const byType = Object.create(null);
  const requesterIds = [...new Set(rows.map((r) => r.requester).filter((v) => v != null))];
  for (const r of rows) {
    if (r.ref_type === 'leave') continue;
    (byType[r.ref_type] = byType[r.ref_type] || new Set()).add(r.ref_id);
  }
  const refInfo = {};
  for (const [type, ids] of Object.entries(byType)) {
    const tbl = REF_CODE_TABLES[type];
    if (!Object.hasOwn(REF_CODE_TABLES, type) || !ids.size) continue;
    const list = [...ids];
    const ph = list.map(() => '?').join(',');
    const found = await scopedList(null, user, tbl, `SELECT id, code, amount FROM ${tbl} WHERE id IN (${ph})`, list);
    for (const f of found) refInfo[type + ':' + f.id] = f;
  }
  const usernames = {};
  if (requesterIds.length) {
    const ph = requesterIds.map(() => '?').join(',');
    const us = await all(`SELECT id, username FROM users WHERE id IN (${ph})`, requesterIds);
    for (const u of us) usernames[u.id] = u.username;
  }
  return rows.map((r) => {
    const info = refInfo[r.ref_type + ':' + r.ref_id] || {};
    return { ...r, ref_code: info.code || null, ref_amount: info.amount ?? null, requester_username: usernames[r.requester] || null };
  });
}

// GET /approvals/mine — hang cho CUA CHINH TOI (nguoi de xuat xem lai de xuat cua minh).
// Vi sao can: `staff` co approvals.request nhung KHONG co approvals.read (khong duoc
// xem phe duyet cua phong ban khac) => /approvals tra 403 va khoi dashboard bi an.
// Route nay cap quyen TOI THIEU: chi ban ghi requester = chinh user, khong dung scope
// phong ban (khong mo rong quyen doc).
router.get('/approvals/mine', requirePerm('approvals.request'), async (req, res) => {
  try {
    const pg = parsePagination(req, 200); setPaginationHeaders(res, pg);
    const rows = await all(
      paginateSql('SELECT a.* FROM approvals a WHERE a.requester=? ORDER BY a.id DESC', pg),
      [req.user.id]
    );
    return ok(res, await enrichApprovals(rows, req.user));
  } catch (e) { return fail(res, e); }
});

router.get('/approvals', requireScoped('approvals.read'), async (req, res) => {
  try {
    const pg = parsePagination(req, 200); setPaginationHeaders(res, pg);
    const status = String(req.query.status || 'all');
    if (!['pending','history','all'].includes(status)) throw new AppError('VALIDATION', 'Trạng thái không hợp lệ', 400);
    const where = status === 'pending' ? " WHERE a.status='pending'" : status === 'history' ? " WHERE a.status<>'pending'" : '';
    const rows = await scopedList(null, req.user, 'approvals',
      paginateSql('SELECT a.* FROM approvals a' + where + ' ORDER BY a.id DESC', pg));
    const items = await enrichApprovals(rows, req.user);
    if (req.query.summary !== '1') return ok(res, items);
    // Count steps separately from documents. A two-level contract contributes its amount once.
    const totals = await scopedList(null, req.user, 'approvals', `
      WITH docs AS (
        SELECT a.ref_type,a.ref_id,
          COUNT(CASE WHEN a.status='pending' THEN 1 END) AS waiting,
          COUNT(CASE WHEN a.status<>'pending' THEN 1 END) AS decided
        FROM approvals a WHERE TRUE GROUP BY a.ref_type,a.ref_id
      )
      SELECT COALESCE(SUM(d.waiting),0)::text AS pending, COALESCE(SUM(d.decided),0)::text AS history,
        COALESCE(SUM(CASE WHEN d.waiting>0 THEN COALESCE(o.amount,p.amount,e.amount,ct.amount,q.amount) END),0)::text AS pending_amount
      FROM docs d
      LEFT JOIN orders o ON d.ref_type='order' AND o.id=d.ref_id
      LEFT JOIN purchase_orders p ON d.ref_type='purchase_order' AND p.id=d.ref_id
      LEFT JOIN expenses e ON d.ref_type='expense' AND e.id=d.ref_id
      LEFT JOIN contracts ct ON d.ref_type='contract' AND ct.id=d.ref_id
      LEFT JOIN quotes q ON d.ref_type='discount' AND q.id=d.ref_id`);
    return ok(res, { items, totals: totals[0] || { pending: 0, history: 0, pending_amount: '0' } });
  } catch (e) { return fail(res, e); }
});
// Detail links use the same read permission, scope and row shape as each list.
for (const [table, permission] of Object.entries({
  orders: 'orders.read', shipments: 'shipments.read', tickets: 'cskh.tickets.read',
  debts: 'finance.read', approvals: 'approvals.read',
})) {
  router.get('/workspace/records/' + table + '/:id', requireScoped(permission), async (req, res) => {
    try {
      const id = asNumericId(req.params.id);
      if (id == null) throw new AppError('VALIDATION', 'Mã bản ghi không hợp lệ', 400);
      let rows = await scopedList(null, req.user, table, 'SELECT x.* FROM ' + table + ' x WHERE x.id=?', [id]);
      if (!rows.length) throw new AppError('NOT_FOUND', 'Bản ghi không còn trong phạm vi truy cập.', 404);
      if (table === 'approvals') rows = await enrichApprovals(rows, req.user);
      if (table === 'debts') rows = require('../modules/finance/service').classifyDebts(rows);
      return ok(res, rows[0]);
    } catch (e) { return fail(res, e); }
  });
}
router.post('/approvals', requirePerm('approvals.request'), async (req, res) => {
  try {
    const refType = req.body.ref_type;
    const refId = req.body.ref_id;
    // Phase 3 (P0-4): khong tao approval cho tai lieu ngoai scope.
    const REF_TABLE = {
      contract: 'contracts', purchase_order: 'purchase_orders',
      expense: 'expenses', discount: 'quotes', leave: 'employees',
      // PHASE 4 (A1): don hang can duyet truoc khi tru kho.
      order: 'orders',
    };
    const tbl = REF_TABLE[refType];
    // P1-6: KHONG truyen `level` tu client — cap duyet LUON tinh tu
    // approval-matrix.json trong gov.requestApproval.
    // P1-14: approval + resource_dept + audit trong CUNG transaction (INV-2).
    const out = await tx(async (c) => {
      if (tbl) await assertBusinessScope(c, req.user, tbl, refId);
      const ap = await gov.requestApproval(c, {
        ref_type: refType, ref_id: refId,
        requester: req.user.id, requester_username: req.user.username,
        note: req.body.note || null,
      });
      // [L2] Scope cua approval do gov.requestApproval tu gan theo chung tu
      // (khong ghi de bang phong ban cua nguoi de xuat).
      // REALTIME: thong bao nguoi duyet hop le trong CUNG transaction (chi khi
      // approval that su duoc tao, khong phai khi deduped).
      for (const step of (ap.steps || [ap]).filter(s => !s.deduped)) {
        const refRow = REF_TABLE[refType]
          ? await c.get(`SELECT amount FROM ${REF_TABLE[refType]} WHERE id=?`, [refId]) : null;
        await notify.onApprovalCreated(c, {
          approval: { ...ap, ...step, ref_type: refType, ref_id: refId }, refCode: req.body.ref_code || null,
          amount: refRow ? refRow.amount : null, actorUsername: req.user.username,
        });
      }
      return ap;
    });
    // Chi phat realtime SAU khi transaction da commit.
    await notify.flushAfterCommit();
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.post('/approvals/:id/decide', requirePerm('approvals.decide'), async (req, res) => {
  try {
    // Phase 3 (P0-4): chi quyet approval trong pham vi scope.
    const out = await gov.decideApproval(null, req.params.id, {
      scopeUser: req.user,
      decider: req.user.id,
      contract_revision: req.body.contract_revision,
      decision: req.body.decision, note: req.body.decision_note ?? req.body.note ?? null, // [U2] ly do quyet dinh
    });
    await notify.flushAfterCommit();
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// Audit snapshots can include historical PII and internal financial fields.
const auditFields = ['code','status','level','priority','payment_status','fulfillment_status','stage','dept_code'];
function auditSnapshot(raw) {
  if (!raw) return null;
  let value;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = {};
  for (const key of auditFields) {
    const field = value[key];
    if (typeof field === 'string' && /^[\p{L}\d_-]{1,80}$/u.test(field)) fields[key] = field;
    if (Number.isSafeInteger(field)) fields[key] = field;
  }
  return Object.keys(fields).length ? JSON.stringify(fields) : null;
}

function auditResponse({id, actor, action, table_name, record_id, record_key, created_at, old_json, new_json}) {
  return {id, actor, action, table_name, record_id, record_key, created_at,
    old_json:auditSnapshot(old_json), new_json:auditSnapshot(new_json)};
}

// Phase 3: GET /audit — chi tra audit cua ban ghi TRONG phong ban minh.
router.get('/audit', requirePerm('audit.read'), async (req, res) => {
  try {
    res.set('Cache-Control','private, no-store');
    const { table, record } = req.query;
    if ((table != null && (typeof table !== 'string' || !/^[a-z_]{1,63}$/.test(table))) ||
        (record != null && (!table || typeof record !== 'string' || !record.trim() || record.length > 128 ||
          (table !== 'products' && (!/^[1-9]\d*$/.test(record) || BigInt(record) > 9223372036854775807n)))))
      throw new AppError('VALIDATION','Bộ lọc nhật ký không hợp lệ.',400);
    const pg = parsePagination(req, 200); setPaginationHeaders(res, pg);
    const { resolveScope } = require('../common/scope');
    const s = resolveScope(req.user);
    if (s.allDepts) {
      let sql = 'SELECT * FROM audit_log ORDER BY id DESC';
      let params = [];
      if (table === 'products' && record) {
        sql = 'SELECT * FROM audit_log WHERE table_name=? AND (record_key=? OR (record_key IS NULL AND record_id::text=?)) ORDER BY id DESC';
        params = [table, record, record];
      } else if (table && !record) { sql = 'SELECT * FROM audit_log WHERE table_name=? ORDER BY id DESC'; params = [table]; }
      else if (table && record) { sql = 'SELECT * FROM audit_log WHERE table_name=? AND record_id=? ORDER BY id DESC'; params = [table, record]; }
      return ok(res, (await all(paginateSql(sql, pg), params)).map(auditResponse));
    }
    if (s.denied || !s.depts.length || (table === 'products' && record)) return ok(res, []);
    // Loc theo resource_dept: audit cua ban ghi thuoc phong ban trong scope.
    const ph = s.depts.map(() => '?').join(',');
    let sql = `SELECT a.* FROM audit_log a
               WHERE EXISTS (SELECT 1 FROM resource_dept d
                             WHERE d.table_name=a.table_name AND d.record_id=a.record_id
                               AND d.dept_code IN (${ph}))
               ORDER BY a.id DESC`;
    let params = [...s.depts];
    if (table && !record) {
      sql = sql.replace('WHERE EXISTS','WHERE a.table_name=? AND EXISTS');
      params.unshift(table);
    }
    if (table && record) {
      sql = `SELECT a.* FROM audit_log a
             WHERE a.table_name=? AND a.record_id=?
               AND EXISTS (SELECT 1 FROM resource_dept d
                           WHERE d.table_name=a.table_name AND d.record_id=a.record_id
                             AND d.dept_code IN (${ph}))
             ORDER BY a.id DESC`;
      params = [table, record, ...s.depts];
    }
    return ok(res, (await all(paginateSql(sql, pg), params)).map(auditResponse));
  } catch (e) { return fail(res, e); }
});

router.post('/users/:id/unlock', requirePerm('users.unlock'), async (req, res) => {
  try {
    const id = asNumericId(req.params.id);
    if (id == null) throw new AppError('VALIDATION', 'Mã tài khoản không hợp lệ', 400);
    const { writeAudit } = require('../common/audit');
    // GOV-01: ghi du lieu + audit trong CUNG transaction.
    await tx(async (c) => {
      const u = await c.lock('SELECT locked_until > clock_timestamp() AS locked,failed_attempts FROM users WHERE id=?', [id]);
      if (!u) throw new AppError('NOT_FOUND', 'Khong tim thay user', 404);
      await c.run('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?', [id]);
      await writeAudit(c, req.user.username, 'update', 'users', id, { locked: !!u.locked, failed_attempts:u.failed_attempts }, { locked: false, failed_attempts:0 });
    });
    return ok(res, { id, unlocked: true });
  } catch (e) { return fail(res, e); }
});

module.exports = router;

