import fs from 'node:fs';
import path from 'node:path';

// Doc mat khau tu file PASSWORDS_ROTATED (nguoi van hanh tu tro E2E_PASSWORDS_FILE).
// KHONG hardcode mat khau trong test.
const ROOT = path.resolve(process.cwd(), '..');

function latestPasswordFile() {
  if (process.env.E2E_PASSWORDS_FILE) return process.env.E2E_PASSWORDS_FILE;
  const dir = path.join(ROOT, 'tmp_demo');
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /^PASSWORDS_ROTATED\..*\.txt$/.test(f)).sort();
  return files.length ? path.join(dir, files[files.length - 1]) : null;
}

const cache = new Map();
function loadPasswords() {
  if (cache.size) return cache;
  const file = latestPasswordFile();
  if (!file || !fs.existsSync(file)) return cache;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const parts = line.split('|');
    if (parts.length < 4) continue;
    const user = parts[0].trim();
    const pw = parts[3].trim();
    if (user && pw && !/^[A-Z]+$/.test(user)) cache.set(user, pw);
  }
  return cache;
}

export function passwordFor(username) {
  return loadPasswords().get(username) || null;
}

// Tai khoan dai dien cho moi vai (da kiem tra co trong DB that).
export const ACCOUNTS = {
  owner: 'admin',
  cfo: 'ketoan',
  coo: 'tran.van.binh.coo001',
  sales: 'sale',
  warehouse: 'kho',
  cskh: 'cskh',
  director: 'le.thi.giam.sd001',
  leader: 'bui.thi.truong.csl001',
};
