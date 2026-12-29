/**
 * Yêu cầu 22/12/2026 — xóa hẳn lượt nhập nhầm: khách vào xem rồi về, chưa gọi món. Mọi dòng của lượt đó rời các bảng vận
 * hành, báo cáo và text như chưa từng nhập, `operation_log` chỉ còn một dòng không có tên và số điện thoại.
 * Việc 106 (24/12/2026): nguyên các dòng đó, người xóa và giờ xóa nằm ở `purged_entries` / `purged_entry_rows`; không màn nào
 * đọc được.
 */
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date('2030-10-24T19:00:00+07:00'),
}))

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import type { PurgedEntryPage } from '../src/modules/operations/purged-entry.repository.js'
import { revealPhoneNumber } from '../src/modules/bookings/phone-security.js'
import { businessReport } from '../src/modules/reports/report.repository.js'
import { purgeBooking as purgeBookingRow, purgeVisit as purgeVisitRow } from '../src/modules/visits/entry-purge.repository.js'
import { removeShareholder } from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, otherVenueId, resetFixture, seedFixtureAccount, signInAtPortal,
  tableId,
} from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const secondTableId = 9821
const guestName = 'Zuxnhapnham'
const phoneNumber = '0987654321'
const guest = { guestName, phoneNumber, partySize: 2 }
const anonymous = { guestName: undefined, phoneNumber: undefined }
const bookingBody = {
  ...guest, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, sourceCode: 'HOTLINE', note: 'Zuxghichu',
}

type Row = RowDataPacket & Record<string, unknown>
type Client = (path: string, body: object, key?: string) => request.Test
let reception: Client
let receptionPut: Client
let receptionPatch: Client
let waiter: Client

async function rows(sql: string, values: (string | number)[] = []): Promise<Row[]> {
  const [result] = await databasePool.execute<Row[]>(sql, values)
  return result
}

/** Gửi như trình duyệt: qua route, đủ CSRF và khoá chống lặp. */
function clientOf(session: Awaited<ReturnType<typeof login>>, method: 'post' | 'put' | 'patch' = 'post'): Client {
  return (path, body, key = randomUUID()) => session.agent[method](`/api/v1${path}`)
    .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', key).send(body)
}

/** Số dòng của mọi bảng nghiệp vụ. Nhật ký, khoá chống lặp, phiên đăng nhập và bảng lưu trữ kiểm riêng. */
async function tableCounts(): Promise<Record<string, number>> {
  const tables = await rows(`SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'
      AND table_name NOT IN ('operation_log', 'idempotency_keys', 'auth_sessions', 'purged_entries', 'purged_entry_rows') ORDER BY table_name`)
  const counts: Record<string, number> = {}
  for (const { name } of tables) {
    counts[String(name)] = Number((await rows(`SELECT COUNT(*) AS total FROM \`${String(name)}\``))[0]!.total)
  }
  return counts
}

/** Cột chữ hoặc JSON nào, ở bất kỳ bảng nào ngoài bảng lưu trữ, còn chứa một trong các chuỗi này. */
async function leaks(...needles: string[]): Promise<string[]> {
  const columns = await rows(`SELECT table_name AS t, column_name AS c FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name NOT IN ('purged_entries', 'purged_entry_rows') AND data_type IN ('char', 'varchar', 'text', 'mediumtext', 'longtext', 'json')`)
  const byTable = new Map<string, string[]>()
  for (const { t, c } of columns) byTable.set(String(t), [...byTable.get(String(t)) ?? [], String(c)])
  const found: string[] = []
  for (const [table, names] of byTable) {
    const stored = JSON.stringify(await rows(`SELECT ${names.map((name) => `\`${name}\``).join(', ')} FROM \`${table}\``)).toLowerCase()
    if (needles.some((needle) => stored.includes(needle.toLowerCase()))) found.push(table)
  }
  return found
}

/** Những gì người quản lý đọc: báo cáo và text booking trong ngày. */
async function readings(): Promise<unknown> {
  return JSON.parse(JSON.stringify({
    report: await businessReport(actor, { from: businessDate, to: businessDate }),
    text: formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate)),
  }))
}

async function versionOf(table: 'reservations' | 'visits' | 'waitlist_entries', id: number): Promise<number> {
  return Number((await rows(`SELECT version FROM ${table} WHERE id = ?`, [id]))[0]!.version)
}

function bodyOf<T>(response: request.Response, status: number): T {
  expect(response.status, JSON.stringify(response.body)).toBe(status)
  return response.body as T
}

async function walkIn(body: object = {}, key?: string): Promise<number> {
  return bodyOf<{ visitId: number }>(
    await reception('/bookings/walk-ins', { ...guest, businessDate, tableIds: [tableId], ...body }, key), 201,
  ).visitId
}

interface Booking { id: number; version: number }

async function book(body: object = {}, key?: string): Promise<Booking> {
  return bodyOf<{ booking: Booking }>(
    await reception('/bookings/direct', { ...bookingBody, tableIds: [tableId], ...body }, key), 201,
  ).booking
}

async function checkIn(bookingId: number): Promise<number> {
  bodyOf(await reception(`/bookings/${bookingId}/check-in`, { version: await versionOf('reservations', bookingId) }), 200)
  return Number((await rows('SELECT visit_id FROM reservations WHERE id = ?', [bookingId]))[0]!.visit_id)
}

const purgeVisit = async (id: number) => reception(`/visits/${id}/purge`, { version: await versionOf('visits', id) })
const purgeBooking = async (id: number) => reception(`/bookings/${id}/purge`, { version: await versionOf('reservations', id) })
const errorCode = (response: request.Response) => (response.body as { error?: { code?: string } }).error?.code
const entryLog = () => rows(`SELECT id, action, entity_type, entity_id, changes, is_undoable, change_seq FROM operation_log
  WHERE entity_type IN ('visit', 'reservation', 'waitlist_entry') ORDER BY id`)

type Archived = Record<string, unknown>
const archivedRows = async (table: string): Promise<Archived[]> =>
  (await rows('SELECT row_data FROM purged_entry_rows WHERE source_table = ? ORDER BY id', [table])).map((row) => row.row_data as Archived)
const archivedIds = async (table: string): Promise<number[]> =>
  (await rows('SELECT source_id FROM purged_entry_rows WHERE source_table = ? ORDER BY id', [table])).map((row) => Number(row.source_id))

async function insertOrder(visitId: number): Promise<void> {
  await databasePool.execute(
    `INSERT INTO sales_orders (organization_id, venue_id, visit_id, visit_sequence, business_date,
       ordered_by_user_id, ordered_by_membership_id, line_count, item_count, total_amount_vnd)
     VALUES (?, ?, ?, 1, ?, ?, ?, 1, 1, 50000)`,
    [actor.organizationId, actor.venueId, visitId, businessDate, actor.userId, actor.membershipId])
}

