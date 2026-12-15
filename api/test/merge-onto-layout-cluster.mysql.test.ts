/**
 * Sự cố 14/12/2026 (gam21ofhanoi.com, khoảng 22h).
 *
 * Tốp khách đặt và ngồi trên cụm sơ đồ G17 (ghế bar 19 + 20), Lễ tân ghép thêm ghế 18. Chỗ ngồi ở ghế 18
 * mang mã cụm G17 nhưng ghế 18 không được đưa vào danh sách bàn của cụm. Sơ đồ trả về bàn 18 thuộc nhóm
 * G17 trong khi G17 = [19, 20], web báo INCONSISTENT_FLOOR_GROUP và bỏ CẢ sơ đồ: Lễ tân thấy mất hết booking.
 *
 * Ở đây B3 + B4 đóng vai ghế 19 + 20, B5 đóng vai ghế 18.
 *
 * HF-1412: ghép thêm bàn ngoài cụm chuyển khách sang một nhóm tạm mới (như đặt bàn "cụm + bàn lẻ"); cụm sơ đồ
 * giữ nguyên. Không thêm bàn vào cụm: cách đó vướng luật của cụm (một khách mỗi cụm, kể cả booking phiên khác)
 * nên ghép bị từ chối, và hoàn tác để lại bàn thừa trong cụm.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import { checkInBooking, createAndAssignBooking, mergeBookingTables } from '../src/modules/bookings/booking.repository.js'
import { compensateOperation, getUndoState } from '../src/modules/operations/operation.repository.js'
import { getFloorProjection, type FloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { createLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { mergeVisitTables, moveVisit } from '../src/modules/visits/visit.repository.js'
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
      (?, ?, ?, ?, 'B3', 'B3', 'TABLE', 2, 0, 10, 20),
      (?, ?, ?, ?, 'B4', 'B4', 'TABLE', 2, 0, 20, 20),
      (?, ?, ?, ?, 'B5', 'B5', 'TABLE', 1, 0, 30, 20)`,
    [
      b3, actor.organizationId, actor.venueId, tableId,
      b4, actor.organizationId, actor.venueId, tableId,
      b5, actor.organizationId, actor.venueId, tableId,
    ],
  )
}

/** Bất biến dữ liệu: chỗ giữ / ngồi đang mở mang mã cụm sơ đồ thì bàn phải thuộc cụm đó. */
async function strayClusterAllocations(): Promise<number[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number })[]>(
    `SELECT a.table_id FROM table_allocations a
     JOIN table_groups g ON g.venue_id = a.venue_id AND g.id = a.group_id
     WHERE a.venue_id = ? AND a.released_at IS NULL AND g.origin = 'LAYOUT' AND g.dissolved_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM table_group_members m WHERE m.venue_id = a.venue_id AND m.group_id = a.group_id
                         AND m.table_id = a.table_id AND m.left_at IS NULL)`,
    [actor.venueId],
  )
  return rows.map((row) => Number(row.table_id))
}

async function clusterMembers(clusterId: number): Promise<number[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number })[]>(
    'SELECT table_id FROM table_group_members WHERE venue_id = ? AND group_id = ? AND left_at IS NULL ORDER BY table_id',
    [actor.venueId, clusterId],
  )
  return rows.map((row) => Number(row.table_id))
}

