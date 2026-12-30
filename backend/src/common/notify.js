// notify.js — Notification Service: nghiep vu -> nguoi nhan (RBAC/ABAC) -> thong bao.
//
// Luong bat buoc:
//   Business Event (backend, trong transaction)
//     -> xac dinh nguoi nhan theo PERMISSION + SCOPE (khong theo UI)
//     -> ghi `notifications` + `notification_outbox` (CUNG transaction)
//     -> SAU KHI COMMIT: flushOutbox() phat qua SSE toi dung user
//
// Vi sao tach outbox: khong bao gio phat realtime khi transaction nghiep vu chua
// commit (rollback => client da thay thong bao ma du lieu khong ton tai). Flush
// doc outbox 'pending' sau commit; loi mang khong lam hong du lieu nghiep vu.
'use strict';

const fs = require('fs');
const path = require('path');
const { asNumericId, insertedId } = require('./db');
const { AppError } = require('./errors');

let rolesCache = null;
function loadRoles() {
  if (!rolesCache) {
    rolesCache = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs/contract/roles-permissions.json'), 'utf8'));
  }
  return rolesCache;
}

/** Role co permission nay khong (doc tu contract, cung nguon voi requirePerm). */
function roleHas(role, perm) {
  const allowed = (loadRoles().matrix || {})[perm] || [];
  return allowed.includes('*') || allowed.includes(String(role));
}

// ---------------------------------------------------------------------------
// Nhom nghiep vu thong bao (dung cho loc/tuy chon nhan)
// ---------------------------------------------------------------------------
const CATEGORIES = {
  approval: 'Phê duyệt',
  order: 'Đơn hàng & kinh doanh',
  inventory: 'Kho vận',
  hr: 'Nhân sự',
  cskh: 'Chăm sóc khách hàng',
  system: 'Hệ thống & AI Agent',
};
const PRIORITY_RANK = { low: 0, normal: 1, high: 2, urgent: 3 };

/** Lam sach chuoi truoc khi luu: chong XSS khi FE render (FE van escape, day la lop 2). */
function cleanText(v, max = 300) {
  if (v == null) return null;
  return String(v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '') // ky tu dieu khien
    .replace(/[<>]/g, '')                                          // khong giu tag
    .slice(0, max);
}

/**
 * Chuan hoa link dieu huong noi bo: chi chap nhan '/segment/...' an toan.
 * Chong open redirect ('//evil.com', 'http://...', 'javascript:').
 */
function safeLink(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (!/^\/[a-z0-9][a-z0-9/-]*$/i.test(s)) return null;
  if (s.startsWith('//')) return null;
  return s.slice(0, 120);
}

// tx conn chi co query/get/run (khong co all) => adapter dung chung.
async function dbAll(conn, sql, params) {
  if (typeof conn.all === 'function') return conn.all(sql, params);
  return conn.query(sql, params);
}

/**
 * Nguoi nhan hop le cho 1 su kien: co PERMISSION va SCOPE bao du lieu nguon.
 * @param conn  transaction conn hoac db adapter
 * @param opts  { permission, deptCode, excludeUserId, extraUserIds }
 */
async function resolveRecipients(conn, { permission, deptCode = null, excludeUserId = null, extraUserIds = [] }) {
  const { canAccessDept } = require('./scope');
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  const rows = await dbAll(db,
    `SELECT u.id, u.role, u.username, u.account_status, e.dept_code
       FROM users u LEFT JOIN employees e ON e.code = u.employee_code
      WHERE u.account_status='active'`
  );
  const out = new Set();
  // Only fully active accounts may receive new notifications. Pending/disabled
  // users are never silently included via extraUserIds.
  const activeIds = new Set(
    rows.filter((u) => String(u.account_status || 'active') === 'active' && u.id != null)
      .map((u) => asNumericId(u.id))
  );
  for (const u of rows) {
    if (!activeIds.has(asNumericId(u.id))) continue;
    if (excludeUserId != null && asNumericId(u.id) === asNumericId(excludeUserId)) continue;
    if (permission && !roleHas(u.role, permission)) continue;
    // Scope: chi nguoi thuc su xem duoc du lieu cua phong ban nguon.
    if (deptCode != null) {
      const pseudo = { role: u.role, dept_code: u.dept_code || null };
      if (!canAccessDept(pseudo, deptCode)) continue;
    }
    out.add(asNumericId(u.id));
  }
  for (const id of extraUserIds || []) {
    if (asNumericId(id) === asNumericId(excludeUserId)) continue;
    if (activeIds.has(asNumericId(id))) out.add(asNumericId(id));
    else require('./logger').warn('notify: bo qua recipient khong hop le', { user: asNumericId(id) });
  }
  return [...out];
}

