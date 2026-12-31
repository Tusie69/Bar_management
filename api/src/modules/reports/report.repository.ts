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
 *    cộng bất kỳ cái nào trong ba cái đó vào doanh thu là báo lãi khống. Bill đã
 *    thu mà có hoàn tiền từng món thì trừ phần hoàn, ở ngày của bill (`netBillSql`).
 * 2. LƯỢT GHÉ BỎ `ENTRY_ERROR`. Lễ tân đã khai đó là lượt không tồn tại.
 * 3. TIỀN LÀ SỐ NGUYÊN ĐỒNG. `bigNumberStrings: true` nên BIGINT về dạng
 *    chuỗi; đọc qua `readMoney` để một con số quá lớn thành lỗi 500 thay vì
 *    một tổng đã bị làm tròn âm thầm.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { loadNightSources, type NightSource } from '../ipos/night-source.js'
import type { VenueScope } from '../venues/venue-config.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { listCashShifts, type CashShiftView } from '../bills/cash-drawer.repository.js'
import { buildBillTotals } from '../bills/bill-total.js'
import { readRefunds, type BillRefundItemView } from '../bills/refund-history.js'
import { billedQuantitySql, netBillSql, netCapturedSql } from '../bills/refund-sql.js'
import { tableCodesSql } from './report-sql.js'
import { socialLabelSql, socialVisitSql } from '../tables/social-table.js'
import { leaderOrdersEnabled } from '../orders/leader-orders.settings.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { businessDayEndInstant } from '../visits/business-day.worker.js'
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
  /** Doanh thu đã thu: tổng `bills.total_vnd` của bill `PAID`, trừ tiền hoàn từng món. */
  revenueVnd: number
  subtotalVnd: number
  vatVnd: number
  paidBills: number
  /** Doanh thu / số bill đã thu, kể cả bill đã hoàn hết. `null` khi chưa có bill nào. */
  averageBillVnd: number | null
  visits: number
  guests: number
  /** Khách theo tệp; sáu số cộng lại bằng `guests`. */
  guestMix: GuestMixTotals
  /** Số cặp (lượt ghé, bàn) khác nhau — một đoàn đổi bàn tính hai lượt bàn; nhóm khu Social không tính. */
  tableTurns: number
  /** Doanh thu / khách của `spendBasis`. `null` khi chưa có khách nào. */
  revenuePerGuestVnd: number | null
  /** Hai vế của chi tiêu mỗi khách. Đêm lấy số iPOS chỉ vào đây khi có cả doanh thu lẫn khách, vì iPOS không ghi số khách. */
  spendBasis: { revenueVnd: number; guests: number }
  /** Phần của iPOS trong doanh thu ở trên, và những gì bị thiếu hoặc bỏ ra. */
  ipos: {
    bills: number
    revenueVnd: number
    /** Đêm đã qua mà chưa có file iPOS. */
    missingNights: number
    /** Đêm đang chạy hoặc vừa xong, chưa tới giờ nhập được file. */
    pendingNights: number
    /** Bill app đã thu ở những đêm lấy số iPOS: không tính vào doanh thu. */
    ignoredAppBills: number
  }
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
  source: NightSource
  /** Đêm đã qua mà chưa có file iPOS: doanh thu 0 ở đây là chưa biết, không phải không bán được. */
  gap: boolean
  ignoredAppBills: number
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
  subtotal: string | number | null
  vat: string | number | null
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

