/**
 * Đợt 3, Việc 4 (Q28, Q39, Q62) — khách ghi nợ, có một nhân viên đứng ra.
 *
 * Bill ghi nợ là bill đã xong: doanh thu tính ở ngày của bill, một lần. Khách trả nợ chỉ vào `customer_debt_payments` và
 * két của ca đang thu. Định mức tính trên tổng nợ CÒN LẠI của người đứng ra. Hệ thống không trừ lương ai.
 *
 * Tên khách và số điện thoại chỉ nằm ở `customer_debts`, không vào bill và không vào nhật ký.
 *
 * Thứ tự khoá: lượt khách → bill → định mức → khoản nợ → két. Không khoá dòng `venues` trong các thao tác ở đây.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { phoneKeyRing } from '../bookings/booking.repository.js'
import { protectPhoneNumber, revealPhoneNumber, type ProtectedPhone } from '../bookings/phone-security.js'
import { referrerLabel, type StaffRole } from '../referrers/referrer-model.js'
import { unpaidVisitSql } from '../tables/social-table.js'
import type { CreditInput } from './bill.model.js'
import { openCashShiftId } from './cash-drawer.repository.js'
import { requirePaymentFeature } from './payment-features.js'
import { logPaymentAction } from './payment-log.js'
import { inTransaction } from './transaction.js'
import { currentBusinessDate, isManager } from './void-window.js'

export type DebtPaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CARD'
export type DebtStatus = 'OPEN' | 'PAID' | 'CANCELLED'

const iso = (value: Date | string) => (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
const dateOnly = (value: Date | string) => (value instanceof Date ? value.toISOString() : value).slice(0, 10)

/* --------------------------------- ghi nợ -------------------------------- */

export interface PreparedCredit extends CreditInput {
  phone: ProtectedPhone
  manager: boolean
}

/** Phần đọc được trước khi mở transaction thu tiền. */
export async function prepareCredit(actor: AuthenticatedActor, input: CreditInput): Promise<PreparedCredit> {
  return {
    ...input, phone: protectPhoneNumber(input.phoneNumber, phoneKeyRing()), manager: await isManager(actor),
  }
}

export interface CreditClearance {
  referrerId: number
  label: string
  overLimitVnd: number | null
  approvedByUserId: number | null
  approvalReason: string | null
  requestId: number | null
}

/** Người đứng ra còn đủ định mức cho khoản này không. Khoá định mức để hai bill không cùng lách qua một phần còn lại. */
export async function clearCredit(
  connection: PoolConnection, actor: AuthenticatedActor, billId: number, amountVnd: number, credit: PreparedCredit,
): Promise<CreditClearance> {
  const [limits] = await connection.execute<(RowDataPacket & {
    display_name: string
    staff_role: StaffRole
    limit_vnd: number | string
  })[]>(
    `SELECT r.display_name, r.staff_role, l.limit_vnd
       FROM staff_debt_limits AS l JOIN booking_referrers AS r ON r.id = l.referrer_id
      WHERE l.organization_id = ? AND l.venue_id = ? AND l.referrer_id = ? AND r.kind = 'STAFF' AND r.is_active = 1
        FOR UPDATE OF l`,
    [actor.organizationId, actor.venueId, credit.referrerId],
  )
  const limit = limits[0]
  if (!limit) {
    throw new AppError(409, 'DEBT_LIMIT_NOT_SET', 'Nhân viên này chưa có định mức nợ nên chưa đứng ra được.')
  }
  // Đọc bằng kết nối khác để thấy khoản vừa ghi xong ở giao dịch khác, không đọc ảnh chụp cũ. Không dùng `FOR SHARE`: nó
  // khoá cả khoảng trống chỉ mục, và hai nhân viên cùng ghi nợ thì chặn lệnh INSERT của nhau tới deadlock. Khoá định mức
  // ở trên giữ tới khi commit, nên không khoản nợ mới nào của nhân viên này chen vào sau lần đọc.
  const [owed] = await committedReadPool.execute<(RowDataPacket & { total: number | string })[]>(
    `SELECT IFNULL(SUM(amount_vnd - repaid_vnd), 0) AS total FROM customer_debts
      WHERE venue_id = ? AND referrer_id = ? AND status = 'OPEN'`,
    [actor.venueId, credit.referrerId],
  )
  const limitVnd = Number(limit.limit_vnd)
  const outstandingVnd = Number(owed[0]!.total)
  const overVnd = outstandingVnd + amountVnd - limitVnd
  const clearance: CreditClearance = {
    referrerId: credit.referrerId, label: referrerLabel('STAFF', limit.display_name, limit.staff_role),
    overLimitVnd: null, approvedByUserId: null, approvalReason: null, requestId: null,
  }
  if (overVnd <= 0) return clearance
  if (credit.manager && credit.overLimitReason) {
    return { ...clearance, overLimitVnd: overVnd, approvedByUserId: actor.userId, approvalReason: credit.overLimitReason }
  }
  const [requests] = await connection.execute<(RowDataPacket & {
    id: number | string
    decided_by_user_id: number | string
    decision_reason: string
  })[]>(
    `SELECT id, decided_by_user_id, decision_reason FROM debt_limit_requests
      WHERE venue_id = ? AND bill_id = ? AND referrer_id = ? AND status = 'APPROVED' AND amount_vnd = ? FOR UPDATE`,
    [actor.venueId, billId, credit.referrerId, amountVnd],
  )
  const approved = requests[0]
  if (approved) {
    return {
      ...clearance, overLimitVnd: overVnd, approvedByUserId: Number(approved.decided_by_user_id),
      approvalReason: approved.decision_reason, requestId: Number(approved.id),
    }
  }
  throw new AppError(409, 'DEBT_LIMIT_EXCEEDED', `Vượt định mức của ${clearance.label}. Chủ quán hoặc Admin phải duyệt.`, {
    limitVnd, outstandingVnd, amountVnd, overVnd, canApprove: credit.manager,
  })
}

