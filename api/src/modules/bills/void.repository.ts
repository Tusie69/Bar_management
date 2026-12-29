/**
 * Đợt 3, Việc 2 (Q38, Q61) — huỷ bill đã thu và hoàn tiền.
 *
 * Bill thành `VOIDED`, lần thu thành `REFUNDED`, món quay về "chưa lên bill" của đúng lượt cũ. Lượt đã đóng thì khoản này
 * hiện ở danh sách "chưa thu"; không bao giờ mở lại lượt và không gắn lại vào bàn, vì bàn có thể đã có khách khác.
 *
 * Doanh thu trừ ở ngày của BILL (báo cáo chỉ cộng bill `PAID`). Tiền hoàn thì ghi vào ca đang chạy lúc huỷ.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { hasPermission } from '../../auth/auth.service.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { tableCodesSql } from '../reports/report-sql.js'
import { socialLabelSql, socialVisitSql } from '../tables/social-table.js'
import type { PaymentMethod, ReceivingAccount } from './bill.model.js'
import { openCashShiftId } from './cash-drawer.repository.js'
import { cancelDebtOfBill } from './debt.repository.js'
import { requirePaymentFeature } from './payment-features.js'
import { logPaymentAction } from './payment-log.js'
import { bumpVenue, lockBill, type LockedBillRow } from './payment.repository.js'
import { inTransaction } from './transaction.js'
import { mayRefundItems } from './refund-access.js'
import { readRefunds, refundedTotal, type BillRefundView } from './refund-history.js'
import { assertWithinVoidWindow, currentBusinessDate, isManager } from './void-window.js'

export type RefundMethod = 'CASH' | 'BANK_TRANSFER' | 'CARD' | 'DEBT_CANCEL'

export interface VoidBillInput {
  billId: number
  refundMethod: RefundMethod
  reason: string
  idempotencyKey: string
}

export interface BillVoidView {
  billId: number
  billCode: string
  visitId: number
  tableLabel: string
  refundMethod: RefundMethod
  refundAmountVnd: number
  reason: string
  businessDate: string
  voidedBy: string
  voidedAt: string
}

const iso = (value: Date | string) => (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
const dateOnly = (value: Date | string) => (value instanceof Date ? value.toISOString() : value).slice(0, 10)

export async function voidPaidBill(
  actor: AuthenticatedActor, input: VoidBillInput, transaction?: PoolConnection,
): Promise<BillVoidView> {
  // Đọc cấu hình bằng kết nối khác: lệnh đọc đầu tiên của transaction phải là khoá lượt khách (xem `lockBill`).
  await requirePaymentFeature(actor, 'voidPaid')
  const currentDate = await currentBusinessDate(actor)
  return inTransaction(transaction, async (connection) => {
    const bill = await lockBill(connection, actor, input.billId)
    await assertWithinVoidWindow(actor, dateOnly(bill.business_date), currentDate)
    await assertNotGrouped(connection, actor, input.billId)
    if (await voidLockedBill(connection, actor, bill, input, currentDate) === 0) throw fullyRefunded(bill.bill_code)
    await bumpVenue(connection, actor)
    return (await readVoid(connection, actor, input.billId))!
  })
}

/** Bill thu chung thì khách đã trả một lần cho cả nhóm: chỉ huỷ được cả lần thu. */
async function assertNotGrouped(connection: PoolConnection, actor: AuthenticatedActor, billId: number): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { collection_group_id: number | string })[]>(
    `SELECT collection_group_id FROM bill_payments
      WHERE venue_id = ? AND bill_id = ? AND status = 'CAPTURED' AND collection_group_id IS NOT NULL`,
    [actor.venueId, billId],
  )
  if (!rows[0]) return
  throw new AppError(409, 'BILL_IN_GROUP', 'Bill này thu chung với bill khác. Huỷ cả lần thu chung.', {
    groupId: Number(rows[0].collection_group_id),
  })
}

