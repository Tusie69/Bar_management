/**
 * Đợt 4, phiên F — gộp bill: bàn B6 trả hộ bàn B7 trên một tờ bill, một tổng, một mã QR.
 *
 * Mỗi bàn vẫn giữ bill riêng (mã, VAT, làm tròn), nên doanh thu nằm ở bàn đã gọi món. Nhóm gộp chỉ nói những bill nào đang trả cùng
 * nhau. Thu tiền dùng lại phần lõi của "Thu chung".
 *
 * Thứ tự khoá: lượt khách tăng dần → bill → dòng nhóm gộp → `cash_shifts` → `venues`. Mọi đường đổi thành viên của nhóm đều giữ khoá
 * lượt khách của bill đó rồi mới giữ dòng nhóm, nên thu và gộp thêm cùng lúc không bỏ sót bill nào.
 */
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { assertPendingOrdersAcknowledged } from '../orders/pending-order.repository.js'
import type { BillLineView, BillMergeRef, BillView, PaymentQrView } from './bill.model.js'
import {
  assertNoPendingCancellations, assertSeated, groupConsistently, issueBill, lockVenue, readBillableOrderLines, readBillView, readVisit,
  toLineView, type VisitRow,
} from './bill.repository.js'
import { buildBillTotals } from './bill-total.js'
import {
  collectBills, groupQrs, lockBills, MAX_GROUP_BILLS, prepareCollection, readGroup, type BillGroupView, type CollectionInput,
} from './group.repository.js'
import {
  billInMerge, dissolveIfAlone, joinMerge, leaveMerge, lockMerge, placeSql, readBillMerges, readVisitMerges,
} from './merge-state.js'
import { requirePaymentFeature } from './payment-features.js'
import { logPaymentAction } from './payment-log.js'
import {
  assertBillIsCurrent, assertNoReturnWaiting, bumpVenue, cancelPendingPayment, lockBill, readMoney,
} from './payment.repository.js'
import { inTransaction } from './transaction.js'

interface MoneyPart {
  subtotalVnd: number
  vatVnd: number
  roundingAdjustmentVnd: number
  totalVnd: number
}

export interface BillMergePartView extends MoneyPart {
  billId: number
  billCode: string
  visitId: number
  tableLabel: string
  mergedAt: string
  mergedBy: string
  lines: BillLineView[]
  /** Khách trả bớt món sau khi gộp: phải tính lại bill này mới thu được cả nhóm. */
  needsRecalculation: boolean
  isSplit: boolean
  /** Món của BÀN này gọi sau khi gộp, chưa nằm trong nhóm. Hai phần của một bàn ghi cùng một số. */
  newItemCount: number
  /** Số tiền của các món đó nếu gộp thêm. */
  newTotalVnd: number
}

export interface BillMergeView extends MoneyPart {
  id: number
  status: BillMergeRef['status']
  payer: { visitId: number; tableLabel: string }
  createdAt: string
  createdBy: string
  parts: BillMergePartView[]
  qr: PaymentQrView | null
  backupQr: PaymentQrView | null
  /** Lần thu chung của nhóm, có khi đã thu. */
  collectionGroupId: number | null
}

export interface MergeTableView extends MoneyPart {
  visitId: number
  tableLabel: string
  itemCount: number
  lines: BillLineView[]
}

export interface MergePreviewView extends MoneyPart {
  payer: { visitId: number; tableLabel: string }
  /** Bàn trả đứng đầu, rồi các bàn gộp theo thứ tự đã chọn. */
  tables: MergeTableView[]
}

interface Acknowledged {
  /** Người thu đã xem bàn còn đơn chờ leader và vẫn đi tiếp. Vắng mà còn đơn chờ thì 409 `PENDING_ORDERS_WAITING`. */
  acknowledgePendingOrders?: boolean
  idempotencyKey: string
}

export interface MergeBillsInput extends Acknowledged {
  payerVisitId: number
  visitIds: number[]
  /** Tổng đang hiện ở bước xem trước. Lệch thì không gộp. */
  expectedTotalVnd: number
}

