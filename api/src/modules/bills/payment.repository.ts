/**
 * TU-46 — thu tiền một bill.
 *
 * Hai phương thức, hai số bước, và sự khác nhau đó là cố ý:
 *
 * - TIỀN MẶT là MỘT bước. Nhân viên đang cầm tiền trong tay; bắt họ tick thêm
 *   một ô "đã nhận đủ" là thêm một lần chạm cho một điều họ vừa làm.
 * - CHUYỂN KHOẢN là HAI bước: sinh QR (`PENDING`), rồi xác nhận tay
 *   (`CAPTURED`). Chưa có cổng thanh toán (CH-02), nên người bấm đang THAY cổng
 *   khẳng định tiền đã về. Một ô tick và một cái tên là cái giá rẻ nhất để khi
 *   sao kê lệch có người trả lời được. Việc này không mâu thuẫn quyết định
 *   22/11 "bấm thanh toán là coi như xong": vẫn không chờ webhook, vẫn đóng
 *   bill ngay khi bấm.
 *
 * Thu tiền xong thì Phiên ĐÓNG, bàn về Trống và lượt khách +1 — tất cả TRONG
 * CÙNG transaction đã ghi giao dịch. Tách ra thành transaction thứ hai nghĩa là
 * có một khoảnh khắc tiền đã ghi mà bàn vẫn bận, và một lần mất kết nối ở giữa
 * sẽ để nó kẹt ở đó tới hết ca.
 *
 * Cụm bàn ghép GIỮ quan hệ ghép sau khi thanh toán (TN-12): `closeVisitWithinTransaction`
 * dùng `dissolveUnusedGroups`, hàm này chỉ thu hồi cụm CLAIM tạm thời và không
 * bao giờ chạm cụm LAYOUT của Lễ tân. Tách cụm là thao tác riêng của Lễ tân.
 */
import { createHash } from 'node:crypto'

import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { leaderOrdersEnabled } from '../orders/leader-orders.settings.js'
import { assertPendingOrdersAcknowledged } from '../orders/pending-order.repository.js'
import { clearBillRequest } from '../tables/visit-bill-request.repository.js'
import { closeVisitWithinTransaction } from '../visits/visit.repository.js'
import { billNeedsRecalculation, qrFor, readBillSources, readBillView, reissueBill, staleBillSql } from './bill.repository.js'
import { openCashShiftId } from './cash-drawer.repository.js'
import { clearCredit, insertDebt, prepareCredit } from './debt.repository.js'
import { readPaymentFeatures, requirePaymentFeature } from './payment-features.js'
import { assertNotInMerge, dissolveIfAlone, joinMerge, leaveMerge, lockMerge, readBillMerges } from './merge-state.js'
import { logPaymentAction } from './payment-log.js'
import { billedQuantitySql } from './refund-sql.js'
import {
  missingQrSettings,
  readBackupQrConfiguration,
  readQrConfiguration,
  savedQrBeneficiary,
  type QrConfiguration,
} from './qr-config.js'
import type {
  BillView,
  CapturePaymentInput,
  ConfirmPaymentInput,
  PaymentMethod,
  PaymentView,
  RecalculatedBillView,
  SettlementView,
} from './bill.model.js'

/* ------------------------------ cấu hình QR ------------------------------- */

/**
 * Cấu hình tài khoản nhận tiền, hoặc 409 khi quán chưa khai.
 *
 * Từ v1.1, chuỗi QR được sinh lúc XUẤT HOÁ ĐƠN và lưu trên `bills`; hàm này chỉ
 * còn dùng để dựng phần hiển thị (tên chủ tài khoản, số đã che) và để báo lỗi
 * đúng nghĩa khi Thu ngân chọn Chuyển khoản trên một hoá đơn không có QR.
 */
async function requireQrConfiguration(
  connection: PoolConnection,
  actor: AuthenticatedActor,
): Promise<QrConfiguration> {
  const config = await readQrConfiguration(connection, actor)
  if (!config) {
    throw new AppError(
      409,
      'PAYMENT_QR_NOT_CONFIGURED',
      'Chưa cấu hình tài khoản nhận tiền cho mã QR. Thu tiền mặt vẫn dùng được.',
      { missing: await missingQrSettings(connection, actor) },
    )
  }
  return config
}

/* --------------------------------- đọc bill ------------------------------- */

export interface LockedBillRow extends RowDataPacket {
  id: number | string
  visit_id: number | string
  business_date: Date | string
  bill_code: string
  status: string
  total_vnd: number | string
  qr_payload: string | null
  qr_transfer_note: string | null
  is_split: number | string
  split_from_bill_id: number | string | null
  split_note: string | null
  version: number | string
}

/** Bill → lượt khách. `visit_id` của bill không bao giờ đổi, nên đọc bằng kết nối khác được (xem `lockBill`). */
export async function billOwners(actor: AuthenticatedActor, billIds: readonly number[]): Promise<Map<number, number>> {
  const [rows] = await committedReadPool.execute<(RowDataPacket & { id: number | string; visit_id: number | string })[]>(
    `SELECT id, visit_id FROM bills
      WHERE organization_id = ? AND venue_id = ? AND id IN (${billIds.map(() => '?').join(', ')})`,
    [actor.organizationId, actor.venueId, ...billIds],
  )
  return new Map(rows.map((row) => [Number(row.id), Number(row.visit_id)]))
}

/**
 * Khoá lượt khách rồi mới khoá bill; phải là lệnh đọc ĐẦU TIÊN của transaction thu tiền.
 *
 * Gửi đơn, sửa số lượng, duyệt hủy, xuất hoá đơn, trả bàn, chuyển bàn và đóng ngày đều khoá lượt khách. Giữ khoá đó từ đầu
 * thì không món hay bill nào của lượt đổi được cho tới khi commit. Ảnh chụp dữ liệu của transaction chỉ mở ở lệnh đọc
 * thường đầu tiên, tức là sau khoá này, nên `finalizeBill` thấy cả đơn vừa commit trong lúc chờ khoá. Vì vậy mã lượt khách
 * đọc bằng kết nối khác. Không dùng `FOR SHARE` ở `finalizeBill`: nó khoá cả khoảng trống chỉ mục của lượt khách khác.
 */
