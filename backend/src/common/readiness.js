function createDatabaseReady(getPool, logError) {
  // One pending probe even with a saturated pool. The HTTP deadline also
  // includes time waiting for a connection, before pg's query timer starts.
  let databaseProbe;
  async function probeDatabase() {
    const pool = getPool();
    const check = text => pool.query({ text, query_timeout: 1800 });
    const checks = { db: false, schema: false };
    try {
      const { rows: [schema] } = await check(`SELECT to_regprocedure('bizops_workspace_changed()') IS NOT NULL AS events,
        to_regclass('bank_payment_allocations') IS NOT NULL AS ledger,
        to_regclass('scheduler_runs') IS NOT NULL AS jobs`);
      checks.db = true;
      await check('SELECT c.attempt_key, s.attempt_key, a.record_key, m.order_id, d.payable_key, d.payable_request, p.receipt_key, p.receipt_request, r.session_family, u.session_family FROM checkout_closed_attempts c, service_requests s, audit_log a, stock_moves m, debts d, purchase_orders p, refresh_tokens r, customer_sessions u LIMIT 0');
      checks.schema = !!(schema?.events && schema?.ledger && schema?.jobs);
    } catch (e) {
      logError('readiness db fail', { code: e.code || 'DB_UNAVAILABLE' });
    }
    return checks;
  }
  async function databaseReady() {
    databaseProbe ??= probeDatabase().finally(() => { databaseProbe = null; });
    let timer;
    try {
      return await Promise.race([databaseProbe, new Promise(resolve => {
        timer = setTimeout(() => resolve({ db:false, schema:false }), 2500);
      })]);
    } finally { clearTimeout(timer); }
  }
  return databaseReady;
}

module.exports = { createDatabaseReady };
