/**
 * Doanh thu và danh sách bill mà Kế toán xem: mỗi đêm lấy đúng một nguồn, app hoặc iPOS (`ipos/night-source.ts`).
 *
 * `accountingRevenue` và `accountingBills` vẫn chỉ là số của app. Màn đối chiếu iPOS cần đúng số đó; trộn vào đấy thì iPOS sẽ khớp với
 * chính nó.
 */
import type { RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../../database/pool.js'
import { loadNightSources, type NightSources } from '../ipos/night-source.js'
import type { VenueScope } from '../venues/venue-config.js'
import { accountingBills, accountingRevenue, type DateRange } from './accounting.repository.js'

const DAY_MS = 86_400_000

function nightsOf({ from, to }: DateRange): string[] {
  const count = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1
  return Array.from({ length: count }, (_, index) => new Date(Date.parse(from) + index * DAY_MS).toISOString().slice(0, 10))
}

/** Phần chưa có trong các số đang hiện: đêm thiếu file iPOS, và bill app đã thu ở đêm lấy số iPOS. */
const leftOut = (sources: NightSources, range: DateRange, appDays: readonly { businessDate: string; paidBills: number }[]) => ({
  missingNights: nightsOf(range).filter((night) => sources.isGap(night)).length,
  ignoredAppBills: appDays.filter((day) => sources.of(day.businessDate) !== 'APP').reduce((sum, day) => sum + day.paidBills, 0),
})

export async function combinedRevenue(scope: VenueScope, range: DateRange, today?: string) {
  const [app, sources] = await Promise.all([accountingRevenue(scope, range), loadNightSources(scope, range, today)])
  const days = [
    ...app.days.filter((day) => sources.of(day.businessDate) === 'APP').map((day) => ({ ...day, source: 'APP' as const, discountVnd: 0, feeVnd: 0 })),
    ...nightsOf(range).flatMap((businessDate) => {
      const money = sources.money(businessDate)
      if (!money?.bills) return []
      return [{
        businessDate, source: 'IPOS' as const, paidBills: money.bills, subtotalVnd: money.grossVnd, discountVnd: money.discountVnd,
        feeVnd: money.feeVnd, vatVnd: money.vatVnd, roundingVnd: 0, totalVnd: money.totalVnd, methods: money.methods,
      }]
    }),
  ].sort((left, right) => left.businessDate.localeCompare(right.businessDate))
  return {
    range, days,
    /** Hình thức thật có trong khoảng này, của cả hai nguồn. */
    methods: [...new Set(days.flatMap((day) => Object.keys(day.methods)))].sort(),
    ...leftOut(sources, range, app.days),
  }
}

interface IposBillRow extends RowDataPacket {
  code: string; night: Date; closed_at: Date; table_name: string; method: string
  gross_vnd: string; discount_vnd: string; service_fee_vnd: string; tax_vnd: string; total_vnd: string
}

/** Bill iPOS 0 đồng không nằm ở đây, để số bill bằng cột Số bill của doanh thu; xem chúng ở màn Đối chiếu iPOS. */
export async function combinedBills(scope: VenueScope, range: DateRange, today?: string) {
  const [app, sources, [rows]] = await Promise.all([
    accountingBills(scope, range), loadNightSources(scope, range, today),
    databasePool.query<IposBillRow[]>(
      `SELECT code, night, closed_at, table_name, method, gross_vnd, discount_vnd, service_fee_vnd, tax_vnd, total_vnd
         FROM ipos_bills
        WHERE organization_id = ? AND venue_id = ? AND night BETWEEN ? AND ? AND removed_at IS NULL AND total_vnd <> 0
        ORDER BY closed_at, code`, [scope.organizationId, scope.venueId, range.from, range.to]),
  ])
  const paidPerDay = app.bills.filter((bill) => bill.status === 'PAID').map((bill) => ({ businessDate: bill.businessDate, paidBills: 1 }))
  const iposBills = rows.map((row) => ({ row, businessDate: row.night.toISOString().slice(0, 10) }))
    .filter(({ businessDate }) => sources.of(businessDate) === 'IPOS')
    .map(({ row, businessDate }) => ({
      billId: null, source: 'IPOS' as const, billCode: row.code, businessDate, status: 'PAID', tables: row.table_name, vatRateBasisPoints: 0,
      subtotalVnd: Number(row.gross_vnd), discountVnd: Number(row.discount_vnd), feeVnd: Number(row.service_fee_vnd),
      vatVnd: Number(row.tax_vnd), roundingVnd: 0, totalVnd: Number(row.total_vnd), refundedVnd: 0,
      closedAt: row.closed_at.toISOString(), closedBy: null, paidAt: row.closed_at.toISOString(), paidBy: null, method: row.method,
    }))
  return {
    range,
    bills: [
      ...app.bills.filter((bill) => sources.of(bill.businessDate) === 'APP').map((bill) => ({ ...bill, source: 'APP' as const, discountVnd: 0, feeVnd: 0 })),
      ...iposBills,
    ].sort((left, right) => left.businessDate.localeCompare(right.businessDate)),
    ...leftOut(sources, range, paidPerDay),
    /** Bill app còn chờ thu ở đêm lấy số iPOS: không có trong danh sách trên, nên phải nói ra. */
    hiddenOpenBills: app.bills.filter((bill) => bill.status === 'AWAITING_PAYMENT' && sources.of(bill.businessDate) !== 'APP').length,
  }
}
