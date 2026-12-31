'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

function configuration(env) {
  const agent = env.PG_AGENT_USER ?? 'agent_ro';
  const backend = env.PG_BACKEND_USER ?? 'backend_rw';
  const backup = env.PG_BACKUP_USER ?? (env.PG_BACKUP_PASSWORD ? 'backup_ro' : null);
  const roles = backup === null ? [agent,backend] : [agent,backend,backup];
  const url = env.DATABASE_URL ? new URL(env.DATABASE_URL) : null;
  if (url && (!/^postgres(ql)?:$/.test(url.protocol) ||
      [...url.searchParams.keys()].some(k => !['sslmode','sslrootcert','application_name'].includes(k))))
    throw Error('Invalid connection settings');
  const admin = url ? decodeURIComponent(url.username) : env.PG_USER;
  const database = url ? decodeURIComponent(url.pathname.slice(1)) : env.PG_DB;
  if (!admin || !database || (url && ((env.PG_USER && env.PG_USER !== admin) ||
      (env.PG_DB && env.PG_DB !== database)))) throw Error('Ambiguous bootstrap target');
  for (const name of roles) {
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name) || /^(pg_|postgres$|public$|current_user$|session_user$|current_role$|none$)/.test(name))
      throw Error('Invalid runtime role');
  }
  if (new Set([...roles,admin]).size !== roles.length + 1) throw Error('Role collision');
  const passwords = [env.PG_AGENT_PASSWORD,env.PG_BACKEND_PASSWORD];
  if (backup !== null) passwords.push(env.PG_BACKUP_PASSWORD);
  if (passwords.some(p => !p?.trim() || p.includes('\0')) ||
      new Set([...passwords, url ? decodeURIComponent(url.password) : env.PG_PASSWORD]).size !== roles.length + 1)
    throw Error('Distinct credentials required');
  const endpoint = url ? { connectionString:url.href } : {
    user:admin,password:env.PG_PASSWORD,database,host:env.PG_HOST,port:Number(env.PG_PORT || 5432),
  };
  if (!url && !env.PG_HOST) throw Error('Missing host');
  function connection(index) {
    const opts = { connectionTimeoutMillis:5000, statement_timeout:20000, lock_timeout:10000 };
    if (index == null) return { ...endpoint,...opts };
    const user = roles[index], password = passwords[index];
    if (!url) return { ...endpoint,...opts,user,password };
    const copy = new URL(url);
    copy.username = user;
    copy.password = encodeURIComponent(password);
    return { ...opts, connectionString:copy.href };
  }
  return { admin,agent,backend,backup,roles,database,connection,passwords };
}

// This static template contains identifiers only. Credentials never enter it.
function renderRolesSql({agent,backend,database}, {managed = false} = {}) {
  const ids = { agent_ro:agent,backend_rw:backend,__DATABASE__:database };
  let sql = fs.readFileSync(path.join(__dirname,'roles.sql'),'utf8');
  if (managed) sql = sql.replace(/^-- local-only begin\r?\n[\s\S]*?^-- local-only end\r?$/gm, '');
  return sql.replace(/\b(agent_ro|backend_rw|__DATABASE__)\b/g, token => '"' + ids[token].replaceAll('"','""') + '"');
}

async function verifyCatalog(c, {agent,backend,backup,roles}) {
  const {rows} = await c.query(`SELECT rolname FROM pg_roles r WHERE rolname=ANY($1)
    AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    AND NOT has_schema_privilege(r.oid,'public','CREATE')
    AND NOT has_database_privilege(r.oid,current_database(),'CREATE')
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
    AND NOT EXISTS (SELECT FROM pg_class t WHERE t.relnamespace='public'::regnamespace AND t.relkind IN ('r','p','v','S')
       AND (t.relowner=r.oid OR (t.relkind IN ('r','p') AND has_table_privilege(r.oid,t.oid,'TRUNCATE'))))
    AND NOT EXISTS (SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) x
       WHERE d.defaclobjtype='r' AND d.defaclnamespace IN (0,'public'::regnamespace)
       AND x.grantee IN (0,r.oid) AND (x.privilege_type='TRUNCATE' OR r.rolname=$2))`,
    [roles,agent]);
  if (rows.length !== roles.length) throw Error('Runtime privilege escalation');
  if (backup) {
    const {rowCount} = await c.query(`SELECT t.oid FROM pg_class t WHERE t.relnamespace='public'::regnamespace
      AND ((t.relkind IN ('r','p','v','m') AND (NOT has_table_privilege($1,t.oid,'SELECT')
        OR has_any_column_privilege($1,t.oid,'INSERT') OR has_any_column_privilege($1,t.oid,'UPDATE')
        OR has_table_privilege($1,t.oid,'DELETE') OR has_table_privilege($1,t.oid,'TRIGGER')))
        OR (t.relkind='S' AND (NOT has_sequence_privilege($1,t.oid,'SELECT')
        OR has_sequence_privilege($1,t.oid,'USAGE') OR has_sequence_privilege($1,t.oid,'UPDATE'))))`, [backup]);
    if (rowCount) throw Error('Invalid backup privileges');
  }
  const sensitive = ['users','refresh_tokens','user_activation_tokens','login_throttles','employees','attendance',
    'customer_accounts','customer_sessions','customer_addresses','customer_password_resets','customer_verifications',
    'order_link_otps','order_lookup_tokens','unallocated_payments','import_rows','provisioning_results','notifications',
    'notification_outbox_archive','notification_preferences','recruitments','trainings','debts','payments','transactions','expenses','budgets','notification_outbox','import_batches','provisioning_batches',
    'pay_webhook_logs','customers','finance_operations','ai_token_usage_daily','bank_payment_allocations','refund_settlement_evidence',
    'vnpay_sandbox','vnpay_trial_profiles','payos_links'];
  const denied = await c.query(`SELECT tbl FROM unnest($1::text[]) tbl
    CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
    WHERE has_table_privilege($2,tbl,p) OR (p <> 'DELETE' AND has_any_column_privilege($2,tbl,p))`,[sensitive,agent]);
  if (denied.rowCount) throw Error('Sensitive access');
  const accounting = await c.query(`SELECT oid,has_function_privilege('public',oid,'EXECUTE') AS exposed,
    has_function_privilege($1::name,oid,'EXECUTE') AS allowed FROM pg_proc WHERE pronamespace='public'::regnamespace
    AND proname IN ('agent_budget_reserve','agent_budget_settle','agent_budget_release')`,[agent]);
  if (accounting.rowCount !== 3 || accounting.rows.some(row => row.exposed || !row.allowed)) throw Error('Invalid accounting grants');
  const missing = await c.query(`SELECT tbl FROM unnest(ARRAY['orders','payments','users']) tbl
    CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p WHERE NOT has_table_privilege($1,tbl,p)`,[backend]);
  if (missing.rowCount) throw Error('Missing backend grants');
}

