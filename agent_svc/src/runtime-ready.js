'use strict';

// Probe actual columns, insert sequences and individual rights. Resolving a
// missing relation/column raises an error, which is a failed readiness probe.
const rights = {
  SELECT: {
    products: 'sku name price is_combo is_published sort_order stock_alert',
    product_combos: 'parent_sku child_sku qty', stock_moves: 'product_sku qty',
    promotions: 'title is_active created_at',
    tickets: 'id code status customer_id priority sla_due reopen_count first_response_at',
    orders: 'id customer_id order_date amount status fulfillment_status payment_status',
    customers_public_view: 'id',
    ratings: 'id stars', messages: 'id', audit_log: 'id',
    resource_dept: 'table_name record_id dept_code',
    kb_chunks: 'scope source title body embedding embedding_space status',
  },
  INSERT: {
    tickets: 'code customer_id category subject content status priority sla_due',
    ratings: 'customer_id order_id ticket_id stars comment', messages: 'customer_id direction content channel',
    audit_log: 'actor action table_name record_id old_json new_json',
    resource_dept: 'table_name record_id dept_code owner_employee_id',
  },
  UPDATE: { tickets: 'status assignee first_response_at resolved_at reopen_count' },
};
const required = Object.entries(rights).flatMap(([privilege, tables]) =>
  Object.entries(tables).flatMap(([table, cols]) =>
    cols.split(' ').map(col => ['public.' + table, col, privilege])));
const accounting = [
  'public.agent_budget_reserve(date,text,text,text,text,bigint,bigint,bigint)',
  'public.agent_budget_settle(date,text,text,bigint,bigint,bigint,boolean)',
  'public.agent_budget_release(date,text,text)',
];
const sequences = ['tickets', 'ratings', 'messages', 'audit_log'].map(t => 'public.' + t + '_id_seq');
async function runtimeReady(pool) {
  if (pool.ending || pool.ended || pool.waitingCount >= pool.options?.max) return false;
  const result = await pool.query({
    text: `SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
       AND has_schema_privilege('public','USAGE') AND NOT has_schema_privilege('public','CREATE')
       AND EXISTS (SELECT 1 FROM public.departments WHERE code='cskh')
       AND (SELECT bool_and(has_column_privilege(t, c, p)) FROM unnest($1::text[], $2::text[], $3::text[]) AS cols(t,c,p))
       AND (SELECT bool_and(has_function_privilege(f,'EXECUTE')) FROM unnest($4::text[]) AS funcs(f))
       AND (SELECT bool_and(has_sequence_privilege(s,'USAGE')) FROM unnest($5::text[]) AS seqs(s)) AS ready
      FROM pg_roles WHERE rolname=current_user`,
    values: [0,1,2].map(i => required.map(row => row[i])).concat([accounting, sequences]),
    query_timeout: 1800,
  });
  return result.rows[0]?.ready === true;
}

module.exports = { runtimeReady };
