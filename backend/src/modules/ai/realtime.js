'use strict';
// realtime.js — AI LIFECYCLE -> NOTIFICATION CENTER (SSE) cua nguoi dung.
//
// Nguyen tac:
//   - KHONG phat thang len hub tu giua transaction AI. Thong bao duoc ghi vao
//     `notifications` + `notification_outbox` (idempotent theo idempotency_key),
//     roi flushOutbox() phat sau khi du lieu da commit (giong moi su kien nghiep vu).
//   - KHONG spam: moi su kien AI chi tao 1 thong bao cho 1 nguoi
//     (key = loai:doi tuong:nguoi), chay lai bao nhieu lan cung khong nhan doi.
//   - Chi bao viec CO THAT: task dang mo giao cho nguoi, fallback dang mo,
//     task AI da phuc hoi. Khong bao "AI dang chay binh thuong".
//   - Nguoi nhan theo PERMISSION + SCOPE (notify.resolveRecipients), khong theo UI.

const db = require('../../common/db');
const notify = require('../../common/notify');

const ACTIVE_STATES = "('assigned','accepted','in_progress','blocked','verification_pending','escalated')";

function slaText(iso) {
  if (!iso) return '';
  const diff = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(diff)) return '';
  if (diff < 0) return ` · QUA HAN ${Math.abs(Math.round(diff / 3600000))}h`;
  return ` · con ${Math.round(diff / 3600000)}h`;
}

/**
 * Quet su kien AI gan day va day thong bao con thieu. Idempotent.
 * @returns {{tasks:number, fallback:number, recovery:number, pushed:number}}
 */
async function pumpAiNotifications({ windowDays = 3, limit = 50 } = {}) {
  const since = new Date(Date.now() - windowDays * 86400000).toISOString();
  const out = { tasks: 0, fallback: 0, recovery: 0, pushed: 0 };

  // A) Viec AI giao cho NGUOI cu the (task co assignee_user dang mo).
  const taskRows = await db.query(
    `SELECT id, code, objective, priority, status, sla_due_at, due_at, dept_code, assignee_user
       FROM ai_tasks WHERE assignee_user IS NOT NULL AND status IN ${ACTIVE_STATES} AND created_at >= ?
      ORDER BY id DESC LIMIT ${Number(limit) || 50}`, [since]
  );
  for (const t of taskRows) {
    const r = await notify.notify(db, [Number(t.assignee_user)], {
      eventType: 'ai.task.assigned',
      category: 'system',
      priority: t.priority === 'urgent' ? 'urgent' : (t.priority === 'high' ? 'high' : 'normal'),
      title: `AI giao việc: ${t.code}`,
      body: `${String(t.objective || '').slice(0, 160)}${slaText(t.sla_due_at)}`,
      entityType: 'ai_tasks', entityId: t.id, link: '/role',
      metadata: { task_id: Number(t.id), status: t.status, dept_code: t.dept_code || null, sla_due_at: t.sla_due_at || null },
      idempotencyKey: `ai.task.assigned:${t.id}:${t.assignee_user}`,
    });
    out.tasks += r.ids.length;
  }

  // B) Hang doi nguoi tiep quan dang MO (AI khong xu ly duoc / vuot quyen / tre SLA).
  const fbRows = await db.query(
    `SELECT f.id, f.task_id, f.agent_key, f.reason, f.severity, f.assigned_user, t.dept_code, t.code AS task_code
       FROM ai_fallback f LEFT JOIN ai_tasks t ON t.id = f.task_id
      WHERE f.status='open' AND f.created_at >= ? ORDER BY f.id DESC LIMIT ${Number(limit) || 50}`, [since]
  );
  for (const f of fbRows) {
    // Nguoi duoc chi dinh (neu da co) + nguoi quan ly duoc phong ban lien quan.
    const recipients = await notify.resolveRecipients(db, {
      permission: 'departments.overview.read',
      deptCode: f.dept_code || null,
      extraUserIds: f.assigned_user ? [Number(f.assigned_user)] : [],
    });
    if (!recipients.length) continue;
    const r = await notify.notify(db, recipients, {
      eventType: 'ai.fallback.open',
      category: 'system',
      priority: f.severity === 'urgent' ? 'urgent' : (f.severity === 'high' ? 'high' : 'normal'),
      title: `Cần người tiếp quản${f.task_code ? ': ' + f.task_code : ''}`,
      body: `${String(f.reason || '').slice(0, 180)}`,
      entityType: 'ai_fallback', entityId: f.id, link: '/ai',
      metadata: { fallback_id: Number(f.id), task_id: f.task_id == null ? null : Number(f.task_id), agent_key: f.agent_key || null },
      idempotencyKey: `ai.fallback.open:${f.id}`,
    });
    out.fallback += r.ids.length;
  }

  // C) AI da phuc hoi va dua task tro lai hang doi (doi soat xong, khong lay viec cua nguoi).
  const recRows = await db.query(
    `SELECT e.id, e.task_id, t.code AS task_code, t.dept_code
       FROM ai_task_events e JOIN ai_tasks t ON t.id = e.task_id
      WHERE e.to_status='queued' AND e.actor='orchestrator' AND e.note LIKE 'phuc hoi%'
        AND e.created_at >= ? ORDER BY e.id DESC LIMIT ${Number(limit) || 50}`, [since]
  );
  for (const e of recRows) {
    const recipients = await notify.resolveRecipients(db, { permission: 'departments.overview.read', deptCode: e.dept_code || null });
    if (!recipients.length) continue;
    const r = await notify.notify(db, recipients, {
      eventType: 'ai.recovered',
      category: 'system',
      priority: 'normal',
      title: `AI đã phục hồi: ${e.task_code || '#' + e.task_id}`,
      body: 'Đối soát xong, công việc được đưa lại hàng đợi AI (không ghi đè kết quả của người).',
      entityType: 'ai_tasks', entityId: e.task_id, link: '/ai',
      metadata: { task_id: Number(e.task_id) },
      idempotencyKey: `ai.recovery:${e.id}`,
    });
    out.recovery += r.ids.length;
  }

  if (out.tasks + out.fallback + out.recovery > 0) out.pushed = await notify.flushOutbox();
  return out;
}

module.exports = { pumpAiNotifications, ACTIVE_STATES };
