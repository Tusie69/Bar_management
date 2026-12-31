/** Mỗi đêm một nguồn doanh thu: iPOS trước ngày chuyển, app từ ngày chuyển. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { undoLatestImport } from '../src/modules/ipos/ipos-import.repository.js'
import { loadNightSources } from '../src/modules/ipos/night-source.js'
import { actor, clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'
import { configureIpos, iposBill, loadIpos, owner, setStoredAppFrom } from './support/ipos-nights.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '') ? describe : describe.skip

mysqlDescribe('luật chọn nguồn theo đêm (MySQL)', () => {
  const sources = (today = '2026-10-27') => loadNightSources(actor, { from: '2026-10-20', to: '2026-10-28' }, today)

  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterEach(() => { vi.useRealTimers() })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('quán không khai iPOS: mọi đêm là app', async () => {
    const result = await sources()
    expect([result.enabled, result.of('2026-10-24'), result.money('2026-10-24'), result.isGap('2026-10-24')]).toEqual([false, 'APP', null, false])
  })

  it('chưa đặt ngày: đêm có file lấy iPOS, bill 0 đồng không đếm, đêm chưa có file là thiếu', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000), iposBill('I2', 100_000, { method: 'VISA' }), iposBill('I3', 0)])
    const result = await sources()
    expect(result.of('2026-10-24')).toBe('IPOS')
    expect(result.money('2026-10-24')).toEqual({
      bills: 2, grossVnd: 300_000, discountVnd: 0, feeVnd: 30_000, vatVnd: 0, totalVnd: 330_000, methods: { CASH: 220_000, CARD: 110_000 },
    })
    expect([result.of('2026-10-23'), result.money('2026-10-23')?.totalVnd, result.money('2026-10-23')?.bills]).toEqual(['IPOS', 0, 0])
    expect([result.of('2026-10-26'), result.money('2026-10-26')]).toEqual(['IPOS_MISSING', null])
  })

  it('chỉ báo thiếu file từ đêm iPOS đầu tiên đến trước đêm đang chạy', async () => {
    await configureIpos()
    expect((await sources()).isGap('2026-10-24')).toBe(false)
    await loadIpos([iposBill('I1', 200_000)])
    const result = await sources()
    expect(['2026-10-22', '2026-10-24', '2026-10-26', '2026-10-27', '2026-10-28'].map((night) => result.isGap(night)))
      .toEqual([false, false, true, false, false])
  })

  it.each([['10:00', false, true], ['15:01', true, false]])(
    'sáng hôm sau, lúc %s: đêm vừa bán xong chỉ bị báo thiếu khi iPOS đã cho nhập', async (time, gap, pending) => {
      await configureIpos()
      await loadIpos([iposBill('I1', 200_000)])
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(`2026-10-27T${time}:00+07:00`))
      const result = await sources()
      expect([result.isGap('2026-10-26'), result.isPending('2026-10-26'), result.isPending('2026-10-27')]).toEqual([gap, pending, true])
      expect(['2026-10-20', '2026-10-24', '2026-10-28'].map((night) => result.isPending(night))).toEqual([false, false, false])
    })

  it('đã đặt ngày: từ ngày đó là app, trước đó là iPOS', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000)])
    await setStoredAppFrom('2026-10-24')
    const result = await sources()
    expect(['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26'].map((night) => result.of(night))).toEqual(['IPOS', 'APP', 'APP', 'APP'])
    expect(result.money('2026-10-24')).toBeNull()
  })

  it('gỡ lần nhập thì đêm đó thành chưa có file', async () => {
    await configureIpos()
    await undoLatestImport(owner, await loadIpos([iposBill('I1', 200_000)]))
    expect((await sources()).of('2026-10-24')).toBe('IPOS_MISSING')
  })
})
