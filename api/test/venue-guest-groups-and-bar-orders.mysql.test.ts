/**
 * Đợt 2 — việc 101 và 303, chạy qua HTTP với bản API riêng của từng quán, như khi triển khai.
 *
 * 101: MID9 và Blank lưu 2 khách Việt + 2 khách Nga; đổi, ghép, tách, đổi chỗ không làm lệch nhóm nào hay tổng 4.
 *      21GAM giữ form chỉ có tổng: lượt khách luôn là "chưa phân loại".
 * 303: Bartender của MID9 gửi được đơn cho từng ghế 1–9 và bàn B10, và không chạm được lượt khách của quán khác.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import type { Express } from 'express'
import type { Pool, RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date('2030-10-24T23:30:00+07:00'),
}))

import { hashPassword } from '../src/auth/password.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { provisionVenue, type VenueData } from '../src/database/provision-venue.js'
import { guestMixFromRow, type GuestMix, type GuestMixRow } from '../src/modules/visits/guest-mix.js'
import { businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const PASSWORD = 'mat-khau-chi-dung-cho-test-2030'
const mix: GuestMix = { local: 2, russian: 2, european: 0, asian: 0, foreignUnknown: 0 }
const otherMix: GuestMix = { local: 1, russian: 0, european: 3, asian: 0, foreignUnknown: 0 }
/** `mix` null: form của quán không gửi tệp khách. */
const VENUES = [
  { id: 1, name: '21GAM', mix: null, otherMix: null },
  { id: 11, name: 'MID9', mix, otherMix },
  { id: 12, name: 'Blank', mix, otherMix },
] as const
type VenueId = (typeof VENUES)[number]['id']
const ROLES = { reception: ['RECEPTIONIST', 'receptionist'], bar: ['BAR', 'waiter'], owner: ['OWNER', 'admin'] } as const
type RoleName = keyof typeof ROLES

const apps = new Map<VenueId, { app: Express; pool: Pool }>()
const sessions = new Map<string, Promise<{ agent: ReturnType<typeof request.agent>; csrf: string }>>()
const menu = new Map<VenueId, { variantId: number; priceId: number }>()

async function rows<T>(sql: string, values: (string | number)[] = []): Promise<(RowDataPacket & T)[]> {
  return (await databasePool.execute<(RowDataPacket & T)[]>(sql, values))[0]
}
function ok<T>(response: request.Response, status = 200): T {
  expect(response.status, JSON.stringify(response.body)).toBe(status)
  return response.body as T
}

async function send(venueId: VenueId, role: RoleName, method: 'get' | 'post', path: string, body: object = {}) {
  const username = `v${venueId}_${role}`
  let session = sessions.get(username)
  if (!session) {
    session = (async () => {
      const agent = request.agent(apps.get(venueId)!.app)
      const response = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin)
        .send({ username, password: PASSWORD, portal: ROLES[role][1] })
      return { agent, csrf: ok<{ csrfToken: string }>(response).csrfToken }
    })()
    sessions.set(username, session)
  }
  const { agent, csrf } = await session
  const call = agent[method](`/api/v1${path}`).set('Origin', env.webOrigin)
  if (method === 'get') return call
  const key = randomUUID()
  return call.set('X-CSRF-Token', csrf).set('Idempotency-Key', key).send({ ...body, idempotencyKey: key })
}

const visitVersion = async (id: number) =>
  Number((await rows<{ version: number }>('SELECT version FROM visits WHERE id = ?', [id]))[0]!.version)
const activeTables = async (visitId: number) => (await rows<{ table_id: number }>(
  'SELECT table_id FROM table_allocations WHERE visit_id = ? AND released_at IS NULL ORDER BY table_id', [visitId],
)).map((row) => Number(row.table_id))

let passwordHash: string

beforeAll(async () => {
  if (process.env.RUN_MYSQL_INTEGRATION !== '1') return
  await initializeFixture()
  passwordHash = await hashPassword(PASSWORD)
  for (const { id } of VENUES) {
    vi.resetModules()
    vi.stubEnv('ORGANIZATION_ID', String(id))
    vi.stubEnv('VENUE_ID', String(id))
    try {
      apps.set(id, { app: (await import('../src/app.js')).app, pool: (await import('../src/database/pool.js')).databasePool })
    } finally {
      vi.unstubAllEnvs()
    }
  }
}, 60_000)

