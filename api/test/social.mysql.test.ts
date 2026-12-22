/**
 * Yêu cầu 22/12/2026 — khu Social: sau 23h quán dọn ghế, nhiều nhóm khách đứng cùng nằm trên MỘT bàn ảo, mỗi nhóm một
 * lượt khách với đơn và bill riêng. Bàn thường vẫn chỉ nhận một khách, và nhóm Social không vào số đếm bàn nào.
 */
import { randomUUID } from 'node:crypto'

import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date('2030-10-24T23:30:00+07:00'),
}))

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { listOpenBills } from '../src/modules/bills/bill.repository.js'
import { createBooking, createWalkIn, swapSeatedTables } from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { getLiveTableCounts, getShiftGuestMix, getShiftTotals } from '../src/modules/reception/guest-count.repository.js'
import { businessReport } from '../src/modules/reports/report.repository.js'
import type { SocialView } from '../src/modules/social/social.repository.js'
import { createLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { getTableCatalog, listTables } from '../src/modules/tables/table.repository.js'
import { WAITER_FORBIDDEN_KEYS } from '../src/modules/tables/waiter-floor-projection.js'
import { runBusinessDayEndSweep } from '../src/modules/visits/business-day.worker.js'
import { getCustomerProfile } from '../src/modules/visits/customer-directory.repository.js'
import { getCustomerLookupHistory } from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import { listTableTurns, summarizeTableTurns } from '../src/modules/visits/table-turn.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, resetFixture, seedFixtureAccount, signInAtPortal, tableId,
} from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const secondTableId = 9821
const phoneNumber = '0987654321'
const guestName = 'Anh Nam Social'
const mix = { local: 1, russian: 3, european: 0, asian: 0, foreignUnknown: 0 }
const range = { from: businessDate, to: businessDate }
const bookingBody = {
  guestName: 'Dat ban', partySize: 2, expectedAt: `${businessDate}T23:45:00+07:00`, businessDate, sourceCode: 'HOTLINE',
}

type Session = Awaited<ReturnType<typeof login>>
type Method = 'get' | 'post' | 'put' | 'patch'

async function rows<T>(sql: string, values: (string | number)[] = []): Promise<(RowDataPacket & T)[]> {
  const [result] = await databasePool.execute<(RowDataPacket & T)[]>(sql, values)
  return result
}

/** Gửi như trình duyệt: đủ CSRF và khoá chống lặp. */
function clientOf(session: Session) {
  return (method: Method, path: string, body: object = {}, key: string = randomUUID()) => {
    const call = session.agent[method](`/api/v1${path}`).set('Origin', env.webOrigin)
    return method === 'get' ? call : call.set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', key).send(body)
  }
}
type Client = ReturnType<typeof clientOf>

const codeOf = (response: { body: unknown }) => (response.body as { error?: { code?: string } }).error?.code

