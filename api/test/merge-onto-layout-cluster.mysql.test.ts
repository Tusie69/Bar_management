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
import { checkInBooking, createAndAssignBooking, createWalkIn, mergeBookingTables } from '../src/modules/bookings/booking.repository.js'
import { compensateOperation, getUndoState } from '../src/modules/operations/operation.repository.js'
import { getFloorProjection, type FloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { createLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { splitTableGroup } from '../src/modules/tables/table-split.repository.js'
import { mergeVisitTables, moveVisit } from '../src/modules/visits/visit.repository.js'
import { actor, businessDate, clearFixture, foreignTableId, initializeFixture, otherVenueId, resetFixture, tableId } from './support/integration-fixture.js'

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

async function bookSessionTwo(): Promise<void> {
  await createAndAssignBooking(deviceActor, {
    guestName: 'Phien hai', partySize: 2, expectedAt: `${businessDate}T23:30:00+07:00`, businessDate,
    sourceCode: 'HOTLINE', tableIds: [b3, b4], sessionNo: 2,
  }, checkInNow)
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

  it.each([false, true])('protects default layout across dates (legacy=%s)', async (legacy) => {
    const { visitId, clusterId } = await seatOnCluster()
    await databasePool.execute('UPDATE table_groups SET day_business_date = NULL WHERE id = ?', [clusterId])
    await databasePool.execute('UPDATE table_group_members SET day_business_date = NULL WHERE group_id = ?', [clusterId])
    if (!legacy) {
      await databasePool.execute('DELETE FROM table_group_day_plans WHERE venue_id = ?', [actor.venueId])
      const tomorrow = new Date(Date.parse(businessDate) + 86400000).toISOString().slice(0, 10)
      await createAndAssignBooking(deviceActor, {
        guestName: 'Tomorrow', partySize: 2, expectedAt: tomorrow + 'T21:30:00+07:00', businessDate: tomorrow,
        sourceCode: 'HOTLINE', tableIds: [b3, b4],
      }, checkInNow)
    }
    await splitTableGroup(deviceActor, { groupId: clusterId, owner: { kind: 'VISIT', id: visitId }, keepTableIds: [b3] })
    expect(await clusterMembers(clusterId)).toEqual([b3, b4])
    const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT group_id FROM table_allocations WHERE venue_id = ? AND released_at IS NULL AND hold_id IS NOT NULL', [actor.venueId])
    expect(rows.map((r) => Number(r.group_id))).toEqual(legacy ? [] : [clusterId, clusterId])
    expect((await getFloorProjection(actor, businessDate, checkInNow)).groups.find((g) => g.id === clusterId)).toBeUndefined()
  })

  it('preserves session 2 when splitting the only hold on a cluster', async () => {
    const cluster = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], now: checkInNow })
    await createAndAssignBooking(deviceActor, {
      guestName: 'Phien hai', partySize: 2, expectedAt: `${businessDate}T23:30:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [b3, b4], sessionNo: 2,
    }, checkInNow)
    await splitTableGroup(deviceActor, { groupId: cluster.group.groupId, keepTableIds: [b3] })
    const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number; session_no: number })[]>(
      'SELECT table_id, session_no FROM table_allocations WHERE venue_id = ? AND released_at IS NULL', [actor.venueId],
    )
    expect(rows.map((row) => ({ tableId: Number(row.table_id), sessionNo: row.session_no }))).toEqual([{ tableId: b3, sessionNo: 2 }])
  })

  it('refuses an unrelated owner and an owner from another venue', async () => {
    const { visitId, clusterId } = await seatOnCluster()
    const unrelated = await createWalkIn(actor, { guestName: 'Other', partySize: 1, businessDate, tableIds: [tableId] })
    const foreign = await createWalkIn({ ...actor, venueId: otherVenueId }, { guestName: 'Foreign', partySize: 1, businessDate, tableIds: [foreignTableId] })
    for (const id of [unrelated.visitId, foreign.visitId]) {
      await expect(splitTableGroup(deviceActor, { groupId: clusterId, keepTableIds: [b3], owner: { kind: 'VISIT', id } }))
        .rejects.toMatchObject({ code: 'GROUP_NOT_FOUND' })
    }
    await expect(splitTableGroup({ ...deviceActor, venueId: otherVenueId }, { groupId: clusterId, keepTableIds: [b3], owner: { kind: 'VISIT', id: visitId } }))
      .rejects.toMatchObject({ code: 'GROUP_NOT_FOUND' })
    expect((await openGroups('visit_id', visitId)).map((row) => row.tableId)).toEqual([b3, b4])
  })

  it.each([b3, b4, b5])('projects and splits the expanded claim from table %s', async (selectedTableId) => {
    const { visitId, clusterId } = await seatOnCluster()
    const merged = await mergeVisitTables(deviceActor, {
      visitId, expectedVersion: await visitVersion(visitId), tableIds: [b3, b4, b5], capacityOverrideConfirmed: true,
    })
    const projection = await getFloorProjection(actor, businessDate, checkInNow)
    for (const id of [b3, b4, b5]) {
      const table = projection.tables.find((row) => row.tableId === id)!
      expect(table.claim).toMatchObject({ groupId: merged.group.id, groupMemberTableIds: [b3, b4, b5] })
      expect(table.sessions[0]!.claim).toMatchObject({ groupId: merged.group.id, groupMemberTableIds: [b3, b4, b5] })
    }
    const claim = projection.tables.find((row) => row.tableId === selectedTableId)!.claim!
    await splitTableGroup(deviceActor, { groupId: claim.groupId!, keepTableIds: [b3, b4] })
    expect(await clusterMembers(clusterId)).toEqual([b3, b4])
    expect((await openGroups('visit_id', visitId)).map((row) => row.tableId)).toEqual([b3, b4])
  })

  it.each([false, true].flatMap((isDefault) => [1, 2].flatMap((sessionNo) => [1, 2].map((keepCount) => ({ isDefault, sessionNo, keepCount })))))('splits only session $sessionNo, retaining $keepCount tables (default=$isDefault)', async ({ isDefault, sessionNo, keepCount }) => {
    const cluster = await createLayoutGroup(deviceActor, { tableIds: [b3, b4, b5], now: checkInNow })
    const groupId = cluster.group.groupId
    if (isDefault) {
      await databasePool.execute('UPDATE table_groups SET day_business_date = NULL WHERE id = ?', [groupId])
      await databasePool.execute('UPDATE table_group_members SET day_business_date = NULL WHERE group_id = ?', [groupId])
      await databasePool.execute('DELETE FROM table_group_day_plans WHERE venue_id = ?', [actor.venueId])
    }
    const first = await createAndAssignBooking(deviceActor, {
      guestName: 'Phien mot', partySize: 3, expectedAt: `${businessDate}T21:30:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [b3, b4, b5], sessionNo: 1,
    }, checkInNow)
    await checkInBooking(deviceActor, first.id, first.version, checkInNow)
    await createAndAssignBooking(deviceActor, {
      guestName: 'Phien hai', partySize: 2, expectedAt: `${businessDate}T23:30:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [b3, b4, b5], sessionNo: 2,
    }, checkInNow)
    const read = async () => (await databasePool.execute<(RowDataPacket & { id: number; table_id: number; visit_id: number | null; hold_id: number | null; group_id: number | null; session_no: number })[]>(
      'SELECT id, table_id, visit_id, hold_id, group_id, session_no FROM table_allocations WHERE venue_id = ? AND released_at IS NULL ORDER BY session_no, table_id', [actor.venueId],
    ))[0]
    const before = await read()
    const selected = before.find((row) => row.session_no === sessionNo)!
    const owner = selected.visit_id ? { kind: 'VISIT' as const, id: Number(selected.visit_id) } : { kind: 'HOLD' as const, id: Number(selected.hold_id) }
    const keepTableIds = [b3, b4].slice(0, keepCount)
    await expect(splitTableGroup(deviceActor, { groupId, keepTableIds })).rejects.toMatchObject({ code: 'GROUP_STATE_INCONSISTENT' })
    await expect(splitTableGroup(deviceActor, { groupId, keepTableIds, owner: { ...owner, id: 99999999 } })).rejects.toMatchObject({ code: 'GROUP_NOT_FOUND' })
    const outcome = await splitTableGroup(deviceActor, { groupId, keepTableIds, owner })
    const after = await read()
    expect(after.filter((row) => row.session_no !== sessionNo)).toEqual(before.filter((row) => row.session_no !== sessionNo))
    const kept = after.filter((row) => row.session_no === sessionNo)
    expect(kept.map((row) => Number(row.table_id))).toEqual(keepTableIds)
    expect(kept.every((row) => (row.group_id === null ? null : Number(row.group_id)) === (outcome.group?.id ?? null))).toBe(true)
    expect(await clusterMembers(groupId)).toEqual([b3, b4, b5])
    expect(outcome.group === null).toBe(keepCount === 1)
    if (sessionNo === 1 && keepCount === 1) {
      const floor = await getFloorProjection(actor, businessDate, checkInNow)
      const table = floor.tables.find((r) => r.tableId === b3)!
      expect(table).toMatchObject({ groupId: null, groupDisplayCode: null, claimOwner: 'TABLE' })
      expect(table.claim?.groupMemberTableIds).not.toContain(b4)
      expect(table.sessions.find((r) => r.sessionNo === 2)?.claim).toMatchObject({ groupId, groupMemberTableIds: [b3, b4, b5] })
      await mergeVisitTables(deviceActor, { visitId: owner.id, expectedVersion: outcome.owner.version, tableIds: [b3, b4, b5], capacityOverrideConfirmed: true })
    }
  })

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

  it('R2-01 preserves a day group when session 2 commits after the idempotency snapshot', async () => {
    const { clusterId, visitId } = await seatOnCluster()
    const tx = await databasePool.getConnection()
    try {
      await tx.query('START TRANSACTION WITH CONSISTENT SNAPSHOT')
      await createAndAssignBooking(deviceActor, {
        guestName: 'New session', partySize: 2, expectedAt: businessDate + 'T23:30:00+07:00', businessDate,
        sourceCode: 'HOTLINE', tableIds: [b3, b4], sessionNo: 2,
      }, checkInNow)
      const holds = async () => (await databasePool.execute<RowDataPacket[]>(
        'SELECT id, table_id, group_id, hold_id FROM table_allocations WHERE group_id = ? AND session_no = 2 AND released_at IS NULL ORDER BY id',
        [clusterId],
      ))[0]
      const before = await holds()
      expect(before).toHaveLength(2)
      await splitTableGroup(deviceActor, { groupId: clusterId, owner: { kind: 'VISIT', id: visitId }, keepTableIds: [b3] }, tx)
      await tx.commit()
      expect(await clusterMembers(clusterId)).toEqual([b3, b4])
      expect(await holds()).toEqual(before)
    } finally {
      await tx.rollback()
      tx.release()
    }
  })

  it('R2-01 refuses a stale split when a concurrent merge adds a table to the same CLAIM', async () => {
    const { visitId } = await seatOnCluster()
    const { group } = await mergeVisitTables(deviceActor, {
      visitId, expectedVersion: await visitVersion(visitId), tableIds: [b3, b4, b5], capacityOverrideConfirmed: true,
    })
    const tx = await databasePool.getConnection()
    try {
      await tx.query('START TRANSACTION WITH CONSISTENT SNAPSHOT')
      const merged = await mergeVisitTables(deviceActor, {
        visitId, expectedVersion: await visitVersion(visitId), tableIds: [b3, b4, b5, tableId], capacityOverrideConfirmed: true,
      })
      expect(Number(merged.group.id)).toBe(group.id)
      await expect(splitTableGroup(deviceActor, {
        groupId: group.id, owner: { kind: 'VISIT', id: visitId }, keepTableIds: [b3],
      }, tx)).rejects.toMatchObject({ status: 409, code: 'GROUP_STATE_CHANGED' })
    } finally {
      await tx.rollback()
      tx.release()
    }
    const active = await openGroups('visit_id', visitId)
    expect(active.map((a) => a.tableId)).toEqual([tableId, b3, b4, b5])
    expect(active.every((a) => a.groupId === group.id)).toBe(true)
    const [groups] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM table_groups WHERE id = ? AND dissolved_at IS NULL', [group.id])
    expect(groups).toHaveLength(1)
  })

  it('tách đồng thời bằng đúng số kết nối của pool không làm các lệnh chờ nhau mãi', async () => {
    const { clusterId, visitId } = await seatOnCluster()
    // Middleware idempotency mở transaction trước khi vào route: mỗi lệnh tách đã giữ sẵn một kết nối.
    const held = await Promise.all(Array.from({ length: 10 }, () => databasePool.getConnection()))
    const settled = Promise.allSettled(held.map(async (connection) => {
      try {
        await connection.beginTransaction()
        await splitTableGroup(deviceActor, {
          groupId: clusterId, owner: { kind: 'VISIT', id: visitId }, keepTableIds: [b3],
        }, connection)
        await connection.commit()
      } catch (error) {
        await connection.rollback()
        throw error
      } finally {
        connection.release()
      }
    }))
    let timer: NodeJS.Timeout | undefined
    const outcome = await Promise.race([
      settled,
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 8_000) }),
    ])
    clearTimeout(timer)
    // Trả kết nối về cho pool khi bị treo, để các test sau vẫn chạy được.
    if (outcome === null) for (const connection of held) connection.destroy()
    expect(outcome?.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect((await openGroups('visit_id', visitId)).map((row) => row.tableId)).toEqual([b3])
  }, 20_000)

  it.each(['default', 'session 2'] as const)('walk-in ngồi được ngay bàn vừa nhả khi cụm được giữ lại (%s)', async (reason) => {
    const { visitId, clusterId } = await seatOnCluster()
    if (reason === 'default') {
      await databasePool.execute('UPDATE table_groups SET day_business_date = NULL WHERE id = ?', [clusterId])
      await databasePool.execute('UPDATE table_group_members SET day_business_date = NULL WHERE group_id = ?', [clusterId])
      await databasePool.execute('DELETE FROM table_group_day_plans WHERE venue_id = ?', [actor.venueId])
    } else {
      await bookSessionTwo()
    }
    await splitTableGroup(deviceActor, { groupId: clusterId, owner: { kind: 'VISIT', id: visitId }, keepTableIds: [b3] })

    const walkIn = await createWalkIn(deviceActor, { guestName: 'Khach le', partySize: 1, businessDate, tableIds: [b4] })

    expect(await openGroups('visit_id', walkIn.visitId)).toEqual([{ tableId: b4, groupId: null, origin: null }])
    expect((await openGroups('visit_id', visitId)).map((row) => row.tableId)).toEqual([b3])
    const projection = await getFloorProjection(actor, businessDate, checkInNow)
    expect(inconsistentTables(projection)).toEqual([])
    expect(projection.tables.find((table) => table.tableId === b4)!.displayState).toBe('IN_USE')
  })

  it('phiên 1 chưa đến: walk-in ngồi riêng bàn vừa nhả, chỗ của phiên 1 và phiên 2 giữ nguyên', async () => {
    const cluster = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], now: checkInNow })
    const first = await createAndAssignBooking(deviceActor, {
      guestName: 'Phien mot', partySize: 2, expectedAt: `${businessDate}T22:00:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [b3, b4], sessionNo: 1,
    }, checkInNow)
    await bookSessionTwo()
    const read = async () => (await databasePool.execute<(RowDataPacket & { table_id: number; kind: string; session_no: number; hold_id: number | null })[]>(
      'SELECT table_id, kind, session_no, hold_id FROM table_allocations WHERE venue_id = ? AND released_at IS NULL ORDER BY session_no, table_id', [actor.venueId],
    ))[0]
    const holdId = Number((await read()).find((row) => Number(row.session_no) === 1)!.hold_id)
    await splitTableGroup(deviceActor, { groupId: cluster.group.groupId, owner: { kind: 'HOLD', id: holdId }, keepTableIds: [b3] })

    const walkIn = await createWalkIn(deviceActor, { partySize: 1, businessDate, tableIds: [b4] })

    expect(await openGroups('visit_id', walkIn.visitId)).toEqual([{ tableId: b4, groupId: null, origin: null }])
    expect((await read()).map((row) => `${row.kind}:${row.session_no}:${row.table_id}`)).toEqual([
      `HOLD:1:${b3}`, `USAGE:1:${b4}`, `HOLD:2:${b3}`, `HOLD:2:${b4}`,
    ])
    expect(inconsistentTables(await getFloorProjection(actor, businessDate, checkInNow))).toEqual([])
    const [rows] = await databasePool.execute<(RowDataPacket & { version: number })[]>('SELECT version FROM reservations WHERE id = ?', [first.id])
    await expect(checkInBooking(deviceActor, first.id, Number(rows[0]!.version), checkInNow)).resolves.toMatchObject({ status: 'CHECKED_IN' })
  })

  it('walk-in vẫn không ngồi được bàn khách cũ đang giữ; khách cũ về thì cụm lại mở trọn', async () => {
    const { visitId, clusterId } = await seatOnCluster()
    await bookSessionTwo()
    await splitTableGroup(deviceActor, { groupId: clusterId, owner: { kind: 'VISIT', id: visitId }, keepTableIds: [b3] })
    for (const tableIds of [[b3], [b3, b4]]) {
      await expect(createWalkIn(deviceActor, { partySize: 1, businessDate, tableIds }))
        .rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
    }
    await databasePool.execute(
      "UPDATE table_allocations SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason = 'SPLIT' WHERE visit_id = ? AND released_at IS NULL",
      [actor.userId, visitId],
    )
    const walkIn = await createWalkIn(deviceActor, { partySize: 1, businessDate, tableIds: [b4] })
    expect((await openGroups('visit_id', walkIn.visitId)).map((row) => row.tableId)).toEqual([b3, b4])
  })

  it.each(['merge', 'checkIn', 'locked'] as const)('splits without locking session 2 during %s', async (action) => {
    const { clusterId, visitId } = await seatOnCluster()
    const booking = await createAndAssignBooking(deviceActor, {
      guestName: 'Phien hai', partySize: 2, expectedAt: businessDate + 'T23:30:00+07:00', businessDate,
      sourceCode: 'HOTLINE', tableIds: [b3, b4], sessionNo: 2,
    }, checkInNow)
    const input = { groupId: clusterId, owner: { kind: 'VISIT' as const, id: visitId }, keepTableIds: [b3] }
    if (action === 'locked') {
      const other = await databasePool.getConnection()
      const split = await databasePool.getConnection()
      try {
        await other.beginTransaction()
        const [rows] = await other.execute<RowDataPacket[]>('SELECT id FROM table_allocations WHERE group_id = ? AND session_no = 2 AND released_at IS NULL', [clusterId])
        await other.execute('SELECT id FROM table_allocations WHERE id = ? FOR UPDATE', [rows[0]!.id])
        await split.query('SET SESSION innodb_lock_wait_timeout = 1')
        await split.beginTransaction()
        await splitTableGroup(deviceActor, input, split)
      } finally {
        await other.rollback()
        await split.rollback()
        await split.query('SET SESSION innodb_lock_wait_timeout = DEFAULT')
        other.release()
        split.release()
      }
      return
    }
    const results = await Promise.allSettled([
      splitTableGroup(deviceActor, input),
      action === 'merge' ? mergeBookingTables(deviceActor, booking.id, booking.version, [b3, b4, b5], true)
        : checkInBooking(deviceActor, booking.id, booking.version, checkInNow),
    ])
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ status: 409 })
    }
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true)
  })

  it('projects an expanded session 2 group independently of the seated session 1', async () => {
    const { clusterId } = await seatOnCluster()
    const booking = await createAndAssignBooking(deviceActor, {
      guestName: 'Phien hai', partySize: 2, expectedAt: `${businessDate}T23:30:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [b3, b4], sessionNo: 2,
    }, checkInNow)
    const merged = await mergeBookingTables(deviceActor, booking.id, booking.version, [b3, b4, b5], true)
    const projection = await getFloorProjection(actor, businessDate, checkInNow)
    for (const id of [b3, b4, b5]) {
      const table = projection.tables.find((row) => row.tableId === id)!
      const session2 = table.sessions.find((session) => session.sessionNo === 2)!
      expect(session2.claim).toMatchObject({ groupId: merged.group.id, groupMemberTableIds: [b3, b4, b5] })
      if (id !== b5) expect(table.claim).toMatchObject({ groupId: clusterId, groupMemberTableIds: [b3, b4] })
    }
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
