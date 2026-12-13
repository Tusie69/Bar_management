/**
 * Hotfix 09/12/2026: sau khi bàn A7 bị bỏ khỏi sơ đồ (RETIRED, migration 0056), sơ đồ Lễ tân hiện
 * mọi bàn "Trống". Nguyên nhân: nhóm bàn (cụm ghép LAYOUT, hoặc booking giữ A6 + A7) còn trỏ tới
 * A7 → projection trả groupId mà danh sách `groups` không có (hoặc có nhóm chứa bàn không còn
 * trên sơ đồ) → giao diện từ chối cả sơ đồ (INCONSISTENT_FLOOR_GROUP).
 *
 * Bất biến được kiểm: mọi groupId trên bàn / claim / phiên đều có trong `groups`, và mọi bàn trong
 * một nhóm đều là bàn đang có trên sơ đồ.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { createAndAssignBooking, createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { createLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const t2 = 9821
const t3 = 9822
const t4 = 9823

async function addTable(id: number, code: string, x: number): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES (?, ?, ?, ?, ?, ?, 'TABLE', 4, ?, 10)`,
    [id, actor.organizationId, actor.venueId, tableId, code, code, x],
  )
}

async function retire(id: number): Promise<void> {
  await databasePool.execute(`UPDATE dining_tables SET status = 'RETIRED' WHERE id = ?`, [id])
}

async function assertConsistent() {
  const projection = await getFloorProjection(actor, businessDate, now)
  const visible = new Set(projection.tables.map((table) => table.tableId))
  const groupIds = new Set(projection.groups.map((group) => group.id))
  for (const group of projection.groups) {
    expect(group.tableIds.length).toBeGreaterThanOrEqual(2)
    for (const id of group.tableIds) expect(visible.has(id)).toBe(true)
  }
  for (const table of projection.tables) {
    if (table.groupId !== null) expect(groupIds.has(table.groupId)).toBe(true)
    if (table.claim?.groupId != null) expect(groupIds.has(table.claim.groupId)).toBe(true)
    for (const session of table.sessions ?? []) {
      if (session.claim.groupId !== null) expect(groupIds.has(session.claim.groupId)).toBe(true)
    }
  }
  return projection
}

mysqlDescribe('Sơ đồ khi một bàn trong nhóm bị bỏ khỏi sơ đồ (RETIRED)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTable(t2, 'A2', 30)
    await addTable(t3, 'A3', 50)
    await addTable(t4, 'A4', 70)
  })
  afterAll(async () => {
    await databasePool.execute('DELETE FROM dining_tables WHERE id IN (?, ?, ?)', [t2, t3, t4]).catch(() => undefined)
    await clearFixture()
    await databasePool.end()
  })

  it('cụm ghép LAYOUT hai bàn, một bàn RETIRED: không còn là cụm, bàn còn lại là bàn đơn', async () => {
    await createLayoutGroup(actor, { tableIds: [t2, t3], businessDate })
    await retire(t3)
    const projection = await assertConsistent()
    expect(projection.tables.find((table) => table.tableId === t2)?.groupId).toBeNull()
    expect(projection.tables.some((table) => table.tableId === t3)).toBe(false)
  })

  it('cụm ghép LAYOUT ba bàn, một bàn RETIRED: vẫn là cụm của hai bàn còn lại', async () => {
    const { group } = await createLayoutGroup(actor, { tableIds: [t2, t3, t4], businessDate })
    await retire(t4)
    const projection = await assertConsistent()
    expect(projection.groups.find((item) => item.id === group.groupId)?.tableIds).toEqual([t2, t3])
  })

  it('booking giữ hai bàn, một bàn RETIRED: bàn còn lại vẫn hiện booking, không làm hỏng sơ đồ', async () => {
    await createAndAssignBooking(actor, {
      guestName: 'Khach hai ban', partySize: 6, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate,
      sourceCode: 'HOTLINE', tableIds: [t2, t3],
    }, now)
    await retire(t3)
    const projection = await assertConsistent()
    const kept = projection.tables.find((table) => table.tableId === t2)
    expect(kept?.claim?.guestName).toBe('Khach hai ban')
    expect(kept?.groupId).toBeNull()
    // Text xuất vẫn có khách ở bàn còn lại.
    const text = formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    expect(text).toMatch(/-A2( \(sofa\))?: Khach hai ban/)
  })
  it('Walk-in vào bàn còn lại của cụm có bàn RETIRED: nhận khách được, không báo TABLE_NOT_FOUND', async () => {
    // Hotfix 10/12/2026: Walk-in A6 (cụm A6 + A7, A7 RETIRED) bị báo "Có bàn không tồn tại".
    await createLayoutGroup(actor, { tableIds: [t2, t3], businessDate })
    await retire(t3)
    const { visitId } = await createWalkIn(actor, {
      guestName: 'Hung', partySize: 5, businessDate, tableIds: [t2], capacityOverrideConfirmed: true,
    })
    const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number; group_id: number | null })[]>(
      `SELECT table_id, group_id FROM table_allocations WHERE visit_id = ? AND released_at IS NULL`, [visitId],
    )
    expect(rows.map((row) => [Number(row.table_id), row.group_id])).toEqual([[t2, null]])
    await assertConsistent()
  })
})
