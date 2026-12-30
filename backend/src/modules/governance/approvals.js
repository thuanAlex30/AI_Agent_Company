const { AppError } = require('../../common/errors');
const fs = require('fs');
const path = require('path');
const { writeAudit } = require('../../common/audit');
const { insertedId, nowISO, norm } = require('../../common/db');

let matrixCache = null;
function loadMatrix() {
  if (!matrixCache) {
    // approvals.js nam o src/modules/governance -> ROOT cach 3 cap
    matrixCache = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'docs/contract/approval-matrix.json'), 'utf8'));
  }
  return matrixCache;
}

// P1-6 / INV-6: nguong duyet LUON doc tu approval-matrix.json (1 nguon suy nhat).
// `expense_po` cho chi phi/PO; `contract` cho hop dong.
function routingFor(refType) {
  const m = loadMatrix();
  const r = m.amount_routing || {};
  if (refType === 'contract' && Array.isArray(r.contract)) return r.contract;
  // PHASE 4 (A1): don hang co nguong duyet rieng trong approval-matrix.json.
  if (refType === 'order' && Array.isArray(r.order)) return r.order;
  if (Array.isArray(r.expense_po)) return r.expense_po;
  return [];
}

function levelForAmount(amount, refType = 'expense_po') {
  const rules = routingFor(refType);
  for (const r of rules) {
    if (r.lt != null && Number(amount) < r.lt) return r.level;
    if (r.gte != null && Number(amount) >= r.gte) return r.level;
  }
  return 'ceo';
}

/**
 * [L2] Co can duyet khong? = cap tinh ra CAO HON cap thap nhat trong matrix.
 * Dung chung cho ERP (sales/service.js) va storefront (public/orders.js) de
 * nguong duyet chi co MOT nguon (approval-matrix.json).
 */
function needsApproval(amount, refType = 'expense_po') {
  const rules = routingFor(refType);
  if (!rules.length) return true; // khong ro nguong => fail-closed (van duyet)
  const lowest = rules[0].level;
  return levelForAmount(amount, refType) !== lowest;
}

/**
 * INV-6: nguong duyet HOP DONG lay TU approval-matrix.json (khong hardcode).
 * Doc `amount_routing.contract` neu co; fallback `expense_po`.
 */
function levelForContract(amount) {
  return levelForAmount(amount, 'contract');
}

/**
 * INV-6: cap duyet BO SUNG (ngoai cap chinh) cho 1 loai chung tu.
 *
 * Nguon: `amount_routing.contract_extra_legal` trong approval-matrix.json:
 *   { "add": "legal", "if": "amount>=50000000 OR note ~ rui ro|phap ly|kien" }
 *
 * Cap chinh (ceo/manager) va cap bo sung (legal) la 2 approval RIENG BIET —
 * contract chi `signed` khi ca 2 deu approved (xem propagateApproval).
 * Client duoc phep yeu cau cap bo sung (neu dung dieu kien) nhan KHONG duoc
 * yeu cau cap chinh KHAC nguong da tinh.
 */
function extraLevelsFor(refType, amount, note) {
  const m = loadMatrix();
  const r = m.amount_routing || {};
  const rule = r.contract_extra_legal;
  if (!rule || !rule.add) return [];
  if (refType !== 'contract') return [];
  if (!contractExtraLegalApplies(amount, note, rule)) return [];
  return [rule.add];
}

/** Dieu kien `if` cua `contract_extra_legal`: amount>=X OR note ~ regex. */
function contractExtraLegalApplies(amount, note, rule) {
  const cond = String(rule.if || '');
  const amtMatch = cond.match(/amount\s*>=\s*(\d+)/);
  if (amtMatch && Number(amount) >= Number(amtMatch[1])) return true;
  const reMatch = cond.match(/note\s*~\s*(.+)$/);
  if (reMatch) {
    const src = reMatch[1].trim();
    try {
      const re = new RegExp(src, 'i');
      if (re.test(String(note || '')) || re.test(norm(note || ''))) return true;
    } catch { /* regex khong hop le -> bo qua */ }
  }
  return false;
}

