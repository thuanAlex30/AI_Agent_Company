'use strict';
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { buildPoolConfig } = require('../src/db/database');

// One bounded batch per explicit invocation. No scheduled deletion.
async function archive(client, { apply, target, limit = 200, days = 90 }) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500 ||
      !Number.isSafeInteger(days) || days < 30 || days > 3650) throw Error('Invalid retention bounds');
  const {rows:[db]} = await client.query('SELECT current_database() AS name');
  if (!target || target !== db.name || ['postgres','template0','template1'].includes(target))
    throw Error('Invalid archive target');
  const batch = randomUUID();
  const candidates = `SELECT o.id FROM notification_outbox o
    JOIN notifications n ON n.id=o.notification_id AND n.user_id=o.user_id
    WHERE o.status='sent' AND o.sent_at < now()-$1::int*interval '1 day' AND n.read_at IS NOT NULL
    ORDER BY o.sent_at,o.id LIMIT $2`;
  if (!apply) return {dryRun:true,eligible:(await client.query(candidates,[days,limit])).rowCount};
  const result = await client.query(`WITH eligible AS (${candidates} FOR UPDATE OF o SKIP LOCKED),
    moved AS (DELETE FROM notification_outbox o USING eligible e
      WHERE o.id=e.id AND o.status='sent' RETURNING o.*)
    INSERT INTO notification_outbox_archive(outbox_id,notification_id,original_row,batch_id)
    SELECT id,notification_id,to_jsonb(moved),$3 FROM moved`,[days,limit,batch]);
  return {batch,archived:result.rowCount};
}
async function main() {
  const client = new Client(buildPoolConfig());
  try {
    await client.connect();
    const target = process.env.PG_ARCHIVE_TARGET;
    const apply = process.argv.includes('--apply');
    if (apply && process.env.OUTBOX_ARCHIVE_APPROVED !== '1') throw Error('Approval required');
    console.log(await archive(client,{apply,target}));
  } finally { await client.end(); }
}
if (require.main === module) main().catch(() => { console.error('Archive refused or failed'); process.exitCode=1; });
module.exports = { archive };
