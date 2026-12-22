import type { BusinessReport, ReportDayPoint, ReportSourceRow, ReportTotals } from './report.repository.js'
import { AppError } from '../../errors/app-error.js'
import { guestMixTotalsFromRow, type GuestMixTotals } from '../visits/guest-mix.js'

function sum(a: number, b: number): number {
  const total = a + b
  if (!Number.isSafeInteger(total)) throw new AppError(500, 'REPORT_AMOUNT_UNREADABLE', 'Tổng vượt giới hạn chính xác.')
  return total
}

function sumGuestMix(a: GuestMixTotals, b: GuestMixTotals): GuestMixTotals {
  return {
    local: sum(a.local, b.local), russian: sum(a.russian, b.russian), european: sum(a.european, b.european),
    asian: sum(a.asian, b.asian), foreignUnknown: sum(a.foreignUnknown, b.foreignUnknown),
    unclassified: sum(a.unclassified, b.unclassified),
  }
}

export function combineReports(reports: { venueId: number; report: BusinessReport }[]) {
  const first = reports[0]
  if (!first) throw new Error('Thiếu báo cáo')
  const totals: ReportTotals = {
    revenueVnd: 0, subtotalVnd: 0, vatVnd: 0, paidBills: 0, visits: 0, guests: 0,
    guestMix: guestMixTotalsFromRow(undefined),
    tableTurns: 0, outstandingVnd: 0, outstandingBills: 0, averageBillVnd: null, revenuePerGuestVnd: null,
  }
  const days = new Map<string, ReportDayPoint>()
  const sources = new Map<string, ReportSourceRow>()
  for (const { report } of reports) {
    for (const key of ['revenueVnd', 'subtotalVnd', 'vatVnd', 'paidBills', 'visits', 'guests',
      'tableTurns', 'outstandingVnd', 'outstandingBills'] as const) {
      totals[key] = sum(totals[key], report.totals[key])
    }
    totals.guestMix = sumGuestMix(totals.guestMix, report.totals.guestMix)
    for (const point of report.byDate) {
      const day = days.get(point.businessDate)
      if (!day) days.set(point.businessDate, { ...point })
      else {
        for (const key of ['revenueVnd', 'paidBills', 'visits', 'guests'] as const) {
          day[key] = sum(day[key], point[key])
        }
        day.guestMix = sumGuestMix(day.guestMix, point.guestMix)
      }
    }
    for (const row of report.bySource) {
      const source = sources.get(row.code)
      if (!source) sources.set(row.code, { ...row })
      else for (const key of ['booked', 'checkedIn', 'noShow', 'cancelled'] as const) {
        source[key] = sum(source[key], row[key])
      }
    }
  }
  if (totals.paidBills) totals.averageBillVnd = Math.round(totals.revenueVnd / totals.paidBills)
  if (totals.guests) totals.revenuePerGuestVnd = Math.round(totals.revenueVnd / totals.guests)
  for (const source of sources.values()) {
    const expected = source.booked - source.cancelled
    source.arrivalRate = expected > 0 ? Math.round((source.checkedIn / expected) * 1000) / 1000 : null
  }
  return {
    range: first.report.range, totals, byDate: [...days.values()], bySource: [...sources.values()],
    byVenue: reports.map(({ venueId, report }) => ({ venueId, totals: report.totals })),
  }
}
