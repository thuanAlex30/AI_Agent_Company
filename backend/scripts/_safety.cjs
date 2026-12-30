'use strict';
const fs = require('node:fs');
const path = require('node:path');

function targetDatabase(env) {
  let name = env.PG_DB;
  if (env.DATABASE_URL) {
    let url;
    try { url = new URL(env.DATABASE_URL); } catch { throw Error('Invalid database URL'); }
    if (!/^postgres(ql)?:$/.test(url.protocol) || !url.hostname ||
        [...url.searchParams.keys()].some(k => !['sslmode','sslrootcert','application_name'].includes(k)))
      throw Error('Ambiguous database URL');
    const db = decodeURIComponent(url.pathname.slice(1));
    if (name && name !== db) throw Error('Conflicting database names');
    name = db;
  } else if (!env.PG_HOST || !env.PG_USER) throw Error('Missing connection target');
  if (!name || !/^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/.test(name) || /^(postgres|template[01])$/i.test(name) ||
      name !== env.ACCOUNT_OP_TARGET) throw Error('Set ACCOUNT_OP_TARGET to the exact target database');
  return name;
}

async function confirmAccountOp(label) {
  if (!process.argv.includes('--apply')) {
    console.warn('[DRY-RUN] ' + label);
    return false;
  }
  if (process.env.CONFIRM_ACCOUNT_OP !== 'I-UNDERSTAND') throw Error('Missing CONFIRM_ACCOUNT_OP');
  const name = targetDatabase(process.env);
  const nonprod = /^(?:(?:test|demo|dev|local)(?:[_-].*)?|.+[_-](?:test|demo|dev|local))$/i.test(name)
    && process.env.NODE_ENV !== 'production';
  if (!nonprod && (label === 'demo-activate-all' || process.env.ALLOW_PROD_ACCOUNT_OP !== 'I-UNDERSTAND'))
    throw Error('Production account operation refused');
  const row = await require('../src/common/db').get('SELECT current_database() AS name');
  if (row?.name !== name) throw Error('Connected database does not match ACCOUNT_OP_TARGET');
  return true;
}

// Only an explicitly selected private directory outside the source tree.
function privateOutputDir() {
  const input = process.env.ACCOUNT_OUTPUT_DIR;
  if (!input || !path.isAbsolute(input)) throw Error('Private ACCOUNT_OUTPUT_DIR required');
  const dir = fs.realpathSync(input);
  const root = fs.realpathSync(path.resolve(__dirname,'../..'));
  const rel = path.relative(root,dir);
  const stat = fs.statSync(dir);
  if ((!path.isAbsolute(rel) && !rel.startsWith('..'+path.sep)) || !stat.isDirectory() ||
      (process.platform !== 'win32' && ((stat.mode & 0o077) || stat.uid !== process.getuid())))
    throw Error('Private external directory required');
  return fs.mkdtempSync(path.join(dir,'bizops-'));
}
module.exports = { confirmAccountOp, targetDatabase, privateOutputDir };
