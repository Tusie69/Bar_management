/**
 * Đợt 4, phiên F — tách bill: chọn từng phần món để một số khách trả trước.
 *
 * Không sửa bill đã xuất. Tách là chia lại MỌI món chưa thu của bàn: tạm tính chưa thu bị thay (`VOIDED`), phần được chọn thành
 * một bill `is_split`, phần còn lại thành một bill nữa. Bàn chưa có tạm tính thì phần còn lại để nguyên, chưa lên bill.
 *
 * Mọi việc ghi chạy dưới khoá lượt khách, cùng khoá với gửi đơn, trả đồ, xuất bill và thu tiền. `openBillIds` là những tạm tính mà
 * người bấm đã thấy: máy khác vừa tách, xuất hay thu thì danh sách lệch, và lần tách này bị từ chối thay vì bỏ bill của máy kia.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import { assertPendingOrdersAcknowledged } from '../orders/pending-order.repository.js'
import { splitLines, type BillableOrderLine } from './bill-grouping.js'
import type { BillLineState, BillLineView, BillView, SplitSelection } from './bill.model.js'
import {
  assertNoPendingCancellations, assertSeated, groupConsistently, issueBill, lockVenue, readBillableOrderLines, readVisit,
  splitLinesChanged, toLineView, type VisitRow,
} from './bill.repository.js'
import { buildBillTotals, type BillTotals } from './bill-total.js'
import { assertNotInMerge } from './merge-state.js'
import { requirePaymentFeature } from './payment-features.js'
import { logPaymentAction } from './payment-log.js'
import { replaceUnpaidBill } from './payment.repository.js'
import { inTransaction } from './transaction.js'

/** Một dòng đơn còn phần chưa thu. */
export interface SplittableItem {
  orderLineId: number
  orderRound: number
  state: BillLineState
  itemName: string
  variantDisplayName: string
  unitCode: string
  note: string | null
  unitPriceVnd: number
  /** Số phần chưa thu, kể cả phần đang nằm trên tạm tính. */
  quantity: number
}

export interface SplitDraftView {
  items: SplittableItem[]
  /** Tạm tính chưa thu của bàn; gửi lại nguyên vẹn khi tách. */
  openBillIds: number[]
}

export interface SplitSide {
  lines: BillLineView[]
  totals: BillTotals
}

export interface SplitPreviewView {
  now: SplitSide
  rest: SplitSide
  /** Tổng hai bill trừ tổng nếu để một bill. Mỗi bill làm tròn lên nghìn riêng, nên số này là 0 hoặc 1.000. */
  extraRoundingVnd: number
}

export interface SplitResultView {
  now: BillView
  /** `null` khi bàn chưa có tạm tính: phần còn lại vẫn chưa lên bill. */
  rest: BillView | null
}

export interface SplitBillInput {
  visitId: number
  selection: SplitSelection[]
  openBillIds: number[]
  note?: string
  /** Tổng phần "Trả bây giờ" mà màn hình đang hiện. Lệch thì không tách. */
  expectedNowTotalVnd: number
  /** Người thu đã xem bàn còn đơn chờ leader và vẫn đi tiếp. Vắng mà còn đơn chờ thì 409 `PENDING_ORDERS_WAITING`. */
  acknowledgePendingOrders?: boolean
  idempotencyKey: string
}

function assertVisitPayable(visit: VisitRow): void {
  if (visit.paid_marked_at === null) return
  throw visit.ended_at === null
    ? new AppError(409, 'VISIT_ALREADY_PAID', 'Phiên bàn đã thanh toán.')
    : new AppError(409, 'VISIT_ALREADY_CLOSED', 'Phiên bàn đã kết thúc, không tách bill được.')
}

/** Đọc thường là đủ: người ghi đang giữ khoá lượt khách, và mọi đường đổi bill đều khoá lượt khách trước. */
async function readOpenBillIds(
  executor: Pick<PoolConnection, 'execute'>, actor: AuthenticatedActor, visitId: number,
): Promise<number[]> {
  const [rows] = await executor.execute<(RowDataPacket & { id: number | string })[]>(
    "SELECT id FROM bills WHERE venue_id = ? AND visit_id = ? AND status = 'AWAITING_PAYMENT' ORDER BY id", [actor.venueId, visitId])
  return rows.map((row) => Number(row.id))
}

function divide(lines: readonly BillableOrderLine[], selection: readonly SplitSelection[]) {
  const parts = splitLines(lines, selection)
  if (!parts) throw splitLinesChanged()
  if (!parts.rest.length) {
    throw new AppError(422, 'SPLIT_NEEDS_REST', 'Đã chọn hết món của bàn. Bỏ bớt món, hoặc thu cả bill thay vì tách.')
  }
  return parts
}