export async function insertDebt(
  connection: PoolConnection, actor: AuthenticatedActor,
  entry: { billId: number; paymentId: number; businessDate: string; amountVnd: number },
  credit: PreparedCredit, clearance: CreditClearance,
): Promise<void> {
  await connection.execute(
    `INSERT INTO customer_debts
       (organization_id, venue_id, bill_id, payment_id, business_date, referrer_id, referrer_label, customer_name,
        phone_ciphertext, phone_key_id, phone_hmac, phone_hmac_key_id, phone_last3, amount_vnd, recorded_by_user_id,
        over_limit_vnd, approved_by_user_id, approval_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      actor.organizationId, actor.venueId, entry.billId, entry.paymentId, entry.businessDate, clearance.referrerId,
      clearance.label, credit.customerName, credit.phone.ciphertext, credit.phone.encryptionKeyId, credit.phone.hmac,
      credit.phone.hmacKeyId, credit.phone.last3, entry.amountVnd, actor.userId,
      clearance.overLimitVnd, clearance.approvedByUserId, clearance.approvalReason,
    ],
  )
  if (clearance.requestId !== null) {
    await connection.execute("UPDATE debt_limit_requests SET status = 'USED' WHERE venue_id = ? AND id = ?",
      [actor.venueId, clearance.requestId])
  }
}

/** Huỷ bill ghi nợ thì xoá nợ. Khách đã trả một phần thì phải bỏ các lần trả trước, để tiền đã nhận không mất dấu. */
export async function cancelDebtOfBill(connection: PoolConnection, actor: AuthenticatedActor, paymentId: number): Promise<void> {
  const [debts] = await connection.execute<(RowDataPacket & { id: number | string; repaid_vnd: number | string })[]>(
    'SELECT id, repaid_vnd FROM customer_debts WHERE venue_id = ? AND payment_id = ? FOR UPDATE',
    [actor.venueId, paymentId],
  )
  const debt = debts[0]
  if (!debt) return
  if (Number(debt.repaid_vnd) > 0) {
    throw new AppError(409, 'DEBT_PARTLY_REPAID', 'Khách đã trả một phần khoản nợ này. Bỏ các lần trả nợ trước rồi mới huỷ bill.', {
      repaidVnd: Number(debt.repaid_vnd),
    })
  }
  await connection.execute("UPDATE customer_debts SET status = 'CANCELLED' WHERE venue_id = ? AND id = ?", [actor.venueId, debt.id])
}

/**
 * Hoàn món trên bill ghi nợ: giảm nợ đúng số hoàn. Nợ còn lại nhỏ hơn số hoàn nghĩa là khách đã trả tiền cho món này, nên phải bỏ
 * lần trả nợ trước, cùng luật với huỷ bill.
 */
export async function reduceDebtOfBill(
  connection: PoolConnection, actor: AuthenticatedActor, paymentId: number, amountVnd: number,
): Promise<void> {
  const [debts] = await connection.execute<(RowDataPacket & {
    id: number | string
    amount_vnd: number | string
    repaid_vnd: number | string
  })[]>('SELECT id, amount_vnd, repaid_vnd FROM customer_debts WHERE venue_id = ? AND payment_id = ? FOR UPDATE', [actor.venueId, paymentId])
  const debt = debts[0]
  if (!debt) return
  const repaidVnd = Number(debt.repaid_vnd)
  const remainingVnd = Number(debt.amount_vnd) - repaidVnd
  if (remainingVnd < amountVnd) {
    throw new AppError(409, 'DEBT_PARTLY_REPAID', 'Khách đã trả gần hết khoản nợ này. Bỏ các lần trả nợ trước rồi mới hoàn món.', {
      repaidVnd, remainingVnd,
    })
  }
  // Hoàn hết khi khách chưa trả đồng nào: giữ số cũ để tra lại, như khi huỷ bill (`amount_vnd` không được bằng 0).
  if (remainingVnd === amountVnd && repaidVnd === 0) {
    await connection.execute("UPDATE customer_debts SET status = 'CANCELLED' WHERE venue_id = ? AND id = ?", [actor.venueId, debt.id])
    return
  }
  await connection.execute('UPDATE customer_debts SET status = ?, amount_vnd = amount_vnd - ? WHERE venue_id = ? AND id = ?',
    [remainingVnd === amountVnd ? 'PAID' : 'OPEN', amountVnd, actor.venueId, debt.id])
}

/* -------------------------------- danh sách ------------------------------- */

export interface DebtPaymentView {
  id: number
  method: string
  /** Mã giao dịch khi trả bằng thẻ. */
  cardReference: string | null
  amountVnd: number
  businessDate: string
  collectedBy: string
  collectedAt: string
  voided: { by: string; at: string; reason: string } | null
}

export interface DebtView {
  id: number
  billCode: string
  businessDate: string
  customerName: string
  phoneLast3: string
  /** Cùng số điện thoại thì cùng khoá; giao diện gom khách bằng khoá này, không nhận số. */
  customerKey: string
  referrerId: number
  referrerLabel: string
  amountVnd: number
  repaidVnd: number
  remainingVnd: number
  status: DebtStatus
  recordedBy: string
  recordedAt: string
  overLimitVnd: number | null
  approvedBy: string | null
  approvalReason: string | null
  payments: DebtPaymentView[]
}

export interface DebtStaffView {
  referrerId: number
  label: string
  isActive: boolean
  /** `null` = chưa khai định mức, chưa đứng ra được. */
  limitVnd: number | null
  outstandingVnd: number
  overLimit: boolean
}

export interface DebtRequestView {
  id: number
  billId: number
  billCode: string
  referrerId: number
  referrerLabel: string
  amountVnd: number
  reason: string
  status: 'PENDING' | 'APPROVED'
  requestedBy: string
  requestedAt: string
}

export interface DebtBookView {
  /** Người đang xem duyệt vượt định mức được không. */
  canApprove: boolean
  staff: DebtStaffView[]
  debts: DebtView[]
  requests: DebtRequestView[]
}

const CLOSED_DEBT_LIMIT = 100

/** Mọi khoản còn nợ, cộng 100 khoản đã xong gần nhất để tra lại. */
export async function getDebtBook(actor: AuthenticatedActor): Promise<DebtBookView> {
  await requirePaymentFeature(actor, 'credit')
  const [canApprove, staff, debts, requests] = await Promise.all([
    isManager(actor), readStaff(actor),
    readDebts(actor, `d.status = 'OPEN' OR d.id >= (SELECT IFNULL(MIN(recent.id), 0) FROM (
      SELECT id FROM customer_debts WHERE venue_id = ? AND status <> 'OPEN' ORDER BY id DESC LIMIT ${CLOSED_DEBT_LIMIT}
    ) AS recent)`, [actor.venueId]),
    readRequests(actor),
  ])
  return { canApprove, staff, debts, requests }
}

async function readStaff(actor: AuthenticatedActor): Promise<DebtStaffView[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & {
    id: number | string
    display_name: string
    staff_role: StaffRole
    is_active: number
    limit_vnd: number | string | null
    outstanding: number | string
  })[]>(
    `SELECT r.id, r.display_name, r.staff_role, r.is_active, l.limit_vnd, IFNULL(d.outstanding, 0) AS outstanding
       FROM booking_referrers AS r
       LEFT JOIN staff_debt_limits AS l ON l.referrer_id = r.id
       LEFT JOIN (SELECT referrer_id, SUM(amount_vnd - repaid_vnd) AS outstanding FROM customer_debts
                   WHERE venue_id = ? AND status = 'OPEN' GROUP BY referrer_id) AS d ON d.referrer_id = r.id
      WHERE r.organization_id = ? AND r.venue_id = ? AND r.kind = 'STAFF' AND (r.is_active = 1 OR d.outstanding > 0)
      ORDER BY r.sort_order, r.display_name, r.id`,
    [actor.venueId, actor.organizationId, actor.venueId],
  )
  return rows.map((row) => {
    const limitVnd = row.limit_vnd === null ? null : Number(row.limit_vnd)
    const outstandingVnd = Number(row.outstanding)
    return {
      referrerId: Number(row.id), label: referrerLabel('STAFF', row.display_name, row.staff_role),
      isActive: Number(row.is_active) !== 0, limitVnd, outstandingVnd, overLimit: outstandingVnd > (limitVnd ?? 0),
    }
  })
}

async function readDebts(
  actor: AuthenticatedActor, condition: string, values: (string | number)[], connection: Pick<PoolConnection, 'execute'> = databasePool,
): Promise<DebtView[]> {
  const [rows] = await connection.execute<(RowDataPacket & {
    id: number | string
    bill_code: string
    business_date: Date | string
    customer_name: string
    phone_last3: string
    customer_key: string
    referrer_id: number | string
    referrer_label: string
    amount_vnd: number | string
    repaid_vnd: number | string
    status: DebtStatus
    recorded_by: string
    recorded_at: Date | string
    over_limit_vnd: number | string | null
    approved_by: string | null
    approval_reason: string | null
  })[]>(
    `SELECT d.id, b.bill_code, d.business_date, d.customer_name, d.phone_last3,
            CONCAT(d.phone_hmac_key_id, '-', MIN(d.id) OVER (PARTITION BY d.phone_hmac_key_id, d.phone_hmac)) AS customer_key,
            d.referrer_id, d.referrer_label, d.amount_vnd, d.repaid_vnd, d.status, ur.display_name AS recorded_by,
            d.recorded_at, d.over_limit_vnd, ua.display_name AS approved_by, d.approval_reason
       FROM customer_debts AS d
       JOIN bills AS b ON b.venue_id = d.venue_id AND b.id = d.bill_id
       JOIN users AS ur ON ur.id = d.recorded_by_user_id
       LEFT JOIN users AS ua ON ua.id = d.approved_by_user_id
      WHERE d.organization_id = ? AND d.venue_id = ? AND (${condition})
      ORDER BY d.id DESC`,
    [actor.organizationId, actor.venueId, ...values],
  )
  if (!rows.length) return []
  const [payments] = await connection.execute<(RowDataPacket & {
    id: number | string
    debt_id: number | string
    method: string
    card_reference: string | null
    amount_vnd: number | string
    business_date: Date | string
    collected_by: string
    collected_at: Date | string
    voided_by: string | null
    voided_at: Date | string | null
    void_reason: string | null
  })[]>(
    `SELECT p.id, p.debt_id, p.method, p.card_reference, p.amount_vnd, p.business_date, uc.display_name AS collected_by, p.collected_at,
            uv.display_name AS voided_by, p.voided_at, p.void_reason
       FROM customer_debt_payments AS p
       JOIN users AS uc ON uc.id = p.collected_by_user_id
       LEFT JOIN users AS uv ON uv.id = p.voided_by_user_id
      WHERE p.venue_id = ? AND p.debt_id IN (${rows.map(() => '?').join(', ')}) ORDER BY p.id`,
    [actor.venueId, ...rows.map((row) => row.id)],
  )
  return rows.map((row) => ({
    id: Number(row.id),
    billCode: row.bill_code,
    businessDate: dateOnly(row.business_date),
    customerName: row.customer_name,
    phoneLast3: row.phone_last3,
    customerKey: row.customer_key,
    referrerId: Number(row.referrer_id),
    referrerLabel: row.referrer_label,
    amountVnd: Number(row.amount_vnd),
    repaidVnd: Number(row.repaid_vnd),
    remainingVnd: row.status === 'CANCELLED' ? 0 : Number(row.amount_vnd) - Number(row.repaid_vnd),
    status: row.status,
    recordedBy: row.recorded_by,
    recordedAt: iso(row.recorded_at),
    overLimitVnd: row.over_limit_vnd === null ? null : Number(row.over_limit_vnd),
    approvedBy: row.approved_by,
    approvalReason: row.approval_reason,
    payments: payments.filter((payment) => String(payment.debt_id) === String(row.id)).map((payment) => ({
      id: Number(payment.id),
      method: payment.method,
      cardReference: payment.card_reference,
      amountVnd: Number(payment.amount_vnd),
      businessDate: dateOnly(payment.business_date),
      collectedBy: payment.collected_by,
      collectedAt: iso(payment.collected_at),
      voided: payment.voided_at === null ? null : { by: payment.voided_by!, at: iso(payment.voided_at), reason: payment.void_reason! },
    })),
  }))
}

async function readRequests(actor: AuthenticatedActor): Promise<DebtRequestView[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & {
    id: number | string
    bill_id: number | string
    bill_code: string
    referrer_id: number | string
    display_name: string
    staff_role: StaffRole
    amount_vnd: number | string
    request_reason: string
    status: 'PENDING' | 'APPROVED'
    requested_by: string
    requested_at: Date | string
  })[]>(
    // Bill đã thu bằng cách khác thì yêu cầu hết ý nghĩa, không hiện nữa.
    `SELECT q.id, q.bill_id, b.bill_code, q.referrer_id, r.display_name, r.staff_role, q.amount_vnd, q.request_reason,
            q.status, u.display_name AS requested_by, q.requested_at
       FROM debt_limit_requests AS q
       JOIN bills AS b ON b.venue_id = q.venue_id AND b.id = q.bill_id AND b.status = 'AWAITING_PAYMENT'
       JOIN booking_referrers AS r ON r.id = q.referrer_id
       JOIN users AS u ON u.id = q.requested_by_user_id
      WHERE q.organization_id = ? AND q.venue_id = ? AND q.status IN ('PENDING', 'APPROVED') ORDER BY q.id`,
    [actor.organizationId, actor.venueId],
  )
  return rows.map((row) => ({
    id: Number(row.id), billId: Number(row.bill_id), billCode: row.bill_code, referrerId: Number(row.referrer_id),
    referrerLabel: referrerLabel('STAFF', row.display_name, row.staff_role), amountVnd: Number(row.amount_vnd),
    reason: row.request_reason, status: row.status, requestedBy: row.requested_by, requestedAt: iso(row.requested_at),
  }))
}

/* ------------------------------ định mức, duyệt ----------------------------- */

async function lockStaff(connection: PoolConnection, actor: AuthenticatedActor, referrerId: number): Promise<string> {
  const [rows] = await connection.execute<(RowDataPacket & { display_name: string; staff_role: StaffRole })[]>(
    `SELECT display_name, staff_role FROM booking_referrers
      WHERE organization_id = ? AND venue_id = ? AND id = ? AND kind = 'STAFF' FOR SHARE`,
    [actor.organizationId, actor.venueId, referrerId],
  )
  if (!rows[0]) throw new AppError(404, 'DEBT_STAFF_NOT_FOUND', 'Không tìm thấy nhân viên này trong danh sách của quán.')
  return referrerLabel('STAFF', rows[0].display_name, rows[0].staff_role)
}

/** `limitVnd = null` là bỏ định mức: người này không đứng ra được nữa, khoản cũ vẫn còn. */
export async function setDebtLimit(
  actor: AuthenticatedActor, input: { referrerId: number; limitVnd: number | null },
): Promise<void> {
  await requirePaymentFeature(actor, 'credit')
  await inTransaction(undefined, async (connection) => {
    const label = await lockStaff(connection, actor, input.referrerId)
    const [before] = await connection.execute<(RowDataPacket & { limit_vnd: number | string })[]>(
      'SELECT limit_vnd FROM staff_debt_limits WHERE referrer_id = ? FOR UPDATE', [input.referrerId])
    const beforeVnd = before[0] ? Number(before[0].limit_vnd) : null
    if (beforeVnd === input.limitVnd) return
    if (input.limitVnd === null) {
      await connection.execute('DELETE FROM staff_debt_limits WHERE referrer_id = ?', [input.referrerId])
    } else {
      await connection.execute(
        `INSERT INTO staff_debt_limits (referrer_id, organization_id, venue_id, limit_vnd, updated_by_user_id)
         VALUES (?, ?, ?, ?, ?) AS new
         ON DUPLICATE KEY UPDATE limit_vnd = new.limit_vnd, updated_by_user_id = new.updated_by_user_id,
           updated_at = UTC_TIMESTAMP(3)`,
        [input.referrerId, actor.organizationId, actor.venueId, input.limitVnd, actor.userId],
      )
    }
    await logPaymentAction(connection, actor, {
      action: 'DEBT_LIMIT_CHANGED', entityType: 'booking_referrer', entityId: input.referrerId,
      changes: { type: 'debt_limit_changed', staff: label, beforeVnd, afterVnd: input.limitVnd },
    })
  })
}

export async function requestDebtApproval(
  actor: AuthenticatedActor, input: { billId: number; referrerId: number; reason: string },
): Promise<void> {
  await requirePaymentFeature(actor, 'credit')
  await inTransaction(undefined, async (connection) => {
    const label = await lockStaff(connection, actor, input.referrerId)
    const [bills] = await connection.execute<(RowDataPacket & { bill_code: string; status: string; total_vnd: number | string })[]>(
      'SELECT bill_code, status, total_vnd FROM bills WHERE organization_id = ? AND venue_id = ? AND id = ? FOR SHARE',
      [actor.organizationId, actor.venueId, input.billId])
    const bill = bills[0]
    if (!bill) throw new AppError(404, 'BILL_NOT_FOUND', 'Không tìm thấy bill trong địa điểm này.')
    if (bill.status !== 'AWAITING_PAYMENT') throw new AppError(409, 'BILL_NOT_PAYABLE', 'Bill không còn ở trạng thái chờ thanh toán.')
    let requestId: number
    try {
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO debt_limit_requests
           (organization_id, venue_id, bill_id, referrer_id, amount_vnd, request_reason, requested_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, input.billId, input.referrerId, bill.total_vnd, input.reason, actor.userId],
      )
      requestId = Number(result.insertId)
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ER_DUP_ENTRY') throw error
      throw new AppError(409, 'DEBT_REQUEST_EXISTS', 'Đã gửi yêu cầu duyệt cho bill này rồi.')
    }
    await logPaymentAction(connection, actor, {
      action: 'DEBT_APPROVAL_REQUESTED', entityType: 'debt_limit_request', entityId: requestId,
      changes: {
        type: 'debt_approval_requested', billCode: bill.bill_code, staff: label, amountVnd: Number(bill.total_vnd),
        reason: input.reason,
      },
    })
  })
}

export async function decideDebtRequest(
  actor: AuthenticatedActor, input: { requestId: number; approve: boolean; reason: string },
): Promise<void> {
  await requirePaymentFeature(actor, 'credit')
  if (!await isManager(actor)) {
    throw new AppError(403, 'DEBT_APPROVAL_FORBIDDEN', 'Chỉ Chủ quán hoặc Admin có quyền sửa mới duyệt vượt định mức.')
  }
  await inTransaction(undefined, async (connection) => {
    const [result] = await connection.execute<ResultSetHeader>(
      `UPDATE debt_limit_requests SET status = ?, decided_by_user_id = ?, decided_at = UTC_TIMESTAMP(3), decision_reason = ?
        WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'PENDING'`,
      [input.approve ? 'APPROVED' : 'REJECTED', actor.userId, input.reason, actor.organizationId, actor.venueId, input.requestId],
    )
    if (result.affectedRows === 0) {
      throw new AppError(409, 'DEBT_REQUEST_NOT_PENDING', 'Yêu cầu này đã được xử lý hoặc không còn.')
    }
    await logPaymentAction(connection, actor, {
      action: input.approve ? 'DEBT_APPROVED' : 'DEBT_REJECTED', entityType: 'debt_limit_request', entityId: input.requestId,
      changes: { type: 'debt_decision', approved: input.approve, reason: input.reason },
    })
  })
}

/* --------------------------------- trả nợ --------------------------------- */

interface LockedDebt { amountVnd: number; repaidVnd: number; status: DebtStatus; billCode: string }

async function lockDebt(connection: PoolConnection, actor: AuthenticatedActor, debtId: number): Promise<LockedDebt> {
  const [rows] = await connection.execute<(RowDataPacket & {
    amount_vnd: number | string
    repaid_vnd: number | string
    status: DebtStatus
    bill_code: string
  })[]>(
    `SELECT d.amount_vnd, d.repaid_vnd, d.status, b.bill_code FROM customer_debts AS d
       JOIN bills AS b ON b.venue_id = d.venue_id AND b.id = d.bill_id
      WHERE d.organization_id = ? AND d.venue_id = ? AND d.id = ? FOR UPDATE OF d`,
    [actor.organizationId, actor.venueId, debtId],
  )
  const row = rows[0]
  if (!row) throw new AppError(404, 'DEBT_NOT_FOUND', 'Không tìm thấy khoản nợ này.')
  return { amountVnd: Number(row.amount_vnd), repaidVnd: Number(row.repaid_vnd), status: row.status, billCode: row.bill_code }
}

const saveRepaid = (connection: PoolConnection, actor: AuthenticatedActor, debtId: number, debt: LockedDebt, repaidVnd: number) =>
  connection.execute(
    'UPDATE customer_debts SET repaid_vnd = ?, status = ? WHERE venue_id = ? AND id = ?',
    [repaidVnd, repaidVnd === debt.amountVnd ? 'PAID' : 'OPEN', actor.venueId, debtId],
  )

const readDebt = async (connection: PoolConnection, actor: AuthenticatedActor, debtId: number) =>
  (await readDebts(actor, 'd.id = ?', [debtId], connection))[0]!

export async function repayDebt(
  actor: AuthenticatedActor,
  input: {
    debtId: number
    method: DebtPaymentMethod
    amountVnd: number
    observedTransfer: boolean
    /** Bắt buộc với `CARD`. */
    cardReference?: string
    idempotencyKey: string
  },
  transaction?: PoolConnection,
): Promise<DebtView> {
  await requirePaymentFeature(actor, 'credit')
  if (input.method === 'CARD') await requirePaymentFeature(actor, 'card')
  if (input.method === 'BANK_TRANSFER' && !input.observedTransfer) {
    throw new AppError(422, 'TRANSFER_NOT_OBSERVED', 'Phải xác nhận đã thấy tiền về trước khi ghi nhận trả nợ.')
  }
  const businessDate = await currentBusinessDate(actor)
  return inTransaction(transaction, async (connection) => {
    const debt = await lockDebt(connection, actor, input.debtId)
    if (debt.status !== 'OPEN') throw new AppError(409, 'DEBT_NOT_OPEN', 'Khoản này không còn nợ.')
    const remainingVnd = debt.amountVnd - debt.repaidVnd
    if (input.amountVnd > remainingVnd) {
      throw new AppError(422, 'DEBT_REPAYMENT_TOO_LARGE', 'Số tiền trả nhiều hơn số còn nợ.', { remainingVnd })
    }
    const cashShiftId = input.method === 'CASH' ? await openCashShiftId(connection, actor) : null
    const [result] = await connection.execute<ResultSetHeader>(
      `INSERT INTO customer_debt_payments
         (organization_id, venue_id, debt_id, business_date, method, amount_vnd, cash_shift_id, collected_by_user_id,
          card_reference)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        actor.organizationId, actor.venueId, input.debtId, businessDate, input.method, input.amountVnd, cashShiftId, actor.userId,
        input.method === 'CARD' ? input.cardReference! : null,
      ],
    )
    await saveRepaid(connection, actor, input.debtId, debt, debt.repaidVnd + input.amountVnd)
    await logPaymentAction(connection, actor, {
      action: 'DEBT_REPAID', entityType: 'customer_debt', entityId: input.debtId, idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'debt_repaid', debtPaymentId: Number(result.insertId), billCode: debt.billCode, method: input.method,
        amountVnd: input.amountVnd, remainingVnd: remainingVnd - input.amountVnd,
      },
    })
    return readDebt(connection, actor, input.debtId)
  })
}

