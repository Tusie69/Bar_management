/** Đợt 4 · Phiên D: tiền hoàn từng món trong báo cáo, đối soát, két, kế toán, Google Sheet và tin cuối ca. Cần migration 0110. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { accountingBillLines, accountingBills, accountingRevenue } from '../src/modules/accounting/accounting.repository.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import type { CashDrawerView } from '../src/modules/bills/cash-drawer.repository.js'
import type { RefundPreviewView } from '../src/modules/bills/refund.repository.js'
import { businessReport, dailyReconciliation } from '../src/modules/reports/report.repository.js'
import { loadDailyRows } from '../src/modules/sheet-report/daily-rows.js'
import { buildMessage } from '../src/modules/zalo-report/message.js'
import { loadShiftReport } from '../src/modules/zalo-report/shift-report.js'
import { issue, pay } from './support/bill-split-fixture.js'
import { enable, get, key, mysqlDescribe, ok, post, rows, today } from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture } from './support/integration-fixture.js'
import { resetLeaderFixture, submit, visitAt, type LeaderFixture } from './support/leader-fixture.js'

const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)

mysqlDescribe('Báo cáo sau khi hoàn tiền từng món', () => {
  let f: LeaderFixture
  let bill: BillView
  let beer: number
  let yesterday: string

  beforeAll(initializeFixture)
  beforeEach(async () => {
    f = await resetLeaderFixture()
    await enable('voidPaid', 'cashDrawer')
    // Bàn của nhân viên đặt, 1 khách Việt và 1 khách Nga: doanh thu phải giảm cả theo nguồn lẫn theo tệp khách.
    const visitId = await visitAt()
    await rows(`UPDATE visits SET guest_count = 2, guests_local = 1, guests_russian = 1, guests_european = 0, guests_asian = 0,
      guests_foreign_unknown = 0 WHERE id = ?`, [visitId])
    await rows("INSERT INTO booking_sources (organization_id, code, name) VALUES (?, 'STAFF', 'Nhân viên') ON DUPLICATE KEY UPDATE name = name",
      [actor.organizationId])
    await rows(`INSERT INTO reservations (organization_id, venue_id, source_id, contact_name, party_size, expected_at, business_date, status,
        created_by_user_id, visit_id, checked_in_at, checked_in_by_user_id)
      SELECT ?, ?, id, 'Khách đặt', 2, UTC_TIMESTAMP(), ?, 'CHECKED_IN', ?, ?, UTC_TIMESTAMP(), ? FROM booking_sources
       WHERE organization_id = ? AND code = 'STAFF'`,
    [actor.organizationId, actor.venueId, today(), actor.userId, visitId, actor.userId, actor.organizationId])
    await ok(submit(f.owner, visitId, [{ ...f.beer, quantity: 10 }]))
    beer = Number((await rows<{ id: number }>('SELECT id FROM sales_order_lines'))[0]!.id)
    await ok(post(f.cashier, '/cash-drawer/shifts', { openingVnd: 1_000_000, idempotencyKey: key() }))
    bill = await issue(f.cashier, visitId)
    await ok(pay(f.cashier, bill.id))
    expect(bill.totalVnd).toBe(550_000)
    yesterday = dayBefore(bill.businessDate)
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  /** Đưa cả lượt về ca hôm qua, tiền mặt nằm ở két hôm qua đã đóng; rồi mở két hôm nay. */
  const moveToYesterday = async () => {
    await rows('UPDATE visits SET business_date = ?', [yesterday])
    await rows('UPDATE sales_orders SET business_date = ?', [yesterday])
    await rows('UPDATE bills SET business_date = ?', [yesterday])
    await rows('UPDATE bill_payments SET business_date = ?, confirmed_at = confirmed_at - INTERVAL 1 DAY', [yesterday])
    const { current } = await ok<CashDrawerView>(get(f.cashier, '/cash-drawer'))
    await ok(post(f.cashier, `/cash-drawer/shifts/${current!.id}/count`, { countedVnd: 1_550_000, idempotencyKey: key() }))
    await rows('UPDATE cash_shifts SET business_date = ?', [yesterday])
    await ok(post(f.cashier, '/cash-drawer/shifts', { openingVnd: 1_000_000, idempotencyKey: key() }))
  }
  const refund = async (quantity: number, method = 'CASH') => {
    const items = [{ orderLineId: beer, quantity, returnKind: 'NOT_MADE' }]
    const { preview } = await ok<{ preview: RefundPreviewView }>(post(f.owner, `/bills/${bill.id}/refunds/preview`, { items }))
    await ok(post(f.owner, `/bills/${bill.id}/refunds`,
      { items, method, reason: 'Khách trả món', expectedAmountVnd: preview.amountVnd, idempotencyKey: key() }))
  }
  const sheet = async (date: string) => (await loadDailyRows(actor, date, date, date))[0]!

  it('hoàn sang ca sau: mọi số của ngày bán đều giảm, ngày sau không đổi, tiền mặt ra khỏi két ngày sau', async () => {
    await moveToYesterday()
    const nextDay = async () => ({
      report: await businessReport(actor, { from: today(), to: today() }), sheet: await sheet(today()),
      accounting: await accountingRevenue(actor, { from: today(), to: today() }),
    })
    const untouched = await nextDay()
    expect(await sheet(yesterday)).toMatchObject({ revenue: 550_000, staffRevenue: 550_000, foreignRevenue: 275_000 })
    await refund(3)
    expect(await nextDay()).toEqual(untouched)

    const report = await businessReport(actor, { from: yesterday, to: today() })
    expect(report.totals).toMatchObject({ revenueVnd: 385_000, subtotalVnd: 350_000, vatVnd: 35_000, paidBills: 1, averageBillVnd: 385_000 })
    expect(report.byDate.map((day) => day.revenueVnd)).toEqual([385_000, 0])
    expect(await sheet(yesterday)).toMatchObject({
      revenue: 385_000, bills: 1, staffRevenue: 385_000, marketingRevenue: 0, foreignRevenue: 192_500, check: expect.not.stringContaining('lệch') as string,
    })

    const [before, after] = [await dailyReconciliation(actor, yesterday), await dailyReconciliation(actor, today())]
    expect(before).toMatchObject({ expectedVnd: 385_000, collectedVnd: 385_000, differenceVnd: 0, mismatchCount: 0, receivableVnd: 385_000 })
    expect(before.byMethod.find((row) => row.method === 'CASH')).toMatchObject({ capturedVnd: 385_000, tenderedVnd: 9_000_000 })
    expect(before.byCashier.map((row) => row.capturedVnd)).toEqual([385_000])
    expect(after).toMatchObject({ expectedVnd: 0, collectedVnd: 0, differenceVnd: 0, mismatchCount: 0 })
    // Danh sách hoàn hiện ở cả hai ca; tiền mặt vào két hôm qua, ra khỏi két hôm nay.
    for (const day of [before, after]) {
      expect(day.refunds.items).toMatchObject([{
        billCode: bill.billCode, billBusinessDate: yesterday, refundBusinessDate: today(), paymentMethod: 'CASH', refundMethod: 'CASH',
        amountVnd: 165_000, reason: 'Khách trả món', tableLabel: bill.tableCodes[0], items: [{ itemName: 'BIA', quantity: 3 }],
      }])
    }
    expect([before.refunds.cashEffectVnd, after.refunds.cashEffectVnd]).toEqual([165_000, -165_000])
    expect(before.cashShifts).toMatchObject([{ cashInVnd: 550_000, refundVnd: 0, differenceVnd: 0 }])
    expect(after.cashShifts).toMatchObject([{ cashInVnd: 0, refundVnd: 165_000, expectedVnd: 835_000 }])

    const shift = (await loadShiftReport(actor, yesterday))!
    expect(shift).toMatchObject({ daily: { revenue: 385_000 }, refunded: { count: 1, amountVnd: 165_000 }, mismatchedBills: 0 })
    expect(buildMessage('Quán', shift, { resend: false, sheetLink: null })).toContain('1 lần hoàn món sau khi thu (165.000')
  })

  it('kế toán: tổng ngày bằng tổng các bill, có cột đã hoàn, dòng món nói đã hoàn mấy phần', async () => {
    await refund(3)
    const range = { from: today(), to: today() }
    const { days } = await accountingRevenue(actor, range)
    expect(days).toMatchObject([{
      paidBills: 1, subtotalVnd: 350_000, vatVnd: 35_000, roundingVnd: 0, totalVnd: 385_000, methods: { CASH: 385_000 },
    }])
    expect((await accountingBills(actor, range)).bills).toMatchObject([
      { status: 'PAID', subtotalVnd: 350_000, vatVnd: 35_000, totalVnd: 385_000, refundedVnd: 165_000 }])
    expect((await accountingBillLines(actor, bill.id)).lines).toMatchObject([{ quantity: 7, refundedQuantity: 3, amountVnd: 350_000 }])
  })

  it('hoàn hết món: bill 0đ không làm lệch và không chia cho 0', async () => {
    await refund(10)
    expect((await businessReport(actor, { from: today(), to: today() })).totals)
      .toMatchObject({ revenueVnd: 0, subtotalVnd: 0, vatVnd: 0, paidBills: 1, averageBillVnd: 0, revenuePerGuestVnd: 0 })
    expect(await dailyReconciliation(actor, today())).toMatchObject({ expectedVnd: 0, collectedVnd: 0, mismatchCount: 0, mismatches: [] })
    expect(await sheet(today())).toMatchObject({ revenue: 0, bills: 1, foreignRevenue: 0 })
    expect((await accountingRevenue(actor, { from: today(), to: today() })).days).toMatchObject([{ totalVnd: 0, methods: { CASH: 0 } }])
  })

  it('hoàn một phần rồi huỷ bill trong ca: két và đối soát về đúng 0, bill đã huỷ vẫn ghi số lúc thu', async () => {
    await refund(3, 'BANK_TRANSFER')
    await ok(post(f.owner, `/bills/${bill.id}/void`, { refundMethod: 'CASH', reason: 'Thu nhầm bàn', idempotencyKey: key() }))
    const day = await dailyReconciliation(actor, today())
    expect(day).toMatchObject({ expectedVnd: 0, collectedVnd: 0, mismatchCount: 0, voidedBills: 1, voidedVnd: 550_000, unbilledVnd: 385_000 })
    // Thu 550.000 tiền mặt, trả 165.000 qua chuyển khoản và 385.000 tiền mặt: két còn dư 165.000.
    expect(day.voids.cashEffectVnd + day.refunds.cashEffectVnd).toBe(165_000)
    expect(day.cashShifts[0]).toMatchObject({ cashInVnd: 550_000, refundVnd: 385_000, expectedVnd: 1_165_000 })
    expect((await accountingBills(actor, { from: today(), to: today() })).bills[0]).toMatchObject({ status: 'VOIDED', totalVnd: 550_000 })
  })
})
