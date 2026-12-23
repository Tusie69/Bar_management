/**
 * Đợt 2 form Lễ tân (đầu việc 107, 108, 113, 112), chạy trên cả ba quán với dữ liệu nền thật của MID9 và Blank.
 */
import { readFileSync } from 'node:fs'
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { provisionVenue, type VenueData } from '../src/database/provision-venue.js'
import {
  assignBookingTables, createBooking, createWalkIn, updateBooking,
} from '../src/modules/bookings/booking.repository.js'
import { compensateOperation, getUndoState } from '../src/modules/operations/operation.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import {
  getCustomerForBookingForm, suggestCustomers,
} from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import { createWaitlistEntry, seatWaitlistEntry } from '../src/modules/waitlist/waitlist.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, resetFixture, seedFixtureAccount, signInAtPortal,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const OLD_PHONE = '0901234567'
const NEW_PHONE = '0912345678'

function venueData(id: 11 | 12): VenueData {
  return JSON.parse(readFileSync(new URL(`../database/venues/venue-${id}.json`, import.meta.url), 'utf8')) as VenueData
}

async function provision(data: VenueData): Promise<void> {
  const connection = await databasePool.getConnection()
  try {
    await provisionVenue(connection, data)
  } finally {
    connection.release()
  }
}

async function receptionistAt(id: number): Promise<AuthenticatedActor> {
  if (id === actor.venueId) return { ...actor, portal: 'receptionist' }
  const membershipId = 9800 + id * 10
  await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, 9801)', [membershipId, id])
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
     SELECT ?, ?, id, ? FROM roles WHERE code = 'RECEPTIONIST'`,
    [id, membershipId, id],
  )
  return { organizationId: id, venueId: id, userId: 9801, membershipId, portal: 'receptionist' }
}

/** Bốn bàn thường của quán, đặt sức chứa 5 để cả ba quán cùng một phép thử "7 khách, bàn 5 chỗ". */
async function fiveSeatTables(who: AuthenticatedActor): Promise<number[]> {
  if (who.venueId === actor.venueId) {
    // Dữ liệu mẫu của 21GAM không có nguồn OTHER, mà giữ bàn từ Bàn chờ cần nguồn này.
    await databasePool.execute(
      "INSERT IGNORE INTO booking_sources (organization_id, code, name) VALUES (?, 'OTHER', 'Khác')", [who.organizationId],
    )
    await databasePool.execute(
      `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES ${[990_021, 990_022, 990_023, 990_024].map((id) => `(${id}, ?, ?, 9801, 'T${id}', 'T${id}', 'TABLE', 5, 20, 10)`).join(',')}`,
      Array.from({ length: 4 }, () => [who.organizationId, who.venueId]).flat(),
    )
    return [990_021, 990_022, 990_023, 990_024]
  }
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    "SELECT id FROM dining_tables WHERE venue_id = ? AND kind = 'TABLE' AND code <> 'SOCIAL' AND is_spare = 0 ORDER BY id LIMIT 4",
    [who.venueId],
  )
  const ids = rows.map((row) => Number(row.id))
  await databasePool.execute(`UPDATE dining_tables SET capacity = 5 WHERE id IN (${ids.join(',')})`)
  return ids
}

function booking(guestName: string, extra: { phoneNumber?: string; partySize?: number } = {}) {
  return {
    guestName, partySize: 2, businessDate, expectedAt: `${businessDate}T21:00:00+07:00`, sourceCode: 'HOTLINE', ...extra,
  }
}

async function phoneRevealLogs(venueId: number): Promise<RowDataPacket[]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    "SELECT entity_id, changes FROM operation_log WHERE venue_id = ? AND action = 'CUSTOMER_PHONE_REVEAL'",
    [venueId],
  )
  return rows
}

mysqlDescribe('đợt 2 form Lễ tân, ba quán (DB _test)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await provision(venueData(11))
    await provision(venueData(12))
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it.each([env.venueId, 11, 12])('113, quán %i: 7 khách vào bàn 5 chỗ vẫn lưu ở mọi đường', async (venueId) => {
    const who = await receptionistAt(venueId)
    const [first, second, third, fourth] = await fiveSeatTables(who) as [number, number, number, number]
    const party = { partySize: 7 }

    const created = await createBooking(who, booking('Đặt bàn 7 khách', party), now)
    await assignBookingTables(who, created.id, created.version, [first])

    await createWalkIn(who, { businessDate, ...party, tableIds: [second] })

    const waiting = await createWaitlistEntry(who, {
      guestName: 'Chờ 7 khách', businessDate, contactChannel: 'IN_PERSON', ...party,
    })
    await seatWaitlistEntry(who, { entryId: waiting.id, expectedVersion: 1, tableIds: [third], arrived: true }, now)
    const later = await createWaitlistEntry(who, {
      guestName: 'Chờ giữ bàn 7 khách', businessDate, contactChannel: 'IN_PERSON', ...party,
    })
    await seatWaitlistEntry(who, { entryId: later.id, expectedVersion: 1, tableIds: [fourth] }, now)

    const [allocations] = await databasePool.execute<RowDataPacket[]>(
      'SELECT table_id FROM table_allocations WHERE venue_id = ? AND released_at IS NULL ORDER BY table_id', [venueId],
    )
    expect(allocations.map((row) => Number(row.table_id))).toEqual([first, second, third, fourth])
  })

  it.each([env.venueId, 11, 12])('113, quán %i: hoàn tác về bàn nhỏ hơn số khách không bị chặn', async (venueId) => {
    const who = await receptionistAt(venueId)
    const [first, second] = await fiveSeatTables(who) as [number, number]
    const device = { ...who, authSessionId: 20_001 }
    const created = await createBooking(who, booking('Hoàn tác 7 khách', { partySize: 7 }), now)
    const assigned = await assignBookingTables(who, created.id, created.version, [first])
    await assignBookingTables(device, assigned.id, assigned.version, [second])
    await compensateOperation(device, (await getUndoState(device)).undo!.operationId, 'undo')
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      'SELECT table_id FROM table_allocations WHERE venue_id = ? AND released_at IS NULL', [venueId],
    )
    expect(rows.map((row) => Number(row.table_id))).toEqual([first])
  })

  it.each([env.venueId, 11, 12])('107, quán %i: đổi SĐT booking đã xếp bàn, ô bàn và nhật ký theo số mới', async (venueId) => {
    const who = await receptionistAt(venueId)
    const [first] = await fiveSeatTables(who) as [number]
    const input = booking('Anh Đổi Số', { phoneNumber: OLD_PHONE })
    const created = await createBooking(who, input, now)
    const assigned = await assignBookingTables(who, created.id, created.version, [first])
    await updateBooking(who, created.id, { ...input, phoneNumber: NEW_PHONE, expectedVersion: assigned.version }, now)

    const cell = JSON.stringify((await getFloorProjection(who, businessDate, now)).tables.find((table) => table.id === first))
    expect(cell).toContain('"678"')
    expect(cell).not.toContain('"567"')

    const [logs] = await databasePool.execute<RowDataPacket[]>(
      "SELECT changes FROM operation_log WHERE venue_id = ? AND action = 'RESERVATION_UPDATED' AND entity_id = ?",
      [venueId, created.id],
    )
    expect(logs).toHaveLength(1)
    const changes = JSON.stringify(logs[0]!.changes)
    expect(changes).toContain('phoneNumber')
    expect(changes).not.toContain(NEW_PHONE.slice(1))

    const [links] = await databasePool.execute<RowDataPacket[]>(
      'SELECT c.venue_id, c.phone_last3 FROM reservations r JOIN customers c ON c.id = r.customer_id WHERE r.id = ?', [created.id],
    )
    expect(links[0]).toMatchObject({ phone_last3: '678' })
    expect(Number(links[0]!.venue_id)).toBe(venueId)
  })

  it('108: gợi ý chỉ có khách của quán mình, 3 số cuối, không ghi nhật ký', async () => {
    const venues = [await receptionistAt(env.venueId), await receptionistAt(11), await receptionistAt(12)]
    for (const who of venues) {
      await createBooking(who, booking(`Trần Minh ${who.venueId}`, { phoneNumber: OLD_PHONE }), now)
    }
    for (const who of venues) {
      for (const query of ['minh', '567', OLD_PHONE]) {
        const items = await suggestCustomers(who, query)
        expect(items, `${who.venueId} ${query}`).toHaveLength(1)
        expect(items[0]).toEqual({
          id: items[0]!.id, name: `Trần Minh ${who.venueId}`, phoneLast3: '567',
          visitCount: 0, lastVisitAt: null, isShareholder: false,
        })
      }
      expect(await phoneRevealLogs(who.venueId)).toHaveLength(0)
    }
    await expect(suggestCustomers(venues[0]!, 'm')).rejects.toMatchObject({ status: 422 })
  })

  it('108: chạm một khách thì có số đầy đủ và đúng một dòng nhật ký; khách quán khác là 404', async () => {
    const mid9 = await receptionistAt(11)
    const blank = await receptionistAt(12)
    await createBooking(mid9, booking('Khách MID9', { phoneNumber: OLD_PHONE }), now)
    const [picked] = await suggestCustomers(mid9, 'mid9')
    expect(await getCustomerForBookingForm(mid9, picked!.id)).toEqual({
      id: picked!.id, name: 'Khách MID9', phoneNumber: '+84901234567',
    })
    const logs = await phoneRevealLogs(11)
    expect(logs).toHaveLength(1)
    expect(JSON.stringify(logs[0]!.changes)).toContain('BOOKING_FORM_FILL')

    await expect(getCustomerForBookingForm(blank, picked!.id)).rejects.toMatchObject({ status: 404, code: 'CUSTOMER_NOT_FOUND' })
    expect(await phoneRevealLogs(12)).toHaveLength(0)
  })

  it('108 qua HTTP: đúng quyền mới xem được, và cần CSRF', async () => {
    await createBooking(actor, booking('Khách HTTP', { phoneNumber: OLD_PHONE }), now)
    const { agent, csrfToken } = await login()
    const list = await agent.get('/api/v1/le-tan/khach-hang/goi-y').query({ q: 'khach http' })
    expect(list.status).toBe(200)
    const items = (list.body as { items: { id: number }[] }).items
    expect(items).toHaveLength(1)
    expect(JSON.stringify(list.body)).not.toContain('901234567')
    const path = `/api/v1/le-tan/khach-hang/${items[0]!.id}/dien-form`

    expect((await agent.post(path).set('Origin', env.webOrigin).send({})).status).toBe(403)
    const filled = await agent.post(path).set('Origin', env.webOrigin).set('X-CSRF-Token', csrfToken).send({})
    expect(filled.status).toBe(200)
    expect(filled.headers['cache-control']).toContain('no-store')
    expect(filled.body).toMatchObject({ customer: { phoneNumber: '+84901234567' } })

    await seedFixtureAccount(9811, 'integration_cashier', 'CASHIER')
    const cashier = await signInAtPortal('integration_cashier', 'cashier')
    expect((await cashier.agent.get('/api/v1/le-tan/khach-hang/goi-y').query({ q: 'khach' })).status).toBe(403)
    expect((await cashier.agent.post(path).set('Origin', env.webOrigin).set('X-CSRF-Token', cashier.csrfToken).send({})).status).toBe(403)
    expect(await phoneRevealLogs(env.venueId)).toHaveLength(1)

    // Tắt riêng quyền xem số: vẫn gợi ý được, nhưng không lấy được số đầy đủ.
    const [removed] = await databasePool.execute<RowDataPacket[]>(
      `SELECT rp.role_id, rp.permission_id FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
       JOIN permissions p ON p.id = rp.permission_id WHERE r.code = 'RECEPTIONIST' AND p.code = 'customer.phone.reveal'`,
    )
    expect(removed).toHaveLength(1)
    const pair = [Number(removed[0]!.role_id), Number(removed[0]!.permission_id)]
    await databasePool.execute('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?', pair)
    try {
      const limited = await login()
      expect((await limited.agent.get('/api/v1/le-tan/khach-hang/goi-y').query({ q: 'khach' })).status).toBe(200)
      expect((await limited.agent.post(path).set('Origin', env.webOrigin).set('X-CSRF-Token', limited.csrfToken).send({})).status).toBe(403)
    } finally {
      await databasePool.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', pair)
    }
  })

  it('112 và 113: nạp lại sơ đồ giữ nguyên id bàn, đổi chỗ B1/B2 và lấy sức chứa mới', async () => {
    const read = async () => {
      const [rows] = await databasePool.execute<RowDataPacket[]>(
        "SELECT id, code, pos_y, capacity FROM dining_tables WHERE venue_id = 12 AND code IN ('B1', 'B2', 'S1') ORDER BY code",
      )
      return rows.map((row) => ({ id: Number(row.id), code: String(row.code), y: Number(row.pos_y), capacity: Number(row.capacity) }))
    }
    // Quán đang chạy sơ đồ cũ: B1 trên B2, bàn 4 chỗ, khu S 2 chỗ.
    const fresh = await read()
    await databasePool.execute("UPDATE dining_tables SET pos_y = ?, capacity = 4 WHERE venue_id = 12 AND code = 'B1'", [fresh[1]!.y])
    await databasePool.execute("UPDATE dining_tables SET pos_y = ?, capacity = 4 WHERE venue_id = 12 AND code = 'B2'", [fresh[0]!.y])
    await databasePool.execute("UPDATE dining_tables SET capacity = 2 WHERE venue_id = 12 AND code = 'S1'")
    const old = await read()
    await provision(venueData(12))
    const after = await read()
    expect(after).toEqual(fresh)
    expect(after.map((table) => table.id)).toEqual(old.map((table) => table.id))
    expect(after[0]!.y).toBeGreaterThan(after[1]!.y)
    expect(after.map((table) => table.capacity)).toEqual([6, 6, 6])
  })
})
