/**
 * 15/12/2026 — báo cáo kiểm tra module Lễ tân:
 *   - REC-BUG-007: cụm ghép đang ngồi tối nay không in sang text Zalo của ngày mai;
 *   - REC-BUG-008: nhật ký xuất SĐT chỉ ghi cho booking thật sự in ra text;
 *   - HF-1412: phiên 2 mang mã một cụm không chứa bàn được gỡ trên sơ đồ, dù phiên 1 bình thường;
 *   - HF-1412: `claimGroupForTables` không dùng lại mã một cụm đã tan.
 */
import type { RowDataPacket } from 'mysql2'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import {
  checkInBooking, closeBooking, createAndAssignBooking, createWalkIn,
} from '../src/modules/bookings/booking.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import type { SessionNo } from '../src/modules/tables/table-occupancy.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const b2 = 9870
const c3 = 9871
const nextDay = '2030-10-25'
const now = new Date(`${businessDate}T19:00:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 25_701 }

async function addTables(): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y)
     VALUES (?, ?, ?, ?, 'B2', 'B2', 'TABLE', 4, 0, 10, 20), (?, ?, ?, ?, 'C3', 'C3', 'TABLE', 4, 0, 20, 20)`,
    [b2, actor.organizationId, actor.venueId, tableId, c3, actor.organizationId, actor.venueId, tableId],
  )
}

function book(tableIds: number[], sessionNo: SessionNo, guestName: string, time: string, phoneNumber?: string) {
  return createAndAssignBooking(deviceActor, {
    guestName, partySize: 2, expectedAt: `${businessDate}T${time}:00+07:00`, businessDate,
    sourceCode: 'HOTLINE', tableIds, sessionNo, ...(phoneNumber ? { phoneNumber } : {}),
  }, now)
}

async function holdGroupOf(reservationId: number): Promise<number | null> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT a.group_id FROM table_allocations a JOIN table_holds h ON h.id = a.hold_id
     WHERE h.reservation_id = ? AND a.released_at IS NULL LIMIT 1`,
    [reservationId],
  )
  return rows[0]?.group_id === null || rows[0] === undefined ? null : Number(rows[0].group_id)
}

mysqlDescribe('báo cáo Lễ tân 15/12: xuất Zalo và nhóm trên sơ đồ', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTables()
  })
  afterAll(clearFixture)

  it('REC-BUG-007: cụm ghép đang ngồi tối nay không in gộp vào text ngày mai', async () => {
    await createWalkIn(deviceActor, { guestName: 'Khach ghep', partySize: 4, businessDate, tableIds: [tableId, b2] })

    const tonight = formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    const tomorrow = formatDailyBookingText(await getDailyBookingTextInput(actor, nextDay))
    expect(tonight).toContain('A1+B2')
    expect(tomorrow).not.toContain('A1+B2')
  })

  it('REC-BUG-008: booking đã huỷ không bị ghi là đã xuất SĐT', async () => {
    const kept = await book([tableId], 1, 'Khach giu', '21:00', '0901234567')
    const cancelled = await book([b2], 1, 'Khach huy', '21:30', '0907654321')
    await closeBooking(deviceActor, cancelled.id, cancelled.version, 'CANCELLED')

    await getDailyBookingTextInput(deviceActor, businessDate, { includePhone: true })

    const [audit] = await databasePool.execute<RowDataPacket[]>(
      `SELECT entity_id FROM operation_log WHERE action = 'CUSTOMER_PHONE_EXPORT' AND entity_type = 'reservation'`,
    )
    expect(audit.map((row) => Number(row.entity_id))).toEqual([kept.id])
  })

  it('HF-1412: phiên 2 mang mã cụm không chứa bàn được gỡ dù phiên 1 của bàn bình thường', async () => {
    await book([tableId], 1, 'Phien mot', '20:00')
    const second = await book([tableId], 2, 'Phien hai', '23:00')
    const other = await book([b2, c3], 1, 'Cum khac', '22:00')
    const otherGroup = (await holdGroupOf(other.id))!
    // Dữ liệu lệch như sự cố 14/12: chỗ giữ phiên 2 của A1 mang mã cụm B2+C3.
    await databasePool.execute(
      `UPDATE table_allocations a JOIN table_holds h ON h.id = a.hold_id SET a.group_id = ?
       WHERE h.reservation_id = ? AND a.released_at IS NULL`,
      [otherGroup, second.id],
    )

    const projection = await getFloorProjection(actor, businessDate, now)
    const a1 = projection.tables.find((table) => table.tableId === tableId)!
    const session2 = a1.sessions.find((session) => session.sessionNo === 2)!
    expect(session2.claim.groupId).toBeNull()
    expect(projection.groups.find((group) => group.id === otherGroup)?.tableIds).toEqual([b2, c3])
  })

  it('HF-1412: check-in không dùng lại mã một cụm đã tan', async () => {
    const booking = await book([tableId, b2], 1, 'Hai ban', '21:00')
    const staleGroup = (await holdGroupOf(booking.id))!
    await databasePool.execute(
      'UPDATE table_groups SET dissolved_at = GREATEST(formed_at, UTC_TIMESTAMP(3)), dissolved_by_user_id = ? WHERE id = ?',
      [actor.userId, staleGroup],
    )

    await checkInBooking(deviceActor, booking.id, booking.version, now)

    const [rows] = await databasePool.execute<RowDataPacket[]>(
      `SELECT DISTINCT a.group_id, g.dissolved_at FROM table_allocations a
       JOIN reservations r ON r.visit_id = a.visit_id
       LEFT JOIN table_groups g ON g.id = a.group_id
       WHERE r.id = ? AND a.kind = 'USAGE' AND a.released_at IS NULL`,
      [booking.id],
    )
    expect(rows).toHaveLength(1)
    expect(Number(rows[0]!.group_id)).not.toBe(staleGroup)
    expect(rows[0]!.dissolved_at).toBeNull()
  })
})