/** `today` là ngày kinh doanh đang chạy, chỉ để biết đêm nào thiếu file iPOS; bỏ trống thì tính theo đồng hồ của app. */
export async function businessReport(actor: AuthenticatedActor, range: ReportRange, today?: string): Promise<BusinessReport> {
  const scope = [actor.organizationId, actor.venueId, range.from, range.to]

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
    `SELECT b.business_date, SUM(${netBillSql('b')}) AS revenue, SUM(${netBillSql('b', 'subtotal_vnd')}) AS subtotal,
       SUM(${netBillSql('b', 'vat_vnd')}) AS vat, COUNT(*) AS paid_bills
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

  const outstanding = outstandingRows[0]
  const visits = visitRows[0]
  const visitCount = readCount(visits?.visits)
  const guests = readCount(visits?.guests)

  const revenueByDate = new Map(billDays.map((row) => [dateOnly(row.business_date), row]))
  const visitsByDate = new Map(visitDays.map((row) => [dateOnly(row.business_date), row]))
  const sources = await loadNightSources(actor, range, today)

  // Ngày không bán được gì vẫn phải có một cột 0: một biểu đồ bỏ qua ngày trống làm hai ngày cách nhau một tuần trông như liền nhau.
  const nights = everyDate(range).map((businessDate) => {
    const bill = revenueByDate.get(businessDate)
    const visit = visitsByDate.get(businessDate)
    const source = sources.of(businessDate)
    const ipos = sources.money(businessDate)
    const appBills = readCount(bill?.paid_bills)
    const money = source === 'APP'
      ? {
          revenueVnd: readMoney(bill?.revenue, 'revenue'), subtotalVnd: readMoney(bill?.subtotal, 'subtotal'),
          vatVnd: readMoney(bill?.vat, 'vat'), paidBills: appBills,
        }
      : {
          revenueVnd: ipos?.totalVnd ?? 0, subtotalVnd: ipos ? ipos.totalVnd - ipos.vatVnd : 0, vatVnd: ipos?.vatVnd ?? 0,
          paidBills: ipos?.bills ?? 0,
        }
    const point: ReportDayPoint = {
      businessDate, revenueVnd: money.revenueVnd, paidBills: money.paidBills, visits: readCount(visit?.visits),
      guests: readCount(visit?.guests), guestMix: guestMixTotalsFromRow(visit), source, gap: sources.isGap(businessDate),
      ignoredAppBills: source === 'APP' ? 0 : appBills,
    }
    return { point, subtotalVnd: money.subtotalVnd, vatVnd: money.vatVnd }
  })
  const byDate = nights.map(({ point }) => point)
  const add = (values: number[]) => readMoney(values.reduce((total, value) => total + value, 0), 'total')
  const revenueVnd = add(byDate.map((day) => day.revenueVnd))
  const paidBills = add(byDate.map((day) => day.paidBills))
  const iposDays = byDate.filter((day) => day.source === 'IPOS')
  const spendDays = byDate.filter((day) => day.source === 'APP' || (day.revenueVnd > 0 && day.guests > 0))
  const spendBasis = { revenueVnd: add(spendDays.map((day) => day.revenueVnd)), guests: add(spendDays.map((day) => day.guests)) }

  return {
    range,
    totals: {
      revenueVnd,
      subtotalVnd: add(nights.map((night) => night.subtotalVnd)),
      vatVnd: add(nights.map((night) => night.vatVnd)),
      paidBills,
      averageBillVnd: paidBills > 0 ? Math.round(revenueVnd / paidBills) : null,
      visits: visitCount,
      guests,
      guestMix: guestMixTotalsFromRow(visits),
      tableTurns: readCount(turnRows[0]?.turns),
      revenuePerGuestVnd: spendBasis.guests > 0 ? Math.round(spendBasis.revenueVnd / spendBasis.guests) : null,
      spendBasis,
      ipos: {
        bills: add(iposDays.map((day) => day.paidBills)), revenueVnd: add(iposDays.map((day) => day.revenueVnd)),
        missingNights: byDate.filter((day) => day.gap).length,
        pendingNights: byDate.filter((day) => sources.isPending(day.businessDate)).length,
        ignoredAppBills: add(byDate.map((day) => day.ignoredAppBills)),
      },
      outstandingVnd: readMoney(outstanding?.total, 'outstanding'),
      outstandingBills: readCount(outstanding?.bills),
    },
    byDate,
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

export type PaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CARD' | 'CREDIT'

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
  tableCodes: string[]
  /** Tên nhóm khu Social; `null` với bàn thường. */
  socialLabel: string | null
  /** Lượt khách đã đóng: không còn thấy trên sơ đồ bàn, chỉ còn tìm được ở đây. */
  visitClosed: boolean
}

/**
 * Vì sao một bill lệch:
 * - `MISSING_PAYMENT`: ghi đã thu nhưng không có giao dịch nào.
 * - `BILL_NOT_PAID`: có giao dịch đã thu nhưng bill không ở trạng thái đã thu.
 * - `DATE_MISMATCH`: đủ tiền nhưng giao dịch ghi ở ngày kinh doanh khác ngày của bill.
 * - `AMOUNT_MISMATCH`: số tiền giao dịch khác số tiền trên bill.
 */
export type ReconciliationMismatchReason = 'MISSING_PAYMENT' | 'BILL_NOT_PAID' | 'DATE_MISMATCH' | 'AMOUNT_MISMATCH'

export interface ReconciliationMismatch {
  billId: number
  billCode: string
  visitId: number
  billBusinessDate: BusinessDate
  billStatus: string
  reason: ReconciliationMismatchReason
  /** Phần bill này góp vào `expectedVnd` / `collectedVnd` của NGÀY ĐANG XEM. */
  expectedVnd: number
  collectedVnd: number
  /** Cộng cột này của mọi dòng ra đúng `differenceVnd` của ngày. */
  differenceVnd: number
}

/** Lượt khách còn món chưa lên bill nào. */
export interface ReconciliationUnbilledVisit {
  visitId: number
  tableCodes: string[]
  socialLabel: string | null
  itemCount: number
  subtotalVnd: number
  /** Ước tính theo VAT hiện tại; số thật chỉ có khi xuất bill. */
  estimatedTotalVnd: number
  visitClosed: boolean
}

/** Khoản chưa thu của một ca trước. Chỉ để đi đòi, KHÔNG cộng vào tổng của ngày đang xem. */
export interface ReconciliationEarlierOpen {
  businessDate: BusinessDate
  billCount: number
  billVnd: number
  unbilledVisitCount: number
  unbilledVnd: number
}

/** Giao dịch vào két ở ca khác với ca ghi doanh thu. */
export interface ReconciliationCrossShift {
  count: number
  amountVnd: number
  cashVnd: number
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
  /** Số bill chưa thu thật; `openBills` chỉ liệt kê tối đa 50. */
  openBillCount: number
  outstandingVnd: number
  /** Từng bill lệch. Tổng có thể bằng 0 trong khi hai bill lệch ngược chiều bù nhau. */
  mismatches: ReconciliationMismatch[]
  mismatchCount: number
  unbilledVisits: ReconciliationUnbilledVisit[]
  unbilledVnd: number
  /** Toàn bộ tiền ca này phải thu: đã thu + bill chưa thu + món chưa lên bill (ước tính). */
  receivableVnd: number
  earlierOpen: ReconciliationEarlierOpen[]
  /** Tiền của ca này nhưng thu sau giờ cắt ca. */
  lateCaptured: ReconciliationCrossShift
  /** Tiền thu trong giờ của ca này nhưng thuộc doanh thu ca trước. */
  collectedForEarlierShifts: ReconciliationCrossShift
  voids: ReconciliationVoids
  /** Đợt 4: các lần hoàn tiền từng món. Mọi số "đã thu" ở trên đã trừ chúng, ở ngày của bill. */
  refunds: ReconciliationRefunds
  /** Khách trả nợ cũ trong ca này: tiền thật thu được, nhưng không phải doanh thu của ca. */
  debtRepayments: { method: string; count: number; amountVnd: number }[]
  /** Các lần mở két của ca này; rỗng khi quán không dùng két. */
  cashShifts: CashShiftView[]
  /** Đợt 4: đơn leader tự lên và gửi thẳng. Vắng khi quán không bật leader duyệt đơn và ngày đó không có đơn nào. */
  selfApproved?: ReconciliationSelfApproved[]
}

export interface ReconciliationSelfApproved {
  orderId: number
  visitId: number
  approvedBy: string
  submittedAt: string
  tableCodes: string[]
  socialLabel: string | null
  /** Tiền món còn trong bill, chưa gồm VAT. */
  amountVnd: number
  /** `quantity` là số đã gọi, gồm cả phần đã trả. */
  lines: { itemName: string; variantDisplayName: string; quantity: number; cancelledQuantity: number }[]
}

export interface ReconciliationRefunds {
  /** Hoàn trên bill của ca này, và hoàn trong ca này trên bill ca trước. */
  items: {
    refundId: number
    billId: number
    billCode: string
    billBusinessDate: BusinessDate
    /** Ca trả tiền lại cho khách. */
    refundBusinessDate: BusinessDate
    tableLabel: string
    paymentMethod: string
    refundMethod: string
    amountVnd: number
    reason: string
    refundedBy: string
    refundedAt: string
    items: BillRefundItemView[]
  }[]
  /** Cùng cách tính với `ReconciliationVoids.cashEffectVnd`. */
  cashEffectVnd: number
}

export interface ReconciliationVoids {
  /** Bill của ca này đã bị huỷ, và bill ca trước bị huỷ trong ca này. Không khoản nào còn nằm trong "đã thu". */
  items: {
    billId: number
    billCode: string
    billBusinessDate: BusinessDate
    /** Ca trả tiền lại cho khách. */
    refundBusinessDate: BusinessDate
    tableLabel: string
    paymentMethod: string
    refundMethod: string
    amountVnd: number
    reason: string
    voidedBy: string
    voidedAt: string
  }[]
  /**
   * Phần tiền mặt của ca này không thấy ở dòng tiền mặt "đã thu": cộng tiền mặt từng thu của bill đã huỷ, trừ tiền mặt đã
   * trả lại khách trong ca. Thu và hoàn cùng bằng tiền mặt trong một ca thì bằng 0.
   */
  cashEffectVnd: number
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
  table_codes: string | null
  social_label: string | null
  ended_at: Date | string | null
}

interface MismatchRow extends RowDataPacket {
  id: number | string
  bill_code: string
  visit_id: number | string
  business_date: Date | string
  status: string
  total_vnd: string | number
  day_captured: string | number | null
  all_captured: string | number | null
}

interface UnbilledRow extends RowDataPacket {
  visit_id: number | string
  business_date: Date | string
  items: string | number
  subtotal: string | number
  table_codes: string | null
  social_label: string | null
  ended_at: Date | string | null
}

interface EarlierBillRow extends RowDataPacket {
  business_date: Date | string
  bills: number | string
  total: string | number
}

interface CrossShiftRow extends RowDataPacket {
  payments: number | string
  amount: string | number | null
  cash: string | number | null
}

const PAYMENT_METHODS: readonly PaymentMethod[] = ['CASH', 'BANK_TRANSFER', 'CARD', 'CREDIT']
/** Luôn có dòng dù bằng 0; cách trả khác chỉ hiện khi ca đó có phát sinh. */
const ALWAYS_LISTED: readonly PaymentMethod[] = ['CASH', 'BANK_TRANSFER']

/** Số bill còn treo liệt kê tối đa; nhiều hơn thế thì vấn đề không phải danh sách. */
const OPEN_BILL_LIMIT = 50

/** Phần của dòng món `l` chưa nằm trên bill nào còn hiệu lực. Cùng luật với `readBillableOrderLines` của bill. */
const unbilledQuantity = `(CAST(l.net_quantity AS SIGNED) - (SELECT IFNULL(SUM(${billedQuantitySql('s')}), 0) FROM bill_line_sources AS s
  JOIN bills AS sb ON sb.venue_id = s.venue_id AND sb.id = s.bill_id AND sb.status <> 'VOIDED'
  WHERE s.venue_id = l.venue_id AND s.order_line_id = l.id))`

/**
 * Mọi câu đọc chung một ảnh chụp dữ liệu. Đọc rời từng câu thì một bill được thu giữa hai câu sẽ hiện thành tiền lệch
 * hoặc biến mất khỏi cả hai phía, và người đối soát đi tìm một lỗi không có thật.
 */
export async function dailyReconciliation(
  actor: VenueScope,
  businessDate: BusinessDate,
): Promise<DailyReconciliation> {
  const connection = await databasePool.getConnection()
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    await connection.query('START TRANSACTION READ ONLY')
    const result = await readReconciliation(connection, actor, businessDate)
    await connection.commit()
    return result
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

function mismatchReason(status: string, totalVnd: number, allCapturedVnd: number): ReconciliationMismatchReason {
  if (allCapturedVnd === 0) return 'MISSING_PAYMENT'
  if (status !== 'PAID') return 'BILL_NOT_PAID'
  return allCapturedVnd === totalVnd ? 'DATE_MISMATCH' : 'AMOUNT_MISMATCH'
}

function crossShift(row: CrossShiftRow | undefined, field: string): ReconciliationCrossShift {
  return {
    count: readCount(row?.payments),
    amountVnd: readMoney(row?.amount, field),
    cashVnd: readMoney(row?.cash, `${field}.cash`),
  }
}

function splitCodes(value: string | null): string[] {
  return value ? value.split(',') : []
}

async function readReconciliation(
  connection: PoolConnection,
  actor: VenueScope,
  businessDate: BusinessDate,
): Promise<DailyReconciliation> {
  const scope = [actor.organizationId, actor.venueId, businessDate]

  const [methodRows] = await connection.execute<MethodRow[]>(
    `SELECT p.method, COUNT(*) AS captured_count, SUM(${netCapturedSql('p')}) AS captured,
       SUM(IFNULL(p.tendered_amount_vnd, 0)) AS tendered, SUM(p.change_amount_vnd) AS change_given
     FROM bill_payments AS p
     WHERE p.organization_id = ? AND p.venue_id = ? AND p.business_date = ? AND p.status = 'CAPTURED'
     GROUP BY p.method`,
    scope,
  )

  const [paymentStates] = await connection.execute<PaymentStateRow[]>(
    `SELECT p.status, COUNT(*) AS payments, SUM(p.amount_vnd) AS amount
     FROM bill_payments AS p
     WHERE p.organization_id = ? AND p.venue_id = ? AND p.business_date = ?
     GROUP BY p.status`,
    scope,
  )

  const [billStates] = await connection.execute<BillStateRow[]>(
    `SELECT b.status, COUNT(*) AS bills, SUM(${netBillSql('b')}) AS total
     FROM bills AS b
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date = ?
     GROUP BY b.status`,
    scope,
  )

  const [cashierRows] = await connection.execute<CashierRow[]>(
    `SELECT p.collected_by_user_id AS user_id, u.display_name, p.method,
       COUNT(*) AS captured_count, SUM(${netCapturedSql('p')}) AS captured
     FROM bill_payments AS p
     JOIN users AS u ON u.id = p.collected_by_user_id
     WHERE p.organization_id = ? AND p.venue_id = ? AND p.business_date = ? AND p.status = 'CAPTURED'
     GROUP BY p.collected_by_user_id, u.display_name, p.method
     ORDER BY captured DESC, user_id`,
    scope,
  )

  const [openBillRows] = await connection.execute<OpenBillRow[]>(
    `SELECT b.id, b.bill_code, b.visit_id, b.total_vnd, b.closed_at, ${socialLabelSql('v.venue_id', 'v.id')} AS social_label, v.ended_at,
       ${tableCodesSql('v')} AS table_codes
     FROM bills AS b
     JOIN visits AS v ON v.venue_id = b.venue_id AND v.id = b.visit_id
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date = ?
       AND b.status = 'AWAITING_PAYMENT'
     ORDER BY b.closed_at, b.id
     LIMIT ${OPEN_BILL_LIMIT}`,
    scope,
  )

  // So số gốc với số gốc: hoàn tiền từng món trừ cùng một số ở cả bill lẫn lần thu nên không làm lệch.
  // Ứng viên lệch: bill của ngày này, và bill ngày khác có giao dịch ghi vào ngày này.
  const [mismatchRows] = await connection.execute<MismatchRow[]>(
    `SELECT b.id, b.bill_code, b.visit_id, b.business_date, b.status, b.total_vnd,
       SUM(IF(p.business_date = ?, p.amount_vnd, 0)) AS day_captured, SUM(p.amount_vnd) AS all_captured
     FROM bills AS b
     JOIN (SELECT id FROM bills WHERE organization_id = ? AND venue_id = ? AND business_date = ?
           UNION SELECT bill_id FROM bill_payments
           WHERE organization_id = ? AND venue_id = ? AND business_date = ? AND status = 'CAPTURED') AS c ON c.id = b.id
     LEFT JOIN bill_payments AS p ON p.venue_id = b.venue_id AND p.bill_id = b.id AND p.status = 'CAPTURED'
     WHERE b.organization_id = ? AND b.venue_id = ?
     GROUP BY b.id
     HAVING IFNULL(day_captured, 0) <> IF(b.status = 'PAID' AND b.business_date = ?, b.total_vnd, 0)
     ORDER BY b.id`,
    [businessDate, ...scope, ...scope, actor.organizationId, actor.venueId, businessDate],
  )

  const [unbilledRows] = await connection.execute<UnbilledRow[]>(
    `SELECT u.visit_id, u.business_date, u.items, u.subtotal, ${socialLabelSql('v.venue_id', 'v.id')} AS social_label, v.ended_at,
       IF(u.business_date = ?, ${tableCodesSql('v')}, NULL) AS table_codes
     FROM (
       SELECT x.venue_id, x.visit_id, x.business_date, SUM(x.quantity) AS items, SUM(x.quantity * x.unit_price_vnd) AS subtotal
       FROM (
         SELECT o.venue_id, o.visit_id, o.business_date, l.unit_price_vnd, ${unbilledQuantity} AS quantity
         FROM sales_orders AS o
         JOIN sales_order_lines AS l ON l.venue_id = o.venue_id AND l.order_id = o.id AND l.net_quantity > 0
         WHERE o.organization_id = ? AND o.venue_id = ? AND o.business_date <= ?
       ) AS x
       WHERE x.quantity > 0
       GROUP BY x.venue_id, x.visit_id, x.business_date
     ) AS u
     JOIN visits AS v ON v.venue_id = u.venue_id AND v.id = u.visit_id
     ORDER BY u.visit_id`,
    [businessDate, ...scope],
  )

  const [earlierBillRows] = await connection.execute<EarlierBillRow[]>(
    `SELECT b.business_date, COUNT(*) AS bills, SUM(b.total_vnd) AS total
     FROM bills AS b
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date < ? AND b.status = 'AWAITING_PAYMENT'
     GROUP BY b.business_date`,
    scope,
  )

  const [venueRows] = await connection.execute<(RowDataPacket & { vat_rate_basis_points: number | string })[]>(
    'SELECT vat_rate_basis_points FROM venues WHERE organization_id = ? AND id = ?',
    [actor.organizationId, actor.venueId],
  )
  const vatRate = Number(venueRows[0]?.vat_rate_basis_points ?? 0)

  // Ca của ngày D chạy từ giờ cắt ca sáng D tới giờ cắt ca sáng D+1.
  const shift = await getVenueShift(actor, connection)
  const previousDate = new Date(Date.parse(`${businessDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  const shiftStart = businessDayEndInstant(previousDate, shift.timeZone, shift.cutoffLocal)
  const shiftEnd = businessDayEndInstant(businessDate, shift.timeZone, shift.cutoffLocal)
  const crossShiftSelect = `SELECT COUNT(*) AS payments, SUM(p.amount_vnd) AS amount,
      SUM(IF(p.method = 'CASH', p.amount_vnd, 0)) AS cash
    FROM bill_payments AS p
    WHERE p.organization_id = ? AND p.venue_id = ? AND p.status = 'CAPTURED'`
  const [lateRows] = await connection.execute<CrossShiftRow[]>(
    `${crossShiftSelect} AND p.business_date = ? AND p.confirmed_at >= ?`,
    [...scope, shiftEnd],
  )
  const [forEarlierRows] = await connection.execute<CrossShiftRow[]>(
    `${crossShiftSelect} AND p.business_date < ? AND p.confirmed_at >= ? AND p.confirmed_at < ?`,
    [...scope, shiftStart, shiftEnd],
  )

  const voids = await readVoids(connection, scope)
  const refunds = await readItemRefunds(connection, actor, businessDate)
  const cashShifts = await listCashShifts(actor, businessDate, connection)
  const selfApproved = await readSelfApproved(connection, scope)
  const showsSelfApproved = selfApproved.length > 0 || await leaderOrdersEnabled(actor, connection)
  const [repaymentRows] = await connection.execute<(RowDataPacket & {
    method: string
    payments: number | string
    amount: number | string
  })[]>(
    `SELECT method, COUNT(*) AS payments, SUM(amount_vnd) AS amount FROM customer_debt_payments
      WHERE organization_id = ? AND venue_id = ? AND business_date = ? AND voided_at IS NULL
      GROUP BY method ORDER BY method`,
    scope,
  )

  const billState = (status: string) => billStates.find((row) => row.status === status)
  const paymentState = (status: string) => paymentStates.find((row) => row.status === status)

  const expectedVnd = readMoney(billState('PAID')?.total, 'expected')
  const byMethod = PAYMENT_METHODS.filter((method) =>
    ALWAYS_LISTED.includes(method) || methodRows.some((row) => row.method === method)).map((method) => {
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

  const outstandingVnd = readMoney(billState('AWAITING_PAYMENT')?.total, 'outstanding')

  const mismatches = mismatchRows.map((row) => {
    const totalVnd = readMoney(row.total_vnd, 'mismatch.total')
    const billBusinessDate = dateOnly(row.business_date)
    const billExpectedVnd = row.status === 'PAID' && billBusinessDate === businessDate ? totalVnd : 0
    const billCollectedVnd = readMoney(row.day_captured, 'mismatch.captured')
    return {
      billId: Number(row.id),
      billCode: row.bill_code,
      visitId: Number(row.visit_id),
      billBusinessDate,
      billStatus: row.status,
      reason: mismatchReason(row.status, totalVnd, readMoney(row.all_captured, 'mismatch.all')),
      expectedVnd: billExpectedVnd,
      collectedVnd: billCollectedVnd,
      differenceVnd: billCollectedVnd - billExpectedVnd,
    }
  })

  const unbilledVisits: ReconciliationUnbilledVisit[] = []
  const earlier = new Map<BusinessDate, ReconciliationEarlierOpen>()
  const earlierOf = (date: BusinessDate): ReconciliationEarlierOpen => {
    const entry = earlier.get(date) ?? { businessDate: date, billCount: 0, billVnd: 0, unbilledVisitCount: 0, unbilledVnd: 0 }
    earlier.set(date, entry)
    return entry
  }
  for (const row of earlierBillRows) {
    const entry = earlierOf(dateOnly(row.business_date))
    entry.billCount = readCount(row.bills)
    entry.billVnd = readMoney(row.total, 'earlier.bills')
  }
  for (const row of unbilledRows) {
    const subtotalVnd = readMoney(row.subtotal, 'unbilled')
    const itemCount = readCount(row.items)
    // Đi qua đúng công thức của bill thật để số ước tính không lệch với bill sẽ xuất.
    const estimatedTotalVnd = buildBillTotals([{ quantity: 1, unitPriceVnd: subtotalVnd, amountVnd: subtotalVnd }], vatRate).totalVnd
    const date = dateOnly(row.business_date)
    if (date === businessDate) {
      unbilledVisits.push({
        visitId: Number(row.visit_id),
        tableCodes: splitCodes(row.table_codes),
        socialLabel: row.social_label,
        itemCount,
        subtotalVnd,
        estimatedTotalVnd,
        visitClosed: row.ended_at !== null,
      })
    } else {
      const entry = earlierOf(date)
      entry.unbilledVisitCount += 1
      entry.unbilledVnd += estimatedTotalVnd
    }
  }
  const unbilledVnd = unbilledVisits.reduce((sum, visit) => sum + visit.estimatedTotalVnd, 0)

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
      tableCodes: splitCodes(row.table_codes),
      socialLabel: row.social_label,
      visitClosed: row.ended_at !== null,
    })),
    openBillCount: readCount(billState('AWAITING_PAYMENT')?.bills),
    outstandingVnd,
    mismatches,
    mismatchCount: mismatches.length,
    unbilledVisits,
    unbilledVnd,
    receivableVnd: expectedVnd + outstandingVnd + unbilledVnd,
    earlierOpen: [...earlier.values()].sort((a, b) => b.businessDate.localeCompare(a.businessDate)),
    lateCaptured: crossShift(lateRows[0], 'late'),
    collectedForEarlierShifts: crossShift(forEarlierRows[0], 'forEarlier'),
    voids,
    refunds,
    debtRepayments: repaymentRows.map((row) => ({
      method: row.method, count: readCount(row.payments), amountVnd: readMoney(row.amount, 'debtRepayments'),
    })),
    cashShifts,
    ...(showsSelfApproved ? { selfApproved } : {}),
  }
}

