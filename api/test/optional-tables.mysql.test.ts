/**
 * Yêu cầu 29/12/2026 — 21GAM bật, tắt được hai bàn C3 và A7 trên sơ đồ (migration 0106). Ẩn là trạng thái RETIRED có sẵn.
 */
import { readFileSync } from 'node:fs'
import mysql, { type RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date('2030-10-24T19:00:00+07:00'),
}))

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import {
  closeBooking, createAndAssignBooking, createWalkIn, updateBooking,
} from '../src/modules/bookings/booking.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { readOptionalTables, setOptionalTablesVisible } from '../src/modules/tables/optional-tables.repository.js'
import { createLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { getTableCatalog } from '../src/modules/tables/table.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, otherVenueId, resetFixture, tableId,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const nextDate = '2030-10-25'
const zoneC = 9830
const a6 = 9831
const a7 = 9832
const c2 = 9833
const c5 = 9834

const readMigration = (name: string) => readFileSync(new URL(`../database/migrations/${name}`, import.meta.url), 'utf8')
const migration = readMigration('0106_optional_tables.sql')
const migrationMid9Blank = readMigration('0112_optional_tables_mid9_blank.sql')

/** Chạy đúng cách `migrate.ts` chạy: cả file trong một lệnh gọi. */
async function migrate(sql = migration): Promise<void> {
  const connection = await mysql.createConnection({
    host: env.database.host, port: env.database.port, user: env.database.user,
    password: env.database.password, database: env.database.name, multipleStatements: true,
  })
  try {
    await connection.query(sql)
  } finally {
    await connection.end()
  }
}

async function rows<T>(sql: string, values: (string | number)[] = []): Promise<(RowDataPacket & T)[]> {
  const [result] = await databasePool.execute<(RowDataPacket & T)[]>(sql, values)
  return result
}

const idOf = async (code: string, venueId = actor.venueId) =>
  Number((await rows<{ id: number }>('SELECT id FROM dining_tables WHERE venue_id = ? AND code = ?', [venueId, code]))[0]!.id)
const statusOf = async (code: string) =>
  (await rows<{ status: string }>('SELECT status FROM dining_tables WHERE venue_id = ? AND code = ?', [actor.venueId, code]))[0]!.status
const changeSeq = async () =>
  Number((await rows<{ change_seq: string }>('SELECT change_seq FROM venues WHERE id = ?', [actor.venueId]))[0]!.change_seq)
const settingLogs = async () => rows<{ changes: unknown }>(
  "SELECT changes FROM operation_log WHERE venue_id = ? AND action = 'VENUE_SETTINGS_UPDATED'", [actor.venueId])

const book = (tableIds: number[], date = businessDate) => createAndAssignBooking(actor, {
  guestName: 'Khach thu', partySize: 2, expectedAt: `${date}T21:00:00+07:00`, businessDate: date,
  sourceCode: 'HOTLINE', tableIds,
})
const hide = () => setOptionalTablesVisible(actor, false)
const show = () => setOptionalTablesVisible(actor, true)
const visibleCodes = async () => {
  const catalog = (await getTableCatalog(actor)).tables.map((table) => table.code)
  const floor = (await getFloorProjection(actor, businessDate)).tables.map((table) => table.tableCode)
  expect(new Set(floor)).toEqual(new Set(catalog))
  return catalog
}

mysqlDescribe('Bàn tuỳ chọn của ba quán (MySQL)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await databasePool.execute("UPDATE venues SET code = '21GAM' WHERE id = ?", [actor.venueId])
    await databasePool.execute(
      "INSERT INTO zones (id, organization_id, venue_id, code, name) VALUES (?, ?, ?, 'C', 'Khu C')",
      [zoneC, actor.organizationId, actor.venueId],
    )
    for (const [id, zone, code, x, y, width, height, status] of [
      [a6, tableId, 'A6', 44, 363, 56, 34, 'ACTIVE'], [a7, tableId, 'A7', 50, 300, 40, 30, 'RETIRED'],
      [c2, zoneC, 'C2', 271, 28, 58, 40, 'ACTIVE'], [c5, zoneC, 'C5', 131, 74, 58, 40, 'ACTIVE'],
    ] as const) {
      await databasePool.execute(
        `INSERT INTO dining_tables
          (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y, width, height, status)
         VALUES (?, ?, ?, ?, ?, ?, 'TABLE', 4, ?, ?, ?, ?, ?)`,
        [id, actor.organizationId, actor.venueId, zone, code, `Bàn ${code}`, x, y, width, height, status],
      )
    }
    await migrate()
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('migration thêm C3 cạnh C2, đặt lại chỗ A7, cả hai ẩn; chạy lại không đổi gì', async () => {
    const read = () => rows<Record<string, unknown>>(
      `SELECT code, display_name, zone_id, kind, capacity, is_spare, status, pos_x, pos_y, width, height, version
       FROM dining_tables WHERE code IN ('A7', 'C3') ORDER BY venue_id, code`)
    const first = await read()
    expect(first).toEqual([
      expect.objectContaining({ code: 'A7', status: 'RETIRED', capacity: 4, pos_x: 44, pos_y: 319, width: 56, height: 34 }),
      expect.objectContaining({
        code: 'C3', display_name: 'Bàn C3', zone_id: String(zoneC), kind: 'TABLE', capacity: 4, is_spare: 0,
        status: 'RETIRED', pos_x: 271, pos_y: 74, width: 58, height: 40,
      }),
    ])
    await migrate()
    expect(await read()).toEqual(first)
  })

  it('mới migrate thì ẩn; bật thì có trong danh mục và sơ đồ, tắt thì không', async () => {
    expect(await readOptionalTables(actor)).toEqual({ available: true, visible: false, codes: ['C3', 'A7'] })
    expect(await visibleCodes()).not.toEqual(expect.arrayContaining(['C3']))
    await show()
    expect(await readOptionalTables(actor)).toEqual({ available: true, visible: true, codes: ['C3', 'A7'] })
    expect(await visibleCodes()).toEqual(expect.arrayContaining(['A7', 'C3']))
    await hide()
    const codes = await visibleCodes()
    expect(codes).not.toContain('A7')
    expect(codes).not.toContain('C3')
  })

  it('quán khác không có tính năng này', async () => {
    const other = { ...actor, venueId: otherVenueId }
    expect(await readOptionalTables(other)).toEqual({ available: false, visible: false, codes: [] })
    await expect(setOptionalTablesVisible(other, true)).rejects.toMatchObject({ status: 404, code: 'OPTIONAL_TABLES_UNAVAILABLE' })
  })

  it('không ẩn được khi C3 đang có khách, và không bàn nào đổi', async () => {
    await show()
    const c3 = await idOf('C3')
    await createWalkIn(actor, { guestName: 'Khach thu', partySize: 2, businessDate, tableIds: [c3] })
    await expect(hide()).rejects.toMatchObject({
      status: 409, code: 'OPTIONAL_TABLE_IN_USE', details: { tables: [{ code: 'C3', reason: 'OCCUPIED' }] },
    })
    expect([await statusOf('A7'), await statusOf('C3')]).toEqual(['ACTIVE', 'ACTIVE'])
  })

  it('không ẩn được khi C3 đang ghép', async () => {
    await show()
    const c3 = await idOf('C3')
    await createLayoutGroup(actor, { tableIds: [c2, c3], businessDate: nextDate })
    await expect(hide()).rejects.toMatchObject({
      code: 'OPTIONAL_TABLE_IN_USE', details: { tables: [{ code: 'C3', reason: 'GROUPED' }] },
    })
  })

  it.each([businessDate, nextDate])('không ẩn được khi C3 có booking ngày %s; huỷ booking thì ẩn được', async (date) => {
    await show()
    const booking = await book([await idOf('C3')], date)
    await expect(hide()).rejects.toMatchObject({
      code: 'OPTIONAL_TABLE_IN_USE', details: { tables: [{ code: 'C3', reason: 'BOOKED', date }] },
    })
    await closeBooking(actor, booking.id, booking.version, 'CANCELLED')
    await hide()
    expect(await statusOf('C3')).toBe('RETIRED')
  })

  it('booking của ngày đã qua không chặn ẩn, nhưng không dời được sang ngày mới khi bàn đang ẩn', async () => {
    await show()
    const booking = await book([await idOf('C3')])
    await databasePool.execute("UPDATE reservations SET business_date = '2030-10-20', expected_at = '2030-10-20 14:00:00' WHERE id = ?", [booking.id])
    await databasePool.execute("UPDATE table_holds SET starts_at = '2030-10-20 14:00:00' WHERE reservation_id = ?", [booking.id])
    await databasePool.execute(
      `UPDATE table_allocations SET business_date = '2030-10-20', starts_at = '2030-10-20 14:00:00'
       WHERE hold_id = (SELECT id FROM table_holds WHERE reservation_id = ?)`, [booking.id])
    await hide()
    await expect(updateBooking(actor, booking.id, {
      guestName: 'Khach thu', partySize: 2, expectedAt: `${nextDate}T21:00:00+07:00`, businessDate: nextDate,
      sourceCode: 'HOTLINE', expectedVersion: booking.version,
    })).rejects.toMatchObject({ status: 409, code: 'TABLE_HIDDEN' })
  })

  it('ẩn và tạo booking cho C3 cùng lúc: đúng một bên thành công', async () => {
    for (let round = 0; round < 6; round += 1) {
      await show()
      const c3 = await idOf('C3')
      const [hidden, booked] = await Promise.allSettled(round % 2 ? [hide(), book([c3])] : [
        new Promise((resolve) => setTimeout(resolve, 8)).then(hide), book([c3]),
      ])
      expect([hidden.status, booked.status].sort()).toEqual(['fulfilled', 'rejected'])
      const [open] = await rows<{ total: number }>(
        'SELECT COUNT(*) AS total FROM table_allocations WHERE table_id = ? AND released_at IS NULL', [c3])
      expect(Number(open!.total)).toBe(hidden.status === 'fulfilled' ? 0 : 1)
      expect(await statusOf('C3')).toBe(hidden.status === 'fulfilled' ? 'RETIRED' : 'ACTIVE')
      if (booked.status === 'fulfilled') await closeBooking(actor, booked.value.id, booked.value.version, 'CANCELLED')
    }
  })

  it('còn dòng nhóm ghép cũ A6 + A7 từ trước khi bỏ A7: bật lại thì A6 và A7 là hai bàn rời', async () => {
    const [group] = await databasePool.execute<mysql.ResultSetHeader>(
      `INSERT INTO table_groups (organization_id, venue_id, origin, business_date, symbol_no, formed_at, formed_by_user_id)
       VALUES (?, ?, 'LAYOUT', '2030-10-01', 1, UTC_TIMESTAMP(3), ?)`, [actor.organizationId, actor.venueId, actor.userId])
    for (const id of [a6, a7]) {
      await databasePool.execute(
        `INSERT INTO table_group_members (organization_id, venue_id, group_id, table_id, joined_at, joined_by_user_id)
         VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3), ?)`, [actor.organizationId, actor.venueId, group.insertId, id, actor.userId])
    }
    await show()
    const floor = await getFloorProjection(actor, businessDate)
    expect(floor.groups).toEqual([])
    expect(floor.tables.filter((table) => ['A6', 'A7'].includes(table.tableCode)).map((table) => table.groupId)).toEqual([null, null])
    await hide()
  })

  it.each([
    { venue: 'MID9', near: [['G3', 5], ['V7', 5]], codes: ['G4', 'V8'], capacity: 5, at: [[330, 677, 66, 46], [277, 37, 70, 46]] },
    { venue: 'BLANK', near: [['N4', 6]], codes: ['N5', 'N6'], capacity: 6, at: [[150, 681, 108, 41], [265, 681, 108, 41]] },
  ] as const)('$venue: migration thêm $codes đang ẩn, hiện và ẩn được, chạy lại không đổi gì', async ({ venue, near, codes, capacity, at }) => {
    await databasePool.execute('UPDATE venues SET code = ? WHERE id = ?', [venue, actor.venueId])
    for (const [index, [code, seats]] of near.entries()) {
      await databasePool.execute(
        `INSERT INTO dining_tables
          (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y, width, height, status)
         VALUES (?, ?, ?, ?, ?, ?, 'TABLE', ?, 10, 10, 50, 40, 'ACTIVE')`,
        [9840 + index, actor.organizationId, actor.venueId, zoneC, code, `Bàn ${code}`, seats],
      )
    }
    await migrate(migrationMid9Blank)
    const added = () => rows<Record<string, unknown>>(
      `SELECT venue_id, zone_id, code, display_name, kind, capacity, is_spare, status, pos_x, pos_y, width, height, version
       FROM dining_tables WHERE code IN ('G4', 'V8', 'N5', 'N6') ORDER BY code`)
    const first = await added()
    expect(first).toEqual(codes.map((code, index) => expect.objectContaining({
      code, display_name: `Bàn ${code}`, zone_id: String(zoneC), kind: 'TABLE', capacity, is_spare: 0, status: 'RETIRED',
      pos_x: at[index]![0], pos_y: at[index]![1], width: at[index]![2], height: at[index]![3],
    }) as unknown))
    await migrate(migrationMid9Blank)
    expect(await added()).toEqual(first)

    expect(await readOptionalTables(actor)).toEqual({ available: true, visible: false, codes })
    await show()
    expect(await readOptionalTables(actor)).toEqual({ available: true, visible: true, codes })
    expect(await visibleCodes()).toEqual(expect.arrayContaining([...codes]))
    // Hai bàn C3, A7 trong cùng database không phải của quán này nên giữ nguyên.
    expect([await statusOf('A7'), await statusOf('C3')]).toEqual(['RETIRED', 'RETIRED'])
    const booking = await book([await idOf(codes[1])], nextDate)
    await expect(hide()).rejects.toMatchObject({
      code: 'OPTIONAL_TABLE_IN_USE', details: { tables: [{ code: codes[1], reason: 'BOOKED', date: nextDate }] },
    })
    await closeBooking(actor, booking.id, booking.version, 'CANCELLED')
    await hide()
    expect(await visibleCodes()).not.toEqual(expect.arrayContaining([codes[0]]))
    expect(JSON.stringify((await settingLogs())[0]!.changes)).toContain(`Hiện bàn ${codes.join(', ')}`)
  })

  it('đặt đúng trạng thái đang có thì không ghi nhật ký, không tăng change_seq', async () => {
    const before = await changeSeq()
    await hide()
    expect(await changeSeq()).toBe(before)
    expect(await settingLogs()).toHaveLength(0)
    await show()
    expect(await changeSeq()).toBe(before + 1)
    expect(await settingLogs()).toHaveLength(1)
    await show()
    expect(await changeSeq()).toBe(before + 1)
  })

  it('HTTP: Lễ tân đọc và đổi được; CSKH không đổi được; thân sai bị từ chối', async () => {
    const reception = await login()
    const put = (session: Awaited<ReturnType<typeof login>>, body: object) => session.agent
      .put('/api/v1/settings/optional-tables').set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).send(body)
    const read = await reception.agent.get('/api/v1/settings/optional-tables')
    expect([read.status, read.body]).toEqual([200, { available: true, visible: false, codes: ['C3', 'A7'] }])
    const shown = await put(reception, { visible: true })
    expect([shown.status, shown.body]).toEqual([200, { available: true, visible: true, codes: ['C3', 'A7'] }])
    expect((await put(reception, { visible: 'true' })).status).toBe(400)
    expect((await put(await login('integration_care'), { visible: false })).status).toBe(403)
    await databasePool.execute("UPDATE venues SET code = 'QUAN_KHAC' WHERE id = ?", [actor.venueId])
    const missing = await put(reception, { visible: false })
    expect([missing.status, (missing.body as { error: { code: string } }).error.code]).toEqual([404, 'OPTIONAL_TABLES_UNAVAILABLE'])
  })
})
