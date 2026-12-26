/**
 * Số của một ca cho tin Zalo. Chỉ đọc, chỉ ra số tổng: không tên khách, không SĐT, không mã bill.
 *
 * Tiền lấy từ `dailyReconciliation`, khách lấy từ `loadDailyRows`, nên tin luôn cùng số với trang Đối soát và Google Sheet.
 */
import { dailyReconciliation, type PaymentMethod } from '../reports/report.repository.js'
import { loadDailyRows } from '../sheet-report/daily-rows.js'
import type { VenueScope } from '../venues/venue-config.js'
import { readVenueFeatures } from '../venues/venue-features.js'

interface CountAndAmount { count: number; amountVnd: number }

export interface ShiftReport {
  businessDate: string
  revenueVnd: number
  bills: number
  methods: { method: PaymentMethod; amountVnd: number }[]
  /** Khách trả nợ cũ trong ca: tiền thật thu được, không phải doanh thu của ca. */
  debtRepaidVnd: number
  /** `null` khi ca này không mở két, khác với "mở két mà không chi gì". */
  drawerExpenseVnd: number | null
  guests: number
  localGuests: number | null
  foreignGuests: number | null
  unclassifiedGuests: number
  unpaid: CountAndAmount
  /** Bàn còn món chưa lên bill; số tiền là ước tính. */
  unbilled: CountAndAmount
  voided: CountAndAmount
  mismatchedBills: number
}

/** `null` khi ca không có gì để báo: quán nghỉ. */
export async function loadShiftReport(scope: VenueScope, businessDate: string): Promise<ShiftReport | null> {
  const [money, [guests], features] = await Promise.all([
    dailyReconciliation(scope, businessDate),
    loadDailyRows(scope, businessDate, businessDate),
    readVenueFeatures(scope),
  ])
  const total = guests?.guests ?? 0
  const classified = (guests?.localGuests ?? 0) + (guests?.foreignGuests ?? 0)
  const report: ShiftReport = {
    businessDate,
    revenueVnd: money.expectedVnd,
    bills: money.paidBills,
    methods: money.byMethod.filter((row) => row.capturedVnd > 0)
      .map((row) => ({ method: row.method, amountVnd: row.capturedVnd })),
    debtRepaidVnd: money.debtRepayments.reduce((sum, row) => sum + row.amountVnd, 0),
    drawerExpenseVnd: money.cashShifts.length
      ? money.cashShifts.reduce((sum, shift) => sum + shift.expenseVnd, 0) : null,
    guests: total,
    localGuests: guests?.localGuests ?? null,
    foreignGuests: guests?.foreignGuests ?? null,
    unclassifiedGuests: features.guestMix ? total - classified : 0,
    unpaid: { count: money.openBillCount, amountVnd: money.outstandingVnd },
    unbilled: { count: money.unbilledVisits.length, amountVnd: money.unbilledVnd },
    voided: {
      count: money.voids.items.length,
      amountVnd: money.voids.items.reduce((sum, item) => sum + item.amountVnd, 0),
    },
    mismatchedBills: money.mismatchCount,
  }
  const nothing = !report.guests && !report.bills && !report.methods.length && !report.debtRepaidVnd
    && report.drawerExpenseVnd === null && !report.unpaid.count && !report.unbilled.count && !report.voided.count
  return nothing ? null : report
}
