// ai-p0-correctness.test.js — V17.7 P0: approval verifier, transactional outbox,
// fulfillment theo so luong/gia tri, executor identity.
//
// Chi kiem tra cac bat bien da sua (khong phai suite day du):
//   p0-1  approval pending  => outcome 'pending', KHONG BAO GIO verified/completed
//   p0-2  approval approved => released (co audit, tham quyen, released_at)
//   p0-3  approval rejected => outcome 'rejected' (terminal, khong phai release)
//   p0-4  nguoi duyet bi disable => tham quyen that bai
//   p0-5  approval task khong xac minh nham approval record cua don khac
//   p0-6  emitEvent trong transaction: insert loi => nem loi (transaction rollback)
//   p0-7  emitEvent ngoai transaction (phu tro) => best-effort, khong nem
//   p1-1  xuat kho thieu SO LUONG => stock_not_issued (khong dung COUNT(*)>0)
//   p1-2  cong no khong khop gia tri don => receivable_mismatch
//   p1-3  assignee khong con active => khong doi executor, khong side effect
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const bcrypt = require('bcryptjs');
const db = require('../src/common/db');
const { get, run, query, tx } = db;
const salesService = require('../src/modules/sales/service');
const gov = require('../src/modules/governance/approvals');
const playbook = require('../src/modules/ai/order-playbook');
const verification = require('../src/modules/ai/verification');
const orchestrator = require('../src/modules/ai/orchestrator');
const tasks = require('../src/modules/ai/tasks');
const worker = require('../src/modules/ai/worker');
const { ensureStockAll, ensureStock } = require('./helpers/stock');

