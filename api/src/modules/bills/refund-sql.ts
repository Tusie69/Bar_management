/**
 * Hai phép trừ mà mọi câu đọc bill phải dùng sau khi có hoàn tiền từng món (đợt 4). File chỉ có chuỗi SQL, để module nào cũng nhập
 * được mà không kéo theo module bill.
 */

/**
 * Số phần của một dòng `bill_line_sources` còn nằm trên bill: số lúc xuất bill trừ số đã hoàn ở CHÍNH dòng bill đó. Một dòng đơn có
 * thể nằm trên nhiều bill đã tách, nên không trừ theo cả dòng đơn.
 *
 * Hoàn món giảm `net_quantity` của dòng đơn và số này cùng một lượng, nên phần chưa lên bill và bill chưa thu không đổi.
 */
export const billedQuantitySql = (source: string): string =>
  `(${source}.quantity - (SELECT IFNULL(SUM(rfl.quantity), 0) FROM bill_refund_lines AS rfl
      WHERE rfl.bill_line_id = ${source}.bill_line_id AND rfl.order_line_id = ${source}.order_line_id))`

type RefundColumn = 'amount_vnd' | 'subtotal_vnd' | 'vat_vnd' | 'rounding_vnd'

const refundedOf = (row: string, billId: 'id' | 'bill_id', column: RefundColumn): string =>
  `(SELECT IFNULL(SUM(rf.${column}), 0) FROM bill_refunds AS rf WHERE rf.venue_id = ${row}.venue_id AND rf.bill_id = ${row}.${billId})`

/** Tổng đã hoàn của một bill, theo cột tiền muốn đọc. */
export const refundedSql = (bill: string, column: RefundColumn = 'amount_vnd'): string => refundedOf(bill, 'id', column)

/**
 * Số tiền của bill trong báo cáo: bill đã thu thì trừ các lần hoàn, ở ngày của BILL. Bill đã huỷ giữ số lúc thu, vì nó không nằm
 * trong doanh thu và cột đó dùng để tra lại.
 */
export const netBillSql = (bill: string, column: 'total_vnd' | 'subtotal_vnd' | 'vat_vnd' | 'rounding_adjustment_vnd' = 'total_vnd'): string => {
  const refund = ({ total_vnd: 'amount_vnd', subtotal_vnd: 'subtotal_vnd', vat_vnd: 'vat_vnd', rounding_adjustment_vnd: 'rounding_vnd' } as const)[column]
  return `(CAST(${bill}.${column} AS SIGNED) - IF(${bill}.status = 'PAID', ${refundedSql(bill, refund)}, 0))`
}

/** Tiền của một lần thu còn hiệu lực (`CAPTURED`) sau khi trừ các lần hoàn của bill. */
export const netCapturedSql = (payment: string): string => `(${payment}.amount_vnd - ${refundedOf(payment, 'bill_id', 'amount_vnd')})`
