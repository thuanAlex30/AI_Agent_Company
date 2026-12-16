'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../src/common/db');
(async () => {
  const r = await db.query(
    "SELECT d.code, (SELECT COUNT(*) FROM employees e WHERE e.dept_code=d.code AND e.left_date IS NULL AND e.status IN ('active','probation')) n FROM departments d ORDER BY d.code"
  );
  console.log(r.map((x) => `${x.code}:${x.n}`).join(' '));
  await db.closePool();
})();
