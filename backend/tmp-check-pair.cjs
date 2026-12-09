process.env.NODE_ENV = 'test';
require('./tests/setup');
const { get } = require('./src/common/db');
(async () => {
  console.log('PAIR kho:', await get("SELECT * FROM login_throttles WHERE username='kho'"));
  console.log('USER kho:', await get("SELECT failed_attempts, locked_until, failed_window_start FROM users WHERE username='kho'"));
  process.exit(0);
})();
