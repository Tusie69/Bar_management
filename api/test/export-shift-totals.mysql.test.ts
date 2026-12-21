/**
 * Yêu cầu 17/12/2026 trên database thật — bốn số toàn ca của Xuất text (`getShiftTotals`):
 *   - Tổng bàn/Tổng khách gộp booking Đã đặt/Đã tới và Walk-in (bỏ lượt đóng vì nhập sai);
 *   - Bàn hủy: mỗi lần bấm Hủy booking +1;
 *   - Bàn out: mỗi lần Nhả bàn (khách rời) +1, lượt đóng vì nhập sai không tính.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import {
  checkInBooking, closeBooking, createAndAssignBooking, createBooking, createWalkIn,
} from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import {
  getReceptionGuestCount, getShiftTotals, updateReceptionGuestCount,
} from '../src/modules/reception/guest-count.repository.js'
import { getAutoCounts, updateAutoCounts } from '../src/modules/venues/auto-counts.js'
import { updateVenueSettings } from '../src/modules/venues/venue-settings.repository.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const secondTableId = 9821
const thirdTableId = 9822

async function addTable(id: number, code: string): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES (?, ?, ?, ?, ?, ?, 'TABLE', 4, 80, 10)`,
    [id, actor.organizationId, actor.venueId, tableId, code, code],
  )
}

async function visitVersion(visitId: number): Promise<number> {
  const [rows] = await databasePool.execute<(RowDataPacket & { version: number })[]>(
    'SELECT version FROM visits WHERE id = ?', [visitId],
  )
  return Number(rows[0]!.version)
}

mysqlDescribe('Xuất text 17/12/2026: Tổng bàn/Tổng khách, Bàn hủy, Bàn out', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTable(secondTableId, 'Q2')
    await addTable(thirdTableId, 'Q3')
  })
  afterAll(async () => {
    await databasePool.execute('DELETE FROM dining_tables WHERE id IN (?, ?)', [secondTableId, thirdTableId]).catch(() => undefined)
    await clearFixture()
    await databasePool.end()
  })

  it('đếm cả ca: booking + Walk-in, huỷ booking, nhả bàn', async () => {
    expect(await getShiftTotals(actor, businessDate)).toEqual({ tables: 0, guests: 0, cancelledTables: 0, outTables: 0, walkInGuests: 0 })

    // Booking tới rồi Nhả bàn: vẫn là 1 bàn / 3 khách của ca, và +1 Bàn out.
    const arrived = await createAndAssignBooking(actor, {
      guestName: 'Khach toi', partySize: 3, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [secondTableId],
    }, now)
    await checkInBooking(actor, arrived.id, arrived.version, now)
    const [visitRows] = await databasePool.execute<(RowDataPacket & { visit_id: number })[]>(
      'SELECT visit_id FROM reservations WHERE id = ?', [arrived.id],
    )
    const bookedVisitId = Number(visitRows[0]!.visit_id)
    await closeVisit(actor, {
      visitId: bookedVisitId, expectedVersion: await visitVersion(bookedVisitId), mode: 'MANUAL', reason: 'GUEST_LEFT',
    })

    // Booking huỷ bằng nút Hủy booking: +1 Bàn hủy, không vào Tổng bàn.
    const cancelled = await createBooking(actor, {
      guestName: 'Khach huy', partySize: 9, expectedAt: `${businessDate}T22:00:00+07:00`, businessDate,
      sourceCode: 'HOTLINE',
    }, now)
    await closeBooking(actor, cancelled.id, cancelled.version, 'CANCELLED')

    // Walk-in đang ngồi: 1 bàn / 4 khách.
    await createWalkIn(actor, { tableIds: [tableId], partySize: 4, businessDate })

    // Walk-in mở nhầm rồi đóng vì nhập sai: không phải bàn của ca, cũng không phải Bàn out.
    const mistake = await createWalkIn(actor, { tableIds: [thirdTableId], partySize: 5, businessDate })
    await closeVisit(actor, {
      visitId: mistake.visitId, expectedVersion: await visitVersion(mistake.visitId), mode: 'MANUAL', reason: 'ENTRY_ERROR',
    })

    expect(await getShiftTotals(actor, businessDate)).toEqual({ tables: 2, guests: 7, cancelledTables: 1, outTables: 1, walkInGuests: 4 })

    const text = formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    expect(text).toContain('_____\nBàn Out: 1\n\nBàn Huỷ: 1')
    expect(text).toContain('Tổng bàn/ Tổng khách: 2/7')
  })

  it('21/12/2026: tắt tự đếm thì cửa sổ và text lấy số Lễ tân điền; bật lại thì về số tự đếm', async () => {
    const cancelled = await createBooking(actor, {
      guestName: 'Khach huy', partySize: 2, expectedAt: `${businessDate}T22:00:00+07:00`, businessDate,
      sourceCode: 'HOTLINE',
    }, now)
    await closeBooking(actor, cancelled.id, cancelled.version, 'CANCELLED')
    const setAuto = (autoOutCancelCount: boolean) => updateVenueSettings(actor, {
      quickTimes: ['21:00'], upcomingMinutes: 10, noShowMinutes: 30, autoOutCancelCount,
    })
    const exits = async () => (await getReceptionGuestCount(actor, businessDate)).exits
    const text = async () => formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))

    expect(await exits()).toEqual({ auto: true, outTables: 0, cancelledTables: 1 })
    // Đang tự đếm thì số gửi lên bị bỏ qua, không lưu ngầm để hiện ra lúc tắt.
    await updateReceptionGuestCount(actor, {
      businessDate, expectedVersion: 0, arrivedBefore: 1, arrivedAfter: 0, manual: { outTables: 50, cancelledTables: 60 },
    })
    expect(await exits()).toEqual({ auto: true, outTables: 0, cancelledTables: 1 })

    await setAuto(false)
    // Chưa điền là 0.
    expect(await exits()).toEqual({ auto: false, outTables: 0, cancelledTables: 0 })
    const saved = await updateReceptionGuestCount(actor, {
      businessDate, expectedVersion: 1, arrivedBefore: 1, arrivedAfter: 0, manual: { outTables: 7, cancelledTables: 3 },
    })
    expect(saved.guestCount.exits).toEqual({ auto: false, outTables: 7, cancelledTables: 3 })
    // Nút + − ngoài sơ đồ chỉ gửi số khách: hai số đã điền phải còn nguyên.
    await updateReceptionGuestCount(actor, { businessDate, expectedVersion: 2, arrivedBefore: 2, arrivedAfter: 0 })
    expect(await exits()).toEqual({ auto: false, outTables: 7, cancelledTables: 3 })
    expect(await text()).toContain('_____\nBàn Out: 7\n\nBàn Huỷ: 3')

    await setAuto(true)
    expect(await exits()).toEqual({ auto: true, outTables: 0, cancelledTables: 1 })
    expect(await text()).toContain('_____\nBàn Out: 0\n\nBàn Huỷ: 1')
  })

  it('21/12/2026: tắt từng số — ô tắt lấy số Lễ tân điền, ô còn lại vẫn tự đếm, text in đúng cửa sổ', async () => {
    await createBooking(actor, {
      guestName: 'Khach dat', partySize: 5, expectedAt: `${businessDate}T22:00:00+07:00`, businessDate,
      sourceCode: 'HOTLINE',
    }, now)
    const count = async () => getReceptionGuestCount(actor, businessDate)
    expect(await count()).toMatchObject({ bookedTables: 1, bookedGuests: 5, live: { walkInTables: 0 } })

    await updateAutoCounts(actor, { bookedTables: false, walkInTables: false, outTables: false })
    expect(await getAutoCounts(actor)).toEqual({
      bookedTables: false, bookedGuests: true, returningGuests: true, newGuests: true,
      walkInTables: false, reservedTables: true, inUseTables: true, outTables: false, cancelledTables: true,
    })
    await updateReceptionGuestCount(actor, {
      businessDate, expectedVersion: 0, arrivedBefore: 0, arrivedAfter: 0,
      // Tổng khách đặt đang tự đếm: số gửi kèm bị bỏ qua.
      manual: { bookedTables: 9, walkInTables: 4, outTables: 2, bookedGuests: 99 },
    })
    expect(await count()).toMatchObject({
      bookedTables: 9, bookedGuests: 5,
      live: { walkInTables: 4, bookedTables: 0, inUseTables: 0 },
      exits: { auto: false, outTables: 2, cancelledTables: 0 },
    })
    const text = formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    expect(text).toContain('Tổng bàn/ Tổng khách: 13/5')
    expect(text).toContain('Tổng bàn Walk-in: 4')
    expect(text).toContain('Bàn Out: 2')

    // Bật lại thì về số tự đếm; số từng gửi lúc ô còn tự đếm không được lưu ngầm.
    await updateAutoCounts(actor, { bookedTables: true, walkInTables: true, outTables: true, bookedGuests: false })
    expect(await count()).toMatchObject({ bookedTables: 1, bookedGuests: 0, live: { walkInTables: 0 } })
  })
})