export async function lockBill(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  billId: number,
): Promise<LockedBillRow> {
  // Không có bill thì câu khoá bên dưới trả 404.
  const visitId = (await billOwners(actor, [billId])).get(billId)
  if (visitId !== undefined) {
    await connection.execute(
      'SELECT id FROM visits WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE',
      [actor.organizationId, actor.venueId, visitId],
    )
  }
  const [rows] = await connection.execute<LockedBillRow[]>(
    `SELECT id, visit_id, business_date, bill_code, status, total_vnd,
            qr_payload, qr_transfer_note, is_split, split_from_bill_id, split_note, version FROM bills
      WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, billId],
  )
  const bill = rows[0]
  // 404 chứ không 403 khi bill thuộc quán khác: một 403 nói rằng nó có tồn tại.
  if (!bill) throw new AppError(404, 'BILL_NOT_FOUND', 'Không tìm thấy bill trong địa điểm này.')
  return bill
}

interface PendingPaymentRow extends RowDataPacket {
  id: number | string
  method: PaymentMethod
  receiving_account: string | null
}

/**
 * Giao dịch QR đang chờ của bill, nhiều nhất một (`uq_bill_payments_pending`). Chỉ gọi sau `lockBill`.
 *
 * Đọc THƯỜNG, và chỉ sửa đúng dòng theo mã: một UPDATE hay FOR UPDATE lọc theo bill mà không khớp dòng nào vẫn khoá
 * khoảng trống chỉ mục, và hai bill khác nhau cùng giữ khoảng trống đó thì chặn lệnh INSERT của nhau tới deadlock. Khoá
 * lượt khách từ `lockBill` đã xếp hàng mọi lần thu của bill này, nên đọc thường vẫn thấy dữ liệu mới nhất.
 */
async function findPendingPayment(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  billId: number,
): Promise<PendingPaymentRow | undefined> {
  const [rows] = await connection.execute<PendingPaymentRow[]>(
    `SELECT id, method, receiving_account FROM bill_payments
      WHERE venue_id = ? AND bill_id = ? AND status = 'PENDING'`,
    [actor.venueId, billId],
  )
  return rows[0]
}

type CancelReason = 'METHOD_SWITCHED' | 'BILL_RECALCULATED' | 'GROUP_COLLECTED' | 'BILL_SPLIT' | 'BILL_UNSPLIT' | 'BILL_MERGED'

async function cancelPayment(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  paymentId: number,
  reason: CancelReason,
): Promise<void> {
  await connection.execute(
    `UPDATE bill_payments
        SET status = 'CANCELLED', failure_code = ?, updated_at = UTC_TIMESTAMP(3), version = version + 1
      WHERE venue_id = ? AND id = ? AND status = 'PENDING'`,
    [reason, actor.venueId, paymentId],
  )
}

/** Huỷ mã QR đang chờ của bill, nếu có. Chỉ gọi sau `lockBill`. */
export async function cancelPendingPayment(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  billId: number,
  reason: CancelReason,
): Promise<void> {
  const pending = await findPendingPayment(connection, actor, billId)
  if (pending) await cancelPayment(connection, actor, Number(pending.id), reason)
}

/** Bỏ một bill chưa thu để thay bằng bill khác: huỷ mã QR đang chờ, giữ nguyên dòng và số tiền cũ. Chỉ gọi khi đang giữ khoá lượt khách. */
export async function replaceUnpaidBill(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  billId: number,
  reason: CancelReason,
): Promise<void> {
  await cancelPendingPayment(connection, actor, billId, reason)
  await connection.execute(
    `UPDATE bills SET status = 'VOIDED', updated_at = UTC_TIMESTAMP(3), version = version + 1
      WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'AWAITING_PAYMENT'`,
    [actor.organizationId, actor.venueId, billId],
  )
}

interface SettledRow extends RowDataPacket {
  id: number | string
  method: PaymentMethod
  confirmed_at: Date | string
  display_name: string
  user_id: number | string
}

/**
 * Giao dịch đã thu của bill, nếu có.
 *
 * Dùng để trả về câu "thiết bị khác đã thu, lúc mấy giờ, ai thu" thay vì một
 * lỗi trống — mockup Màn 5/6 yêu cầu đúng câu đó, và chỉ cho `Về danh sách`.
 */
async function findSettledPayment(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  billId: number,
): Promise<{ paymentId: number; method: PaymentMethod; paidAt: string; paidBy: string; paidByUserId: number } | null> {
  const [rows] = await connection.execute<SettledRow[]>(
    `SELECT p.id, p.method, p.confirmed_at, u.display_name, u.id AS user_id
       FROM bill_payments p
       JOIN users u ON u.id = p.confirmed_by_user_id
      WHERE p.venue_id = ? AND p.bill_id = ? AND p.status = 'CAPTURED'`,
    [actor.venueId, billId],
  )
  const row = rows[0]
  if (!row) return null
  return {
    paymentId: Number(row.id),
    method: row.method,
    paidAt: isoDateTime(row.confirmed_at),
    paidBy: row.display_name,
    paidByUserId: Number(row.user_id),
  }
}

function isoDateTime(value: Date | string): string {
  return (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
}

export function readMoney(value: unknown, field: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError(500, 'BILL_AMOUNT_UNREADABLE', 'Không đọc được số tiền của bill.', { field })
  }
  return parsed
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ER_DUP_ENTRY'
}

/**
 * Bill còn thu được không.
 *
 * `BILL_ALREADY_PAID` mang theo ai thu lúc nào, vì màn hình phải nói được câu
 * đó. Một "409 Conflict" trống khiến nhân viên bấm lại ba lần rồi gọi điện.
 */
export async function assertPayable(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  bill: LockedBillRow,
): Promise<void> {
  if (bill.status === 'PAID') {
    const settled = await findSettledPayment(connection, actor, Number(bill.id))
    throw new AppError(409, 'BILL_ALREADY_PAID', 'Bill này đã được thu tiền.', {
      billCode: bill.bill_code,
      ...(settled ?? {}),
    })
  }
  if (bill.status !== 'AWAITING_PAYMENT') {
    throw new AppError(409, 'BILL_NOT_PAYABLE', 'Bill không còn ở trạng thái chờ thanh toán.', {
      status: bill.status,
    })
  }
  const settled = await findSettledPayment(connection, actor, Number(bill.id))
  if (settled) {
    throw new AppError(409, 'BILL_ALREADY_PAID', 'Bill này đã được thu tiền.', {
      billCode: bill.bill_code,
      ...settled,
    })
  }
}

/** Món vừa bị huỷ sau khi xuất bill thì số tiền trên bill đã sai: không thu, bắt tính lại trước. */
export async function assertBillIsCurrent(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  bill: LockedBillRow,
): Promise<void> {
  if (await billNeedsRecalculation(connection, actor, Number(bill.id))) {
    throw new AppError(409, 'BILL_LINES_CHANGED', 'Món trên bill vừa thay đổi. Tính lại bill rồi thu tiền.', {
      billId: Number(bill.id),
      billCode: bill.bill_code,
    })
  }
}

/**
 * Đợt 4: khách đang xin trả một món trên bill này mà leader chưa quyết thì chưa thu, giống lúc xuất bill. Thu xong là món đã
 * trả tiền, leader không bỏ được nữa. Quán tắt leader duyệt đơn thì giữ cách cũ.
 */
export async function assertNoReturnWaiting(
  connection: PoolConnection, actor: AuthenticatedActor, billIds: readonly number[],
): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { bill_code: string; total: number | string })[]>(
    `SELECT b.bill_code, COUNT(DISTINCT c.id) AS total
       FROM bills b
       JOIN bill_line_sources s ON s.venue_id = b.venue_id AND s.bill_id = b.id
       JOIN sales_order_cancellations c ON c.venue_id = s.venue_id AND c.line_id = s.order_line_id AND c.status = 'PENDING'
      WHERE b.organization_id = ? AND b.venue_id = ? AND b.id IN (${billIds.map(() => '?').join(', ')})
      GROUP BY b.id, b.bill_code ORDER BY b.id`,
    [actor.organizationId, actor.venueId, ...billIds],
  )
  if (!rows.length || !await leaderOrdersEnabled(actor, connection)) return
  throw new AppError(409, 'ORDER_CANCELLATION_PENDING',
    `Bill ${rows.map((row) => row.bill_code).join(', ')} có món khách đang xin trả. Nhờ leader quyết xong rồi thu tiền.`,
    { pendingCount: rows.reduce((sum, row) => sum + Number(row.total), 0) })
}

/* -------------------------- đóng Phiên sau khi thu ------------------------ */

interface LockedVisitVersionRow extends RowDataPacket {
  version: number | string
  ended_at: Date | string | null
  paid_marked_at: Date | string | null
}

/**
 * Phiên đóng, bàn về Trống, lượt khách +1 (TN-13, HM-TT-04).
 *
 * `version` đọc DƯỚI khóa dòng mà transaction này đang giữ, nên nó không thể cũ
 * — đó là lý do luồng thanh toán không cần client gửi `expectedVersion` như
 * endpoint Trả bàn thủ công.
 *
 * `end_reason` của Phiên là `GUEST_LEFT` vì CHECK của `visits` chỉ cho ba giá
 * trị; sổ lượt khách thì nhận `AFTER_PAYMENT`, và `countsAsServed` tính nó là
 * một lượt đã phục vụ. Hai tên cho một sự kiện, nhưng mỗi bảng trả lời một câu
 * hỏi khác nhau.
 */
async function settleVisit(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  visitId: number,
  billCode: string,
): Promise<SettlementView> {
  const [rows] = await connection.execute<LockedVisitVersionRow[]>(
    `SELECT version, ended_at, paid_marked_at FROM visits
      WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, visitId],
  )
  const visit = rows[0]
  if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy Phiên bàn.')
  if (visit.ended_at !== null) {
    // Thu bù cho lượt đã đóng: chỉ ghi là đã trả đủ. Bàn đã nhả từ trước và có thể đang có khách khác.
    // Tăng `version` để nút Hoàn tác trả bàn không mở lại một lượt đã thu.
    await connection.execute(
      `UPDATE visits SET paid_marked_at = UTC_TIMESTAMP(3), paid_marked_by_user_id = ?,
              bill_requested_at = NULL, bill_requested_by_user_id = NULL, updated_at = UTC_TIMESTAMP(3), version = version + 1
        WHERE organization_id = ? AND venue_id = ? AND id = ?`,
      [actor.userId, actor.organizationId, actor.venueId, visitId],
    )
    return { visitId, endedAt: isoDateTime(visit.ended_at), releasedTables: [], turn: null }
  }

  await connection.execute(
    `UPDATE visits SET paid_marked_at = UTC_TIMESTAMP(3), paid_marked_by_user_id = ?,
            bill_requested_at = NULL, bill_requested_by_user_id = NULL, updated_at = UTC_TIMESTAMP(3)
      WHERE organization_id = ? AND venue_id = ? AND id = ?`,
    [actor.userId, actor.organizationId, actor.venueId, visitId],
  )

  const closed = await closeVisitWithinTransaction(connection, actor, {
    visitId,
    // `paid_marked_at` vừa UPDATE không chạm `version`, nên con số đọc dưới khóa
    // vẫn đúng với lần UPDATE tiếp theo.
    expectedVersion: Number(visit.version),
    reason: 'GUEST_LEFT',
    turnEndReason: 'AFTER_PAYMENT',
    auditAction: 'VISIT_CLOSED_AFTER_PAYMENT',
    note: `Thanh toán bill ${billCode}`,
  })

  return {
    visitId,
    endedAt: closed.endedAt,
    releasedTables: closed.releasedTables.map((table) => table.code),
    turn: closed.turn === null
      ? null
      : { turnNo: closed.turn.turnNo, scope: closed.turn.scope, counted: closed.turn.counted },
  }
}