afterAll(async () => {
  if (process.env.RUN_MYSQL_INTEGRATION === '1') await clearFixture()
  for (const { pool } of apps.values()) await pool.end()
  await databasePool.end()
})

async function seedVenues(): Promise<void> {
  sessions.clear()
  await resetFixture()
  await databasePool.execute("UPDATE venues SET code = '21GAM', name = '21GAM' WHERE id = 1")
  for (const code of ['A2', 'A3', 'A4']) {
    await databasePool.execute(
      `INSERT INTO dining_tables (organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES (1, 1, ?, ?, ?, 'TABLE', 4, 50, 60)`, [tableId, code, code])
  }
  const connection = await databasePool.getConnection()
  try {
    for (const id of [11, 12]) {
      await provisionVenue(connection, JSON.parse(
        readFileSync(new URL(`../database/venues/venue-${id}.json`, import.meta.url), 'utf8')) as VenueData)
    }
  } finally { connection.release() }
  for (const { id: venueId } of VENUES) {
    for (const [index, [name, [role]]] of Object.entries(ROLES).entries()) {
      const id = 20_000 + venueId * 100 + index
      await databasePool.execute('INSERT INTO users (id, username, display_name, password_hash) VALUES (?, ?, ?, ?)',
        [id, `v${venueId}_${name}`, `${name} ${venueId}`, passwordHash])
      await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, ?)', [id, venueId, id])
      await databasePool.execute(
        'INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id) SELECT ?, ?, id, ? FROM roles WHERE code = ?',
        [venueId, id, venueId, role])
    }
    const itemId = await insertMenuItem({
      venueId, categoryId: await insertMenuCategory(venueId, 'THU'), code: 'MON_BAR', name: 'Món Bar', station: 'BAR',
      verifiedByUserId: 20_000 + venueId * 100,
    })
    const variantId = await insertMenuVariant({ venueId, itemId, code: 'GLASS', unit: 'GLASS' })
    menu.set(venueId, { variantId, priceId: await insertMenuPrice(venueId, variantId, 40_000) })
  }
}