export const fullyRefunded = (billCode: string) =>
  new AppError(409, 'BILL_FULLY_REFUNDED', `Bill ${billCode} đã hoàn hết tiền từng món, không còn gì để huỷ.`)

/**
 * Phần chung cho huỷ một bill và huỷ cả lần thu chung. Bill và lượt khách phải đang được khoá. Trả về số tiền trả lại: phần còn lại
 * sau các lần hoàn từng món, có thể bằng 0 với một bill trong lần thu chung.
 */
export async function voidLockedBill(
  connection: PoolConnection, actor: AuthenticatedActor, bill: LockedBillRow, input: VoidBillInput, currentDate: string,
): Promise<number> {
  const billId = Number(bill.id)
  if (bill.status === 'VOIDED') {
    const done = await readVoid(connection, actor, billId)
    throw new AppError(409, 'BILL_ALREADY_VOIDED', 'Bill này đã được huỷ.', {
      billCode: bill.bill_code, ...(done ? { voidedBy: done.voidedBy, voidedAt: done.voidedAt } : {}),
    })
  }
  const [payments] = await connection.execute<(RowDataPacket & {
    id: number | string
    method: PaymentMethod
    amount_vnd: number | string
    confirmed_at: Date | string
    confirmed_by_user_id: number | string
  })[]>(
    `SELECT id, method, amount_vnd, confirmed_at, confirmed_by_user_id FROM bill_payments
      WHERE venue_id = ? AND bill_id = ? AND status = 'CAPTURED' FOR UPDATE`,
    [actor.venueId, billId],
  )
  const payment = payments[0]
  if (bill.status !== 'PAID' || !payment) {
    throw new AppError(409, 'BILL_NOT_PAID', 'Chỉ huỷ được bill đã thu tiền.', { status: bill.status })
  }
  assertRefundMethod(payment.method, input.refundMethod)
  if (payment.method === 'CREDIT') await cancelDebtOfBill(connection, actor, Number(payment.id))

  const [places] = await connection.execute<(RowDataPacket & { label: string | null })[]>(
    // Khách đứng ghi số thứ tự, không ghi tên khách: dòng này còn đi vào nhật ký.
    `SELECT IF(${socialVisitSql('v')}, CONCAT('Khách đứng ', v.social_no), ${tableCodesSql('v')}) AS label
       FROM visits AS v WHERE v.organization_id = ? AND v.venue_id = ? AND v.id = ?`,
    [actor.organizationId, actor.venueId, bill.visit_id],
  )
  const tableLabel = (places[0]?.label ?? '—').slice(0, 200)
  const amountVnd = Number(payment.amount_vnd) - refundedTotal((await readRefunds(connection, actor, [billId])).get(billId))

  const cashShiftId = input.refundMethod === 'CASH' ? await openCashShiftId(connection, actor) : null

  await connection.execute(
    `INSERT INTO bill_voids
       (organization_id, venue_id, bill_id, payment_id, visit_id, table_label, paid_at, paid_by_user_id, business_date,
        refund_method, refund_amount_vnd, reason, voided_by_user_id, cash_shift_id)
     SELECT organization_id, venue_id, id, ?, visit_id, ?, paid_at, paid_by_user_id, ?, ?, ?, ?, ?, ?
       FROM bills WHERE venue_id = ? AND id = ?`,
    [
      payment.id, tableLabel, currentDate, input.refundMethod, amountVnd, input.reason, actor.userId,
      cashShiftId, actor.venueId, billId,
    ],
  )
  await connection.execute(
    `UPDATE bill_payments SET status = 'REFUNDED', updated_at = UTC_TIMESTAMP(3), version = version + 1
      WHERE venue_id = ? AND id = ?`,
    [actor.venueId, payment.id],
  )
  await connection.execute(
    `UPDATE bills SET status = 'VOIDED', paid_at = NULL, paid_by_user_id = NULL,
            updated_at = UTC_TIMESTAMP(3), version = version + 1
      WHERE organization_id = ? AND venue_id = ? AND id = ?`,
    [actor.organizationId, actor.venueId, billId],
  )
  // Lượt lại còn nợ. `version` tăng để nút Hoàn tác trả bàn không mở lại lượt này.
  await connection.execute(
    `UPDATE visits SET paid_marked_at = NULL, paid_marked_by_user_id = NULL,
            updated_at = UTC_TIMESTAMP(3), version = version + 1
      WHERE organization_id = ? AND venue_id = ? AND id = ?`,
    [actor.organizationId, actor.venueId, bill.visit_id],
  )
  await logPaymentAction(connection, actor, {
    action: 'BILL_PAYMENT_VOIDED', entityType: 'bill', entityId: billId, idempotencyKey: input.idempotencyKey,
    changes: {
      type: 'bill_payment_voided', billId, billCode: bill.bill_code, visitId: Number(bill.visit_id), tableLabel,
      billBusinessDate: dateOnly(bill.business_date), paymentMethod: payment.method,
      refundMethod: input.refundMethod, refundAmountVnd: amountVnd, reason: input.reason,
    },
  })
  return amountVnd
}

