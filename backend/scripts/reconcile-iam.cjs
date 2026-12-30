'use strict';
// reconcile-iam.cjs — Doi soat tai khoan <-> nhan su.
//
// Dry-run MAC DINH (chi bao cao, khong ghi):
//   node scripts/reconcile-iam.cjs
// Ap dung thay doi role de xuat:
//   node scripts/reconcile-iam.cjs --apply
// Cho phep ca thay doi quyen NHẠY CAM (can xac nhan rieng):
//   node scripts/reconcile-iam.cjs --apply --allow-privileged --actor=1
//
// Chi doi ROLE khi co de xuat ro rang; tai khoan mo coi / nghi viec / scope sai
// chi duoc BAO CAO de nguoi co tham quyen quyet dinh.
require('dotenv').config();
const { reconcile } = require('../src/modules/iam/iam-reconcile');
const { closePool } = require('../src/common/db');

(async () => {
  const apply = await require('./_safety.cjs').confirmAccountOp('reconcile-iam');
  const allowPrivileged = process.argv.includes('--allow-privileged');
  const allowBulk = process.argv.includes('--allow-bulk');
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const only = onlyArg ? onlyArg.split('=')[1].split(',').filter(Boolean) : null;
  const actorArg = process.argv.find((a) => a.startsWith('--actor='));
  const actorId = actorArg ? Number(actorArg.split('=')[1]) : null;

  // KHONG doi quyen hang loat chi dua tren chuc danh: apply phai co pham vi
  // ro rang (--only) hoac xac nhan co y thuc (--allow-bulk).
  if (apply && !only && !allowBulk) {
    console.error('Tu choi: --apply can --only=<user_id,...> hoac --allow-bulk (khong doi quyen hang loat mac dinh).');
    process.exit(2);
  }

  const res = await reconcile({ apply, allowPrivileged, only, actorId });

  console.log(`=== ${apply ? 'APPLY' : 'DRY-RUN'} ===`);
  console.log('summary:', res.summary);
  if (res.changes.length) {
    console.log('\nTHAY DOI ROLE:', res.changes.length);
    for (const c of res.changes) {
      console.log(`  user ${c.user_id} (${c.username || '-'}) ${c.before} -> ${c.after}${c.privileged ? ' [PRIVILEGED]' : ''}`);
      console.log(`     ly do: ${c.reason}`);
    }
  } else {
    console.log('\nKhong co thay doi role nao duoc de xuat.');
  }
  if (res.skipped.length) {
    console.log(`\nBO QUA (${res.skipped.length}): can --allow-privileged hoac can ra soat`);
    for (const s of res.skipped.slice(0, 20)) console.log(`  user ${s.user_id}: ${s.skip_reason || s.reason}`);
  }
  if (!apply && (res.changes.length || res.skipped.length)) {
    console.log('\nChay lai voi --apply de ap dung (moi thay doi co audit trong transaction).');
  }
  await closePool();
})().catch((e) => { console.error('Account operation failed', /^[A-Z0-9_]{3,32}$/.test(e.code) ? e.code : 'check configuration and target'); process.exit(1); });
