'use strict';

const db = require('../../common/db');
const { AppError } = require('../../common/errors');
const { resolveScope } = require('../../common/scope');
const { optionalDate, reqIntPos } = require('../../common/validate');
const { APPROVED_REVENUE_SQL, GROSS_REVENUE_SQL, REFUNDED_REVENUE_SQL } = require('./service');

function requiredDay(query, field) {
  const day = optionalDate(query, field);
  if (!day || day !== query[field]) {
    throw new AppError('VALIDATION', 'Cần ngày theo định dạng YYYY-MM-DD', 400, { fields: [field] });
  }
  return day;
}

// orders.order_date is already a Vietnamese business DATE (todayVN). Compare
// dates directly so the index is usable and the session time zone is irrelevant.
function approvedOrders(user, from, to, predicate = APPROVED_REVENUE_SQL) {
  const scope = resolveScope(user);
  if (scope.denied || !['all', 'dept', 'own'].includes(scope.scopeRead) ||
      (!scope.allDepts && !scope.depts.length)) {
    throw new AppError('FORBIDDEN', 'Không xác định được phạm vi đơn hàng', 403);
  }
  const params = [];
  let joins = '';
  // scope_read=all alone only covers administrative data, not sales.
  if (!scope.allDepts) {
    joins = `JOIN resource_dept rd ON rd.table_name='orders' AND rd.record_id=o.id
               AND rd.dept_code=ANY(?::text[])`;
    params.push(scope.depts);
    if (scope.scopeRead === 'own') {
      if (!user.employee_code) throw new AppError('FORBIDDEN', 'Chưa xác định được nhân viên', 403);
      // Keep employees.status out of the canonical revenue predicate's scope.
      joins += ` AND rd.owner_employee_id=o.employee_id
                 AND EXISTS (SELECT 1 FROM employees e WHERE e.id=o.employee_id
                             AND e.dept_code=rd.dept_code AND e.code=?)`;
      params.push(user.employee_code);
    }
  }
  return {
    sql: `FROM orders o ${joins}
          WHERE o.order_date BETWEEN ?::date AND ?::date AND ${predicate}`,
    params: [...params, from, to],
  };
}

async function daily(user, query) {
  const from = requiredDay(query, 'from');
  const to = requiredDay(query, 'to');
  const length = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  if (length < 1 || length > 366) {
    throw new AppError('VALIDATION', 'Khoảng ngày phải từ 1 đến 366 ngày', 400, { fields: ['from', 'to'] });
  }
  const { sql, params } = approvedOrders(user, from, to, GROSS_REVENUE_SQL);
  // Generate zeroes only in the successful aggregate. Cast money to text before
  // the driver's BIGINT/NUMERIC parsers can round it through a JavaScript Number.
  const result = await db.get(
    `WITH daily AS (
       SELECT o.order_date, SUM(o.amount) FILTER (WHERE ${APPROVED_REVENUE_SQL}) AS revenue, COUNT(*) FILTER (WHERE ${APPROVED_REVENUE_SQL}) AS orders,
              SUM(o.amount) AS gross, SUM(o.amount) FILTER (WHERE ${REFUNDED_REVENUE_SQL}) AS refunded
       ${sql} GROUP BY o.order_date
     ), calendar AS (
       SELECT ?::date + n AS day FROM generate_series(0, ?::int) AS series(n)
     )
     SELECT json_agg(json_build_object(
              'day', to_char(c.day, 'YYYY-MM-DD'),
              'revenue', COALESCE(d.revenue, 0)::text,
              'netRevenue', COALESCE(d.revenue, 0)::text,
              'grossRevenue', COALESCE(d.gross, 0)::text,
              'refundedRevenue', COALESCE(d.refunded, 0)::text,
              'orders', COALESCE(d.orders, 0)
            ) ORDER BY c.day) AS days,
            COALESCE(SUM(d.revenue), 0)::text AS revenue,
            COALESCE(SUM(d.revenue), 0)::text AS "netRevenue",
            COALESCE(SUM(d.gross), 0)::text AS "grossRevenue",
            COALESCE(SUM(d.refunded), 0)::text AS "refundedRevenue",
            COALESCE(SUM(d.orders), 0) AS orders
     FROM calendar c LEFT JOIN daily d ON d.order_date=c.day`,
    [...params, from, length - 1]
  );
  if (!Array.isArray(result?.days) || result.days.length !== length) {
    throw new AppError('INTERNAL', 'Dữ liệu doanh thu chưa đầy đủ', 500);
  }
  return { from, to, ...result };
}

async function orders(user, query) {
  const day = requiredDay(query, 'day');
  const limit = reqIntPos(query, 'limit', { optional: true }) ?? 50;
  const offset = reqIntPos(query, 'offset', { optional: true, allowZero: true }) ?? 0;
  if (limit > 100 || offset > 1000000) {
    throw new AppError('VALIDATION', 'Giới hạn tối đa 100 đơn mỗi trang và offset 1000000', 400);
  }
  const { sql, params } = approvedOrders(user, day, day);
  // Count the same snapshot even when the requested page is empty. Materialize
  // only eligible IDs, then load the selected columns for the bounded page.
  const result = await db.get(
    `WITH eligible AS (SELECT o.id ${sql}),
          page AS (SELECT id FROM eligible ORDER BY id DESC LIMIT ? OFFSET ?)
     SELECT (SELECT COUNT(*) FROM eligible) AS total,
            COALESCE(json_agg(json_build_object(
              'id', o.id::text, 'code', o.code, 'order_date', to_char(o.order_date, 'YYYY-MM-DD'),
              'amount', o.amount::text, 'payment_status', o.payment_status,
              'fulfillment_status', o.fulfillment_status, 'status', o.status
            ) ORDER BY o.id DESC), '[]'::json) AS rows
     FROM page p JOIN orders o ON o.id=p.id`,
    [...params, limit, offset]
  );
  if (!Array.isArray(result?.rows) || result.rows.length !== Math.max(0, Math.min(limit, result.total - offset))) {
    throw new AppError('INTERNAL', 'Dữ liệu đơn hàng chưa đầy đủ', 500);
  }
  return result;
}

module.exports = { daily, orders };
