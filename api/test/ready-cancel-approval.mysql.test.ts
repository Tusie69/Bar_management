/**
 * Q35 (25/12/2026) — hủy món đã làm xong phải có người duyệt, qua Express + MySQL thật.
 *
 * Cần `RUN_MYSQL_INTEGRATION=1`, `DB_NAME=*_test` và migration 0090.
 */
import type { RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { app } from '../src/app.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, loginAtPortal, otherVenueId, resetFixture, seedFixtureAccount,
  tableId,
} from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

interface Session { cookie: string; csrfToken: string }
interface Order { orderId: number; tickets: { ticketId: number; station: string }[] }

const GLASS = 380_000
const FRIES = 180_000
let keyCounter = 0
const idem = () => `q35-${String(++keyCounter).padStart(10, '0')}`

async function signIn(username: string, portal: Parameters<typeof loginAtPortal>[1]): Promise<Session> {
  const signed = await loginAtPortal(username, portal)
  expect(signed.status, `${username} phải đăng nhập được tại /${portal}`).toBe(200)
  return {
    cookie: (signed.headers['set-cookie'] as unknown as string[])[0]!,
    csrfToken: (signed.body as { csrfToken: string }).csrfToken,
  }
}

const send = (session: Session, method: 'post' | 'put', path: string, body: Record<string, unknown> = {}) =>
  request(app)[method](`/api/v1${path}`)
    .set('Origin', env.webOrigin).set('Cookie', session.cookie).set('X-CSRF-Token', session.csrfToken).send(body)
const read = (session: Session, path: string) => request(app).get(`/api/v1${path}`).set('Cookie', session.cookie)
const codeOf = (response: { body: unknown }) => (response.body as { error?: { code?: string } }).error?.code

async function rows(sql: string, values: (string | number)[] = []): Promise<RowDataPacket[]> {
  const [found] = await databasePool.execute<RowDataPacket[]>(sql, values)
  return found
}

