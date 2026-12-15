// correlate.test.js — Tuong quan nguyen nhan xuyen phong ban (deterministic).
//
// Kiem chung: chi tao cluster khi co bang chung tu >= 2 phong ban, ghi ro mau
// thuan, khong bia so lieu, va khong suy dien khi thieu ma bat buoc.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { correlateFindings, summarizeClusters, scoreCluster } = require('../src/agents/correlate');

const f = (code, dept, extra = {}) => ({ code, dept, severity: 'high', message: `${code} tai ${dept}`, evidence: { n: 1 }, ...extra });

test('co1: kich ban trong de bai — Sales tang don nhung kho thieu, tien thieu, van don ton, ticket tang', () => {
  const agents = {
    sales: { dept: 'sales', findings: [f('low_win_rate', 'sales')] },
    ops: { dept: 'ops', findings: [f('shipments_open', 'ops'), f('stock_low_ops', 'ops')] },
    cskh: { dept: 'cskh', findings: [f('sla_breach', 'cskh')] },
    finance: { dept: 'finance', findings: [f('ar_overdue', 'finance')] },
  };
  const cs = correlateFindings(agents);
  const ids = cs.map((c) => c.id);
  assert.ok(ids.includes('fulfillment_bottleneck'), 'phai noi ops -> cskh');
  assert.ok(ids.includes('cash_constraint'), 'phai noi finance -> supply/ops');
  const fb = cs.find((c) => c.id === 'fulfillment_bottleneck');
  assert.deepEqual([...fb.depts].sort(), ['cskh', 'ops']);
  assert.ok(fb.evidence_codes.includes('shipments_open') && fb.evidence_codes.includes('sla_breach'));
  // Moi cluster deu la de xuat cho nguoi, khong tu thuc thi.
  assert.ok(cs.every((c) => c.needs_human_approval === true));
  // Co owner chiu trach nhiem.
  assert.ok(cs.every((c) => typeof c.owner === 'string' && c.owner.length));
});

test('co2: 1 phong ban duy nhat => khong tao cluster (khong suy dien xuyen phong ban)', () => {
  const agents = { ops: { dept: 'ops', findings: [f('shipments_open', 'ops'), f('sla_breach', 'ops')] } };
  assert.deepEqual(correlateFindings(agents), []);
});

test('co3: thieu ma bat buoc => khong tao cluster', () => {
  const agents = {
    ops: { dept: 'ops', findings: [f('shipments_open', 'ops')] },
    cskh: { dept: 'cskh', findings: [f('low_csat', 'cskh')] },   // khong phai sla_breach
  };
  assert.deepEqual(correlateFindings(agents), []);
});

test('co4: mau thuan duoc ghi nhan va ha do tin cay, khong tu chon mot phia', () => {
  const base = {
    finance: { dept: 'finance', findings: [f('ar_overdue', 'finance')] },
    supply: { dept: 'supply', findings: [f('po_backlog', 'supply')] },
  };
  const clean = correlateFindings(base).find((c) => c.id === 'cash_constraint');
  const conflicted = correlateFindings({
    ...base,
    finance2: { dept: 'finance', findings: [f('ar_healthy', 'finance')] },
  }).find((c) => c.id === 'cash_constraint');
  assert.deepEqual(clean.conflicts, []);
  assert.equal(conflicted.conflicts.length, 1);
  assert.equal(conflicted.conflicts[0].code, 'ar_healthy');
  assert.ok(conflicted.confidence.score < clean.confidence.score, 'mau thuan phai ha do tin cay');
});

test('co5: khong co evidence so lieu => do tin cay thap hon', () => {
  const withEv = scoreCluster({ matchedRequired: 1, totalRequired: 1, matchedOptional: 0, depts: ['a', 'b'], hasEvidence: true, hasConflict: false });
  const noEv = scoreCluster({ matchedRequired: 1, totalRequired: 1, matchedOptional: 0, depts: ['a', 'b'], hasEvidence: false, hasConflict: false });
  assert.ok(withEv.score > noEv.score);
  assert.ok(withEv.score <= 0.95, 'khong bao gio 100% tu du lieu gián tiep');
});

test('co6: ghi ro bang chung con thieu de xac nhan', () => {
  const agents = {
    ops: { dept: 'ops', findings: [f('shipments_open', 'ops')] },
    cskh: { dept: 'cskh', findings: [f('sla_breach', 'cskh')] },
  };
  const c = correlateFindings(agents).find((x) => x.id === 'fulfillment_bottleneck');
  assert.ok(c.missing_evidence.includes('stock_low'), 'phai liet ke bang chung con thieu');
  assert.ok(String(c.confirm_with).length > 0, 'phai co cach xac nhan');
});

test('co7: summarizeClusters khong lam lo payload lon, giu ma bang chung', () => {
  const agents = {
    ops: { dept: 'ops', findings: [f('shipments_open', 'ops')] },
    cskh: { dept: 'cskh', findings: [f('sla_breach', 'cskh')] },
  };
  const s = summarizeClusters(correlateFindings(agents));
  assert.ok(s.length >= 1);
  assert.ok(s[0].evidence_codes.length >= 2);
  assert.equal(s[0].evidence, undefined, 'tom tat khong mang evidence chi tiet');
});
