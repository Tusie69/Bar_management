/**
 * Sự cố 20/12/2026 18:55 (Production, letan3 + letanhung): cụm sơ đồ G11 (B7 B8 B5 B3 B4 B21 B22) đặt cho
 * booking 25 khách; Lễ tân ghép thêm B11 + B12 cho booking (booking chuyển sang nhóm tạm), rồi "Tách và nhả
 * B7, B8". B7, B8 trống nhưng vẫn nằm trong cụm sơ đồ G11 cùng 5 bàn booking đang giữ theo NHÓM TẠM KHÁC, nên
 * "Tách thành bàn đơn" G11 bị chặn TABLE_GROUP_IN_USE mãi — B7, B8 không dùng được cả tối.
 *
 * Luật sửa: chỉ lượt khách / lượt giữ gắn với CHÍNH cụm sơ đồ này mới chặn tách / bỏ bàn. Lượt giữ thuộc một
 * nhóm tạm (CLAIM) khác không dùng cụm này, tách cụm không đụng tới nó.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import { createAndAssignBooking, mergeBookingTables } from '../src/modules/bookings/booking.repository.js'
import { getFloorProjection, type FloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import {
  createLayoutGroup, dissolveLayoutGroup, removeLayoutGroupMembers,
} from '../src/modules/tables/table-layout-group.repository.js'
import { splitTableGroup } from '../src/modules/tables/table-split.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const b7 = 9880
const b8 = 9881
const b5 = 9882
const b3 = 9883
const b11 = 9884
const now = new Date(`${businessDate}T19:00:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 26_601 }

async function addTables(): Promise<void> {
  const rows = [[b7, 'B7', 10], [b8, 'B8', 20], [b5, 'B5', 30], [b3, 'B3', 40], [b11, 'B11', 90]] as const
  for (const [id, code, x] of rows) {
    await databasePool.execute(
      `INSERT INTO dining_tables
        (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y)
       VALUES (?, ?, ?, ?, ?, ?, 'TABLE', 4, 0, ?, 20)`,
      [id, actor.organizationId, actor.venueId, tableId, code, code, x],
    )
  }
}

function inconsistent(projection: FloorProjection): number[] {
  const groups = new Map(projection.groups.map((group) => [group.id, group]))
  return projection.tables
    .filter((table) => table.groupId !== null && !groups.get(table.groupId)?.tableIds.includes(table.tableId))
    .map((table) => table.tableId)
}

async function heldGroupId(reservationId: number): Promise<number> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT DISTINCT a.group_id FROM table_allocations a JOIN table_holds h ON h.id = a.hold_id
     WHERE h.reservation_id = ? AND a.released_at IS NULL`,
    [reservationId],
  )
  expect(rows).toHaveLength(1)
  return Number(rows[0]!.group_id)
}

/** Dựng lại đúng thao tác của Lễ tân: cụm sơ đồ → booking → ghép thêm bàn ngoài cụm → tách nhả B7, B8. */
async function reproduce() {
  const layout = await createLayoutGroup(deviceActor, { tableIds: [b7, b8, b5, b3], now })
  const booking = await createAndAssignBooking(deviceActor, {
    guestName: 'Đoàn 25', partySize: 25, expectedAt: `${businessDate}T22:30:00+07:00`, businessDate,
    sourceCode: 'HOTLINE', tableIds: [b7, b8, b5, b3],
  }, now)
  const merged = await mergeBookingTables(deviceActor, booking.id, booking.version, [b7, b8, b5, b3, b11], true)
  expect(merged.group.id).not.toBe(layout.group.groupId)
  const [holds] = await databasePool.execute<RowDataPacket[]>(
    "SELECT id FROM table_holds WHERE reservation_id = ? AND status = 'ACTIVE'", [booking.id],
  )
  await splitTableGroup(deviceActor, {
    groupId: merged.group.id, keepTableIds: [b5, b3, b11], owner: { kind: 'HOLD', id: Number(holds[0]!.id) },
  })
  return { layout, booking }
}

mysqlDescribe('Sự cố 20/12: tách cụm sơ đồ sau khi booking đã chuyển sang nhóm tạm', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTables()
  })
  afterAll(clearFixture)

  it('Tách thành bàn đơn cụm sơ đồ được; B7, B8 thành bàn trống đơn, booking giữ nguyên bàn', async () => {
    const { layout, booking } = await reproduce()
    const claimGroup = await heldGroupId(booking.id)

    await dissolveLayoutGroup(deviceActor, { groupId: layout.group.groupId, businessDate, now })

    const floor = await getFloorProjection(actor, businessDate, now)
    expect(inconsistent(floor)).toEqual([])
    const byId = new Map(floor.tables.map((table) => [table.tableId, table]))
    for (const id of [b7, b8]) expect(byId.get(id)).toMatchObject({ displayState: 'EMPTY', groupId: null })
    for (const id of [b5, b3, b11]) {
      expect(byId.get(id)).toMatchObject({ displayState: 'BOOKED', groupId: claimGroup })
      expect(byId.get(id)!.claim?.reservationId).toBe(booking.id)
    }
  })

  it('Bỏ riêng B7, B8 khỏi cụm sơ đồ cũng được', async () => {
    const { layout } = await reproduce()
    const [versions] = await databasePool.execute<RowDataPacket[]>('SELECT version FROM table_groups WHERE id = ?', [layout.group.groupId])
    const result = await removeLayoutGroupMembers(deviceActor, {
      groupId: layout.group.groupId, version: Number(versions[0]!.version), tableIds: [b7, b8], businessDate, now,
    })
    expect(result.releasedTableIds).toEqual([b7, b8])
    const floor = await getFloorProjection(actor, businessDate, now)
    expect(inconsistent(floor)).toEqual([])
  })

  it('cụm sơ đồ mà booking giữ THEO CHÍNH CỤM đó vẫn bị chặn tách như cũ', async () => {
    const layout = await createLayoutGroup(deviceActor, { tableIds: [b7, b8], now })
    await createAndAssignBooking(deviceActor, {
      guestName: 'Giữ cụm', partySize: 6, expectedAt: `${businessDate}T22:30:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [b7, b8],
    }, now)
    await expect(dissolveLayoutGroup(deviceActor, { groupId: layout.group.groupId, businessDate, now }))
      .rejects.toMatchObject({ code: 'TABLE_GROUP_IN_USE' })
  })
})