/** Bỏ một lần trả nợ ghi nhầm. Tiền mặt đã nằm trong két đã đếm thì không bỏ được, vì số đếm đã chốt theo nó. */
export async function voidDebtPayment(
  actor: AuthenticatedActor,
  input: { debtId: number; paymentId: number; reason: string; idempotencyKey: string },
  transaction?: PoolConnection,
): Promise<DebtView> {
  await requirePaymentFeature(actor, 'credit')
  const [currentDate, manager] = await Promise.all([currentBusinessDate(actor), isManager(actor)])
  return inTransaction(transaction, async (connection) => {
    const debt = await lockDebt(connection, actor, input.debtId)
    const [rows] = await connection.execute<(RowDataPacket & {
      amount_vnd: number | string
      business_date: Date | string
      cash_shift_id: number | string | null
      voided_at: Date | string | null
    })[]>(
      `SELECT amount_vnd, business_date, cash_shift_id, voided_at FROM customer_debt_payments
        WHERE venue_id = ? AND debt_id = ? AND id = ? FOR UPDATE`,
      [actor.venueId, input.debtId, input.paymentId],
    )
    const payment = rows[0]
    if (!payment || payment.voided_at !== null) {
      throw new AppError(404, 'DEBT_PAYMENT_NOT_FOUND', 'Không tìm thấy lần trả nợ này, hoặc đã bỏ rồi.')
    }
    if (!manager && dateOnly(payment.business_date) < currentDate) {
      throw new AppError(403, 'DEBT_PAYMENT_EARLIER_SHIFT', 'Lần trả nợ của ca trước chỉ Chủ quán hoặc Admin có quyền sửa mới bỏ được.')
    }
    if (payment.cash_shift_id !== null) {
      const [shifts] = await connection.execute<RowDataPacket[]>(
        "SELECT id FROM cash_shifts WHERE venue_id = ? AND id = ? AND status = 'OPEN' FOR SHARE",
        [actor.venueId, payment.cash_shift_id])
      if (!shifts.length) {
        throw new AppError(409, 'CASH_SHIFT_CLOSED', 'Két giữ khoản này đã đếm xong nên không bỏ được nữa.')
      }
    }
    await connection.execute(
      `UPDATE customer_debt_payments SET voided_at = UTC_TIMESTAMP(3), voided_by_user_id = ?, void_reason = ?
        WHERE venue_id = ? AND id = ?`,
      [actor.userId, input.reason, actor.venueId, input.paymentId],
    )
    await saveRepaid(connection, actor, input.debtId, debt, debt.repaidVnd - Number(payment.amount_vnd))
    await logPaymentAction(connection, actor, {
      action: 'DEBT_REPAYMENT_VOIDED', entityType: 'customer_debt', entityId: input.debtId, idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'debt_repayment_voided', debtPaymentId: input.paymentId, billCode: debt.billCode,
        amountVnd: Number(payment.amount_vnd), reason: input.reason,
      },
    })
    return readDebt(connection, actor, input.debtId)
  })
}

