/**
 * Báo cáo kinh doanh và đối soát cuối ngày cho Trang Quản trị.
 *
 * Hai màn `/admin/reports` và `/admin/reconciliation` trước đây là placeholder
 * "đợt 2 — chưa có dữ liệu tiền". Lý do đó đã hết hiệu lực: `bills` (0048),
 * `bill_payments` (0049) và `sales_orders` (0036) đều đã có. Thứ còn thiếu chỉ
 * là mấy câu tổng hợp này.
 *
 * Ba luật đếm của cả file, cố ý viết một lần:
 *
 * 1. DOANH THU CHỈ TÍNH BILL `PAID`. `AWAITING_PAYMENT` là tiền chưa thu,
 *    `VOIDED` là bill bỏ, `SUPERSEDED` là bản cũ của một bill đã chốt lại —
 *    cộng bất kỳ cái nào trong ba cái đó vào doanh thu là báo lãi khống.
 * 2. LƯỢT GHÉ BỎ `ENTRY_ERROR`. Lễ tân đã khai đó là lượt không tồn tại.
 * 3. TIỀN LÀ SỐ NGUYÊN ĐỒNG. `bigNumberStrings: true` nên BIGINT về dạng
 *    chuỗi; đọc qua `readMoney` để một con số quá lớn thành lỗi 500 thay vì
 *    một tổng đã bị làm tròn âm thầm.
 */
import type { RowDataPacket } from 'mysql2/promise'
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import {
  guestMixSumSelect, guestMixTotalsFromRow, type GuestMixTotals, type GuestMixTotalsRow,
} from '../visits/guest-mix.js'

/** Ngày kinh doanh "YYYY-MM-DD". */
export type BusinessDate = string

export interface ReportRange {
  from: BusinessDate
  to: BusinessDate
}

/**
 * Đọc một con số tiền. Cùng lý do và cùng cách xử lý như `bill.repository`:
 * thà 500 còn hơn một tổng doanh thu lệch mà không ai truy được.
 */
function readMoney(value: unknown, field: string): number {
  if (value === null || value === undefined) return 0
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError(500, 'REPORT_AMOUNT_UNREADABLE', 'Không đọc được số tiền trong báo cáo.', { field })
  }
  return parsed
}

function readCount(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value ?? 0)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
}

