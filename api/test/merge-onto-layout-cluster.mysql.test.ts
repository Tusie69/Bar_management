/**
 * Sự cố 14/12/2026 (gam21ofhanoi.com, khoảng 22h).
 *
 * Tốp khách đặt và ngồi trên cụm sơ đồ G17 (ghế bar 19 + 20), Lễ tân ghép thêm ghế 18. Chỗ ngồi ở ghế 18
 * mang mã cụm G17 nhưng ghế 18 không được đưa vào danh sách bàn của cụm. Sơ đồ trả về bàn 18 thuộc nhóm
 * G17 trong khi G17 = [19, 20], web báo INCONSISTENT_FLOOR_GROUP và bỏ CẢ sơ đồ: Lễ tân thấy mất hết booking.
 *
 * Ở đây B3 + B4 đóng vai ghế 19 + 20, B5 đóng vai ghế 18.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import { checkInBooking, createAndAssignBooking } from '../src/modules/bookings/booking.repository.js'
import { getFloorProjection, type FloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { createLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { mergeVisitTables } from '../src/modules/visits/visit.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const b3 = 9860
const b4 = 9861
const b5 = 9862
const checkInNow = new Date(`${businessDate}T21:30:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 26_401 }

async function addTables(): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y)
     VALUES
      (?, ?, ?, ?, 'B3', 'B3', 'TABLE', 1, 0, 10, 20),
      (?, ?, ?, ?, 'B4', 'B4', 'TABLE', 1, 0, 20, 20),
      (?, ?, ?, ?, 'B5', 'B5', 'TABLE', 1, 0, 30, 20)`,
    [
      b3, actor.organizationId, actor.venueId, tableId,
      b4, actor.organizationId, actor.venueId, tableId,
      b5, actor.organizationId, actor.venueId, tableId,
    ],
  )
}

/** Đúng điều kiện web kiểm (floor-adapter.ts): bàn mang mã nhóm thì nhóm phải có và phải chứa bàn đó. */
function inconsistentTables(projection: FloorProjection): number[] {
  const groups = new Map(projection.groups.map((group) => [group.id, group]))
  return projection.tables
    .filter((table) => {
      if (table.groupId === null) return false
      const group = groups.get(table.groupId)
      return !group || !group.tableIds.includes(table.tableId)
    })
    .map((table) => table.tableId)
}

async function seatOnCluster(): Promise<{ visitId: number; clusterId: number }> {
  const cluster = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], now: checkInNow })
  const booking = await createAndAssignBooking(deviceActor, {
    guestName: 'Huy', partySize: 3, expectedAt: `${businessDate}T21:30:00+07:00`, businessDate,
    sourceCode: 'HOTLINE', tableIds: [b3, b4],
  }, new Date(`${businessDate}T20:00:00+07:00`))
  await checkInBooking(deviceActor, booking.id, booking.version, checkInNow)
  const [rows] = await databasePool.execute<(RowDataPacket & { visit_id: number })[]>(
    'SELECT visit_id FROM reservations WHERE id = ?',
    [booking.id],
  )
  return { visitId: Number(rows[0]!.visit_id), clusterId: cluster.group.groupId }
}

async function visitVersion(visitId: number): Promise<number> {
  const [rows] = await databasePool.execute<(RowDataPacket & { version: number })[]>(
    'SELECT version FROM visits WHERE id = ?',
    [visitId],
  )
  return Number(rows[0]!.version)
}

mysqlDescribe('sự cố 14/12/2026: ghép thêm bàn cho khách đang ngồi trên cụm sơ đồ', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTables()
  })
  afterAll(clearFixture)

  it('đưa bàn ghép thêm vào cụm, sơ đồ không còn nhóm lệch', async () => {
    const { visitId } = await seatOnCluster()

    await mergeVisitTables(deviceActor, {
      visitId, expectedVersion: await visitVersion(visitId), tableIds: [b3, b4, b5], capacityOverrideConfirmed: true,
    })

    const projection = await getFloorProjection(actor, businessDate, checkInNow)
    expect(inconsistentTables(projection)).toEqual([])
    const b5Row = projection.tables.find((table) => table.tableId === b5)!
    expect(b5Row.displayState).toBe('IN_USE')
    const cluster = projection.groups.find((group) => group.id === b5Row.groupId)!
    expect(cluster.origin).toBe('LAYOUT')
    expect([...cluster.tableIds].sort()).toEqual([b3, b4, b5])
    for (const id of [b3, b4]) expect(projection.tables.find((table) => table.tableId === id)!.groupId).toBe(cluster.id)
  })

  it('dữ liệu đã lệch sẵn (như bản thật lúc 22h) không làm hỏng cả sơ đồ: bàn lệch hiện như bàn đơn', async () => {
    const { visitId, clusterId } = await seatOnCluster()
    // Dựng lại đúng tình trạng trên bản thật: B5 có chỗ ngồi của khách, mang mã cụm, nhưng không thuộc cụm.
    await databasePool.execute(
      `INSERT INTO table_allocations
        (organization_id, venue_id, table_id, kind, session_no, visit_id, group_id, starts_at, business_date,
         created_by_user_id)
       VALUES (?, ?, ?, 'USAGE', 1, ?, ?, UTC_TIMESTAMP(3), ?, ?)`,
      [actor.organizationId, actor.venueId, b5, visitId, clusterId, businessDate, actor.userId],
    )

    const projection = await getFloorProjection(actor, businessDate, checkInNow)
    expect(inconsistentTables(projection)).toEqual([])
    const b5Row = projection.tables.find((table) => table.tableId === b5)!
    expect(b5Row.groupId).toBeNull()
    expect(b5Row.claim?.groupId ?? null).toBeNull()
    expect(b5Row.displayState).toBe('IN_USE')
    // Cụm và các bàn đúng của nó giữ nguyên.
    expect(projection.groups.find((group) => group.id === clusterId)?.tableIds).toEqual([b3, b4])
    expect(projection.tables.find((table) => table.tableId === b3)!.groupId).toBe(clusterId)
  })
})
