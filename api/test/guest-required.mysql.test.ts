/**
 * Yêu cầu 27/12/2026 — quán bật "đếm khách theo nhóm" (MID9, Blank) bắt buộc quốc tịch ở mọi form nhận khách, đặt bàn
 * thêm tên khách. Quán tắt (21GAM) giữ quy tắc cũ. App bản cũ bị từ chối với câu báo nhắc tải lại.
 */
import { randomUUID } from 'node:crypto'

import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date('2030-10-24T19:00:00+07:00'),
}))

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { createAndAssignBooking, type BookingView } from '../src/modules/bookings/booking.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, login, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const socialTableId = 9831
const mix = { local: 1, russian: 1, european: 0, asian: 2, foreignUnknown: 0, asianDetail: { chinese: 1, indian: 0, japanese: 0, korean: 1 } }
/** App bản trước: có nhóm khách nhưng chưa biết tách nước châu Á. */
const oldAppMix = { local: 1, russian: 1, european: 0, asian: 2, foreignUnknown: 0 }
const unknownMix = { local: 2, russian: 1, european: 0, asian: 0, foreignUnknown: 1 }
const booking = {
  guestName: 'Khach thu', partySize: 4, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, sourceCode: 'HOTLINE',
}
const now = new Date(`${businessDate}T19:00:00+07:00`)

async function client() {
  const session = await login()
  return (method: 'post' | 'put' | 'patch', path: string, body: object) => session.agent[method](`/api/v1${path}`)
    .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', randomUUID()).send(body)
}

const useVenue = (code: string) => databasePool.execute('UPDATE venues SET code = ? WHERE id = ?', [code, actor.venueId])

const forms: [string, string, Record<string, unknown>][] = [
  ['đặt bàn', '/bookings', booking],
  ['đặt bàn tại ô bàn', '/bookings/direct', { ...booking, tableIds: [tableId] }],
  ['walk-in', '/bookings/walk-ins', { partySize: 4, businessDate, tableIds: [tableId] }],
  ['bàn chờ', '/waitlist', { partySize: 4, businessDate, contactChannel: 'IN_PERSON' }],
  ['khách đứng', '/social/groups', { partySize: 4 }],
]

mysqlDescribe('quốc tịch và tên khách bắt buộc (MySQL)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await databasePool.execute(
      `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES (?, ?, ?, ?, 'SOCIAL', 'Social', 'SOCIAL', 50, 80, 10)`,
      [socialTableId, actor.organizationId, actor.venueId, tableId],
    )
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it.each(forms)('%s: thiếu quốc tịch hoặc còn "Chưa rõ" thì từ chối, đủ thì nhận', async (_name, path, body) => {
    await useVenue('MID9')
    const send = await client()
    const missing = await send('post', path, body)
    expect(missing.status).toBe(400)
    expect(missing.body).toMatchObject({ error: { code: 'GUEST_MIX_REQUIRED', message: expect.stringContaining('tải lại app') as string } })
    expect((await send('post', path, { ...body, guestMix: null })).body).toMatchObject({ error: { code: 'GUEST_MIX_REQUIRED' } })
    expect((await send('post', path, { ...body, guestMix: unknownMix })).body).toMatchObject({ error: { code: 'GUEST_MIX_REQUIRED' } })
    const created = await send('post', path, { ...body, guestMix: mix })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
  })

  it('app bản cũ gửi nhóm khách chưa tách nước Á: nhận và ghi là chưa tách', async () => {
    await useVenue('BLANK')
    const response = await (await client())('post', '/bookings', { ...booking, guestMix: oldAppMix })
    expect(response.status).toBe(201)
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      'SELECT guests_asian, guests_chinese, guests_indian, guests_japanese, guests_korean FROM reservations')
    expect(rows).toEqual([{ guests_asian: 2, guests_chinese: null, guests_indian: null, guests_japanese: null, guests_korean: null }])
  })

  it('đặt bàn thiếu tên bị từ chối dù có SĐT; walk-in, bàn chờ, khách đứng không cần tên', async () => {
    await useVenue('MID9')
    const send = await client()
    for (const guestName of [undefined, '', '   ']) {
      const response = await send('post', '/bookings', { ...booking, guestName, phoneNumber: '0900000111', guestMix: mix })
      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({ error: { code: 'GUEST_NAME_REQUIRED' } })
    }
    const waiting = await send('post', '/waitlist', { partySize: 4, businessDate, contactChannel: 'IN_PERSON', guestMix: mix })
    expect(waiting.body).toMatchObject({ entry: { guestName: 'Khách chờ' } })
  })

  it('21GAM giữ quy tắc cũ: đặt bàn chỉ có SĐT, không quốc tịch', async () => {
    const response = await (await client())('post', '/bookings', { ...booking, guestName: undefined, phoneNumber: '0900000111' })
    expect(response.status, JSON.stringify(response.body)).toBe(201)
  })

  it('sửa booking: thiếu quốc tịch thì chặn, booking cũ có "Chưa rõ" vẫn sửa được nhưng không thêm "Chưa rõ"', async () => {
    const old = await createAndAssignBooking(actor, { ...booking, guestMix: unknownMix, tableIds: [tableId] }, now)
    const unclassified = await createAndAssignBooking(actor, { ...booking, tableIds: [tableId], sessionNo: 2, expectedAt: `${businessDate}T23:00:00+07:00` }, now)
    await useVenue('MID9')
    const send = await client()
    const put = (row: BookingView, body: object) => send('put', `/bookings/${row.id}`, {
      ...booking, expectedAt: row.expectedAt, version: row.version, ...body,
    })
    expect((await put(unclassified, { note: 'Gan cua so' })).body).toMatchObject({ error: { code: 'GUEST_MIX_REQUIRED' } })
    expect((await put(unclassified, { note: 'Gan cua so', guestMix: mix })).status).toBe(200)
    expect((await put(old, { guestMix: { ...unknownMix, local: 1, foreignUnknown: 2 } })).body)
      .toMatchObject({ error: { code: 'GUEST_MIX_REQUIRED' } })
    expect((await put(old, { note: 'Gan cua so' })).status).toBe(200)
  })

  it('booking cũ thiếu quốc tịch vẫn check-in được', async () => {
    const old = await createAndAssignBooking(actor, { ...booking, tableIds: [tableId] }, now)
    await useVenue('MID9')
    const response = await (await client())('post', `/bookings/${old.id}/check-in`, { version: old.version })
    expect(response.status, JSON.stringify(response.body)).toBe(200)
  })
})