export async function readSplitDraft(actor: AuthenticatedActor, visitId: number): Promise<SplitDraftView> {
  await requirePaymentFeature(actor, 'splitMerge')
  assertVisitPayable(await readVisit(databasePool, actor, visitId, false))
  const [lines, openBillIds] = await Promise.all([
    readBillableOrderLines(databasePool, actor, visitId, 'PAID'), readOpenBillIds(databasePool, actor, visitId),
  ])
  return {
    openBillIds,
    items: lines.map((line) => ({
      orderLineId: line.orderLineId, orderRound: line.orderRound, state: line.state, itemName: line.itemName,
      variantDisplayName: line.variantDisplayName, unitCode: line.unitCode, note: line.note, unitPriceVnd: line.unitPriceVnd,
      quantity: line.remainingQuantity,
    })),
  }
}

export async function previewSplit(
  actor: AuthenticatedActor, visitId: number, selection: readonly SplitSelection[],
): Promise<SplitPreviewView> {
  await requirePaymentFeature(actor, 'splitMerge')
  assertVisitPayable(await readVisit(databasePool, actor, visitId, false))
  const [lines, [venues]] = await Promise.all([
    readBillableOrderLines(databasePool, actor, visitId, 'PAID'),
    databasePool.execute<(RowDataPacket & { vat: number | string })[]>(
      'SELECT vat_rate_basis_points AS vat FROM venues WHERE organization_id = ? AND id = ?', [actor.organizationId, actor.venueId]),
  ])
  const { chosen, rest } = divide(lines, selection)
  const side = (part: readonly BillableOrderLine[]): SplitSide => {
    const grouped = groupConsistently(part)
    return { lines: grouped.map(toLineView), totals: buildBillTotals(grouped, Number(venues[0]!.vat)) }
  }
  const view = { now: side(chosen), rest: side(rest) }
  return {
    ...view, extraRoundingVnd: view.now.totals.totalVnd + view.rest.totals.totalVnd - side(lines).totals.totalVnd,
  }
}

export async function splitBill(
  actor: AuthenticatedActor, input: SplitBillInput, transaction?: PoolConnection,
): Promise<SplitResultView> {
  // Đọc cấu hình bằng kết nối khác: lệnh đọc đầu tiên của transaction phải là khoá lượt khách (xem `lockBill`).
  await requirePaymentFeature(actor, 'splitMerge')
  return inTransaction(transaction, async (connection) => {
    const visit = await readVisit(connection, actor, input.visitId, true)
    assertVisitPayable(visit)
    if (visit.ended_at === null) {
      await assertNoPendingCancellations(connection, actor, input.visitId)
      await assertSeated(connection, actor, input.visitId)
      await assertPendingOrdersAcknowledged(connection, actor, [input.visitId], input.acknowledgePendingOrders)
    }
    const openBillIds = await readOpenBillIds(connection, actor, input.visitId)
    await assertNotInMerge(connection, actor, openBillIds)
    if (openBillIds.join() !== [...input.openBillIds].sort((a, b) => a - b).join()) throw splitLinesChanged()
    divide(await readBillableOrderLines(connection, actor, input.visitId, 'PAID'), input.selection)

    for (const billId of openBillIds) await replaceUnpaidBill(connection, actor, billId, 'BILL_SPLIT')
    const vatRateBasisPoints = await lockVenue(connection, actor)
    const base = { visitId: input.visitId, idempotencyKey: input.idempotencyKey }
    const fromBillId = openBillIds[0] ?? null
    const now = await issueBill(connection, actor, visit, { ...base, expectedTotalVnd: input.expectedNowTotalVnd }, vatRateBasisPoints, {
      selection: input.selection,
      origin: { isSplit: true, fromBillId, note: redactPhoneNumbersInNote(input.note ?? null)?.slice(0, 100) ?? null },
    })
    const rest = openBillIds.length
      ? await issueBill(connection, actor, visit, base, vatRateBasisPoints, { origin: { isSplit: false, fromBillId, note: null } })
      : null
    await logPaymentAction(connection, actor, {
      action: 'BILL_SPLIT', entityType: 'bill', entityId: now.id, idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'bill_split', visitId: input.visitId, billCode: now.billCode, totalVnd: now.totalVnd, itemCount: now.itemCount,
        restBillCode: rest?.billCode ?? null, restTotalVnd: rest?.totalVnd ?? null, replacedBillIds: openBillIds,
      },
    })
    return { now, rest }
  })
}
