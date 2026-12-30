/**
 * Đợt 3, Việc 5 (Q65) — thu một lần cho nhiều bill của nhiều bàn không ghép.
 *
 * Mọi bill nằm trong một transaction: thu xong hết hoặc không bill nào. Mỗi bill giữ mã, số tiền và cách làm tròn của nó và
 * có lần thu riêng, nên doanh thu, đối soát và lịch sử từng bàn đọc như khi thu lẻ. Tổng thu = tổng các bill, không làm tròn lại.
 *
 * Thứ tự khoá: lượt khách tăng dần, bill của lượt đó, rồi `cash_shifts` → `venues`. Hai máy thu hai nhóm có chung bill không
 * khoá chéo nhau; máy sau báo bill đã thu.
 */
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { createHash } from 'node:crypto'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { assertPendingOrdersAcknowledged } from '../orders/pending-order.repository.js'
import { businessDateString } from './bill-code.js'
import type { PaymentQrView, ReceivingAccount, SeatedChoice } from './bill.model.js'
import { qrFor } from './bill.repository.js'
import { openCashShiftId } from './cash-drawer.repository.js'
import { assertNotInMerge, placeSql } from './merge-state.js'
import { requirePaymentFeature } from './payment-features.js'
import { logPaymentAction } from './payment-log.js'
import {
  assertBillIsCurrent, assertNoReturnWaiting, assertPayable, billOwners, bumpVenue, cancelPendingPayment, finalizeBill, lockBill, overpaidOf,
  readMoney, requireTransferProof, type LockedBillRow,
} from './payment.repository.js'
import { readBackupQrConfiguration, readQrConfiguration, savedQrBeneficiary } from './qr-config.js'
import { refundedSql } from './refund-sql.js'
import { inTransaction } from './transaction.js'
import { assertWithinVoidWindow, currentBusinessDate } from './void-window.js'
import { fullyRefunded, voidLockedBill, type RefundMethod } from './void.repository.js'

export type GroupMethod = 'CASH' | 'BANK_TRANSFER' | 'CARD'

/** Đủ cho mọi nhóm khách thật; chặn một yêu cầu khoá cả quán. */
export const MAX_GROUP_BILLS = 30

export interface GroupBillView {
  billId: number
  billCode: string
  visitId: number
  tableLabel: string
  businessDate: string
  totalVnd: number
  /** Bill tách: thu xong phải chọn khách còn ngồi hay trả bàn. */
  isSplit: boolean
  /** Đã hoàn từng món sau khi thu. Huỷ cả lần thu chỉ trả phần còn lại. */
  refundedVnd: number
}

export interface GroupPreviewView {
  totalVnd: number
  bills: GroupBillView[]
  /** Mã QR đúng bằng tổng cả nhóm; `null` khi quán chưa khai tài khoản đó. */
  qr: PaymentQrView | null
  backupQr: PaymentQrView | null
}

export interface BillGroupView {
  id: number
  businessDate: string
  method: GroupMethod
  receivingAccount: ReceivingAccount | null
  totalVnd: number
  refundedVnd: number
  tenderedVnd: number | null
  changeVnd: number
  overpaidVnd: number
  cardReference: string | null
  collectedBy: string
  collectedAt: string
  bills: GroupBillView[]
  void: { by: string; at: string; reason: string; refundMethod: RefundMethod } | null
}

/** Cách khách trả, chung cho "Thu chung" và bill gộp. */
export interface CollectionInput {
  /** Tổng màn hình đang hiện cho khách. Lệch thì không thu. */
  expectedTotalVnd: number
  method: GroupMethod
  tenderedAmountVnd?: number
  account?: ReceivingAccount
  observedTransfer?: boolean
  receivedAmountVnd?: number
  proofSkipReason?: string
  /** Bắt buộc với `CARD`; ghi vào từng lần thu của nhóm. */
  cardReference?: string
  /** Người thu đã xem bàn còn đơn chờ leader và vẫn đi tiếp. Vắng mà còn đơn chờ thì 409 `PENDING_ORDERS_WAITING`. */
  acknowledgePendingOrders?: boolean
  idempotencyKey: string
}

export interface CollectGroupInput extends CollectionInput, SeatedChoice {
  billIds: number[]
}