/**
 * P1-6: hop dong can duyet legal theo `amount_routing.contract_extra_legal`
 * trong approval-matrix.json (khong hardcode nguong).
 * `note` phai la NOTE THUC (khong phai ma chung tu).
 */
function needsLegal(refType, amount, note) {
  return extraLevelsFor(refType, amount, note).includes('legal');
}

// title -> level nguoi nay co the duyet (covers)
function userLevel(employeeTitle, role) {
  const t = String(employeeTitle || '').toLowerCase();
  const r = String(role || '').toLowerCase();
  if (r === 'owner' || t.includes('owner')) return 'board';
  if (r === 'ceo' || t.includes('ceo')) return 'ceo';
      if (r === 'cfo' || t.includes('cfo')) return 'cfo';
  if (r === 'director' || t.includes('director') || t.includes('giam doc')) return 'director';
  if (r === 'manager' || t.includes('manager')) return 'manager';
  if (r === 'leader' || t.includes('leader') || t.includes('truong')) return 'leader';
  if (r === 'legal') return 'legal';
  return null;
}

function canDecide(deciderLevel, requiredLevel) {
  if (requiredLevel === 'legal') return deciderLevel === 'legal';
  const covers = (loadMatrix().levels[deciderLevel] || {}).covers || [];
  return covers.includes(requiredLevel);
}

/**
 * F-03 (V17.957) · SoD policy theo LOAI CHUNG TU (khong hardcode 1 rule cho tat ca).
 *
 * Nguon: `separation_of_duties` trong approval-matrix.json:
 *   { "default": { "document_level": true, "audit_denied": true }, "leave": { "document_level": false } }
 *
 * `document_level: true` = nguoi da de xuat BAT KY buoc duyet nao cua chung tu
 * khong duoc duyet BAT KY buoc nao khac cua cung chung tu do (chan duyet cheo).
 * Quy tac "khong tu duyet chinh dong cua minh" luon ap dung, khong the tat.
 */
function sodPolicyFor(refType) {
  const m = loadMatrix();
  const cfg = (m && m.separation_of_duties) || {};
  const p = { ...(cfg.default || {}), ...(cfg[String(refType)] || {}) };
  return {
    document_level: p.document_level !== false,
    audit_denied: p.audit_denied !== false,
  };
}

function assertApprovable(refType, row) {
  if (['cancelled', 'rejected', 'received', 'done'].includes(row.status) ||
      (refType === 'contract' && ['signed', 'terminated'].includes(row.status)) ||
      (refType === 'order' && row.fulfillment_status !== 'pending_approval')) {
    throw new AppError('CONFLICT', 'Chung tu khong con cho duyet', 409);
  }
}