const S = Date.now();
const uniq = (p) => `${p}-${S}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();

test.before(async () => {
  await ensureStockAll(['CF-SUA-01', 'BANH-01'], 9000);
});

async function cust() {
  return get("SELECT * FROM customers WHERE code='KH001'");
}

/** Don lon (>= nguong duyet 50tr) do ketoan tao => nguoi khac phai duyet. */
async function bigOrder(tag) {
  const c = await cust();
  const req = await get("SELECT * FROM users WHERE username='ketoan'");
  const o = await salesService.createOrder(null, {
    code: `P0-${tag}-${S}-${Math.random().toString(36).slice(2, 6)}`, customer_id: c.id,
    items: [{ sku: 'CF-SUA-01', qty: 2400 }], // 35k x 2400 = 84tr > 50tr
    created_by: req.id, actor: req.username, requester_username: req.username,
  });
  return get('SELECT * FROM orders WHERE id=?', [o.id]);
}

/** User duyet tam (level ceo) de khong dung chung admin cua seed. */
async function deciderUser() {
  const uname = `p0dec_${String(S).slice(-6)}_${Math.random().toString(36).slice(2, 5)}`;
  const hash = await bcrypt.hash('Passw0rd!23', 10);
  await run("INSERT INTO users(username,password_hash,role,approval_level) VALUES(?,?,'ceo','ceo')", [uname, hash]);
  return get('SELECT * FROM users WHERE username=?', [uname]);
}

async function pendingApproval(orderId) {
  return get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending' ORDER BY id DESC LIMIT 1", [orderId]);
}

// ---------------------------------------------------------------------------
// P0.1 approval verifier
// ---------------------------------------------------------------------------
test('p0-1: approval pending khong bao gio verified / completed', async () => {
  const o = await bigOrder('PEND');
  const r = await playbook.verifyOrderApproval(db, o.id);
  assert.equal(r.verified, false);
  assert.equal(r.outcome, 'pending', JSON.stringify(r.sections));

  // Duong xac minh cua worker cung phai tu choi (khong duoc completed).
  const ap = await pendingApproval(o.id);
  const t = await tasks.createTask(db, {
    objective: 'Smoke: approval pending', dept_code: 'sales',
    verification_method: 'approval.verify_decision', idempotency_key: uniq('P0-PEND'),
  });
  await tasks.addEvidence(db, t.id, { order_id: o.id, approval_id: ap.id }, { actor: 'p0test', actorType: 'human' });
  await run("UPDATE ai_tasks SET status='verification_pending' WHERE id=?", [t.id]);
  await assert.rejects(
    () => verification.buildVerification(db, t.id, {}),
    (e) => {
      assert.equal(e.status, 400);
      assert.equal(e.details?.verification?.outcome, 'pending');
      return true;
    }
  );
  const row = await get('SELECT status FROM ai_tasks WHERE id=?', [t.id]);
  assert.notEqual(row.status, 'completed');
  await run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [t.id]);
});

test('p0-2: approval approved + release that => verified voi day du bang chung', async () => {
  const o = await bigOrder('OK');
  const ap = await pendingApproval(o.id);
  assert.ok(ap, 'phai co approval pending');
  const u = await deciderUser();
  await gov.decideApproval(null, ap.id, { decider: u.id, decider_username: u.username, decision: 'approved', note: 'p0 test' });

  const after = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.ok(after.released_at, 'duyet xong phai release that (released_at)');

  const r = await playbook.verifyOrderApproval(db, o.id);
  assert.equal(r.verified, true, JSON.stringify({ reason: r.reason, sections: r.sections }));
  assert.equal(r.outcome, 'released');
  assert.equal(r.sections.decision.ok, true);
  assert.equal(r.sections.authority.ok, true);
  assert.equal(r.sections.separation.ok, true);
  assert.equal(r.sections.audit.ok, true);
  assert.equal(r.sections.release.ok, true);
  assert.equal(r.approval.ref_id, Number(o.id));
  assert.ok(r.decision_version.includes(String(ap.id)));
});

test('p0-3: approval rejected => outcome rejected, khong phai release', async () => {
  const o = await bigOrder('NO');
  const ap = await pendingApproval(o.id);
  const u = await deciderUser();
  await gov.decideApproval(null, ap.id, { decider: u.id, decider_username: u.username, decision: 'rejected', note: 'p0 reject' });

  const r = await playbook.verifyOrderApproval(db, o.id);
  assert.equal(r.verified, false);
  assert.equal(r.outcome, 'rejected');
  assert.equal(r.sections.release.ok, false);
  const after = await get('SELECT fulfillment_status, released_at FROM orders WHERE id=?', [o.id]);
  assert.equal(after.fulfillment_status, 'rejected');
  assert.equal(after.released_at, null, 'tu choi khong duoc coi la release');
});

test('p0-4: nguoi duyet bi disable => tham quyen that bai', async () => {
  const o = await bigOrder('AUTH');
  const ap = await pendingApproval(o.id);
  const u = await deciderUser();
  await gov.decideApproval(null, ap.id, { decider: u.id, decider_username: u.username, decision: 'approved' });
  assert.equal((await playbook.verifyOrderApproval(db, o.id)).sections.authority.ok, true);

  try {
    await run("UPDATE users SET account_status='disabled' WHERE id=?", [u.id]);
    const r = await playbook.verifyOrderApproval(db, o.id);
    assert.equal(r.sections.authority.ok, false);
    assert.equal(r.verified, false);
    assert.equal(r.reason, 'nguoi_duyet_khong_du_tham_quyen');
  } finally {
    await run("UPDATE users SET account_status='active' WHERE id=?", [u.id]);
  }
});

test('p0-5: task approval khong xac minh nham approval record cua don khac', async () => {
  const a = await bigOrder('REC-A');
  const b = await bigOrder('REC-B');
  const apA = await pendingApproval(a.id);
  const u = await deciderUser();
  await gov.decideApproval(null, apA.id, { decider: u.id, decider_username: u.username, decision: 'approved' });

  // Task cua don B nhung tro vao approval cua don A => phai bi tu choi.
  const r = await playbook.verifyOrderApproval(db, b.id, { approvalId: apA.id });
  assert.equal(r.verified, false);
  assert.equal(r.sections.decision.belongs_to_order, false);
  assert.equal(r.sections.decision.ok, false);
});

// ---------------------------------------------------------------------------
// P0.2 transactional outbox
// ---------------------------------------------------------------------------
test('p0-6: emitEvent trong transaction loi insert => nem loi va rollback nghiep vu', async () => {
  const marker = uniq('P0-TX');
  let rolledBack = false;
  await assert.rejects(
    () => tx(async (c) => {
      await c.run(
        'INSERT INTO ai_learnings(plan_id,task_id,outcome,actual,notes) VALUES(?,?,?,?,?)',
        [null, null, 'success', null, marker]
      );
      // conn that + insert ai_events that bai
      const wrapped = {
        run: (sql, p) => (String(sql).startsWith('INSERT INTO ai_events')
          ? Promise.reject(new Error('outbox unavailable'))
          : c.run(sql, p)),
        get: (sql, p) => c.get(sql, p),
        query: (sql, p) => c.query(sql, p),
      };
      await orchestrator.emitEvent({ event_type: 'order_created', entity_type: 'orders', entity_id: 1, conn: wrapped });
      rolledBack = true;
    }),
    /outbox unavailable/
  );
  assert.equal(rolledBack, false, 'khong duoc tiep tuc sau khi event bat buoc that bai');
  const left = await get('SELECT id FROM ai_learnings WHERE notes=?', [marker]);
  assert.equal(left, null, 'transaction phai rollback (khong con du lieu nghiep vu mo coi)');
});

test('p0-7: emitEvent ngoai transaction (phu tro) van best-effort', async () => {
  const saved = db.run;
  db.run = async () => { throw new Error('db down'); };
  try {
    const r = await orchestrator.emitEvent({ event_type: 'agent_finding', entity_type: 'ai_agents', entity_id: null });
    assert.equal(r, null, 'event phu tro that bai => null, khong nem');
  } finally {
    db.run = saved;
  }
  // Trong transaction thi KHONG duoc best-effort, ke ca khi required khong truyen.
  await assert.rejects(() => orchestrator.emitEvent({
    event_type: 'order_created', conn: { run: async () => { throw new Error('boom'); } },
  }), /boom/);
});

// ---------------------------------------------------------------------------
// P1.1 fulfillment theo so luong / gia tri
// ---------------------------------------------------------------------------
test('p1-1: xuat kho thieu so luong => stock_not_issued', async () => {
  const c = await cust();
  const o = await salesService.createOrder(null, {
    code: `P0-STK-${S}-${Math.random().toString(36).slice(2, 6)}`, customer_id: c.id,
    items: [{ sku: 'BANH-01', qty: 2 }], actor: 'p0test',
  });
  const before = await playbook.checkFulfillment(db, o.id);
  assert.equal(before.ok, true, JSON.stringify(before.gaps));
  // Them 1 dong hang => so luong XUAT KHO KY VONG tang, ledger khong doi.
  await run('INSERT INTO order_items(order_id,product_sku,qty,price,cost) SELECT ?,product_sku,1,price,cost FROM order_items WHERE order_id=? LIMIT 1', [o.id, o.id]);
  try {
    const after = await playbook.checkFulfillment(db, o.id);
    assert.equal(after.ok, false);
    assert.ok(after.gaps.includes('stock_not_issued'), JSON.stringify(after.gaps));
    assert.ok(after.stock_short.length >= 1);
    assert.ok(after.stock_short[0].actual < after.stock_short[0].expected);
  } finally {
    // order_items khong append-only: don sach de khong lam lech test khac.
    await run('DELETE FROM order_items WHERE order_id=? AND id=(SELECT MAX(id) FROM order_items WHERE order_id=?)', [o.id, o.id]);
  }
});

test('p1-2: cong no khong khop gia tri don => receivable_mismatch', async () => {
  const c = await cust();
  const o = await salesService.createOrder(null, {
    code: `P0-DEB-${S}-${Math.random().toString(36).slice(2, 6)}`, customer_id: c.id,
    items: [{ sku: 'BANH-01', qty: 1 }], actor: 'p0test',
  });
  const debt = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [o.id]);
  assert.ok(debt, 'release phai tao cong no');
  assert.equal((await playbook.checkFulfillment(db, o.id)).ok, true);
  try {
    await run('UPDATE debts SET amount = amount + 1000 WHERE id=?', [debt.id]);
    const r = await playbook.checkFulfillment(db, o.id);
    assert.equal(r.ok, false);
    assert.ok(r.gaps.includes('receivable_mismatch'), JSON.stringify(r.gaps));
  } finally {
    await run('UPDATE debts SET amount = ? WHERE id=?', [debt.amount, debt.id]);
  }
});

// ---------------------------------------------------------------------------
// P1.2 executor identity
// ---------------------------------------------------------------------------
test('p1-3: assignee khong con active => khong doi executor, khong side effect', async () => {
  const uname = `p0off_${String(S).slice(-6)}_${Math.random().toString(36).slice(2, 5)}`;
  const hash = await bcrypt.hash('Passw0rd!23', 10);
  await run("INSERT INTO users(username,password_hash,role) VALUES(?,?,'staff')", [uname, hash]);
  const u = await get('SELECT * FROM users WHERE username=?', [uname]);
  const prevExecutor = process.env.AI_EXECUTOR_USER;
  // Neu code sai, no se lay AI_EXECUTOR_USER thay the => phai phat hien.
  process.env.AI_EXECUTOR_USER = String((await get("SELECT id FROM users WHERE username='admin'")).id);
  try {
    await run("UPDATE users SET account_status='disabled' WHERE id=?", [u.id]);
    const t = await tasks.createTask(db, {
      objective: 'Smoke: inactive assignee', dept_code: 'sales', assignee_agent: 'orchestrator',
      assignee_user: u.id, idempotency_key: uniq('P0-OFF'),
      instructions: JSON.stringify({ tool: 'notification.send', args: { user_ids: [u.id], title: 'x', body: 'y' } }),
    });
    const actor = await worker.executorFor(t);
    assert.equal(actor.invalid, true, 'khong duoc tra identity khac: ' + JSON.stringify(actor));
    assert.equal(actor.id, undefined, 'khong duoc co identity thuc thi');

    const out = await worker.runTask(t);
    assert.equal(out.status, 'needs_human');
    const fb = await get('SELECT * FROM ai_fallback WHERE task_id=? ORDER BY id DESC LIMIT 1', [t.id]);
    assert.ok(fb, 'phai mo fallback cho nguoi');
    const actions = await query('SELECT id FROM ai_actions WHERE task_id=?', [t.id]);
    assert.equal(actions.length, 0, 'khong duoc thuc thi side effect');
    await run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [t.id]);
    await run('DELETE FROM ai_fallback WHERE task_id=?', [t.id]);
  } finally {
    if (prevExecutor === undefined) delete process.env.AI_EXECUTOR_USER; else process.env.AI_EXECUTOR_USER = prevExecutor;
    await run("UPDATE users SET account_status='active' WHERE id=?", [u.id]);
  }
});
