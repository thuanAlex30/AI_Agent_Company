process.env.NODE_ENV = 'test';
const { migrate } = require('./src/db/migrate');
(async () => {
  await migrate();
  const { login } = require('./src/common/auth');
  const { get, run } = require('./src/common/db');
  await run("UPDATE users SET failed_attempts=0, locked_until=NULL, failed_window_start=NULL WHERE username='kho'");
  await run("DELETE FROM login_throttles WHERE username='kho'");
  for (let i = 0; i < 5; i++) {
    try { await login('kho', 'sai'); } catch (e) { console.log(i, e.code, e.message); }
  }
  console.log('USER:', await get("SELECT failed_attempts, locked_until, failed_window_start FROM users WHERE username='kho'"));
  console.log('PAIR:', await get("SELECT * FROM login_throttles WHERE username='kho'"));
})();