/** Loc tiep theo tuy chon nhan cua nguoi dung (tat nhom / nguong uu tien). */
async function filterByPreferences(conn, userIds, category, priority) {
  if (!userIds.length) return [];
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  const ph = userIds.map(() => '?').join(',');
  const prefs = await dbAll(db,
    `SELECT u.id AS user_id, p.enabled, p.min_priority FROM users u
       LEFT JOIN notification_preferences p ON p.user_id=u.id AND p.category=?
      WHERE u.account_status='active' AND u.id IN (${ph})`,
    [category, ...userIds]
  );
  const byUser = new Map(prefs.map((p) => [asNumericId(p.user_id), p]));
  const rank = PRIORITY_RANK[priority] ?? 1;
  return userIds.filter((id) => {
    const p = byUser.get(asNumericId(id));
    if (!p) return false;
    if (p.enabled === false) return false;
    return rank >= (PRIORITY_RANK[p.min_priority] ?? 0);
  });
}

/**
 * Tao thong bao cho danh sach nguoi nhan TRONG transaction dang chay.
 * Idempotent: (user_id, idempotency_key) UNIQUE => retry khong tao trung.
 * @returns {{ ids: number[], userIds: number[] }}
 */
async function notify(conn, recipients, payload) {
  const shared = require('./db');
  if (!conn || conn === shared) {
    const current = require('../db/database').txStore.getStore();
    if (!current?.active) return shared.tx((c) => notify(c, recipients, payload));
    conn = current;
  }
  const db = conn;
  const {
    eventType, category, priority = 'normal', title, body = null,
    entityType = null, entityId = null, link = null, metadata = null, idempotencyKey,
  } = payload;
  if (!eventType || !category || !title) throw new Error('notify: thieu eventType/category/title');
  if (!idempotencyKey) throw new Error('notify: thieu idempotencyKey (chong trung bat buoc)');
  if (!CATEGORIES[category]) throw new Error('notify: category khong hop le: ' + category);

  const userIds = await filterByPreferences(db, [...new Set(recipients.map(asNumericId).filter(id => id != null))], category, priority);
  const ids = [];
  for (const userId of userIds) {
    // ON CONFLICT DO NOTHING: retry/replay khong tao thong bao trung.
    const r = await db.run(
      `INSERT INTO notifications(user_id,event_type,category,priority,title,body,entity_type,entity_id,link,idempotency_key,metadata)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(user_id, idempotency_key) DO NOTHING`,
      [userId, eventType, category, priority, cleanText(title, 160), cleanText(body, 400),
        entityType, entityId == null ? null : asNumericId(entityId), safeLink(link), String(idempotencyKey),
        metadata ? JSON.stringify(metadata).slice(0, 2000) : null]
    );
    if (!Number(r?.changes || 0)) continue; // da co (trung) => khong day outbox
    const nid = insertedId(r, 'notifications');
    ids.push(nid);
    await db.run(
      "INSERT INTO notification_outbox(notification_id,user_id) VALUES(?,?) ON CONFLICT(notification_id) DO NOTHING",
      [nid, userId]
    );
    // Danh thuc MOI instance (ke ca instance dang giu ket noi SSE cua user nay).
    // Chi la tin hieu: instance nhan se doc lai outbox tu DB (nguon su that).
    await require('./notify-bridge').signal(db, userId, nid);
  }
  return { ids, userIds };
}

