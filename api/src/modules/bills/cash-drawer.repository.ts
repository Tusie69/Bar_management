/**
 * Đợt 3, Việc 3 (Q57) — két tiền mặt của quán.
 *
 * Tiền phải có = tiền đầu ca + tiền mặt đã thu + khách trả nợ bằng tiền mặt − tiền mặt đã hoàn − tiền thừa trả khách
 * − chi từ két.
 *
 * Mỗi khoản tiền mặt ghi mã lần mở két ngay lúc phát sinh (`openCashShiftId`). Không suy ra từ giờ hay từ ngày của bill:
 * khoản thu sau 05:00 cho ca trước vẫn nằm trong két đang mở, chỉ là hiện riêng một dòng.
 *
 * Thứ tự khoá: lượt khách → bill → `cash_shifts` → `venues`. Đếm két khoá `cash_shifts` trước khi cộng, nên không khoản nào
 * chen vào giữa lúc cộng và lúc chốt.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import type { VenueScope } from '../venues/venue-config.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { readPaymentFeatures, requirePaymentFeature } from './payment-features.js'
import { logPaymentAction } from './payment-log.js'
import { inTransaction } from './transaction.js'
import { currentBusinessDate } from './void-window.js'

/** Nhóm chi từ két. Thêm nhóm thì thêm dòng ở đây; không đổi mã đã dùng vì Kế toán đọc theo mã. */
export const EXPENSE_CATEGORIES = {
  INGREDIENT: 'Nguyên liệu, trái cây',
  ICE_WATER: 'Đá, nước',
  SUPPLY: 'Vật dụng, đồ dùng',
  REPAIR: 'Sửa chữa',
  TRANSPORT: 'Vận chuyển, xe',
  STAFF: 'Ăn uống, đi lại của nhân viên',
  OTHER: 'Chi khác',
} as const

export type ExpenseCategory = keyof typeof EXPENSE_CATEGORIES
export type CashShiftStatus = 'OPEN' | 'COUNTED' | 'RECEIVED'

export interface CashExpenseView {
  id: number
  categoryCode: string
  categoryLabel: string
  amountVnd: number
  reason: string
  recordedBy: string
  recordedAt: string
  voided: { by: string; at: string; reason: string } | null
}

export interface CashShiftView {
  id: number
  businessDate: string
  status: CashShiftStatus
  openingVnd: number
  openedBy: string
  openedAt: string
  /** Tiền mặt thu từ bill, gồm cả bill sau đó bị huỷ. */
  cashInVnd: number
  /** Phần của `cashInVnd` thu cho bill của ca trước, hiện riêng như trang Đối soát. */
  cashInForEarlierVnd: number
  /** Khách trả nợ cũ bằng tiền mặt; không phải doanh thu của ca này. */
  debtRepaidVnd: number
  refundVnd: number
  overpaidReturnedVnd: number
  expenseVnd: number
  /** Khi két đang mở: tính tới lúc này. Đã đếm: số chốt lúc đếm. */
  expectedVnd: number
  countedVnd: number | null
  differenceVnd: number | null
  differenceReason: string | null
  countedBy: string | null
  countedByUserId: number | null
  countedAt: string | null
  receivedBy: string | null
  receivedAt: string | null
  expenses: CashExpenseView[]
}

export interface CashDrawerView {
  businessDate: string
  current: CashShiftView | null
  /** Két đã đếm, chưa ai nhận bàn giao. */
  awaitingReceipt: CashShiftView[]
  /** Số đếm lần gần nhất, để điền sẵn tiền đầu ca. */
  lastCountedVnd: number | null
  /** Tiền mặt đã thu trong ca này khi chưa mở két: không nằm trong két nào, chỉ báo cho biết. */
  outsideDrawer: { count: number; amountVnd: number }
  categories: { code: string; label: string }[]
}

type Queryable = Pick<PoolConnection, 'execute'>

