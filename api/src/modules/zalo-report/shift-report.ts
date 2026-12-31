/**
 * Số của một ca cho tin Zalo. Chỉ đọc, chỉ ra số tổng: không tên khách, không SĐT, không mã bill.
 *
 * Các dòng của mẫu lấy từ `loadAppDailyRows` là số của app: hết ca thì chưa thể có file iPOS của đêm, nên quán còn bán
 * trên iPOS sẽ thấy tin này khác Google Sheet. Phần "Lưu ý" lấy từ trang Đối soát.
 */
import { dailyReconciliation } from '../reports/report.repository.js'
import { loadAppDailyRows, type DailyRow } from '../sheet-report/daily-rows.js'
import type { VenueScope } from '../venues/venue-config.js'
import { readVenueFeatures } from '../venues/venue-features.js'

interface CountAndAmount { count: number; amountVnd: number }

export interface ShiftReport {
  daily: DailyRow
  unclassifiedGuests: number
  unpaid: CountAndAmount
  /** Bàn còn món chưa lên bill; số tiền là ước tính. */
  unbilled: CountAndAmount
  voided: CountAndAmount
  /** Hoàn tiền từng món; doanh thu ở trên đã trừ. */
  refunded: CountAndAmount
  mismatchedBills: number
}

/** `null` khi ca không có gì để báo: quán nghỉ. */
export async function loadShiftReport(scope: VenueScope, businessDate: string): Promise<ShiftReport | null> {
  const [money, [daily], features] = await Promise.all([
    dailyReconciliation(scope, businessDate),
    loadAppDailyRows(scope, businessDate, businessDate),
    readVenueFeatures(scope),
  ])
  if (!daily) throw new Error('Không đọc được số liệu của ngày.')
  const classified = (daily.localGuests ?? 0) + (daily.foreignGuests ?? 0)
  const report: ShiftReport = {
    daily,
    unclassifiedGuests: features.guestMix ? (daily.guests ?? 0) - classified : 0,
    unpaid: { count: money.openBillCount, amountVnd: money.outstandingVnd },
    unbilled: { count: money.unbilledVisits.length, amountVnd: money.unbilledVnd },
    voided: {
      count: money.voids.items.length,
      amountVnd: money.voids.items.reduce((sum, item) => sum + item.amountVnd, 0),
    },
    refunded: {
      count: money.refunds.items.length,
      amountVnd: money.refunds.items.reduce((sum, item) => sum + item.amountVnd, 0),
    },
    mismatchedBills: money.mismatchCount,
  }
  const nothing = !daily.guests && !daily.bills && !report.unpaid.count && !report.unbilled.count && !report.voided.count
    && !report.refunded.count
  return nothing ? null : report
}
