/**
 * Kế hoạch 3 cơ sở, Task 5 — Review Focus 3: mỗi cơ sở là một tổ chức riêng,
 * nên cùng một SĐT đặt bàn ở 2 cơ sở thành 2 hồ sơ khách riêng, và Lễ tân cơ
 * sở này tra cứu không thấy tên khách của cơ sở kia.
 */
import { readFileSync } from 'node:fs'
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { provisionVenue, type VenueData } from '../src/database/provision-venue.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { createBooking, createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { setSocialEnabled } from '../src/modules/social/social.repository.js'
import { findActiveSocialTable } from '../src/modules/tables/social-table.js'
import { lookupCustomers } from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const PHONE = '0901234567'
const now = new Date(`${businessDate}T19:00:00+07:00`)

function venueData(id: 11 | 12): VenueData {
  return JSON.parse(readFileSync(new URL(`../database/venues/venue-${id}.json`, import.meta.url), 'utf8')) as VenueData
}

/** Lễ tân fixture (user 9801) có thêm membership ở tổ chức `id`, như chủ quán gắn vào cơ sở mới. */
async function receptionistAt(id: 11 | 12) {
  const membershipId = 9800 + id * 10
  await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, 9801)', [membershipId, id])
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
     SELECT ?, ?, id, ? FROM roles WHERE code = 'RECEPTIONIST'`,
    [id, membershipId, id],
  )
  return { organizationId: id, venueId: id, userId: 9801, membershipId, portal: 'receptionist' as const }
}

function booking(guestName: string) {
  return {
    guestName,
    phoneNumber: PHONE,
    partySize: 2,
    businessDate,
    expectedAt: `${businessDate}T21:00:00+07:00`,
    sourceCode: 'HOTLINE',
  }
}

mysqlDescribe('3 cơ sở — khách tách theo tổ chức (DB _test)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    for (const id of [11, 12] as const) {
      const connection = await databasePool.getConnection()
      try {
        await provisionVenue(connection, venueData(id))
      } finally {
        connection.release()
      }
    }
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('MID9 có bàn ảo, Blank dùng ba bàn Đứng vật lý', async () => {
    const mid9 = await receptionistAt(11)
    const blank = await receptionistAt(12)
    await setSocialEnabled(mid9, true)
    expect(await findActiveSocialTable(mid9)).not.toBeNull()
    await expect(setSocialEnabled(blank, true)).rejects.toMatchObject({ code: 'SOCIAL_UNSUPPORTED' })
    expect(await findActiveSocialTable(blank)).toBeNull()
    const [tables] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM dining_tables WHERE organization_id = 12 AND venue_id = 12 AND kind = 'TABLE' AND code IN ('DUNG1','DUNG2','DUNG3')",
    )
    expect(tables).toHaveLength(3)
    const input = { businessDate, partySize: 2, tableIds: [Number(tables[0]!.id)] }
    await createWalkIn(blank, input)
    await expect(createWalkIn(blank, input)).rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
  })

  it('cùng SĐT ở ba quán thành ba hồ sơ, tra cứu không lẫn tên', async () => {
    await createBooking(actor, booking('Khách 21GAM'), now)
    const mid9 = await receptionistAt(11)
    const blank = await receptionistAt(12)
    await createBooking(mid9, booking('Anh Minh MID9'), now)
    await createBooking(blank, booking('Chị Lan Blank'), now)

    const [rows] = await databasePool.execute<RowDataPacket[]>(
      'SELECT organization_id, display_name, phone_hmac FROM customers WHERE phone_last3 = ? ORDER BY organization_id',
      ['567'],
    )
    expect(rows.map((row) => [Number(row.organization_id), String(row.display_name)])).toEqual([
      [actor.organizationId, 'Khách 21GAM'],
      [11, 'Anh Minh MID9'],
      [12, 'Chị Lan Blank'],
    ])
    // Cùng khoá HMAC dùng chung giữa 3 instance: cùng SĐT ra cùng phone_hmac,
    // khóa duy nhất theo tổ chức và quán giữ ba hồ sơ tách nhau.
    const [same] = await databasePool.execute<RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM customers WHERE phone_hmac = ?',
      [rows[0]!.phone_hmac],
    )
    expect(Number(same[0]!.n)).toBe(3)

    const atMid9 = JSON.stringify(await lookupCustomers(mid9, '567'))
    expect(atMid9).toContain('Anh Minh MID9')
    expect(atMid9).not.toContain('Chị Lan Blank')
    expect(atMid9).not.toContain('Khách 21GAM')
    const atBlank = JSON.stringify(await lookupCustomers(blank, '567'))
    expect(atBlank).toContain('Chị Lan Blank')
    expect(atBlank).not.toContain('Anh Minh MID9')
  })

  it('Task 7: text Zalo của MID9 theo tên và thứ tự khu của MID9; cơ sở 1 giữ mẫu 21Gam', async () => {
    const mid9 = await receptionistAt(11)
    await createBooking(mid9, booking('Anh Minh MID9'), now)
    const input = await getDailyBookingTextInput(mid9, businessDate)
    expect(input.zoneOrder).toEqual(['V', 'D', 'BAR', 'E', 'G'])
    // 22/12/2026: B10 là bàn to của MID9; cơ sở 1 không có khoá nên text không đổi.
    expect(input.highlightTables).toEqual(['B10'])
    const text = formatDailyBookingText(input)
    expect(text).toMatch(/^Danh sách bàn đặt MID9 /)
    expect(text).toContain('KHU V\n\n-BC (Bàn Chờ +0):\n\n-V1:')
    expect(text.indexOf('\nKHU D\n')).toBeLessThan(text.indexOf('\nQUẦY BAR\n'))
    expect(text.indexOf('\nQUẦY BAR\n')).toBeLessThan(text.indexOf('\nKHU G\n'))
    expect(text).toContain('QUẦY BAR\n\n-1:\n\n-2:')
    expect(text).toContain('-🪑 B10:')
    // Biên bản họp anh Bằng 14/12/2026: MID9 chia K sớm/K sau ở 22:30.
    expect(text).toContain('Khách vào trước 22:30: ')
    expect(text).toContain('Khách vào sau 22:30: ')
    // Việc 103: MID9 tách khách Việt / nước ngoài thành hai dòng ngay dưới Tổng khách; booking này chưa phân loại.
    expect(text).toMatch(/Tổng bàn\/ Tổng khách: 1\/(\d+)\nTổng khách Việt: 0\nTổng khách nước ngoài: 0 \(Nga 0, Châu Âu 0, Châu Á 0\)\nKhách chưa phân loại: \1\nTổng bàn Walk-in/)
    expect((await getDailyBookingTextInput(await receptionistAt(12), businessDate)).splitGuestMix).toBe(true)

    const home = await getDailyBookingTextInput({ ...actor, userId: 9801, membershipId: 9801 }, businessDate)
    expect(home).not.toHaveProperty('zoneOrder')
    expect(home).not.toHaveProperty('highlightTables')
    expect(home).not.toHaveProperty('splitGuestMix')
    expect(formatDailyBookingText(home)).not.toMatch(/Tổng khách Việt|nước ngoài|phân loại/i)
    expect(formatDailyBookingText(home)).toMatch(/^Danh sách bàn đặt 21Gam /)
    expect(formatDailyBookingText(home)).toContain('Khách vào trước 21:30: ')
  })
})