async function applyRoles(c,config) {
  await c.query('BEGIN');
  try {
    await c.query("SELECT pg_advisory_xact_lock(827364520)");
    for (const [i,name] of config.roles.entries()) {
      await c.query("SELECT set_config('bizops.runtime_name',$1,true),set_config('bizops.runtime_password',$2,true)",
        [name,config.passwords[i]]);
      await c.query(`DO $provision$
        DECLARE target text := current_setting('bizops.runtime_name');
        BEGIN
          IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=target) THEN
            EXECUTE format('CREATE ROLE %I',target);
          ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname=target AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) THEN
            RAISE EXCEPTION 'Privileged role collision';
          END IF;
          EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L',target,current_setting('bizops.runtime_password'));
        END $provision$`);
    }
    await c.query(renderRolesSql(config));
    if (config.backup) {
      const role = '"' + config.backup + '"'; // validated unqualified identifier
      const database = '"' + config.database.replaceAll('"','""') + '"';
      await c.query(`GRANT CONNECT ON DATABASE ${database} TO ${role};
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role};
        REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${role};
        REVOKE CREATE ON SCHEMA public FROM ${role};
        GRANT USAGE ON SCHEMA public TO ${role};
        GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role};
        GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role};
        GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO ${role};
        ALTER ROLE ${role} SET default_transaction_read_only = on`);
    }
    await verifyCatalog(c,config);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  }
}

async function verify(c,config) {
  await verifyCatalog(c,config);
  for (const [index,name] of config.roles.entries()) {
    const client = new Client(config.connection(index));
    try {
      await client.connect();
      const {rows:[identity]} = await client.query('SELECT current_user AS role,current_database() AS db');
      if (identity.role !== name || identity.db !== config.database) throw Error('Runtime identity mismatch');
      await client.query('SELECT id FROM orders LIMIT 0');
      if (name === config.backup) {
        await client.query('SELECT id FROM public.audit_log LIMIT 0');
        await client.query('SELECT system_identifier FROM pg_catalog.pg_control_system()');
        continue;
      }
      if (index === 1) {
        await client.query('SELECT id FROM users LIMIT 0');
        continue;
      }
      for (const sql of ['SELECT password_hash FROM users LIMIT 0','UPDATE orders SET fulfillment_status=fulfillment_status WHERE false','DELETE FROM audit_log WHERE false']) {
        await client.query('BEGIN');
        try {
          await client.query(sql);
          throw Error('Unexpected grant');
        } catch (err) {
          if (err.code !== '42501') throw err; // insufficient_privilege only
        } finally { await client.query('ROLLBACK'); }
      }
    } finally { await client.end(); }
  }
}

async function main(args) {
  if (args.length > 1 || (args.length && !['--check','--dry-run','--apply'].includes(args[0]))) throw Error('Invalid mode');
  const config = configuration(process.env);
  if (!args.length || args.includes('--dry-run')) {
    renderRolesSql(config);
    console.log('[bootstrap] dry-run: validated target and role definitions');
    return;
  }
  const admin = new Client(config.connection());
  try {
    await admin.connect();
    const {rows:[target]} = await admin.query('SELECT current_user AS role,current_database() AS db');
    if (target.role !== config.admin || target.db !== config.database) throw Error('Target mismatch');
    if (args.includes('--apply')) await applyRoles(admin,config);
    await verify(admin,config);
    console.log('[bootstrap] OK: verified configured roles');
  } finally { await admin.end(); }
}
if (require.main === module) main(process.argv.slice(2)).catch(err => {
  console.error('[bootstrap] failed', /^[A-Z0-9]{5}$/.test(err.code) ? err.code : 'configuration or privilege check');
  process.exitCode = 1;
});
module.exports = { configuration, renderRolesSql, applyRoles, verify, verifyCatalog };
