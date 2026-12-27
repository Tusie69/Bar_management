/** Yêu cầu 27/12/2026 — "Sửa số khách" của bàn Đã đặt và Đang ngồi: `PATCH /bookings/:id/guests`, `PATCH /visits/:id/guests`. */
import { randomUUID } from 'node:crypto'

import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date('2030-10-24T19:00:00+07:00'),
}))

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import {
  checkInBooking, createAndAssignBooking, createWalkIn, getBookingById,
} from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { businessReport } from '../src/modules/reports/report.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { createWaitlistEntry, seatWaitlistEntry } from '../src/modules/waitlist/waitlist.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, login, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const five = { local: 5, russian: 0, european: 0, asian: 0, foreignUnknown: 0 }
const seven = { local: 4, russian: 0, european: 0, asian: 3, foreignUnknown: 0, asianDetail: { chinese: 0, indian: 0, japanese: 1, korean: 1 } }
const bookingInput = {
  guestName: 'Khach thu', partySize: 5, guestMix: five, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, sourceCode: 'HOTLINE',
}

async function client(username?: string) {
  const session = await login(username)
  return (path: string, body: object) => session.agent.patch(`/api/v1${path}`)
    .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', randomUUID()).send(body)
}

async function row<T>(sql: string, id: number): Promise<T> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(sql, [id])
  return rows[0] as T
}
const visitRow = (id: number) => row<{ guest_count: number; version: number; guests_asian: number; guests_korean: number | null }>(
  'SELECT guest_count, version, guests_asian, guests_korean FROM visits WHERE id = ?', id)
const bookingRow = (id: number) => row<{ party_size: number; version: number; visit_id: number | null; guests_asian: number; guests_korean: number | null }>(
  'SELECT party_size, version, visit_id, guests_asian, guests_korean FROM reservations WHERE id = ?', id)
const changeSeq = async () => Number((await row<{ change_seq: string }>('SELECT change_seq FROM venues WHERE id = ?', actor.venueId)).change_seq)

