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
import { listVisitOrders } from '../src/modules/orders/order.repository.js'
import { getBill, listOpenBills } from '../src/modules/bills/bill.repository.js'
import { decideOrderLineCancellation, listCancellations } from '../src/modules/orders/order-adjustment.repository.js'
import { createBooking, createWalkIn, swapSeatedTables } from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { getLiveTableCounts, getShiftGuestMix, getShiftTotals } from '../src/modules/reception/guest-count.repository.js'
import { businessReport } from '../src/modules/reports/report.repository.js'
import type { SocialView } from '../src/modules/social/social.repository.js'
import {
  getPreparationHistory, getPreparationQueue, transitionPreparationTicket,
} from '../src/modules/preparation/preparation.repository.js'
import { createLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { getTableCatalog, listTables } from '../src/modules/tables/table.repository.js'
import { WAITER_FORBIDDEN_KEYS } from '../src/modules/tables/waiter-floor-projection.js'
import { runBusinessDayEndSweep } from '../src/modules/visits/business-day.worker.js'
import { getCustomerProfile } from '../src/modules/visits/customer-directory.repository.js'
import { getCustomerLookupHistory } from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import { listTableTurns, summarizeTableTurns } from '../src/modules/visits/table-turn.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, otherVenueId, resetFixture, seedFixtureAccount, signInAtPortal, tableId,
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

const allLocal = (local: number) => ({ local, russian: 0, european: 0, asian: 0, foreignUnknown: 0 })

/** MID9 bắt buộc quốc tịch (27/12/2026, kiểm ở `guest-required.mysql.test.ts`): test không nói gì về tệp thì gửi toàn khách Việt. */
const withMix = (path: string, body: object) =>
  /^\/(social\/groups|bookings\/walk-ins)/.test(path) && 'partySize' in body && !('guestMix' in body)
    ? { ...body, guestMix: allLocal(body.partySize as number) }
    : body

/** Gửi như trình duyệt: đủ CSRF và khoá chống lặp. */
function clientOf(session: Session) {
  return (method: Method, path: string, body: object = {}, key: string = randomUUID()) => {
    const call = session.agent[method](`/api/v1${path}`).set('Origin', env.webOrigin)
    return method === 'get' ? call : call.set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', key).send(withMix(path, body))
  }
}
type Client = ReturnType<typeof clientOf>

const codeOf = (response: { body: unknown }) => (response.body as { error?: { code?: string } }).error?.code

mysqlDescribe('khu Social (MySQL)', () => {
  let reception: Client

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await databasePool.execute("UPDATE venues SET code = 'MID9' WHERE id = ?", [actor.venueId])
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
      return response.body as { settlement: { visitId: number } | null }
    }
    return { waiter, cashier, sendOrder, order, bill, pay }
  }

  it('30 lượt liên tiếp vượt sức chứa, đóng và chuyển độc lập', async () => {
    await enable()
    const ids: number[] = []
    for (let i = 1; i <= 30; i++) ids.push(await addGroup({ guestName: 'Nhóm ' + i, partySize: 2 }))
    expect((await floor()).social).toMatchObject({
      groupCount: 30, guestCount: 60,
      groups: ids.map((visitId, i) => ({ visitId, socialNo: i + 1, guestName: 'Nhóm ' + (i + 1), partySize: 2 })),
    })
    expect((await close(ids[0]!)).status).toBe(200)
    expect((await move(ids[1]!, [tableId])).status).toBe(200)
    expect((await groups()).map(group => group.visitId)).toEqual(ids.slice(2))
    expect((await floor()).social).toMatchObject({ groupCount: 28, guestCount: 56 })
    expect(await getShiftTotals(actor, businessDate)).toMatchObject({ guests: 60, tables: 1 })
  }, 60_000)

  describe('bật, tắt', () => {
    it.each(['BLANK', '21GAM'])('%s từ chối cả khi còn bàn ảo cũ', async (code) => {
      await enable()
      const id = await addGroup()
      await databasePool.execute('UPDATE venues SET code = ? WHERE id = ?', [code, actor.venueId])
      expect((await floor()).social).toBeNull()
      expect((await reception('get', '/settings')).body).toMatchObject({ socialEnabled: false })
      expect((await toggle(true)).status).toBe(403)
      expect((await reception('post', '/social/groups', { partySize: 1 })).status).toBe(409)
      expect((await reception('patch', '/social/groups/' + id, { version: 1, partySize: 1 })).status).toBe(403)
      expect((await move(id, [tableId])).status).toBe(403)
      expect((await close(id)).status).toBe(403)
    })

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

    it.each([
      ['bàn', `INSERT INTO dining_tables (organization_id, venue_id, zone_id, code, display_name, kind, capacity)
        VALUES (?, ?, ${tableId}, 'SOCIAL', 'Ban cu', 'TABLE', 4)`],
      ['khu', "INSERT INTO zones (organization_id, venue_id, code, name) VALUES (?, ?, 'SOCIAL', 'Khu cu')"],
    ])('quán đã có %s thật mang mã SOCIAL: từ chối rõ ràng, không dùng nhờ, không giấu khu đó', async (_kind, sql) => {
      await databasePool.execute(sql, [actor.organizationId, actor.venueId])
      const before = await getTableCatalog(actor)
      const refused = await toggle(true)
      expect([refused.status, codeOf(refused)]).toEqual([409, 'SOCIAL_CODE_IN_USE'])
      expect(await rows("SELECT id FROM dining_tables WHERE kind = 'SOCIAL'")).toEqual([])
      expect(await getTableCatalog(actor)).toEqual(before)
      if (_kind === 'khu') expect(before.zones.map((zone) => zone.code)).toContain('SOCIAL')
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
            customerId: expect.any(Number) as number, startedAt: expect.any(String) as string, phoneLast3: '321', payment: 'NONE',
          },
          {
            visitId: anonymous, version: 1, socialNo: 2, label: 'Khách lẻ #2', guestName: null, partySize: 60, guestMix: allLocal(60),
            customerId: null, startedAt: expect.any(String) as string, phoneLast3: null, payment: 'NONE',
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

    it('nhóm hôm trước còn mở giữ số của nó: nhóm mới hôm nay không trùng tên; đóng rồi thì đếm lại từ đầu', async () => {
      await enable()
      const old = await addGroup()
      for (const table of ['table_allocations', 'visits']) {
        await databasePool.execute(
          `UPDATE ${table} SET business_date = DATE_SUB(?, INTERVAL 1 DAY) WHERE ${table === 'visits' ? 'id' : 'visit_id'} = ?`,
          [businessDate, old],
        )
      }
      const fresh = await addGroup()
      expect((await groups()).map((group) => [group.visitId, group.label])).toEqual([[old, 'Khách lẻ #1'], [fresh, 'Khách lẻ #2']])
      await reception('post', `/visits/${fresh}/purge`, { version: 1 })
      expect((await close(old)).status).toBe(200)
      const next = await addGroup()
      expect((await groups()).find((group) => group.visitId === next)?.label).toBe('Khách lẻ #1')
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
      expect((await groups())[0]).toMatchObject({ label: guestName, guestName, partySize: 5, guestMix: allLocal(5), version: 2 })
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

    describe('đổi tên, bỏ tên', () => {
      const newName = 'Chị Hoa Social'
      const edit = async (visitId: number, body: object) =>
        reception('patch', `/social/groups/${visitId}`, { version: (await visitRow(visitId)).version, partySize: 4, ...body })
      const purge = async (visitId: number) => {
        const response = await reception('post', `/visits/${visitId}/purge`, { version: (await visitRow(visitId)).version })
        expect(response.status, JSON.stringify(response.body)).toBe(200)
      }
      /** Hồ sơ chỉ có tên từ thời quy tắc 11/12; nay nhóm chỉ có tên không tự sinh hồ sơ. */
      const nameOnlyCustomer = async () => {
        await databasePool.execute('INSERT INTO customers (organization_id, venue_id, display_name, name_search) VALUES (?, ?, ?, LOWER(?))',
          [actor.organizationId, actor.venueId, guestName, guestName])
        return Number((await rows<{ id: number }>('SELECT id FROM customers'))[0]!.id)
      }
      const customers = () => rows<{ id: number; display_name: string | null }>('SELECT id, display_name FROM customers')
      const exported = async () => formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))

      it('đổi tên: hồ sơ chỉ có tên đổi theo; sơ đồ, bill, text Zalo cùng tên mới', async () => {
        await enable()
        const { order, bill } = await sales()
        const visitId = await addGroup({ guestName, partySize: 4, customerId: await nameOnlyCustomer() })
        await order(visitId, 1)
        expect((await edit(visitId, { guestName: newName })).status).toBe(200)
        expect((await groups())[0]).toMatchObject({ label: newName, guestName: newName })
        expect(await bill(visitId)).toMatchObject({ label: newName })
        expect(await exported()).toContain(`-${newName} 4p`)
        expect(await customers()).toMatchObject([{ display_name: newName }])
        const log = JSON.stringify(await rows('SELECT changes FROM operation_log'))
        expect(log).not.toContain(guestName)
        expect(log).not.toContain(newName)
      })

      it('bỏ tên: gỡ hồ sơ chỉ có tên; sơ đồ, bill, text Zalo thành khách lẻ', async () => {
        await enable()
        const { order, bill } = await sales()
        const visitId = await addGroup({ guestName, partySize: 4, customerId: await nameOnlyCustomer() })
        await order(visitId, 1)
        expect((await edit(visitId, { guestName: null })).status).toBe(200)
        expect(await visitRow(visitId)).toMatchObject({ customer_id: null, contact_name: null })
        expect((await groups())[0]).toMatchObject({ label: 'Khách lẻ #1', guestName: null })
        expect(await bill(visitId)).toMatchObject({ label: 'Khách lẻ #1' })
        expect(await exported()).toContain('-Khách lẻ: 4p (1 nhóm)')
        expect(await exported()).not.toContain(guestName)
      })

      it('khách có SĐT: không bỏ trống tên được; đổi tên chỉ đổi trên nhóm này', async () => {
        await enable()
        const visitId = await addGroup({ guestName, phoneNumber, partySize: 4 })
        const refused = await edit(visitId, { guestName: '' })
        expect([refused.status, codeOf(refused)]).toEqual([400, 'INVALID_GUEST_NAME'])
        expect(await visitRow(visitId)).toMatchObject({ version: 1, contact_name: guestName })
        expect((await edit(visitId, { guestName: newName })).status).toBe(200)
        expect((await groups())[0]).toMatchObject({ label: newName, phoneLast3: '321' })
        expect(await customers()).toMatchObject([{ display_name: guestName }])
      })

      it('khách chỉ có SĐT: không tên thì sửa số khách bình thường; nhập tên thì điền vào hồ sơ', async () => {
        await enable()
        const visitId = await addGroup({ phoneNumber, partySize: 4 })
        expect((await edit(visitId, { guestName: null, partySize: 5 })).body).toEqual({ visitId, version: 2 })
        expect((await edit(visitId, { guestName: newName })).status).toBe(200)
        expect(await customers()).toMatchObject([{ display_name: newName }])
        await purge(visitId)
        expect(await customers()).toEqual([])
      })

      it('đặt tên cho nhóm không tên: chỉ nằm trên lượt khách, không tạo hồ sơ', async () => {
        await enable()
        const visitId = await addGroup()
        await edit(visitId, { guestName: newName })
        expect((await groups())[0]).toMatchObject({ label: newName })
        expect(await customers()).toEqual([])
        await edit(visitId, { guestName: null })
        expect((await groups())[0]).toMatchObject({ label: 'Khách lẻ #1' })
      })

      it.each([
        ['đổi tên', [newName]], ['bỏ tên', [null]], ['đổi rồi bỏ tên', [newName, null]], ['bỏ rồi đặt lại tên', [null, newName]],
      ])('xóa hẳn sau khi %s: hồ sơ do nhóm này tạo cũng bị xóa', async (_name, names) => {
        await enable()
        const visitId = await addGroup({ guestName, partySize: 4 })
        for (const name of names) expect((await edit(visitId, { guestName: name })).status).toBe(200)
        await purge(visitId)
        expect(await customers()).toEqual([])
      })

      it('xóa hẳn sau khi đổi tên: hồ sơ SĐT có từ trước được giữ', async () => {
        await enable()
        await close(await addGroup({ guestName, phoneNumber, partySize: 2 }))
        await databasePool.execute('UPDATE customers SET created_at = created_at - INTERVAL 1 DAY')
        const visitId = await addGroup({ guestName, phoneNumber, partySize: 4 })
        await edit(visitId, { guestName: newName })
        await purge(visitId)
        expect(await customers()).toMatchObject([{ display_name: guestName }])
      })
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
        direct: await reception('post', '/bookings/direct', { ...bookingBody, guestMix: allLocal(bookingBody.partySize), tableIds: [socialId] }),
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
      const { order, waiter, bill, pay } = await sales()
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
      expect(codeOf(await close(visitId))).toBe('SOCIAL_GROUP_UNPAID')
      const pending = await bill(visitId)
      expect((await pay(pending.id, pending.totalVnd)).settlement).toMatchObject({ visitId })
      expect(await rows('SELECT id FROM table_turns WHERE visit_id = ?', [visitId])).toHaveLength(1)
    })

    it('05:00 giữ hai đơn chưa lên bill và bill mở sau chuyển bàn, chỉ đóng nhóm trống', async () => {
      await enable()
      const { order, bill } = await sales()
      const first = await addGroup()
      const second = await addGroup()
      const empty = await addGroup()
      await order(first, 1)
      await order(first, 2)
      await order(second, 1)
      expect((await move(second, [tableId])).status).toBe(200)
      const pending = await bill(second)
      const sweep = () => runBusinessDayEndSweep({
        organizationId: actor.organizationId, venueId: actor.venueId, now: new Date('2030-10-25T05:01:00+07:00'),
      })
      expect(await sweep()).toEqual({ closed: 1, skipped: 2 })
      expect(await sweep()).toEqual({ closed: 0, skipped: 2 })
      expect(await visitRow(empty)).toMatchObject({ end_reason: 'BUSINESS_DAY_END' })
      expect(await groups()).toMatchObject([{ visitId: first, payment: 'OPEN' }])
      expect(await rows('SELECT id FROM sales_orders WHERE visit_id = ?', [first])).toHaveLength(2)
      expect(await visitRow(second)).toMatchObject({ ended_at: null })
      expect(await rows('SELECT id FROM table_allocations WHERE visit_id = ? AND table_id = ? AND released_at IS NULL', [second, tableId]))
        .toHaveLength(1)
      expect(await rows('SELECT status FROM bills WHERE id = ? AND visit_id = ?', [pending.id, second]))
        .toMatchObject([{ status: 'AWAITING_PAYMENT' }])
      const foreign = { ...actor, venueId: otherVenueId }
      await expect(getBill(foreign, pending.id)).rejects.toMatchObject({ code: 'BILL_NOT_FOUND' })
      await expect(listVisitOrders(foreign, first)).rejects.toMatchObject({ code: 'VISIT_NOT_FOUND' })
      expect((await listOpenBills(foreign, businessDate)).items).toEqual([])
      const outstanding = await listOpenBills(actor, businessDate)
      expect(outstanding.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ visitId: first, orderCount: 2, status: 'SERVING' }),
        expect.objectContaining({ visitId: second, billId: pending.id, status: 'AWAITING_PAYMENT' }),
      ]))
      expect(await rows('SELECT id FROM bill_payments')).toEqual([])
      expect(await rows('SELECT id FROM table_turns')).toEqual([])
    })
  })

  describe('gọi món và thanh toán', () => {
    it('còn món chưa lên bill hoặc bill chưa thu thì không đóng được; bàn thường cũng giữ khoản mở', async () => {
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
      expect(codeOf(await close(seated))).toBe('VISIT_UNPAID')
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

    /** Khoá lượt khách như lệnh gửi đơn, để tiền vào giữa chừng, rồi mới lưu thêm món. */
    async function payWhileOrdering(visitId: number, payment: () => Promise<{ settlement: unknown }>) {
      const connection = await databasePool.getConnection()
      try {
        await connection.beginTransaction()
        await connection.execute('SELECT id FROM visits WHERE id = ? FOR UPDATE', [visitId])
        const paying = payment()
        await new Promise((resolve) => { setTimeout(resolve, 500) })
        await connection.execute(
          'UPDATE sales_order_lines AS l JOIN sales_orders AS o ON o.id = l.order_id SET l.cancelled_quantity = 0 WHERE o.visit_id = ?', [visitId],
        )
        await connection.commit()
        return await paying
      } finally {
        connection.release()
      }
    }

    it.each(['nhóm Social', 'bàn thường'])('%s: món lưu đúng lúc thu tiền thì tiền vẫn vào nhưng lượt khách ở lại', async (kind) => {
      await enable()
      const { order, bill, pay } = await sales()
      const visitId = kind === 'bàn thường'
        ? (await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })).visitId
        : await addGroup()
      await order(visitId, 1)
      const first = await bill(visitId)
      await order(visitId, 3)
      // Ba phần này đang bị hủy hết; máy khác khôi phục đúng lúc thu tiền.
      await databasePool.execute(
        `UPDATE sales_order_lines AS l JOIN sales_orders AS o ON o.id = l.order_id SET l.cancelled_quantity = l.quantity
         WHERE o.visit_id = ? AND l.quantity = 3`, [visitId],
      )
      expect((await payWhileOrdering(visitId, () => pay(first.id, first.totalVnd))).settlement).toBeNull()
      expect(await visitRow(visitId)).toMatchObject({ ended_at: null })
      const rest = await bill(visitId)
      expect(rest.lines).toMatchObject([{ quantity: 3 }])
      expect((await pay(rest.id, rest.totalVnd)).settlement).toMatchObject({ visitId })
      expect(await visitRow(visitId)).toMatchObject({ end_reason: 'GUEST_LEFT' })
    })

    it('thu tiền, gửi món, xuất hoá đơn cùng lúc trên một lượt: không khoá chéo, không đóng khi còn nợ', async () => {
      const { cashier, sendOrder, order, bill, pay } = await sales()
      for (let round = 0; round < 5; round += 1) {
        const { visitId } = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
        await order(visitId, 1)
        const first = await bill(visitId)
        await order(visitId, 1)
        const key = randomUUID()
        const [, ordered, billed] = await Promise.all([
          pay(first.id, first.totalVnd), sendOrder(visitId, 1), cashier('post', '/bills', { visitId, idempotencyKey: key }, key),
        ])
        expect([ordered.status, billed.status]).toEqual([201, 201])
        expect(await visitRow(visitId)).toMatchObject({ ended_at: null })
        expect(codeOf(await close(visitId))).toBe('VISIT_UNPAID')
        const pending = (billed.body as { bill: { id: number; totalVnd: number } }).bill
        if (!(await pay(pending.id, pending.totalVnd)).settlement) {
          const rest = await bill(visitId)
          expect((await pay(rest.id, rest.totalVnd)).settlement).toMatchObject({ visitId })
        }
      }
    }, 60_000)

    it('Bar, thông báo, duyệt hủy, Phục vụ có tên nhóm Social; bàn thường là null', async () => {
      await enable()
      const { waiter, order, bill } = await sales()
      const { visitId: seated } = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId], guestName: 'Khach A1' })
      const expected = new Map<number, string | null>([
        [await addGroup({ guestName, phoneNumber, partySize: 4 }), guestName], [await addGroup(), 'Khách lẻ #2'], [seated, null],
      ])
      const labels = (list: { visitId: number; socialLabel: string | null }[]) => {
        expect(list).toHaveLength(3)
        expect(new Map(list.map((row) => [row.visitId, row.socialLabel]))).toEqual(expected)
        expect(JSON.stringify(list)).not.toMatch(/987654321|phone/i)
      }
      for (const visitId of expected.keys()) {
        await order(visitId, 2)
        const [line] = await rows<{ id: number; version: number }>(
          'SELECT o.id, l.version FROM sales_orders AS o JOIN sales_order_lines AS l ON l.order_id = o.id WHERE o.visit_id = ?', [visitId],
        )
        const key = randomUUID()
        const asked = await waiter('post', `/waiter/orders/${line!.id}/lines/1/cancellations`, {
          expectedLineVersion: Number(line!.version), quantity: 1, reason: 'khach doi', idempotencyKey: key,
        }, key)
        expect(asked.status, JSON.stringify(asked.body)).toBe(201)
      }
      labels((await getPreparationQueue(actor, 'BAR')).tickets)
      const pending = (await listCancellations(actor, { status: 'PENDING', limit: 50 })).entries
      labels(pending)
      for (const cancellation of pending) {
        await decideOrderLineCancellation(actor, {
          cancellationId: cancellation.cancellationId, decision: 'APPROVED', expectedVersion: cancellation.version, idempotencyKey: randomUUID(),
        })
      }
      labels(((await waiter('get', '/waiter/notifications')).body as { notifications: Parameters<typeof labels>[0] }).notifications)

      const advance = async (toStatus: 'ACCEPTED' | 'PREPARING' | 'READY' | 'COLLECTED') => {
        for (const ticket of (await getPreparationQueue(actor, 'BAR')).tickets) {
          const result = await transitionPreparationTicket(actor, {
            ticketId: ticket.ticketId, station: 'BAR', toStatus, expectedVersion: ticket.version, idempotencyKey: randomUUID(),
          })
          expect(result.ticket.socialLabel).toBe(expected.get(ticket.visitId))
        }
      }
      for (const status of ['ACCEPTED', 'PREPARING', 'READY'] as const) await advance(status)
      labels(((await waiter('get', '/preparation/ready-notifications')).body as { notifications: Parameters<typeof labels>[0] }).notifications)
      await advance('COLLECTED')
      labels((await getPreparationHistory(actor, 'BAR', { limit: 50 })).tickets)

      for (const [visitId, socialLabel] of expected) {
        for (const path of ['orders', 'items']) {
          expect((await waiter('get', `/waiter/visits/${visitId}/${path}`)).body, path).toMatchObject({ socialLabel })
        }
        expect((await waiter('get', `/waiter/visits/${visitId}/bill`)).body).toMatchObject({ bill: { socialLabel } })
        expect((await waiter('get', `/waiter/menu?visitId=${visitId}`)).body).toMatchObject({ visit: { socialLabel } })
        await bill(visitId)
      }
      // Tên chỉ được đọc ra, không nằm lại trong nhật ký, phiếu in hay thông báo.
      for (const table of ['operation_log', 'staff_notifications', 'preparation_ticket_events', 'preparation_print_outbox']) {
        expect(JSON.stringify(await rows(`SELECT * FROM ${table}`)), table).not.toContain(guestName)
      }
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
        startedAt: expect.any(String) as string, payment: 'NONE', billRequest: null,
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
      expect(await getShiftGuestMix(actor, businessDate)).toEqual({
        ...mix, local: 7, russian: 5, unclassified: 0,
        asianCountries: { chinese: 0, indian: 0, japanese: 0, korean: 0, other: 0, unsplit: 0 },
      })
      expect(JSON.stringify(await businessReport(actor, range))).toContain('"tableTurns":1')
      expect(await listTableTurns(actor, { ...range, page: 1, pageSize: 50, countedOnly: false })).toMatchObject({ total: 1, guestTotal: 3 })
      expect(await summarizeTableTurns(actor, { ...range, countedOnly: true, includeZeroScopes: true }))
        .toMatchObject({ scopeTotal: 2, physicalTableTotal: 2, guestTotal: 3 })
    })

    it('lịch sử khách vẫn có lượt Social', async () => {
      await enable()
      const visitId = await addGroup({ guestName, phoneNumber, partySize: 4 })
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
        'SOCIAL (4 nhóm, 11 khách)', '-Anh Nam 4p (Local 1, NNN Nga 3) 23h10', '-Chị An 2p 23h20', '-Khách lẻ: 5p (2 nhóm)', '_____\nBàn Out: 0',
      ].join('\n\n'))
      expect(shown).toContain('-A2 (sofa): Anh Sang Ban 7p')
      expect(shown.match(/Anh Sang Ban/g)).toHaveLength(1)
      expect(shown).toContain('Tổng bàn/ Tổng khách: 1/18')
      expect(shown).toContain('Tổng bàn Walk-in: 1')
      expect(shown).not.toContain('-SOCIAL:')
    })
  })
})