/* ------------------------------ ghi giao dịch ----------------------------- */

interface PaymentRow extends RowDataPacket {
  id: number | string
  bill_id: number | string
  method: PaymentMethod
  status: PaymentView['status']
  amount_vnd: number | string
  tendered_amount_vnd: number | string | null
  change_amount_vnd: number | string | null
  confirmation_mode: 'MANUAL' | 'GATEWAY'
  qr_provider: string | null
  qr_payload: string | null
  qr_transfer_note: string | null
  collected_by_user_id: number | string
  collected_by_display_name: string
  confirmed_by_user_id: number | string | null
  confirmed_by_display_name: string | null
  confirmed_at: Date | string | null
  receiving_account: PaymentView['receivingAccount']
  overpaid_vnd: number | string | null
  proof_skip_reason: string | null
  version: number | string
}

const paymentSelect = `SELECT p.id, p.bill_id, p.method, p.status, p.amount_vnd, p.tendered_amount_vnd,
       p.change_amount_vnd, p.confirmation_mode, p.qr_provider, p.qr_payload, p.qr_transfer_note,
       p.collected_by_user_id, cu.display_name AS collected_by_display_name,
       p.confirmed_by_user_id, fu.display_name AS confirmed_by_display_name, p.confirmed_at,
       p.receiving_account, p.overpaid_vnd, p.proof_skip_reason, p.version
     FROM bill_payments p
     JOIN users cu ON cu.id = p.collected_by_user_id
     LEFT JOIN users fu ON fu.id = p.confirmed_by_user_id`