async function readSelfApproved(connection: PoolConnection, scope: (string | number)[]): Promise<ReconciliationSelfApproved[]> {
  const [rows] = await connection.execute<(RowDataPacket & {
    order_id: number | string
    visit_id: number | string
    display_name: string
    submitted_at: Date | string
    table_codes: string | null
    social_label: string | null
    item_name: string
    variant_display_name: string
    unit_price_vnd: number | string
    quantity: number | string
    net_quantity: number | string
  })[]>(
    `SELECT o.id AS order_id, o.visit_id, u.display_name, o.submitted_at, ${tableCodesSql('v')} AS table_codes,
            ${socialLabelSql('v.venue_id', 'v.id')} AS social_label,
            l.item_name, l.variant_display_name, l.unit_price_vnd, l.quantity, l.net_quantity
       FROM sales_orders AS o
       JOIN visits AS v ON v.venue_id = o.venue_id AND v.id = o.visit_id
       JOIN users AS u ON u.id = o.approved_by_user_id
       JOIN sales_order_lines AS l ON l.venue_id = o.venue_id AND l.order_id = o.id
      WHERE o.organization_id = ? AND o.venue_id = ? AND o.business_date = ? AND o.approval_kind = 'SELF'
      ORDER BY o.submitted_at, o.id, l.line_no`,
    scope,
  )
  const orders = new Map<number, ReconciliationSelfApproved>()
  for (const row of rows) {
    const orderId = Number(row.order_id)
    const order = orders.get(orderId) ?? {
      orderId,
      visitId: Number(row.visit_id),
      approvedBy: row.display_name,
      submittedAt: isoDateTime(row.submitted_at),
      tableCodes: splitCodes(row.table_codes),
      socialLabel: row.social_label,
      amountVnd: 0,
      lines: [],
    }
    orders.set(orderId, order)
    const quantity = readCount(row.quantity)
    const netQuantity = readCount(row.net_quantity)
    order.amountVnd += netQuantity * readMoney(row.unit_price_vnd, 'selfApproved')
    order.lines.push({
      itemName: row.item_name,
      variantDisplayName: row.variant_display_name,
      quantity,
      cancelledQuantity: quantity - netQuantity,
    })
  }
  return [...orders.values()]
}

