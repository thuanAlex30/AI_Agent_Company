'use strict';
// scripts/_safety.cjs — V19.3: confirmation bat buoc cho script thao tac tai
// khoan/mat khau. Mac dinh LA DRY-RUN; chi ghi duoc khi co ca 2 dieu kien:
//   --apply                       (chon chay that)
//   CONFIRM_ACCOUNT_OP=I-UNDERSTAND  (xac nhan bang env, tranh bam nham)
// Ngoai ra tu choi chay neu ten DB khong chua 'test'/'demo' tru khi co
// ALLOW_PROD_ACCOUNT_OP=I-UNDERSTAND.
function confirmAccountOp(label) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  if (!apply) {
    console.warn(`[DRY-RUN] ${label}: them --apply de thuc hien.`);
    return false;
  }
  if (process.env.CONFIRM_ACCOUNT_OP !== 'I-UNDERSTAND') {
    throw new Error(`${label}: can CONFIRM_ACCOUNT_OP=I-UNDERSTAND de xac nhan thao tac tai khoan/mat khau.`);
  }
  const dbName = String(process.env.PG_DB || process.env.POSTGRES_DB || process.env.DATABASE_URL || '').toLowerCase();
  const looksProd = dbName && !/(test|demo|dev|local)/.test(dbName);
  if (looksProd && process.env.ALLOW_PROD_ACCOUNT_OP !== 'I-UNDERSTAND') {
    throw new Error(`${label}: tu choi chay tren DB co ve production. Dat ALLOW_PROD_ACCOUNT_OP=I-UNDERSTAND neu chac chan.`);
  }
  return true;
}
module.exports = { confirmAccountOp };