/**
 * Phat outbox 'pending' qua SSE. Goi SAU khi transaction nghiep vu da commit.
 *
 * DAY CHI LA VO BOC TUONG THICH: toan bo viec dispatch nam trong
 * notify-bridge.deliverIds()/sweep() de chi co MOT noi thay doi trang thai
 * delivery (truoc day 2 implementation cung ghi notification_outbox => phat
 * trung hoac danh dau 'sent' khi chua gui).
 * @returns {number} so thong bao da phat
 */
async function flushOutbox({ limit = 100 } = {}) {
  const bridge = require('./notify-bridge');
  // LISTEN receives the committed recipients. The periodic sweep handles gaps.
  if (bridge.status().mode === 'listen') return 0;
  const out = await bridge.sweep({ limit });
  return out.delivered;
}

// A transient delivery failure cannot invalidate an already committed mutation.
async function flushAfterCommit() {
  try { await flushOutbox(); }
  catch { require('./logger').warn('notification delivery deferred to outbox sweep'); }
}

/** DTO gui client: chi truong can thiet, khong lo du lieu noi bo. */
function serialize(n) {
  let metadata = null;
  if (n.metadata) {
    try { metadata = typeof n.metadata === 'string' ? JSON.parse(n.metadata) : n.metadata; } catch { metadata = null; }
  }
  return {
    id: asNumericId(n.id),
    event_type: n.event_type,
    category: n.category,
    priority: n.priority,
    title: n.title,
    body: n.body,
    entity_type: n.entity_type,
    entity_id: n.entity_id == null ? null : asNumericId(n.entity_id),
    link: n.link,
    metadata,
    read_at: n.read_at || null,
    created_at: n.created_at,
  };
}

// ---------------------------------------------------------------------------
// Su kien nghiep vu co THAT trong he thong
// ---------------------------------------------------------------------------

/**
 * Approval moi duoc tao => bao cho nguoi duyet hop le (cap + scope).
 * Nguoi de xuat KHONG nhan (ho da biet), va khong ai ngoai scope nhan.
 */
async function onApprovalCreated(conn, { approval, refCode, amount, actorUsername }) {
  const gov = require('../modules/governance/approvals');
  const { resolveScope } = require('./scope');
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  const rd = await db.get('SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?', ['approvals', approval.id]);
  const deptCode = rd ? rd.dept_code : null;

  // Nguoi nhan: co approvals.decide, scope bao phong ban chung tu, VA cap duyet du.
  const candidates = await resolveRecipients(conn, {
    permission: 'approvals.decide', deptCode, excludeUserId: approval.requester,
  });
  const deciders = [];
  for (const uid of candidates) {
    const u = await db.get('SELECT id, role, approval_level FROM users WHERE id=?', [uid]);
    if (!u) continue;
    const lvl = String(u.approval_level || '').trim() || gov.userLevel(null, u.role);
    if (lvl && gov.canDecide(lvl, approval.level)) deciders.push(uid);
  }
  void resolveScope;
  return notify(conn, deciders, {
    eventType: 'approval.created',
    category: 'approval',
    priority: approval.level === 'board' || approval.level === 'ceo' ? 'high' : 'normal',
    title: `Cần duyệt: ${refCode || '#' + approval.ref_id}`,
    body: `${actorUsername || 'Hệ thống'} đề xuất ${approval.ref_type}${amount != null ? ' · ' + BigInt(amount).toLocaleString('vi-VN') + 'đ' : ''} (cấp ${approval.level})`,
    entityType: 'approvals', entityId: approval.id, link: '/approvals',
    metadata: { ref_type: approval.ref_type, ref_id: asNumericId(approval.ref_id), level: approval.level },
    idempotencyKey: `approval.created:${approval.id}`,
  });
}

/** Approval duoc quyet => bao cho NGUOI DE XUAT (chi ho). */
async function onApprovalDecided(conn, { approval, decision, deciderUsername, note }) {
  if (approval.requester == null) return { ids: [], userIds: [] };
  return notify(conn, [approval.requester], {
    eventType: 'approval.' + (decision === 'approved' ? 'approved' : 'rejected'),
    category: 'approval',
    priority: decision === 'approved' ? 'normal' : 'high',
    title: decision === 'approved' ? 'Đề xuất đã được duyệt' : 'Đề xuất bị từ chối',
    body: `${deciderUsername || 'Người duyệt'} ${decision === 'approved' ? 'duyệt' : 'từ chối'} ${approval.ref_type} #${approval.ref_id}${note ? ' · ' + note : ''}`,
    entityType: 'approvals', entityId: approval.id, link: '/approvals',
    metadata: { ref_type: approval.ref_type, ref_id: asNumericId(approval.ref_id), decision },
    idempotencyKey: `approval.${decision}:${approval.id}`,
  });
}