async function readVoids(connection: PoolConnection, scope: (string | number)[]): Promise<ReconciliationVoids> {
  const businessDate = scope[2] as BusinessDate
  const [rows] = await connection.execute<(RowDataPacket & {
    bill_id: number | string
    bill_code: string
    bill_date: Date | string
    refund_date: Date | string
    paid_date: Date | string
    table_label: string
    method: string
    refund_method: string
    refund_amount_vnd: number | string
    reason: string
    display_name: string
    voided_at: Date | string
  })[]>(
    `SELECT vo.bill_id, b.bill_code, b.business_date AS bill_date, vo.business_date AS refund_date,
            p.business_date AS paid_date, vo.table_label, p.method, vo.refund_method, vo.refund_amount_vnd, vo.reason,
            u.display_name, vo.voided_at
       FROM bill_voids AS vo
       JOIN bills AS b ON b.venue_id = vo.venue_id AND b.id = vo.bill_id
       JOIN bill_payments AS p ON p.venue_id = vo.venue_id AND p.id = vo.payment_id
       JOIN users AS u ON u.id = vo.voided_by_user_id
      WHERE vo.organization_id = ? AND vo.venue_id = ? AND (vo.business_date = ? OR b.business_date = ?)
      ORDER BY vo.id`,
    [...scope, businessDate],
  )
  let cashEffectVnd = 0
  const items = rows.map((row) => {
    const amountVnd = readMoney(row.refund_amount_vnd, 'void')
    if (row.method === 'CASH' && dateOnly(row.paid_date) === businessDate) cashEffectVnd += amountVnd
    if (row.refund_method === 'CASH' && dateOnly(row.refund_date) === businessDate) cashEffectVnd -= amountVnd
    return {
      billId: Number(row.bill_id),
      billCode: row.bill_code,
      billBusinessDate: dateOnly(row.bill_date),
      refundBusinessDate: dateOnly(row.refund_date),
      tableLabel: row.table_label,
      paymentMethod: row.method,
      refundMethod: row.refund_method,
      amountVnd,
      reason: row.reason,
      voidedBy: row.display_name,
      voidedAt: isoDateTime(row.voided_at),
    }
  })
  return { items, cashEffectVnd }
}

