const { migrationFiles, fileVersion } = require('../db/migration-files');
const required = migrationFiles().map(fileVersion);

function createDatabaseReady(getPool, logError) {
  // One pending probe even with a saturated pool. The HTTP deadline also
  // includes time waiting for a connection, before pg's query timer starts.
  let databaseProbe;
  async function probeDatabase(owner) {
    const pool = getPool();
    const checks = { db: false, schema: false };
    let client;
    const onError = () => { owner.failed = true; };
    try {
      client = await pool.connect();
      if (owner.expired) return checks;
      owner.client = client;
      client.on('error', onError);
      const check = (text, values) => client.query({ text, values, query_timeout: 1800 });
      const { rows: [schema] } = await check(`SELECT to_regprocedure('bizops_workspace_changed()') IS NOT NULL AS events,
        to_regclass('bank_payment_allocations') IS NOT NULL AS ledger,
        to_regclass('scheduler_runs') IS NOT NULL AS jobs,
        NOT EXISTS (SELECT unnest($1::text[]) EXCEPT SELECT version FROM schema_migrations) AS migrated,
        (SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
          AND NOT has_schema_privilege('public','CREATE')
          AND NOT has_table_privilege('payments','TRUNCATE')
          AND has_table_privilege('payments','INSERT')
          AND has_table_privilege('notification_outbox','UPDATE')
          AND NOT has_table_privilege('notification_outbox','DELETE')
          FROM pg_roles WHERE rolname=current_user) AS runtime_role`, [required]);
      if (owner.expired) return checks;
      checks.db = true;
      await check(`SELECT c.attempt_key, s.attempt_key, a.record_key, m.order_id, d.payable_key, d.payable_request, p.receipt_key, p.receipt_request, r.session_family, u.session_family,
        (SELECT operation_key FROM finance_operations LIMIT 0), (SELECT receipt_key FROM purchase_receipts LIMIT 0),
        (SELECT received_qty FROM purchase_order_quantities LIMIT 0), (SELECT embedding_space FROM kb_chunks LIMIT 0)
        FROM checkout_closed_attempts c, service_requests s, audit_log a, stock_moves m, debts d, purchase_orders p, refresh_tokens r, customer_sessions u LIMIT 0`);
      checks.schema = !!(schema?.events && schema?.ledger && schema?.jobs && schema?.migrated &&
        (process.env.NODE_ENV !== 'production' || schema.runtime_role === true));
    } catch (e) {
      owner.failed = true;
      if (['42P01','42703','42883'].includes(e.code)) checks.db = true;
      logError('readiness db fail', { code: e.code || 'DB_UNAVAILABLE' });
    } finally {
      client?.removeListener('error', onError);
      if (client && !owner.released) client.release(!!owner.failed);
    }
    return owner.failed ? { ...checks, schema:false } : checks;
  }
  async function databaseReady() {
    if (!databaseProbe) {
      const owner = {};
      const deadline = new Promise(resolve => {
        owner.timer = setTimeout(() => {
          owner.expired = true;
          if (owner.client) {
            owner.released = true;
            owner.client.release(true);
          }
          resolve({ db:false, schema:false });
        }, 2500);
      });
      databaseProbe = Promise.race([probeDatabase(owner), deadline]).finally(() => {
        clearTimeout(owner.timer);
        databaseProbe = null;
      });
    }
    return databaseProbe;
  }
  return databaseReady;
}

module.exports = { createDatabaseReady };
