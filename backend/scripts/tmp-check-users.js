// scripts/tmp-check-users.js (tam thoi, se xoa)
require('../tests/setup');
const db = require('../src/common/db');
const bcrypt = require('bcryptjs');
(async () => {
  const users = await db.query('SELECT id, username, role, password_hash FROM users ORDER BY id LIMIT 12');
  const cands = ['Admin@123', 'User@123', 'Passw0rd!23', 'Newpass456'];
  for (const u of users) {
    const hit = cands.filter((p) => bcrypt.compareSync(p, u.password_hash));
    console.log(u.id, u.username, u.role, hit.join(',') || '(none)');
  }
})();