async function readPaymentView(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  paymentId: number,
  ...accounts: (QrConfiguration | null)[]
): Promise<PaymentView> {
  const [rows] = await connection.execute<PaymentRow[]>(
    `${paymentSelect} WHERE p.venue_id = ? AND p.id = ?`,
    [actor.venueId, paymentId],
  )
  const row = rows[0]
  if (!row) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Không tìm thấy giao dịch thanh toán.')

  return {
    id: Number(row.id),
    billId: Number(row.bill_id),
    method: row.method,
    status: row.status,
    amountVnd: readMoney(row.amount_vnd, 'amount_vnd'),
    tenderedAmountVnd: row.tendered_amount_vnd === null ? null : readMoney(row.tendered_amount_vnd, 'tendered'),
    changeAmountVnd: row.change_amount_vnd === null ? null : readMoney(row.change_amount_vnd, 'change'),
    confirmationMode: row.confirmation_mode,
    collectedBy: { userId: Number(row.collected_by_user_id), displayName: row.collected_by_display_name },
    confirmedBy: row.confirmed_by_user_id === null || row.confirmed_by_display_name === null
      ? null
      : { userId: Number(row.confirmed_by_user_id), displayName: row.confirmed_by_display_name },
    confirmedAt: row.confirmed_at === null ? null : isoDateTime(row.confirmed_at),
    receivingAccount: row.receiving_account,
    overpaidVnd: Number(row.overpaid_vnd ?? 0),
    proofSkipReason: row.proof_skip_reason,
    qr: row.qr_payload === null || accounts.every((account) => account === null)
      ? null
      : {
          provider: row.qr_provider ?? 'VIETQR_DYNAMIC',
          payload: row.qr_payload,
          transferNote: row.qr_transfer_note ?? '',
          ...savedQrBeneficiary(row.qr_payload, ...accounts),
          amountVnd: readMoney(row.amount_vnd, 'amount_vnd'),
        },
    // Chừa chỗ cho webhook, không giả lập nó (CH-02).
    gatewayConfirmation: {
      status: 'IN_DEVELOPMENT',
      reason: 'Chờ CH-02 chọn nhà cung cấp. Tuần này xác nhận tay.',
    },
  }
}

async function logPayment(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  action: string,
  paymentId: number,
  changes: Record<string, unknown>,
  idempotencyKey: string,
): Promise<void> {
  await logPaymentAction(connection, actor, { action, entityType: 'bill_payment', entityId: paymentId, changes, idempotencyKey })
}

export async function bumpVenue(connection: PoolConnection, actor: AuthenticatedActor): Promise<void> {
  await connection.execute(
    `UPDATE venues SET change_seq = change_seq + 1, version = version + 1, updated_at = UTC_TIMESTAMP(3)
      WHERE organization_id = ? AND id = ?`,
    [actor.organizationId, actor.venueId],
  )
}

export interface PaymentResult {
  payment: PaymentView
  bill: BillView
  settlement: SettlementView | null
}

/**
 * Tạo giao dịch thanh toán.
 *
 * Tiền mặt về thẳng `CAPTURED` và đóng Phiên ngay. Chuyển khoản dừng ở
 * `PENDING` kèm chuỗi QR, chờ `confirmPayment`.
 */