mysqlDescribe('khu Social (MySQL)', () => {
  let reception: Client

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await databasePool.execute(
      `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES (?, ?, ?, ?, 'A2', 'A2', 'TABLE', 4, 50, 60)`,
      [secondTableId, actor.organizationId, actor.venueId, tableId],
    )
    reception = clientOf(await login())
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  const toggle = (enabled: boolean, client = reception) => client('put', '/settings/social', { enabled })
  async function enable(): Promise<number> {
    const response = await toggle(true)
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    return Number((await rows<{ id: number }>("SELECT id FROM dining_tables WHERE kind = 'SOCIAL'"))[0]!.id)
  }
  async function addGroup(body: object = { partySize: 2 }, client = reception): Promise<number> {
    const response = await client('post', '/social/groups', body)
    expect(response.status, JSON.stringify(response.body)).toBe(201)
    return (response.body as { visitId: number }).visitId
  }
  async function floor(client = reception, path = '/tables') {
    const response = await client('get', `${path}?date=${businessDate}`)
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    return response.body as { tables: { tableId: number; tableCode: string }[]; social: SocialView | null; changeSeq: string }
  }
  const groups = async () => (await floor()).social!.groups
  const visitRow = async (id: number) => (await rows<{
    version: number; ended_at: Date | null; end_reason: string | null; social_no: number | null
    contact_name: string | null; customer_id: number | null; guest_count: number
  }>('SELECT * FROM visits WHERE id = ?', [id]))[0]!
  const close = async (visitId: number, reason = 'GUEST_LEFT') =>
    reception('post', `/visits/${visitId}/close`, { version: (await visitRow(visitId)).version, mode: 'MANUAL', reason })
  const move = async (visitId: number, tableIds: number[]) =>
    reception('post', `/visits/${visitId}/move`, { version: (await visitRow(visitId)).version, tableIds })
  const undoLast = async () => {
    const [last] = await rows<{ id: number }>('SELECT id FROM operation_log WHERE is_undoable = 1 ORDER BY id DESC LIMIT 1')
    return reception('post', '/operations/undo', { operationId: Number(last!.id) })
  }

  async function sales() {
    await seedFixtureAccount(9831, 'social_waiter', 'WAITER')
    await seedFixtureAccount(9832, 'social_cashier', 'CASHIER')
    const waiter = clientOf(await signInAtPortal('social_waiter', 'waiter'))
    const cashier = clientOf(await signInAtPortal('social_cashier', 'cashier'))
    const category = await insertMenuCategory(actor.venueId, 'WHISKY')
    const item = await insertMenuItem({
      venueId: actor.venueId, categoryId: category, code: 'MACALLAN_12', name: 'MACALLAN 12', station: 'BAR', verifiedByUserId: actor.userId,
    })
    const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId: item, code: 'GLASS', unit: 'GLASS' })
    const priceId = await insertMenuPrice(actor.venueId, variantId, 100_000)
    // Đơn, bill và thu tiền đòi khoá trong thân trùng với header.
    const sendOrder = (visitId: number, quantity: number, key: string = randomUUID()) => waiter('post', '/waiter/orders', {
      visitId, idempotencyKey: key, lines: [{ variantId, priceId, priceVersion: 1, quantity }],
    }, key)
    const order = async (visitId: number, quantity: number) => {
      const response = await sendOrder(visitId, quantity)
      expect(response.status, JSON.stringify(response.body)).toBe(201)
    }
    const bill = async (visitId: number) => {
      const key = randomUUID()
      const response = await cashier('post', '/bills', { visitId, idempotencyKey: key }, key)
      expect(response.status, JSON.stringify(response.body)).toBe(201)
      return (response.body as { bill: { id: number; code: string; label: string | null; totalVnd: number; lines: { quantity: number }[] } }).bill
    }
    const pay = async (billId: number, amount: number) => {
      const key = randomUUID()
      const response = await cashier('post', `/bills/${billId}/payments`, {
        method: 'CASH', tenderedAmountVnd: amount, idempotencyKey: key,
      }, key)
      expect(response.status, JSON.stringify(response.body)).toBe(201)
    }
    return { waiter, cashier, sendOrder, order, bill, pay }
  }

  describe('bật, tắt', () => {
    it('mặc định tắt; bật tạo một bàn ảo, bật lại dùng đúng bàn cũ', async () => {
      expect((await floor()).social).toBeNull()
      expect((await reception('get', '/settings')).body).toMatchObject({ socialEnabled: false })
      expect(codeOf(await reception('post', '/social/groups', { partySize: 2 }))).toBe('SOCIAL_DISABLED')

      const before = Number((await floor()).changeSeq)
      const socialId = await enable()
      expect((await reception('get', '/settings')).body).toMatchObject({ socialEnabled: true })
      const shown = await floor()
      expect(shown.social).toEqual({ tableId: socialId, groupCount: 0, guestCount: 0, groups: [] })
      expect(Number(shown.changeSeq)).toBe(before + 1)

      expect((await toggle(false)).body).toMatchObject({ socialEnabled: false })
      expect((await floor()).social).toBeNull()
      expect(codeOf(await reception('post', '/social/groups', { partySize: 2 }))).toBe('SOCIAL_DISABLED')
      expect(await enable()).toBe(socialId)
      expect(await rows("SELECT id FROM zones WHERE code = 'SOCIAL' AND is_bookable = 0")).toHaveLength(1)
    })

    it('hai máy cùng bật lần đầu vẫn chỉ có một bàn', async () => {
      const results = await Promise.all([toggle(true), toggle(true)])
      expect(results.map((result) => result.status)).toEqual([200, 200])
      expect(await rows("SELECT id FROM dining_tables WHERE kind = 'SOCIAL'")).toHaveLength(1)
    })

    it('còn nhóm mở thì không tắt được; đóng hết thì tắt được', async () => {
      await enable()
      const visitId = await addGroup()
      const refused = await toggle(false)
      expect([refused.status, codeOf(refused)]).toEqual([409, 'SOCIAL_HAS_OPEN_GROUPS'])
      expect((await close(visitId)).status).toBe(200)
      expect((await toggle(false)).status).toBe(200)
    })

    it('chỉ người có quyền; sai dạng bị từ chối', async () => {
      const care = clientOf(await login('integration_care'))
      expect((await toggle(true, care)).status).toBe(403)
      expect((await care('post', '/social/groups', { partySize: 2 })).status).toBe(403)
      expect((await reception('put', '/settings/social', { enabled: 1 })).status).toBe(400)
      expect((await toggle(true, clientOf(await login('integration_owner')))).status).toBe(200)
    })
  })

  describe('thêm, sửa nhóm', () => {
    it('nhiều nhóm cùng ở một bàn, mỗi nhóm một số thứ tự', async () => {
      const socialId = await enable()
      const named = await addGroup({ guestName, phoneNumber, partySize: 4, guestMix: mix })
      const anonymous = await addGroup({ partySize: 60 })
      expect((await floor()).social).toEqual({
        tableId: socialId, groupCount: 2, guestCount: 64,
        groups: [
          {
            visitId: named, version: 1, socialNo: 1, label: guestName, guestName, partySize: 4, guestMix: mix,
            startedAt: expect.any(String) as string, phoneLast3: '321', payment: 'NONE',
          },
          {
            visitId: anonymous, version: 1, socialNo: 2, label: 'Khách lẻ #2', guestName: null, partySize: 60, guestMix: null,
            startedAt: expect.any(String) as string, phoneLast3: null, payment: 'NONE',
          },
        ],
      })
      expect(await visitRow(anonymous)).toMatchObject({ customer_id: null, contact_name: null, social_no: 2 })
      expect(await rows('SELECT id FROM customers')).toHaveLength(1)
      expect(await rows('SELECT id FROM table_allocations WHERE shared_table = 1 AND table_id = ?', [socialId])).toHaveLength(2)
      const log = JSON.stringify(await rows('SELECT * FROM operation_log'))
      expect(log).toContain('SOCIAL_GROUP_CREATED')
      expect(log).not.toContain(guestName)
      expect(log).not.toMatch(/987654321/)
    })

    it('hai máy cùng thêm: cả hai được tạo, số khác nhau', async () => {
      await enable()
      const other = clientOf(await login('integration_owner'))
      const results = await Promise.all(Array.from({ length: 8 }, (_, index) =>
        (index % 2 ? reception : other)('post', '/social/groups', { partySize: index + 1 })))
      expect(results.map((result) => result.status)).toEqual(Array(8).fill(201))
      expect((await groups()).map((group) => group.socialNo)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    })

    it('thêm nhóm mới đúng lúc đóng nhóm vừa thêm: không khoá chéo', async () => {
      await enable()
      for (let round = 0; round < 6; round += 1) {
        const visitId = await addGroup()
        const results = await Promise.all([close(visitId), reception('post', '/social/groups', { partySize: 1 }),
          reception('post', '/social/groups', { partySize: 1 })])
        expect(results.map((result) => result.status)).toEqual([200, 201, 201])
      }
    })

    it('gửi lại cùng khoá không tạo nhóm thứ hai', async () => {
      await enable()
      const key = randomUUID()
      const first = await reception('post', '/social/groups', { partySize: 3 }, key)
      const again = await reception('post', '/social/groups', { partySize: 3 }, key)
      expect(again.body).toEqual(first.body)
      expect(await groups()).toHaveLength(1)
    })

    it('từ chối dữ liệu sai', async () => {
      await enable()
      const bad = async (body: object) => codeOf(await reception('post', '/social/groups', body))
      expect(await bad({ partySize: 0 })).toBe('INVALID_PARTY_SIZE')
      expect(await bad({ partySize: 501 })).toBe('INVALID_PARTY_SIZE')
      expect(await bad({ partySize: 5, guestMix: mix })).toBe('INVALID_GUEST_MIX')
      expect(await bad({ partySize: 2, guestName: 'x'.repeat(121) })).toBe('INVALID_GUEST_NAME')
      expect(await bad({ partySize: 2, phoneNumber: '123' })).toBe('INVALID_PHONE_NUMBER')
      expect(await groups()).toEqual([])
    })

    it('sửa nhóm theo phiên bản, nhật ký chỉ ghi tên trường', async () => {
      await enable()
      const visitId = await addGroup({ partySize: 4, guestMix: mix })
      const edited = await reception('patch', `/social/groups/${visitId}`, { version: 1, guestName, partySize: 5 })
      expect([edited.status, edited.body]).toEqual([200, { visitId, version: 2 }])
      expect((await groups())[0]).toMatchObject({ label: guestName, guestName, partySize: 5, guestMix: null, version: 2 })
      expect(codeOf(await reception('patch', `/social/groups/${visitId}`, { version: 1, partySize: 9 }))).toBe('VERSION_CONFLICT')

      // Không gửi tên thì giữ tên; gửi rỗng thì bỏ tên.
      await reception('patch', `/social/groups/${visitId}`, { version: 2, partySize: 6 })
      expect((await groups())[0]).toMatchObject({ guestName, partySize: 6 })
      await reception('patch', `/social/groups/${visitId}`, { version: 3, guestName: '', partySize: 6 })
      expect((await groups())[0]).toMatchObject({ guestName: null, label: 'Khách lẻ #1' })

      const log = await rows<{ changes: unknown }>("SELECT changes FROM operation_log WHERE action = 'SOCIAL_GROUP_UPDATED' ORDER BY id")
      expect(log[0]!.changes).toEqual([{ type: 'social_group_updated', changedFields: ['guestName', 'partySize', 'guestMix'] }])
      expect(JSON.stringify(log)).not.toContain(guestName)
    })

    it('chỉ sửa được nhóm đang mở của Social', async () => {
      await enable()
      const patch = async (visitId: number, version: number) =>
        codeOf(await reception('patch', `/social/groups/${visitId}`, { version, partySize: 2 }))
      expect(await patch(999_999, 1)).toBe('SOCIAL_GROUP_NOT_FOUND')
      const { visitId: walkIn } = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
      expect(await patch(walkIn, 1)).toBe('SOCIAL_GROUP_NOT_FOUND')
      const closed = await addGroup()
      await close(closed)
      expect(await patch(closed, 2)).toBe('VISIT_ALREADY_CLOSED')
    })
  })

  describe('bàn thường và bàn Social', () => {
    it('một bàn thường vẫn chỉ có một khách ngồi và một chỗ giữ mở mỗi phiên', async () => {
      const socialId = await enable()
      const { visitId } = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
      const other = await addGroup()
      await expect(databasePool.execute(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, visit_id, session_no, starts_at, business_date, created_by_user_id)
         VALUES (?, ?, ?, 'USAGE', ?, 2, UTC_TIMESTAMP(3), ?, ?)`,
        [actor.organizationId, actor.venueId, tableId, other, businessDate, actor.userId],
      )).rejects.toMatchObject({ code: 'ER_DUP_ENTRY', message: expect.stringContaining('uq_alloc_one_active_usage') as string })
      await expect(createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })).rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })

      const booking = await createBooking(actor, bookingBody)
      const [hold] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO table_holds (organization_id, venue_id, hold_kind, reservation_id, status, created_by_user_id, starts_at)
         VALUES (?, ?, 'RESERVATION', ?, 'ACTIVE', ?, UTC_TIMESTAMP(3))`,
        [actor.organizationId, actor.venueId, booking.id, actor.userId],
      )
      const claim = () => databasePool.execute(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, hold_id, session_no, starts_at, business_date, created_by_user_id)
         VALUES (?, ?, ?, 'HOLD', ?, 1, UTC_TIMESTAMP(3), ?, ?)`,
        [actor.organizationId, actor.venueId, secondTableId, hold.insertId, businessDate, actor.userId],
      )
      await claim()
      await expect(claim()).rejects.toMatchObject({ code: 'ER_DUP_ENTRY', message: expect.stringContaining('uq_alloc_one_open_claim') as string })

      expect(await rows('SELECT id FROM table_allocations WHERE shared_table = 1 AND table_id <> ?', [socialId])).toEqual([])
      expect(await rows('SELECT id FROM table_allocations WHERE shared_table = 0 AND visit_id = ?', [visitId])).toHaveLength(1)
      await expect(databasePool.execute("UPDATE table_allocations SET shared_table = 1 WHERE kind = 'HOLD'"))
        .rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    })

    it('không lọt vào danh mục, sơ đồ bàn, danh sách bàn', async () => {
      const socialId = await enable()
      await addGroup()
      const catalog = await getTableCatalog(actor)
      expect(catalog.tables.map((table) => table.id)).not.toContain(socialId)
      expect(catalog.zones.map((zone) => zone.code)).not.toContain('SOCIAL')
      expect((await listTables(actor, businessDate)).map((table) => table.id)).not.toContain(socialId)
      expect((await floor()).tables.map((table) => table.tableId)).toEqual([tableId, secondTableId])
    })

    it('đặt, walk-in, chuyển, ghép, đổi chỗ, lập cụm, cấu hình nhắm vào SOCIAL đều bị từ chối', async () => {
      const socialId = await enable()
      const group = await addGroup()
      const { visitId } = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
      const refused = { status: 409, code: 'SOCIAL_TABLE_NOT_ASSIGNABLE' }
      const attempts = {
        walkIn: await reception('post', '/bookings/walk-ins', { partySize: 2, businessDate, tableIds: [socialId] }),
        direct: await reception('post', '/bookings/direct', { ...bookingBody, tableIds: [socialId] }),
        move: await move(visitId, [socialId]),
        moveTwo: await move(visitId, [secondTableId, socialId]),
        merge: await reception('post', `/visits/${visitId}/merge`, { version: 1, tableIds: [tableId, socialId] }),
        mergeGroup: await reception('post', `/visits/${group}/merge`, { version: 1, tableIds: [secondTableId, socialId] }),
        configure: await reception('patch', `/tables/${socialId}/configuration`, { status: 'OUT_OF_SERVICE', version: 1, reason: 'thu' }),
      }
      expect(Object.fromEntries(Object.entries(attempts).map(([name, response]) => [name, { status: response.status, code: codeOf(response) }])))
        .toEqual(Object.fromEntries(Object.keys(attempts).map((name) => [name, refused])))
      await expect(swapSeatedTables(actor, { kind: 'VISIT', id: visitId, version: 1 }, { kind: 'VISIT', id: group, version: 1 }, { warningsConfirmed: true }))
        .rejects.toMatchObject(refused)
      await expect(createLayoutGroup(actor, { tableIds: [secondTableId, socialId] })).rejects.toMatchObject(refused)
    })
  })

  describe('đóng, hoàn tác, xóa, chuyển bàn', () => {
    it('đóng rồi hoàn tác: nhóm trở lại Social, nhóm khác không đổi, không ghi lượt bàn', async () => {
      const socialId = await enable()
      const first = await addGroup({ guestName, partySize: 4 })
      const second = await addGroup()
      const closed = await close(first)
      expect([closed.status, closed.body]).toMatchObject([200, { visit: { turn: null, undoable: true } }])
      expect((await groups()).map((group) => group.visitId)).toEqual([second])
      expect(await rows('SELECT id FROM table_turns')).toEqual([])
      const third = await addGroup({ partySize: 2 }, clientOf(await login('integration_owner')))

      const undone = await undoLast()
      expect(undone.status, JSON.stringify(undone.body)).toBe(200)
      expect((await groups()).map((group) => [group.visitId, group.socialNo])).toEqual([[first, 1], [second, 2], [third, 3]])
      expect(await rows(
        'SELECT id FROM table_allocations WHERE visit_id = ? AND released_at IS NULL AND shared_table = 1 AND table_id = ?', [first, socialId],
      )).toHaveLength(1)
      expect((await close(first)).status).toBe(200)
    })

    it('không hoàn tác được khi Social đã tắt', async () => {
      await enable()
      await close(await addGroup())
      await toggle(false, clientOf(await login('integration_owner')))
      expect(codeOf(await undoLast())).toBe('UNDO_CONFLICT_MODIFIED')
    })

    it('xóa hẳn nhóm nhập nhầm: nhật ký ghi bàn SOCIAL, số cao nhất dùng lại được, phản hồi cũ bị xóa', async () => {
      await enable()
      const kept = await addGroup()
      const key = randomUUID()
      const wrong = ((await reception('post', '/social/groups', { guestName, phoneNumber, partySize: 4 }, key)).body as { visitId: number }).visitId
      const purged = await reception('post', `/visits/${wrong}/purge`, { version: 1 })
      expect([purged.status, purged.body]).toEqual([200, { purged: true }])
      expect((await groups()).map((group) => group.visitId)).toEqual([kept])
      expect(await rows('SELECT id FROM customers')).toEqual([])
      const [log] = await rows<{ changes: unknown }>("SELECT changes FROM operation_log WHERE action = 'ENTRY_PURGED'")
      expect(log!.changes).toEqual([{ type: 'entry_purged', kind: 'VISIT', tableCodes: ['SOCIAL'] }])
      expect((await reception('post', '/social/groups', { guestName, phoneNumber, partySize: 4 }, key)).status).toBe(410)
      await addGroup()
      expect((await groups()).map((group) => group.socialNo)).toEqual([1, 2])
    })

    it('chuyển nhóm sang bàn thật: cùng lượt khách, đơn giữ nguyên, rời danh sách, không hoàn tác', async () => {
      await enable()
      const { order, waiter } = await sales()
      const visitId = await addGroup({ guestName, partySize: 8 })
      await addGroup()
      await order(visitId, 2)
      const moved = await move(visitId, [secondTableId])
      expect(moved.status, JSON.stringify(moved.body)).toBe(200)
      expect((await groups()).map((group) => group.socialNo)).toEqual([2])
      expect(await visitRow(visitId)).toMatchObject({ social_no: 1, ended_at: null })
      expect(await rows(
        'SELECT id FROM table_allocations WHERE visit_id = ? AND released_at IS NULL AND shared_table = 0 AND table_id = ?', [visitId, secondTableId],
      )).toHaveLength(1)
      const shown = await floor(waiter, '/tables/service')
      expect(shown.tables.find((table) => table.tableId === secondTableId)).toMatchObject({ claim: { visitId } })
      expect(await rows('SELECT id FROM sales_orders WHERE visit_id = ?', [visitId])).toHaveLength(1)
      expect(await rows('SELECT id FROM operation_log WHERE is_undoable = 1')).toEqual([])
      // Đã là khách của bàn thường: theo luật bàn thường, và được tính là bàn Walk-in.
      expect(await getLiveTableCounts(actor, businessDate)).toMatchObject({ walkInTables: 1, inUseTables: 1 })
      expect(codeOf(await reception('patch', `/social/groups/${visitId}`, { version: 2, partySize: 2 }))).toBe('SOCIAL_GROUP_NOT_FOUND')
      expect((await close(visitId)).status).toBe(200)
      expect(await rows('SELECT id FROM table_turns WHERE visit_id = ?', [visitId])).toHaveLength(1)
    })

    it('đóng ngày lúc 05:00 đóng luôn nhóm Social, kể cả chưa trả tiền', async () => {
      await enable()
      const { order } = await sales()
      const visitId = await addGroup()
      await order(visitId, 1)
      expect(await runBusinessDayEndSweep({
        organizationId: actor.organizationId, venueId: actor.venueId, now: new Date('2030-10-25T05:01:00+07:00'),
      })).toEqual({ closed: 1, skipped: 0 })
      expect(await visitRow(visitId)).toMatchObject({ end_reason: 'BUSINESS_DAY_END' })
      expect(await rows('SELECT id FROM table_turns')).toEqual([])
      expect(await groups()).toEqual([])
    })
  })

  describe('gọi món và thanh toán', () => {
    it('còn món chưa lên bill hoặc bill chưa thu thì không đóng được; bàn thường không đổi luật', async () => {
      await enable()
      const { order, bill } = await sales()
      const visitId = await addGroup()
      await order(visitId, 1)
      expect((await groups())[0]!.payment).toBe('OPEN')
      const unbilled = await close(visitId)
      expect([unbilled.status, codeOf(unbilled)]).toEqual([409, 'SOCIAL_GROUP_UNPAID'])
      await bill(visitId)
      expect((await groups())[0]!.payment).toBe('OPEN')
      expect(codeOf(await close(visitId))).toBe('SOCIAL_GROUP_UNPAID')
      expect(await visitRow(visitId)).toMatchObject({ ended_at: null, version: 1 })

      const { visitId: seated } = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
      await order(seated, 1)
      expect((await close(seated)).status).toBe(200)
    })

    it('món đã hủy hết thì đóng được', async () => {
      await enable()
      const { order } = await sales()
      const visitId = await addGroup()
      await order(visitId, 1)
      await databasePool.execute(
        'UPDATE sales_order_lines AS l JOIN sales_orders AS o ON o.id = l.order_id SET l.cancelled_quantity = l.quantity WHERE o.visit_id = ?', [visitId],
      )
      expect((await groups())[0]!.payment).toBe('NONE')
      expect((await close(visitId)).status).toBe(200)
    })

    it('Phục vụ gửi món đúng lúc Lễ tân đóng nhóm: không bao giờ đóng khi còn món chưa trả', async () => {
      await enable()
      const { sendOrder } = await sales()
      for (let round = 0; round < 5; round += 1) {
        const visitId = await addGroup()
        const [closed, ordered] = await Promise.all([close(visitId), sendOrder(visitId, 1)])
        expect([[200, 409], [409, 201]]).toContainEqual([closed.status, ordered.status])
      }
    })

    it('đơn vừa lưu trong lúc lệnh đóng đang chờ khoá lượt khách vẫn chặn được', async () => {
      await enable()
      const { order } = await sales()
      const visitId = await addGroup()
      await order(visitId, 1)
      await databasePool.execute('UPDATE sales_order_lines SET cancelled_quantity = quantity')
      const connection = await databasePool.getConnection()
      try {
        await connection.beginTransaction()
        await connection.execute('SELECT id FROM visits WHERE id = ? FOR UPDATE', [visitId])
        const closing = close(visitId).then((response) => response)
        await new Promise((resolve) => { setTimeout(resolve, 400) })
        await connection.execute('UPDATE sales_order_lines SET cancelled_quantity = 0')
        await connection.commit()
        expect(codeOf(await closing)).toBe('SOCIAL_GROUP_UNPAID')
      } finally {
        connection.release()
      }
    })

    it('hai nhóm song song: món, bill không lẫn; thu xong nhóm nào nhóm đó tự đóng', async () => {
      await enable()
      const { waiter, cashier, order, bill, pay } = await sales()
      const nam = await addGroup({ guestName, partySize: 4 })
      const anonymous = await addGroup({ partySize: 2 })
      await order(nam, 2)
      await order(anonymous, 3)
      expect((await floor(waiter, '/tables/service')).social!.groups.map((group) => [group.visitId, group.label, group.payment]))
        .toEqual([[nam, guestName, 'OPEN'], [anonymous, 'Khách lẻ #2', 'OPEN']])
      expect((await waiter('get', `/waiter/visits/${nam}/orders`)).status).toBe(200)

      const namBill = await bill(nam)
      const otherBill = await bill(anonymous)
      expect(namBill).toMatchObject({ code: 'SOCIAL', label: guestName, totalVnd: 220_000, lines: [{ quantity: 2 }] })
      expect(otherBill).toMatchObject({ code: 'SOCIAL', label: 'Khách lẻ #2', totalVnd: 330_000, lines: [{ quantity: 3 }] })
      const open = await listOpenBills(actor, businessDate)
      expect(JSON.stringify(open)).toContain(`"label":"${guestName}"`)
      expect(JSON.stringify(open)).toContain('"label":"Khách lẻ #2"')
      expect((await cashier('get', `/bills/${namBill.id}`)).body).toMatchObject({ bill: { code: 'SOCIAL', label: guestName } })

      await pay(namBill.id, 220_000)
      expect(await visitRow(nam)).toMatchObject({ end_reason: 'GUEST_LEFT' })
      expect((await groups()).map((group) => [group.visitId, group.payment])).toEqual([[anonymous, 'OPEN']])
      await pay(otherBill.id, 330_000)
      expect(await groups()).toEqual([])
      expect(await rows('SELECT id FROM table_turns')).toEqual([])
      expect((await cashier('get', `/bills/${namBill.id}`)).body).toMatchObject({ bill: { code: 'SOCIAL', label: guestName } })
    })

    it('bill của bàn thường có label null', async () => {
      const { order, bill } = await sales()
      const { visitId } = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId], guestName })
      await order(visitId, 1)
      expect(await bill(visitId)).toMatchObject({ code: 'A1', label: null })
    })
  })

  it('Phục vụ thấy nhóm Social nhưng không thấy SĐT, tệp khách', async () => {
    await enable()
    const { waiter } = await sales()
    const visitId = await addGroup({ guestName, phoneNumber, partySize: 4, guestMix: mix })
    const shown = await floor(waiter, '/tables/service')
    expect(shown.social).toEqual({
      tableId: expect.any(Number) as number, groupCount: 1, guestCount: 4,
      groups: [{
        visitId, version: 1, socialNo: 1, label: guestName, guestName, partySize: 4,
        startedAt: expect.any(String) as string, payment: 'NONE',
      }],
    })
    const text = JSON.stringify(shown)
    for (const key of WAITER_FORBIDDEN_KEYS) if (key !== 'guestName') expect(text).not.toContain(`"${key}"`)
    // Chỉ `social` được mang tên khách.
    expect(JSON.stringify({ ...shown, social: null })).not.toContain('guestName')
  })

  describe('đếm và báo cáo', () => {
    it('khách Social vào số khách, không vào số bàn', async () => {
      await enable()
      await createWalkIn(actor, { partySize: 3, guestMix: { ...mix, russian: 2 }, businessDate, tableIds: [tableId] })
      await close(await addGroup({ partySize: 5 }))
      await addGroup({ partySize: 4, guestMix: mix })
      await close(await addGroup({ partySize: 40 }), 'ENTRY_ERROR')

      expect(await getLiveTableCounts(actor, businessDate)).toEqual({ walkInTables: 1, bookedTables: 0, inUseTables: 1 })
      expect(await getShiftTotals(actor, businessDate)).toEqual({ tables: 1, guests: 12, cancelledTables: 0, outTables: 0, walkInGuests: 12 })
      expect(await getShiftGuestMix(actor, businessDate)).toEqual({ ...mix, local: 2, russian: 5, unclassified: 5 })
      expect(JSON.stringify(await businessReport(actor, range))).toContain('"tableTurns":1')
      expect(await listTableTurns(actor, { ...range, page: 1, pageSize: 50, countedOnly: false })).toMatchObject({ total: 1, guestTotal: 3 })
      expect(await summarizeTableTurns(actor, { ...range, countedOnly: true, includeZeroScopes: true }))
        .toMatchObject({ scopeTotal: 2, physicalTableTotal: 2, guestTotal: 3 })
    })

    it('lịch sử khách vẫn có lượt Social', async () => {
      await enable()
      const visitId = await addGroup({ guestName, partySize: 4 })
      const customerId = Number((await visitRow(visitId)).customer_id)
      await close(visitId)
      expect((await getCustomerProfile(actor, customerId)).visits).toMatchObject([{ id: visitId, social: true, guestCount: 4 }])
      expect(JSON.stringify(await getCustomerLookupHistory(actor, customerId))).toContain('"code":"Social"')
    })
  })

  describe('xuất text', () => {
    const text = async () => formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    const setStart = (visitId: number, at: string) => databasePool.execute('UPDATE visits SET started_at = ? WHERE id = ?', [at, visitId])

    it('không có nhóm nào thì text không đổi một ký tự', async () => {
      const before = await text()
      await enable()
      expect(await text()).toBe(before)
      await close(await addGroup({ partySize: 3 }), 'ENTRY_ERROR')
      expect(await text()).toBe(before)
    })

    it('nhóm có tên từng dòng, nhóm không tên gộp; kể cả đã về, trừ nhóm đã sang bàn', async () => {
      await enable()
      const nam = await addGroup({ guestName: 'Anh Nam', partySize: 4, guestMix: mix })
      const an = await addGroup({ guestName: 'Chị An', partySize: 2 })
      await setStart(nam, '2026-12-01 16:10:00')
      await setStart(an, '2026-12-01 16:20:00')
      await close(an)
      await addGroup({ partySize: 3 })
      await close(await addGroup({ partySize: 2 }))
      const moved = await addGroup({ guestName: 'Anh Sang Ban', partySize: 7 })
      await move(moved, [secondTableId])
      const shown = await text()
      expect(shown).toContain([
        'SOCIAL (4 nhóm, 11 khách)', '-Anh Nam 4p (1 Việt, 3 Nga) 23h10', '-Chị An 2p 23h20', '-Khách lẻ: 5p (2 nhóm)', '_____\nBàn Out: 0',
      ].join('\n\n'))
      expect(shown).toContain('-A2 (sofa): Anh Sang Ban 7p')
      expect(shown.match(/Anh Sang Ban/g)).toHaveLength(1)
      expect(shown).toContain('Tổng bàn/ Tổng khách: 1/18')
      expect(shown).toContain('Tổng bàn Walk-in: 1')
      expect(shown).not.toContain('-SOCIAL:')
    })
  })
})
