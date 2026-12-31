/** Chủ quán đặt ngày bắt đầu lấy doanh thu từ app. */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { actor, clearFixture, initializeFixture, resetFixture, signInAtPortal } from './support/integration-fixture.js'
import { appBill, configureIpos, guestVisit, iposBill, loadIpos } from './support/ipos-nights.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '') ? describe : describe.skip
const PATH = '/api/v1/accounting/ipos/app-from'

mysqlDescribe('ngày bắt đầu lấy số app (MySQL)', () => {
  let session: Awaited<ReturnType<typeof signInAtPortal>>
  const put = (body: object, as = session) => as.agent.put(PATH).set('Origin', env.webOrigin).set('x-csrf-token', as.csrfToken).send(body)
  const stored = async () => {
    const [[row]] = await databasePool.query<(RowDataPacket & { value: unknown })[]>(
      "SELECT `value` FROM venue_settings WHERE venue_id = ? AND `key` = 'ipos'", [actor.venueId])
    return (typeof row?.value === 'string' ? JSON.parse(row.value) : row?.value) as Record<string, unknown>
  }
  const logs = async () => {
    const [rows] = await databasePool.query<(RowDataPacket & { changes: unknown })[]>(
      "SELECT changes FROM operation_log WHERE venue_id = ? AND action = 'VENUE_SETTINGS_UPDATED' ORDER BY id", [actor.venueId])
    return rows.flatMap((row) => (typeof row.changes === 'string' ? JSON.parse(row.changes) : row.changes) as { type: string }[])
      .filter((change) => change.type === 'ipos_app_from')
  }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    session = await signInAtPortal('integration_owner', 'admin')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('đặt, đặt lại, bỏ: giữ nguyên phần cấu hình khác và ghi nhật ký mỗi lần đổi thật', async () => {
    await configureIpos({ prefixes: { VIP: 'V' } })
    expect((await put({ appFrom: '2026-10-25', expected: null })).status).toBe(204)
    expect(await stored()).toMatchObject({ storeId: '900001', prefixes: { VIP: 'V' }, appFrom: '2026-10-25' })
    expect((await session.agent.get('/api/v1/accounting/ipos/status')).body).toEqual({ enabled: true, appFrom: '2026-10-25' })
    expect((await put({ appFrom: '2026-10-25', expected: '2026-10-25' })).status).toBe(204)
    expect(await logs()).toMatchObject([{ before: null, value: '2026-10-25' }])
    expect((await put({ appFrom: null, expected: '2026-10-25' })).status).toBe(204)
    expect((await stored()).appFrom).toBeNull()
    expect(await logs()).toHaveLength(2)
  })

  it('người khác vừa đổi thì từ chối, không ghi đè', async () => {
    await configureIpos({ appFrom: '2026-10-20' })
    const response = await put({ appFrom: '2026-10-25', expected: null })
    expect([response.status, (response.body as { error: { code: string } }).error.code]).toEqual([409, 'IPOS_APP_FROM_CHANGED'])
    expect((await stored()).appFrom).toBe('2026-10-20')
  })

  it('xem trước: số đêm đổi nguồn, doanh thu trước và sau; không ghi gì', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000), iposBill('I2', 100_000, { out: '2026-10-23T23:00:00' })])
    await appBill(await guestVisit(2), 500_000)
    const preview = async (query: string) => (await session.agent.get(`${PATH}/preview${query}`)).body as object
    expect(await preview('?date=2026-10-24')).toEqual({ current: null, next: '2026-10-24', nights: 1, beforeVnd: 220_000, afterVnd: 550_000 })
    expect((await stored()).appFrom).toBeUndefined()
    await put({ appFrom: '2026-10-24', expected: null })
    expect(await preview('')).toEqual({ current: '2026-10-24', next: null, nights: 1, beforeVnd: 550_000, afterVnd: 220_000 })
    expect(await preview('?date=2026-10-23')).toEqual({ current: '2026-10-24', next: '2026-10-23', nights: 1, beforeVnd: 110_000, afterVnd: 0 })
  })

  it('Kế toán không đổi được; quán không khai và ngày sai bị từ chối', async () => {
    expect((await put({ appFrom: '2026-10-25', expected: null })).status).toBe(404)
    await configureIpos()
    expect((await put({ appFrom: '2026-02-30', expected: null })).status).toBe(422)
    expect((await put({ appFrom: '2026-10-25' })).status).toBe(422)
    const accountant = await signInAtPortal('integration_accountant', 'accountant')
    expect((await put({ appFrom: '2026-10-25', expected: null }, accountant)).status).toBe(403)
    expect((await stored()).appFrom).toBeUndefined()
  })
})