export async function capturePayment(
  actor: AuthenticatedActor,
  input: CapturePaymentInput,
  transaction?: PoolConnection,
): Promise<PaymentResult> {
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()

    // Quán chưa bật ghi nợ thì trả đúng câu như trước đợt 3 (CH-05). Đọc bằng kết nối khác: xem `lockBill`.
    if (input.method === 'CREDIT' && !(await readPaymentFeatures(actor)).credit) {
      throw new AppError(422, 'PAYMENT_METHOD_NOT_AVAILABLE', 'Ghi nợ đang phát triển.', {
        status: 'IN_DEVELOPMENT',
        feature: 'CREDIT',
      })
    }

    if (input.method === 'CARD') {
      await requirePaymentFeature(actor, 'card')
      if (!input.cardReference) throw new AppError(422, 'INVALID_CARD_REFERENCE', 'Nhập mã giao dịch in trên phiếu của máy thẻ.')
    }
    if (input.method === 'CREDIT' && !input.credit) {
      throw new AppError(422, 'DEBT_DETAILS_REQUIRED', 'Ghi nợ phải có người đứng ra, tên khách và số điện thoại.')
    }
    const credit = input.credit ? await prepareCredit(actor, input.credit) : null

    const bill = await lockBill(connection, actor, input.billId)
    await assertPayable(connection, actor, bill)
    await assertNotInMerge(connection, actor, [input.billId])
    await assertBillIsCurrent(connection, actor, bill)
    await assertNoReturnWaiting(connection, actor, [input.billId])
    await assertPendingOrdersAcknowledged(connection, actor, [Number(bill.visit_id)], input.acknowledgePendingOrders)

    const amountVnd = readMoney(bill.total_vnd, 'total_vnd')
    const businessDate = typeof bill.business_date === 'string'
      ? bill.business_date.slice(0, 10)
      : bill.business_date.toISOString().slice(0, 10)

    let qr: QrConfiguration | null = null
    let qrPayload: string | null = null
    let transferNote: string | null = null
    const account = input.method === 'BANK_TRANSFER' ? input.account ?? 'PRIMARY' : null

    if (account === 'BACKUP') {
      qr = await readBackupQrConfiguration(connection, actor)
      const backup = qrFor(qr, bill.bill_code, amountVnd)
      if (!backup) {
        throw new AppError(409, 'BACKUP_ACCOUNT_NOT_CONFIGURED', 'Quán chưa khai tài khoản dự phòng. Hãy thu tiền mặt.')
      }
      qrPayload = backup.payload
      transferNote = backup.transferNote
    }

    if (account === 'PRIMARY') {
      // v1.1: chuỗi QR đã được sinh và lưu LÚC XUẤT HOÁ ĐƠN. Giao dịch chép lại
      // đúng chuỗi đó thay vì dựng một chuỗi mới — khách đã quét cái trên tờ
      // hoá đơn, và đối soát phải đọc đúng cái khách quét.
      qrPayload = bill.qr_payload
      transferNote = bill.qr_transfer_note
      if (qrPayload === null) {
        // Hoá đơn ra lúc quán chưa khai tài khoản. Lỗi nói đúng việc cần làm,
        // và Tiền mặt vẫn dùng được (TN-09-K4).
        throw new AppError(
          409,
          'PAYMENT_QR_NOT_CONFIGURED',
          'Hoá đơn này không có mã QR vì quán chưa cấu hình tài khoản nhận tiền. Thu tiền mặt vẫn dùng được.',
          { missing: await missingQrSettings(connection, actor) },
        )
      }
      qr = await requireQrConfiguration(connection, actor)
    }

    if (input.method === 'CASH') {
      if (input.tenderedAmountVnd === undefined) {
        throw new AppError(400, 'CASH_AMOUNT_REQUIRED', 'Phải nhập số tiền khách đưa.')
      }
      if (input.tenderedAmountVnd < amountVnd) {
        throw new AppError(422, 'CASH_AMOUNT_INSUFFICIENT', 'Khách đưa chưa đủ tiền.', {
          amountVnd,
          tenderedAmountVnd: input.tenderedAmountVnd,
          shortfallVnd: amountVnd - input.tenderedAmountVnd,
        })
      }
    }

    const capturedNow = input.method !== 'BANK_TRANSFER'
    const clearance = credit ? await clearCredit(connection, actor, Number(bill.id), amountVnd, credit) : null

    const pending = await findPendingPayment(connection, actor, Number(bill.id))
    if (pending && pending.method === input.method && (pending.receiving_account ?? 'PRIMARY') === (account ?? 'PRIMARY')) {
      // Bấm "Chuyển khoản" lần nữa trên cùng một bill — mạng chập, trình duyệt
      // tải lại, hoặc lần xác nhận trước lỗi giữa chừng — KHÔNG phải một giao
      // dịch mới: mã QR trên tờ hoá đơn không đổi, nên giao dịch đang chờ chính
      // là giao dịch đó. Trả lại nó thay vì 409, nếu không một lần xác nhận hỏng
      // sẽ khoá luôn đường thu tiền của bill này cho tới khi có người sửa tay.
      const payment = await readPaymentView(connection, actor, Number(pending.id), qr)
      const view = await readBillView(connection, actor, Number(bill.id))
      if (ownsTransaction) await connection.commit()
      return { payment, bill: view, settlement: null }
    }
    // TN-08-K6: đang ở khối "Chờ nhận tiền" mà Thu ngân đổi sang cách trả hay tài khoản khác thì
    // đổi được. Dòng PENDING của mã QR phải được đóng lại, nếu không nó nằm
    // treo vĩnh viễn, làm bẩn đối soát và chặn lần tạo QR sau trên cùng bill.
    if (pending) await cancelPayment(connection, actor, Number(pending.id), 'METHOD_SWITCHED')

    const cashShiftId = input.method === 'CASH' ? await openCashShiftId(connection, actor) : null
    let paymentId: number
    try {
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO bill_payments
           (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd,
            tendered_amount_vnd, confirmation_mode, qr_provider, qr_payload, qr_payload_sha256,
            qr_transfer_note, receiving_account, cash_shift_id, collected_by_user_id, confirmed_by_user_id, confirmed_at,
            credit_referrer_id, card_reference, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL', ?, ?, ?, ?, ?, ?, ?, ?, ${capturedNow ? 'UTC_TIMESTAMP(3)' : 'NULL'}, ?, ?, ?)`,
        [
          actor.organizationId, actor.venueId, Number(bill.id), businessDate, input.method,
          capturedNow ? 'CAPTURED' : 'PENDING', amountVnd,
          input.method === 'CASH' ? input.tenderedAmountVnd ?? null : null,
          qrPayload === null ? null : 'VIETQR_DYNAMIC',
          qrPayload,
          qrPayload === null ? null : createHash('sha256').update(qrPayload).digest('hex'),
          transferNote,
          account,
          cashShiftId,
          actor.userId,
          capturedNow ? actor.userId : null,
          clearance?.referrerId ?? null,
          input.method === 'CARD' ? input.cardReference! : null,
          input.idempotencyKey,
        ],
      )
      paymentId = Number(result.insertId)
    } catch (error) {
      // Lưới cuối: `uq_bill_payments_settled` (một bill một lần thu) và
      // `uq_bill_payments_pending` (một bill một QR đang chờ). Nếu một đường nào
      // đó lọt qua mọi lần kiểm ở trên, database vẫn chặn.
      if (isDuplicateKey(error)) {
        const settled = await findSettledPayment(connection, actor, Number(bill.id))
        if (settled) {
          throw new AppError(409, 'BILL_ALREADY_PAID', 'Bill này đã được thu tiền.', {
            billCode: bill.bill_code, ...settled,
          })
        }
        throw new AppError(409, 'PAYMENT_ALREADY_PENDING', 'Bill đã có một mã QR đang chờ nhận tiền.')
      }
      throw error
    }

    if (credit && clearance) {
      await insertDebt(connection, actor, { billId: Number(bill.id), paymentId, businessDate, amountVnd }, credit, clearance)
    }

    let settlement: SettlementView | null = null
    if (capturedNow) {
      settlement = await finalizeBill(connection, actor, bill, input.keepSeated ?? defaultSeating(bill))
    }

    await logPayment(
      connection,
      actor,
      capturedNow ? 'BILL_PAYMENT_CAPTURED' : 'BILL_PAYMENT_PENDING',
      paymentId,
      {
        type: capturedNow ? 'bill_payment_captured' : 'bill_payment_pending',
        billId: Number(bill.id),
        billCode: bill.bill_code,
        method: input.method,
        amountVnd,
        ...(account ? { receivingAccount: account } : {}),
        ...(input.method === 'CARD' ? { cardReference: input.cardReference } : {}),
        ...(clearance ? { staff: clearance.label } : {}),
        ...(clearance?.overLimitVnd ? { overLimitVnd: clearance.overLimitVnd, approvalReason: clearance.approvalReason } : {}),
        ...(input.method === 'CASH'
          ? {
              tenderedAmountVnd: input.tenderedAmountVnd,
              changeAmountVnd: (input.tenderedAmountVnd ?? amountVnd) - amountVnd,
            }
          : {}),
      },
      input.idempotencyKey,
    )
    await bumpVenue(connection, actor)

    const payment = await readPaymentView(connection, actor, paymentId, qr)
    const view = await readBillView(connection, actor, Number(bill.id))
    if (ownsTransaction) await connection.commit()
    return { payment, bill: view, settlement }
  } catch (error) {
    if (ownsTransaction) await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

/** Bill thường trả bàn như trước; bill tách phải có người chọn. */
const defaultSeating = (bill: LockedBillRow): false | undefined => (Number(bill.is_split) ? undefined : false)

async function visitIsOpen(connection: PoolConnection, actor: AuthenticatedActor, visitId: number): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    'SELECT id FROM visits WHERE venue_id = ? AND id = ? AND ended_at IS NULL', [actor.venueId, visitId],
  )
  return rows.length > 0
}

