-- 010_backfill_scope_gaps.sql (PostgreSQL)
-- Noi dung giong ban SQLite: moi cau INSERT ... SELECT da co WHERE NOT EXISTS
-- truoc ON CONFLICT nen PostgreSQL khong bi mo ho ON cua JOIN vs ON CONFLICT.
-- [L1] BACKFILL cac dong nghiep vu THIEU `resource_dept` sau migration 006.
--
-- VAN DE: 006 chi chay 1 lan cho du lieu cu. Du lieu tao SAU do tu cac
-- duong chua gan scope (storefront: orders/customers/order_items/tickets/
-- service_requests) van khong co dong `resource_dept` => `assertBusinessScope`
-- FAIL-CLOSED tra 403 va `scopedList` khong bao gio hien thi.
--
-- FIX: quet lai MOI bang nghiep vu, chi chen dong CON THIEU
-- (`WHERE NOT EXISTS (...)`), khong ghi de phong ban da gan. Idempotent.
-- Thu tu suy ra: tu bang cha (orders -> order_items/shipments/debts/payments),
-- con lai dung fallback cua DEPT_RULES (src/common/scope.js).
--
-- `CROSS JOIN (SELECT code FROM departments WHERE code='<fallback>')`: DB rong
-- chua seed => 0 dong (khong loi FK). `WHERE true` o cuoi moi cau: tach ro
-- `ON CONFLICT` voi `ON` cua JOIN tren PostgreSQL.