// P1-6: KHONG tin `level` tu client - LUON tinh tu approval-matrix.json.
// Client gui `level` khac cap that => 400 (khong throw 500).
async function requestApproval(conn, input) {
  const db = require('../../common/db');
  if (!conn) return db.tx((c) => requestApproval(c, input));
  const c = conn;
  const { ref_type, ref_id, requester, requester_username = null, level = null, note = null } = input;
  // PHASE 4 (A1): them 'order' (don hang can duyet truoc khi tru kho).
  if (!['contract', 'purchase_order', 'expense', 'leave', 'discount', 'order'].includes(ref_type)) {
    throw new AppError('VALIDATION', 'ref_type khong hop le', 400);
  }
  // P1-6: chi ref_type co bang tien moi tu dong xep cap duoc.
  const tbl = ref_type === 'expense' ? 'expenses'
    : ref_type === 'purchase_order' ? 'purchase_orders'
      : ref_type === 'contract' ? 'contracts'
        : ref_type === 'order' ? 'orders'
          : ref_type === 'discount' ? 'quotes' : null;
  if (!tbl) throw new AppError('VALIDATION', `ref_type ${ref_type} chua ho tro tu dong xep cap`, 400);
  // F-03: khoa chung tu truoc khi doc/tao approval cua no (cung thu tu khoa voi
  // decideApproval) => 2 yeu cau dong thoi khong tao duoc 2 approval trung.
  const row = (await lockDocument(c, ref_type, ref_id)) || await c.get(`SELECT * FROM ${tbl} WHERE id=?`, [ref_id]);
  if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay chung tu', 404);
  assertApprovable(ref_type, row);
  if (ref_type === 'contract') return requestContractApproval(c, row, input);
  // F-03: nguoi de xuat khong duoc de xuat buoc ma chinh ho (hoac dong nghiep cung
  // chung tu) se phai duyet — chi ghi nhan o day, chan o decideApproval.

  // P1-6 / INV-6: cap duyet LUON tu approval-matrix.json — KHONG tin client.
  const amount = Number(row.amount || 0);
  const lv = levelForAmount(amount, ref_type);

  if (level && level !== lv) {
    throw new AppError('VALIDATION', `Cap duyet bat buoc cho ${ref_type} la '${lv}', khong cho ep cap '${level}'`, 400);
  }
  if (lv === 'director/cfo') throw new AppError('VALIDATION', 'Level director/cfo gop bi cam (dung cfo)', 400);
  const finalLevel = lv;
  // PHASE 4 (A1): 1 don chi can 1 yeu cau duyet dang mo (idempotent khi retry).
  // Chi dedupe khi CUNG nguoi yeu cau + cung cap (khong lay approval cua nguoi khac
  // => giu dung quy tac "requester khong duoc tu duyet").
  // KHONG dung "? IS NULL" (PG khong suy duoc kieu tham so) => 2 bien the SQL.
  const dup = requester == null
    ? await c.get(
      "SELECT * FROM approvals WHERE ref_type=? AND ref_id=? AND level=? AND status='pending' AND requester IS NULL ORDER BY id DESC LIMIT 1",
      [ref_type, ref_id, finalLevel]
    )
    : await c.get(
      "SELECT * FROM approvals WHERE ref_type=? AND ref_id=? AND level=? AND status='pending' AND requester=? ORDER BY id DESC LIMIT 1",
      [ref_type, ref_id, finalLevel, requester]
    );
  if (dup) return { id: dup.id, level: dup.level, deduped: true };
  const r = await c.run(
    'INSERT INTO approvals(ref_type,ref_id,requester,level,status,note) VALUES(?,?,?,?,?,?)',
    [ref_type, ref_id, requester, finalLevel, 'pending', note]
  );
  const id = insertedId(r, 'approvals');
  // [L2] Gan scope cho approval NGAY TAI DAY (cung transaction), lay theo chung tu.
  // Truoc day chi route gov-min gan, nen approval tao tu sales/storefront khong
  // co dong resource_dept => nguoi duyet hop le bi 403 (fail-closed).
  await assignApprovalScope(c, id, tbl, ref_id);
  await writeAudit(c, String(requester_username || requester || 'system'), 'create', 'approvals', id, null, { ref_type, ref_id, level: finalLevel, note });
  return { id, level: finalLevel };
}

// A resubmission may add review requirements. Removing a risk note cannot
// cancel legal review. Decisions on a superseded revision never sign a new one.
function requiredContractLevels(contract, rows, note) {
  const amount = Number(contract.amount);
  const legal = needsLegal('contract', amount, note) || rows.some((row) =>
    row.level === 'legal' || row.required_levels?.includes('legal') || needsLegal('contract', amount, row.note));
  return [levelForContract(amount), ...(legal ? ['legal'] : [])];
}

