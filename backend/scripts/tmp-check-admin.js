// scripts/tmp-check-admin.js (tam thoi, se xoa) - kiem tra mat khau seed admin
require('../tests/setup');
const db = require('../src/common/db');
const bcrypt = require('bcryptjs');
(async () => {
  const u = await db.get("SELECT id,username,password_hash,updated_at FROM users WHERE username='admin'");
  for (const p of ['Admin@123', 'User@123', 'Newpass456', 'Newpass123', 'Oldpass123']) {
    console.log(p, u ? bcrypt.compareSync(p, u.password_hash) : 'no user');
  }
  console.log('updated_at', u && u.updated_at);
})();