export interface AddToMergeInput extends Acknowledged {
  mergeId: number
  visitId: number
  /** Số tiền của phần gộp thêm đang hiện trên màn hình. */
  expectedAddedVnd: number
}

export interface CollectMergeInput extends CollectionInput {
  mergeId: number
  /** Những bàn mà khách trả xong vẫn ngồi. Bàn khác hết nợ thì được trả. */
  keepSeatedVisitIds: number[]
}

type Executor = Pool | PoolConnection

const iso = (value: Date | string) => (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()

const sum = (parts: readonly MoneyPart[]): MoneyPart => ({
  subtotalVnd: parts.reduce((total, part) => total + part.subtotalVnd, 0),
  vatVnd: parts.reduce((total, part) => total + part.vatVnd, 0),
  roundingAdjustmentVnd: parts.reduce((total, part) => total + part.roundingAdjustmentVnd, 0),
  totalVnd: parts.reduce((total, part) => total + part.totalVnd, 0),
})

async function readPlaces(executor: Executor, actor: AuthenticatedActor, visitIds: readonly number[]): Promise<Map<number, string>> {
  const [rows] = await executor.execute<(RowDataPacket & { id: number | string; place: string | null })[]>(
    `SELECT v.id, ${placeSql()} AS place FROM visits AS v
      WHERE v.organization_id = ? AND v.venue_id = ? AND v.id IN (${visitIds.map(() => '?').join(', ')})`,
    [actor.organizationId, actor.venueId, ...visitIds],
  )
  return new Map(rows.map((row) => [Number(row.id), row.place ?? '—']))
}

/** Bill chưa thu của một lượt mà không nằm trong nhóm gộp nào đang mở. */
async function readFreeBillIds(executor: Executor, actor: AuthenticatedActor, visitId: number): Promise<number[]> {
  const [rows] = await executor.execute<(RowDataPacket & { id: number | string })[]>(
    `SELECT b.id FROM bills AS b
       LEFT JOIN bill_merge_members AS mm ON mm.venue_id = b.venue_id AND mm.active_slot = b.id
      WHERE b.venue_id = ? AND b.visit_id = ? AND b.status = 'AWAITING_PAYMENT' AND mm.id IS NULL ORDER BY b.id`,
    [actor.venueId, visitId],
  )
  return rows.map((row) => Number(row.id))
}

async function readVatRate(executor: Executor, actor: AuthenticatedActor): Promise<number> {
  const [rows] = await executor.execute<(RowDataPacket & { vat: number | string })[]>(
    'SELECT vat_rate_basis_points AS vat FROM venues WHERE organization_id = ? AND id = ?', [actor.organizationId, actor.venueId])
  return Number(rows[0]!.vat)
}

/** Phần chưa thu của một bàn còn đứng ngoài mọi nhóm: tạm tính có sẵn, cộng món chưa lên bill. */
async function readFreePart(executor: Executor, actor: AuthenticatedActor, visitId: number, vat: number) {
  const bills: BillView[] = []
  for (const billId of await readFreeBillIds(executor, actor, visitId)) bills.push(await readBillView(executor, actor, billId))
  const unbilled = groupConsistently(await readBillableOrderLines(executor, actor, visitId))
  const lines = [...bills.flatMap((bill) => bill.lines), ...unbilled.map(toLineView)]
  return {
    bills, lines,
    itemCount: lines.reduce((total, line) => total + line.quantity, 0),
    ...sum([...bills, ...(unbilled.length ? [buildBillTotals(unbilled, vat)] : [])]),
  }
}

const tableEmpty = (label: string) => new AppError(422, 'MERGE_TABLE_EMPTY', `${label} không còn món nào chưa thu để gộp.`)
const mergeClosed = (status: BillMergeRef['status']) => new AppError(409, 'MERGE_CLOSED',
  status === 'COLLECTED' ? 'Bill gộp này đã thu tiền.' : 'Bill gộp này đã được bỏ gộp.', { status })

export async function previewMerge(
  actor: AuthenticatedActor, input: { payerVisitId: number; visitIds: readonly number[] },
): Promise<MergePreviewView> {
  await requirePaymentFeature(actor, 'splitMerge')
  const visitIds = [input.payerVisitId, ...input.visitIds]
  for (const visitId of visitIds) await readVisit(databasePool, actor, visitId, false)
  for (const merge of (await readVisitMerges(databasePool, actor, visitIds)).values()) throw billInMerge(merge)
  const [places, vat] = await Promise.all([readPlaces(databasePool, actor, visitIds), readVatRate(databasePool, actor)])
  const tables: MergeTableView[] = []
  for (const visitId of visitIds) {
    const { bills, ...part } = await readFreePart(databasePool, actor, visitId, vat)
    const tableLabel = places.get(visitId)!
    if (!part.lines.length) throw tableEmpty(tableLabel)
    const stale = bills.find((bill) => bill.needsRecalculation)
    if (stale) {
      throw new AppError(409, 'BILL_LINES_CHANGED', `Món trên bill ${stale.billCode} vừa thay đổi. Tính lại bill rồi gộp.`, {
        billId: stale.id, billCode: stale.billCode,
      })
    }
    tables.push({ visitId, tableLabel, ...part })
  }
  return { payer: { visitId: input.payerVisitId, tableLabel: places.get(input.payerVisitId)! }, tables, ...sum(tables) }
}

/**
 * Lấy mọi bill chưa thu của các lượt đã khoá, xuất bill cho món chưa lên bill. Trả về mã bill để cho vào nhóm.
 *
 * Công tắc đọc lại SAU khi giữ dòng quán: người tắt công tắc cũng giữ dòng đó và đếm nhóm đang mở, nên không có nhóm nào sinh ra
 * sau khi quán đã tắt.
 */
async function takeBills(
  connection: PoolConnection, actor: AuthenticatedActor, visits: readonly VisitRow[], input: Acknowledged, inGroup: number,
): Promise<number[]> {
  for (const visit of visits) {
    if (visit.ended_at !== null) continue
    await assertNoPendingCancellations(connection, actor, Number(visit.id))
    await assertSeated(connection, actor, Number(visit.id))
  }
  const visitIds = visits.map((visit) => Number(visit.id))
  await assertPendingOrdersAcknowledged(connection, actor, visitIds, input.acknowledgePendingOrders)
  const existing: number[] = []
  for (const visitId of visitIds) {
    for (const billId of await readFreeBillIds(connection, actor, visitId)) {
      await assertBillIsCurrent(connection, actor, await lockBill(connection, actor, billId))
      await cancelPendingPayment(connection, actor, billId, 'BILL_MERGED')
      existing.push(billId)
    }
  }
  if (existing.length) await assertNoReturnWaiting(connection, actor, existing)

  const vatRateBasisPoints = await lockVenue(connection, actor)
  await requirePaymentFeature(actor, 'splitMerge', committedReadPool)
  const taken = [...existing]
  for (const visit of visits) {
    const visitId = Number(visit.id)
    if (!(await readBillableOrderLines(connection, actor, visitId)).length) continue
    const bill = await issueBill(connection, actor, visit, { visitId, idempotencyKey: input.idempotencyKey }, vatRateBasisPoints)
    taken.push(bill.id)
  }
  if (inGroup + taken.length > MAX_GROUP_BILLS) {
    throw new AppError(422, 'MERGE_TOO_MANY_BILLS', `Một bill gộp chứa tối đa ${MAX_GROUP_BILLS} bill.`)
  }
  return taken
}

/** Mỗi bàn phải góp ít nhất một bill, và tổng phải đúng số người bấm đã thấy. */
async function assertExpected(
  connection: PoolConnection, actor: AuthenticatedActor, visitIds: readonly number[], billIds: readonly number[], expectedVnd: number,
): Promise<number> {
  const [rows] = billIds.length
    ? await connection.execute<(RowDataPacket & { visit_id: number | string; total_vnd: number | string })[]>(
        `SELECT visit_id, total_vnd FROM bills WHERE venue_id = ? AND id IN (${billIds.map(() => '?').join(', ')})`,
        [actor.venueId, ...billIds])
    : [[]]
  const empty = visitIds.find((visitId) => !rows.some((row) => Number(row.visit_id) === visitId))
  if (empty !== undefined) throw tableEmpty((await readPlaces(connection, actor, [empty])).get(empty)!)
  const totalVnd = rows.reduce((total, row) => total + readMoney(row.total_vnd, 'total_vnd'), 0)
  if (totalVnd !== expectedVnd) {
    throw new AppError(409, 'GROUP_TOTAL_CHANGED', 'Tổng tiền vừa thay đổi. Xem lại số mới rồi gộp.', {
      totalVnd, expectedTotalVnd: expectedVnd,
    })
  }
  return totalVnd
}

export async function mergeBills(
  actor: AuthenticatedActor, input: MergeBillsInput, transaction?: PoolConnection,
): Promise<BillMergeView> {
  // Đọc cấu hình bằng kết nối khác: lệnh đọc đầu tiên của transaction phải là khoá lượt khách (xem `lockBill`).
  await requirePaymentFeature(actor, 'splitMerge')
  return inTransaction(transaction, async (connection) => {
    const visitIds = [input.payerVisitId, ...input.visitIds]
    const visits: VisitRow[] = []
    for (const visitId of [...visitIds].sort((a, b) => a - b)) visits.push(await readVisit(connection, actor, visitId, true))
    for (const merge of (await readVisitMerges(connection, actor, visitIds)).values()) throw billInMerge(merge)

    const billIds = await takeBills(connection, actor, visits, input, 0)
    const totalVnd = await assertExpected(connection, actor, visitIds, billIds, input.expectedTotalVnd)
    const [created] = await connection.execute<ResultSetHeader>(
      'INSERT INTO bill_merges (organization_id, venue_id, payer_visit_id, created_by_user_id) VALUES (?, ?, ?, ?)',
      [actor.organizationId, actor.venueId, input.payerVisitId, actor.userId],
    )
    const mergeId = created.insertId
    for (const billId of billIds) await joinMerge(connection, actor, mergeId, billId)
    await logPaymentAction(connection, actor, {
      action: 'BILLS_MERGED', entityType: 'bill_merge', entityId: mergeId, idempotencyKey: input.idempotencyKey,
      changes: { type: 'bills_merged', payerVisitId: input.payerVisitId, visitIds: input.visitIds, billIds, totalVnd },
    })
    await bumpVenue(connection, actor)
    return readMerge(connection, actor, mergeId)
  })
}

export async function addToMerge(
  actor: AuthenticatedActor, input: AddToMergeInput, transaction?: PoolConnection,
): Promise<BillMergeView> {
  await requirePaymentFeature(actor, 'splitMerge')
  return inTransaction(transaction, async (connection) => {
    const visit = await readVisit(connection, actor, input.visitId, true)
    // Khoá bill trước dòng nhóm, cùng thứ tự với lúc thu. Đọc bằng kết nối khác để chưa mở ảnh chụp dữ liệu.
    for (const billId of await readFreeBillIds(committedReadPool, actor, input.visitId)) await lockBill(connection, actor, billId)
    const { status } = await lockMerge(connection, actor, input.mergeId)
    if (status !== 'OPEN') throw mergeClosed(status)
    const other = (await readVisitMerges(connection, actor, [input.visitId])).get(input.visitId)
    if (other && other.id !== input.mergeId) throw billInMerge(other)

    const members = await readMemberBillIds(connection, actor, input.mergeId)
    const billIds = await takeBills(connection, actor, [visit], input, members.length)
    const addedVnd = await assertExpected(connection, actor, [input.visitId], billIds, input.expectedAddedVnd)
    for (const billId of billIds) await joinMerge(connection, actor, input.mergeId, billId)
    await logPaymentAction(connection, actor, {
      action: 'BILL_MERGE_ADDED', entityType: 'bill_merge', entityId: input.mergeId, idempotencyKey: input.idempotencyKey,
      changes: { type: 'bill_merge_added', visitId: input.visitId, billIds, addedVnd },
    })
    await bumpVenue(connection, actor)
    return readMerge(connection, actor, input.mergeId)
  })
}

export async function removeFromMerge(
  actor: AuthenticatedActor, input: { mergeId: number; billId: number; idempotencyKey: string }, transaction?: PoolConnection,
): Promise<BillMergeView> {
  return inTransaction(transaction, async (connection) => {
    const bill = await lockBill(connection, actor, input.billId)
    const merge = await lockMerge(connection, actor, input.mergeId)
    if (merge.status !== 'OPEN') throw mergeClosed(merge.status)
    if ((await readBillMerges(connection, actor, [input.billId])).get(input.billId)?.id !== input.mergeId) {
      throw new AppError(404, 'MERGE_BILL_NOT_FOUND', 'Bill này không còn trong bill gộp.')
    }
    await leaveMerge(connection, actor, input.billId)
    // Bàn trả rời đi thì không còn ai trả hộ: cả nhóm rã.
    await dissolveIfAlone(connection, actor, merge, Number(bill.visit_id) === merge.payerVisitId)
    await logPaymentAction(connection, actor, {
      action: 'BILL_MERGE_REMOVED', entityType: 'bill_merge', entityId: input.mergeId, idempotencyKey: input.idempotencyKey,
      changes: { type: 'bill_merge_removed', visitId: Number(bill.visit_id), billId: input.billId, billCode: bill.bill_code },
    })
    await bumpVenue(connection, actor)
    return readMerge(connection, actor, input.mergeId)
  })
}

export async function collectMerge(
  actor: AuthenticatedActor, input: CollectMergeInput, transaction?: PoolConnection,
): Promise<{ merge: BillMergeView; group: BillGroupView; releasedTables: string[] }> {
  const businessDate = await prepareCollection(actor, input)
  return inTransaction(transaction, async (connection) => {
    const billIds = await readMemberBillIds(committedReadPool, actor, input.mergeId)
    // Nhóm vừa rã thì không còn bill nào để khoá; dòng nhóm bên dưới nói lý do.
    const bills = billIds.length ? await lockBills(connection, actor, billIds) : []
    const { status } = await lockMerge(connection, actor, input.mergeId)
    if (status !== 'OPEN') throw mergeClosed(status)
    // Máy khác vừa gộp thêm hoặc bỏ gộp trong lúc chờ khoá thì những bill đang giữ không còn đúng.
    if ((await readMemberBillIds(connection, actor, input.mergeId)).join() !== billIds.join()) {
      throw new AppError(409, 'MERGE_CHANGED', 'Bill gộp vừa thay đổi trên máy khác. Xem lại rồi thu.')
    }
    const visitIds = new Set(bills.map((bill) => Number(bill.visit_id)))
    if (input.keepSeatedVisitIds.some((visitId) => !visitIds.has(visitId))) {
      throw new AppError(409, 'MERGE_CHANGED', 'Bill gộp vừa thay đổi trên máy khác. Xem lại rồi thu.')
    }
    const { groupId, releasedTables } = await collectBills(connection, actor, businessDate, input, bills,
      (visitId) => input.keepSeatedVisitIds.includes(visitId))
    await connection.execute(
      `UPDATE bill_merges SET status = 'COLLECTED', collection_group_id = ?, closed_at = UTC_TIMESTAMP(3) WHERE venue_id = ? AND id = ?`,
      [groupId, actor.venueId, input.mergeId],
    )
    return {
      merge: await readMerge(connection, actor, input.mergeId), group: await readGroup(connection, actor, groupId), releasedTables,
    }
  })
}

export const getMerge = (actor: AuthenticatedActor, mergeId: number): Promise<BillMergeView> => readMerge(databasePool, actor, mergeId)

async function readMemberBillIds(executor: Executor, actor: AuthenticatedActor, mergeId: number): Promise<number[]> {
  const [rows] = await executor.execute<(RowDataPacket & { bill_id: number | string })[]>(
    'SELECT bill_id FROM bill_merge_members WHERE venue_id = ? AND merge_id = ? AND removed_at IS NULL ORDER BY bill_id',
    [actor.venueId, mergeId],
  )
  return rows.map((row) => Number(row.bill_id))
}

async function readMerge(executor: Executor, actor: AuthenticatedActor, mergeId: number): Promise<BillMergeView> {
  const [merges] = await executor.execute<(RowDataPacket & {
    status: BillMergeRef['status']
    payer_visit_id: number | string
    payer: string | null
    collection_group_id: number | string | null
    created_at: Date | string
    created_by: string
  })[]>(
    `SELECT m.status, m.payer_visit_id, ${placeSql()} AS payer, m.collection_group_id, m.created_at, u.display_name AS created_by
       FROM bill_merges AS m
       JOIN visits AS v ON v.venue_id = m.venue_id AND v.id = m.payer_visit_id
       JOIN users AS u ON u.id = m.created_by_user_id
      WHERE m.organization_id = ? AND m.venue_id = ? AND m.id = ?`,
    [actor.organizationId, actor.venueId, mergeId],
  )
  const merge = merges[0]
  if (!merge) throw new AppError(404, 'MERGE_NOT_FOUND', 'Không tìm thấy bill gộp này.')
  const payerVisitId = Number(merge.payer_visit_id)
  const billIds = await readMemberBillIds(executor, actor, mergeId)
  const bills: BillView[] = []
  for (const billId of billIds) bills.push(await readBillView(executor, actor, billId))
  const visitIds = [...new Set(bills.map((bill) => bill.visitId))]
  const places = visitIds.length ? await readPlaces(executor, actor, visitIds) : new Map<number, string>()

  const fresh = new Map<number, { itemCount: number; totalVnd: number }>()
  if (merge.status === 'OPEN') {
    const vat = await readVatRate(executor, actor)
    for (const visitId of visitIds) fresh.set(visitId, await readFreePart(executor, actor, visitId, vat))
  }
  const parts = bills.map((bill): BillMergePartView => ({
    billId: bill.id, billCode: bill.billCode, visitId: bill.visitId, tableLabel: places.get(bill.visitId)!,
    mergedAt: bill.merge!.mergedAt, mergedBy: bill.merge!.mergedBy, lines: bill.lines,
    subtotalVnd: bill.subtotalVnd, vatVnd: bill.vatVnd, roundingAdjustmentVnd: bill.roundingAdjustmentVnd, totalVnd: bill.totalVnd,
    needsRecalculation: bill.needsRecalculation, isSplit: bill.isSplit,
    newItemCount: fresh.get(bill.visitId)?.itemCount ?? 0, newTotalVnd: fresh.get(bill.visitId)?.totalVnd ?? 0,
  }))
  // Bàn trả đứng đầu, rồi theo giờ gộp.
  parts.sort((a, b) => Number(b.visitId === payerVisitId) - Number(a.visitId === payerVisitId)
    || a.mergedAt.localeCompare(b.mergedAt) || a.billId - b.billId)
  const totals = sum(parts)
  return {
    id: mergeId, status: merge.status, payer: { visitId: payerVisitId, tableLabel: merge.payer ?? '—' },
    createdAt: iso(merge.created_at), createdBy: merge.created_by, parts, ...totals,
    ...(merge.status === 'OPEN' && bills.length
      ? await groupQrs(executor, actor, bills, totals.totalVnd) : { qr: null, backupQr: null }),
    collectionGroupId: merge.collection_group_id === null ? null : Number(merge.collection_group_id),
  }
}
