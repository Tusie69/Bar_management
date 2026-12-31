/** Google Sheet khi quán còn bán trên iPOS; tin Zalo vẫn chỉ là số của app. */
import type { ResultSetHeader } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { undoLatestImport } from '../src/modules/ipos/ipos-import.repository.js'
import { businessReport } from '../src/modules/reports/report.repository.js'
import { firstBusinessDate, loadDailyRows, touchedMonths, type DailyRow } from '../src/modules/sheet-report/daily-rows.js'
import { sendReports } from '../src/modules/zalo-report/send.js'
import type { ZaloBot } from '../src/modules/zalo-report/zalo-bot.js'
import { actor, clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'
import { appBill, configureIpos, guestVisit, IPOS_NIGHT, iposBill, iposRange, loadIpos, owner, setStoredAppFrom } from './support/ipos-nights.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '') ? describe : describe.skip
const TODAY = '2026-11-01'
const month = { from: '2026-10-01', to: '2026-10-31' }

mysqlDescribe('Google Sheet gồm số iPOS (MySQL)', () => {
  const rows = (startDate?: string) => loadDailyRows(actor, month.from, month.to, TODAY, startDate)
  const on = (list: DailyRow[], date: string) => list.find((row) => row.businessDate === date)!

  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('đêm iPOS: tiền và số bill của iPOS, phần iPOS không chia được để trống, khách từ app', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000), iposBill('I2', 0)])
    const visit = await guestVisit(4)
    await appBill(visit, 1_000_000)
    await appBill(visit, 1_000_000)
    await appBill(visit, 70_000, { status: 'AWAITING_PAYMENT' })
    const row = on(await rows(), IPOS_NIGHT)
    expect(row).toMatchObject({
      revenue: 220_000, bills: 1, marketingBills: null, marketingRevenue: null, shareholderBills: null, shareholderRevenue: null,
      staffBills: null, staffRevenue: null, foreignRevenue: null, guests: 4, walkInGuests: 4,
    })
    expect(row.check).toBe('Số iPOS; App có 2 bill, chưa tính')
  })

  it('đêm có khách mà app chưa có bill không bị báo "Chưa có bill trên app"', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000)])
    await guestVisit(4)
    expect(on(await rows(), IPOS_NIGHT).check).toBe('Số iPOS')
  })

  it('đêm thiếu file để trống và nói ra; trước đêm iPOS đầu tiên hoặc file không có bill thì không ghi gì', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000)])
    const list = await rows()
    expect(on(list, '2026-10-26')).toMatchObject({ revenue: null, bills: null, check: 'Chưa có file iPOS' })
    expect(on(list, '2026-10-20')).toMatchObject({ revenue: null, check: '' })
    expect(on(list, '2026-10-25')).toMatchObject({ revenue: null, bills: null, check: '' })
  })

  it('ngày bắt đầu lên sheet chỉ chặn số chạy thử của app, không chặn số iPOS', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000)])
    await appBill(await guestVisit(4), 1_000_000)
    expect(on(await rows('2026-10-28'), IPOS_NIGHT)).toMatchObject({ revenue: 220_000, bills: 1, guests: null, check: 'Số iPOS' })
  })

  it.each([[null], ['2026-10-24'], ['2026-10-01']])('ngày chuyển %s: tổng tháng bằng trang Báo cáo', async (appFrom) => {
    await configureIpos()
    await loadIpos([iposBill('I1', 100_000, { out: '2026-10-23T23:00:00' }), iposBill('I2', 200_000)])
    const visit = await guestVisit(2)
    for (const date of ['2026-10-23', '2026-10-24', '2026-10-25']) await appBill(visit, 1_000_000, { date })
    await setStoredAppFrom(appFrom)
    const [list, { totals }] = [await rows(), await businessReport(owner, month, TODAY)]
    const sum = (key: 'revenue' | 'bills') => list.reduce((total, row) => total + (row[key] ?? 0), 0)
    expect([sum('revenue'), sum('bills')]).toEqual([totals.revenueVnd, totals.paidBills])
    expect(totals.revenueVnd).toBeGreaterThan(0)
  })

  it('tin Zalo không đổi một chữ khi có file iPOS của chính đêm đó', async () => {
    await configureIpos()
    const visit = await guestVisit(3)
    await appBill(visit, 400_000)
    const message = async () => {
      const sent: string[] = []
      const bot: ZaloBot = {
        sendMessage: (_chat, text) => { sent.push(text); return Promise.resolve({ kind: 'sent', code: 'OK' }) },
        nextGroupMessages: () => Promise.resolve([]),
      }
      await databasePool.query('DELETE FROM zalo_report_deliveries WHERE venue_id = ?', [actor.venueId])
      const venue = { organizationId: actor.organizationId, venueId: actor.venueId, name: 'HOME' }
      await sendReports(bot, { chats: new Map([[actor.venueId, 'nhom']]), sheetLink: null }, [venue], IPOS_NIGHT)
      return sent
    }
    const before = await message()
    expect(before.join()).toContain('440.000')
    await loadIpos([iposBill('I1', 7_000_000)])
    expect(await message()).toEqual(before)
  })

  describe('tháng cần ghi lại', () => {
    const now = new Date()
    const threeDaysAgo = new Date(now.getTime() - 3 * 86_400_000)

    it('tính cả đêm iPOS khi tìm ngày đầu có dữ liệu', async () => {
      await configureIpos()
      await guestVisit(2, '2026-10-30')
      await loadIpos([iposBill('I1', 200_000)])
      expect(await firstBusinessDate([actor])).toBe(IPOS_NIGHT)
    })

    it('tháng của file vừa nhập hoặc vừa gỡ; nhập từ 3 ngày trước thì thôi', async () => {
      await configureIpos()
      const range = { from: '2026-09-20', to: '2026-10-25' }
      const id = await loadIpos([iposBill('I1', 200_000)], range)
      expect(await touchedMonths([actor], now)).toEqual(['2026-09', '2026-10'])
      await databasePool.query<ResultSetHeader>('UPDATE ipos_imports SET imported_at = ? WHERE id = ?', [threeDaysAgo, id])
      expect(await touchedMonths([actor], now)).toEqual([])
      await undoLatestImport(owner, id)
      expect(await touchedMonths([actor], now)).toEqual(['2026-09', '2026-10'])
    })

    it('vừa đổi ngày chuyển thì ghi lại mọi tháng từ đêm iPOS đầu tiên', async () => {
      await configureIpos()
      const id = await loadIpos([iposBill('I1', 200_000)], iposRange)
      await databasePool.query('UPDATE ipos_imports SET imported_at = ? WHERE id = ?', [threeDaysAgo, id])
      const store = (changedAt: Date) => databasePool.query("UPDATE venue_settings SET `value` = JSON_SET(`value`, '$.appFrom', '2026-12-01', '$.appFromChangedAt', ?) WHERE venue_id = ? AND `key` = 'ipos'",
        [changedAt.toISOString(), actor.venueId])
      await store(threeDaysAgo)
      expect(await touchedMonths([actor], now)).toEqual([])
      await store(now)
      const months = await touchedMonths([actor], now)
      expect(months.slice(0, 2)).toEqual(['2026-10', '2026-11'])
      expect(months.at(-1)).toBe(new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 7))
    })
  })
})
