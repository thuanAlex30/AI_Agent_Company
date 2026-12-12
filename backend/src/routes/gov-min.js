const express = require('express');
const { authenticate, requirePerm } = require('../common/auth');
const { ok, fail, AppError } = require('../common/errors');
const { get, all, tx } = require('../common/db');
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
async function enrichApprovals(rows) {
  const byType = {};
  const requesterIds = [...new Set(rows.map((r) => r.requester).filter((v) => v != null))];
  for (const r of rows) {
    if (r.ref_type === 'leave') continue;
    (byType[r.ref_type] = byType[r.ref_type] || new Set()).add(r.ref_id);
  }
  const refInfo = {};
  for (const [type, ids] of Object.entries(byType)) {
    const tbl = REF_CODE_TABLES[type];
    if (!tbl || !ids.size) continue;
    const list = [...ids];
    const ph = list.map(() => '?').join(',');
    const found = await all(`SELECT id, code, amount FROM ${tbl} WHERE id IN (${ph})`, list);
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
    return { ...r, ref_code: info.code || null, ref_amount: info.amount != null ? Number(info.amount) : null, requester_username: usernames[r.requester] || null };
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
    return ok(res, await enrichApprovals(rows));
  } catch (e) { return fail(res, e); }
});

router.get('/approvals', requireScoped('approvals.read'), async (req, res) => {
  try {
    const pg = parsePagination(req, 200); setPaginationHeaders(res, pg);
    const rows = await scopedList(null, req.user, 'approvals',
      paginateSql('SELECT a.* FROM approvals a ORDER BY a.id DESC', pg));
    return ok(res, await enrichApprovals(rows));
  } catch (e) { return fail(res, e); }
});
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
    if (tbl) await assertBusinessScope(null, req.user, tbl, refId);
    // P1-6: KHONG truyen `level` tu client — cap duyet LUON tinh tu
    // approval-matrix.json trong gov.requestApproval.
    // P1-14: approval + resource_dept + audit trong CUNG transaction (INV-2).
    const out = await tx(async (c) => {
      const ap = await gov.requestApproval(c, {
        ref_type: refType, ref_id: refId,
        requester: req.user.id, requester_username: req.user.username,
        note: req.body.note || null,
      });
      // [L2] Scope cua approval do gov.requestApproval tu gan theo chung tu
      // (khong ghi de bang phong ban cua nguoi de xuat).
      // REALTIME: thong bao nguoi duyet hop le trong CUNG transaction (chi khi
      // approval that su duoc tao, khong phai khi deduped).
      if (!ap.deduped) {
        const refRow = REF_TABLE[refType]
          ? await c.get(`SELECT amount FROM ${REF_TABLE[refType]} WHERE id=?`, [refId]) : null;
        await notify.onApprovalCreated(c, {
          approval: ap, refCode: req.body.ref_code || null,
          amount: refRow ? refRow.amount : null, actorUsername: req.user.username,
        });
      }
      return ap;
    });
    // Chi phat realtime SAU khi transaction da commit.
    await notify.flushOutbox();
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.post('/approvals/:id/decide', requirePerm('approvals.decide'), async (req, res) => {
  try {
    // Phase 3 (P0-4): chi quyet approval trong pham vi scope.
    await assertBusinessScope(null, req.user, 'approvals', req.params.id);
    const apBefore = await get('SELECT * FROM approvals WHERE id=?', [req.params.id]);
    const out = await gov.decideApproval(null, req.params.id, {
      decider: req.user.id, decider_username: req.user.username,
      decision: req.body.decision, note: req.body.decision_note ?? req.body.note ?? null, // [U2] ly do quyet dinh
    });
    // REALTIME: bao cho NGUOI DE XUAT biet ket qua. Ghi thong bao trong 1
    // transaction rieng (decision da commit) => khong hong du lieu nghiep vu
    // neu thong bao loi, va outbox chi duoc phat sau khi ghi xong.
    if (apBefore) {
      try {
        await tx(async (c) => notify.onApprovalDecided(c, {
          approval: apBefore, decision: req.body.decision,
          deciderUsername: req.user.username, note: req.body.decision_note ?? req.body.note ?? null,
        }));
        await notify.flushOutbox();
      } catch (notifyErr) {
        require('../common/logger').warn('thong bao quyet dinh duyet that bai', { msg: String(notifyErr.message || notifyErr).slice(0, 200) });
      }
    }
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// Phase 3: GET /audit — chi tra audit cua ban ghi TRONG phong ban minh.
router.get('/audit', requirePerm('audit.read'), async (req, res) => {
  try {
    const { table, record } = req.query;
    const pg = parsePagination(req, 200); setPaginationHeaders(res, pg);
    const { resolveScope } = require('../common/scope');
    const s = resolveScope(req.user);
    if (s.allDepts) {
      let sql = 'SELECT * FROM audit_log ORDER BY id DESC';
      let params = [];
      if (table && record) { sql = 'SELECT * FROM audit_log WHERE table_name=? AND record_id=? ORDER BY id DESC'; params = [table, record]; }
      return ok(res, await all(paginateSql(sql, pg), params));
    }
    if (s.denied || !s.depts.length) return ok(res, []);
    // Loc theo resource_dept: audit cua ban ghi thuoc phong ban trong scope.
    const ph = s.depts.map(() => '?').join(',');
    let sql = `SELECT a.* FROM audit_log a
               WHERE EXISTS (SELECT 1 FROM resource_dept d
                             WHERE d.table_name=a.table_name AND d.record_id=a.record_id
                               AND d.dept_code IN (${ph}))
               ORDER BY a.id DESC`;
    let params = [...s.depts];
    if (table && record) {
      sql = `SELECT a.* FROM audit_log a
             WHERE a.table_name=? AND a.record_id=?
               AND EXISTS (SELECT 1 FROM resource_dept d
                           WHERE d.table_name=a.table_name AND d.record_id=a.record_id
                             AND d.dept_code IN (${ph}))
             ORDER BY a.id DESC`;
      params = [table, record, ...s.depts];
    }
    return ok(res, await all(paginateSql(sql, pg), params));
  } catch (e) { return fail(res, e); }
});

router.post('/users/:id/unlock', requirePerm('users.unlock'), async (req, res) => {
  try {
    const u = await get('SELECT * FROM users WHERE id=?', [req.params.id]);
    if (!u) throw new AppError('NOT_FOUND', 'Khong tim thay user', 404);
    const { writeAudit } = require('../common/audit');
    // GOV-01: ghi du lieu + audit trong CUNG transaction.
    await tx(async (c) => {
      await c.run('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?', [req.params.id]);
      await writeAudit(c, req.user.username, 'update', 'users', req.params.id, { locked: true }, { locked: false });
    });
    return ok(res, { id: Number(req.params.id), unlocked: true });
  } catch (e) { return fail(res, e); }
});

module.exports = router;