/**
 * Bill sang PAID, và — CHỈ KHI đây là bill cuối — Phiên đóng, bàn về Trống,
 * lượt khách +1.
 *
 * HU-44 v1.1 (TN-13-K3/K4): một Phiên có nhiều bill, nên thu xong một bill
 * KHÔNG còn đồng nghĩa với đóng Phiên. Hai điều kiện phải đúng cùng lúc:
 *
 * 1. Không còn bill nào của Phiên ở trạng thái `AWAITING_PAYMENT`.
 * 2. Không còn món nào chưa lên hoá đơn.
 *
 * Thiếu điều kiện 2 thì một bàn vừa gọi thêm sẽ bị trả về Trống trong khi khách
 * còn ngồi đó — và Lễ tân sẽ xếp tốp mới vào đúng cái bàn ấy.
 *
 * Cả hai điều kiện đọc dưới khoá lượt khách mà `lockBill` đã giữ từ đầu transaction (xem ở đó).
 *
 * Trả `null` khi Phiên chưa đóng: màn hình đọc `settlement` để biết có hiện
 * "bàn đã về Trống" hay không.
 *
 * `keepSeated` quyết định khi cả hai điều kiện đúng: `true` thì khách trả xong vẫn ngồi, bàn giữ nguyên để gọi thêm;
 * `false` thì trả bàn; `undefined` là chưa ai chọn nên không thu.
 */
export async function finalizeBill(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  bill: LockedBillRow,
  keepSeated: boolean | undefined,
): Promise<SettlementView | null> {
  const billId = Number(bill.id)
  const visitId = Number(bill.visit_id)
  await connection.execute(
    `UPDATE bills SET status = 'PAID', paid_at = UTC_TIMESTAMP(3), paid_by_user_id = ?,
            updated_at = UTC_TIMESTAMP(3), version = version + 1
      WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'AWAITING_PAYMENT'`,
    [actor.userId, actor.organizationId, actor.venueId, billId],
  )

  const [openBills] = await connection.execute<(RowDataPacket & { total: number | string })[]>(
    `SELECT COUNT(*) AS total FROM bills
      WHERE venue_id = ? AND visit_id = ? AND status = 'AWAITING_PAYMENT'`,
    [actor.venueId, visitId],
  )
  if (Number(openBills[0]?.total ?? 0) > 0) return null

  const [unbilled] = await connection.execute<(RowDataPacket & { total: number | string })[]>(
    `SELECT COUNT(*) AS total
       FROM sales_order_lines l
       JOIN sales_orders o ON o.venue_id = l.venue_id AND o.id = l.order_id
       LEFT JOIN (
         SELECT s.order_line_id, SUM(${billedQuantitySql('s')}) AS quantity
           FROM bill_line_sources s
           JOIN bills b ON b.venue_id = s.venue_id AND b.id = s.bill_id
          WHERE s.venue_id = ? AND b.status <> 'VOIDED'
          GROUP BY s.order_line_id
       ) AS billed ON billed.order_line_id = l.id
      WHERE l.venue_id = ? AND o.visit_id = ?
        AND (l.net_quantity - IFNULL(billed.quantity, 0)) > 0`,
    [actor.venueId, actor.venueId, visitId],
  )
  if (Number(unbilled[0]?.total ?? 0) > 0) return null

  // Thu bù cho lượt đã đóng thì không còn ai ngồi để hỏi.
  if (keepSeated !== false && await visitIsOpen(connection, actor, visitId)) {
    if (keepSeated === undefined) {
      throw new AppError(409, 'SEATED_CHOICE_REQUIRED',
        'Khách còn ngồi hay trả bàn? Nếu không thấy chỗ chọn, tải lại ứng dụng.', { billId, visitId })
    }
    await clearBillRequest(connection, actor, visitId)
    return null
  }
  return settleVisit(connection, actor, visitId, bill.bill_code)
}

async function readAccounts(connection: PoolConnection, actor: AuthenticatedActor): Promise<(QrConfiguration | null)[]> {
  return [
    await readQrConfiguration(connection, actor).catch(() => null),
    await readBackupQrConfiguration(connection, actor).catch(() => null),
  ]
}