mysqlDescribe('xóa hẳn lượt nhập nhầm (MySQL)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await databasePool.execute(
      `INSERT INTO dining_tables
        (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES (?, ?, ?, ?, 'A2', 'A2', 'TABLE', 4, 80, 10)`,
      [secondTableId, actor.organizationId, actor.venueId, tableId],
    )
    await databasePool.execute(
      "INSERT INTO booking_sources (organization_id, code, name) VALUES (?, 'OTHER', 'Khác'), (?, 'STAFF', 'Nhân viên')",
      [actor.organizationId, actor.organizationId],
    )
    await seedFixtureAccount(9831, 'purge_waiter', 'WAITER')
    const receptionist = await login()
    reception = clientOf(receptionist)
    receptionPut = clientOf(receptionist, 'put')
    receptionPatch = clientOf(receptionist, 'patch')
    waiter = clientOf(await signInAtPortal('purge_waiter', 'waiter'))
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('walk-in: không còn dòng nào, báo cáo và text như chưa nhập, nhật ký một dòng không tên', async () => {
    const before = { counts: await tableCounts(), readings: await readings() }
    const key = randomUUID()
    const visitId = await walkIn({}, key)
    bodyOf(await reception(`/visits/${visitId}/call`, {}), 201)
    expect(await tableCounts()).not.toEqual(before.counts)
    expect(await leaks(guestName)).not.toEqual([])
    const sequence = Number((await rows('SELECT change_seq FROM venues WHERE id = ?', [actor.venueId]))[0]!.change_seq)

    expect(bodyOf(await purgeVisit(visitId), 200)).toEqual({ purged: true })

    expect(await tableCounts()).toEqual(before.counts)
    expect(await readings()).toEqual(before.readings)
    expect(await leaks(guestName, phoneNumber)).toEqual([])
    const log = await entryLog()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ action: 'ENTRY_PURGED', entity_type: 'visit', is_undoable: 0 })
    expect(log[0]!.changes).toEqual([{ type: 'entry_purged', kind: 'VISIT', tableCodes: ['A1'] }])
    expect(Number(log[0]!.entity_id)).toBe(visitId)
    // Máy khác nhận thay đổi sơ đồ qua `change_seq`.
    expect(Number(log[0]!.change_seq)).toBe(sequence + 1)
    expect(Number((await rows('SELECT change_seq FROM venues WHERE id = ?', [actor.venueId]))[0]!.change_seq)).toBe(sequence + 1)

    // Máy Lễ tân gửi lại đúng yêu cầu cũ: không tạo lượt mới, không trả lại dữ liệu cũ.
    const replay = await reception('/bookings/walk-ins', { ...guest, businessDate, tableIds: [tableId] }, key)
    expect([replay.status, errorCode(replay)]).toEqual([410, 'ENTRY_PURGED'])
    expect(await tableCounts()).toEqual(before.counts)
  })

  it('booking ghép bàn, có tag phụ, bàn chờ và cuộc gọi: sạch hết, cụm tạm được tách, Bàn Huỷ không tăng', async () => {
    const [referrer] = await databasePool.execute<ResultSetHeader>(
      `INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, sort_order)
       VALUES (?, ?, 'STAFF', 'Nhan su', 1)`, [actor.organizationId, actor.venueId])
    const before = { counts: await tableCounts(), readings: await readings() }
    const key = randomUUID()
    const body = { ...bookingBody, sourceCode: 'STAFF', referrerIds: [referrer.insertId] }
    const { booking } = bodyOf<{ booking: Booking }>(await reception('/bookings', body, key), 201)
    const { entry } = bodyOf<{ entry: Booking }>(await reception('/waitlist', {
      kind: 'ADVANCE_RESERVATION', reservationId: booking.id, businessDate, contactChannel: 'IN_PERSON',
    }), 201)
    bodyOf(await reception(`/waitlist/${entry.id}/seat`, { version: entry.version, tableIds: [tableId, secondTableId] }), 200)
    bodyOf(await reception(`/bookings/${booking.id}/call`, {}), 201)
    await databasePool.execute(
      `INSERT INTO operation_log (organization_id, venue_id, actor_kind, actor_user_id, action, entity_type, entity_id, changes, is_undoable)
       VALUES (?, ?, 'USER', ?, 'CUSTOMER_PHONE_REVEAL', 'reservation', ?, '[]', 0)`,
      [actor.organizationId, actor.venueId, actor.userId, booking.id])
    const phoneLogged = Number((await rows(`SELECT COUNT(*) AS total FROM operation_log
      WHERE entity_type IN ('visit', 'reservation', 'waitlist_entry')`))[0]!.total)

    expect(bodyOf(await purgeBooking(booking.id), 200)).toEqual({ purged: true })

    // Cụm bàn tạm chỉ được tách như khi hủy booking: dòng cụm không mang thông tin khách.
    const after = await tableCounts()
    expect({ ...after, table_groups: 0 }).toEqual({ ...before.counts, table_groups: 0 })
    expect(await rows('SELECT id FROM table_groups WHERE dissolved_at IS NULL')).toEqual([])
    expect(await readings()).toEqual(before.readings)
    expect(await leaks(guestName, phoneNumber, 'Zuxghichu')).toEqual([])
    const log = await entryLog()
    // Việc đã mở SĐT của booking này cũng rời Nhật ký, chỉ còn trong bảng lưu trữ.
    expect(log.map((entry) => String(entry.action))).toEqual(['ENTRY_PURGED'])
    expect(await archivedIds('operation_log')).toHaveLength(phoneLogged)
    expect((await archivedRows('operation_log')).map((row) => row.action)).toContain('CUSTOMER_PHONE_REVEAL')
    expect((await archivedRows('reservation_referrers'))).toMatchObject([{ reservation_id: booking.id, label: 'Nhan su' }])
    for (const table of ['waitlist_entries', 'booking_call_logs']) expect(await archivedIds(table), table).toHaveLength(1)
    expect(log[0]!.changes).toEqual([{ type: 'entry_purged', kind: 'BOOKING', tableCodes: ['A1', 'A2'] }])
    const replay = await reception('/bookings', body, key)
    expect([replay.status, errorCode(replay)]).toEqual([410, 'ENTRY_PURGED'])
  })

  it('booking đã check-in, từng hủy check-in: xóa cả booking và mọi lượt khách của nó', async () => {
    const before = { counts: await tableCounts(), readings: await readings() }
    const booking = await book()
    const first = await checkIn(booking.id)
    // Giờ check-in máy chủ ghi theo đồng hồ thật; ghim về giờ của test để mốc 15 phút kiểm được.
    await databasePool.execute('UPDATE reservations SET checked_in_at = ? WHERE id = ?', ['2030-10-24 12:00:00', booking.id])
    bodyOf(await reception(`/visits/${first}/undo-check-in`, { version: await versionOf('visits', first) }), 200)
    const second = await checkIn(booking.id)
    expect(second).not.toBe(first)

    expect(bodyOf(await purgeVisit(second), 200)).toEqual({ purged: true })
    expect(await tableCounts()).toEqual(before.counts)
    expect(await readings()).toEqual(before.readings)
    expect(await leaks(guestName, phoneNumber)).toEqual([])
    const log = await entryLog()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ action: 'ENTRY_PURGED', entity_type: 'reservation' })
    expect(log[0]!.changes).toEqual([{ type: 'entry_purged', kind: 'BOOKING', tableCodes: ['A1'] }])
  })

  it('xóa từ chi tiết booking khi khách đã ngồi cũng xóa cả lượt khách', async () => {
    const before = await tableCounts()
    const booking = await book()
    await checkIn(booking.id)
    expect(bodyOf(await purgeBooking(booking.id), 200)).toEqual({ purged: true })
    expect(await tableCounts()).toEqual(before)
  })

  it.each([true, false])('bàn chờ vào bàn (đã đến: %s) rồi về: sạch cả dòng chờ', async (arrived) => {
    const before = await tableCounts()
    const { entry } = bodyOf<{ entry: { id: number; version: number } }>(
      await reception('/waitlist', { ...guest, businessDate, contactChannel: 'IN_PERSON' }), 201)
    bodyOf(await reception(`/waitlist/${entry.id}/contact-attempts`,
      { version: entry.version, channel: 'IN_PERSON', outcome: 'NO_ANSWER' }), 200)
    const seated = bodyOf<{ entry: { visitId: number }; reservationId: number }>(
      await reception(`/waitlist/${entry.id}/seat`,
        { version: await versionOf('waitlist_entries', entry.id), tableIds: [tableId], arrived }), 200)
    bodyOf(arrived ? await purgeVisit(seated.entry.visitId) : await purgeBooking(seated.reservationId), 200)
    expect(await tableCounts()).toEqual(before)
    expect(await leaks(guestName, phoneNumber)).toEqual([])
  })

  describe('việc 106: còn trong database, không hiện ở màn nào', () => {
    it('booking đã check-in: lưu nguyên booking, lượt khách, hồ sơ khách, người xóa và giờ xóa; SĐT vẫn mã hóa', async () => {
      const booking = await book()
      const visitId = await checkIn(booking.id)
      const hex = (value: unknown) => (value as Buffer).toString('hex').toUpperCase()
      const [stored] = await rows('SELECT * FROM reservations WHERE id = ?', [booking.id])
      const [visit] = await rows('SELECT * FROM visits WHERE id = ?', [visitId])
      const [customer] = await rows('SELECT * FROM customers')
      const started = Date.now()
      bodyOf(await purgeVisit(visitId), 200)

      const [entry] = await rows('SELECT * FROM purged_entries')
      expect(entry).toMatchObject({
        reservation_id: String(booking.id), visit_id: String(visitId), table_codes: ['A1'], purged_by_user_id: String(actor.userId),
        organization_id: String(actor.organizationId), venue_id: String(actor.venueId),
      })
      expect(Math.abs((entry!.purged_at as Date).getTime() - started)).toBeLessThan(60_000)

      const [savedBooking] = await archivedRows('reservations')
      // Đủ mọi cột của bảng gốc, không thiếu cột nào.
      expect(Object.keys(savedBooking!).sort()).toEqual(Object.keys(stored!).sort())
      expect(savedBooking).toMatchObject({
        id: booking.id, contact_name: guestName, note: 'Zuxghichu', party_size: 2, status: 'CHECKED_IN', visit_id: visitId,
        business_date: businessDate, version: Number(stored!.version),
      })
      const [savedVisit] = await archivedRows('visits')
      expect(Object.keys(savedVisit!).sort()).toEqual(Object.keys(visit!).sort())
      const [savedCustomer] = await archivedRows('customers')
      expect(savedCustomer).toMatchObject({
        id: Number(customer!.id), display_name: guestName, phone_ciphertext: hex(customer!.phone_ciphertext), phone_hmac: hex(customer!.phone_hmac),
      })
      expect(await archivedIds('customers')).toEqual([Number(customer!.id)])
      expect(await archivedIds('table_allocations')).not.toEqual([])
      expect((await archivedRows('operation_log')).length).toBeGreaterThan(0)
      // Bảng lưu trữ không có SĐT dạng đọc được, nhưng người giữ khoá vẫn giải mã được.
      const everything = JSON.stringify(await rows('SELECT row_data FROM purged_entry_rows'))
      expect(everything).not.toMatch(/0?987654321/)
      expect(revealPhoneNumber(Buffer.from(String(savedCustomer!.phone_ciphertext), 'hex'), Number(savedCustomer!.phone_key_id), {
        activeEncryptionKeyId: env.phone.activeEncryptionKeyId!, encryptionKeys: env.phone.encryptionKeys,
        activeHmacKeyId: env.phone.activeHmacKeyId!, hmacKeys: env.phone.hmacKeys,
      })).toMatch(/987654321$/)
    })

    it('mỗi lần xóa một bản ghi riêng, đúng quán; bị từ chối thì không lưu gì', async () => {
      const first = await walkIn()
      bodyOf(await purgeVisit(first), 200)
      const second = await walkIn()
      bodyOf(await purgeVisit(second), 200)
      const third = await walkIn()
      await insertOrder(third)
      bodyOf(await purgeVisit(third), 409)
      const entries = await rows('SELECT id, venue_id, reservation_id, visit_id FROM purged_entries ORDER BY id')
      expect(entries.map((row) => [Number(row.venue_id), row.reservation_id as string | null, Number(row.visit_id)]))
        .toEqual([[actor.venueId, null, first], [actor.venueId, null, second]])
      expect(await archivedIds('visits')).toEqual([first, second])
      expect((await rows("SELECT purge_id FROM purged_entry_rows WHERE source_table = 'visits' ORDER BY id")).map((row) => Number(row.purge_id)))
        .toEqual(entries.map((row) => Number(row.id)))
    })

    it('tìm tên, SĐT ở mọi màn đều không thấy; Nhật ký chỉ còn một dòng xóa hẳn, không có tên', async () => {
      // Mỗi tài khoản chỉ giữ một phiên, nên thao tác và đọc phải dùng chung phiên này.
      const receptionist = await login()
      reception = clientOf(receptionist)
      const owner = await login('integration_owner')
      const pages: [Awaited<ReturnType<typeof login>>, string][] = [
        [receptionist, `/bookings?date=${businessDate}`],
        [receptionist, `/bookings/search?date=${businessDate}&name=${guestName}`],
        [receptionist, `/bookings/search?date=${businessDate}&last3=321`],
        [receptionist, `/bookings/export?date=${businessDate}`],
        [receptionist, `/waitlist?date=${businessDate}`],
        [receptionist, `/tables?date=${businessDate}`],
        [receptionist, `/le-tan/khach-hang?q=${guestName}`],
        [receptionist, `/le-tan/khach-hang?sdt=${phoneNumber}`],
        [owner, `/customers?q=${guestName}`],
        [owner, `/customers?q=${phoneNumber}`],
        [owner, '/customers/duplicates'],
        [owner, '/operations/audit'],
      ]
      const read = async () => {
        const found: string[] = []
        for (const [session, url] of pages) {
          const response = await session.agent.get(`/api/v1${url}`).set('Origin', env.webOrigin)
          expect(response.status, `${url} ${response.text}`).toBe(200)
          if (new RegExp(`${guestName}|987654321`, 'i').test(response.text.replace(/"query":("[^"]*"|\{[^}]*\})/g, ''))) found.push(url)
        }
        return found
      }
      const audit = async () => ((await owner.agent.get('/api/v1/operations/audit').set('Origin', env.webOrigin)).body as {
        entries: { action: string; target: string }[]
      }).entries
      const booking = await book()
      bodyOf(await reception(`/bookings/${booking.id}/call`, {}), 201)
      // Trước khi xóa phải thấy, nếu không test này không chứng minh được gì.
      expect(await read()).toEqual(expect.arrayContaining([
        `/bookings/search?date=${businessDate}&name=${guestName}`, `/bookings/export?date=${businessDate}`,
        `/le-tan/khach-hang?q=${guestName}`, `/le-tan/khach-hang?sdt=${phoneNumber}`, `/customers?q=${guestName}`, '/operations/audit',
      ]))
      expect((await audit()).some((entry) => entry.target.startsWith(`Booking #${booking.id}`))).toBe(true)

      bodyOf(await purgeBooking(booking.id), 200)

      expect(await read()).toEqual([])
      const left = await audit()
      expect(left.filter((entry) => /^(Booking|Lượt)/.test(entry.target)))
        .toEqual([expect.objectContaining({ action: 'ENTRY_PURGED', target: `Booking #${booking.id}` })])
      expect(left.length).toBeGreaterThan(0)
      expect((await receptionist.agent.get(`/api/v1/bookings/${booking.id}`).set('Origin', env.webOrigin)).status).toBe(404)
    })

    it('cùng số điện thoại đặt lại sau khi xóa: hồ sơ mới, không dính bản đã xóa', async () => {
      const booking = await book()
      bodyOf(await purgeBooking(booking.id), 200)
      const [old] = await archivedIds('customers')
      await book({ guestName: 'Khach Moi' })
      const [customer] = await rows('SELECT id, display_name FROM customers')
      expect(Number(customer!.id)).not.toBe(old)
      expect(customer!.display_name).toBe('Khach Moi')
    })

    it('Nhật ký hiện lại nội dung, người xóa và ai đã mở SĐT; số vẫn che', async () => {
      const receptionist = await login()
      reception = clientOf(receptionist)
      const owner = await login('integration_owner')
      const read = (session: typeof owner, query = '') =>
        session.agent.get(`/api/v1/operations/purged-entries${query}`).set('Origin', env.webOrigin)
      const booking = await book()
      bodyOf(await reception(`/bookings/${booking.id}/call`, {}), 201)
      const visitId = await checkIn(booking.id)
      bodyOf(await purgeVisit(visitId), 200)
      bodyOf(await purgeVisit(await walkIn({ guestName: 'Khach Le', phoneNumber: undefined })), 200)

      expect((await read(receptionist)).status).toBe(403)
      const page = await read(owner)
      expect(page.status, page.text).toBe(200)
      expect(page.text).not.toMatch(/987654321|ciphertext|hmac/)
      const { entries, nextCursor } = page.body as PurgedEntryPage
      expect(nextCursor).toBeNull()
      expect(entries).toHaveLength(2)
      expect(entries[0]).toMatchObject({ kind: 'WALK_IN', guestName: 'Khach Le', phoneLast3: null, phoneAccess: [] })
      expect(entries[1]).toMatchObject({
        kind: 'BOOKING', reservationId: booking.id, visitId, businessDate, tableCodes: ['A1'], guestName, phoneLast3: '321',
        partySize: 2, status: 'CHECKED_IN', source: 'Hotline', note: 'Zuxghichu', expectedAt: `${businessDate}T14:00:00.000Z`,
      })
      expect(entries[1]!.purgedBy).toBe(entries[1]!.createdBy)
      expect(entries[1]!.phoneAccess).toMatchObject([{ actionLabel: 'Gọi khách', actor: entries[1]!.purgedBy, afterPurge: false }])
      expect(((await read(owner, '?limit=1')).body as PurgedEntryPage).nextCursor).toBe(entries[0]!.id)
      expect(((await read(owner, `?before=${entries[0]!.id}`)).body as PurgedEntryPage).entries.map((entry) => entry.id))
        .toEqual([entries[1]!.id])

      const reveal = (client: Client, id: number, body: object = { reason: 'CALLBACK' }) =>
        client(`/operations/purged-entries/${id}/phone:reveal`, body)
      const byOwner = clientOf(owner)
      bodyOf(await reveal(reception, entries[1]!.id), 403)
      bodyOf(await reveal(byOwner, entries[1]!.id, {}), 422)
      expect(errorCode(await reveal(byOwner, entries[0]!.id))).toBe('BOOKING_PHONE_UNAVAILABLE')
      expect((await reveal(byOwner, entries[1]!.id)).body).toEqual({ phoneNumber: '+84987654321' })
      const again = ((await read(owner)).body as PurgedEntryPage).entries[1]!
      expect(again.phoneAccess).toHaveLength(2)
      expect(again.phoneAccess[1]).toMatchObject({ actionLabel: 'Xem SĐT đầy đủ', afterPurge: true })
      const audit = await owner.agent.get('/api/v1/operations/audit').set('Origin', env.webOrigin)
      expect(audit.text).toContain(`Lượt đã xóa hẳn #${entries[1]!.id}`)

      // Quán khác không thấy và không mở được.
      await databasePool.execute('UPDATE purged_entries SET venue_id = ?', [otherVenueId])
      expect((await read(owner)).body).toEqual({ entries: [], nextCursor: null })
      bodyOf(await reveal(byOwner, entries[1]!.id), 404)
    })

    it('hồ sơ khách quen được giữ lại: vẫn đọc được tên và ba số cuối', async () => {
      const old = await walkIn()
      bodyOf(await reception(`/visits/${old}/close`, { mode: 'MANUAL', reason: 'GUEST_LEFT', version: 1 }), 200)
      bodyOf(await purgeVisit(await walkIn()), 200)
      expect(await archivedIds('customers')).toEqual([])
      const owner = await login('integration_owner')
      const page = await owner.agent.get('/api/v1/operations/purged-entries').set('Origin', env.webOrigin)
      expect((page.body as PurgedEntryPage).entries).toMatchObject([{ guestName, phoneLast3: '321' }])
    })

    it('chỉ Nhật ký đọc bảng lưu trữ', () => {
      const root = path.resolve('src')
      const users = readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.ts') && readFileSync(path.join(root, file), 'utf8').match(/purged_entries|purged_entry_rows/))
        .map((file) => path.basename(file)).sort()
      // `dev-data` chỉ xóa bảng khi reset dữ liệu Dev.
      expect(users).toEqual(['dev-data.repository.ts', 'entry-purge.repository.ts', 'purged-entry.repository.ts'])
      expect(readFileSync(path.join(root, 'modules/visits/entry-purge.repository.ts'), 'utf8')).not.toMatch(/(FROM|JOIN) purged_/)
    })
  })

  describe('hồ sơ khách', () => {
    const profiles = async () => JSON.stringify(await rows('SELECT * FROM customers ORDER BY id'))

    it('khách quen: giữ nguyên hồ sơ và lượt cũ', async () => {
      const old = await walkIn()
      bodyOf(await reception(`/visits/${old}/close`, { mode: 'MANUAL', reason: 'GUEST_LEFT', version: 1 }), 200)
      const before = { profiles: await profiles(), counts: await tableCounts(), readings: await readings() }
      bodyOf(await purgeVisit(await walkIn({ guestName: 'Ten Khac' })), 200)
      expect({ profiles: await profiles(), counts: await tableCounts(), readings: await readings() }).toEqual(before)
      expect(await rows('SELECT id FROM table_turns WHERE visit_id = ?', [old])).toHaveLength(1)
    })

    it.each([
      ['có sẵn từ trước, chưa từng ghé', 'UPDATE customers SET created_at = created_at - INTERVAL 1 HOUR'],
      ['đã sửa', 'UPDATE customers SET version = 2'],
      ['cổ đông', 'UPDATE customers SET is_shareholder = 1'],
      ['người khác tạo', 'UPDATE customers SET created_by_user_id = 9802'],
    ])('hồ sơ %s: vẫn giữ', async (_label, change) => {
      const visitId = await walkIn()
      await databasePool.execute(change)
      const before = await profiles()
      bodyOf(await purgeVisit(visitId), 200)
      expect(await profiles()).toBe(before)
    })

    // 0079: khoá ngoại là ON DELETE SET NULL, xóa hồ sơ thì danh sách cổ đông lặng lẽ mất SĐT và lượt đến.
    it.each([['đang dùng', 1], ['đã ẩn', 0]])('hồ sơ đã nối với một cổ đông (%s, quán khác): giữ cả hồ sơ lẫn liên kết', async (_label, active) => {
      const visitId = await walkIn()
      await databasePool.execute(
        `INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, customer_id, is_active)
         SELECT organization_id, ?, 'SHAREHOLDER', 'Zuxcodong', id, ? FROM customers`, [otherVenueId, active])
      const before = await profiles()
      const linked = await rows('SELECT customer_id FROM booking_referrers')
      expect(linked[0]!.customer_id).not.toBeNull()
      bodyOf(await purgeVisit(visitId), 200)
      expect(await profiles()).toBe(before)
      expect(await rows('SELECT customer_id FROM booking_referrers')).toEqual(linked)
    })

    it('Lễ tân thêm chính khách này vào trang Cổ đông, kể cả đã bỏ lại: xóa hẳn lượt vẫn giữ liên kết', async () => {
      const visitId = await walkIn()
      const added = bodyOf<{ customer: { id: number; version: number; customerId: number } }>(
        await reception('/le-tan/co-dong', { name: 'Zuxcodong', phoneNumber }), 201).customer
      await removeShareholder(actor, added.id, added.version)
      bodyOf(await purgeVisit(visitId), 200)
      expect(await rows('SELECT customer_id FROM booking_referrers')).toMatchObject([{ customer_id: String(added.customerId) }])
      expect((await rows('SELECT id FROM customers')).map((row) => Number(row.id))).toEqual([added.customerId])
    })

    it('hồ sơ còn lượt ghé ở quán khác của tổ chức: vẫn giữ', async () => {
      const visitId = await walkIn()
      await databasePool.execute(
        `INSERT INTO visits (organization_id, venue_id, origin, customer_id, guest_count, started_at, business_date, created_by_user_id)
         SELECT organization_id, ?, 'WALK_IN', customer_id, 2, started_at, business_date, created_by_user_id FROM visits WHERE id = ?`,
        [otherVenueId, visitId])
      const before = await profiles()
      bodyOf(await purgeVisit(visitId), 200)
      expect(await profiles()).toBe(before)
    })

    /** Sửa booking như form: gửi lại đủ trường, thiếu `phoneNumber` là giữ số đang lưu. */
    const edit = async (booking: Booking, patch: object) => bodyOf(await receptionPut(`/bookings/${booking.id}`,
      { ...bookingBody, phoneNumber: undefined, version: await versionOf('reservations', booking.id), ...patch }), 200)
    const assign = async (visitId: number, body: object = {}) => bodyOf(
      await clientOf(await login('integration_owner'))(`/visits/${visitId}/customer-assignment`,
        { version: 1, phone: phoneNumber, displayName: guestName, ...body }), 200)
    const editLogs = async () => (await rows(
      "SELECT changes FROM operation_log WHERE action = 'RESERVATION_UPDATED' ORDER BY id")).map((row) => row.changes as unknown)

    it.each([false, true])('nhập tên rồi sửa thêm, đổi, bỏ SĐT (đã check-in: %s): mọi hồ sơ sinh ra đều mất', async (seated) => {
      const before = await tableCounts()
      const booking = await book({ phoneNumber: undefined })
      await edit(booking, { phoneNumber })
      const [created] = await rows('SELECT id FROM customers ORDER BY id')
      expect(await editLogs()).toEqual([[
        expect.objectContaining({ type: 'reservation' }),
        { type: 'booking_customer', customerId: Number(created!.id), created: true, replacedCustomerId: null, renamed: false },
      ]])
      expect(JSON.stringify(await editLogs())).not.toMatch(new RegExp(`${guestName}|${phoneNumber.slice(-3)}(?!\\d)`, 'i'))
      await edit(booking, { phoneNumber: '0912345678' })
      await edit(booking, { phoneNumber: null })
      expect(await rows('SELECT id FROM customers')).toHaveLength(2)
      if (seated) await checkIn(booking.id)
      bodyOf(await purgeBooking(booking.id), 200)
      expect(await tableCounts()).toEqual(before)
      expect(await leaks(guestName, phoneNumber, '0912345678')).toEqual([])
    })

    it('gắn khách bằng số mới rồi gắn nhầm, chọn lại: các hồ sơ sinh ra đều mất, câu trả lời đã lưu cũng xoá', async () => {
      const before = await tableCounts()
      const booking = await book({ phoneNumber: undefined })
      const link = async (body: object) => bodyOf(await reception(`/bookings/${booking.id}/customer`,
        { version: await versionOf('reservations', booking.id), ...body }), 200)
      await link({ phoneNumber })
      await link({ phoneNumber: '0912345678', confirmTransfer: true })
      await link({ customerId: null })
      expect(await rows('SELECT id FROM customers')).toHaveLength(2)
      bodyOf(await purgeBooking(booking.id), 200)
      expect(await tableCounts()).toEqual(before)
      expect(await leaks(guestName, phoneNumber, '0912345678')).toEqual([])
    })

    it('đổi tên khi sửa booking, và điền tên sau cho hồ sơ chỉ có SĐT: vẫn mất', async () => {
      const before = await tableCounts()
      const named = await book({ phoneNumber: undefined })
      await edit(named, { guestName: 'Zuxten hai' })
      await edit(named, { guestName: 'Zuxten ba' })
      bodyOf(await purgeBooking(named.id), 200)
      const phoneOnly = await book({ guestName: undefined })
      await edit(phoneOnly, {})
      expect(await rows('SELECT version FROM customers')).toEqual([{ version: 2 }])
      bodyOf(await purgeBooking(phoneOnly.id), 200)
      expect(await tableCounts()).toEqual(before)
      expect(await leaks(guestName, 'Zuxten')).toEqual([])
    })

    it('lượt không tên được gán khách mới, kể cả đã hoàn tác gán: hồ sơ mất theo', async () => {
      const before = await tableCounts()
      const visitId = await walkIn(anonymous)
      await assign(visitId)
      bodyOf(await purgeVisit(visitId), 200)
      expect(await tableCounts()).toEqual(before)
      expect(await leaks(guestName, phoneNumber)).toEqual([])

      const undone = await walkIn(anonymous)
      const { undo } = await assign(undone) as { undo: { operationId: number; version: number } }
      bodyOf(await clientOf(await login('integration_owner'))(`/visits/${undone}/customer-assignment/undo`,
        { version: undo.version, operationId: undo.operationId }), 200)
      bodyOf(await purgeVisit(undone), 200)
      expect(await tableCounts()).toEqual(before)
    })

    it('khách cũ được gán, được nối khi sửa hoặc bị thay khi sửa: hồ sơ và lịch sử còn nguyên', async () => {
      const old = await walkIn()
      bodyOf(await reception(`/visits/${old}/close`, { mode: 'MANUAL', reason: 'GUEST_LEFT', version: 1 }), 200)
      const before = { profiles: await profiles(), counts: await tableCounts(), readings: await readings() }
      const now = async () => ({ profiles: await profiles(), counts: await tableCounts(), readings: await readings() })
      const visitId = await walkIn(anonymous)
      await assign(visitId)
      bodyOf(await purgeVisit(visitId), 200)
      expect(await now()).toEqual(before)

      const linked = await book({ guestName: 'Zuxkhac', phoneNumber: undefined })
      await edit(linked, { guestName: 'Zuxkhac', phoneNumber })
      bodyOf(await purgeBooking(linked.id), 200)
      expect(await now()).toEqual(before)

      const replaced = await book()
      await edit(replaced, { phoneNumber: '0912345678' })
      bodyOf(await purgeBooking(replaced.id), 200)
      expect(await now()).toEqual(before)
    })

    it('hồ sơ có từ trước, chưa có lượt nào, được lượt này điền tên hoặc đổi tên: vẫn giữ', async () => {
      const booking = await book({ guestName: undefined })
      await databasePool.execute('UPDATE customers SET created_at = created_at - INTERVAL 1 HOUR')
      await edit(booking, {})
      bodyOf(await purgeBooking(booking.id), 200)
      expect(await rows('SELECT version FROM customers')).toEqual([{ version: 2 }])
    })

    it('sửa booking không gửi lại SĐT: không nhận nhầm hồ sơ đang có là vừa tạo', async () => {
      const booking = await book()
      await edit(booking, { note: 'Gan cua so' })
      expect(await editLogs()).toEqual([[expect.objectContaining({ type: 'reservation' })]])
      await databasePool.execute('UPDATE customers SET created_at = created_at - INTERVAL 1 HOUR')
      bodyOf(await purgeBooking(booking.id), 200)
      expect(await rows('SELECT id FROM customers')).toHaveLength(1)
    })

    it('hồ sơ sinh ra khi sửa nhưng booking khác đã dùng: vẫn giữ', async () => {
      const booking = await book({ phoneNumber: undefined })
      await edit(booking, { phoneNumber })
      const other = await book({ tableIds: [secondTableId] })
      const kept = Number((await rows('SELECT customer_id FROM reservations WHERE id = ?', [other.id]))[0]!.customer_id)
      bodyOf(await purgeBooking(booking.id), 200)
      expect((await rows('SELECT id FROM customers')).map((row) => Number(row.id))).toEqual([kept])
    })

    it('hồ sơ sinh ra khi sửa rồi được sửa ở trang khách: vẫn giữ', async () => {
      const booking = await book({ phoneNumber: undefined })
      await edit(booking, { phoneNumber })
      const customerId = Number((await rows('SELECT customer_id FROM reservations WHERE id = ?', [booking.id]))[0]!.customer_id)
      bodyOf(await receptionPatch(`/le-tan/khach-hang/${customerId}`,
        { version: 1, name: 'Zuxsuatay', isShareholder: false }), 200)
      bodyOf(await purgeBooking(booking.id), 200)
      expect((await rows('SELECT id FROM customers')).map((row) => Number(row.id))).toEqual([customerId])
    })
  })

  describe('từ chối, không mất gì', () => {
    async function expectRefused(send: () => Promise<request.Response>, status: number, code: string, message = /./) {
      const before = { counts: await tableCounts(), log: await entryLog() }
      const response = await send()
      expect([response.status, errorCode(response)]).toEqual([status, code])
      expect((response.body as { error: { message: string } }).error.message).toMatch(message)
      expect({ counts: await tableCounts(), log: await entryLog() }).toEqual(before)
    }

    it('đã có đơn, kể cả khách từ booking → 409 ENTRY_HAS_SALES', async () => {
      const visitId = await walkIn()
      await insertOrder(visitId)
      await expectRefused(() => purgeVisit(visitId), 409, 'ENTRY_HAS_SALES', /Trả bàn/)
      const booking = await book({ tableIds: [secondTableId] })
      await insertOrder(await checkIn(booking.id))
      await expectRefused(() => purgeBooking(booking.id), 409, 'ENTRY_HAS_SALES', /Trả bàn/)
    })

    it('đã đánh dấu thu tiền → 409 ENTRY_HAS_SALES', async () => {
      const visitId = await walkIn()
      await databasePool.execute(
        'UPDATE visits SET paid_marked_at = UTC_TIMESTAMP(3), paid_marked_by_user_id = ? WHERE id = ?', [actor.userId, visitId])
      await expectRefused(() => purgeVisit(visitId), 409, 'ENTRY_HAS_SALES', /Trả bàn/)
    })

    it('có lượt khác gộp vào → 409 ENTRY_NOT_PURGEABLE', async () => {
      const visitId = await walkIn()
      const merged = await walkIn({ ...anonymous, tableIds: [secondTableId] })
      await databasePool.execute(
        `UPDATE visits SET merged_into_visit_id = ?, end_reason = 'MERGED', ended_at = started_at, ended_by_user_id = ? WHERE id = ?`,
        [visitId, actor.userId, merged])
      await expectRefused(() => purgeVisit(visitId), 409, 'ENTRY_NOT_PURGEABLE', /Trả bàn/)
    })

    it('phiên bản cũ → 409 VERSION_CONFLICT', async () => {
      const visitId = await walkIn()
      await expectRefused(async () => reception(`/visits/${visitId}/purge`, { version: 99 }), 409, 'VERSION_CONFLICT')
      const booking = await book({ tableIds: [secondTableId] })
      await expectRefused(async () => reception(`/bookings/${booking.id}/purge`, { version: 99 }), 409, 'VERSION_CONFLICT')
    })

    it('đã trả bàn, đã hủy hoặc thuộc ngày đã qua → 409 ENTRY_NOT_PURGEABLE', async () => {
      const visitId = await walkIn()
      bodyOf(await reception(`/visits/${visitId}/close`, { mode: 'MANUAL', reason: 'GUEST_LEFT', version: 1 }), 200)
      await expectRefused(() => purgeVisit(visitId), 409, 'ENTRY_NOT_PURGEABLE')
      const booking = await book({ tableIds: [secondTableId] })
      await databasePool.execute("UPDATE reservations SET business_date = '2030-10-23' WHERE id = ?", [booking.id])
      await expectRefused(() => purgeBooking(booking.id), 409, 'ENTRY_NOT_PURGEABLE', /ngày đã qua.*Hủy booking/)
      await databasePool.execute('UPDATE reservations SET business_date = ? WHERE id = ?', [businessDate, booking.id])
      bodyOf(await reception(`/bookings/${booking.id}/cancel`, { version: booking.version }), 200)
      await expectRefused(() => purgeBooking(booking.id), 409, 'ENTRY_NOT_PURGEABLE')
    })

    it('booking của ngày sau: xóa hẳn được, bản lưu trữ ghi đúng ngày của booking (25/12/2026)', async () => {
      const before = await tableCounts()
      const booking = await book({ businessDate: '2030-10-25', expectedAt: '2030-10-25T21:00:00+07:00' })
      bodyOf(await purgeBooking(booking.id), 200)
      expect(await tableCounts()).toEqual(before)
      expect(await leaks(guestName)).toEqual([])
      expect((await rows("SELECT DATE_FORMAT(business_date, '%Y-%m-%d') AS d FROM purged_entries"))[0]!.d).toBe('2030-10-25')
      expect((await archivedRows('reservations')).map((row) => row.contact_name)).toEqual([guestName])
    })

    it('quán khác → 404; Phục vụ và thiếu CSRF → 403', async () => {
      const visitId = await walkIn()
      const booking = await book({ tableIds: [secondTableId] })
      const other = { ...actor, venueId: otherVenueId }
      await expect(purgeVisitRow(other, { id: visitId, version: 1 })).rejects.toMatchObject({ status: 404, code: 'VISIT_NOT_FOUND' })
      await expect(purgeBookingRow(other, { id: booking.id, version: booking.version }))
        .rejects.toMatchObject({ status: 404, code: 'BOOKING_NOT_FOUND' })
      await expectRefused(async () => waiter(`/visits/${visitId}/purge`, { version: 1 }), 403, 'PERMISSION_DENIED')
      await expectRefused(async () => waiter(`/bookings/${booking.id}/purge`, { version: booking.version }), 403, 'PERMISSION_DENIED')
      const session = await login()
      expect((await session.agent.post(`/api/v1/visits/${visitId}/purge`).set('Origin', env.webOrigin).send({ version: 1 })).status)
        .toBe(403)
      expect(await versionOf('visits', visitId)).toBe(1)
    })
  })

  it('từng đổi chỗ với booking khác: booking kia và nhật ký của nó giữ nguyên, Hoàn tác không chạy được', async () => {
    const mine = await book()
    const partner = await book({ guestName: 'Khach Kia', phoneNumber: undefined, tableIds: [secondTableId] })
    bodyOf(await reception('/bookings/swap-tables', {
      first: { id: mine.id, version: mine.version }, second: { id: partner.id, version: partner.version },
    }), 200)
    const partnerState = async () => ({
      log: (await entryLog()).filter((entry) => entry.action !== 'ENTRY_PURGED' && Number(entry.entity_id) === partner.id),
      row: await rows('SELECT * FROM reservations WHERE id = ?', [partner.id]),
      holds: await rows('SELECT * FROM table_holds WHERE reservation_id = ?', [partner.id]),
    })
    const before = await partnerState()
    expect(before.log).toHaveLength(2)
    const swapIds = (await rows("SELECT id FROM operation_log WHERE action LIKE '%SWAPPED%'")).map((row) => Number(row.id))
    expect(swapIds).toHaveLength(2)

    bodyOf(await purgeBooking(mine.id), 200)
    expect(await partnerState()).toEqual(before)
    expect(await leaks(guestName, phoneNumber)).toEqual([])
    for (const operationId of swapIds) {
      const undo = await reception('/operations/undo', { operationId })
      expect(undo.status, JSON.stringify(undo.body)).toBeGreaterThanOrEqual(400)
      expect(undo.status).toBeLessThan(500)
    }
    expect(await partnerState()).toEqual(before)
  })

  it('đã chuyển bàn rồi hoàn tác: các dòng nhật ký trỏ nhau vẫn xóa được, bấm Hoàn tác lần nữa không lỗi', async () => {
    const before = await tableCounts()
    const visitId = await walkIn()
    bodyOf(await reception(`/visits/${visitId}/move`, { version: 1, tableIds: [secondTableId] }), 200)
    const operationId = Number((await entryLog()).at(-1)!.id)
    bodyOf(await reception('/operations/undo', { operationId }), 200)
    expect(await rows('SELECT id FROM operation_log WHERE compensates_operation_id IS NOT NULL')).toHaveLength(1)
    bodyOf(await purgeVisit(visitId), 200)
    expect(await tableCounts()).toEqual(before)
    expect((await entryLog()).map((entry) => String(entry.action))).toEqual(['ENTRY_PURGED'])
    const again = await reception('/operations/undo', { operationId })
    expect(again.status).toBeGreaterThanOrEqual(400)
    expect(again.status).toBeLessThan(500)
  })

  it('Phục vụ gửi đơn đúng lúc Lễ tân xóa: một bên thắng, không 500, không mất món', async () => {
    const item = await insertMenuItem({
      venueId: actor.venueId, categoryId: await insertMenuCategory(actor.venueId, 'WHISKY'), code: 'MACALLAN',
      name: 'MACALLAN', verifiedByUserId: actor.userId,
    })
    const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId: item, code: 'GLASS', unit: 'GLASS' })
    const priceId = await insertMenuPrice(actor.venueId, variantId, 380_000)
    const sendOrder = (visitId: number) => {
      const idempotencyKey = randomUUID()
      return waiter('/waiter/orders',
        { visitId, idempotencyKey, lines: [{ variantId, priceId, priceVersion: 1, quantity: 1 }] }, idempotencyKey)
    }
    const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) })
    const tally = { purge: 0, order: 0 }
    for (let round = 0; round < 12; round += 1) {
      const visitId = await walkIn({ phoneNumber: undefined })
      const purge = async () => reception(`/visits/${visitId}/purge`, { version: 1 })
      const order = async () => sendOrder(visitId)
      // Giữ khoá lượt khách để cả hai cùng xếp hàng chờ rồi thả: chẵn thì xóa xếp trước, lẻ thì đơn xếp trước.
      const gate = await databasePool.getConnection()
      await gate.beginTransaction()
      await gate.execute('SELECT id FROM visits WHERE id = ? FOR UPDATE', [visitId])
      const early = round % 2 ? order() : purge()
      await pause(round < 8 ? 120 : 5)
      const late = round % 2 ? purge() : order()
      await pause(120)
      await gate.commit()
      gate.release()
      const [purged, ordered] = round % 2 ? [await late, await early] : [await early, await late]
      const left = [
        (await rows('SELECT id FROM visits WHERE id = ?', [visitId])).length,
        (await rows('SELECT id FROM sales_orders WHERE visit_id = ?', [visitId])).length,
      ]
      if (purged.status === 200) {
        expect([ordered.status, errorCode(ordered), ...left]).toEqual([404, 'VISIT_NOT_FOUND', 0, 0])
        tally.purge += 1
      } else {
        expect([purged.status, errorCode(purged), ordered.status, ...left]).toEqual([409, 'ENTRY_HAS_SALES', 201, 1, 1])
        tally.order += 1
        bodyOf(await reception(`/visits/${visitId}/move`,
          { version: await versionOf('visits', visitId), tableIds: [secondTableId] }), 200)
        await databasePool.execute(
          `UPDATE table_allocations SET released_at = GREATEST(starts_at, UTC_TIMESTAMP(3)), released_by_user_id = ?,
             release_reason = 'GUEST_LEFT' WHERE visit_id = ? AND released_at IS NULL`, [actor.userId, visitId])
      }
    }
    // Cả hai chiều đều phải xảy ra, nếu không test này không chứng minh được gì.
    expect(tally.purge).toBeGreaterThan(0)
    expect(tally.order).toBeGreaterThan(0)
  }, 60_000)

  it('xóa hẳn đua với hủy check-in: không bao giờ còn nửa vời', async () => {
    for (let round = 0; round < 8; round += 1) {
      const before = await tableCounts()
      const booking = await book()
      const visitId = await checkIn(booking.id)
      const version = await versionOf('visits', visitId)
      const purge = async () => reception(`/visits/${visitId}/purge`, { version })
      const undo = async () => reception(`/visits/${visitId}/undo-check-in`, { version })
      const [purged, undone] = round % 2
        ? await Promise.all([purge(), undo()])
        : await Promise.all([undo(), purge()]).then(([second, first]) => [first, second] as const)
      expect([200, 404, 409], JSON.stringify(purged.body)).toContain(purged.status)
      expect([200, 404, 409], JSON.stringify(undone.body)).toContain(undone.status)
      expect(purged.status === 200 && undone.status === 200).toBe(false)
      if (purged.status !== 200) {
        const [row] = await rows('SELECT status, visit_id FROM reservations WHERE id = ?', [booking.id])
        expect(row).toEqual(undone.status === 200 ? { status: 'BOOKED', visit_id: null } : { status: 'CHECKED_IN', visit_id: visitId })
        bodyOf(await purgeBooking(booking.id), 200)
      }
      expect(await tableCounts()).toEqual(before)
    }
  }, 60_000)

  /** Thêm khoá ngoại mới trỏ vào lượt khách mà quên `entry-purge.repository.ts` thì test này đỏ. */
  it('biết mọi khoá ngoại trỏ tới booking, lượt khách, bàn chờ, chỗ giữ và khách', async () => {
    const keys = await rows(`SELECT CONCAT(table_name, '.', column_name) AS child, referenced_table_name AS parent
      FROM information_schema.key_column_usage
      WHERE table_schema = DATABASE()
        AND referenced_table_name IN ('reservations', 'visits', 'waitlist_entries', 'table_holds', 'customers')
        AND column_name NOT IN ('organization_id', 'venue_id')`)
    const children = (parent: string) => [...new Set(keys.filter((key) => key.parent === parent).map((key) => String(key.child)))].sort()
    expect({
      reservations: children('reservations'), visits: children('visits'), waitlist: children('waitlist_entries'),
      holds: children('table_holds'), customers: children('customers'),
    }).toEqual({
      reservations: ['booking_call_logs.reservation_id', 'reservation_referrers.reservation_id', 'table_holds.reservation_id',
        'table_turns.reservation_id', 'waitlist_entries.reservation_id'],
      // `bottle_waivers`: chỉ ghi được khi lượt đã có đơn, mà lượt đã có đơn thì không xóa hẳn được.
      // `bill_voids` và `visit_unpaid_notes` chỉ có dòng khi lượt đã có đơn hoặc bill, mà lượt đó đã bị chặn xoá.
      // `bill_merges`: bàn trả của bill gộp luôn đã có bill, mà lượt đã có bill (dù đã huỷ) thì bị chặn xoá.
      visits: ['bill_merges.payer_visit_id', 'bill_voids.visit_id', 'bills.visit_id', 'booking_call_logs.visit_id', 'bottle_waivers.visit_id',
        // `pending_orders`: lượt đã có đơn chờ, dù đã huỷ hay hết hạn, cũng bị chặn xoá.
        'pending_orders.visit_id',
        'preparation_ready_events.visit_id',
        'preparation_ready_notifications.visit_id', 'preparation_tickets.visit_id', 'reservations.visit_id',
        'sales_order_cancellations.visit_id', 'sales_orders.visit_id', 'staff_notifications.visit_id',
        'table_allocations.visit_id', 'table_holds.converted_visit_id', 'table_turns.visit_id', 'visit_unpaid_notes.visit_id',
        'visits.merged_into_visit_id', 'waitlist_entries.visit_id'],
      waitlist: ['booking_call_logs.waitlist_entry_id', 'table_holds.waitlist_entry_id',
        'waitlist_contact_attempts.entry_id', 'waitlist_table_preferences.entry_id'],
      holds: ['table_allocations.hold_id'],
      customers: ['booking_referrers.customer_id', 'customer_duplicate_dismissals.source_customer_id',
        'customer_duplicate_dismissals.target_customer_id', 'customers.merged_into_customer_id', 'reservations.customer_id', 'visits.customer_id', 'waitlist_entries.customer_id'],
    })
  })
})
