// revenue.js — [L8] dinh nghia DOANH THU dung chung cho toan he thong.
//
// agent_svc la service rieng (khong import duoc backend), nen dinh nghia duoc
// giu DONG NHAT voi `backend/src/modules/sales/service.js::APPROVED_REVENUE_SQL`
// va test `backend/tests/l8-revenue-single-source.test.js` kiem tra 2 chuoi
// GIONG HET nhau. Sua o 1 noi => test FAIL.
//
// Quy tac: chi tinh don DA DUYET (fulfillment_status da qua pending_approval).
// Fallback theo cot `status` cu cho dong chua backfill fulfillment_status.
const APPROVED_REVENUE_SQL =
  "(fulfillment_status IN ('approved','in_progress','delivered')"
  + " OR (fulfillment_status IS NULL AND status NOT IN ('cancelled','refunded','draft','pending_approval')))";

module.exports = { APPROVED_REVENUE_SQL };