/** Khách chuyển thiếu thì chưa đóng bill (Q59); chuyển thừa thì trả về phần phải trả lại bằng tiền mặt. */
export function overpaidOf(amountVnd: number, receivedAmountVnd: number | undefined): number {
  const received = receivedAmountVnd ?? amountVnd
  if (received < amountVnd) {
    throw new AppError(422, 'TRANSFER_AMOUNT_INSUFFICIENT', 'Khách chuyển chưa đủ tiền. Chờ khách trả đủ rồi mới xác nhận.', {
      amountVnd, receivedAmountVnd: received, shortfallVnd: amountVnd - received,
    })
  }
  return received - amountVnd
}

/**
 * Quán bật "Bắt buộc ảnh chuyển khoản" thì phải có ảnh ở ít nhất một bill, hoặc ghi lý do không chụp được.
 * Trả về lý do để lưu; `null` khi đã có ảnh hoặc quán không bắt buộc.
 */
export async function requireTransferProof(
  connection: PoolConnection, actor: AuthenticatedActor, billIds: readonly number[], reason: string | undefined,
): Promise<string | null> {
  const skipReason = reason?.trim() || null
  const [proofs] = await connection.execute<RowDataPacket[]>(
    `SELECT id FROM bill_transfer_proofs WHERE venue_id = ? AND bill_id IN (${billIds.map(() => '?').join(', ')}) LIMIT 1`,
    [actor.venueId, ...billIds],
  )
  if (proofs.length) return null
  if (skipReason === null && (await readPaymentFeatures(actor, connection)).transferProof) {
    throw new AppError(422, 'TRANSFER_PROOF_REQUIRED', 'Lưu ảnh chuyển khoản trước, hoặc ghi lý do không chụp được.')
  }
  return skipReason
}

/**
 * Xác nhận TAY một giao dịch chuyển khoản (TN-09).
 *
 * `observedTransfer` phải là `true` một cách tường minh. Không có mặc định:
 * người bấm đang thay một cổng thanh toán khẳng định tiền đã về, và dấu tick đó
 * là thứ duy nhất phân biệt "đã xem sao kê" với "bấm cho xong".
 */
