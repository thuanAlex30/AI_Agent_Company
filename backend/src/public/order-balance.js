const {get} = require('../common/db');

// Both account history and public lookup use the same receivable and held funds.
async function orderBalance(order) {
  const row = await get(`SELECT
    (SELECT COALESCE(SUM(paid),0) FROM debts WHERE order_id=? AND type='receivable') AS paid,
    (SELECT COALESCE(SUM(amount),0) FROM unallocated_payments WHERE order_id=? AND status IN ('held','refund_queued')) AS held`,
    [order.id,order.id]);
  const paid = Number(row.paid);
  const held = Number(row.held);
  const closed = ['cancelled','rejected'].includes(order.fulfillment_status || order.status);
  const refunded = (order.payment_status || order.status) === 'refunded';
  return {paid,held_amount:held,remain:closed || refunded ? 0 : Math.max(0,Number(order.amount)-paid-held),
    remain_reason: closed ? 'Đơn đã hủy hoặc bị từ chối' : refunded ? 'Đã ghi nhận yêu cầu hoàn tiền' : null};
}
module.exports = {orderBalance};