async function requestContractApproval(c, contract, { requester, requester_username, level, note }) {
  const rows = await lockDocumentApprovals(c, 'contract', contract.id);
  const latest = rows.at(-1);
  const current = rows.filter((row) => row.contract_revision === latest.contract_revision);
  const nextNote = note == null ? latest?.note ?? null : String(note).trim() || null;
  const required = requiredContractLevels(contract, current, nextNote);
  const target = level || required[0];
  if (!required.includes(target)) throw new AppError('VALIDATION', 'Cấp duyệt không hợp lệ cho hợp đồng.', 400);
  const changed = !latest || nextNote !== latest.note || !current.some((row) => row.level === required[0]) ||
    current.some((row) => !row.required_levels?.length);
  const revision = Number(latest?.contract_revision || 0) + (changed ? 1 : 0);
  const actor = String(requester_username || requester || 'system');
  if (changed) {
    for (const row of current.filter((r) => r.status === 'pending')) {
      await c.run("UPDATE approvals SET status='rejected', decided_at=?, decision_note=? WHERE id=? AND status='pending'",
        [nowISO(), 'Đã thay thế bằng lần trình duyệt mới', row.id]);
      await writeAudit(c, actor, 'update', 'approvals', row.id, { status: 'pending' }, { status: 'rejected', superseded_by_revision: revision });
    }
  }
  const steps = [];
  for (const step of required) {
    const existing = !changed && current.find((row) => row.level === step &&
      ['pending','approved'].includes(row.status) && (step !== target || Number(row.requester) === Number(requester)));
    if (existing) {
      steps.push({ id: existing.id, level: step, deduped: true });
      continue;
    }
    const r = await c.run(`INSERT INTO approvals(ref_type,ref_id,requester,level,status,note,contract_revision,required_levels)
      VALUES('contract',?,?,?,'pending',?,?,?)`, [contract.id, requester, step, nextNote, revision, required]);
    const id = insertedId(r, 'approvals');
    await assignApprovalScope(c, id, 'contracts', contract.id);
    await writeAudit(c, actor, 'create', 'approvals', id, null, {
      ref_type: 'contract', ref_id: contract.id, level: step, note: nextNote, contract_revision: revision, required_levels: required,
    });
    steps.push({ id, level: step });
  }
  if (contract.status === 'draft') await c.run("UPDATE contracts SET status='pending_approval' WHERE id=?", [contract.id]);
  if (contract.status === 'draft' || steps.some((step) => !step.deduped)) {
    await writeAudit(c, actor, 'update', 'contracts', contract.id, { status: contract.status },
      { status: 'pending_approval', contract_revision: revision, required_levels: required });
  }
  return { ...steps.find((step) => step.level === target), contract_revision: revision, required_levels: required, steps };
}

/**
 * [L2] Suy ra phong ban cho approval tu chinh chung tu duoc duyet:
 *   1. resource_dept cua chung tu (orders/contracts/...) neu da gan;
 *   2. cot dept_code that cua chung tu (neu bang co);
 *   3. fallback theo DEPT_RULES cua bang chung tu, cuoi cung 'ceo'.
 * Khong ghi de neu approval da co dong.
 */
async function assignApprovalScope(c, approvalId, refTable, refId) {
  const { setBusinessScope } = require('../../common/scope');
  const had = await c.get('SELECT 1 AS x FROM resource_dept WHERE table_name=? AND record_id=?', ['approvals', approvalId]);
  if (had) return;
  let dept = null;
  if (refTable && refId) {
    const rd = await c.get('SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?', [refTable, refId]);
    if (rd && rd.dept_code) dept = rd.dept_code;
    if (!dept) {
      const row = await c.get(`SELECT * FROM ${refTable} WHERE id=?`, [refId]);
      if (row && row.dept_code) dept = row.dept_code;
      if (!dept && row) {
        const { resolveResourceDept } = require('../../common/scope');
        dept = await resolveResourceDept(c, refTable, {
          ownerEmployeeId: row.employee_id || row.owner_employee_id || null,
          customerId: row.customer_id || null,
          orderId: refTable === 'orders' ? row.id : (row.order_id || null),
        });
      }
    }
  }
  await setBusinessScope(c, 'approvals', approvalId, dept || 'ceo');
}
    
