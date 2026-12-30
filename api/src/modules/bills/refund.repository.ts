/**
 * Đợt 4 · Phiên D — quản lý hoàn tiền từng món trên bill đã thu.
 *
 * Bill vẫn `PAID` với đúng số đã thu; mỗi lần hoàn là một dòng `bill_refunds`. Số hoàn = số khách còn đang trả − tổng của các món
 * giữ lại, tính bằng chính `buildBillTotals` (VAT và làm tròn như lúc xuất bill). Nhờ vậy hoàn bao nhiêu lần rồi huỷ bill thì tổng
 * trả lại luôn bằng đúng số đã thu.
 *
 * Doanh thu và VAT giảm ở ngày của BILL. Tiền mặt ra khỏi két của ca đang chạy. Bill ghi nợ thì giảm nợ.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import { returnPaidLine } from '../orders/order-adjustment.repository.js'
import { assertReturnAllowed, requireReturnKind, type ReturnDecision } from '../orders/order-returns.js'
import type { PreparationStatus } from '../orders/order.model.js'
import type { MenuUnitCode } from '../menu/menu.model.js'
import type { QueryExecutor } from '../venues/venue-config.js'
import { buildBillTotals } from './bill-total.js'
import type { PaymentMethod } from './bill.model.js'
import { openCashShiftId } from './cash-drawer.repository.js'
import { reduceDebtOfBill } from './debt.repository.js'
import { logPaymentAction } from './payment-log.js'
import { bumpVenue, lockBill } from './payment.repository.js'
import { requireRefundManager } from './refund-access.js'
import { readRefunds, type BillRefundView } from './refund-history.js'
import { billedQuantitySql, refundedSql } from './refund-sql.js'
import { inTransaction } from './transaction.js'
import { assertWithinVoidWindow, currentBusinessDate } from './void-window.js'
import { allowedRefundMethods, assertRefundMethod, type RefundMethod } from './void.repository.js'

export interface RefundItemInput extends ReturnDecision {
  orderLineId: number
  quantity: number
}

export interface RefundPreviewView {
  amountVnd: number
  /** Khách còn trả bao nhiêu trên bill này sau khi hoàn. */
  keptTotalVnd: number
  methods: RefundMethod[]
}

/** Một món còn hoàn được trên bill. */
export interface RefundOptionItem {
  orderLineId: number
  itemName: string
  variantDisplayName: string
  note: string | null
  orderRound: number
  unitCode: MenuUnitCode
  unitPriceVnd: number
  /** Số còn hoàn được ở chính bill này. */
  quantity: number
  /** `null` khi món không có phiếu chế biến. Quầy đã nhận mà chọn "Chưa pha" thì phải xác nhận. */
  ticketStatus: PreparationStatus | null
}

export interface RefundOptionsView {
  billId: number
  billCode: string
  /** Khách còn đang trả bao nhiêu, đã trừ các lần hoàn trước. */
  netTotalVnd: number
  methods: RefundMethod[]
  items: RefundOptionItem[]
}

export interface RefundBillInput {
  billId: number
  items: RefundItemInput[]
  method: RefundMethod
  reason: string
  /** Số màn hình đang hiện cho người bấm. Lệch thì không hoàn. */
  expectedAmountVnd: number
  idempotencyKey: string
}

interface BillMoney {
  subtotalVnd: number
  vatVnd: number
  roundingVnd: number
  totalVnd: number
}

interface RefundableLine extends RefundOptionItem {
  billLineId: number
  lineNo: number
}

interface RefundableBill {
  billCode: string
  businessDate: string
  vatRateBasisPoints: number
  payment: { id: number; method: PaymentMethod }
  /** Số trên bill trừ mọi lần hoàn trước. */
  net: BillMoney
  lines: RefundableLine[]
}

const dateOnly = (value: Date | string) => (value instanceof Date ? value.toISOString() : value).slice(0, 10)

