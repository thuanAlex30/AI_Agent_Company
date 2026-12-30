const {get} = require('../common/db');
const {AppError} = require('../common/errors');

// Both account history and public lookup use the same receivable and held funds.
async function orderBalance(order) {
  // Compute in PostgreSQL NUMERIC. A queued refund is not another payment.
  const row = await get(`SELECT balances.*, amount-paid-held AS due FROM (
    SELECT o.amount,o.status,o.payment_status,o.fulfillment_status,
      (SELECT COALESCE(SUM(paid),0) FROM debts WHERE order_id=o.id AND type='receivable') AS paid,
      (SELECT COALESCE(SUM(amount),0) FROM unallocated_payments WHERE order_id=o.id AND status='held') AS held,
      (SELECT COALESCE(SUM(amount),0) FROM unallocated_payments WHERE order_id=o.id AND status='refund_queued') AS queued
    FROM orders o WHERE o.id=?) balances`, [order.id]);
  if (!row || row.status !== order.status || row.payment_status !== order.payment_status ||
      row.fulfillment_status !== order.fulfillment_status || String(row.amount) !== String(order.amount))
    throw new AppError('CONFLICT','Trạng thái đơn đã thay đổi. Vui lòng cập nhật lại.',409);
  if (row.paid < 0 || row.held < 0 || row.queued < 0 || BigInt(row.paid) > BigInt(row.amount))
    throw new AppError('BALANCE_INVALID','Cần đối chiếu số tiền của đơn hàng.',409);
  const closed = ['cancelled','rejected'].includes(order.fulfillment_status || order.status);
  const refunded = (order.payment_status || order.status) === 'refunded';
  const reason = closed ? 'Đơn đã hủy hoặc bị từ chối' : refunded ? 'Đã ghi nhận yêu cầu hoàn tiền'
    : row.due < 0 ? 'Tiền đang đối soát vượt số còn phải trả. Vui lòng không chuyển thêm.' : null;
  return {paid:row.paid,held_amount:row.held,refund_queued:row.queued,remain:reason ? 0 : row.due,remain_reason:reason};
}
module.exports = {orderBalance};