/** Hoàn tiền mặt hoặc chuyển khoản được cho mọi lần thu bằng tiền; hoàn trên máy thẻ chỉ khi khách đã quẹt thẻ; bill ghi nợ thì chỉ xoá nợ. */
export const allowedRefundMethods = (paid: PaymentMethod): RefundMethod[] => (paid === 'CREDIT'
  ? ['DEBT_CANCEL']
  : ['CASH', 'BANK_TRANSFER', ...(paid === 'CARD' ? ['CARD' as const] : [])])

export function assertRefundMethod(paid: PaymentMethod, refund: RefundMethod): void {
  const allowed = allowedRefundMethods(paid)
  if (!allowed.includes(refund)) {
    throw new AppError(422, 'REFUND_METHOD_NOT_ALLOWED', 'Cách hoàn tiền này không dùng được cho bill đã chọn.', {
      paymentMethod: paid, allowed,
    })
  }
}

interface VoidRow extends RowDataPacket {
  bill_id: number | string
  bill_code: string
  visit_id: number | string
  table_label: string
  refund_method: RefundMethod
  refund_amount_vnd: number | string
  reason: string
  business_date: Date | string
  display_name: string
  voided_at: Date | string
}

async function readVoid(
  connection: PoolConnection, actor: AuthenticatedActor, billId: number,
): Promise<BillVoidView | null> {
  const [rows] = await connection.execute<VoidRow[]>(
    `SELECT vo.bill_id, b.bill_code, vo.visit_id, vo.table_label, vo.refund_method, vo.refund_amount_vnd, vo.reason,
            vo.business_date, u.display_name, vo.voided_at
       FROM bill_voids AS vo
       JOIN bills AS b ON b.venue_id = vo.venue_id AND b.id = vo.bill_id
       JOIN users AS u ON u.id = vo.voided_by_user_id
      WHERE vo.organization_id = ? AND vo.venue_id = ? AND vo.bill_id = ?`,
    [actor.organizationId, actor.venueId, billId],
  )
  return rows[0] ? voidView(rows[0]) : null
}

const voidView = (row: VoidRow): BillVoidView => ({
  billId: Number(row.bill_id),
  billCode: row.bill_code,
  visitId: Number(row.visit_id),
  tableLabel: row.table_label,
  refundMethod: row.refund_method,
  refundAmountVnd: Number(row.refund_amount_vnd),
  reason: row.reason,
  businessDate: dateOnly(row.business_date),
  voidedBy: row.display_name,
  voidedAt: iso(row.voided_at),
})

/* ------------------------------ danh sách đã thu ----------------------------- */

