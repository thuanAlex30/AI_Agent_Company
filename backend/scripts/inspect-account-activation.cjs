'use strict';
// Doc-only: trang thai mat khau / kich hoat tai khoan.
require('dotenv').config();
const { all, closePool } = require('../src/common/db');

(async () => {
  console.log('--- account_status ---');
  console.log(await all('SELECT account_status, COUNT(*)::int n FROM users GROUP BY account_status ORDER BY n DESC'));
  console.log('--- must_change_password ---');
  console.log(await all('SELECT must_change_password, COUNT(*)::int n FROM users GROUP BY must_change_password'));
  console.log('--- da kich hoat (activated_at) ---');
  console.log(await all('SELECT (activated_at IS NOT NULL) AS activated, COUNT(*)::int n FROM users GROUP BY 1'));
  console.log('--- activation tokens con hieu luc ---');
  console.log(await all(`SELECT COUNT(*)::int n FROM user_activation_tokens
    WHERE used_at IS NULL AND expires_at > CURRENT_TIMESTAMP`));
  console.log('--- tai khoan dang dung duoc (active) nhung con token chua dung ---');
  console.log(await all(`SELECT COUNT(*)::int n FROM users u
    WHERE u.account_status='active' AND EXISTS (SELECT 1 FROM user_activation_tokens t WHERE t.user_id=u.id AND t.used_at IS NULL)`));
  console.log('--- vi du tai khoan active ---');
  console.log(await all(`SELECT username, role, account_status, must_change_password,
      (activated_at IS NOT NULL) AS activated FROM users WHERE account_status='active' ORDER BY id LIMIT 5`));
  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