const iso = (value: Date | string | null) =>
  value === null ? null : (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
const dateOnly = (value: Date | string) => (value instanceof Date ? value.toISOString() : value).slice(0, 10)

/**
 * Két đang mở để ghi vào khoản tiền mặt vừa phát sinh; `null` khi quán không dùng két hoặc chưa mở. Giữ khoá tới commit.
 *
 * Tìm bằng lệnh đọc thường rồi mới khoá theo mã: khoá thẳng theo `open_venue_slot` khi chưa mở két sẽ khoá khoảng trống
 * chỉ mục, và người đang mở két khoá chéo với người đang thu tiền.
 */
export async function openCashShiftId(connection: PoolConnection, actor: AuthenticatedActor): Promise<number | null> {
  if (!(await readPaymentFeatures(actor, connection)).cashDrawer) return null
  const [rows] = await connection.execute<(RowDataPacket & { id: number | string })[]>(
    'SELECT id FROM cash_shifts WHERE open_venue_slot = ?', [actor.venueId],
  )
  if (!rows[0]) return null
  const [locked] = await connection.execute<RowDataPacket[]>(
    "SELECT id FROM cash_shifts WHERE id = ? AND status = 'OPEN' FOR SHARE", [rows[0].id],
  )
  return locked.length ? Number(rows[0].id) : null
}

interface ShiftRow extends RowDataPacket {
  id: number | string
  business_date: Date | string
  status: CashShiftStatus
  opening_vnd: number | string
  opened_by: string
  opened_at: Date | string
  counted_vnd: number | string | null
  expected_vnd: number | string | null
  difference_reason: string | null
  counted_by: string | null
  counted_by_user_id: number | string | null
  counted_at: Date | string | null
  received_by: string | null
  received_at: Date | string | null
  cash_in: number | string
  cash_in_earlier: number | string
  overpaid: number | string
  refunded: number | string
  debt_repaid: number | string
}

/** Các két khớp điều kiện, kèm từng khoản cộng trừ. `condition` do chính module này viết, không nhận từ ngoài. */
async function readShifts(
  connection: Queryable, actor: VenueScope, condition: string, values: (string | number)[] = [],
): Promise<CashShiftView[]> {
  const cash = (expression: string) => `(SELECT IFNULL(SUM(${expression}), 0) FROM bill_payments AS p
      WHERE p.venue_id = s.venue_id AND p.cash_shift_id = s.id AND p.status IN ('CAPTURED', 'REFUNDED'))`
  const [rows] = await connection.execute<ShiftRow[]>(
    `SELECT s.id, s.business_date, s.status, s.opening_vnd, uo.display_name AS opened_by, s.opened_at, s.counted_vnd,
            s.expected_vnd, s.difference_reason, s.counted_by_user_id, uc.display_name AS counted_by, s.counted_at,
            ur.display_name AS received_by, s.received_at,
            ${cash("IF(p.method = 'CASH', p.amount_vnd, 0)")} AS cash_in,
            ${cash("IF(p.method = 'CASH' AND p.business_date < s.business_date, p.amount_vnd, 0)")} AS cash_in_earlier,
            ${cash('p.overpaid_vnd')} AS overpaid,
            (SELECT IFNULL(SUM(vo.refund_amount_vnd), 0) FROM bill_voids AS vo
              WHERE vo.venue_id = s.venue_id AND vo.cash_shift_id = s.id AND vo.refund_method = 'CASH')
            + (SELECT IFNULL(SUM(rf.amount_vnd), 0) FROM bill_refunds AS rf
              WHERE rf.venue_id = s.venue_id AND rf.cash_shift_id = s.id AND rf.method = 'CASH') AS refunded,
            (SELECT IFNULL(SUM(dp.amount_vnd), 0) FROM customer_debt_payments AS dp
              WHERE dp.venue_id = s.venue_id AND dp.cash_shift_id = s.id AND dp.voided_at IS NULL) AS debt_repaid
       FROM cash_shifts AS s
       JOIN users AS uo ON uo.id = s.opened_by_user_id
       LEFT JOIN users AS uc ON uc.id = s.counted_by_user_id
       LEFT JOIN users AS ur ON ur.id = s.received_by_user_id
      WHERE s.organization_id = ? AND s.venue_id = ? AND ${condition}
      ORDER BY s.id`,
    [actor.organizationId, actor.venueId, ...values],
  )
  const views: CashShiftView[] = []
  for (const row of rows) {
    const expenses = await readExpenses(connection, actor, Number(row.id))
    const expenseVnd = expenses.reduce((sum, item) => sum + (item.voided ? 0 : item.amountVnd), 0)
    const openingVnd = Number(row.opening_vnd)
    const cashInVnd = Number(row.cash_in)
    const debtRepaidVnd = Number(row.debt_repaid)
    const refundVnd = Number(row.refunded)
    const overpaidReturnedVnd = Number(row.overpaid)
    const expectedVnd = row.expected_vnd === null
      ? openingVnd + cashInVnd + debtRepaidVnd - refundVnd - overpaidReturnedVnd - expenseVnd
      : Number(row.expected_vnd)
    const countedVnd = row.counted_vnd === null ? null : Number(row.counted_vnd)
    views.push({
      id: Number(row.id),
      businessDate: dateOnly(row.business_date),
      status: row.status,
      openingVnd,
      openedBy: row.opened_by,
      openedAt: iso(row.opened_at)!,
      cashInVnd,
      cashInForEarlierVnd: Number(row.cash_in_earlier),
      debtRepaidVnd,
      refundVnd,
      overpaidReturnedVnd,
      expenseVnd,
      expectedVnd,
      countedVnd,
      differenceVnd: countedVnd === null ? null : countedVnd - expectedVnd,
      differenceReason: row.difference_reason,
      countedBy: row.counted_by,
      countedByUserId: row.counted_by_user_id === null ? null : Number(row.counted_by_user_id),
      countedAt: iso(row.counted_at),
      receivedBy: row.received_by,
      receivedAt: iso(row.received_at),
      expenses,
    })
  }
  return views
}

async function readExpenses(
  connection: Queryable, actor: VenueScope, cashShiftId: number,
): Promise<CashExpenseView[]> {
  const [rows] = await connection.execute<(RowDataPacket & {
    id: number | string
    category_code: string
    amount_vnd: number | string
    reason: string
    recorded_by: string
    recorded_at: Date | string
    voided_by: string | null
    voided_at: Date | string | null
    void_reason: string | null
  })[]>(
    `SELECT e.id, e.category_code, e.amount_vnd, e.reason, ur.display_name AS recorded_by, e.recorded_at,
            uv.display_name AS voided_by, e.voided_at, e.void_reason
       FROM cash_drawer_expenses AS e
       JOIN users AS ur ON ur.id = e.recorded_by_user_id
       LEFT JOIN users AS uv ON uv.id = e.voided_by_user_id
      WHERE e.venue_id = ? AND e.cash_shift_id = ? ORDER BY e.id`,
    [actor.venueId, cashShiftId],
  )
  return rows.map((row) => ({
    id: Number(row.id),
    categoryCode: row.category_code,
    categoryLabel: EXPENSE_CATEGORIES[row.category_code as ExpenseCategory] ?? row.category_code,
    amountVnd: Number(row.amount_vnd),
    reason: row.reason,
    recordedBy: row.recorded_by,
    recordedAt: iso(row.recorded_at)!,
    voided: row.voided_at === null ? null : { by: row.voided_by!, at: iso(row.voided_at)!, reason: row.void_reason! },
  }))
}

export async function getCashDrawer(actor: AuthenticatedActor): Promise<CashDrawerView> {
  await requirePaymentFeature(actor, 'cashDrawer')
  const businessDate = await currentBusinessDate(actor)
  const [open, awaitingReceipt, [last], [outside]] = await Promise.all([
    readShifts(databasePool, actor, "s.status = 'OPEN'"),
    readShifts(databasePool, actor, "s.status = 'COUNTED'"),
    databasePool.execute<(RowDataPacket & { counted_vnd: number | string })[]>(
      `SELECT counted_vnd FROM cash_shifts WHERE organization_id = ? AND venue_id = ? AND counted_vnd IS NOT NULL
        ORDER BY id DESC LIMIT 1`,
      [actor.organizationId, actor.venueId],
    ),
    databasePool.execute<(RowDataPacket & { payments: number | string; amount: number | string })[]>(
      `SELECT COUNT(*) AS payments, IFNULL(SUM(amount_vnd), 0) AS amount FROM (
         SELECT amount_vnd FROM bill_payments
          WHERE organization_id = ? AND venue_id = ? AND business_date = ? AND method = 'CASH' AND status = 'CAPTURED'
            AND cash_shift_id IS NULL
         UNION ALL
         SELECT amount_vnd FROM customer_debt_payments
          WHERE organization_id = ? AND venue_id = ? AND business_date = ? AND method = 'CASH' AND voided_at IS NULL
            AND cash_shift_id IS NULL
       ) AS outside_drawer`,
      [actor.organizationId, actor.venueId, businessDate, actor.organizationId, actor.venueId, businessDate],
    ),
  ])
  return {
    businessDate,
    current: open[0] ?? null,
    awaitingReceipt,
    lastCountedVnd: last[0] ? Number(last[0].counted_vnd) : null,
    outsideDrawer: { count: Number(outside[0]!.payments), amountVnd: Number(outside[0]!.amount) },
    categories: Object.entries(EXPENSE_CATEGORIES).map(([code, label]) => ({ code, label })),
  }
}

/** Mọi lần mở két của một ngày kinh doanh; trang Đối soát đọc cùng ảnh chụp dữ liệu của nó. */
export const listCashShifts = (
  actor: VenueScope, businessDate: string, connection: Queryable = databasePool,
): Promise<CashShiftView[]> => readShifts(connection, actor, 's.business_date = ?', [businessDate])

const readShift = async (connection: Queryable, actor: AuthenticatedActor, id: number) =>
  (await readShifts(connection, actor, 's.id = ?', [id]))[0]!

async function lockShift(
  connection: PoolConnection, actor: AuthenticatedActor, id: number,
): Promise<{ status: CashShiftStatus; businessDate: string; countedBy: number | null }> {
  const [rows] = await connection.execute<(RowDataPacket & {
    status: CashShiftStatus
    business_date: Date | string
    counted_by_user_id: number | string | null
  })[]>(
    `SELECT status, business_date, counted_by_user_id FROM cash_shifts
      WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, id],
  )
  if (!rows[0]) throw new AppError(404, 'CASH_SHIFT_NOT_FOUND', 'Không tìm thấy lần mở két này.')
  return {
    status: rows[0].status,
    businessDate: dateOnly(rows[0].business_date),
    countedBy: rows[0].counted_by_user_id === null ? null : Number(rows[0].counted_by_user_id),
  }
}

function assertOpen(status: CashShiftStatus): void {
  if (status !== 'OPEN') throw new AppError(409, 'CASH_SHIFT_CLOSED', 'Két này đã đếm xong, không ghi thêm được.')
}

export async function openCashShift(
  actor: AuthenticatedActor, input: { openingVnd: number; idempotencyKey: string }, transaction?: PoolConnection,
): Promise<CashShiftView> {
  await requirePaymentFeature(actor, 'cashDrawer')
  const businessDate = await currentBusinessDate(actor)
  return inTransaction(transaction, async (connection) => {
    let id: number
    try {
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO cash_shifts (organization_id, venue_id, business_date, opening_vnd, opened_by_user_id)
         VALUES (?, ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, businessDate, input.openingVnd, actor.userId],
      )
      id = Number(result.insertId)
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ER_DUP_ENTRY') throw error
      throw new AppError(409, 'CASH_SHIFT_ALREADY_OPEN', 'Két đang mở rồi. Đếm và chốt két đó trước khi mở két mới.')
    }
    await logPaymentAction(connection, actor, {
      action: 'CASH_SHIFT_OPENED', entityType: 'cash_shift', entityId: id, idempotencyKey: input.idempotencyKey,
      changes: { type: 'cash_shift_opened', cashShiftId: id, businessDate, openingVnd: input.openingVnd },
    })
    return readShift(connection, actor, id)
  })
}

export async function recordCashExpense(
  actor: AuthenticatedActor,
  input: { cashShiftId: number; categoryCode: ExpenseCategory; amountVnd: number; reason: string; idempotencyKey: string },
  transaction?: PoolConnection,
): Promise<CashShiftView> {
  await requirePaymentFeature(actor, 'cashDrawer')
  return inTransaction(transaction, async (connection) => {
    const shift = await lockShift(connection, actor, input.cashShiftId)
    assertOpen(shift.status)
    const [result] = await connection.execute<ResultSetHeader>(
      `INSERT INTO cash_drawer_expenses
         (organization_id, venue_id, cash_shift_id, business_date, category_code, amount_vnd, reason, recorded_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        actor.organizationId, actor.venueId, input.cashShiftId, shift.businessDate, input.categoryCode, input.amountVnd,
        input.reason, actor.userId,
      ],
    )
    const id = Number(result.insertId)
    await logPaymentAction(connection, actor, {
      action: 'CASH_EXPENSE_RECORDED', entityType: 'cash_drawer_expense', entityId: id, idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'cash_expense_recorded', cashShiftId: input.cashShiftId, category: EXPENSE_CATEGORIES[input.categoryCode],
        amountVnd: input.amountVnd, reason: input.reason,
      },
    })
    return readShift(connection, actor, input.cashShiftId)
  })
}

