/**
 * 19/12/2026 — hai máy Lễ tân cùng đụng một cụm: một máy đặt bàn, máy kia tách cụm hoặc bớt bàn.
 *
 * Trước đây bên vào sau dùng dữ liệu đọc từ lúc chưa phải chờ khoá: booking mang mã một cụm đã tan và sơ đồ
 * không còn hiện bàn của booking đó. Mỗi test giữ giao dịch của máy thứ nhất mở để máy thứ hai chắc chắn phải chờ.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { assignBookingTables, createAndAssignBooking, createBooking, createWalkIn } from '../src/modules/bookings/booking.repository.js'
import {
  createLayoutGroup,
  dissolveLayoutGroup,
  ensureDayPlan,
  removeLayoutGroupMembers,
} from '../src/modules/tables/table-layout-group.repository.js'
import { splitTableGroup } from '../src/modules/tables/table-split.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const b3 = 9830
const b4 = 9831
const b5 = 9832
const now = new Date(`${businessDate}T19:00:00+07:00`)
const booking = (tableIds: number[]) => ({
  guestName: 'Khach dat', partySize: 2, expectedAt: `${businessDate}T22:00:00+07:00`, businessDate,
  sourceCode: 'HOTLINE', tableIds,
})

/** Máy 1 làm xong nhưng chưa commit, máy 2 bắt đầu và phải chờ, rồi máy 1 mới commit. */
async function whileOpen<T>(first: (connection: PoolConnection) => Promise<unknown>, second: () => Promise<T>) {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    await first(connection)
    const pending = second().then((value) => ({ value, code: null }), (error: { code?: string }) => ({ value: null, code: error.code }))
    await new Promise((resolve) => setTimeout(resolve, 400))
    await connection.commit()
    return await pending
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/** Như lệnh gọi qua HTTP: lớp chống gửi trùng đã đọc trong cùng giao dịch, nên ảnh chụp dữ liệu có từ trước lúc chờ khoá. */
async function withEarlierSnapshot<T>(run: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    await connection.execute('SELECT id FROM table_allocations LIMIT 1')
    const result = await run(connection)
    await connection.commit()
    return result
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/** Bàn đang giữ / ngồi, kèm cụm còn sống hay đã tan. */
async function claims() {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT a.table_id, a.group_id IS NULL OR g.dissolved_at IS NULL AS group_alive FROM table_allocations AS a
     LEFT JOIN table_groups AS g ON g.id = a.group_id
     WHERE a.venue_id = ? AND a.released_at IS NULL ORDER BY a.table_id`,
    [actor.venueId],
  )
  return rows.map((row) => [Number(row.table_id), Boolean(row.group_alive)])
}

mysqlDescribe('hai máy cùng đụng một cụm', () => {
  let cluster: { groupId: number; version: number }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    for (const [id, code] of [[b3, 'B3'], [b4, 'B4'], [b5, 'B5']] as const) {
      await databasePool.execute(
        `INSERT INTO dining_tables
          (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y)
         VALUES (?, ?, ?, ?, ?, ?, 'TABLE', 4, 0, 10, 20)`,
        [id, actor.organizationId, actor.venueId, tableId, code, code],
      )
    }
    const created = await createLayoutGroup(actor, { tableIds: [b3, b4, b5], businessDate, now })
    cluster = { groupId: created.group.groupId, version: created.group.version }
  })
  afterAll(clearFixture)

  const dissolve = (connection?: PoolConnection) =>
    dissolveLayoutGroup(actor, { ...cluster, businessDate, now }, connection)
  const removeB5 = (connection?: PoolConnection) =>
    removeLayoutGroupMembers(actor, { ...cluster, tableIds: [b5], businessDate, now }, connection)

  it('đặt bàn trong lúc cụm đang bị tách: booking chỉ giữ bàn đã chọn, không mang cụm đã tan', async () => {
    const result = await whileOpen(dissolve, () => createAndAssignBooking(actor, booking([b3, b4]), now))
    expect(result.code).toBeNull()
    expect(await claims()).toEqual([[b3, true], [b4, true]])
  })

  it('walk-in trong lúc cụm đang bị tách: khách ngồi đúng bàn đã chọn', async () => {
    const result = await whileOpen(dissolve, () =>
      createWalkIn(actor, { guestName: 'Khach', partySize: 2, businessDate, tableIds: [b3] }))
    expect(result.code).toBeNull()
    expect(await claims()).toEqual([[b3, true]])
  })

  it('gán bàn cho booking trong lúc cụm đang bớt một bàn: không giữ bàn vừa bớt', async () => {
    const waiting = await createBooking(actor, { ...booking([]), tableIds: undefined } as never, now)
    const result = await whileOpen(removeB5, () => assignBookingTables(actor, waiting.id, waiting.version, [b3]))
    expect(result.code).toBeNull()
    expect(await claims()).toEqual([[b3, true], [b4, true]])
  })

  it('đặt phiên sau trong lúc khách đang ngồi được tách khỏi cụm: booking không mang cụm đã tan', async () => {
    await createWalkIn(actor, { guestName: 'Khach', partySize: 2, businessDate, tableIds: [b3] })
    const result = await whileOpen(
      (connection) => splitTableGroup(actor, { groupId: cluster.groupId, keepTableIds: [b3] }, connection),
      () => createAndAssignBooking(actor, { ...booking([b4]), sessionNo: 2 }, now),
    )
    expect(result.code).toBeNull()
    expect(await claims()).toEqual([[b3, true], [b4, true]])
  })

  it('tách khách khỏi cụm trong lúc máy kia đặt phiên sau: cụm ở lại cho phiên sau', async () => {
    await createWalkIn(actor, { guestName: 'Khach', partySize: 2, businessDate, tableIds: [b3] })
    const result = await whileOpen(
      (connection) => createAndAssignBooking(actor, { ...booking([b4]), sessionNo: 2 }, now, connection),
      () => withEarlierSnapshot((connection) => splitTableGroup(actor, { groupId: cluster.groupId, keepTableIds: [b3] }, connection)),
    )
    const rows = await claims()
    if (result.code === null) expect(rows).toEqual([[b3, true], [b3, true], [b4, true], [b5, true]])
    else expect(rows.every(([, alive]) => alive)).toBe(true)
  })

  it('đặt bàn lúc ngày đó vừa có sơ đồ cụm riêng: booking mang cụm của ngày, không mang cụm mặc định', async () => {
    await databasePool.execute('UPDATE table_group_members SET day_business_date = NULL WHERE group_id = ?', [cluster.groupId])
    await databasePool.execute('UPDATE table_groups SET day_business_date = NULL WHERE id = ?', [cluster.groupId])
    await databasePool.execute('DELETE FROM table_group_day_plans WHERE venue_id = ?', [actor.venueId])
    const result = await whileOpen(
      (connection) => ensureDayPlan(connection, actor, businessDate),
      () => createAndAssignBooking(actor, booking([b3]), now),
    )
    expect(result.code).toBeNull()
    const [groups] = await databasePool.execute<RowDataPacket[]>(
      `SELECT DISTINCT g.day_source_group_id FROM table_allocations AS a JOIN table_groups AS g ON g.id = a.group_id
       WHERE a.venue_id = ? AND a.released_at IS NULL`, [actor.venueId])
    expect(groups.map((row) => Number(row.day_source_group_id))).toEqual([cluster.groupId])
  })

  it.each<[string, (connection: PoolConnection) => Promise<unknown>]>([['tách cụm', dissolve], ['bớt bàn', removeB5]])(
    '%s trong lúc máy kia đang đặt bàn của cụm: bị từ chối, booking giữ đủ cụm', async (_name, change) => {
      const result = await whileOpen(
        (connection) => createAndAssignBooking(actor, booking([b3]), now, connection),
        () => withEarlierSnapshot(change),
      )
      expect(result.code).toBe('TABLE_GROUP_IN_USE')
      expect(await claims()).toEqual([[b3, true], [b4, true], [b5, true]])
    },
  )

  // 21/12/2026: màn Phục vụ không kiểm lại khi chỉ bỏ bàn, nên máy chủ phải thấy lịch vừa đặt.
  it.each<[string, (connection: PoolConnection) => Promise<unknown>]>([
    ['tách cụm', (connection) => dissolveLayoutGroup(actor, { ...cluster, businessDate, now, serviceOnly: true }, connection)],
    ['bớt bàn', (connection) =>
      removeLayoutGroupMembers(actor, { ...cluster, tableIds: [b5], businessDate, now, serviceOnly: true }, connection)],
  ])('Phục vụ %s trong lúc Lễ tân đang đặt bàn của cụm: bị chặn theo lịch vừa đặt', async (_name, change) => {
    const result = await whileOpen(
      (connection) => createAndAssignBooking(actor, booking([b3]), now, connection),
      () => withEarlierSnapshot(change),
    )
    expect(result.code).toBe('TABLE_RESERVED_FOR_BOOKING')
    expect(await claims()).toEqual([[b3, true], [b4, true], [b5, true]])
  })
})