/** Mở số điện thoại khách nợ. Ghi nhật ký trước khi trả số: ghi hỏng thì không lộ số. */
export async function revealDebtPhone(actor: AuthenticatedActor, debtId: number): Promise<string> {
  await requirePaymentFeature(actor, 'credit')
  return inTransaction(undefined, async (connection) => {
    const [rows] = await connection.execute<(RowDataPacket & { phone_ciphertext: Buffer; phone_key_id: number })[]>(
      'SELECT phone_ciphertext, phone_key_id FROM customer_debts WHERE organization_id = ? AND venue_id = ? AND id = ?',
      [actor.organizationId, actor.venueId, debtId])
    if (!rows[0]) throw new AppError(404, 'DEBT_NOT_FOUND', 'Không tìm thấy khoản nợ này.')
    const phoneNumber = revealPhoneNumber(rows[0].phone_ciphertext, Number(rows[0].phone_key_id), phoneKeyRing())
    await logPaymentAction(connection, actor, {
      action: 'CUSTOMER_PHONE_REVEAL', entityType: 'customer_debt', entityId: debtId,
      changes: { type: 'phone_access', debtId },
    })
    return phoneNumber
  })
}

/* -------------------------- ghi chú khoản chưa thu ------------------------- */

/** Khách bỏ đi, không ai đứng ra: khoản ở lại mục chưa thu kèm ghi chú. `null` = xoá ghi chú. */
export async function setUnpaidNote(
  actor: AuthenticatedActor, input: { visitId: number; note: string | null },
): Promise<void> {
  await requirePaymentFeature(actor, 'credit')
  await inTransaction(undefined, async (connection) => {
    const [visits] = await connection.execute<RowDataPacket[]>(
      `SELECT v.id FROM visits AS v WHERE v.organization_id = ? AND v.venue_id = ? AND v.id = ? AND ${unpaidVisitSql('v')}`,
      [actor.organizationId, actor.venueId, input.visitId])
    if (!visits.length) throw new AppError(404, 'UNPAID_VISIT_NOT_FOUND', 'Lượt khách này không còn khoản chưa thu.')
    if (input.note === null) {
      await connection.execute('DELETE FROM visit_unpaid_notes WHERE venue_id = ? AND visit_id = ?', [actor.venueId, input.visitId])
    } else {
      await connection.execute(
        `INSERT INTO visit_unpaid_notes (visit_id, organization_id, venue_id, note, updated_by_user_id) VALUES (?, ?, ?, ?, ?) AS new
         ON DUPLICATE KEY UPDATE note = new.note, updated_by_user_id = new.updated_by_user_id, updated_at = UTC_TIMESTAMP(3)`,
        [input.visitId, actor.organizationId, actor.venueId, input.note, actor.userId])
    }
    await logPaymentAction(connection, actor, {
      action: 'UNPAID_NOTE_CHANGED', entityType: 'visit', entityId: input.visitId,
      changes: { type: 'unpaid_note_changed', note: input.note },
    })
  })
}