interface GroupBillRow extends RowDataPacket {
  id: number | string
  bill_code: string
  visit_id: number | string
  business_date: Date | string
  total_vnd: number | string
  place: string | null
  is_split: number | string
  /** Chỉ đọc khi bill đã thu. */
  refunded_vnd?: number | string
}

const iso = (value: Date | string) => (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()

const toBill = (row: GroupBillRow): GroupBillView => ({
  billId: Number(row.id),
  billCode: row.bill_code,
  visitId: Number(row.visit_id),
  tableLabel: row.place ?? '—',
  businessDate: businessDateString(row.business_date),
  totalVnd: Number(row.total_vnd),
  isSplit: Boolean(Number(row.is_split)),
  refundedVnd: Number(row.refunded_vnd ?? 0),
})

/** Bill đã xuất, chưa thu của quán, kể cả của ca trước và của khách đứng. Bill đang gộp thì thu ở bill gộp, nên không có ở đây. */
export async function listGroupCandidates(actor: AuthenticatedActor): Promise<GroupBillView[]> {
  await requirePaymentFeature(actor, 'groupCollect')
  const [rows] = await databasePool.execute<GroupBillRow[]>(
    `SELECT b.id, b.bill_code, b.visit_id, b.business_date, b.total_vnd, b.is_split, ${placeSql()} AS place
       FROM bills AS b JOIN visits AS v ON v.venue_id = b.venue_id AND v.id = b.visit_id
      WHERE b.organization_id = ? AND b.venue_id = ? AND b.status = 'AWAITING_PAYMENT'
        AND NOT EXISTS (SELECT 1 FROM bill_merge_members AS mm WHERE mm.venue_id = b.venue_id AND mm.active_slot = b.id)
      ORDER BY b.business_date DESC, b.id LIMIT 300`,
    [actor.organizationId, actor.venueId],
  )
  return rows.map(toBill)
}

/** Nội dung chuyển khoản mang mã bill đầu tiên và số bill, để đối soát tra được từ sao kê. */
const groupNote = (bills: readonly { billCode: string }[]) => `${bills[0]!.billCode}-G${bills.length}`

export async function previewGroup(actor: AuthenticatedActor, billIds: readonly number[]): Promise<GroupPreviewView> {
  await requirePaymentFeature(actor, 'groupCollect')
  const candidates = new Map((await listGroupCandidates(actor)).map((bill) => [bill.billId, bill]))
  const bills = [...billIds].sort((a, b) => a - b).map((billId) => candidates.get(billId))
  if (bills.some((bill) => bill === undefined)) {
    throw new AppError(409, 'GROUP_BILL_UNAVAILABLE', 'Có bill không còn chờ thu. Tải lại danh sách rồi chọn lại.')
  }
  const chosen = bills as GroupBillView[]
  const totalVnd = chosen.reduce((sum, bill) => sum + bill.totalVnd, 0)
  return { totalVnd, bills: chosen, ...await groupQrs(databasePool, actor, chosen, totalVnd) }
}

/** Hai mã QR đúng bằng tổng. `bills` xếp theo mã bill tăng dần, như lúc thu, để mã khách quét trùng mã ghi vào lần thu. */
export async function groupQrs(
  executor: Pool | PoolConnection, actor: AuthenticatedActor, bills: readonly { billCode: string }[], totalVnd: number,
): Promise<{ qr: PaymentQrView | null; backupQr: PaymentQrView | null }> {
  const [primary, backup] = await Promise.all([readQrConfiguration(executor, actor), readBackupQrConfiguration(executor, actor)])
  const view = (config: typeof primary): PaymentQrView | null => {
    const qr = qrFor(config, groupNote(bills), totalVnd)
    return qr && {
      provider: qr.provider, payload: qr.payload, transferNote: qr.transferNote,
      ...savedQrBeneficiary(qr.payload, config), amountVnd: totalVnd,
    }
  }
  return { qr: view(primary), backupQr: view(backup) }
}

/** Khoá từng lượt rồi bill của lượt đó, theo mã tăng dần. Trả về theo mã bill tăng dần. */
export async function lockBills(
  connection: PoolConnection, actor: AuthenticatedActor, billIds: readonly number[],
): Promise<LockedBillRow[]> {
  const visits = await billOwners(actor, billIds)
  const order = [...billIds].sort((a, b) => (visits.get(a) ?? 0) - (visits.get(b) ?? 0) || a - b)
  const bills: LockedBillRow[] = []
  for (const billId of order) bills.push(await lockBill(connection, actor, billId))
  return bills.sort((a, b) => Number(a.id) - Number(b.id))
}

export async function collectGroup(
  actor: AuthenticatedActor, input: CollectGroupInput, transaction?: PoolConnection,
): Promise<{ group: BillGroupView; releasedTables: string[] }> {
  // Đọc cấu hình bằng kết nối khác: lệnh đọc đầu tiên của transaction phải là khoá lượt khách (xem `lockBill`).
  await requirePaymentFeature(actor, 'groupCollect')
  const businessDate = await prepareCollection(actor, input)
  return inTransaction(transaction, async (connection) => {
    const bills = await lockBills(connection, actor, input.billIds)
    await assertNotInMerge(connection, actor, input.billIds)
    // Lựa chọn khách còn ngồi chỉ dành cho bàn có bill tách; bàn trả bill thường vẫn đóng như trước.
    const splitVisits = new Set(bills.filter((bill) => Number(bill.is_split)).map((bill) => Number(bill.visit_id)))
    const { groupId, releasedTables } = await collectBills(connection, actor, businessDate, input, bills,
      (visitId) => (splitVisits.has(visitId) ? input.keepSeated : false))
    return { group: await readGroup(connection, actor, groupId), releasedTables }
  })
}

/** Kiểm phần không cần khoá, trả về ngày kinh doanh của lần thu. Đọc trước transaction: xem `lockBill`. */
export async function prepareCollection(actor: AuthenticatedActor, input: CollectionInput): Promise<string> {
  if (input.method === 'CARD') await requirePaymentFeature(actor, 'card')
  if (input.method === 'BANK_TRANSFER' && input.observedTransfer !== true) {
    throw new AppError(422, 'TRANSFER_NOT_OBSERVED', 'Phải xác nhận đã thấy tiền về trước khi ghi nhận thanh toán.')
  }
  return currentBusinessDate(actor)
}

/** Lõi của một lần thu nhiều bill. Mọi bill đang được khoá; `keepSeated` trả lời khách của từng lượt còn ngồi hay không. */
export async function collectBills(
  connection: PoolConnection, actor: AuthenticatedActor, businessDate: string, input: CollectionInput,
  bills: readonly LockedBillRow[], keepSeated: (visitId: number) => boolean | undefined,
): Promise<{ groupId: number; releasedTables: string[] }> {
  const billIds = bills.map((bill) => Number(bill.id))
  for (const bill of bills) {
    await assertPayable(connection, actor, bill)
    await assertBillIsCurrent(connection, actor, bill)
  }
  await assertNoReturnWaiting(connection, actor, billIds)
  await assertPendingOrdersAcknowledged(
    connection, actor, [...new Set(bills.map((bill) => Number(bill.visit_id)))], input.acknowledgePendingOrders,
  )
  const totalVnd = bills.reduce((sum, bill) => sum + readMoney(bill.total_vnd, 'total_vnd'), 0)
  if (totalVnd !== input.expectedTotalVnd) {
    throw new AppError(409, 'GROUP_TOTAL_CHANGED', 'Tổng tiền vừa thay đổi. Xem lại số mới rồi thu.', {
      totalVnd, expectedTotalVnd: input.expectedTotalVnd,
    })
  }

  let payload: string | null = null
  let transferNote: string | null = null
  let overpaidVnd = 0
  let proofSkipReason: string | null = null
  const account = input.method === 'BANK_TRANSFER' ? input.account ?? 'PRIMARY' : null
  if (input.method === 'CASH') {
    if (input.tenderedAmountVnd === undefined) {
      throw new AppError(400, 'CASH_AMOUNT_REQUIRED', 'Phải nhập số tiền khách đưa.')
    }
    if (input.tenderedAmountVnd < totalVnd) {
      throw new AppError(422, 'CASH_AMOUNT_INSUFFICIENT', 'Khách đưa chưa đủ tiền.', {
        amountVnd: totalVnd, tenderedAmountVnd: input.tenderedAmountVnd, shortfallVnd: totalVnd - input.tenderedAmountVnd,
      })
    }
  } else if (input.method === 'BANK_TRANSFER') {
    const config = account === 'BACKUP'
      ? await readBackupQrConfiguration(connection, actor)
      : await readQrConfiguration(connection, actor)
    const qr = qrFor(config, groupNote(bills.map((bill) => ({ billCode: bill.bill_code }))), totalVnd)
    if (!qr) {
      throw new AppError(409, 'PAYMENT_QR_NOT_CONFIGURED', 'Quán chưa khai tài khoản nhận tiền này. Hãy thu tiền mặt.')
    }
    payload = qr.payload
    transferNote = qr.transferNote
    overpaidVnd = overpaidOf(totalVnd, input.receivedAmountVnd)
    proofSkipReason = await requireTransferProof(connection, actor, billIds, input.proofSkipReason)
  }

  // Trả lại tiền thừa của lần chuyển khoản cũng lấy từ két đang mở.
  const cashShiftId = input.method === 'CASH' || overpaidVnd ? await openCashShiftId(connection, actor) : null
  const [created] = await connection.execute<ResultSetHeader>(
    `INSERT INTO bill_collection_groups
       (organization_id, venue_id, business_date, method, bill_count, total_vnd, tendered_vnd, collected_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      actor.organizationId, actor.venueId, businessDate, input.method, bills.length, totalVnd,
      input.method === 'CASH' ? input.tenderedAmountVnd! : null, actor.userId,
    ],
  )
  const groupId = created.insertId

  const releasedTables: string[] = []
  for (const [index, bill] of bills.entries()) {
    const billId = Number(bill.id)
    const amountVnd = readMoney(bill.total_vnd, 'total_vnd')
    await cancelPendingPayment(connection, actor, billId, 'GROUP_COLLECTED')
    // Khách trả một lần cho cả nhóm: tiền đưa và tiền thối nằm ở bảng nhóm, phần chuyển thừa ghi vào bill đầu tiên.
    const overpaidHere = index === 0 && overpaidVnd > 0
    const [payment] = await connection.execute<ResultSetHeader>(
      `INSERT INTO bill_payments
         (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd, tendered_amount_vnd,
          confirmation_mode, qr_provider, qr_payload, qr_payload_sha256, qr_transfer_note, receiving_account,
          overpaid_vnd, proof_skip_reason, card_reference, cash_shift_id, collection_group_id,
          collected_by_user_id, confirmed_by_user_id, confirmed_at, idempotency_key)
       VALUES (?, ?, ?, ?, ?, 'CAPTURED', ?, ?, 'MANUAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?)`,
      [
        actor.organizationId, actor.venueId, billId, businessDateString(bill.business_date), input.method, amountVnd,
        input.method === 'CASH' ? amountVnd : null,
        payload === null ? null : 'VIETQR_DYNAMIC', payload,
        payload === null ? null : createHash('sha256').update(payload).digest('hex'), transferNote, account,
        overpaidHere ? overpaidVnd : null, proofSkipReason,
        input.method === 'CARD' ? input.cardReference! : null,
        input.method === 'CASH' || overpaidHere ? cashShiftId : null, groupId,
        actor.userId, actor.userId, input.idempotencyKey,
      ],
    )
    const settlement = await finalizeBill(connection, actor, bill, keepSeated(Number(bill.visit_id)))
    releasedTables.push(...settlement?.releasedTables ?? [])
    await logPaymentAction(connection, actor, {
      action: 'BILL_PAYMENT_CAPTURED', entityType: 'bill_payment', entityId: payment.insertId,
      idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'bill_payment_captured', billId, billCode: bill.bill_code, method: input.method, amountVnd,
        collectionGroupId: groupId, groupTotalVnd: totalVnd, groupBillCount: bills.length,
        ...(input.method === 'CARD' ? { cardReference: input.cardReference } : {}),
        ...(account ? { receivingAccount: account, observedTransfer: true } : {}),
        ...(overpaidHere ? { overpaidVnd } : {}),
        ...(proofSkipReason ? { proofSkipReason } : {}),
      },
    })
  }
  await bumpVenue(connection, actor)
  return { groupId, releasedTables }
}

