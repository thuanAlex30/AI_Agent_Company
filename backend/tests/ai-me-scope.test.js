'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const request = require('supertest');
require('./setup');
const app = require('../src/server');
const { get, run } = require('../src/common/db');

test('GET /api/ai/me selects open fallback by user or department, including a user without a department', async t => {
  const tag = randomUUID().slice(0, 8);
  const username = 'me_' + tag;
  const password = randomUUID();
  const hash = await bcrypt.hash(password, 10);
  const user = await get("INSERT INTO users(username,password_hash,role) VALUES(?,?,'staff') RETURNING id", [username, hash]);
  const salesName = username + '_sales';
  t.after(async () => {
    await run('DELETE FROM ai_fallback WHERE reason=?', [tag]);
    await run('DELETE FROM ai_tasks WHERE objective=?', [tag]);
    await run('DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username IN (?,?))', [username, salesName]);
    await run('DELETE FROM users WHERE username IN (?,?)', [username, salesName]);
  });
  const sales = await get(
    "INSERT INTO users(username,password_hash,role,employee_code) VALUES(?,?,'sales','NV102') RETURNING id",
    [salesName, hash]
  );
  const task = await get(
    "INSERT INTO ai_tasks(code,objective,dept_code,status,assignee_user) VALUES(?,?,'sales','assigned',?) RETURNING id",
    ['ME-' + tag, tag, sales.id]
  );
  await run(
    `INSERT INTO ai_fallback(reason,task_id,assigned_user,status)
     VALUES(?,?,NULL,'open'),(?,NULL,?,'open'),(?,NULL,NULL,'open'),(?,?,?,'resolved')`,
    [tag, task.id, tag, user.id, tag, tag, task.id, user.id]
  );

  for (const [name, secret, dept, expectedTask] of [
    [username, password, null, null],
    [salesName, password, 'sales', task.id],
  ]) {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username: name, password: secret }).expect(200);
    const { body: { data } } = await agent.get('/api/ai/me').expect(200);
    assert.equal(data.dept_code, dept);
    assert.deepEqual(data.takeover.filter(f => f.reason === tag).map(f => f.task_id), [expectedTask]);
    assert.equal(data.summary.takeover, data.takeover.length);
    assert.equal(data.tasks.some(row => row.id === task.id), dept === 'sales');
  }
});
