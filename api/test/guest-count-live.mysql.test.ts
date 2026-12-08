/**
 * Feedback 08/12/2026 (a Hưng) trên database thật:
 *   - cửa sổ Đếm khách có thêm ô N (`newGuests`), lưu và đọc lại như ô O;
 *   - ba số tự đếm theo tốp khách: Walk-in, Đã đặt (khách đặt chưa tới đang giữ bàn), Đang sử dụng;
 *   - Xuất text lấy nguyên số của cửa sổ Đếm khách và ba số tự đếm;
 *   - bàn RETIRED (vd. A7) không còn dòng trong text.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { checkInBooking, createAndAssignBooking, createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import {
  getLiveTableCounts,
  getReceptionGuestCount,
  updateReceptionGuestCount,
} from '../src/modules/reception/guest-count.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const secondTableId = 9811
const thirdTableId = 9812

async function addTable(id: number, code: string): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES (?, ?, ?, ?, ?, ?, 'TABLE', 4, 80, 10)`,
    [id, actor.organizationId, actor.venueId, tableId, code, code],
  )
}

async function book(guestName: string, tableIds: number[]) {
  return createAndAssignBooking(actor, {
    guestName, partySize: 2, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate,
    sourceCode: 'HOTLINE', tableIds,
  }, now)
}

mysqlDescribe('Đếm khách 08/12/2026: ô N, ba số tự đếm, text, bàn RETIRED', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTable(secondTableId, 'P2')
    await addTable(thirdTableId, 'P3')
  })
  afterAll(async () => {
    await databasePool.execute('DELETE FROM dining_tables WHERE id IN (?, ?)', [secondTableId, thirdTableId]).catch(() => undefined)
    await clearFixture()
    await databasePool.end()
  })

  it('lưu và đọc lại ô Chưa từng đặt bàn (N)', async () => {
    const empty = await getReceptionGuestCount(actor, businessDate)
    expect(empty.newGuests).toBe(0)
    await updateReceptionGuestCount({ ...actor, authSessionId: null } as never, {
      businessDate, expectedVersion: 0,
      arrivedBefore: 1, arrivedAfter: 2, arrivedTotal: 3, bookedTables: 4, bookedGuests: 5,
      returningGuests: 6, newGuests: 7,
    })
    const saved = await getReceptionGuestCount(actor, businessDate)
    expect(saved).toMatchObject({ returningGuests: 6, newGuests: 7, version: 1 })
  })

  it('đếm theo tốp: cụm hai bàn của một booking là 1 bàn Đã đặt; khách tới thì sang Đang sử dụng', async () => {
    const group = await book('Khach cum', [secondTableId, thirdTableId])
    const single = await book('Khach le', [tableId])
    expect(await getLiveTableCounts(actor, businessDate)).toEqual({ walkInTables: 0, bookedTables: 2, inUseTables: 0 })

    await checkInBooking(actor, single.id, single.version, now)
    expect(await getLiveTableCounts(actor, businessDate)).toEqual({ walkInTables: 0, bookedTables: 1, inUseTables: 1 })
    expect(group.id).toBeGreaterThan(0)
  })

  it('Walk-in đang ngồi tính cả Walk-in lẫn Đang sử dụng', async () => {
    await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate })
    expect(await getLiveTableCounts(actor, businessDate)).toEqual({ walkInTables: 1, bookedTables: 0, inUseTables: 1 })
  })

  it('Xuất text in số của cửa sổ Đếm khách và ba số tự đếm', async () => {
    await book('Khach dat', [secondTableId])
    await createWalkIn(actor, { tableIds: [tableId], partySize: 3, businessDate })
    await updateReceptionGuestCount({ ...actor, authSessionId: null } as never, {
      businessDate, expectedVersion: 0,
      arrivedBefore: 8, arrivedAfter: 0, arrivedTotal: 8, bookedTables: 2, bookedGuests: 6,
      returningGuests: 1, newGuests: 5,
    })
    const text = formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    expect(text).toContain([
      'Khách vào trước 21:30: 8',
      'Khách vào sau 21:30: 0',
      'Tổng bàn đặt/ Tổng khách đặt: 2/6',
      'Tổng bàn Walk-in: 1',
      'Tổng bàn Đã đặt: 1',
      'Tổng bàn Đang sử dụng: 1',
      'Bàn khách từng đặt bàn O: 1',
      'Bàn khách chưa từng đặt bàn N: 5',
      'Tổng khách đã đến: 8',
    ].join('\n'))
  })

  it('bàn RETIRED không còn dòng trong text', async () => {
    expect(formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))).toContain('-P3:')
    await databasePool.execute(`UPDATE dining_tables SET status = 'RETIRED' WHERE id = ?`, [thirdTableId])
    expect(formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))).not.toContain('-P3:')
  })
})