export async function getBillGroup(actor: AuthenticatedActor, groupId: number): Promise<BillGroupView> {
  return readGroup(databasePool, actor, groupId)
}

export interface VoidGroupInput {
  groupId: number
  refundMethod: RefundMethod
  reason: string
  idempotencyKey: string
}

/** Huỷ cả lần thu chung: mọi bill cùng quay về chưa thu, hoặc không bill nào. */
export async function voidGroup(
  actor: AuthenticatedActor, input: VoidGroupInput, transaction?: PoolConnection,
): Promise<BillGroupView> {
  await requirePaymentFeature(actor, 'voidPaid')
  const currentDate = await currentBusinessDate(actor)
  // Bill của một nhóm không bao giờ đổi, nên đọc trước khi khoá.
  const { bills: members } = await getBillGroup(actor, input.groupId)
  return inTransaction(transaction, async (connection) => {
    const bills = await lockBills(connection, actor, members.map((bill) => bill.billId))
    let returnedVnd = 0
    for (const bill of bills) {
      await assertWithinVoidWindow(actor, businessDateString(bill.business_date), currentDate)
      returnedVnd += await voidLockedBill(connection, actor, bill, {
        billId: Number(bill.id), refundMethod: input.refundMethod, reason: input.reason, idempotencyKey: input.idempotencyKey,
      }, currentDate)
    }
    if (returnedVnd === 0) throw fullyRefunded(bills.map((bill) => bill.bill_code).join(', '))
    await connection.execute(
      "UPDATE bill_collection_groups SET status = 'REFUNDED' WHERE venue_id = ? AND id = ?", [actor.venueId, input.groupId],
    )
    await bumpVenue(connection, actor)
    return readGroup(connection, actor, input.groupId)
  })
}

