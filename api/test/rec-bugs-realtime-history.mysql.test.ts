/**
 * 15/12/2026 — báo cáo kiểm tra module Lễ tân:
 *   - REC-BUG-002: check-in phải tăng `venues.change_seq` và ghi nhật ký, để máy Lễ tân khác nhận realtime;
 *   - REC-BUG-012: lịch sử khách phải hiện bàn của booking đã check-in, không phải "Chưa ghi bàn".
 */
import type { RowDataPacket } from 'mysql2'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import { checkInBooking, createAndAssignBooking } from '../src/modules/bookings/booking.repository.js'
import { getCustomerLookupHistory } from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 25_601 }

function book(guestName = 'Anh Bao') {
  return createAndAssignBooking(deviceActor, {
    guestName, phoneNumber: '0900000012', partySize: 2, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate,
    sourceCode: 'HOTLINE', tableIds: [tableId],
  }, now)
}

async function changeSeq(): Promise<number> {
  const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT change_seq FROM venues WHERE id = ?', [actor.venueId])
  return Number(rows[0]!.change_seq)
}

mysqlDescribe('báo cáo Lễ tân 15/12: realtime check-in và lịch sử khách', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('REC-BUG-002: check-in booking không có khách chờ vẫn tăng change_seq và ghi nhật ký', async () => {
    const booking = await book()
    const before = await changeSeq()

    await checkInBooking(deviceActor, booking.id, booking.version, now)

    expect(await changeSeq()).toBe(before + 1)
    const [logs] = await databasePool.execute<RowDataPacket[]>(
      `SELECT change_seq, entity_id, entity_version_before, entity_version_after FROM operation_log
       WHERE venue_id = ? AND action = 'RESERVATION_CHECKED_IN'`,
      [actor.venueId],
    )
    expect(logs).toHaveLength(1)
    expect(Number(logs[0]!.change_seq)).toBe(before + 1)
    expect(Number(logs[0]!.entity_id)).toBe(booking.id)
    expect(Number(logs[0]!.entity_version_after)).toBe(Number(logs[0]!.entity_version_before) + 1)
  })

  it('REC-BUG-012: lịch sử khách hiện đúng bàn của booking đã check-in', async () => {
    const booking = await book()
    const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT customer_id FROM reservations WHERE id = ?', [booking.id])
    const customerId = Number(rows[0]!.customer_id)

    await checkInBooking(deviceActor, booking.id, booking.version, now)

    const { history } = await getCustomerLookupHistory(actor, customerId)
    const reservation = history.find((entry) => entry.kind === 'RESERVATION')!
    const visit = history.find((entry) => entry.kind === 'VISIT')!
    expect(reservation.tables).toEqual([{ id: tableId, code: 'A1' }])
    expect(visit.tables).toEqual([{ id: tableId, code: 'A1' }])
  })
})