-- --------------------------------------------------------------- customers
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'customers', c.id, COALESCE(ed.code, fb.code), c.owner_employee_id
FROM customers c
LEFT JOIN (SELECT e.id AS emp_id, d.code FROM employees e JOIN departments d ON d.code = e.dept_code) ed
       ON ed.emp_id = c.owner_employee_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'sales') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'customers' AND rd.record_id = c.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ------------------------------------------------------------------- leads
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'leads', l.id, COALESCE(ed.code, fb.code), l.owner_employee_id
FROM leads l
LEFT JOIN (SELECT e.id AS emp_id, d.code FROM employees e JOIN departments d ON d.code = e.dept_code) ed
       ON ed.emp_id = l.owner_employee_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'sales') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'leads' AND rd.record_id = l.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ------------------------------------------------------------------ orders
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'orders', o.id, COALESCE(ed.code, fb.code), o.employee_id
FROM orders o
LEFT JOIN (SELECT e.id AS emp_id, d.code FROM employees e JOIN departments d ON d.code = e.dept_code) ed
       ON ed.emp_id = o.employee_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'sales') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'orders' AND rd.record_id = o.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ------------------------------------------------------------- order_items
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'order_items', oi.id, COALESCE(od.dept_code, fb.code), NULL
FROM order_items oi
LEFT JOIN orders o ON o.id = oi.order_id
LEFT JOIN resource_dept od ON od.table_name = 'orders' AND od.record_id = o.id
CROSS JOIN (SELECT code FROM departments WHERE code = 'sales') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'order_items' AND rd.record_id = oi.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ---------------------------------------------------------------- shipments
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'shipments', s.id, COALESCE(od.dept_code, fb.code), NULL
FROM shipments s
LEFT JOIN resource_dept od ON od.table_name = 'orders' AND od.record_id = s.order_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'supply') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'shipments' AND rd.record_id = s.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- -------------------------------------------------------------------- debts
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'debts', d.id, COALESCE(od.dept_code, fb.code), NULL
FROM debts d
LEFT JOIN resource_dept od ON od.table_name = 'orders' AND od.record_id = d.order_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'finance') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'debts' AND rd.record_id = d.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ----------------------------------------------------------------- payments
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'payments', p.id, COALESCE(dd.dept_code, fb.code), NULL
FROM payments p
LEFT JOIN debts d ON d.id = p.debt_id
LEFT JOIN resource_dept dd ON dd.table_name = 'debts' AND dd.record_id = d.id
CROSS JOIN (SELECT code FROM departments WHERE code = 'finance') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'payments' AND rd.record_id = p.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ----------------------------------------------------------------- tickets
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'tickets', t.id, COALESCE(cd.dept_code, fb.code), NULL
FROM tickets t
LEFT JOIN resource_dept cd ON cd.table_name = 'customers' AND cd.record_id = t.customer_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'cskh') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'tickets' AND rd.record_id = t.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- --------------------------------------------------------- service_requests
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'service_requests', s.id, COALESCE(cd.dept_code, fb.code), NULL
FROM service_requests s
LEFT JOIN resource_dept cd ON cd.table_name = 'customers' AND cd.record_id = s.customer_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'cskh') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'service_requests' AND rd.record_id = s.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ---------------------------------------------------------------- ratings
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'ratings', r.id, COALESCE(cd.dept_code, fb.code), NULL
FROM ratings r
LEFT JOIN resource_dept cd ON cd.table_name = 'customers' AND cd.record_id = r.customer_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'cskh') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'ratings' AND rd.record_id = r.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- -------------------------------------------------------------- approvals
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'approvals', a.id, fb.code, NULL
FROM approvals a
CROSS JOIN (SELECT code FROM departments WHERE code = 'ceo') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'approvals' AND rd.record_id = a.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ------------------------------------------- transactions/expenses/reminder
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT t.tbl, t.id, fb.code, NULL
FROM (
  SELECT 'transactions' AS tbl, id FROM transactions
  UNION ALL SELECT 'expenses', id FROM expenses
  UNION ALL SELECT 'reminder_log', id FROM reminder_log
) t
CROSS JOIN (SELECT code FROM departments WHERE code = 'finance') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = t.tbl AND rd.record_id = t.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ---------------------------------------------------------- supply/qa/khac
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT t.tbl, t.id, fb.code, NULL
FROM (
  SELECT 'stock_moves' AS tbl, id FROM stock_moves
  UNION ALL SELECT 'purchase_orders', id FROM purchase_orders
  UNION ALL SELECT 'suppliers', id FROM suppliers
) t
CROSS JOIN (SELECT code FROM departments WHERE code = 'supply') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = t.tbl AND rd.record_id = t.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT t.tbl, t.id, fb.code, NULL
FROM (
  SELECT 'qa_checks' AS tbl, id FROM qa_checks
  UNION ALL SELECT 'product_features', id FROM product_features
) t
CROSS JOIN (SELECT code FROM departments WHERE code = 'qa') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = t.tbl AND rd.record_id = t.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT t.tbl, t.id, fb.code, NULL
FROM (
  SELECT 'campaigns' AS tbl, id FROM campaigns
  UNION ALL SELECT 'risks', id FROM risks
) t
CROSS JOIN (SELECT code FROM departments WHERE code = 'marketing') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = t.tbl AND rd.record_id = t.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'it_incidents', id, fb.code, NULL
FROM it_incidents
CROSS JOIN (SELECT code FROM departments WHERE code = 'it') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'it_incidents' AND rd.record_id = it_incidents.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

-- ------------------------------------------------------- quotes / contracts
INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'quotes', q.id, COALESCE(cd.dept_code, fb.code), NULL
FROM quotes q
LEFT JOIN resource_dept cd ON cd.table_name = 'customers' AND cd.record_id = q.customer_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'sales') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'quotes' AND rd.record_id = q.id)
ON CONFLICT(table_name, record_id) DO NOTHING;

INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
SELECT 'contracts', ct.id, COALESCE(cd.dept_code, fb.code), NULL
FROM contracts ct
LEFT JOIN resource_dept cd ON cd.table_name = 'customers' AND cd.record_id = ct.customer_id
CROSS JOIN (SELECT code FROM departments WHERE code = 'sales') fb
WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name = 'contracts' AND rd.record_id = ct.id)
ON CONFLICT(table_name, record_id) DO NOTHING;