mysqlDescribe('Q35 — duyệt hủy món đã làm xong', () => {
  let waiter: Session
  let bar: Session
  let cashier: Session
  let owner: Session
  let editor: Session
  let visitId: number
  let menu: { glass: [number, number]; fries: [number, number] }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await seedFixtureAccount(9961, 'q35_phucvu', 'WAITER')
    await seedFixtureAccount(9962, 'q35_bar', 'BAR')
    await seedFixtureAccount(9963, 'q35_thungan', 'CASHIER')
    await seedFixtureAccount(9964, 'q35_admin', 'ADMIN')
    await databasePool.execute("UPDATE membership_roles SET access_level = 'WRITE' WHERE membership_id = 9964")
    waiter = await signIn('q35_phucvu', 'waiter')
    bar = await signIn('q35_bar', 'preparation')
    cashier = await signIn('q35_thungan', 'cashier')
    owner = await signIn('integration_owner', 'admin')
    editor = await signIn('q35_admin', 'admin')
    visitId = (await createWalkIn(actor, { tableIds: [tableId], partySize: 4, businessDate })).visitId
    const item = async (category: string, code: string, station: 'BAR' | 'KITCHEN', unit: 'GLASS' | 'PORTION', price: number):
    Promise<[number, number]> => {
      const itemId = await insertMenuItem({
        venueId: actor.venueId, categoryId: await insertMenuCategory(actor.venueId, category), code, name: code,
        station, verifiedByUserId: actor.userId,
      })
      const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: unit, unit })
      return [variantId, await insertMenuPrice(actor.venueId, variantId, price)]
    }
    menu = {
      glass: await item('WHISKY', 'WHISKY_12', 'BAR', 'GLASS', GLASS),
      fries: await item('FOOD', 'FRIES', 'KITCHEN', 'PORTION', FRIES),
    }
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  async function switchOn(): Promise<void> {
    const saved = await send(owner, 'put', '/settings/order-cancellation', { readyNeedsApproval: true })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body).toMatchObject({ orderCancellation: { readyNeedsApproval: true } })
  }

  /** Đơn 3 ly (Bar) và 1 phần (Bếp); `ready` thì Bar đã làm xong phiếu của mình. */
  async function placeOrder(ready = true): Promise<Order> {
    const line = ([variantId, priceId]: [number, number], quantity: number) =>
      ({ variantId, priceId, priceVersion: 1, quantity })
    const placed = await send(waiter, 'post', '/waiter/orders', {
      visitId, idempotencyKey: idem(), lines: [line(menu.glass, 3), line(menu.fries, 1)],
    })
    expect(placed.status, JSON.stringify(placed.body)).toBe(201)
    const { order } = placed.body as { order: Order }
    if (ready) await finishBar(order)
    return order
  }

  async function finishBar(order: Order): Promise<void> {
    const ticketId = order.tickets.find((ticket) => ticket.station === 'BAR')!.ticketId
    let version = 1
    for (const toStatus of ['ACCEPTED', 'PREPARING', 'READY']) {
      const moved = await send(bar, 'post', `/preparation/bar/tickets/${ticketId}/transition`, {
        toStatus, expectedVersion: version, idempotencyKey: idem(),
      })
      expect(moved.status, JSON.stringify(moved.body)).toBe(200)
      version = (moved.body as { ticket: { version: number } }).ticket.version
    }
  }

  const cancel = (session: Session, orderId: number, quantity = 1, lineNo = 1, extra: Record<string, unknown> = {}) =>
    send(session, 'post', `/waiter/orders/${orderId}/lines/${lineNo}/cancellations`, {
      direct: true, expectedLineVersion: 1, quantity, reason: 'Khách đổi ý', acknowledgeWaste: true,
      idempotencyKey: idem(), ...extra,
    })
  const idOf = (response: { body: unknown }) =>
    (response.body as { cancellation: { cancellationId: number } }).cancellation.cancellationId
  const decide = (session: Session, id: number, path: 'approve' | 'reject', note?: string) =>
    send(session, 'post', `/orders/cancellations/${id}/${path}`, {
      expectedVersion: 1, idempotencyKey: idem(), ...(note ? { note } : {}),
    })
  const subtotal = async () =>
    ((await read(waiter, `/waiter/visits/${visitId}/bill`)).body as { bill: { subtotalVnd: number } }).bill.subtotalVnd

  it('mặc định tắt: Phục vụ hủy món đã làm xong có hiệu lực ngay như trước', async () => {
    const settings = await read(waiter, '/settings')
    expect(settings.body).toMatchObject({ orderCancellation: { readyNeedsApproval: false } })
    const order = await placeOrder()
    const result = await cancel(waiter, order.orderId)
    expect(result.body).toMatchObject({ cancellation: { status: 'APPROVED', policy: 'READY_WASTE' } })
    expect(await subtotal()).toBe(2 * GLASS + FRIES)
  })

  it('chỉ người có quyền cấu hình đổi được công tắc, có nhật ký và chỉ ăn với quán đó', async () => {
    for (const session of [waiter, cashier]) {
      expect((await send(session, 'put', '/settings/order-cancellation', { readyNeedsApproval: true })).status).toBe(403)
    }
    expect((await send(owner, 'put', '/settings/order-cancellation', { readyNeedsApproval: 'có' })).status).toBe(400)
    await switchOn()
    const saved = await rows("SELECT venue_id FROM venue_settings WHERE `key` = 'order_cancellation'")
    expect(saved.map((row) => Number(row.venue_id))).toEqual([actor.venueId])
    expect(actor.venueId).not.toBe(otherVenueId)
    const [log] = await rows("SELECT changes FROM operation_log WHERE action = 'VENUE_SETTINGS_UPDATED'")
    expect(JSON.stringify(log!.changes)).toContain('Huỷ món đã làm xong phải duyệt: Tắt → Bật')
  })

  it('bật: Phục vụ gửi yêu cầu, món vẫn tính tiền; Thu ngân không quyết được; Admin duyệt thì ghi hao', async () => {
    await switchOn()
    const order = await placeOrder()
    const asked = await cancel(waiter, order.orderId, 2)
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    expect(asked.body).toMatchObject({ cancellation: { status: 'PENDING', policy: 'READY_WASTE' } })
    expect(await subtotal()).toBe(3 * GLASS + FRIES)

    const id = idOf(asked)
    expect((await read(waiter, '/orders/cancellations')).status).toBe(403)
    expect((await decide(waiter, id, 'approve')).status).toBe(403)
    expect((await read(cashier, '/orders/cancellations')).body)
      .toMatchObject({ pendingCount: 1, decidableCount: 0, canDecideReadyWaste: false })
    for (const path of ['approve', 'reject'] as const) {
      expect(codeOf(await decide(cashier, id, path))).toBe('ORDER_CANCEL_READY_DENIED')
    }
    expect((await read(editor, '/orders/cancellations')).body)
      .toMatchObject({ pendingCount: 1, decidableCount: 1, canDecideReadyWaste: true, entries: [{ blockedReason: null }] })

    const approved = await decide(editor, id, 'approve', 'Pha nhầm')
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    expect(await subtotal()).toBe(GLASS + FRIES)
    const [saved] = await rows('SELECT * FROM sales_order_cancellations WHERE id = ?', [id])
    expect(saved).toMatchObject({
      status: 'APPROVED', policy: 'READY_WASTE', waste_quantity: 2, reason: 'Khách đổi ý', decision_note: 'Pha nhầm',
      requested_by_user_id: '9961', decided_by_user_id: '9964',
    })
    const inbox = await read(waiter, '/waiter/notifications')
    expect(inbox.body).toMatchObject({ notifications: [{ decision: 'APPROVED', quantity: 2, wasteQuantity: 2 }] })
  })

  it('từ chối giữ nguyên tiền, và xin lại được', async () => {
    await switchOn()
    const order = await placeOrder()
    expect((await decide(owner, idOf(await cancel(waiter, order.orderId)), 'reject')).status).toBe(200)
    expect(await subtotal()).toBe(3 * GLASS + FRIES)
    expect((await cancel(waiter, order.orderId)).status).toBe(201)
  })

  it('món chưa làm xong hủy thẳng; người duyệt tự hủy món đã làm xong thì xong ngay', async () => {
    await switchOn()
    const fresh = await placeOrder(false)
    expect((await cancel(waiter, fresh.orderId)).body).toMatchObject({ cancellation: { status: 'APPROVED' } })
    const done = await placeOrder()
    expect((await cancel(editor, done.orderId)).body).toMatchObject({ cancellation: { status: 'APPROVED' } })
    expect((await cancel(bar, (await placeOrder()).orderId)).body).toMatchObject({ cancellation: { status: 'PENDING' } })
  })

  it('tích thêm quyền cho một người thì người đó duyệt được', async () => {
    await switchOn()
    const id = idOf(await cancel(waiter, (await placeOrder()).orderId))
    const [membership] = await rows('SELECT version FROM memberships WHERE id = 9963')
    const [user] = await rows('SELECT version FROM users WHERE id = 9963')
    const granted = await send(owner, 'post', '/accounts/9963/permissions', {
      version: Number(user?.version ?? membership?.version), permissions: { 'order.cancel.ready': true },
    })
    expect(granted.status, JSON.stringify(granted.body)).toBe(200)
    const again = await signIn('q35_thungan', 'cashier')
    expect((await decide(again, id, 'approve')).status).toBe(200)
  })

  it('hai người duyệt cùng lúc chỉ có một quyết định, chỉ trừ một lần', async () => {
    await switchOn()
    const order = await placeOrder()
    const id = idOf(await cancel(waiter, order.orderId))
    const results = await Promise.all([decide(owner, id, 'approve'), decide(editor, id, 'approve')])
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    expect(codeOf(results.find((result) => result.status === 409)!)).toBe('ORDER_CANCELLATION_ALREADY_DECIDED')
    const [line] = await rows('SELECT cancelled_quantity FROM sales_order_lines WHERE order_id = ? AND line_no = 1', [order.orderId])
    expect(line!.cancelled_quantity).toBe(1)
  })

  it('món làm xong trong lúc yêu cầu nằm chờ thì quyền được kiểm lại lúc duyệt', async () => {
    await switchOn()
    const order = await placeOrder(false)
    const asked = await cancel(waiter, order.orderId, 1, 1, { direct: false })
    expect(asked.body).toMatchObject({ cancellation: { status: 'PENDING', policy: 'STANDARD' } })
    await finishBar(order)
    expect(codeOf(await decide(cashier, idOf(asked), 'approve'))).toBe('ORDER_CANCEL_READY_DENIED')
    expect((await decide(owner, idOf(asked), 'approve')).status).toBe(200)
    const [saved] = await rows('SELECT waste_quantity FROM sales_order_cancellations WHERE id = ?', [idOf(asked)])
    expect(saved!.waste_quantity).toBe(1)
  })

  it('hủy cả đơn: phần chưa làm hủy ngay, phần đã làm xong chờ duyệt một lần', async () => {
    await switchOn()
    const order = await placeOrder()
    const body = { direct: true, acknowledgeWaste: true, reason: 'Khách về', idempotencyKey: idem() }
    const asked = await send(waiter, 'post', `/waiter/orders/${order.orderId}/cancellations`, body)
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    expect(asked.body).toMatchObject({ cancellation: { lineCount: 2, totalQuantity: 4, wasteQuantity: 3, pendingQuantity: 3 } })
    // Bấm lại cùng mã không tạo thêm yêu cầu.
    expect((await send(waiter, 'post', `/waiter/orders/${order.orderId}/cancellations`, body)).body).toEqual(asked.body)
    expect(await subtotal()).toBe(3 * GLASS)

    const queue = (await read(owner, '/orders/cancellations')).body as { entries: { groupId: number }[] }
    expect(queue.entries).toHaveLength(1)
    const path = `/orders/cancellations/groups/${queue.entries[0]!.groupId}`
    expect(codeOf(await send(cashier, 'post', `${path}/approve`, { idempotencyKey: idem() }))).toBe('ORDER_CANCEL_READY_DENIED')
    expect((await send(owner, 'post', `${path}/approve`, { idempotencyKey: idem() })).status).toBe(200)
    expect((await rows('SELECT total_amount_vnd - cancelled_amount_vnd AS net FROM sales_orders WHERE id = ?', [order.orderId]))[0]!.net)
      .toBeOneOf([0, '0'])
  })

  it('còn yêu cầu chờ thì chưa xuất bill; bill xuất trước đó thu tiền rồi thì chỉ còn từ chối được', async () => {
    await switchOn()
    const order = await placeOrder()
    const preview = await read(cashier, `/bills/preview?visitId=${visitId}`)
    const { totalVnd } = (preview.body as { preview: { totalVnd: number } }).preview
    const issued = await send(cashier, 'post', '/bills', { visitId, expectedTotalVnd: totalVnd, idempotencyKey: idem() })
    expect(issued.status, JSON.stringify(issued.body)).toBe(201)
    const bill = (issued.body as { bill: { id: number } }).bill

    const id = idOf(await cancel(waiter, order.orderId))
    const paid = await send(cashier, 'post', `/bills/${bill.id}/payments`, {
      method: 'CASH', tenderedAmountVnd: 5_000_000, idempotencyKey: idem(),
    })
    expect(paid.status, JSON.stringify(paid.body)).toBeLessThan(300)
    expect((await read(owner, '/orders/cancellations')).body).toMatchObject({ entries: [{ blockedReason: 'PAID' }] })
    expect((await decide(owner, id, 'approve')).status).toBe(409)
    expect((await decide(owner, id, 'reject')).status).toBe(200)
    const [line] = await rows('SELECT cancelled_quantity FROM sales_order_lines WHERE order_id = ? AND line_no = 1', [order.orderId])
    expect(line!.cancelled_quantity).toBe(0)
  })

  it('duyệt và xuất bill cùng lúc không treo nhau và không thu tiền món đã hủy', async () => {
    await switchOn()
    const order = await placeOrder()
    const id = idOf(await cancel(waiter, order.orderId))
    const [approved, issued] = await Promise.all([
      decide(owner, id, 'approve'),
      send(cashier, 'post', '/bills', { visitId, expectedTotalVnd: 1_452_000, idempotencyKey: idem() }),
    ])
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    expect(issued.status).toBe(409)
  })
})
