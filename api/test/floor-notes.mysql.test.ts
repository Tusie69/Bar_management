/** Yêu cầu 29/12/2026 — ghi chú của bàn đi cùng sơ đồ: Lễ tân thấy từ lúc đặt, Phục vụ thấy khi khách đã ngồi. */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date('2030-10-24T19:00:00+07:00'),
}))

import { databasePool } from '../src/database/pool.js'
import { checkInBooking, createAndAssignBooking, createBooking, createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { toWaiterFloorProjection } from '../src/modules/tables/waiter-floor-projection.js'
import { createWaitlistEntry, seatWaitlistEntry } from '../src/modules/waitlist/waitlist.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const NOTE = 'Khách ngồi gần sân khấu\nmang bánh lúc 22:00'

const book = (note?: string) => createAndAssignBooking(actor, {
  guestName: 'Khach thu', partySize: 2, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate,
  sourceCode: 'HOTLINE', tableIds: [tableId], ...(note === undefined ? {} : { note }),
})

/** Ghi chú trên ô bàn, trên phiên và trên sơ đồ Phục vụ. */
async function notes() {
  const floor = await getFloorProjection(actor, businessDate)
  const table = floor.tables.find((item) => item.tableId === tableId)!
  const waiter = toWaiterFloorProjection(floor).tables.find((item) => item.tableId === tableId)!
  return {
    reception: table.claim?.note,
    session: table.sessions[0]?.claim.note,
    waiter: waiter.claim?.note,
    waiterState: waiter.displayState,
  }
}

mysqlDescribe('Ghi chú trên sơ đồ bàn (MySQL)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('booking: Lễ tân thấy ghi chú, Phục vụ chưa thấy; khách ngồi rồi thì cả hai thấy', async () => {
    const booking = await book(NOTE)
    expect(await notes()).toEqual({ reception: NOTE, session: NOTE, waiter: undefined, waiterState: 'EMPTY' })
    await checkInBooking(actor, booking.id, booking.version)
    expect(await notes()).toEqual({ reception: NOTE, session: NOTE, waiter: NOTE, waiterState: 'IN_USE' })
  })

  it('khách Bàn chờ: ghi chú theo khách vào bàn', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Khach cho', partySize: 2, businessDate, contactChannel: 'IN_PERSON', note: 'Dị ứng đậu phộng',
    })
    await seatWaitlistEntry(actor, { entryId: entry.id, expectedVersion: entry.version, tableIds: [tableId], arrived: true })
    expect(await notes()).toMatchObject({ reception: 'Dị ứng đậu phộng', waiter: 'Dị ứng đậu phộng' })
  })

  it('đặt trước vào Bàn chờ không kèm ghi chú mới: dùng ghi chú của booking', async () => {
    const booking = await createBooking(actor, {
      guestName: 'Khach thu', partySize: 2, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', note: NOTE,
    })
    const entry = await createWaitlistEntry(actor, {
      kind: 'ADVANCE_RESERVATION', reservationId: booking.id, businessDate, contactChannel: 'IN_PERSON',
    })
    await seatWaitlistEntry(actor, { entryId: entry.id, expectedVersion: entry.version, tableIds: [tableId], arrived: false })
    expect(await notes()).toEqual({ reception: NOTE, session: NOTE, waiter: undefined, waiterState: 'EMPTY' })
  })

  it('không ghi chú, ghi chú trống hoặc khách vãng lai: không có gì', async () => {
    const booking = await book()
    expect(await notes()).toMatchObject({ reception: null, session: null })
    await databasePool.execute("UPDATE reservations SET note = '   ' WHERE id = ?", [booking.id])
    expect(await notes()).toMatchObject({ reception: null })
    await resetFixture()
    await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
    expect(await notes()).toMatchObject({ reception: null, waiter: null })
  })

  it('số điện thoại cũ còn trong ghi chú luôn bị che; database giữ nguyên', async () => {
    const booking = await book('Gọi lại')
    await databasePool.execute("UPDATE reservations SET note = 'Gọi lại 0900000123' WHERE id = ?", [booking.id])
    await checkInBooking(actor, booking.id, booking.version)
    const seen = await notes()
    expect(seen).toMatchObject({ reception: 'Gọi lại •••• ••• 123', waiter: 'Gọi lại •••• ••• 123' })
    const [stored] = await databasePool.execute<RowDataPacket[]>('SELECT note FROM reservations WHERE id = ?', [booking.id])
    expect(stored[0]!.note).toBe('Gọi lại 0900000123')
  })
})