/**
 * P1-7: khoa dong + chong double-decide.
 *   - `c.lock(...)` => SELECT ... FOR UPDATE tren PG.
 *   - `UPDATE ... WHERE id=? AND status='pending'` => chi 1 request ghi duoc.
 *   - `decided_at` dung `nowISO()` (chuuan hoa INV-5) thay vi CURRENT_TIMESTAMP.
 */
const ESCALATE_TO_TABLE = {
  contract: 'contracts', purchase_order: 'purchase_orders', expense: 'expenses',
  order: 'orders', discount: 'quotes', leave: null,
};

/**
 * F-03: khoa CHUNG TU goc truoc khi doc/ghi approvals cua no.
 *
 * Thu tu khoa thong nhat (chung tu -> approvals) o ca requestApproval va
 * decideApproval => khong sinh deadlock, va khong co approval chen vao giua
 * luc dang kiem tra SoD (chong phantom insert).
 */
async function lockDocument(c, refType, refId) {
  const tbl = ESCALATE_TO_TABLE[refType];
  if (!tbl || refId == null) return null;
  if (typeof c.lock !== 'function') return c.get(`SELECT * FROM ${tbl} WHERE id=?`, [refId]);
  return c.lock(`SELECT * FROM ${tbl} WHERE id=?`, [refId]);
}

/** F-03: tat ca approval (moi trang thai) cua 1 chung tu, khoa theo thu tu id. */
async function lockDocumentApprovals(c, refType, refId) {
  const sql = 'SELECT * FROM approvals WHERE ref_type=? AND ref_id=? ORDER BY id';
  if (typeof c.lock === 'function') return c.query(`${sql} FOR UPDATE`, [refType, refId]);
  return c.query(sql, [refType, refId]);
}

async function auditDenial(id, actor, detail) {
  const logger = require('../../common/logger');
  try {
    await require('../../common/db').tx(c => writeAudit(c, actor, 'deny', 'approvals', id, null,
      { ...detail, outcome:'denied', requestId:logger.currentRequestId() }));
  } catch (error) {
    logger.error('approval denial audit failed', { approvalId:id, code:error.code });
    throw new AppError('AUDIT_UNAVAILABLE','Không thể ghi nhận quyết định bị từ chối.',503);
  }
}

