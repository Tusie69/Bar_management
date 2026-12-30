/** Các lần hoàn tiền từng món của một hay nhiều bill, để hiện ở bill, ở "Bill đã thu" và ở báo cáo. */
import type { RowDataPacket } from 'mysql2/promise'

import type { ReturnKind } from '../orders/order.model.js'
import type { QueryExecutor, VenueScope } from '../venues/venue-config.js'
import type { RefundMethod } from './void.repository.js'

export interface BillRefundItemView {
  orderLineId: number
  itemName: string
  variantDisplayName: string
  quantity: number
  returnKind: ReturnKind
}

export interface BillRefundView {
  id: number
  billId: number
  billCode: string
  /** Ca đang chạy lúc hoàn, có thể sau ngày của bill. */
  businessDate: string
  method: RefundMethod
  amountVnd: number
  reason: string
  refundedBy: string
  refundedAt: string
  items: BillRefundItemView[]
}

const iso = (value: Date | string) => (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
const dateOnly = (value: Date | string) => (value instanceof Date ? value.toISOString() : value).slice(0, 10)

/** Theo bill, lần hoàn cũ đứng trước. Bill chưa hoàn lần nào thì không có trong kết quả. */
export async function readRefunds(
  executor: QueryExecutor, scope: VenueScope, billIds: readonly number[],
): Promise<Map<number, BillRefundView[]>> {
  const result = new Map<number, BillRefundView[]>()
  if (!billIds.length) return result
  const [rows] = await executor.execute<(RowDataPacket & {
    id: number | string
    bill_id: number | string
    bill_code: string
    business_date: Date | string
    method: RefundMethod
    amount_vnd: number | string
    reason: string
    refunded_by: string
    refunded_at: Date | string
    order_line_id: number | string
    item_name: string
    variant_display_name: string
    quantity: number | string
    return_kind: ReturnKind
  })[]>(
    `SELECT r.id, r.bill_id, b.bill_code, r.business_date, r.method, r.amount_vnd, r.reason, u.display_name AS refunded_by,
            r.refunded_at, rl.order_line_id, bl.item_name, bl.variant_display_name, rl.quantity, c.return_kind
       FROM bill_refunds AS r
       JOIN bills AS b ON b.venue_id = r.venue_id AND b.id = r.bill_id
       JOIN users AS u ON u.id = r.refunded_by_user_id
       JOIN bill_refund_lines AS rl ON rl.venue_id = r.venue_id AND rl.refund_id = r.id
       JOIN bill_lines AS bl ON bl.id = rl.bill_line_id
       JOIN sales_order_cancellations AS c ON c.venue_id = rl.venue_id AND c.id = rl.cancellation_id
      WHERE r.organization_id = ? AND r.venue_id = ? AND r.bill_id IN (${billIds.map(() => '?').join(', ')})
      ORDER BY r.id, rl.id`,
    [scope.organizationId, scope.venueId, ...billIds],
  )
  for (const row of rows) {
    const billId = Number(row.bill_id)
    const refunds = result.get(billId) ?? []
    result.set(billId, refunds)
    let refund = refunds.at(-1)
    if (refund?.id !== Number(row.id)) {
      refund = {
        id: Number(row.id), billId, billCode: row.bill_code, businessDate: dateOnly(row.business_date), method: row.method,
        amountVnd: Number(row.amount_vnd), reason: row.reason, refundedBy: row.refunded_by, refundedAt: iso(row.refunded_at), items: [],
      }
      refunds.push(refund)
    }
    refund.items.push({
      orderLineId: Number(row.order_line_id), itemName: row.item_name, variantDisplayName: row.variant_display_name,
      quantity: Number(row.quantity), returnKind: row.return_kind,
    })
  }
  return result
}

export const refundedTotal = (refunds: readonly BillRefundView[] | undefined): number =>
  (refunds ?? []).reduce((sum, refund) => sum + refund.amountVnd, 0)
