// scripts/audit-pg-fk.cjs — Quet FK forward trong migration PostgreSQL.
// Usage: node scripts/audit-pg-fk.cjs [path/migration.sql]
const fs = require('fs');
const path = require('path');

const file = process.argv[2] || path.join(__dirname, '..', 'backend', 'src', 'db', 'migrations', '001_init.postgres.sql');
if (!fs.existsSync(file)) {
  console.error('MISSING: ' + file);
  process.exit(1);
}
const src = fs.readFileSync(file, 'utf8');

// Scope: CREATE TABLE statements in the initial PostgreSQL migration.
const sql = src.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'/g, ' ');
const tables = [...sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?(\w+)"?\s*\(([^;]*)\)\s*;/gi)];
const order = tables.map(m => m[1]);
const stmts = [];
const violations = [];
for (const [ci, [, from, body]] of tables.entries()) {
  for (const [, to] of body.matchAll(/\bREFERENCES\s+(?:public\.)?"?(\w+)"?/gi)) {
    const ti = order.indexOf(to);
    stmts.push({ from, to, ti, ci });
    if (ti < 0) violations.push(from + ' -> unknown table ' + to);
    else if (ti > ci) violations.push(from + ' -> ' + to + ' (created #' + ci + ' refs #' + ti + ')');
  }
}
if (!order.length || !stmts.length || order.length !== (sql.match(/\bCREATE\s+TABLE\b/gi) || []).length ||
    stmts.length !== (sql.match(/\bREFERENCES\b/gi) || []).length) {
  console.error('Incomplete initial schema or unsupported FK syntax');
  process.exit(1);
}
console.log('Tables (' + order.length + '): ' + order.join(', '));
console.log('\nFK references (' + stmts.length + '):');
for (const s of stmts) console.log('  ' + s.from + ' -> ' + s.to + (s.ti > s.ci ? '   <-- FORWARD' : ''));
console.log('\nFORWARD FK violations: ' + violations.length);
for (const v of violations) console.log('  ' + v);
process.exit(violations.length ? 1 : 0);