/** Ticket CSKH moi => bao cho CSKH trong phong ban. */
async function onTicketCreated(conn, { ticket, actorUsername }) {
  const rd = await conn.get("SELECT dept_code FROM resource_dept WHERE table_name='tickets' AND record_id=?", [ticket.id]);
  if (!rd?.dept_code) throw new AppError('CONFLICT', 'Chưa xác định được phòng ban của phiếu.', 409);
  // AI OS: su kien dieu hanh khac voi thong bao nguoi dung.
  await require('../modules/ai/orchestrator').emitEvent({
    conn,
    event_type: 'ticket_created', entity_type: 'tickets', entity_id: ticket.id, dept_code: rd.dept_code,
    payload: { code: ticket.code || null, priority: ticket.priority || null },
    dedupe_key: `ticket_created:${ticket.id}`,
  });
  const recipients = await resolveRecipients(conn, { permission: 'cskh.tickets.read', deptCode: rd.dept_code });
  return notify(conn, recipients, {
    eventType: 'ticket.created', category: 'cskh', priority: ticket.priority === 'urgent' ? 'urgent' : 'normal',
    title: `Ticket mới: ${ticket.code || '#' + ticket.id}`,
    body: `${actorUsername || 'Khách'} tạo ticket${ticket.subject ? ': ' + ticket.subject : ''}`,
    entityType: 'tickets', entityId: ticket.id, link: '/cskh',
    idempotencyKey: `ticket.created:${ticket.id}`,
  });
}

/** Van don doi trang thai => bao cho nguoi doc duoc van don trong phong ban. */
async function onShipmentUpdated(conn, { shipment, status, actorUsername }) {
  const scope = await conn.get("SELECT dept_code FROM resource_dept WHERE table_name='shipments' AND record_id=?", [shipment.id]);
  if (!scope?.dept_code) return { ids: [], userIds: [] };
  const recipients = await resolveRecipients(conn, { permission: 'shipments.read', deptCode: scope.dept_code });
  return notify(conn, recipients, {
    eventType: 'shipment.' + (status === 'done' ? 'completed' : status === 'failed' ? 'failed' : 'status_changed'),
    category: 'inventory',
    priority: status === 'failed' ? 'high' : 'normal',
    title: `Vận đơn ${shipment.code || '#' + shipment.id}: ${status}`,
    body: `${actorUsername || 'Hệ thống'} cập nhật trạng thái vận chuyển`,
    entityType: 'shipments', entityId: shipment.id, link: '/ops',
    idempotencyKey: `shipment.${shipment.id}:${shipment.attempt}:${status}`,
  });
}

/** Don hang doi trang thai => bao cho phong ban cua don. */
async function onOrderEvent(conn, { order, event, actorUsername }) {
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  const rd = await db.get('SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?', ['orders', order.id]);
  const recipients = await resolveRecipients(conn, { permission: 'orders.read', deptCode: rd ? rd.dept_code : 'sales' });
  const okEvent = event === 'approved' || event === 'rejected' || event === 'created' || event === 'paid';
  if (!okEvent) return { ids: [], userIds: [] };
  // Khong phat su kien dieu hanh o day: order lifecycle events co DUNG MOT
  // producer duy nhat la common/order-events.js (ghi trong transaction nghiep vu).
  // Phat them tu notify se tao event thu 2 voi dedupe_key khac cho cung su kien.
  return notify(conn, recipients, {
    eventType: 'order.' + event, category: 'order',
    priority: event === 'rejected' ? 'high' : 'normal',
    title: `Đơn ${order.code || '#' + order.id} ${event === 'created' ? 'mới' : event === 'paid' ? 'đã thanh toán' : event === 'approved' ? 'đã duyệt' : 'bị từ chối'}`,
    body: `${actorUsername || 'Hệ thống'} · ${order.amount != null ? BigInt(order.amount).toLocaleString('vi-VN') + 'đ' : ''}`,
    entityType: 'orders', entityId: order.id, link: '/sales',
    idempotencyKey: `order.${event}:${order.id}`,
  });
}