async function openGroups(where: string, id: number): Promise<Array<{ tableId: number; groupId: number | null; origin: string | null }>> {
  const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number; group_id: number | null; origin: string | null })[]>(
    `SELECT a.table_id, a.group_id, g.origin FROM table_allocations a
     LEFT JOIN table_groups g ON g.venue_id = a.venue_id AND g.id = a.group_id
     WHERE a.venue_id = ? AND a.released_at IS NULL AND a.${where} = ? ORDER BY a.table_id`,
    [actor.venueId, id],
  )
  return rows.map((row) => ({ tableId: Number(row.table_id), groupId: row.group_id === null ? null : Number(row.group_id), origin: row.origin }))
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

  it('khách chuyển sang nhóm tạm mới gồm cả ba bàn, cụm giữ nguyên, sơ đồ không lệch', async () => {
    const { visitId, clusterId } = await seatOnCluster()

    await mergeVisitTables(deviceActor, {
      visitId, expectedVersion: await visitVersion(visitId), tableIds: [b3, b4, b5], capacityOverrideConfirmed: true,
    })

    expect(await strayClusterAllocations()).toEqual([])
    expect(await clusterMembers(clusterId)).toEqual([b3, b4])
    const seats = await openGroups('visit_id', visitId)
    expect(seats.map((seat) => seat.tableId)).toEqual([b3, b4, b5])
    expect(new Set(seats.map((seat) => seat.groupId)).size).toBe(1)
    expect(seats[0]!.origin).toBe('CLAIM')

    const projection = await getFloorProjection(actor, businessDate, checkInNow)
    expect(inconsistentTables(projection)).toEqual([])
    const claimGroup = projection.groups.find((group) => group.id === seats[0]!.groupId)!
    expect([...claimGroup.tableIds].sort()).toEqual([b3, b4, b5])
    for (const id of [b3, b4, b5]) {
      expect(projection.tables.find((table) => table.tableId === id)!.displayState).toBe('IN_USE')
    }
  })

  it('cụm còn booking phiên 2 trong tối vẫn ghép thêm được (trước đây TABLE_GROUP_MULTIPLE_CLAIMS)', async () => {
    const { visitId, clusterId } = await seatOnCluster()
    await createAndAssignBooking(deviceActor, {
      guestName: 'Phien hai', partySize: 2, expectedAt: `${businessDate}T23:30:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [b3, b4], sessionNo: 2,
    }, checkInNow)

    await mergeVisitTables(deviceActor, {
      visitId, expectedVersion: await visitVersion(visitId), tableIds: [b3, b4, b5], capacityOverrideConfirmed: true,
    })

    expect(await strayClusterAllocations()).toEqual([])
    expect(await clusterMembers(clusterId)).toEqual([b3, b4])
    expect(inconsistentTables(await getFloorProjection(actor, businessDate, checkInNow))).toEqual([])
  })

  it('hoàn tác ghép thêm: khách về lại hai bàn, cụm không có bàn thừa', async () => {
    const { visitId, clusterId } = await seatOnCluster()
    await mergeVisitTables(deviceActor, {
      visitId, expectedVersion: await visitVersion(visitId), tableIds: [b3, b4, b5], capacityOverrideConfirmed: true,
    })

    await compensateOperation(deviceActor, (await getUndoState(deviceActor)).undo!.operationId, 'undo')

    expect((await openGroups('visit_id', visitId)).map((seat) => seat.tableId)).toEqual([b3, b4])
    expect(await clusterMembers(clusterId)).toEqual([b3, b4])
    expect(await strayClusterAllocations()).toEqual([])
    expect(inconsistentTables(await getFloorProjection(actor, businessDate, checkInNow))).toEqual([])
  })

  it('ghép thêm bàn cho BOOKING chưa tới trên cụm, rồi check-in: không có chỗ giữ / ngồi lệch cụm', async () => {
    const cluster = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], now: checkInNow })
    const booking = await createAndAssignBooking(deviceActor, {
      guestName: 'Huy', partySize: 3, expectedAt: `${businessDate}T22:30:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [b3, b4],
    }, checkInNow)

    const merged = await mergeBookingTables(deviceActor, booking.id, booking.version, [b3, b4, b5], true)

    expect(await strayClusterAllocations()).toEqual([])
    expect(await clusterMembers(cluster.group.groupId)).toEqual([b3, b4])
    expect([...merged.group.tableIds].sort()).toEqual([b3, b4, b5])
    expect(inconsistentTables(await getFloorProjection(actor, businessDate, checkInNow))).toEqual([])

    await checkInBooking(deviceActor, booking.id, merged.booking.version, checkInNow)
    expect(await strayClusterAllocations()).toEqual([])
    expect(inconsistentTables(await getFloorProjection(actor, businessDate, checkInNow))).toEqual([])
  })

  it('ghép trong cụm (không thêm bàn ngoài cụm) vẫn giữ mã cụm', async () => {
    const { visitId, clusterId } = await seatOnCluster()
    await mergeVisitTables(deviceActor, {
      visitId, expectedVersion: await visitVersion(visitId), tableIds: [b3, b4], capacityOverrideConfirmed: true,
    }).catch(() => undefined)
    expect((await openGroups('visit_id', visitId)).every((seat) => seat.groupId === clusterId)).toBe(true)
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

  it('REC-BUG-022: hoàn tác chuyển khách rời cụm sơ đồ dùng lại cụm sơ đồ, không lập cụm tạm thừa', async () => {
    const { visitId } = await seatOnCluster()
    const seatedGroups = async () => {
      const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number; group_id: number | null; origin: string | null })[]>(
        `SELECT a.table_id, a.group_id, g.origin FROM table_allocations a
         LEFT JOIN table_groups g ON g.id = a.group_id
         WHERE a.visit_id = ? AND a.kind = 'USAGE' AND a.released_at IS NULL ORDER BY a.table_id`,
        [visitId],
      )
      return rows.map((row) => [Number(row.table_id), Number(row.group_id), row.origin])
    }
    const before = await seatedGroups()
    expect(before.map((row) => row[2])).toEqual(['LAYOUT', 'LAYOUT'])

    await moveVisit(deviceActor, { visitId, expectedVersion: await visitVersion(visitId), tableIds: [tableId] })
    await compensateOperation(deviceActor, (await getUndoState(deviceActor)).undo!.operationId, 'undo')

    expect(await seatedGroups()).toEqual(before)
    const [claims] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM table_groups WHERE venue_id = ? AND origin = 'CLAIM' AND dissolved_at IS NULL",
      [actor.venueId],
    )
    expect(claims).toHaveLength(0)
  })
})