mysqlDescribe('Việc 101 — số khách theo nhóm khi đổi, ghép, tách bàn (MySQL)', () => {
  beforeEach(seedVenues, 60_000)

  describe.each(VENUES)('$name', ({ id: venueId, mix: sentMix, otherMix: sentOther }) => {
    const post = (path: string, body: object) => send(venueId, 'reception', 'post', path, body)
    const withMix = (value: GuestMix | null) => (value ? { guestMix: value } : {})
    const freeTables = async () => (await rows<{ id: number }>(
      "SELECT id FROM dining_tables WHERE venue_id = ? AND kind = 'TABLE' AND status = 'ACTIVE' AND capacity >= 4 ORDER BY id LIMIT 4",
      [venueId])).map((row) => Number(row.id))

    /** Tổng và từng nhóm: dòng trong DB, và sơ đồ Lễ tân trên MỌI bàn của khách. */
    async function expectGuests(owner: { visitId: number } | { bookingId: number }, tables: number[], want: GuestMix | null) {
      const [table, id, size] = 'visitId' in owner
        ? ['visits', owner.visitId, 'guest_count'] as const : ['reservations', owner.bookingId, 'party_size'] as const
      const [row] = await rows<GuestMixRow & Record<string, number>>(`SELECT * FROM ${table} WHERE id = ?`, [id])
      expect(Number(row![size])).toBe(4)
      expect(guestMixFromRow(row!)).toEqual(want)
      const floor = ok<{ tables: { tableId: number; claim: { visitId: number | null; partySize: number; guestMix: GuestMix | null } | null }[] }>(
        await send(venueId, 'reception', 'get', `/tables?date=${businessDate}`))
      const seated = floor.tables.filter((item) => tables.includes(item.tableId))
      expect(seated).toHaveLength(tables.length)
      for (const item of seated) expect(item.claim).toMatchObject({ partySize: 4, guestMix: want })
    }

    it('khách đang ngồi: đổi → ghép → tách → đổi chỗ với bàn khác, báo cáo cuối ngày khớp', async () => {
      const [first, second, third, fourth] = await freeTables() as [number, number, number, number]
      const { visitId } = ok<{ visitId: number }>(await post('/bookings/walk-ins', {
        partySize: 4, businessDate, tableIds: [first], ...withMix(sentMix),
      }), 201)
      await expectGuests({ visitId }, [first], sentMix)

      ok(await post(`/visits/${visitId}/move`, { version: await visitVersion(visitId), tableIds: [second] }))
      expect(await activeTables(visitId)).toEqual([second])
      await expectGuests({ visitId }, [second], sentMix)

      const { group } = ok<{ group: { id: number } }>(
        await post(`/visits/${visitId}/merge`, { version: await visitVersion(visitId), tableIds: [second, third] }))
      expect(await activeTables(visitId)).toEqual([second, third])
      await expectGuests({ visitId }, [second, third], sentMix)

      ok(await post(`/tables/groups/${group.id}/split`, {
        keepTableIds: [third], expectedTableIds: [second, third], owner: { kind: 'VISIT', id: visitId },
      }))
      expect(await activeTables(visitId)).toEqual([third])
      await expectGuests({ visitId }, [third], sentMix)

      const other = ok<{ visitId: number }>(await post('/bookings/walk-ins', {
        partySize: 4, businessDate, tableIds: [fourth], ...withMix(sentOther),
      }), 201)
      ok(await post('/bookings/swap-seated', {
        first: { kind: 'VISIT', id: visitId, version: await visitVersion(visitId) },
        second: { kind: 'VISIT', id: other.visitId, version: await visitVersion(other.visitId) },
      }))
      expect([await activeTables(visitId), await activeTables(other.visitId)]).toEqual([[fourth], [third]])
      await expectGuests({ visitId }, [fourth], sentMix)
      await expectGuests({ visitId: other.visitId }, [third], sentOther)

      const report = ok<{ summary?: { guests: number } } & Record<string, unknown>>(
        await send(venueId, 'owner', 'get', `/reports/business?from=${businessDate}&to=${businessDate}`))
      const asianCountries = { chinese: 0, indian: 0, japanese: 0, korean: 0, other: 0, unsplit: 0 }
      const totals = sentMix
        ? { local: 3, russian: 2, european: 3, asian: 0, foreignUnknown: 0, unclassified: 0, asianCountries }
        : { local: 0, russian: 0, european: 0, asian: 0, foreignUnknown: 0, unclassified: 8, asianCountries }
      expect(JSON.stringify(report)).toContain(`"guestMix":${JSON.stringify(totals)}`)
    })

    it('khách đã đặt, chưa đến: đổi → ghép → tách rồi mới nhận khách', async () => {
      const [first, second, third] = await freeTables() as [number, number, number]
      const { booking } = ok<{ booking: { id: number; version: number } }>(await post('/bookings/direct', {
        guestName: 'Khach nhom', partySize: 4, businessDate, expectedAt: `${businessDate}T23:30:00+07:00`,
        sourceCode: 'HOTLINE', tableIds: [first], ...withMix(sentMix),
      }), 201)
      const bookingId = booking.id
      const version = async () => Number((await rows<{ version: number }>('SELECT version FROM reservations WHERE id = ?', [bookingId]))[0]!.version)
      await expectGuests({ bookingId }, [first], sentMix)

      ok(await post(`/bookings/${bookingId}/assign`, { version: await version(), tableIds: [second] }))
      await expectGuests({ bookingId }, [second], sentMix)
      const { group } = ok<{ group: { id: number } }>(
        await post(`/bookings/${bookingId}/merge`, { version: await version(), tableIds: [second, third] }))
      await expectGuests({ bookingId }, [second, third], sentMix)
      ok(await post(`/tables/groups/${group.id}/split`, { keepTableIds: [second], expectedTableIds: [second, third] }))
      await expectGuests({ bookingId }, [second], sentMix)

      ok(await post(`/bookings/${bookingId}/check-in`, { version: await version() }))
      const visitId = Number((await rows<{ visit_id: number }>('SELECT visit_id FROM reservations WHERE id = ?', [bookingId]))[0]!.visit_id)
      expect(await activeTables(visitId)).toEqual([second])
      await expectGuests({ visitId }, [second], sentMix)
    })
  })
})

