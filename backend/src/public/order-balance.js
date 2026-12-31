const {get} = require('../common/db');
const {AppError} = require('../common/errors');

// Both account history and public lookup use the same receivable and held funds.
async function orderBalance(order) {
  // Compute in PostgreSQL NUMERIC. A queued refund is not another payment.
  const row = await get(`SELECT balances.*, amount-paid-held AS due FROM (
    SELECT o.amount,o.status,o.payment_status,o.fulfillment_status,o.customer_id,
      (SELECT COALESCE(SUM(p.amount),0) FROM payments p JOIN debts d ON d.id=p.debt_id
        WHERE p.order_id=o.id AND d.order_id=o.id AND d.type='receivable') AS paid,
      EXISTS (SELECT 1 FROM payments p LEFT JOIN debts d ON d.id=p.debt_id
        WHERE p.order_id=o.id AND (d.order_id IS DISTINCT FROM o.id
          OR (d.type='receivable' AND d.customer_id IS DISTINCT FROM o.customer_id))) AS invalid_link,
      EXISTS (SELECT 1 FROM debts d WHERE d.order_id=o.id AND d.type='receivable' AND (
        (d.customer_id IS DISTINCT FROM o.customer_id AND (d.status<>'cancelled' OR d.paid<>0))
        OR d.paid IS DISTINCT FROM (SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.debt_id=d.id)
        OR EXISTS (SELECT 1 FROM payments p WHERE p.debt_id=d.id AND p.order_id IS DISTINCT FROM o.id)
      )) AS invalid_debt,
      (SELECT COALESCE(SUM(amount),0) FROM unallocated_payments WHERE order_id=o.id AND status='held') AS held,
      (SELECT COALESCE(SUM(amount),0) FROM unallocated_payments WHERE order_id=o.id AND status='refund_queued')
        + (SELECT COALESCE(SUM(amount),0) FROM refund_settlement_evidence
           WHERE order_id=o.id AND (NOT verified OR evidence_type='ledger_only')) AS queued
    FROM orders o WHERE o.id=?) balances`, [order.id]);
  if (!row || String(row.customer_id) !== String(order.customer_id) || row.status !== order.status || row.payment_status !== order.payment_status ||
      row.fulfillment_status !== order.fulfillment_status || String(row.amount) !== String(order.amount))
    throw new AppError('CONFLICT','Trạng thái đơn đã thay đổi. Vui lòng cập nhật lại.',409);
  const payment = row.payment_status || row.status;
  if (row.invalid_link || row.invalid_debt ||
      ![row.paid,row.amount,row.held,row.queued].every(v => Number.isSafeInteger(v) && v >= 0) ||
      row.paid > row.amount || (payment === 'paid' && row.paid !== row.amount) ||
      (payment === 'partial' && (!row.paid || row.paid >= row.amount)) ||
      (['unpaid','refunded'].includes(payment) && row.paid !== 0))
    throw new AppError('BALANCE_INVALID','Cần đối chiếu số tiền của đơn hàng.',409);
  const closed = ['cancelled','rejected'].includes(order.fulfillment_status || order.status);
  const refunded = (order.payment_status || order.status) === 'refunded';
  const reason = closed ? 'Đơn đã hủy hoặc bị từ chối' : refunded ? 'Đã ghi nhận yêu cầu hoàn tiền'
    : row.queued > 0 ? 'Đang đối chiếu khoản hoàn tiền. Vui lòng không chuyển thêm.'
    : row.due < 0 ? 'Tiền đang đối soát vượt số còn phải trả. Vui lòng không chuyển thêm.' : null;
  return {paid:row.paid,held_amount:row.held,refund_queued:row.queued,remain:reason ? 0 : row.due,remain_reason:reason};
}
module.exports = {orderBalance};
