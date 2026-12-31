'use strict';

const { Pool, Client } = require('pg');
const { migrate } = require('./migrate');
const { configuration, renderRolesSql, verifyCatalog, verify } = require('./bootstrap-roles');

// Run in a separate release job. Never pass the migrator's credentials to a web process.
async function migrateManaged(env = process.env) {
  if (env.NODE_ENV !== 'production' || !env.PG_AGENT_USER || !env.PG_BACKEND_USER ||
      env.ALLOW_AUTO_SEED === '1' || env.ALLOW_DEMO_SEED === '1') throw Error('Invalid managed configuration');
  const config = configuration(env);
  if (config.backup) throw Error('Use managed backups separately');
  const pool = new Pool({ ...config.connection(), max: 1 });
  try {
    await migrate({
      pool, schemaOnly: true,
      async beforeSchema(c) {
        await c.query('SELECT pg_advisory_xact_lock(827364520)');
        const {rows:[target]} = await c.query(`SELECT current_user AS name, current_database() AS db,
          rolsuper, pg_is_in_recovery() AS replica FROM pg_roles WHERE rolname=current_user`);
        if (target.name !== config.admin || target.db !== config.database || target.rolsuper || target.replica)
          throw Error('Invalid managed migration target');
        await c.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
        await c.query('SET LOCAL search_path = public');
        // Reject privileged, inherited, or owning roles before granting any access.
        const {rowCount} = await c.query(`SELECT r.oid FROM pg_roles r WHERE rolname=ANY($1)
          AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
          AND NOT has_database_privilege(r.oid,current_database(),'CREATE')
          AND NOT has_schema_privilege(r.oid,'public','CREATE')
          AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
          AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relowner=r.oid)
          AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proowner=r.oid)`, [config.roles]);
        if (rowCount !== 2) throw Error('Expected two dedicated unprivileged logins');
        for (const [i,name] of config.roles.entries()) {
          const login = new Client(config.connection(i));
          try {
            await login.connect();
            const {rows:[who]} = await login.query('SELECT current_user AS name,current_database() AS db');
            if (who.name !== name || who.db !== config.database) throw Error('Wrong runtime identity');
          } finally { await login.end(); }
        }
      },
      async beforeCommit(c) {
        await c.query(renderRolesSql(config, {managed:true}));
        // The API reads migration versions for readiness but must never write them.
        await c.query('REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM "' + config.backend + '"');
        const {rows:[acl]} = await c.query(`SELECT
          has_table_privilege($1,'schema_migrations','INSERT,UPDATE,DELETE') OR
          has_table_privilege($1,'notification_outbox','DELETE') AS unsafe`, [config.backend]);
        if (acl.unsafe) throw Error('Unexpected runtime write access');
        await verifyCatalog(c,config);
      },
    });
    await verify(pool,config);
  } finally { await pool.end(); }
}

if (require.main === module) {
  let phase = 'migration or permission check';
  if (process.argv.length !== 2) {
    process.exitCode = 1;
    console.error('Managed migration takes no arguments');
  } else migrateManaged().then(() => console.log('Managed database verified')).catch(err => {
    if (/^[0-9A-Z]{5}$/.test(err.code || '')) phase += ' (' + err.code + ')';
    console.error('Failed managed ' + phase);
    process.exitCode = 1;
  });
}
module.exports = { migrateManaged };