async function readRefundable(executor: QueryExecutor, actor: AuthenticatedActor, billId: number): Promise<RefundableBill> {
  const [bills] = await executor.execute<(RowDataPacket & {
    bill_code: string
    status: string
    business_date: Date | string
    vat_rate_basis_points: number | string
    subtotal: number | string
    vat: number | string
    rounding: number | string
    total: number | string
    payment_id: number | string | null
    method: PaymentMethod
  })[]>(
    `SELECT b.bill_code, b.status, b.business_date, b.vat_rate_basis_points, p.id AS payment_id, p.method,
            b.subtotal_vnd - ${refundedSql('b', 'subtotal_vnd')} AS subtotal, b.vat_vnd - ${refundedSql('b', 'vat_vnd')} AS vat,
            CAST(b.rounding_adjustment_vnd AS SIGNED) - ${refundedSql('b', 'rounding_vnd')} AS rounding,
            b.total_vnd - ${refundedSql('b')} AS total
       FROM bills AS b
       LEFT JOIN bill_payments AS p ON p.venue_id = b.venue_id AND p.bill_id = b.id AND p.status = 'CAPTURED'
      WHERE b.organization_id = ? AND b.venue_id = ? AND b.id = ?`,
    [actor.organizationId, actor.venueId, billId],
  )
  const bill = bills[0]
  if (!bill) throw new AppError(404, 'BILL_NOT_FOUND', 'Không tìm thấy bill trong địa điểm này.')
  if (bill.status !== 'PAID' || bill.payment_id === null) {
    throw new AppError(409, 'BILL_NOT_PAID', 'Chỉ hoàn được món trên bill đã thu tiền.', { status: bill.status })
  }
  const [lines] = await executor.execute<(RowDataPacket & {
    order_line_id: number | string
    bill_line_id: number | string
    line_no: number | string
    remaining: number | string
    item_name: string
    variant_display_name: string
    unit_code: MenuUnitCode
    note: string | null
    unit_price_vnd: number | string
    order_round: number | string
    ticket_status: PreparationStatus | null
  })[]>(
    `SELECT s.order_line_id, s.bill_line_id, l.line_no, ${billedQuantitySql('s')} AS remaining, bl.item_name, bl.variant_display_name,
            bl.unit_code, l.note, bl.unit_price_vnd, o.visit_sequence AS order_round, pt.status AS ticket_status
       FROM bill_line_sources AS s
       JOIN bill_lines AS bl ON bl.id = s.bill_line_id
       JOIN sales_order_lines AS l ON l.id = s.order_line_id
       JOIN sales_orders AS o ON o.venue_id = l.venue_id AND o.id = l.order_id
       LEFT JOIN preparation_tickets AS pt ON pt.venue_id = l.venue_id AND pt.order_id = l.order_id AND pt.station = l.preparation_station
      WHERE s.venue_id = ? AND s.bill_id = ? ORDER BY bl.line_no, s.order_line_id`,
    [actor.venueId, billId],
  )
  return {
    billCode: bill.bill_code,
    businessDate: dateOnly(bill.business_date),
    vatRateBasisPoints: Number(bill.vat_rate_basis_points),
    payment: { id: Number(bill.payment_id), method: bill.method },
    net: {
      subtotalVnd: Number(bill.subtotal), vatVnd: Number(bill.vat), roundingVnd: Number(bill.rounding), totalVnd: Number(bill.total),
    },
    lines: lines.map((line) => ({
      orderLineId: Number(line.order_line_id),
      billLineId: Number(line.bill_line_id),
      lineNo: Number(line.line_no),
      itemName: line.item_name,
      variantDisplayName: line.variant_display_name,
      note: redactPhoneNumbersInNote(line.note),
      orderRound: Number(line.order_round),
      unitCode: line.unit_code,
      unitPriceVnd: Number(line.unit_price_vnd),
      quantity: Number(line.remaining),
      ticketStatus: line.ticket_status,
    })),
  }
}

