/**
 * Q27 (25/12/2026) — ngày sự kiện phải gọi rượu chai, qua Express + MySQL thật.
 *
 * Cần `RUN_MYSQL_INTEGRATION=1`, `DB_NAME=*_test` và migration 0091.
 */
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { app } from '../src/app.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { getBusinessDate } from '../src/modules/bookings/business-date.js'
import { mergeVisitTables } from '../src/modules/visits/visit.repository.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import {
  actor, clearFixture, initializeFixture, loginAtPortal, otherVenueId, resetFixture, seedFixtureAccount, tableId,
} from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

interface Session { cookie: string; csrfToken: string }
interface EventView { id: number; version: number; businessDate: string }

const secondTableId = 9972
const thirdTableId = 9973

let keyCounter = 0
const idem = () => `q27-${String(++keyCounter).padStart(10, '0')}`

async function signIn(username: string, portal: Parameters<typeof loginAtPortal>[1]): Promise<Session> {
  const signed = await loginAtPortal(username, portal)
  expect(signed.status, `${username} phải đăng nhập được tại /${portal}`).toBe(200)
  return {
    cookie: (signed.headers['set-cookie'] as unknown as string[])[0]!,
    csrfToken: (signed.body as { csrfToken: string }).csrfToken,
  }
}

const send = (session: Session, method: 'post' | 'put' | 'delete', path: string, body: Record<string, unknown> = {}) =>
  request(app)[method](`/api/v1${path}`)
    .set('Origin', env.webOrigin).set('Cookie', session.cookie).set('X-CSRF-Token', session.csrfToken).send(body)
const read = (session: Session, path: string) => request(app).get(`/api/v1${path}`).set('Cookie', session.cookie)
const codeOf = (response: { body: unknown }) => (response.body as { error?: { code?: string } }).error?.code