mysqlDescribe('Việc 303 — Bartender MID9 lên đơn cho khách quầy (MySQL)', () => {
  beforeEach(seedVenues, 60_000)
  const line = (venueId: VenueId) => [{ ...menu.get(venueId)!, priceVersion: 1, quantity: 1 }]

  it('gửi được đơn cho từng ghế 1–9 và bàn B10, mỗi đơn đúng một lượt khách', async () => {
    const codes = [...Array.from({ length: 9 }, (_, index) => `BAR0${index + 1}`), 'B10']
    const bar = await rows<{ id: number; code: string }>(
      `SELECT dt.id, dt.code FROM dining_tables dt JOIN zones z ON z.id = dt.zone_id
       WHERE dt.venue_id = 11 AND dt.status = 'ACTIVE' AND z.code = 'BAR'`)
    expect(bar.map((table) => table.code).sort()).toEqual([...codes].sort())
    for (const code of codes) {
      const { visitId } = ok<{ visitId: number }>(await send(11, 'reception', 'post', '/bookings/walk-ins', {
        partySize: 1, guestMix: { local: 1, russian: 0, european: 0, asian: 0, foreignUnknown: 0 }, businessDate, tableIds: [Number(bar.find((table) => table.code === code)!.id)],
      }), 201)
      const floor = ok<{ tables: { tableId: number; claim: { visitId: number | null } | null }[] }>(
        await send(11, 'bar', 'get', `/tables/service?date=${businessDate}`))
      expect(floor.tables.find((table) => table.claim?.visitId === visitId), code).toBeDefined()
      const { order } = ok<{ order: { orderId: number } }>(
        await send(11, 'bar', 'post', '/waiter/orders', { visitId, lines: line(11) }), 201)
      const [saved] = await rows<{ venue_id: string; visit_id: string }>(
        'SELECT venue_id, visit_id FROM sales_orders WHERE id = ?', [order.orderId])
      expect([Number(saved!.venue_id), Number(saved!.visit_id)], code).toEqual([11, visitId])
    }
    expect(await rows('SELECT id FROM sales_orders')).toHaveLength(codes.length)
  })

  it('không lên đơn được cho lượt khách của quán khác, không dùng được món của quán khác', async () => {
    const [table] = await rows<{ id: number }>(
      "SELECT id FROM dining_tables WHERE venue_id = 12 AND status = 'ACTIVE' ORDER BY id LIMIT 1")
    const foreign = ok<{ visitId: number }>(await send(12, 'reception', 'post', '/bookings/walk-ins', {
      partySize: 1, guestMix: { local: 1, russian: 0, european: 0, asian: 0, foreignUnknown: 0 }, businessDate, tableIds: [Number(table!.id)],
    }), 201)
    const [seat] = await rows<{ id: number }>("SELECT id FROM dining_tables WHERE venue_id = 11 AND code = 'BAR01'")
    const own = ok<{ visitId: number }>(await send(11, 'reception', 'post', '/bookings/walk-ins', {
      partySize: 1, guestMix: { local: 1, russian: 0, european: 0, asian: 0, foreignUnknown: 0 }, businessDate, tableIds: [Number(seat!.id)],
    }), 201)
    const refused = await send(11, 'bar', 'post', '/waiter/orders', { visitId: foreign.visitId, lines: line(11) })
    expect(refused.status, JSON.stringify(refused.body)).toBe(404)
    const wrongMenu = await send(11, 'bar', 'post', '/waiter/orders', { visitId: own.visitId, lines: line(12) })
    expect(wrongMenu.status, JSON.stringify(wrongMenu.body)).toBeGreaterThanOrEqual(400)
    expect(wrongMenu.status).toBeLessThan(500)
    expect(await rows('SELECT id FROM sales_orders')).toEqual([])
  })
})