/** Phần giảm của từng số trên bill khi bỏ các món đã chọn. */
function refundOf(bill: RefundableBill, items: readonly RefundItemInput[]): { delta: BillMoney; keptTotalVnd: number } {
  const chosen = new Map(items.map((item) => [item.orderLineId, item]))
  for (const item of items) {
    const line = bill.lines.find((entry) => entry.orderLineId === item.orderLineId)
    if (!line) throw new AppError(409, 'REFUND_ITEM_NOT_ON_BILL', 'Món này không nằm trên bill đã chọn. Tải lại bill rồi thử lại.')
    if (item.quantity > line.quantity) {
      throw new AppError(409, 'REFUND_QUANTITY_EXCEEDED',
        line.quantity ? `${line.itemName} chỉ còn hoàn được ${line.quantity}.` : `${line.itemName} trên bill này đã được hoàn hết.`,
        { orderLineId: line.orderLineId, refundableQuantity: line.quantity })
    }
    if (item.returnKind === 'MADE') {
      throw new AppError(409, 'REFUND_ITEM_MADE', 'Món đã pha hoặc đã mở thì khách vẫn trả tiền, không hoàn.')
    }
  }
  const kept = buildBillTotals(bill.lines.map((line) => {
    const quantity = line.quantity - (chosen.get(line.orderLineId)?.quantity ?? 0)
    return { quantity, unitPriceVnd: line.unitPriceVnd, amountVnd: quantity * line.unitPriceVnd }
  }), bill.vatRateBasisPoints)
  const delta = {
    subtotalVnd: bill.net.subtotalVnd - kept.subtotalVnd,
    vatVnd: bill.net.vatVnd - kept.vatVnd,
    roundingVnd: bill.net.roundingVnd - kept.roundingAdjustmentVnd,
    totalVnd: bill.net.totalVnd - kept.totalVnd,
  }
  if (delta.totalVnd <= 0) {
    throw new AppError(409, 'REFUND_AMOUNT_ZERO',
      'Bỏ món này thì bill vẫn làm tròn lên cùng một số tiền, nên không có gì để hoàn cho khách.')
  }
  return { delta, keptTotalVnd: kept.totalVnd }
}

/** Các món còn hoàn được, cho màn chọn món. */
export async function getRefundOptions(actor: AuthenticatedActor, billId: number): Promise<RefundOptionsView> {
  await requireRefundManager(actor)
  const bill = await readRefundable(databasePool, actor, billId)
  await assertWithinVoidWindow(actor, bill.businessDate, await currentBusinessDate(actor))
  return {
    billId, billCode: bill.billCode, netTotalVnd: bill.net.totalVnd, methods: allowedRefundMethods(bill.payment.method),
    items: bill.lines.filter((line) => line.quantity > 0).map((line) => ({
      orderLineId: line.orderLineId, itemName: line.itemName, variantDisplayName: line.variantDisplayName, note: line.note,
      orderRound: line.orderRound, unitCode: line.unitCode, unitPriceVnd: line.unitPriceVnd, quantity: line.quantity,
      ticketStatus: line.ticketStatus,
    })),
  }
}

export async function previewRefund(
  actor: AuthenticatedActor, input: { billId: number; items: RefundItemInput[] },
): Promise<RefundPreviewView> {
  await requireRefundManager(actor)
  const bill = await readRefundable(databasePool, actor, input.billId)
  await assertWithinVoidWindow(actor, bill.businessDate, await currentBusinessDate(actor))
  const { delta, keptTotalVnd } = refundOf(bill, input.items)
  for (const item of input.items) {
    // Xem trước chỉ cần số tiền. Câu hỏi "quầy đã nhận mà vẫn chưa pha?" hỏi lúc bấm hoàn.
    assertReturnAllowed({ isManager: true, ledZones: [] }, { ...item, confirmMismatch: true },
      bill.lines.find((line) => line.orderLineId === item.orderLineId)!)
  }
  return { amountVnd: delta.totalVnd, keptTotalVnd, methods: allowedRefundMethods(bill.payment.method) }
}