export async function voidCashExpense(
  actor: AuthenticatedActor,
  input: { cashShiftId: number; expenseId: number; reason: string; idempotencyKey: string },
  transaction?: PoolConnection,
): Promise<CashShiftView> {
  await requirePaymentFeature(actor, 'cashDrawer')
  return inTransaction(transaction, async (connection) => {
    assertOpen((await lockShift(connection, actor, input.cashShiftId)).status)
    const [result] = await connection.execute<ResultSetHeader>(
      `UPDATE cash_drawer_expenses SET voided_at = UTC_TIMESTAMP(3), voided_by_user_id = ?, void_reason = ?
        WHERE organization_id = ? AND venue_id = ? AND cash_shift_id = ? AND id = ? AND voided_at IS NULL`,
      [actor.userId, input.reason, actor.organizationId, actor.venueId, input.cashShiftId, input.expenseId],
    )
    if (result.affectedRows === 0) {
      throw new AppError(404, 'CASH_EXPENSE_NOT_FOUND', 'Không tìm thấy khoản chi này, hoặc khoản chi đã bỏ.')
    }
    await logPaymentAction(connection, actor, {
      action: 'CASH_EXPENSE_VOIDED', entityType: 'cash_drawer_expense', entityId: input.expenseId,
      idempotencyKey: input.idempotencyKey,
      changes: { type: 'cash_expense_voided', cashShiftId: input.cashShiftId, reason: input.reason },
    })
    return readShift(connection, actor, input.cashShiftId)
  })
}