mysqlDescribe('Q27 — ngày sự kiện phải gọi rượu chai', () => {
  const today = getBusinessDate(new Date())
  let owner: Session
  let waiter: Session
  let visitId: number
  let menu: Record<'glass' | 'bottle' | 'beer', { variantId: number; priceId: number }>

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await seedFixtureAccount(9971, 'q27_phucvu', 'WAITER')
    owner = await signIn('integration_owner', 'admin')
    waiter = await signIn('q27_phucvu', 'waiter')
    visitId = (await createWalkIn(actor, { tableIds: [tableId], partySize: 4, businessDate: today })).visitId
    const spirits = await insertMenuCategory(actor.venueId, 'SPIRITS')
    const whisky = await insertMenuCategory(actor.venueId, 'WHISKY')
    await databasePool.execute('UPDATE menu_categories SET parent_id = ? WHERE id = ?', [spirits, whisky])
    const beer = await insertMenuCategory(actor.venueId, 'BEER')
    const item = async (categoryId: number, code: string, unit: 'GLASS' | 'BOTTLE') => {
      const itemId = await insertMenuItem({
        venueId: actor.venueId, categoryId, code, name: code, station: 'BAR', verifiedByUserId: actor.userId,
      })
      const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: unit, unit })
      return { variantId, priceId: await insertMenuPrice(actor.venueId, variantId, 1_000_000) }
    }
    menu = {
      glass: await item(whisky, 'WHISKY_GLASS', 'GLASS'),
      bottle: await item(whisky, 'WHISKY_BOTTLE', 'BOTTLE'),
      beer: await item(beer, 'BEER_BOTTLE', 'BOTTLE'),
    }
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  const declare = (session: Session, extra: Record<string, unknown> = {}) =>
    send(session, 'post', '/bottle-events', {
      businessDate: today, name: 'Đêm nhạc', minBottles: 1, categoryCodes: ['SPIRITS'], ...extra,
    })
  async function order(item: keyof typeof menu, quantity = 1): Promise<number> {
    const placed = await send(waiter, 'post', '/waiter/orders', {
      visitId, idempotencyKey: idem(), lines: [{ ...menu[item], priceVersion: 1, quantity }],
    })
    expect(placed.status, JSON.stringify(placed.body)).toBe(201)
    return (placed.body as { order: { orderId: number } }).order.orderId
  }
  const bill = () => read(waiter, `/waiter/visits/${visitId}/bill`)
  const waive = (body: Record<string, unknown>) =>
    send(waiter, 'post', `/bottle-events/visits/${visitId}/waivers`, { idempotencyKey: idem(), ...body })

  it('không khai ngày nào thì mọi thứ như cũ', async () => {
    await order('glass')
    expect((await bill()).status).toBe(200)
    expect((await read(waiter, '/bottle-events/visits')).body).toEqual({ visits: [] })
    expect(codeOf(await waive({ reason: 'thử' }))).toBe('BOTTLE_MINIMUM_MET')
  })

  it('chỉ đếm món đơn vị chai thuộc nhóm đã chọn, kể cả nhóm con, trừ phần đã huỷ', async () => {
    expect((await declare(owner, { minBottles: 2 })).status).toBe(200)
    await order('glass', 5)
    await order('beer', 3)
    const status = async () => ((await read(waiter, '/bottle-events/visits')).body as { visits: unknown[] }).visits
    expect(await status()).toEqual([{
      visitId, eventName: 'Đêm nhạc', requiredBottles: 2, orderedBottles: 0, short: true, waived: false,
    }])
    const orderId = await order('bottle', 2)
    expect(await status()).toMatchObject([{ orderedBottles: 2, short: false }])
    expect((await bill()).status).toBe(200)
    expect((await send(waiter, 'post', `/waiter/orders/${orderId}/lines/1/cancellations`, {
      direct: true, expectedLineVersion: 1, quantity: 1, reason: 'Khách đổi ý', idempotencyKey: idem(),
    })).status).toBe(201)
    expect(await status()).toMatchObject([{ orderedBottles: 1, short: true }])
    expect(codeOf(await bill())).toBe('BOTTLE_MINIMUM_NOT_MET')
  })

  it('chưa đủ chai thì phải ghi lý do mới xem được tạm tính; bill không thêm tiền', async () => {
    await declare(owner)
    expect(codeOf(await waive({ reason: 'chưa gọi gì' }))).toBe('VISIT_WITHOUT_ORDERS')
    await order('glass')
    const blocked = await bill()
    expect(blocked.status).toBe(409)
    expect(blocked.body).toMatchObject({ error: { details: { requiredBottles: 1, orderedBottles: 0 } } })
    expect(codeOf(await waive({ reason: '   ' }))).toBe('BOTTLE_WAIVER_REASON_REQUIRED')
    const body = { reason: 'Khách quen của quán', idempotencyKey: idem() }
    expect((await waive(body)).status).toBe(201)
    expect((await waive(body)).status).toBe(201)
    expect((await bill()).body).toMatchObject({ bill: { subtotalVnd: 1_000_000, lines: [{ quantity: 1 }] } })
    const saved = await read(owner, '/bottle-events/waivers')
    expect(saved.body).toMatchObject({ waivers: [{ visitId, reason: 'Khách quen của quán', createdBy: 'q27_phucvu' }] })
    expect((saved.body as { waivers: unknown[] }).waivers).toHaveLength(1)
    expect((await read(waiter, '/bottle-events/waivers')).status).toBe(403)
    const audit = await read(owner, '/operations/audit')
    expect(JSON.stringify(audit.body)).toContain('Cho qua số chai tối thiểu')
    expect(JSON.stringify(audit.body)).not.toContain('Khách quen của quán')
  })

  it('Admin nâng mức sau khi đã ghi lý do thì phải ghi lại', async () => {
    const event = ((await declare(owner)).body as { events: EventView[] }).events[0]!
    await order('glass')
    await waive({ reason: 'Khách quen' })
    const changed = await send(owner, 'put', `/bottle-events/${event.id}`, {
      version: event.version, businessDate: today, name: 'Đêm nhạc', minBottles: 2, categoryCodes: ['SPIRITS'],
    })
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)
    expect(codeOf(await bill())).toBe('BOTTLE_MINIMUM_NOT_MET')
    // Bản cũ trên máy khác không đè được.
    expect((await send(owner, 'delete', `/bottle-events/${event.id}?version=1`)).status).toBe(409)
    expect((await send(owner, 'delete', `/bottle-events/${event.id}?version=2`)).body).toEqual({ events: [] })
    expect((await bill()).status).toBe(200)
  })

  it('kiểm quyền, quán, ngày và nhóm món', async () => {
    expect((await declare(waiter)).status).toBe(403)
    expect(codeOf(await declare(owner, { businessDate: '2020-01-01' }))).toBe('BOTTLE_EVENT_PAST')
    expect(codeOf(await declare(owner, { categoryCodes: ['KHONG_CO'] }))).toBe('MENU_CATEGORY_NOT_FOUND')
    for (const wrong of [{ minBottles: 0 }, { minBottles: 1.5 }, { name: ' ' }, { categoryCodes: [] }, { venueId: 1 }]) {
      expect((await declare(owner, wrong)).status, JSON.stringify(wrong)).toBe(400)
    }
    expect((await declare(owner)).status).toBe(200)
    expect(codeOf(await declare(owner))).toBe('BOTTLE_EVENT_DATE_TAKEN')
    // Sự kiện của quán khác không ảnh hưởng quán này.
    await databasePool.execute('UPDATE bottle_events SET venue_id = ?', [otherVenueId])
    expect((await read(waiter, '/bottle-events')).body).toEqual({ events: [] })
    await order('glass')
    expect((await bill()).status).toBe(200)
  })

  it('theo ngày của ca trên lượt khách, và bàn ghép tính chung một lượt', async () => {
    await declare(owner)
    await order('bottle')
    await databasePool.execute(
      `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES (?, ?, ?, ?, 'M5', 'M5', 'TABLE', 4, 60, 60), (?, ?, ?, ?, 'M6', 'M6', 'TABLE', 4, 60, 80)`,
      [secondTableId, actor.organizationId, actor.venueId, tableId, thirdTableId, actor.organizationId, actor.venueId, tableId],
    )
    // Ghép thêm bàn M5 vào lượt: vẫn là một mức cho cả lượt, không nhân theo số bàn.
    await mergeVisitTables({ ...actor }, { visitId, expectedVersion: 1, tableIds: [tableId, secondTableId] })
    const second = await createWalkIn(actor, { tableIds: [thirdTableId], partySize: 2, businessDate: today })
    const statuses = async () => (await read(waiter, '/bottle-events/visits')).body as { visits: { visitId: number; short: boolean }[] }
    expect((await statuses()).visits).toMatchObject([{ visitId, short: false }, { visitId: second.visitId, short: true }])
    // Khách đứng ở Social không thuộc luật này; có bàn thật thì có.
    await databasePool.execute('UPDATE visits SET social_no = 1 WHERE id = ?', [second.visitId])
    await databasePool.execute('UPDATE table_allocations SET shared_table = 1 WHERE visit_id = ?', [second.visitId])
    expect((await statuses()).visits).toMatchObject([{ visitId }])
    await databasePool.execute('UPDATE table_allocations SET shared_table = 0 WHERE visit_id = ?', [second.visitId])
    expect((await statuses()).visits).toHaveLength(2)
    // Bàn đã trả tiền thì không nhắc gọi thêm chai nữa.
    await databasePool.execute('UPDATE visits SET paid_marked_at = UTC_TIMESTAMP(3), paid_marked_by_user_id = ? WHERE id = ?', [actor.userId, second.visitId])
    expect((await statuses()).visits).toMatchObject([{ visitId }])
    await databasePool.execute('UPDATE visits SET paid_marked_at = NULL, paid_marked_by_user_id = NULL WHERE id = ?', [second.visitId])
    // Lượt mở từ ca hôm trước không dính sự kiện hôm nay.
    await databasePool.execute('UPDATE visits SET business_date = business_date - INTERVAL 1 DAY WHERE id = ?', [second.visitId])
    expect((await statuses()).visits).toMatchObject([{ visitId, short: false }])
  })
})
