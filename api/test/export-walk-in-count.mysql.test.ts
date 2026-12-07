/**
 * Feedback 07/12/2026 (a Hưng) — dòng "Tổng bàn Walk-in" trong Xuất text, trên database thật.
 *
 * Luật đếm:
 *   1. Đếm theo LƯỢT Lễ tân mở Walk-in trong ngày nghiệp vụ, kể cả lượt đã trả bàn.
 *   2. Lượt Lễ tân đóng vì nhập sai (`ENTRY_ERROR`) không tính.
 *   3. Khách đặt bàn đã check-in KHÔNG phải Walk-in, dù họ cũng có lượt khách.
 *
 * Cùng chỗ đó kiểm luôn: booking đã tới rồi trả bàn không còn sinh mục "CHƯA GÁN BÀN".
 */
import type { RowDataPacket } from 'mysql2'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { checkInBooking, createAndAssignBooking, createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)

async function exportText(): Promise<string> {
  return formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
}

async function walkIn(): Promise<number> {
  const { visitId } = await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate })
  return visitId
}

mysqlDescribe('Xuất text: Tổng bàn Walk-in (07/12/2026)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('ngày chưa mở Walk-in nào in 0', async () => {
    expect(await exportText()).toContain('Tổng bàn Walk-in: 0')
  })

  it('đếm cả lượt đã trả bàn, bỏ lượt nhập sai, không đếm booking đã check-in', async () => {
    const left = await walkIn()
    await closeVisit(actor, { visitId: left, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })

    const mistaken = await walkIn()
    await closeVisit(actor, { visitId: mistaken, expectedVersion: 1, mode: 'MANUAL', reason: 'ENTRY_ERROR' })

    const booked = await createAndAssignBooking(actor, {
      guestName: 'Khach dat ban', partySize: 3, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [tableId],
    }, now)
    await checkInBooking(actor, booked.id, booked.version, now)

    const input = await getDailyBookingTextInput(actor, businessDate)
    expect(input.walkInCount).toBe(1)

    const text = formatDailyBookingText(input)
    expect(text).toContain('Tổng bàn đặt/ Tổng khách đặt: 1/3\nTổng bàn Walk-in: 1\n')
  })

  it('lượt Walk-in đang mở được đếm', async () => {
    await walkIn()
    expect((await getDailyBookingTextInput(actor, businessDate)).walkInCount).toBe(1)
  })

  it('booking đã tới rồi trả bàn không sinh mục CHƯA GÁN BÀN', async () => {
    const booked = await createAndAssignBooking(actor, {
      guestName: 'Khach da ve', partySize: 2, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [tableId],
    }, now)
    await checkInBooking(actor, booked.id, booked.version, now)
    const [rows] = await databasePool.execute<(RowDataPacket & { visit_id: number })[]>(
      'SELECT visit_id FROM reservations WHERE id = ?', [booked.id],
    )
    await closeVisit(actor, { visitId: Number(rows[0]!.visit_id), expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })

    const text = await exportText()
    expect(text).not.toContain('CHƯA GÁN BÀN')
    expect(text).not.toContain('Khach da ve')
    expect(text).toContain('Tổng bàn đặt/ Tổng khách đặt: 1/2')
  })
})