export async function confirmPayment(
  actor: AuthenticatedActor,
  input: ConfirmPaymentInput,
  transaction?: PoolConnection,
): Promise<PaymentResult> {
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()

    if (input.observedTransfer !== true) {
      throw new AppError(
        422,
        'TRANSFER_NOT_OBSERVED',
        'Phải xác nhận đã thấy tiền về trước khi ghi nhận thanh toán.',
      )
    }

    const bill = await lockBill(connection, actor, input.billId)
    await assertPayable(connection, actor, bill)
    await assertNotInMerge(connection, actor, [input.billId])

    const [rows] = await connection.execute<(RowDataPacket & {
      id: number | string
      status: string
      method: PaymentMethod
      amount_vnd: number | string
      receiving_account: string | null
    })[]>(
      `SELECT id, status, method, amount_vnd, receiving_account FROM bill_payments
        WHERE venue_id = ? AND bill_id = ? AND id = ? FOR UPDATE`,
      [actor.venueId, input.billId, input.paymentId],
    )
    const payment = rows[0]
    if (!payment) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Không tìm thấy giao dịch thanh toán.')
    if (payment.status !== 'PENDING') {
      throw new AppError(409, 'PAYMENT_NOT_PENDING', 'Giao dịch này không còn chờ xác nhận.', {
        status: payment.status,
      })
    }

    await assertBillIsCurrent(connection, actor, bill)
    await assertNoReturnWaiting(connection, actor, [input.billId])
    await assertPendingOrdersAcknowledged(connection, actor, [Number(bill.visit_id)], input.acknowledgePendingOrders)
    const amountVnd = readMoney(payment.amount_vnd, 'amount_vnd')
    const overpaidVnd = overpaidOf(amountVnd, input.receivedAmountVnd)
    const proofSkipReason = await requireTransferProof(connection, actor, [input.billId], input.proofSkipReason)

    // Trả lại tiền thừa bằng tiền mặt thì trừ ở két đang mở.
    const cashShiftId = overpaidVnd ? await openCashShiftId(connection, actor) : null

    try {
      await connection.execute(
        `UPDATE bill_payments
            SET status = 'CAPTURED', confirmed_by_user_id = ?, confirmed_at = UTC_TIMESTAMP(3),
                confirmation_mode = 'MANUAL', overpaid_vnd = ?, proof_skip_reason = ?, cash_shift_id = ?,
                updated_at = UTC_TIMESTAMP(3), version = version + 1
          WHERE venue_id = ? AND id = ? AND status = 'PENDING'`,
        [actor.userId, overpaidVnd || null, proofSkipReason, cashShiftId, actor.venueId, input.paymentId],
      )
    } catch (error) {
      if (isDuplicateKey(error)) {
        const settled = await findSettledPayment(connection, actor, input.billId)
        throw new AppError(409, 'BILL_ALREADY_PAID', 'Bill này đã được thu tiền.', {
          billCode: bill.bill_code, ...(settled ?? {}),
        })
      }
      throw error
    }

    const settlement = await finalizeBill(connection, actor, bill, input.keepSeated ?? defaultSeating(bill))
    await logPayment(connection, actor, 'BILL_PAYMENT_CONFIRMED', input.paymentId, {
      type: 'bill_payment_confirmed',
      billId: input.billId,
      billCode: bill.bill_code,
      method: payment.method,
      amountVnd,
      confirmationMode: 'MANUAL',
      observedTransfer: true,
      receivingAccount: payment.receiving_account ?? 'PRIMARY',
      ...(overpaidVnd ? { overpaidVnd } : {}),
      ...(proofSkipReason ? { proofSkipReason } : {}),
    }, input.idempotencyKey)
    await bumpVenue(connection, actor)

    const view = await readPaymentView(connection, actor, input.paymentId, ...await readAccounts(connection, actor))
    const billView = await readBillView(connection, actor, input.billId)
    if (ownsTransaction) await connection.commit()
    return { payment: view, bill: billView, settlement }
  } catch (error) {
    if (ownsTransaction) await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

/** Tạm tính thường của bàn đang giữ thừa đúng món mà tờ tách này cũng có. Gọi khi đã khoá lượt khách, nên số đã commit là số mới nhất. */
async function staleRestIds(actor: AuthenticatedActor, visitId: number, splitBillId: number): Promise<number[]> {
  const [rows] = await committedReadPool.execute<(RowDataPacket & { id: number | string })[]>(
    `SELECT DISTINCT b.id FROM bills b
       JOIN bill_line_sources s ON s.venue_id = b.venue_id AND s.bill_id = b.id
       JOIN bill_line_sources mine ON mine.venue_id = s.venue_id AND mine.order_line_id = s.order_line_id AND mine.bill_id = ?
      WHERE b.venue_id = ? AND b.visit_id = ? AND b.is_split = 0 AND ${staleBillSql('b')} ORDER BY b.id`,
    [splitBillId, actor.venueId, visitId],
  )
  return rows.map((row) => Number(row.id))
}

/**
 * Tính lại một bill chưa thu sau khi có món bị huỷ: huỷ bill cũ rồi xuất bill mới cho phần món còn hiệu lực, trong một
 * transaction. Bill cũ giữ nguyên dòng và số tiền để tra lại; bill đã thu không bao giờ bị đụng tới.
 *
 * Tờ tách và phần còn lại chung một dòng đơn thì món trả trừ vào phần còn lại trước, dù người thu bấm tính lại ở tờ nào: khách trả
 * trước đã chốt món của mình. Phần còn lại đủ để trừ thì trả về chính tờ tách, không đổi gì.
 */
export async function recalculateBill(
  actor: AuthenticatedActor,
  input: { billId: number; idempotencyKey: string },
  transaction?: PoolConnection,
): Promise<RecalculatedBillView> {
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()

    const old = await lockBill(connection, actor, input.billId)
    // Bill đang gộp thì giữ dòng nhóm trước mọi lệnh đọc thường, như lúc thu cả nhóm.
    const restIds = Number(old.is_split) === 1 ? await staleRestIds(actor, Number(old.visit_id), input.billId) : []
    const members = await readBillMerges(committedReadPool, actor, [input.billId, ...restIds])
    let locked: Awaited<ReturnType<typeof lockMerge>> | null = null
    for (const mergeId of [...new Set([...members.values()].map((merge) => merge.id))].sort((a, b) => a - b)) {
      const merge = await lockMerge(connection, actor, mergeId)
      if (members.get(input.billId)?.id === mergeId) locked = merge
    }
    await assertPayable(connection, actor, old)
    if (!await billNeedsRecalculation(connection, actor, input.billId)) {
      throw new AppError(409, 'BILL_UP_TO_DATE', 'Bill không có thay đổi nào cần tính lại.')
    }
    const replacedBill = {
      id: input.billId, billCode: old.bill_code, totalVnd: readMoney(old.total_vnd, 'total_vnd'),
    }
    for (const billId of restIds) await recalculateBill(actor, { billId, idempotencyKey: input.idempotencyKey }, connection)
    if (restIds.length && !await billNeedsRecalculation(connection, actor, input.billId)) {
      const kept = await readBillView(connection, actor, input.billId)
      if (ownsTransaction) await connection.commit()
      return { bill: kept, replacedBill }
    }

    // Nhóm có thể vừa rã trong lúc chờ khoá, nên đọc lại.
    const merge = locked?.status === 'OPEN' && (await readBillMerges(connection, actor, [input.billId])).has(input.billId) ? locked : null

    // Bill tách và bill đang gộp chỉ được giữ món của chính nó; bill thường gom luôn món chưa lên bill như trước.
    const isSplit = Number(old.is_split) === 1
    const own = isSplit || merge ? await readBillSources(connection, actor, input.billId) : undefined
    await replaceUnpaidBill(connection, actor, input.billId, 'BILL_RECALCULATED')
    let bill = await reissueBill(connection, actor, {
      visitId: Number(old.visit_id), idempotencyKey: input.idempotencyKey,
    }, own, {
      isSplit, note: old.split_note, fromBillId: old.split_from_bill_id === null ? null : Number(old.split_from_bill_id),
    })
    if (merge) {
      await leaveMerge(connection, actor, input.billId)
      if (bill) {
        await joinMerge(connection, actor, merge.id, bill.id, input.billId)
        bill = await readBillView(connection, actor, bill.id)
      } else await dissolveIfAlone(connection, actor, merge)
    }

    await connection.execute(
      `INSERT INTO operation_log
         (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
          idempotency_key, action, entity_type, entity_id, entity_version_before, entity_version_after,
          changes, reason_code, is_undoable)
       VALUES (?, ?, 'USER', ?, ?, ?, ?, 'BILL_RECALCULATED', 'bill', ?, ?, ?, CAST(? AS JSON), 'MANUAL', 0)`,
      [
        actor.organizationId, actor.venueId, actor.userId, actor.membershipId, actor.authSessionId ?? null,
        input.idempotencyKey, input.billId, Number(old.version), Number(old.version) + 1,
        JSON.stringify([{
          type: 'bill_recalculated',
          visitId: Number(old.visit_id),
          billCode: old.bill_code,
          totalBeforeVnd: replacedBill.totalVnd,
          newBillCode: bill?.billCode ?? null,
          totalAfterVnd: bill?.totalVnd ?? 0,
        }]),
      ],
    )
    await bumpVenue(connection, actor)

    if (ownsTransaction) await connection.commit()
    return { bill, replacedBill }
  } catch (error) {
    if (ownsTransaction) await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

/**
 * Đọc lại một giao dịch — nút "Kiểm tra" của Màn 6 gọi cái này.
 *
 * Nó KHÔNG tự đóng bill dù thấy gì, đúng như mockup: chưa có cổng thanh toán,
 * nên không có nguồn nào ngoài con mắt của nhân viên để nói rằng tiền đã về.
 */
export async function getPayment(
  actor: AuthenticatedActor,
  billId: number,
  paymentId: number,
): Promise<PaymentView> {
  const connection = await databasePool.getConnection()
  try {
    const [rows] = await connection.execute<RowDataPacket[]>(
      'SELECT 1 FROM bill_payments WHERE venue_id = ? AND bill_id = ? AND id = ?',
      [actor.venueId, billId, paymentId],
    )
    if (!rows[0]) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Không tìm thấy giao dịch thanh toán.')
    return await readPaymentView(connection, actor, paymentId, ...await readAccounts(connection, actor))
  } finally {
    connection.release()
  }
}
