// helpers/triggers.js — tien ich append-only trigger (PostgreSQL).
//
// Truoc day file nay co 2 nhanh SQLite/PostgreSQL. Nay chi con PostgreSQL:
//   - PostgreSQL khong ho tro `CREATE TRIGGER IF NOT EXISTS` va
//     `DROP TRIGGER IF EXISTS x` phai kem `ON <table>`.
//   - Trigger duoc cai bang 1 function plpgsql + trigger BEFORE UPDATE OR DELETE.
const { run } = require('../../src/common/db');

const PG_FN = {
  payments: 'fn_block_payments_write',
  stock_moves: 'fn_block_stock_write',
  audit_log: 'fn_block_audit_write',
};

const PG_MSG = {
  payments: 'payments append-only',
  stock_moves: 'stock_moves append-only',
  audit_log: 'audit append-only',
};

/** Tao trigger chan UPDATE/DELETE tren bang (append-only). */
async function createAppendOnlyTrigger(table) {
  const fn = PG_FN[table];
  const msg = PG_MSG[table];
  await run(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION '${msg}'; END; $$ LANGUAGE plpgsql`);
  await run(`DROP TRIGGER IF EXISTS trg_no_update_${table} ON ${table}`);
  await run(`CREATE TRIGGER trg_no_update_${table} BEFORE UPDATE OR DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
}

/**
 * Dam bao trigger append-only TON TAI (idempotent).
 *
 * BUG (TEST-ISO-02): trigger la TRANG THAI CUA DB (khong phai trang thai cua
 * file test). File test A drop trigger de don data, file test B (chay sau)
 * thua nhieu co the gap trang thai "khong co trigger" => CHECK append-only
 * bi BO QUA => test mau khong con bao ve (va co the lam test khac fail tuy
 * bien).
 * => DUNG ham nay o `before` hook de KHOI PHUC trang thai chuan truoc khi test.
 */
async function ensureAppendOnlyTrigger(table) {
  await createAppendOnlyTrigger(table);
}

/** Xoa trigger chan UPDATE/DELETE tren bang. */
async function dropAppendOnlyTrigger(table) {
  await run(`DROP TRIGGER IF EXISTS trg_no_update_${table} ON ${table}`);
}

module.exports = { createAppendOnlyTrigger, dropAppendOnlyTrigger, ensureAppendOnlyTrigger };