async function decideApproval(conn, approvalId, { decider, decision, note = null, contract_revision, scopeUser }) {
  const db = require('../../common/db');
  // PHASE 4 (A12): ton trong `conn` cua caller (khong mo tx moi khi da o trong tx).
  // Truoc day luon `db.tx(...)` => neu caller da co tx thi tao transaction long nhau
  // (SQLite khong ho tro) hoac ghi ngoai tx cua caller.
  let denial;
  const decide = async (tc, decUser) => {
    if (scopeUser) {
      if (String(scopeUser.id) !== String(decider)) throw new AppError('FORBIDDEN','Sai người duyệt',403);
      await require('../../common/scope').assertBusinessScope(tc,scopeUser,'approvals',approvalId);
    }
    const ap0 = await tc.get('SELECT * FROM approvals WHERE id=?', [approvalId]);
    if (!ap0) throw new AppError('NOT_FOUND', 'Khong tim thay approval', 404);
    // Signing a contract may lock its pending orders. Take that same order of
    // locks here, then verify the link against the locked order before writing.
    const approvingOrder = ap0.ref_type === 'order' && decision === 'approved';
    const contract = approvingOrder ? await tc.get(
      'SELECT ct.id, ct.customer_id, ct.status FROM contracts ct JOIN orders o ON o.contract_id=ct.id WHERE o.id=? FOR UPDATE OF ct',
      [ap0.ref_id]
    ) : null;
    // F-03: khoa chung tu goc TRUOC khi kiem tra SoD (cung thu tu voi requestApproval),
    // roi khoa toan bo approval cua chung tu: khong approval nao chen vao giua
    // luc kiem tra va luc ghi.
    const document = await lockDocument(tc, ap0.ref_type, ap0.ref_id);
    if (ESCALATE_TO_TABLE[ap0.ref_type] && !document) throw new AppError('NOT_FOUND', 'Khong tim thay chung tu', 404);
    const docApprovals = await lockDocumentApprovals(tc, ap0.ref_type, ap0.ref_id);
    const ap = docApprovals.find((x) => String(x.id) === String(ap0.id));
    if (!ap) throw new AppError('CONFLICT', 'Approval da thay doi', 409);

    // Compare the revision shown in the decision dialog and the current
    // submission under the same document and approval locks.
    if (ap.ref_type === 'contract' && (ap.contract_revision !== docApprovals.at(-1).contract_revision ||
        (contract_revision !== undefined && contract_revision !== ap.contract_revision))) {
      throw new AppError('CONFLICT', 'Yêu cầu đã được thay thế bằng lần trình duyệt mới.', 409);
    }
    if (ap.status !== 'pending') throw new AppError('VALIDATION', 'Phiếu đã được xử lý.', 400);
    if (!['approved', 'rejected'].includes(decision)) throw new AppError('VALIDATION', 'decision phai approved/rejected', 400);

    if (document) assertApprovable(ap.ref_type, document);
    // INV-04: khong tu duyet chinh dong cua minh (khong the tat, ke ca CEO).
    if (ap.requester != null && String(ap.requester) === String(decUser.id)) {
      denial = { ap, detail: { rule: 'self_approval', decider } };
      throw new AppError('FORBIDDEN', 'Requester khong duoc tu duyet (ke ca CEO)', 403);
    }

    // INV-04: SoD o CAP CHUNG TU. Nguoi da de xuat BAT KY buoc duyet nao cua
    // chung tu nay khong duoc duyet BAT KY buoc nao khac. Truoc day chi so
    // requester voi approval dang duyet => A de xuat buoc 1, B de xuat buoc 2,
    // roi A duyet buoc 2 va B duyet buoc 1 deu lot.
    const sod = sodPolicyFor(ap.ref_type);
    if (sod.document_level) {
      const priorRequesters = [...new Set(docApprovals
        .filter((x) => x.requester != null && String(x.requester) !== String(decUser.id))
        .map((x) => x.requester))];
      const conflicted = docApprovals.find((x) => x.requester != null && String(x.requester) === String(decUser.id));
      if (conflicted) {
        denial = { ap, detail: {
          rule: 'document_level_sod', decider, requested_step: conflicted.level,
          requested_approval: conflicted.id, deciding_approval: ap.id,
          other_requesters: priorRequesters,
        } };
        throw new AppError('FORBIDDEN',
          `SoD: ban da de xuat buoc '${conflicted.level}' cua chung tu ${ap.ref_type}#${ap.ref_id} nen khong duoc duyet buoc '${ap.level}'`, 403);
      }
    }

    // PHASE 4 (A12): cap duyet lay tu COT users.approval_level do admin cap,
    // KHONG suy tu chuoi employees.title (de bi sua title => leo quyen).
    const dl = String(decUser.approval_level || '').trim() || userLevel(null, decUser.role);
    if (!dl) throw new AppError('FORBIDDEN', `Vai ${decUser.role} khong co quyen duyet`, 403);
    if (!canDecide(dl, ap.level)) {
      throw new AppError('FORBIDDEN', `Level ${dl} khong duoc duyet buoc ${ap.level}`, 403);
    }
    if (approvingOrder) require('../sales/service').assertOrderContract(document, contract);
    // P1-7: conditional update — chi 1 request duoc quyet.
    // PHASE 4 (A12): ghi `decision_note`, KHONG ghi de `note` (ly do de xuat)
    // — note cu quyet dinh legal/nguong khi duyet tiep.
    const up = await tc.run(
      "UPDATE approvals SET status=?, decided_by=?, decided_at=?, decision_note=? WHERE id=? AND status='pending'",
      [decision, decider, nowISO(), note, approvalId]
    );
    if (Number(up?.changes || 0) !== 1) {
      throw new AppError('CONFLICT', 'Approval vua bi quyet boi giao dich khac', 409);
    }
    await writeAudit(tc, decUser.username, 'update', 'approvals', approvalId, { status: 'pending' }, { status: decision });

    // day trang thai chung tu khi dieu kien (CUNG transaction).
    await propagateApproval(tc, ap, decision, decUser.username);
    await require('../../common/notify').onApprovalDecided(tc, {
      approval: ap, decision, deciderUsername: decUser.username, note,
    });
    return { id: approvalId, status: decision };
  };
  const runIn = async tc => {
    const user = await tc.get('SELECT id,username,role,approval_level,account_status FROM users WHERE id=?', [scopeUser?.id ?? decider]);
    if (!user) throw new AppError('NOT_FOUND', 'Khong tim thay nguoi duyet', 404);
    try {
      if (user.account_status !== 'active') throw new AppError('FORBIDDEN','Tài khoản không hoạt động.',403);
      return await decide(tc,user);
    } catch (err) {
      if ([400,403,409].includes(err.status) && /^[1-9]\d{0,18}$/.test(String(approvalId))) {
        const detail = denial?.detail || { rule:err.status === 403 ? 'access_denied' : 'invalid_transition', decider:user.id };
        tc.afterRelease(() => auditDenial(approvalId,user.username,detail));
      }
      throw err;
    }
  };
  return conn && typeof conn.run === 'function' ? runIn(conn) : db.tx(runIn);
}