export async function refundBillItems(
  actor: AuthenticatedActor, input: RefundBillInput, transaction?: PoolConnection,
): Promise<BillRefundView> {
  // Đọc cấu hình bằng kết nối khác: lệnh đọc đầu tiên của transaction phải là khoá lượt khách (xem `lockBill`).
  await requireRefundManager(actor)
  const currentDate = await currentBusinessDate(actor)
  return inTransaction(transaction, async (connection) => {
    const locked = await lockBill(connection, actor, input.billId)
    const sent = await findByKey(connection, actor, input)
    if (sent !== null) return refundView(connection, actor, input.billId, sent)

    await assertWithinVoidWindow(actor, dateOnly(locked.business_date), currentDate)
    const bill = await readRefundable(connection, actor, input.billId)
    const { delta } = refundOf(bill, input.items)
    assertRefundMethod(bill.payment.method, input.method)
    if (delta.totalVnd !== input.expectedAmountVnd) {
      throw new AppError(409, 'REFUND_AMOUNT_CHANGED', 'Số tiền hoàn vừa thay đổi. Xem lại số mới rồi hoàn.', {
        amountVnd: delta.totalVnd, expectedAmountVnd: input.expectedAmountVnd,
      })
    }
    if (bill.payment.method === 'CREDIT') await reduceDebtOfBill(connection, actor, bill.payment.id, delta.totalVnd)
    const cashShiftId = input.method === 'CASH' ? await openCashShiftId(connection, actor) : null

    const [created] = await connection.execute<ResultSetHeader>(
      `INSERT INTO bill_refunds
         (organization_id, venue_id, bill_id, payment_id, business_date, method, amount_vnd, subtotal_vnd, vat_vnd, rounding_vnd,
          cash_shift_id, reason, refunded_by_user_id, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        actor.organizationId, actor.venueId, input.billId, bill.payment.id, currentDate, input.method, delta.totalVnd,
        delta.subtotalVnd, delta.vatVnd, delta.roundingVnd, cashShiftId, input.reason, actor.userId, input.idempotencyKey,
      ],
    )
    // Khoá dòng đơn theo mã tăng dần, cùng thứ tự ở mọi lần hoàn.
    for (const item of [...input.items].sort((a, b) => a.orderLineId - b.orderLineId)) {
      const line = bill.lines.find((entry) => entry.orderLineId === item.orderLineId)!
      const cancellationId = await returnPaidLine(connection, actor, {
        orderLineId: item.orderLineId, quantity: item.quantity, returnKind: requireReturnKind(item.returnKind),
        confirmMismatch: item.confirmMismatch === true, reason: input.reason,
      })
      await connection.execute(
        `INSERT INTO bill_refund_lines (venue_id, refund_id, bill_line_id, order_line_id, quantity, cancellation_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [actor.venueId, created.insertId, line.billLineId, item.orderLineId, item.quantity, cancellationId],
      )
    }
    await connection.execute(
      'UPDATE bills SET updated_at = UTC_TIMESTAMP(3), version = version + 1 WHERE venue_id = ? AND id = ?', [actor.venueId, input.billId],
    )
    await logPaymentAction(connection, actor, {
      action: 'BILL_ITEMS_REFUNDED', entityType: 'bill', entityId: input.billId, idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'bill_items_refunded', refundId: created.insertId, billId: input.billId, billCode: bill.billCode,
        visitId: Number(locked.visit_id), billBusinessDate: bill.businessDate, paymentMethod: bill.payment.method,
        refundMethod: input.method, amountVnd: delta.totalVnd, reason: input.reason,
        itemCount: input.items.reduce((sum, item) => sum + item.quantity, 0),
      },
    })
    await bumpVenue(connection, actor)
    return refundView(connection, actor, input.billId, created.insertId)
  })
}

async function findByKey(connection: PoolConnection, actor: AuthenticatedActor, input: RefundBillInput): Promise<number | null> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number | string })[]>(
    'SELECT id FROM bill_refunds WHERE venue_id = ? AND bill_id = ? AND idempotency_key = ?',
    [actor.venueId, input.billId, input.idempotencyKey],
  )
  return rows[0] ? Number(rows[0].id) : null
}

async function refundView(
  connection: PoolConnection, actor: AuthenticatedActor, billId: number, refundId: number,
): Promise<BillRefundView> {
  return (await readRefunds(connection, actor, [billId])).get(billId)!.find((refund) => refund.id === refundId)!
}