mysqlDescribe('sửa số khách của bàn (MySQL)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  async function seated() {
    const booking = await createAndAssignBooking(actor, { ...bookingInput, tableIds: [tableId], capacityOverrideConfirmed: true }, now)
    await checkInBooking(actor, booking.id, booking.version, now)
    const visitId = Number((await bookingRow(booking.id)).visit_id)
    return { bookingId: booking.id, visitId, version: Number((await visitRow(visitId)).version) }
  }

  it('bàn đang ngồi: lượt khách, booking, sơ đồ, bản text và báo cáo cùng ra 7', async () => {
    const { bookingId, visitId, version } = await seated()
    const bookingVersion = (await bookingRow(bookingId)).version
    const before = await changeSeq()
    const response = await (await client())(`/visits/${visitId}/guests`, { version, partySize: 7, guestMix: seven })
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.body).toEqual({ id: visitId, version: version + 1, partySize: 7, guestMix: seven })

    expect(await visitRow(visitId)).toMatchObject({ guest_count: 7, version: version + 1, guests_asian: 3, guests_korean: 1 })
    expect(await bookingRow(bookingId)).toMatchObject({ party_size: 7, version: bookingVersion + 1, guests_asian: 3, guests_korean: 1 })
    expect(await changeSeq()).toBe(before + 1)
    const floor = await getFloorProjection(actor, businessDate, now)
    expect(floor.tables.find((table) => table.tableId === tableId)!.claim).toMatchObject({ partySize: 7, guestMix: seven })
    const text = formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    expect(text).toContain('7p (Local 4, NNN Á 3: Nhật 1, Hàn 1, Á khác 1)')
    expect(text).toContain('Tổng bàn/ Tổng khách: 1/7')
    expect((await businessReport(actor, { from: businessDate, to: businessDate })).totals.guests).toBe(7)

    const log = await row<{ changes: unknown; actor_user_id: number }>(
      "SELECT changes, actor_user_id FROM operation_log WHERE action = 'VISIT_GUESTS_UPDATED' AND entity_id = ?", visitId)
    expect(Number(log.actor_user_id)).toBe(actor.userId)
    expect(log.changes).toEqual([{
      type: 'guest_count', visitId, reservationId: bookingId,
      before: { partySize: 5, guestMix: five }, after: { partySize: 7, guestMix: seven },
    }])
  })

  it('walk-in đã thanh toán vẫn sửa được; đã trả bàn thì 409', async () => {
    const { visitId } = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
    await databasePool.execute('UPDATE visits SET paid_marked_at = UTC_TIMESTAMP(3), paid_marked_by_user_id = ? WHERE id = ?', [actor.userId, visitId])
    const send = await client()
    expect((await send(`/visits/${visitId}/guests`, { version: 1, partySize: 7, guestMix: seven })).status).toBe(200)
    await closeVisit(actor, { visitId, expectedVersion: 2, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    const closed = await send(`/visits/${visitId}/guests`, { version: 3, partySize: 5, guestMix: five })
    expect(closed.status).toBe(409)
    expect(closed.body).toMatchObject({ error: { code: 'VISIT_ALREADY_CLOSED' } })
    expect((await visitRow(visitId)).guest_count).toBe(7)
  })

  it('booking vào từ Bàn chờ, giờ giữ chỗ khác giờ hẹn: vẫn sửa được số khách', async () => {
    await databasePool.execute("INSERT INTO booking_sources (organization_id, code, name) VALUES (?, 'OTHER', 'Khác')", [actor.organizationId])
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Khach cho', partySize: 5, guestMix: five, businessDate, contactChannel: 'IN_PERSON',
    }, now)
    const held = await seatWaitlistEntry(actor, {
      entryId: entry.id, expectedVersion: entry.version, tableIds: [tableId],
    }, now)
    await databasePool.execute('UPDATE table_holds SET starts_at = starts_at - INTERVAL 5 MINUTE WHERE reservation_id = ?', [held.reservationId])
    const { version } = await getBookingById(actor, held.reservationId)
    const response = await (await client())(`/bookings/${held.reservationId}/guests`, { version, partySize: 7, guestMix: seven })
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(await getBookingById(actor, held.reservationId)).toMatchObject({ partySize: 7, guestMix: seven, version: version + 1 })
    const log = await row<{ changes: unknown }>("SELECT changes FROM operation_log WHERE action = 'RESERVATION_GUESTS_UPDATED' AND entity_id = ?", held.reservationId)
    expect(log.changes).toMatchObject([{ visitId: null, reservationId: held.reservationId, before: { partySize: 5 }, after: { partySize: 7 } }])
  })

  it('hai máy cùng sửa: máy sau nhận 409, số của máy trước còn nguyên', async () => {
    const { visitId, version } = await seated()
    const send = await client()
    const responses = await Promise.all([7, 5].map((size) => send(`/visits/${visitId}/guests`, {
      version, partySize: size === 7 ? 7 : 3, guestMix: size === 7 ? seven : { ...five, local: 3 },
    })))
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409])
    expect(responses.find((response) => response.status === 409)!.body).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
    const winner = responses.find((response) => response.status === 200)!.body as { partySize: number }
    expect((await visitRow(visitId)).guest_count).toBe(winner.partySize)
  })

  it('booking đã check-in: sửa qua booking bị từ chối; không đổi gì thì không tăng phiên bản', async () => {
    const { bookingId, visitId, version } = await seated()
    const send = await client()
    const stale = await send(`/bookings/${bookingId}/guests`, { version: (await bookingRow(bookingId)).version, partySize: 7, guestMix: seven })
    expect(stale.body).toMatchObject({ error: { code: 'BOOKING_NOT_EDITABLE' } })
    const same = await send(`/visits/${visitId}/guests`, { version, partySize: 5, guestMix: five })
    expect(same.body).toMatchObject({ version })
    expect((await visitRow(visitId)).version).toBe(version)
  })

  it('kiểm dữ liệu, quyền và quán', async () => {
    const { visitId, version } = await seated()
    const send = await client()
    for (const [body, code] of [
      [{ version, partySize: 0, guestMix: five }, 'INVALID_PARTY_SIZE'],
      [{ version, partySize: 501, guestMix: five }, 'INVALID_PARTY_SIZE'],
      [{ version, partySize: 7, guestMix: five }, 'INVALID_GUEST_MIX'],
      [{ version, partySize: 7, guestMix: { ...seven, asianDetail: { chinese: 2, indian: 2, japanese: 0, korean: 0 } } }, 'INVALID_GUEST_MIX'],
      [{ partySize: 5, guestMix: five }, 'INVALID_VERSION'],
    ] as const) {
      const response = await send(`/visits/${visitId}/guests`, body)
      expect(response.status, JSON.stringify(body)).toBe(400)
      expect(response.body).toMatchObject({ error: { code } })
    }
    await databasePool.execute("UPDATE venues SET code = 'MID9' WHERE id = ?", [actor.venueId])
    expect((await send(`/visits/${visitId}/guests`, { version, partySize: 7 })).body).toMatchObject({ error: { code: 'GUEST_MIX_REQUIRED' } })
    expect((await send('/visits/999999/guests', { version, partySize: 7, guestMix: seven })).status).toBe(404)
    expect((await (await client('integration_care'))(`/visits/${visitId}/guests`, { version, partySize: 7, guestMix: seven })).status).toBe(403)
  })
})