async function readItemRefunds(
  connection: PoolConnection, scope: VenueScope, businessDate: BusinessDate,
): Promise<ReconciliationRefunds> {
  const [rows] = await connection.execute<(RowDataPacket & {
    id: number | string
    bill_id: number | string
    bill_date: Date | string
    paid_date: Date | string
    method: string
    table_label: string | null
  })[]>(
    `SELECT r.id, r.bill_id, b.business_date AS bill_date, p.business_date AS paid_date, p.method,
            IF(${socialVisitSql('v')}, CONCAT('Khách đứng ', v.social_no), ${tableCodesSql('v')}) AS table_label
       FROM bill_refunds AS r
       JOIN bills AS b ON b.venue_id = r.venue_id AND b.id = r.bill_id
       JOIN bill_payments AS p ON p.venue_id = r.venue_id AND p.id = r.payment_id
       JOIN visits AS v ON v.venue_id = b.venue_id AND v.id = b.visit_id
      WHERE r.organization_id = ? AND r.venue_id = ? AND (r.business_date = ? OR b.business_date = ?)
      ORDER BY r.id`,
    [scope.organizationId, scope.venueId, businessDate, businessDate],
  )
  const byBill = await readRefunds(connection, scope, [...new Set(rows.map((row) => Number(row.bill_id)))])
  let cashEffectVnd = 0
  const items = rows.map((row) => {
    const refund = byBill.get(Number(row.bill_id))!.find((entry) => entry.id === Number(row.id))!
    if (row.method === 'CASH' && dateOnly(row.paid_date) === businessDate) cashEffectVnd += refund.amountVnd
    if (refund.method === 'CASH' && refund.businessDate === businessDate) cashEffectVnd -= refund.amountVnd
    return {
      refundId: refund.id, billId: refund.billId, billCode: refund.billCode, billBusinessDate: dateOnly(row.bill_date),
      refundBusinessDate: refund.businessDate, tableLabel: row.table_label ?? '—', paymentMethod: row.method,
      refundMethod: refund.method, amountVnd: refund.amountVnd, reason: refund.reason, refundedBy: refund.refundedBy,
      refundedAt: refund.refundedAt, items: refund.items,
    }
  })
  return { items, cashEffectVnd }
}
