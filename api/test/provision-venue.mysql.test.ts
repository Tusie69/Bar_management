/**
 * Kế hoạch 3 cơ sở, Task 5: nạp dữ liệu nền một cơ sở mới từ file sơ đồ
 * (`database/venues/venue-*.json`, sinh từ layout web).
 *
 * - Chạy hai lần cho cùng kết quả (idempotent).
 * - Không đụng một dòng nào của cơ sở 1.
 * - Từ chối ghi đè cơ sở 1, và từ chối khi id đã thuộc tổ chức/cơ sở khác.
 */
import { readFileSync } from 'node:fs'
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createAndAssignBooking } from '../src/modules/bookings/booking.repository.js'
import { invalidateVenueShift } from '../src/modules/venues/venue-shift.js'
import { databasePool } from '../src/database/pool.js'
import { provisionVenue, type VenueData } from '../src/database/provision-venue.js'
import { actor, clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

function venueData(id: 11 | 12): VenueData {
  return JSON.parse(readFileSync(new URL(`../database/venues/venue-${id}.json`, import.meta.url), 'utf8')) as VenueData
}

async function provision(data: VenueData) {
  const connection = await databasePool.getConnection()
  try {
    return await provisionVenue(connection, data)
  } finally {
    connection.release()
  }
}

async function count(table: string, venueId: number): Promise<number> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM ${table} WHERE venue_id = ?`, [venueId])
  return Number(rows[0]!.n)
}

async function venueOneTables(): Promise<unknown[]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    'SELECT code, pos_x, pos_y, width, height, capacity FROM dining_tables WHERE venue_id = ? ORDER BY code',
    [actor.venueId],
  )
  return rows
}

mysqlDescribe('provisionVenue — dữ liệu nền cơ sở mới (DB _test)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('nạp MID9 hai lần cho cùng kết quả và không đụng cơ sở 1', async () => {
    const before = await venueOneTables()
    const data11 = venueData(11)
    expect(await provision(venueData(11))).toEqual({ created: true })
    expect(await provision(venueData(11))).toEqual({ created: false })

    expect(await count('zones', 11)).toBe(5)
    expect(await count('dining_tables', 11)).toBe(data11.tables.length)
    expect(await count('floors', 11)).toBe(1)
    const [sources] = await databasePool.execute<RowDataPacket[]>(
      'SELECT code FROM booking_sources WHERE organization_id = 11 ORDER BY sort_order',
    )
    expect(sources.map((row) => String(row.code))).toEqual(['HOTLINE', 'FANPAGE', 'ZALO', 'SHAREHOLDER', 'STAFF', 'SOCIAL', 'OTHER'])

    const [settings] = await databasePool.execute<RowDataPacket[]>(
      "SELECT `key`, `value` FROM venue_settings WHERE venue_id = 11 ORDER BY `key`",
    )
    expect(Object.fromEntries(settings.map((row) => [row.key, row.value]))).toEqual({
      booking_window: { start: '19:30', end: '04:55' },
      export_zone_order: ['V', 'D', 'BAR', 'E', 'G'],
      guest_count_split: '22:30',
      highlight_tables: ['B10'],
      quick_times: ['21:00', '21:30', '22:00', '22:30'],
    })
    const [venue] = await databasePool.execute<RowDataPacket[]>(
      "SELECT TIME_FORMAT(business_day_start_local, '%H:%i') AS start FROM venues WHERE id = 11",
    )
    expect(venue[0]!.start).toBe('19:30')

    const [bar] = await databasePool.execute<RowDataPacket[]>(
      `SELECT dt.code, dt.kind, dt.capacity, dt.seq_no, z.code AS zone FROM dining_tables dt
       JOIN zones z ON z.venue_id = dt.venue_id AND z.id = dt.zone_id
       WHERE dt.venue_id = 11 AND dt.code = 'BAR01'`,
    )
    expect(bar[0]).toMatchObject({ kind: 'BAR_SEAT', capacity: 1, seq_no: 1, zone: 'BAR' })
    expect(await venueOneTables()).toEqual(before)
  })

  it('0080 mở khung đặt bàn MID9 cả ca, giữ nguyên Blank; sau 23:30 đặt được cho khách đến ngay', async () => {
    await provision(venueData(11))
    await provision(venueData(12))
    await databasePool.execute(
      `UPDATE venue_settings SET \`value\` = JSON_OBJECT('start', '19:30', 'end', '23:30')
       WHERE venue_id = 11 AND \`key\` = 'booking_window'`,
    )
    const mid9 = { ...actor, organizationId: 11, venueId: 11 }
    const [[table]] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM dining_tables WHERE venue_id = 11 AND code = 'V1'",
    )
    const book = () => createAndAssignBooking(mid9, {
      guestName: 'Khách OTW', partySize: 3, sourceCode: 'HOTLINE',
      expectedAt: '2026-12-24T00:30:00+07:00', businessDate: '2026-12-23', tableIds: [Number(table!.id)],
    }, new Date('2026-12-24T00:28:00+07:00'))
    invalidateVenueShift(mid9)
    await expect(book()).rejects.toMatchObject({ code: 'EXPECTED_AT_OUTSIDE_BOOKING_WINDOW' })

    const sql = readFileSync(new URL('../database/migrations/0080_mid9_booking_whole_shift.sql', import.meta.url), 'utf8')
    const statements = sql.replace(/^--.*$/gm, '').split(';').map((part) => part.trim()).filter((part) => part.startsWith('UPDATE'))
    expect(statements).toHaveLength(1)
    await databasePool.query(statements[0]!)
    invalidateVenueShift(mid9)

    const [windows] = await databasePool.execute<RowDataPacket[]>(
      "SELECT venue_id, `value` FROM venue_settings WHERE `key` = 'booking_window' ORDER BY venue_id",
    )
    expect(windows.filter((row) => row.venue_id >= 11).map((row) => row.value as unknown))
      .toEqual([{ start: '19:30', end: '04:55' }, { start: '17:00', end: '23:30' }])
    expect(await book()).toMatchObject({ status: 'BOOKED', businessDate: '2026-12-23' })
  })

  it('sửa toạ độ trong file rồi nạp lại thì cập nhật đúng bàn đó', async () => {
    const data = venueData(12)
    await provision(data)
    const moved = { ...data, tables: data.tables.map((t) => (t.code === 'VIP' ? { ...t, posX: t.posX + 5 } : t)) }
    await provision(moved)
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      "SELECT pos_x FROM dining_tables WHERE venue_id = 12 AND code = 'VIP'",
    )
    expect(rows[0]!.pos_x).toBe(data.tables.find((t) => t.code === 'VIP')!.posX + 5)
    expect(await count('dining_tables', 12)).toBe(data.tables.length)
  })

  it('bàn bỏ khỏi file thì thành RETIRED (không xoá), đưa lại vào file thì ACTIVE lại', async () => {
    const data = venueData(11)
    await provision({ ...data, tables: [...data.tables, { ...data.tables[0]!, code: 'OLD1', displayName: 'Bàn OLD1' }] })
    await provision(data)
    const status = async (code: string) => {
      const [rows] = await databasePool.execute<RowDataPacket[]>(
        'SELECT status FROM dining_tables WHERE venue_id = 11 AND code = ?', [code])
      return rows[0] ? String(rows[0].status) : undefined
    }
    expect(await status('OLD1')).toBe('RETIRED')
    expect(await status('V1')).toBe('ACTIVE')
    await provision({ ...data, tables: [...data.tables, { ...data.tables[0]!, code: 'OLD1', displayName: 'Bàn OLD1' }] })
    expect(await status('OLD1')).toBe('ACTIVE')
  })

  it('từ chối ghi đè cơ sở 1 và id đã thuộc tổ chức khác', async () => {
    const data = venueData(11)
    await expect(provision({ ...data, organization: { ...data.organization, id: 1 } }))
      .rejects.toThrow('không được ghi đè cơ sở 1')
    await expect(provision({ ...data, venue: { ...data.venue, id: 1 } }))
      .rejects.toThrow('không được ghi đè cơ sở 1')

    await databasePool.execute("INSERT INTO organizations (id, code, name) VALUES (11, 'KHAC', 'Khác')")
    await expect(provision(data)).rejects.toThrow('Tổ chức 11 đã có với mã KHAC')
    expect(await count('dining_tables', 11)).toBe(0)
  })

  it('từ chối khi venue id đã thuộc tổ chức khác', async () => {
    const data = venueData(11)
    await databasePool.execute("INSERT INTO organizations (id, code, name) VALUES (12, 'BLANK', 'Blank')")
    await databasePool.execute("INSERT INTO venues (id, organization_id, code, name) VALUES (11, 12, 'MID9', 'MID9')")
    await expect(provision(data)).rejects.toThrow('Cơ sở 11 đã thuộc tổ chức 12')
  })
})
