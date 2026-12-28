#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
export BACKUP_DIR="${BACKUP_DIR:-/backups}"
export TZ=Asia/Ho_Chi_Minh
mkdir -p "$BACKUP_DIR"

# Use the same scheduler as the backend. schedule() waits for the next match.
exec node - <<'NODE'
const cron = require('node-cron');
const {spawn} = require('node:child_process');
const {appendFileSync} = require('node:fs');
const {join} = require('node:path');
const schedule = process.env.BACKUP_CRON ?? '0 3 * * *';
const dir = process.env.BACKUP_DIR;
function warn(message) {
  const line = '[backup-loop] ' + new Date().toISOString() + ' ' + message;
  console.error(line);
  appendFileSync(join(dir, 'backup-errors.log'), line + '\n', {mode:0o600});
}
if (!cron.validate(schedule)) {
  warn('Invalid BACKUP_CRON');
  process.exit(2);
}
let active;
const task = cron.schedule(schedule, () => new Promise(resolve => {
  active = spawn('bash', ['scripts/backup.sh', dir], {stdio:'inherit'});
  active.once('error', err => warn('BACKUP_FAILED ' + err.message));
  active.once('close', (code, signal) => {
    active = null;
    if (code !== 0) warn(code === 3 ? 'VERIFY_SKIPPED' : 'BACKUP_FAILED exit=' + (signal || code));
    resolve();
  });
}), {timezone:process.env.TZ, noOverlap:true});
task.on('execution:overlap', () => warn('Schedule skipped: previous backup still running'));
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => {
  task.stop();
  if (active) active.kill(signal);
});
console.log('[backup-loop] waiting for', schedule, process.env.TZ);
NODE