function dateOnly(value: Date | string): BusinessDate {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

function isoDateTime(value: Date | string): string {
  return (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
}

/** Lượt ghé nhập sai không phải một lượt khách. Dùng chung cho mọi câu đếm. */
const countableVisit = `(v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR')`

/* ------------------------------ báo cáo kinh doanh ------------------------------ */

export interface ReportTotals {
  /** Doanh thu đã thu, tổng `bills.total_vnd` của bill `PAID`. */
  revenueVnd: number
  subtotalVnd: number
  vatVnd: number
  paidBills: number
  /** Doanh thu / số bill đã thu. `null` khi chưa có bill nào. */
  averageBillVnd: number | null
  visits: number
  guests: number
  /** Khách theo tệp; sáu số cộng lại bằng `guests`. */
  guestMix: GuestMixTotals
  /** Số cặp (lượt ghé, bàn) khác nhau — một đoàn đổi bàn tính hai lượt bàn; nhóm khu Social không tính. */
  tableTurns: number
  /** Doanh thu / tổng khách. `null` khi chưa có khách nào. */
  revenuePerGuestVnd: number | null
  /** Tiền của bill đã chốt nhưng chưa thu, nằm trong khoảng ngày này. */
  outstandingVnd: number
  outstandingBills: number
}

export interface ReportDayPoint {
  businessDate: BusinessDate
  revenueVnd: number
  paidBills: number
  visits: number
  guests: number
  guestMix: GuestMixTotals
}

export interface ReportSourceRow {
  code: string
  name: string
  booked: number
  checkedIn: number
  noShow: number
  cancelled: number
  /** Số khách đã tới / số booking không bị hủy. `null` khi không có booking nào tính được. */
  arrivalRate: number | null
}

export interface BusinessReport {
  range: ReportRange
  totals: ReportTotals
  byDate: ReportDayPoint[]
  bySource: ReportSourceRow[]
}

interface BillTotalsRow extends RowDataPacket {
  paid_bills: number | string
  revenue: string | number | null
  subtotal: string | number | null
  vat: string | number | null
}

interface OutstandingRow extends RowDataPacket {
  bills: number | string
  total: string | number | null
}

interface VisitTotalsRow extends RowDataPacket, GuestMixTotalsRow {
  visits: number | string
  guests: string | number | null
}

interface TurnsRow extends RowDataPacket {
  turns: number | string
}

interface BillDayRow extends RowDataPacket {
  business_date: Date | string
  revenue: string | number | null
  paid_bills: number | string
}

interface VisitDayRow extends RowDataPacket, GuestMixTotalsRow {
  business_date: Date | string
  visits: number | string
  guests: string | number | null
}

interface SourceRow extends RowDataPacket {
  code: string
  name: string
  booked: number | string
  checked_in: number | string
  no_show: number | string
  cancelled: number | string
}

/** Mọi ngày kinh doanh trong khoảng, kể cả ngày không bán được gì. */
function everyDate(range: ReportRange): BusinessDate[] {
  const dates: BusinessDate[] = []
  for (
    let cursor = Date.parse(`${range.from}T00:00:00Z`);
    cursor <= Date.parse(`${range.to}T00:00:00Z`);
    cursor += 86_400_000
  ) {
    dates.push(new Date(cursor).toISOString().slice(0, 10))
  }
  return dates
}

export async function businessReport(actor: AuthenticatedActor, range: ReportRange): Promise<BusinessReport> {
  const scope = [actor.organizationId, actor.venueId, range.from, range.to]

  const [billRows] = await databasePool.execute<BillTotalsRow[]>(
    `SELECT COUNT(*) AS paid_bills, SUM(b.total_vnd) AS revenue,
       SUM(b.subtotal_vnd) AS subtotal, SUM(b.vat_vnd) AS vat
     FROM bills AS b
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date BETWEEN ? AND ?
       AND b.status = 'PAID'`,
    scope,
  )

  const [outstandingRows] = await databasePool.execute<OutstandingRow[]>(
    `SELECT COUNT(*) AS bills, SUM(b.total_vnd) AS total
     FROM bills AS b
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date BETWEEN ? AND ?
       AND b.status = 'AWAITING_PAYMENT'`,
    scope,
  )

  const [visitRows] = await databasePool.execute<VisitTotalsRow[]>(
    `SELECT COUNT(*) AS visits, SUM(v.guest_count) AS guests,
       ${guestMixSumSelect('v', 'guest_count')}
     FROM visits AS v
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date BETWEEN ? AND ?
       AND ${countableVisit}`,
    scope,
  )

  const [turnRows] = await databasePool.execute<TurnsRow[]>(
    `SELECT COUNT(DISTINCT a.visit_id, a.table_id) AS turns
     FROM visits AS v
     JOIN table_allocations AS a ON a.venue_id = v.venue_id AND a.visit_id = v.id AND a.kind = 'USAGE'
       AND a.shared_table = 0
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date BETWEEN ? AND ?
       AND ${countableVisit}`,
    scope,
  )

  const [billDays] = await databasePool.execute<BillDayRow[]>(
    `SELECT b.business_date, SUM(b.total_vnd) AS revenue, COUNT(*) AS paid_bills
     FROM bills AS b
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date BETWEEN ? AND ?
       AND b.status = 'PAID'
     GROUP BY b.business_date`,
    scope,
  )

  const [visitDays] = await databasePool.execute<VisitDayRow[]>(
    `SELECT v.business_date, COUNT(*) AS visits, SUM(v.guest_count) AS guests,
       ${guestMixSumSelect('v', 'guest_count')}
     FROM visits AS v
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date BETWEEN ? AND ?
       AND ${countableVisit}
     GROUP BY v.business_date`,
    scope,
  )

  const [sourceRows] = await databasePool.execute<SourceRow[]>(
    `SELECT bs.code, bs.name,
       COUNT(*) AS booked,
       SUM(r.status = 'CHECKED_IN') AS checked_in,
       SUM(r.status = 'NO_SHOW') AS no_show,
       SUM(r.status = 'CANCELLED') AS cancelled
     FROM reservations AS r
     JOIN booking_sources AS bs ON bs.organization_id = r.organization_id AND bs.id = r.source_id
     WHERE r.organization_id = ? AND r.venue_id = ? AND r.business_date BETWEEN ? AND ?
     GROUP BY bs.code, bs.name
     ORDER BY booked DESC, bs.code`,
    scope,
  )

  const bills = billRows[0]
  const outstanding = outstandingRows[0]
  const visits = visitRows[0]
  const revenueVnd = readMoney(bills?.revenue, 'revenue')
  const paidBills = readCount(bills?.paid_bills)
  const visitCount = readCount(visits?.visits)
  const guests = readCount(visits?.guests)

  const revenueByDate = new Map(billDays.map((row) => [dateOnly(row.business_date), row]))
  const visitsByDate = new Map(visitDays.map((row) => [dateOnly(row.business_date), row]))

  return {
    range,
    totals: {
      revenueVnd,
      subtotalVnd: readMoney(bills?.subtotal, 'subtotal'),
      vatVnd: readMoney(bills?.vat, 'vat'),
      paidBills,
      averageBillVnd: paidBills > 0 ? Math.round(revenueVnd / paidBills) : null,
      visits: visitCount,
      guests,
      guestMix: guestMixTotalsFromRow(visits),
      tableTurns: readCount(turnRows[0]?.turns),
      revenuePerGuestVnd: guests > 0 ? Math.round(revenueVnd / guests) : null,
      outstandingVnd: readMoney(outstanding?.total, 'outstanding'),
      outstandingBills: readCount(outstanding?.bills),
    },
    // Ngày không bán được gì vẫn phải có một cột 0: một biểu đồ bỏ qua ngày
    // trống làm hai ngày cách nhau một tuần trông như hai ngày liền nhau.
    byDate: everyDate(range).map((businessDate) => {
      const bill = revenueByDate.get(businessDate)
      const visit = visitsByDate.get(businessDate)
      return {
        businessDate,
        revenueVnd: readMoney(bill?.revenue, 'revenue'),
        paidBills: readCount(bill?.paid_bills),
        visits: readCount(visit?.visits),
        guests: readCount(visit?.guests),
        guestMix: guestMixTotalsFromRow(visit),
      }
    }),
    bySource: sourceRows.map((row) => {
      const booked = readCount(row.booked)
      const checkedIn = readCount(row.checked_in)
      const cancelled = readCount(row.cancelled)
      // Booking khách tự hủy không nói gì về chất lượng nguồn, nên mẫu số là
      // số booking còn hiệu lực chứ không phải tổng.
      const expected = booked - cancelled
      return {
        code: row.code,
        name: row.name,
        booked,
        checkedIn,
        noShow: readCount(row.no_show),
        cancelled,
        arrivalRate: expected > 0 ? Math.round((checkedIn / expected) * 1000) / 1000 : null,
      }
    }),
  }
}

/* ------------------------------ đối soát cuối ngày ------------------------------ */

export type PaymentMethod = 'CASH' | 'BANK_TRANSFER'

export interface ReconciliationMethodRow {
  method: PaymentMethod
  capturedCount: number
  capturedVnd: number
  /** Tiền khách đưa (chỉ tiền mặt). */
  tenderedVnd: number
  /** Tiền thối lại (chỉ tiền mặt). */
  changeVnd: number
}

export interface ReconciliationCashierRow {
  userId: number
  displayName: string
  method: PaymentMethod
  capturedCount: number
  capturedVnd: number
}

export interface ReconciliationOpenBill {
  billId: number
  billCode: string
  visitId: number
  totalVnd: number
  closedAt: string
}

export interface DailyReconciliation {
  businessDate: BusinessDate
  /** Tiền PHẢI thu: tổng bill `PAID` của ngày. */
  expectedVnd: number
  paidBills: number
  /** Tiền ĐÃ thu: tổng giao dịch `CAPTURED` của ngày. */
  collectedVnd: number
  /**
   * `collected - expected`. Phải bằng 0. Khác 0 nghĩa là có bill `PAID` không
   * có giao dịch, hoặc có giao dịch gắn vào bill của ngày khác — cả hai đều
   * phải tìm ra trước khi đóng ca, nên con số này hiện thẳng trên màn.
   */
  differenceVnd: number
  byMethod: ReconciliationMethodRow[]
  byCashier: ReconciliationCashierRow[]
  /** Giao dịch còn treo: khách đã quét QR nhưng chưa ai xác nhận. */
  pendingCount: number
  pendingVnd: number
  failedCount: number
  cancelledCount: number
  voidedBills: number
  voidedVnd: number
  /** Bill đã chốt nhưng chưa thu, liệt kê ra để có người đi đòi. */
  openBills: ReconciliationOpenBill[]
  outstandingVnd: number
}

interface MethodRow extends RowDataPacket {
  method: string
  captured_count: number | string
  captured: string | number | null
  tendered: string | number | null
  change_given: string | number | null
}

interface PaymentStateRow extends RowDataPacket {
  status: string
  payments: number | string
  amount: string | number | null
}

interface BillStateRow extends RowDataPacket {
  status: string
  bills: number | string
  total: string | number | null
}

interface CashierRow extends RowDataPacket {
  user_id: number | string
  display_name: string
  method: string
  captured_count: number | string
  captured: string | number | null
}

interface OpenBillRow extends RowDataPacket {
  id: number | string
  bill_code: string
  visit_id: number | string
  total_vnd: string | number
  closed_at: Date | string
}

const PAYMENT_METHODS: readonly PaymentMethod[] = ['CASH', 'BANK_TRANSFER']

/** Số bill còn treo liệt kê tối đa; nhiều hơn thế thì vấn đề không phải danh sách. */
const OPEN_BILL_LIMIT = 50

export async function dailyReconciliation(
  actor: AuthenticatedActor,
  businessDate: BusinessDate,
): Promise<DailyReconciliation> {
  const scope = [actor.organizationId, actor.venueId, businessDate]

  const [methodRows] = await databasePool.execute<MethodRow[]>(
    `SELECT p.method, COUNT(*) AS captured_count, SUM(p.amount_vnd) AS captured,
       SUM(IFNULL(p.tendered_amount_vnd, 0)) AS tendered, SUM(p.change_amount_vnd) AS change_given
     FROM bill_payments AS p
     WHERE p.organization_id = ? AND p.venue_id = ? AND p.business_date = ? AND p.status = 'CAPTURED'
     GROUP BY p.method`,
    scope,
  )

  const [paymentStates] = await databasePool.execute<PaymentStateRow[]>(
    `SELECT p.status, COUNT(*) AS payments, SUM(p.amount_vnd) AS amount
     FROM bill_payments AS p
     WHERE p.organization_id = ? AND p.venue_id = ? AND p.business_date = ?
     GROUP BY p.status`,
    scope,
  )

  const [billStates] = await databasePool.execute<BillStateRow[]>(
    `SELECT b.status, COUNT(*) AS bills, SUM(b.total_vnd) AS total
     FROM bills AS b
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date = ?
     GROUP BY b.status`,
    scope,
  )

  const [cashierRows] = await databasePool.execute<CashierRow[]>(
    `SELECT p.collected_by_user_id AS user_id, u.display_name, p.method,
       COUNT(*) AS captured_count, SUM(p.amount_vnd) AS captured
     FROM bill_payments AS p
     JOIN users AS u ON u.id = p.collected_by_user_id
     WHERE p.organization_id = ? AND p.venue_id = ? AND p.business_date = ? AND p.status = 'CAPTURED'
     GROUP BY p.collected_by_user_id, u.display_name, p.method
     ORDER BY captured DESC, user_id`,
    scope,
  )

  const [openBillRows] = await databasePool.execute<OpenBillRow[]>(
    `SELECT b.id, b.bill_code, b.visit_id, b.total_vnd, b.closed_at
     FROM bills AS b
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date = ?
       AND b.status = 'AWAITING_PAYMENT'
     ORDER BY b.closed_at, b.id
     LIMIT ${OPEN_BILL_LIMIT}`,
    scope,
  )

  const billState = (status: string) => billStates.find((row) => row.status === status)
  const paymentState = (status: string) => paymentStates.find((row) => row.status === status)

  const expectedVnd = readMoney(billState('PAID')?.total, 'expected')
  const byMethod = PAYMENT_METHODS.map((method) => {
    const row = methodRows.find((candidate) => candidate.method === method)
    return {
      method,
      capturedCount: readCount(row?.captured_count),
      capturedVnd: readMoney(row?.captured, `captured.${method}`),
      tenderedVnd: readMoney(row?.tendered, `tendered.${method}`),
      changeVnd: readMoney(row?.change_given, `change.${method}`),
    }
  })
  const collectedVnd = byMethod.reduce((sum, row) => sum + row.capturedVnd, 0)

  return {
    businessDate,
    expectedVnd,
    paidBills: readCount(billState('PAID')?.bills),
    collectedVnd,
    differenceVnd: collectedVnd - expectedVnd,
    byMethod,
    byCashier: cashierRows
      .filter((row): row is CashierRow & { method: PaymentMethod } =>
        PAYMENT_METHODS.includes(row.method as PaymentMethod))
      .map((row) => ({
        userId: Number(row.user_id),
        displayName: row.display_name,
        method: row.method,
        capturedCount: readCount(row.captured_count),
        capturedVnd: readMoney(row.captured, 'cashier'),
      })),
    pendingCount: readCount(paymentState('PENDING')?.payments),
    pendingVnd: readMoney(paymentState('PENDING')?.amount, 'pending'),
    failedCount: readCount(paymentState('FAILED')?.payments),
    cancelledCount: readCount(paymentState('CANCELLED')?.payments),
    voidedBills: readCount(billState('VOIDED')?.bills),
    voidedVnd: readMoney(billState('VOIDED')?.total, 'voided'),
    openBills: openBillRows.map((row) => ({
      billId: Number(row.id),
      billCode: row.bill_code,
      visitId: Number(row.visit_id),
      totalVnd: readMoney(row.total_vnd, 'openBill'),
      closedAt: isoDateTime(row.closed_at),
    })),
    outstandingVnd: readMoney(billState('AWAITING_PAYMENT')?.total, 'outstanding'),
  }
}
