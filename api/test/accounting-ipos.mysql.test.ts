/** Khu Kế toán khi quán còn bán trên iPOS: bill cộng lại bằng doanh thu, và bằng báo cáo của admin. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { combinedBills, combinedRevenue } from '../src/modules/accounting/combined-revenue.js'
import { compareNights } from '../src/modules/ipos/comparison.repository.js'
import { businessReport } from '../src/modules/reports/report.repository.js'
import { actor, clearFixture, initializeFixture, resetFixture, signInAtPortal } from './support/integration-fixture.js'
import { appBill, configureIpos, guestVisit, iposBill, iposRange, loadIpos, owner, setStoredAppFrom } from './support/ipos-nights.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '') ? describe : describe.skip
const TODAY = '2026-11-01'

mysqlDescribe('Kế toán gồm số iPOS (MySQL)', () => {
  const revenue = (range = iposRange) => combinedRevenue(actor, range, TODAY)
  const bills = (range = iposRange) => combinedBills(actor, range, TODAY)

  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  async function bothSides() {
    await loadIpos([
      iposBill('I1', 100_000, { out: '2026-10-23T23:00:00', method: 'VISA' }), iposBill('I2', 200_000), iposBill('I3', 0),
      iposBill('I4', 400_000, { out: '2026-10-25T23:00:00', method: 'Ví lạ' }),
    ])
    const visit = await guestVisit(2)
    for (const date of ['2026-10-23', '2026-10-24', '2026-10-25']) await appBill(visit, 1_000_000, { date })
    await appBill(visit, 50_000, { status: 'AWAITING_PAYMENT' })
  }

  it.each([['chưa đặt ngày', null, 770_000], ['đặt giữa khoảng', '2026-10-24', 2_310_000], ['đặt từ đầu', '2026-10-01', 3_300_000]])(
    '%s: bill cộng lại bằng doanh thu từng ngày, bằng tổng tiền các hình thức và bằng báo cáo admin', async (_name, appFrom, total) => {
      await configureIpos()
      await bothSides()
      await setStoredAppFrom(appFrom)
      const [{ days }, list, report] = [await revenue(), await bills(), await businessReport(owner, iposRange, TODAY)]
      const paid = list.bills.filter((bill) => bill.status === 'PAID')
      for (const day of days) {
        const own = paid.filter((bill) => bill.businessDate === day.businessDate)
        expect([own.length, own.reduce((sum, bill) => sum + bill.totalVnd, 0)]).toEqual([day.paidBills, day.totalVnd])
        expect(Object.values(day.methods).reduce((sum, amount) => sum + amount, 0)).toBe(day.totalVnd)
        expect(day.subtotalVnd - day.discountVnd + day.feeVnd + day.vatVnd + day.roundingVnd).toBe(day.totalVnd)
      }
      expect(days.reduce((sum, day) => sum + day.totalVnd, 0)).toBe(total)
      expect([report.totals.revenueVnd, report.totals.paidBills]).toEqual([total, paid.length])
    })

  it('đêm iPOS: đủ nguồn, phí, hình thức khác; bill không có người thu và không lẫn bill app', async () => {
    await configureIpos()
    await bothSides()
    const result = await revenue()
    expect(result.methods).toEqual(['CARD', 'CASH', 'OTHER'])
    expect(result.days[1]).toEqual({
      businessDate: '2026-10-24', source: 'IPOS', paidBills: 1, subtotalVnd: 200_000, discountVnd: 0, feeVnd: 20_000, vatVnd: 0, roundingVnd: 0,
      totalVnd: 220_000, methods: { CASH: 220_000 },
    })
    const list = await bills()
    expect(list.bills.map((bill) => bill.billCode)).toEqual(['I1', 'I2', 'I4'])
    expect(list.bills[1]).toMatchObject({
      billId: null, source: 'IPOS', status: 'PAID', closedBy: null, paidBy: null, method: 'CASH', feeVnd: 20_000, tables: 'A01',
      paidAt: '2026-10-24T16:15:00.000Z',
    })
    expect([result.missingNights, result.ignoredAppBills, list.ignoredAppBills, list.hiddenOpenBills]).toEqual([0, 3, 3, 1])
  })

  it('đêm có file mà không bán được gì thì không có dòng; đêm chưa có file được đếm là thiếu', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000)])
    const result = await revenue({ from: '2026-10-23', to: '2026-10-27' })
    expect(result.days.map((day) => day.businessDate)).toEqual(['2026-10-24'])
    expect(result.missingNights).toBe(2)
  })

  it('quán không khai iPOS: đúng số app; màn đối chiếu vẫn so với bill thật của app', async () => {
    await appBill(await guestVisit(2), 100_000)
    expect(await revenue()).toMatchObject({ missingNights: 0, ignoredAppBills: 0, days: [{ source: 'APP', totalVnd: 110_000, discountVnd: 0, feeVnd: 0 }] })
    await configureIpos()
    await loadIpos([iposBill('I1', 700_000)])
    expect((await compareNights(actor, iposRange))[0]).toMatchObject({ status: 'DIFFERENT', app: { bills: 1, goodsVnd: 100_000 }, ipos: { bills: 1 } })
  })

  it('đường dẫn của khu Kế toán trả đúng số đã gộp', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000)])
    const { agent } = await signInAtPortal('integration_accountant', 'accountant')
    const query = `?from=${iposRange.from}&to=${iposRange.to}`
    expect((await agent.get(`/api/v1/accounting/revenue${query}`)).body).toMatchObject({ days: [{ source: 'IPOS', totalVnd: 220_000 }] })
    expect((await agent.get(`/api/v1/accounting/bills${query}`)).body).toMatchObject({ bills: [{ source: 'IPOS', billCode: 'I1' }] })
  })
})
