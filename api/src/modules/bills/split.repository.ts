/**
 * Đợt 4, phiên F — tách bill: chọn từng phần món để một số khách trả trước.
 *
 * Không sửa bill đã xuất. Tách là chia lại món chưa thu của bàn: tạm tính chưa thu bị thay (`VOIDED`), phần được chọn thành một
 * bill `is_split`, phần còn lại thành một bill nữa. Bàn chưa có tạm tính thì phần còn lại để nguyên, chưa lên bill. Tờ tách trước
 * mà chưa thu thì giữ nguyên, vì khách của tờ đó có thể đang quét mã; muốn chia lại thì bỏ tách trước.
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
  reissueBill, splitLinesChanged, toLineView, type VisitRow,
} from './bill.repository.js'
import { buildBillTotals, type BillTotals } from './bill-total.js'
import { assertNotInMerge, readBillMerges } from './merge-state.js'
import { requirePaymentFeature } from './payment-features.js'
import { logPaymentAction } from './payment-log.js'
import { assertPayable, bumpVenue, lockBill, replaceUnpaidBill } from './payment.repository.js'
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

/** Tờ tách chưa thu của bàn. */
export interface UnpaidSplitView {
  billId: number
  billCode: string
  totalVnd: number
  note: string | null
}

export interface SplitDraftView {
  items: SplittableItem[]
  splitBills: UnpaidSplitView[]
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

interface OpenBillRow extends RowDataPacket {
  id: number | string
  bill_code: string
  is_split: number
  split_note: string | null
  total_vnd: number | string
}

/** Đọc thường là đủ: người ghi đang giữ khoá lượt khách, và mọi đường đổi bill đều khoá lượt khách trước. */
async function readOpenBills(
  executor: Pick<PoolConnection, 'execute'>, actor: AuthenticatedActor, visitId: number,
): Promise<(UnpaidSplitView & { isSplit: boolean })[]> {
  const [rows] = await executor.execute<OpenBillRow[]>(
    `SELECT id, bill_code, is_split, split_note, total_vnd FROM bills
      WHERE venue_id = ? AND visit_id = ? AND status = 'AWAITING_PAYMENT' ORDER BY id`, [actor.venueId, visitId])
  return rows.map((row) => ({
    billId: Number(row.id), billCode: row.bill_code, totalVnd: Number(row.total_vnd), note: row.split_note, isSplit: Number(row.is_split) === 1,
  }))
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
  const [lines, open] = await Promise.all([
    readBillableOrderLines(databasePool, actor, visitId, 'SPLIT'), readOpenBills(databasePool, actor, visitId),
  ])
  return {
    openBillIds: open.map((bill) => bill.billId),
    splitBills: open.filter((bill) => bill.isSplit).map(({ billId, billCode, totalVnd, note }) => ({ billId, billCode, totalVnd, note })),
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
    readBillableOrderLines(databasePool, actor, visitId, 'SPLIT'),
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
    const open = await readOpenBills(connection, actor, input.visitId)
    const openBillIds = open.map((bill) => bill.billId)
    await assertNotInMerge(connection, actor, openBillIds)
    if (openBillIds.join() !== [...input.openBillIds].sort((a, b) => a - b).join()) throw splitLinesChanged()
    divide(await readBillableOrderLines(connection, actor, input.visitId, 'SPLIT'), input.selection)

    const replacedBillIds = open.filter((bill) => !bill.isSplit).map((bill) => bill.billId)
    for (const billId of replacedBillIds) await replaceUnpaidBill(connection, actor, billId, 'BILL_SPLIT')
    const vatRateBasisPoints = await lockVenue(connection, actor)
    const base = { visitId: input.visitId, idempotencyKey: input.idempotencyKey }
    const fromBillId = replacedBillIds[0] ?? null
    const now = await issueBill(connection, actor, visit, { ...base, expectedTotalVnd: input.expectedNowTotalVnd }, vatRateBasisPoints, {
      selection: input.selection,
      origin: { isSplit: true, fromBillId, note: redactPhoneNumbersInNote(input.note ?? null)?.slice(0, 100) ?? null },
    })
    const rest = replacedBillIds.length
      ? await issueBill(connection, actor, visit, base, vatRateBasisPoints, { origin: { isSplit: false, fromBillId, note: null } })
      : null
    await logPaymentAction(connection, actor, {
      action: 'BILL_SPLIT', entityType: 'bill', entityId: now.id, idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'bill_split', visitId: input.visitId, billCode: now.billCode, totalVnd: now.totalVnd, itemCount: now.itemCount,
        restBillCode: rest?.billCode ?? null, restTotalVnd: rest?.totalVnd ?? null, replacedBillIds,
      },
    })
    return { now, rest }
  })
}

/**
 * Bỏ một tờ tách chưa thu: món của nó về lại phần còn lại. Bàn chưa có tạm tính, hoặc tạm tính đang ở bill gộp, thì món về lại chờ
 * lên bill. Không đọc công tắc: quán vừa tắt vẫn phải chữa được tờ tách nhầm.
 */
export async function undoSplit(
  actor: AuthenticatedActor, input: { billId: number; idempotencyKey: string }, transaction?: PoolConnection,
): Promise<{ rest: BillView | null }> {
  return inTransaction(transaction, async (connection) => {
    const bill = await lockBill(connection, actor, input.billId)
    await assertPayable(connection, actor, bill)
    if (Number(bill.is_split) !== 1) throw new AppError(409, 'BILL_NOT_SPLIT', 'Bill này không phải bill tách.')
    await assertNotInMerge(connection, actor, [input.billId])
    const visitId = Number(bill.visit_id)
    const normal = (await readOpenBills(connection, actor, visitId)).filter((open) => !open.isSplit).map((open) => open.billId)
    const merged = await readBillMerges(connection, actor, normal)
    const restId = normal.find((billId) => merged.get(billId)?.status !== 'OPEN')

    await replaceUnpaidBill(connection, actor, input.billId, 'BILL_UNSPLIT')
    if (restId !== undefined) await replaceUnpaidBill(connection, actor, restId, 'BILL_UNSPLIT')
    const rest = restId === undefined ? null : await reissueBill(connection, actor, { visitId, idempotencyKey: input.idempotencyKey })
    await logPaymentAction(connection, actor, {
      action: 'BILL_UNSPLIT', entityType: 'bill', entityId: input.billId, idempotencyKey: input.idempotencyKey,
      changes: { type: 'bill_unsplit', visitId, billCode: bill.bill_code, restBillCode: rest?.billCode ?? null, restTotalVnd: rest?.totalVnd ?? null },
    })
    await bumpVenue(connection, actor)
    return { rest }
  })
}