export interface SettledBillItem {
  billId: number
  billCode: string
  visitId: number
  tableLabel: string
  totalVnd: number
  method: PaymentMethod
  receivingAccount: ReceivingAccount | null
  /** Mã giao dịch của máy thẻ. */
  cardReference: string | null
  paidAt: string
  paidBy: string
  /** Có khi bill được thu chung với bill khác. */
  groupId: number | null
  /** Có khi bill đã bị huỷ. */
  void: BillVoidView | null
  /** Các lần hoàn tiền từng món; `totalVnd` vẫn là số đã thu. */
  refunds: BillRefundView[]
  refundedVnd: number
}

export interface SettledBillsView {
  businessDate: string
  currentBusinessDate: string
  /** Người đang xem huỷ được bill của ngày này không; máy chủ vẫn kiểm lại lúc huỷ. */
  canVoid: boolean
  /** Người đang xem hoàn được tiền từng món của ngày này không. */
  canRefund: boolean
  items: SettledBillItem[]
}

/** Bill đã thu và đã huỷ của một ngày kinh doanh, mới nhất trước. */
export async function listSettledBills(actor: AuthenticatedActor, businessDate?: string): Promise<SettledBillsView> {
  const currentDate = await currentBusinessDate(actor)
  const date = businessDate ?? currentDate
  const [rows] = await databasePool.execute<(VoidRow & {
    total_vnd: number | string
    method: PaymentMethod
    receiving_account: ReceivingAccount | null
    card_reference: string | null
    confirmed_at: Date | string
    paid_by: string
    place: string | null
    collection_group_id: number | string | null
  })[]>(
    `SELECT b.id AS bill_id, b.bill_code, b.visit_id, b.total_vnd, p.method, p.receiving_account, p.confirmed_at,
            p.card_reference, p.collection_group_id,
            pu.display_name AS paid_by,
            COALESCE(${socialLabelSql('v.venue_id', 'v.id')}, vo.table_label, ${tableCodesSql('v')}) AS place,
            vo.table_label, vo.refund_method, vo.refund_amount_vnd, vo.reason, vo.business_date, vu.display_name, vo.voided_at
       FROM bills AS b
       JOIN visits AS v ON v.venue_id = b.venue_id AND v.id = b.visit_id
       JOIN bill_payments AS p ON p.venue_id = b.venue_id AND p.bill_id = b.id AND p.status IN ('CAPTURED', 'REFUNDED')
       JOIN users AS pu ON pu.id = p.confirmed_by_user_id
       LEFT JOIN bill_voids AS vo ON vo.venue_id = b.venue_id AND vo.bill_id = b.id
       LEFT JOIN users AS vu ON vu.id = vo.voided_by_user_id
      WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date = ? AND b.status IN ('PAID', 'VOIDED')
      ORDER BY p.confirmed_at DESC, b.id DESC`,
    [actor.organizationId, actor.venueId, date],
  )
  const refunds = await readRefunds(databasePool, actor, rows.map((row) => Number(row.bill_id)))
  const canVoid = await hasPermission(actor, 'payment.void') && (date >= currentDate || await isManager(actor))
  return {
    businessDate: date,
    currentBusinessDate: currentDate,
    canVoid,
    canRefund: canVoid && await mayRefundItems(actor),
    items: rows.map((row) => ({
      billId: Number(row.bill_id),
      billCode: row.bill_code,
      visitId: Number(row.visit_id),
      tableLabel: row.place ?? '—',
      totalVnd: Number(row.total_vnd),
      method: row.method,
      receivingAccount: row.receiving_account,
      cardReference: row.card_reference,
      paidAt: iso(row.confirmed_at),
      paidBy: row.paid_by,
      groupId: row.collection_group_id === null ? null : Number(row.collection_group_id),
      void: row.voided_at === null ? null : voidView(row),
      refunds: refunds.get(Number(row.bill_id)) ?? [],
      refundedVnd: refundedTotal(refunds.get(Number(row.bill_id))),
    })),
  }
}
