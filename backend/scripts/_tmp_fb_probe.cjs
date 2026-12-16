'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../src/common/db');
(async () => {
  const dup = await db.query(
    "SELECT task_id, COUNT(*) c FROM ai_fallback WHERE task_id IS NOT NULL AND status IN ('open','taken_over') GROUP BY task_id HAVING COUNT(*)>1 ORDER BY c DESC LIMIT 10"
  );
  console.log('dup open fallback per task:', dup.length, JSON.stringify(dup));
  const n = await db.get("SELECT COUNT(*) c FROM ai_fallback WHERE task_id IS NOT NULL AND status IN ('open','taken_over')");
  console.log('open fallback rows with task:', n.c);
  await db.closePool();
})();