/** Chốt số đếm. Lệch bao nhiêu cũng nhận, nhưng khác 0 thì phải có lý do. */
export async function countCashShift(
  actor: AuthenticatedActor,
  input: { cashShiftId: number; countedVnd: number; reason: string | null; idempotencyKey: string },
  transaction?: PoolConnection,
): Promise<CashShiftView> {
  await requirePaymentFeature(actor, 'cashDrawer')
  return inTransaction(transaction, async (connection) => {
    assertOpen((await lockShift(connection, actor, input.cashShiftId)).status)
    const { expectedVnd } = await readShift(connection, actor, input.cashShiftId)
    const differenceVnd = input.countedVnd - expectedVnd
    if (differenceVnd !== 0 && input.reason === null) {
      throw new AppError(422, 'CASH_DIFFERENCE_REASON_REQUIRED', 'Tiền đếm được khác số phải có. Ghi lý do rồi chốt.', {
        expectedVnd, countedVnd: input.countedVnd, differenceVnd,
      })
    }
    await connection.execute(
      `UPDATE cash_shifts SET status = 'COUNTED', counted_vnd = ?, expected_vnd = ?, difference_reason = ?,
              counted_by_user_id = ?, counted_at = UTC_TIMESTAMP(3)
        WHERE venue_id = ? AND id = ?`,
      [input.countedVnd, expectedVnd, differenceVnd === 0 ? null : input.reason, actor.userId, actor.venueId, input.cashShiftId],
    )
    await logPaymentAction(connection, actor, {
      action: 'CASH_SHIFT_COUNTED', entityType: 'cash_shift', entityId: input.cashShiftId, idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'cash_shift_counted', cashShiftId: input.cashShiftId, expectedVnd, countedVnd: input.countedVnd, differenceVnd,
        ...(differenceVnd === 0 ? {} : { reason: input.reason }),
      },
    })
    return readShift(connection, actor, input.cashShiftId)
  })
}