/** Cong no den han / qua han => bao cho tai chinh trong scope. */
async function onDebtDue(conn, { debt, kind = 'due_soon' }) {
  // AI OS: qua han la tin hieu dieu hanh (Central AI se chan doan dong tien).
  const outstanding = BigInt(debt.amount) - BigInt(debt.paid ?? 0);
  if (outstanding < 0n) throw new AppError('DEBT_INVARIANT', 'Số dư công nợ âm.', 409);
  if (kind === 'overdue' && debt.type === 'receivable' && outstanding > 0) {
    await require('../modules/ai/orchestrator').emitEvent({
      conn,
      event_type: 'debt_overdue', entity_type: 'debts', entity_id: debt.id, dept_code: 'finance',
      payload: { code: debt.code || null, amount: outstanding > Number.MAX_SAFE_INTEGER ? String(outstanding) : Number(outstanding) },
      dedupe_key: `debt_overdue:${debt.id}`,
    });
  }
  const recipients = await resolveRecipients(conn, { permission: 'finance.read', deptCode: 'finance' });
  return notify(conn, recipients, {
    eventType: 'debt.' + kind, category: 'order',
    priority: kind === 'overdue' ? 'high' : 'normal',
    title: `Công nợ ${kind === 'overdue' ? 'quá hạn' : 'sắp đến hạn'}: #${debt.id}`,
    body: `${outstanding.toLocaleString('vi-VN')}đ · hạn ${String(debt.due_date || '').slice(0, 10) || 'không rõ'}`,
    entityType: 'debts', entityId: debt.id, link: '/finance',
    metadata: { debt_id: asNumericId(debt.id), type: debt.type || null, due_date: debt.due_date || null },
    // Theo khoan no + moc han + loai: vong quet lap lai khong tao tin trung,
    // nhung khi no chuyen sang qua han thi co tin moi (khac `due_soon`).
    idempotencyKey: `debt.${kind}:${debt.id}:${String(debt.due_date || '').slice(0, 10)}`,
  });
}

/** Ton kho thap => bao cho kho trong scope. */
async function onStockLow(conn, { product, stock, threshold }) {
  // AI OS: ton kho thap la su kien dieu hanh (Supply AI chan doan + de xuat mua).
  await require('../modules/ai/orchestrator').emitEvent({
    conn,
    event_type: 'stock_low', entity_type: 'products', entity_id: product.id || null, dept_code: 'supply',
    payload: { sku: product.sku, stock, threshold },
    // dedupe theo SKU + nguong: cung 1 SKU het hang nhieu lan khong spam.
    dedupe_key: `stock_low:${product.sku}:${require('./db').todayVN()}`,
  });
  const recipients = await resolveRecipients(conn, { permission: 'products.read', deptCode: 'supply' });
  return notify(conn, recipients, {
    eventType: 'stock.low', category: 'inventory', priority: 'normal',
    title: `Tồn kho thấp: ${product.sku}`,
    body: `${product.name || product.sku} còn ${stock} (ngưỡng ${threshold})`,
    // products khoa chinh la sku (khong co id) => giu SKU trong metadata.
    entityType: 'products', entityId: product.id || null, link: '/ops',
    metadata: { sku: product.sku, stock, threshold },
    // Theo ngay: cung SKU het hang nhieu lan trong ngay khong sinh thong bao moi
    // moi vong quet 5 phut (truoc day key co `stock` nen moi thay doi la 1 tin).
    idempotencyKey: `stock.low:${product.sku}:${require('./db').todayVN()}`,
  });
}

module.exports = {
  CATEGORIES, PRIORITY_RANK, roleHas, cleanText, safeLink,
  resolveRecipients, filterByPreferences, notify, flushOutbox, flushAfterCommit, serialize,
  onApprovalCreated, onApprovalDecided, onTicketCreated, onShipmentUpdated, onOrderEvent, onDebtDue, onStockLow,
};