async function propagateApproval(c, ap, decision, actor) {
  const orderEvents = require('../../common/order-events');
  const emitOrder = async (orderId, event, extra = null) => {
    const row = await c.get('SELECT * FROM orders WHERE id=?', [Number(orderId)]);
    if (row) await orderEvents.emitOrderEvent(c, row, event, extra, { source: row.source || 'erp' });
  };
  if (decision !== 'approved') {
    // rejected -> danh dau chung tu rejected/cancelled nhe
    if (ap.ref_type === 'contract') {
      await c.run("UPDATE contracts SET status='rejected' WHERE id=?", [ap.ref_id]);
      const closed = await c.query(`UPDATE approvals SET status='rejected', decided_at=?, decision_note=?
        WHERE ref_type='contract' AND ref_id=? AND status='pending' RETURNING id`, [nowISO(), 'Hợp đồng bị từ chối', ap.ref_id]);
      for (const row of closed) await writeAudit(c, actor, 'update', 'approvals', row.id, { status: 'pending' }, { status: 'rejected', rejected_by_step: ap.id });
      await writeAudit(c, actor, 'update', 'contracts', ap.ref_id, null, { status: 'rejected' });
    }
    if (ap.ref_type === 'purchase_order') await c.run("UPDATE purchase_orders SET status='rejected' WHERE id=?", [ap.ref_id]);
    // PHASE 4 (A1): tu choi don => rejected + hoan tac toan bo + tien vao hang doi hoan.
    if (ap.ref_type === 'order') {
      const salesService = require('../sales/service');
      await salesService.rejectOrder(c, ap.ref_id, actor);
    }
    // OUTBOX: bao AI biet don bi tu choi (cung transaction voi nghiep vu).
    if (ap.ref_type === 'order') await emitOrder(ap.ref_id, orderEvents.EVENTS.REJECTED, { decided_by: actor || null });
    return;
  }
  // PHASE 4 (A1): duyet don => release (tru kho + van don + cong no + phan bo tien).
  if (ap.ref_type === 'order') {
    const salesService = require('../sales/service');
    const o = typeof c.lock === 'function'
      ? (await c.lock('SELECT * FROM orders WHERE id=?', [ap.ref_id]))
      : await c.get('SELECT * FROM orders WHERE id=?', [ap.ref_id]);
    if (!o) return;
    if (String(o.fulfillment_status) === 'pending_approval') {
      const up = await c.run(
        "UPDATE orders SET fulfillment_status='approved', status=? WHERE id=? AND fulfillment_status='pending_approval'",
        [require('../sales/service').deriveLegacyStatus('approved', o.payment_status), ap.ref_id]
      );
      if (Number(up?.changes || 0) === 1) {
        await writeAudit(c, actor, 'update', 'orders', ap.ref_id, { fulfillment_status: 'pending_approval' }, { fulfillment_status: 'approved' });
      }
    }
    await salesService.releaseOrder(c, ap.ref_id, actor);
    // OUTBOX: don da duyet VA da release (tru kho/van don/cong no) trong cung tx.
    // Playbook order_approved se xac minh lai ba viec nay tu DB.
    await emitOrder(ap.ref_id, orderEvents.EVENTS.APPROVED, { decided_by: actor || null });
    return;
  }
  if (ap.ref_type === 'contract') {
    // P1-9: khoa dong hop dong truoc khi cap nhat trang thai.
    const ct = typeof c.lock === 'function'
      ? (await c.lock('SELECT * FROM contracts WHERE id=?', [ap.ref_id]))
      : await c.get('SELECT * FROM contracts WHERE id=?', [ap.ref_id]);
    if (!ct) return;
    const rows = await c.query("SELECT * FROM approvals WHERE ref_type='contract' AND ref_id=? AND contract_revision=?", [ap.ref_id, ap.contract_revision]);
    const required = new Set([...requiredContractLevels(ct, rows), ...rows.flatMap((r) => r.required_levels || [])]);
    if (rows.every((r) => r.status === 'approved') &&
        [...required].every((level) => rows.some((r) => canDecide(r.level, level))) && ct.status !== 'signed') {
      // P1-6: set signed_date khi chuyen sang 'signed'.
      await c.run("UPDATE contracts SET status='signed', signed_date=? WHERE id=?", [nowISO().slice(0, 10), ap.ref_id]);
      await writeAudit(c, actor, 'update', 'contracts', ap.ref_id, { status: ct.status }, { status: 'signed' });
      // [L9] KHONG UPDATE truc tiep orders.status (cot dan xuat). Don gan hop dong
      // nam o pending_approval cho toi khi hop dong signed (approval-matrix gate);
      // sau khi signed, don van phai qua approval CUA CHINH NO (state machine
      // pending_approval -> approved). => bao dam co yeu cau duyet dang mo.
      const pendingOrders = await c.query(
        "SELECT * FROM orders WHERE contract_id=? AND fulfillment_status='pending_approval'", [ap.ref_id]
      );
      for (const po of pendingOrders) {
        const open = await c.get(
          "SELECT id FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending' LIMIT 1", [po.id]
        );
        if (!open) {
          await requestApproval(c, {
            ref_type: 'order', ref_id: po.id, requester: null, requester_username: actor,
            note: `Don ${po.code} cho duyet sau khi hop dong signed`,
          });
        }
      }
    } else if (ct.status === 'draft' || ct.status === 'pending_approval') {
      await c.run("UPDATE contracts SET status='pending_approval' WHERE id=?", [ap.ref_id]);
    }
  }
  if (ap.ref_type === 'purchase_order') {
    const po = typeof c.lock === 'function'
      ? (await c.lock('SELECT * FROM purchase_orders WHERE id=?', [ap.ref_id]))
      : await c.get('SELECT * FROM purchase_orders WHERE id=?', [ap.ref_id]);
    if (po && (po.status === 'draft' || po.status === 'pending_approval')) {
      await c.run("UPDATE purchase_orders SET status='approved' WHERE id=?", [ap.ref_id]);
      await writeAudit(c, actor, 'update', 'purchase_orders', ap.ref_id, { status: po.status }, { status: 'approved' });
    }
  }
  // expense: khong doi status (payments tu check approval)
}
   
module.exports = {
  requestApproval, decideApproval, levelForAmount, levelForContract, needsLegal, needsApproval,
  userLevel, canDecide, routingFor, extraLevelsFor, assignApprovalScope, sodPolicyFor,
};