export async function receiveCashShift(
  actor: AuthenticatedActor, input: { cashShiftId: number; idempotencyKey: string }, transaction?: PoolConnection,
): Promise<CashShiftView> {
  await requirePaymentFeature(actor, 'cashDrawer')
  return inTransaction(transaction, async (connection) => {
    const shift = await lockShift(connection, actor, input.cashShiftId)
    if (shift.status !== 'COUNTED') {
      throw new AppError(409, 'CASH_SHIFT_NOT_COUNTED', shift.status === 'OPEN'
        ? 'Két chưa đếm nên chưa nhận bàn giao được.' : 'Két này đã có người nhận.')
    }
    if (shift.countedBy === actor.userId) {
      throw new AppError(409, 'CASH_SHIFT_SELF_RECEIPT', 'Người đếm két không tự nhận bàn giao. Nhờ người nhận ca xác nhận.')
    }
    await connection.execute(
      `UPDATE cash_shifts SET status = 'RECEIVED', received_by_user_id = ?, received_at = UTC_TIMESTAMP(3)
        WHERE venue_id = ? AND id = ?`,
      [actor.userId, actor.venueId, input.cashShiftId],
    )
    await logPaymentAction(connection, actor, {
      action: 'CASH_SHIFT_RECEIVED', entityType: 'cash_shift', entityId: input.cashShiftId, idempotencyKey: input.idempotencyKey,
      changes: { type: 'cash_shift_received', cashShiftId: input.cashShiftId },
    })
    return readShift(connection, actor, input.cashShiftId)
  })
}
