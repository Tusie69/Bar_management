/** Báo cáo admin khi quán còn bán trên iPOS: mỗi đêm một nguồn, không cộng đôi. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { combineReports } from '../src/modules/reports/combined-report.js'
import { businessReport } from '../src/modules/reports/report.repository.js'
import { clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'
import { appBill, configureIpos, guestVisit, iposBill, iposRange, loadIpos, owner, setStoredAppFrom } from './support/ipos-nights.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '') ? describe : describe.skip
const night = (day: number, hour = 23) => `2026-10-${day}T${hour}:00:00`

mysqlDescribe('báo cáo gồm số iPOS (MySQL)', () => {
  const report = (range = iposRange) => businessReport(owner, range, '2026-11-01')

  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('chưa đặt ngày: lấy iPOS, bill app của đêm đó chỉ được báo là chưa tính', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000), iposBill('I2', 0)])
    await appBill(await guestVisit(2), 500_000)
    const { totals, byDate } = await report()
    expect(totals).toMatchObject({
      revenueVnd: 220_000, subtotalVnd: 220_000, vatVnd: 0, paidBills: 1, averageBillVnd: 220_000,
      ipos: { bills: 1, revenueVnd: 220_000, missingNights: 0, pendingNights: 0, ignoredAppBills: 1 },
    })
    expect(byDate.map(({ businessDate, source, revenueVnd, paidBills, ignoredAppBills }) => [businessDate, source, revenueVnd, paidBills, ignoredAppBills]))
      .toEqual([['2026-10-23', 'IPOS', 0, 0, 0], ['2026-10-24', 'IPOS', 220_000, 1, 1], ['2026-10-25', 'IPOS', 0, 0, 0]])
  })

  it('ngày chuyển nằm giữa khoảng: iPOS trước ngày đó cộng app từ ngày đó', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 100_000, { out: night(23) }), iposBill('I2', 200_000), iposBill('I3', 400_000, { out: night(25) })])
    const visit = await guestVisit(2)
    for (const date of ['2026-10-23', '2026-10-24', '2026-10-25']) await appBill(visit, 1_000_000, { date })
    await setStoredAppFrom('2026-10-25')
    const { totals } = await report()
    expect(totals).toMatchObject({
      revenueVnd: 110_000 + 220_000 + 1_100_000, vatVnd: 100_000, paidBills: 3,
      ipos: { bills: 2, revenueVnd: 330_000, missingNights: 0, pendingNights: 0, ignoredAppBills: 2 },
    })
    await setStoredAppFrom('2026-10-23')
    expect((await report()).totals).toMatchObject({ revenueVnd: 3_300_000, ipos: { bills: 0, revenueVnd: 0, ignoredAppBills: 0 } })
  })

  it('chi tiêu mỗi khách chỉ tính đêm có cả doanh thu lẫn khách', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 1_000_000, { out: night(23) }), iposBill('I2', 200_000)])
    await guestVisit(4)
    await guestVisit(3, '2026-10-25')
    const { totals } = await report()
    // Đêm 23 không có khách, đêm 25 có khách mà iPOS không có bill nào: cả hai đều thiếu một vế.
    expect([totals.guests, totals.spendBasis, totals.revenuePerGuestVnd]).toEqual([7, { revenueVnd: 220_000, guests: 4 }, 55_000])
  })

  it('đêm chưa có file: doanh thu trống có báo, khách của đêm đó không kéo chi tiêu xuống', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000)], { from: '2026-10-23', to: '2026-10-24' })
    await guestVisit(2)
    await appBill(await guestVisit(8, '2026-10-25'), 500_000, { date: '2026-10-25' })
    const { totals, byDate } = await report()
    expect(byDate.at(-1)).toMatchObject({ source: 'IPOS_MISSING', gap: true, revenueVnd: 0, ignoredAppBills: 1, guests: 8 })
    expect(totals).toMatchObject({ revenueVnd: 220_000, revenuePerGuestVnd: 110_000, spendBasis: { guests: 2 }, ipos: { missingNights: 1, ignoredAppBills: 1 } })
  })

  it('quán không khai iPOS: số như cũ', async () => {
    await appBill(await guestVisit(4), 500_000)
    const { totals, byDate } = await report()
    expect(totals).toMatchObject({
      revenueVnd: 550_000, subtotalVnd: 500_000, vatVnd: 50_000, paidBills: 1, averageBillVnd: 550_000, guests: 4, revenuePerGuestVnd: 137_500,
      ipos: { bills: 0, revenueVnd: 0, missingNights: 0, pendingNights: 0, ignoredAppBills: 0 },
    })
    expect(byDate.every((day) => day.source === 'APP' && !day.gap && day.ignoredAppBills === 0)).toBe(true)
  })

  it('gộp ba quán: cộng phần iPOS và tính lại chi tiêu từ các đêm đủ số', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000)], { from: '2026-10-23', to: '2026-10-24' })
    await guestVisit(2)
    await guestVisit(8, '2026-10-25')
    const ipos = await report()
    const appOnly = { ...ipos, totals: { ...ipos.totals, revenueVnd: 900_000, paidBills: 1, guests: 3, spendBasis: { revenueVnd: 900_000, guests: 3 },
      ipos: { bills: 0, revenueVnd: 0, missingNights: 0, pendingNights: 0, ignoredAppBills: 0 } } }
    const combined = combineReports([{ venueId: 1, report: ipos }, { venueId: 2, report: appOnly }])
    expect(combined.totals).toMatchObject({
      revenueVnd: 1_120_000, spendBasis: { revenueVnd: 1_120_000, guests: 5 }, revenuePerGuestVnd: 224_000,
      ipos: { bills: 1, revenueVnd: 220_000, missingNights: 1, ignoredAppBills: 0 },
    })
    // Cộng lần nữa không được làm thay đổi báo cáo của từng quán.
    expect(ipos.totals.ipos.bills).toBe(1)
  })
})
