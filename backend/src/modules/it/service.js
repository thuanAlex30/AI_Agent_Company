const { AppError } = require('../../common/errors');
const { writeAudit } = require('../../common/audit');
const { insertedId } = require('../../common/db');

// P2-21: IT_FLOW — bang transition (khong phai mang ke).
// Nguon: docs/contract/state-machines.md
//   open -> fixing|closed ; fixing -> resolved|closed ; resolved -> closed|open ; closed -> open
const IT_FLOW = {
  open:     ['fixing', 'closed'],
  fixing:   ['resolved', 'closed'],
  resolved: ['closed', 'open'],
  closed:   ['open'],
};

/** Chuyen trang thai incident — nem VALIDATION 400 neu khong hop le. */
function assertIncidentTransition(from, to) {
  const f = String(from || '').trim();
  const t = String(to || '').trim();
  if (f === t) return;
  if (!(IT_FLOW[f] || []).includes(t)) {
    throw new AppError('VALIDATION', `Chuyen incident ${f}->${t} khong hop le`, 400);
  }
}

// it so huu: it_incidents
async function list(conn) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  return c.query('SELECT * FROM it_incidents ORDER BY id DESC LIMIT 200');
}
async function create(conn, { code, title, severity = 'p3', actor = null }) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  if (typeof code !== 'string' || !code.trim() || typeof title !== 'string' || !title.trim()) {
    throw new AppError('VALIDATION', 'Incident can code + title', 400);
  }
  if (!['p1', 'p2', 'p3', 'p4'].includes(severity)) throw new AppError('VALIDATION', 'severity khong hop le', 400);
  const r = await c.run("INSERT INTO it_incidents(code,title,severity,status) VALUES(?,?,?,'open')", [code, title, severity]);
  const id = insertedId(r, 'it_incidents');
  await writeAudit(c, actor || 'system', 'create', 'it_incidents', id, null, { code, severity });
  return { id, code };
}
async function setStatus(conn, id, { status, mttr_min = null }, actor) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  if (!Object.keys(IT_FLOW).includes(status)) throw new AppError('VALIDATION', 'status incident khong hop le', 400);
  let mttr = null;
  if (mttr_min != null) {
    const validType = typeof mttr_min === 'number' || (typeof mttr_min === 'string' && /^\d+$/.test(mttr_min.trim()));
    mttr = validType ? Number(mttr_min) : NaN;
    if (!Number.isInteger(mttr) || mttr < 0 || mttr > 2147483647) {
      throw new AppError('VALIDATION', 'mttr_min phai la so nguyen khong am', 400, { fields: ['mttr_min'] });
    }
  }
  const old = await c.get('SELECT * FROM it_incidents WHERE id=?', [id]);
  if (!old) throw new AppError('NOT_FOUND', 'Khong tim thay incident', 404);
  // P2-21: state machine — chuyen sai => 400, KHONG update lech.
  assertIncidentTransition(old.status, status);
  await c.run('UPDATE it_incidents SET status=?, mttr_min=COALESCE(?,mttr_min) WHERE id=?', [status, mttr, id]);
  await writeAudit(c, actor || 'system', 'update', 'it_incidents', id, { status: old.status }, { status });
  return { id, status };
}
async function health(conn, user = null) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  const sql = `SELECT COUNT(CASE WHEN i.status IN ('open','fixing') THEN 1 END) AS open_count,
    COUNT(CASE WHEN i.severity='p1' AND i.status IN ('open','fixing') THEN 1 END) AS p1_count,
    AVG(i.mttr_min) AS minutes FROM it_incidents i`;
  const health = user ? (await require('../../common/scope').scopedList(c, user, 'it_incidents', sql))[0] : await c.get(sql);
  // P0-05: KHONG bia nang luc he thong.
  //   Truoc day: `uptime = Math.max(90, 100 - p1*0.5 - open*0.05)` — cong thuc
  //   tuy tien, san 90%, khong do gi ca => mot con so trong nhu "uptime that".
  //   Du lieu that hien co chi la: so incident mo, so p1, MTTR. Uptime can
  //   monitoring/lich su downtime (khong co trong DB) => tra null + giai thich,
  //   de UI hien "—" thay vi mot so gia.
  return {
    open: Number(health?.open_count || 0),
    p1_open: Number(health?.p1_count || 0),
    mttr_min: health?.minutes != null ? Math.round(Number(health.minutes)) : null,
    uptime_estimate: null,
    note: 'Chưa có số liệu thời gian hoạt động. MTTR là thời gian khắc phục trung bình theo các sự cố đã có dữ liệu.',
  };
}
module.exports = { list, create, setStatus, health, IT_FLOW, assertIncidentTransition };