export async function readGroup(
  executor: Pick<PoolConnection, 'execute'>, actor: AuthenticatedActor, groupId: number,
): Promise<BillGroupView> {
  const [groups] = await executor.execute<(RowDataPacket & {
    business_date: Date | string
    method: GroupMethod
    total_vnd: number | string
    tendered_vnd: number | string | null
    change_vnd: number | string
    collected_at: Date | string
    collected_by: string
  })[]>(
    `SELECT g.business_date, g.method, g.total_vnd, g.tendered_vnd, g.change_vnd, g.collected_at, u.display_name AS collected_by
       FROM bill_collection_groups AS g JOIN users AS u ON u.id = g.collected_by_user_id
      WHERE g.organization_id = ? AND g.venue_id = ? AND g.id = ?`,
    [actor.organizationId, actor.venueId, groupId],
  )
  const group = groups[0]
  if (!group) throw new AppError(404, 'BILL_GROUP_NOT_FOUND', 'Không tìm thấy lần thu chung này.')
  const [rows] = await executor.execute<(GroupBillRow & {
    receiving_account: ReceivingAccount | null
    overpaid_vnd: number | string | null
    card_reference: string | null
    voided_at: Date | string | null
    voided_by: string
    reason: string
    refund_method: RefundMethod
  })[]>(
    `SELECT b.id, b.bill_code, b.visit_id, b.business_date, b.total_vnd, b.is_split, ${refundedSql('b')} AS refunded_vnd, p.receiving_account, p.overpaid_vnd, p.card_reference,
            COALESCE(vo.table_label, ${placeSql()}) AS place, vo.voided_at, vu.display_name AS voided_by, vo.reason, vo.refund_method
       FROM bill_payments AS p
       JOIN bills AS b ON b.venue_id = p.venue_id AND b.id = p.bill_id
       JOIN visits AS v ON v.venue_id = b.venue_id AND v.id = b.visit_id
       LEFT JOIN bill_voids AS vo ON vo.venue_id = p.venue_id AND vo.payment_id = p.id
       LEFT JOIN users AS vu ON vu.id = vo.voided_by_user_id
      WHERE p.venue_id = ? AND p.collection_group_id = ? ORDER BY b.id`,
    [actor.venueId, groupId],
  )
  const first = rows[0]!
  return {
    id: groupId,
    businessDate: businessDateString(group.business_date),
    method: group.method,
    receivingAccount: first.receiving_account,
    totalVnd: Number(group.total_vnd),
    refundedVnd: rows.reduce((sum, row) => sum + Number(row.refunded_vnd), 0),
    tenderedVnd: group.tendered_vnd === null ? null : Number(group.tendered_vnd),
    changeVnd: Number(group.change_vnd),
    overpaidVnd: Number(first.overpaid_vnd ?? 0),
    cardReference: first.card_reference,
    collectedBy: group.collected_by,
    collectedAt: iso(group.collected_at),
    bills: rows.map(toBill),
    void: first.voided_at === null ? null : {
      by: first.voided_by, at: iso(first.voided_at), reason: first.reason, refundMethod: first.refund_method,
    },
  }
}
