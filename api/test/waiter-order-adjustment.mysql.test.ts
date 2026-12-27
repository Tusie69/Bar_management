/**
 * Module Phục vụ 5 — theo dõi và điều chỉnh đơn đã gửi, qua Express + MySQL thật.
 *
 * Mọi khẳng định ở đây đi qua HTTP: đơn được tạo bằng endpoint của Module 3,
 * phiếu được quầy nhận bằng endpoint của Module 4, rồi mới tới sửa số lượng và
 * hủy món. Mock những bước đó sẽ kiểm một thế giới trong đó Bar không bao giờ
 * bấm nhận phiếu — đúng cái thế giới mà module này tồn tại để xử lý.
 *
 * Cần `RUN_MYSQL_INTEGRATION=1`, `DB_NAME=*_test` và migration 0040.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { app } from '../src/app.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { mergeVisitTables } from '../src/modules/visits/visit.repository.js'
import type { WaiterOrderDetail, WaiterOrderListView } from '../src/modules/orders/order.model.js'
import type { CancellationQueueView } from '../src/modules/orders/order-adjustment.repository.js'
import type { PreparationQueueSnapshot, PreparationTicketView as PreparationQueueTicket }
  from '../src/modules/preparation/preparation.model.js'
import {
  actor,
  businessDate,
  clearFixture,
  initializeFixture,
  loginAtPortal,
  otherVenueId,
  resetFixture,
  seedFixtureAccount,
  tableId,
} from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const waiterUserId = 9931
const cashierUserId = 9932
const barUserId = 9933
const kitchenUserId = 9935
const secondTableId = 9934

interface Session {
  cookie: string
  csrfToken: string
}

let keyCounter = 0
const idem = () => `m5-${String(++keyCounter).padStart(10, '0')}`

async function signIn(username: string, portal: 'waiter' | 'cashier' | 'admin' | 'preparation' | 'receptionist'):
Promise<Session> {
  const signed = await loginAtPortal(username, portal)
  expect(signed.status, `${username} phải đăng nhập được tại /${portal}`).toBe(200)
  const cookies = signed.headers['set-cookie'] as unknown as string[]
  return { cookie: cookies[0]!, csrfToken: (signed.body as { csrfToken: string }).csrfToken }
}

function send(session: Session, method: 'post' | 'patch', path: string, body: Record<string, unknown> = {}) {
  return request(app)[method](path)
    .set('Origin', env.webOrigin)
    .set('Cookie', session.cookie)
    .set('X-CSRF-Token', session.csrfToken)
    .send(body)
}

function read(session: Session, path: string) {
  return request(app).get(path).set('Cookie', session.cookie)
}

interface Seeded {
  visitId: number
  glassVariantId: number
  glassPriceId: number
  foodVariantId: number
  foodPriceId: number
}

async function seedCatalog(): Promise<Seeded> {
  await databasePool.execute(
    `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES (?, ?, ?, ?, 'M5', 'M5', 'TABLE', 4, 60, 60)`,
    [secondTableId, actor.organizationId, actor.venueId, tableId],
  )
  const visit = await createWalkIn(actor, { tableIds: [tableId], partySize: 4, businessDate })
  const barCategory = await insertMenuCategory(actor.venueId, 'WHISKY')
  const whisky = await insertMenuItem({
    venueId: actor.venueId, categoryId: barCategory, code: 'MACALLAN_12', name: 'MACALLAN 12',
    station: 'BAR', verifiedByUserId: actor.userId,
  })
  const glassVariantId = await insertMenuVariant({
    venueId: actor.venueId, itemId: whisky, code: 'GLASS', unit: 'GLASS',
  })
  const glassPriceId = await insertMenuPrice(actor.venueId, glassVariantId, 380_000)

  const foodCategory = await insertMenuCategory(actor.venueId, 'FOOD')
  const fries = await insertMenuItem({
    venueId: actor.venueId, categoryId: foodCategory, code: 'TRUFFLE_FRIES', name: 'TRUFFLE FRIES',
    station: 'KITCHEN', verifiedByUserId: actor.userId,
  })
  const foodVariantId = await insertMenuVariant({
    venueId: actor.venueId, itemId: fries, code: 'PORTION', unit: 'PORTION',
  })
  const foodPriceId = await insertMenuPrice(actor.venueId, foodVariantId, 180_000)
  return { visitId: visit.visitId, glassVariantId, glassPriceId, foodVariantId, foodPriceId }
}

/** Một đơn hai dòng: 3 ly cho Bar, 1 phần cho Bếp. */
async function createOrder(waiter: Session, seeded: Seeded, glassQuantity = 3): Promise<WaiterOrderDetail> {
  const response = await send(waiter, 'post', '/api/v1/waiter/orders', {
    visitId: seeded.visitId,
    idempotencyKey: idem(),
    lines: [
      { variantId: seeded.glassVariantId, priceId: seeded.glassPriceId, priceVersion: 1, quantity: glassQuantity },
      { variantId: seeded.foodVariantId, priceId: seeded.foodPriceId, priceVersion: 1, quantity: 1 },
    ],
  })
  expect(response.status, JSON.stringify(response.body)).toBe(201)
  return (response.body as { order: WaiterOrderDetail }).order
}

function barTicket(order: WaiterOrderDetail) {
  const ticket = order.tickets.find((candidate) => candidate.station === 'BAR')
  expect(ticket, 'đơn phải có phiếu Bar').toBeDefined()
  return ticket!
}

async function advanceBarTicket(
  bar: Session,
  ticketId: number,
  toStatus: 'ACCEPTED' | 'PREPARING' | 'READY',
  expectedVersion: number,
): Promise<number> {
  const response = await send(bar, 'post', `/api/v1/preparation/bar/tickets/${ticketId}/transition`, {
    toStatus,
    expectedVersion,
    idempotencyKey: idem(),
  })
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  return (response.body as { ticket: { version: number } }).ticket.version
}

async function lineRow(orderId: number, lineNo: number) {
  const [rows] = await databasePool.execute<(RowDataPacket & {
    quantity: number
    cancelled_quantity: number
    net_quantity: number
    version: number
  })[]>(
    'SELECT quantity, cancelled_quantity, net_quantity, version FROM sales_order_lines WHERE order_id = ? AND line_no = ?',
    [orderId, lineNo],
  )
  return rows[0]!
}

async function orderRow(orderId: number) {
  const [rows] = await databasePool.execute<(RowDataPacket & {
    item_count: number
    cancelled_item_count: number
    total_amount_vnd: string | number
    cancelled_amount_vnd: string | number
  })[]>(
    'SELECT item_count, cancelled_item_count, total_amount_vnd, cancelled_amount_vnd FROM sales_orders WHERE id = ?',
    [orderId],
  )
  return rows[0]!
}

async function ticketRow(ticketId: number) {
  const [rows] = await databasePool.execute<(RowDataPacket & {
    status: string
    item_count: number
    cancelled_item_count: number
    version: number
  })[]>(
    'SELECT status, item_count, cancelled_item_count, version FROM preparation_tickets WHERE id = ?',
    [ticketId],
  )
  return rows[0]!
}

async function auditRows(action: string) {
  const [rows] = await databasePool.execute<(RowDataPacket & {
    actor_user_id: number
    entity_id: number
    changes: unknown
  })[]>(
    'SELECT actor_user_id, entity_id, changes FROM operation_log WHERE action = ? ORDER BY id',
    [action],
  )
  return rows
}

async function requestCancellation(
  session: Session,
  order: WaiterOrderDetail,
  input: { lineNo?: number; quantity?: number; reason?: string; acknowledgeWaste?: boolean } = {},
) {
  const lineNo = input.lineNo ?? 1
  const line = order.lines.find((candidate) => candidate.lineNo === lineNo)!
  return send(session, 'post', `/api/v1/waiter/orders/${order.orderId}/lines/${lineNo}/cancellations`, {
    expectedLineVersion: line.lineVersion,
    quantity: input.quantity ?? 1,
    ...(input.reason === undefined ? { reason: 'Khách đổi ý' } : { reason: input.reason }),
    ...(input.acknowledgeWaste === undefined ? {} : { acknowledgeWaste: input.acknowledgeWaste }),
    idempotencyKey: idem(),
  })
}

/** Quyết định một yêu cầu hủy. Trả về thân phản hồi để test đọc tiếp. */
async function decide(
  cashier: Session,
  cancellationId: number,
  decision: 'approve' | 'reject',
  expectedVersion = 1,
  note?: string,
) {
  const response = await send(cashier, 'post', `/api/v1/orders/cancellations/${cancellationId}/${decision}`, {
    expectedVersion,
    ...(note === undefined ? {} : { note }),
    idempotencyKey: idem(),
  })
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  return response.body as { cancellationId: number; status: string; version: number; order: WaiterOrderDetail }
}

/** Mã yêu cầu hủy vừa được gửi. */
function cancellationIdOf(response: { body: unknown }): number {
  return (response.body as { cancellation: { cancellationId: number } }).cancellation.cancellationId
}

/** Phiếu của một quầy, đọc qua đúng endpoint mà màn hàng đợi gọi. */
async function queueTicket(session: Session, station: 'BAR' | 'KITCHEN', ticketId: number) {
  const response = await read(session, `/api/v1/preparation/${station}/tickets`)
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  const snapshot = response.body as unknown as PreparationQueueSnapshot
  return {
    snapshot,
    ticket: snapshot.tickets.find((candidate) => candidate.ticketId === ticketId),
  }
}

async function historyTicket(session: Session, station: 'BAR' | 'KITCHEN', ticketId: number) {
  const response = await read(session, `/api/v1/preparation/${station}/history`)
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  const body = response.body as unknown as { tickets: PreparationQueueTicket[] }
  return body.tickets.find((candidate) => candidate.ticketId === ticketId)
}

mysqlDescribe('Module Phục vụ 5 — theo dõi và điều chỉnh đơn', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await seedFixtureAccount(waiterUserId, 'module5_phucvu', 'WAITER')
    await seedFixtureAccount(cashierUserId, 'module5_thungan', 'CASHIER')
    await seedFixtureAccount(barUserId, 'module5_bar', 'BAR')
    // L2: hàng đợi Bếp phải được kiểm riêng — hai quầy đọc hai phiếu khác nhau
    // của cùng một đơn, và lỗi trừ số lượng có thể chỉ xuất hiện ở một bên.
    await seedFixtureAccount(kitchenUserId, 'module5_bep', 'KITCHEN')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  describe('Q19 — hủy trực tiếp', () => {
    const cancel = (session: Session, orderId: number, lineNo = 1, key = idem(), acknowledgeWaste = false) =>
      send(session, 'post', `/api/v1/waiter/orders/${orderId}/lines/${lineNo}/cancellations`, {
        direct: true, expectedLineVersion: 1, quantity: 1, reason: 'Khách đổi ý', acknowledgeWaste, idempotencyKey: key,
      })

    it('hai máy hủy đồng thời cùng phiên bản chỉ trừ một lần', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const responses = await Promise.all([cancel(waiter, order.orderId), cancel(bar, order.orderId)])
      expect(responses.map((r) => r.status).sort()).toEqual([201, 409])
      expect(await lineRow(order.orderId, 1)).toMatchObject({ net_quantity: 2, cancelled_quantity: 1, version: 2 })
      expect((await ticketRow(barTicket(order).ticketId)).cancelled_item_count).toBe(1)
      expect((await orderRow(order.orderId)).cancelled_item_count).toBe(1)
    })

    it('Bếp không được hủy cả đơn, yêu cầu cũ đang chờ chặn hủy toàn đơn', async () => {
      const waiter = await signIn('module5_phucvu', 'waiter')
      const kitchen = await signIn('module5_bep', 'preparation')
      const order = await createOrder(waiter, await seedCatalog())
      const cancelAll = (session: Session) => send(session, 'post', `/api/v1/waiter/orders/${order.orderId}/cancellations`, {
        direct: true, reason: 'Khách đổi ý', idempotencyKey: idem(),
      })
      expect((await cancelAll(kitchen)).status).toBe(403)
      await requestCancellation(waiter, order)
      expect((await cancelAll(waiter)).status).toBe(409)
      expect((await orderRow(order.orderId)).cancelled_item_count).toBe(0)
      expect((await lineRow(order.orderId, 2)).net_quantity).toBe(1)
    })

    it('ba lượt gọi, hai trạm, hủy lặp chỉ trừ một lần trên phiếu và tạm tính', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const kitchen = await signIn('module5_bep', 'preparation')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const second = await createOrder(waiter, seeded)
      const third = await createOrder(waiter, seeded)
      expect((await cancel(kitchen, order.orderId)).status).toBe(403)
      const key = idem()
      const first = await cancel(waiter, order.orderId, 1, key)
      expect(first.body).toMatchObject({ cancellation: { status: 'APPROVED', version: 2 } })
      expect((await cancel(waiter, order.orderId, 1, key)).body).toEqual(first.body)
      expect((await cancel(bar, second.orderId)).status).toBe(201)
      expect((await cancel(kitchen, third.orderId, 2)).status).toBe(201)
      const { ticket } = await queueTicket(bar, 'BAR', barTicket(order).ticketId)
      expect(ticket?.lines).toMatchObject([{ quantity: 2, lineVersion: 2, pendingCancellation: null }])
      const preview = await read(waiter, `/api/v1/waiter/visits/${seeded.visitId}/bill`)
      expect(preview.body).toMatchObject({ bill: {
        orderCount: 3, subtotalVnd: 7 * 380_000 + 2 * 180_000, lines: [{ quantity: 7 }, { quantity: 2 }],
      } })
    })

    it('hủy cả đơn đã làm cần xác nhận ghi hao và không chờ duyệt', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const ticket = barTicket(order)
      let version = 1
      for (const status of ['ACCEPTED', 'PREPARING', 'READY'] as const) {
        version = await advanceBarTicket(bar, ticket.ticketId, status, version)
      }
      expect((await cancel(waiter, order.orderId)).status).toBe(409)
      const result = await send(waiter, 'post', `/api/v1/waiter/orders/${order.orderId}/cancellations`, {
        direct: true, acknowledgeWaste: true, reason: 'Đổi món', idempotencyKey: idem(),
      })
      expect(result.status, JSON.stringify(result.body)).toBe(201)
      expect(result.body).toMatchObject({ cancellation: { lineCount: 2, wasteQuantity: 3 } })
      expect((await orderRow(order.orderId)).cancelled_item_count).toBe(4)
    })

    it('chủ quán và Admin Edit hủy trực tiếp, Admin chỉ đọc bị chặn', async () => {
      await seedFixtureAccount(9941, 'module5_edit', 'ADMIN')
      await seedFixtureAccount(9942, 'module5_view', 'ADMIN')
      await databasePool.execute("UPDATE membership_roles SET access_level = 'WRITE' WHERE membership_id = 9941")
      await databasePool.execute("UPDATE membership_roles SET access_level = 'READ_ONLY' WHERE membership_id = 9942")
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, await seedCatalog())
      const viewer = await signIn('module5_view', 'admin')
      const editor = await signIn('module5_edit', 'admin')
      const owner = await signIn('integration_owner', 'admin')
      expect((await cancel(viewer, order.orderId)).status).toBe(403)
      expect((await cancel(editor, order.orderId)).status).toBe(201)
      expect((await cancel(owner, order.orderId, 2)).status).toBe(201)
      expect((await orderRow(order.orderId)).cancelled_item_count).toBe(2)
    })

    it('Q23 — hai nhóm Social, gọi thêm khi chưa thu, mỗi nhóm giữ phiếu và tiền riêng', async () => {
      const catalog = await seedCatalog()
      const reception = await signIn('integration_reception', 'receptionist')
      const waiter = await signIn('module5_phucvu', 'waiter')
      const create = async (guestName: string) => {
        const result = await request(app).post('/api/v1/social/groups').set('Origin', env.webOrigin)
          .set('Cookie', reception.cookie).set('X-CSRF-Token', reception.csrfToken)
          .set('Idempotency-Key', idem()).send({
            guestName, partySize: 2, guestMix: { local: 2, russian: 0, european: 0, asian: 0, foreignUnknown: 0 },
          })
        expect(result.status, JSON.stringify(result.body)).toBe(201)
        return (result.body as { visitId: number }).visitId
      }
      await databasePool.execute("UPDATE venues SET code = 'MID9' WHERE id = ?", [actor.venueId])
      const enabled = await request(app).put('/api/v1/settings/social').set('Origin', env.webOrigin)
        .set('Cookie', reception.cookie).set('X-CSRF-Token', reception.csrfToken)
        .set('Idempotency-Key', idem()).send({ enabled: true })
      expect(enabled.status, JSON.stringify(enabled.body)).toBe(200)
      const one = await create('Nhóm Một')
      const two = await create('Nhóm Hai')
      for (const visitId of [one, two, one]) {
        const order = await createOrder(waiter, { ...catalog, visitId })
        expect(order.tickets.map((ticket) => ticket.station).sort()).toEqual(['BAR', 'KITCHEN'])
      }
      const bar = await signIn('module5_bar', 'preparation')
      const kitchen = await signIn('module5_bep', 'preparation')
      for (const station of ['BAR', 'KITCHEN'] as const) {
        const { snapshot } = await queueTicket(station === 'BAR' ? bar : kitchen, station, 0)
        expect(snapshot.tickets.filter((ticket) => ticket.visitId === one)).toHaveLength(2)
        expect(snapshot.tickets.filter((ticket) => ticket.visitId === two)).toHaveLength(1)
      }
      for (const [visitId, count] of [[one, 2], [two, 1]] as const) {
        const bill = await read(waiter, `/api/v1/waiter/visits/${visitId}/bill`)
        expect(bill.body).toMatchObject({ bill: { orderCount: count, subtotalVnd: count * 1_320_000 } })
      }
    })

    it('203 — Phục vụ và Lễ tân cùng đổi, ghép, tách vẫn giữ một lượt và một đơn', async () => {
      const { visitId, ...menu } = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const reception = await signIn('integration_reception', 'receptionist')
      const order = await createOrder(waiter, { visitId, ...menu })
      expect((await cancel(reception, order.orderId)).status).toBe(403)
      const clients = [waiter, reception]
      for (const [action, version, tableIds] of [
        ['move', 1, [secondTableId]],
        ['merge', 2, [secondTableId, tableId]],
      ] as const) {
        const results = await Promise.all(clients.map((client) =>
          send(client, 'post', `/api/v1/visits/${visitId}/${action}`, { version, tableIds })))
        expect(results.map((r) => r.status).sort(), JSON.stringify(results.map((r) => r.body as unknown))).toEqual([200, 409])
        if (action === 'merge') {
          const { group } = results.find((r) => r.status === 200)!.body as { group: { id: number } }
          const splits = await Promise.all(clients.map((client) =>
            request(app).post(`/api/v1/tables/groups/${group.id}/split`)
              .set('Origin', env.webOrigin).set('Cookie', client.cookie).set('X-CSRF-Token', client.csrfToken)
              .set('Idempotency-Key', idem()).send({ keepTableIds: [tableId], expectedTableIds: tableIds })))
          expect(splits.map((r) => r.status).sort(), JSON.stringify(splits.map((r) => r.body as unknown))).toEqual([200, 409])
        }
      }
      const view = await read(waiter, `/api/v1/waiter/visits/${visitId}/orders`)
      expect(view.body).toMatchObject({ orders: [{ orderId: order.orderId, itemCount: 4 }] })
      const [rows] = await databasePool.execute<RowDataPacket[]>(
        'SELECT guest_count FROM visits WHERE venue_id = ? AND ended_at IS NULL', [actor.venueId])
      expect(rows).toMatchObject([{ guest_count: 4 }])
    })

    it('304 — hoàn thành sáu phiếu, chốt ba đơn, bảo vệ dòng đã thu', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const kitchen = await signIn('module5_bep', 'preparation')
      const cashier = await signIn('module5_thungan', 'cashier')
      const orders = []
      for (let round = 1; round <= 3; round++) {
        const order = await createOrder(waiter, seeded)
        orders.push(order)
        expect(order.tickets.map((t) => t.station).sort()).toEqual(['BAR', 'KITCHEN'])
        for (const ticket of order.tickets) {
          const client = ticket.station === 'BAR' ? bar : kitchen
          const current = await queueTicket(client, ticket.station, ticket.ticketId)
          expect(current.ticket?.lines).toHaveLength(1)
          let version = current.ticket!.version
          for (const toStatus of ['ACCEPTED', 'PREPARING', 'READY']) {
            const result = await send(client, 'post',
              `/api/v1/preparation/${ticket.station}/tickets/${ticket.ticketId}/transition`,
              { expectedVersion: version, toStatus, idempotencyKey: idem() })
            expect(result.status, JSON.stringify(result.body)).toBe(200)
            version++
          }
        }
      }
      const first = orders[0]!
      const cancellation = await cancel(cashier, first.orderId, 1, idem(), true)
      expect(cancellation.body).toMatchObject({ cancellation: { status: 'APPROVED', policy: 'READY_WASTE' } })
      const preview = await read(cashier, `/api/v1/bills/preview?visitId=${seeded.visitId}`)
      expect(preview.body).toMatchObject({ preview: { subtotalVnd: 3_580_000, totalVnd: 3_938_000 } })
      const closed = await send(cashier, 'post', '/api/v1/bills', {
        visitId: seeded.visitId, expectedTotalVnd: 3_938_000, idempotencyKey: idem(),
      })
      expect(closed.status, JSON.stringify(closed.body)).toBe(201)
      const billId = (closed.body as { bill: { id: number } }).bill.id
      const paid = await send(cashier, 'post', `/api/v1/bills/${billId}/payments`, {
        method: 'CASH', tenderedAmountVnd: 4_000_000, idempotencyKey: idem(),
      })
      expect(paid.status, JSON.stringify(paid.body)).toBe(201)
      expect((await cancel(waiter, first.orderId, 2, idem(), true)).status).toBe(409)
      expect((await lineRow(first.orderId, 2)).cancelled_quantity).toBe(0)
    })

    it('chốt bill đồng thời không thể thu cả món vừa hủy', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)
      const close = () => send(cashier, 'post', '/api/v1/bills', {
        visitId: seeded.visitId, idempotencyKey: idem(), expectedTotalVnd: 1_452_000,
      })
      const [closed, cancelled] = await Promise.all([close(), cancel(waiter, order.orderId)])
      // Hủy luôn thành công khi chưa thu. Bill xuất trước lệnh hủy thì phải tính lại mới thu được.
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(201)
      expect((await lineRow(order.orderId, 1)).net_quantity).toBe(2)
      if (closed.status === 201) {
        const billId = (closed.body as { bill: { id: number } }).bill.id
        const paid = await send(cashier, 'post', `/api/v1/bills/${billId}/payments`, {
          method: 'CASH', tenderedAmountVnd: 2_000_000, idempotencyKey: idem(),
        })
        expect(paid.status, JSON.stringify(paid.body)).toBe(409)
      } else {
        expect(closed.status, JSON.stringify(closed.body)).toBe(409)
      }
    })
  })

  describe('1. Đơn của Phiên, không của bàn', () => {
    it('trả về dòng món kèm version, phần còn lại và trạng thái chế biến', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)

      const response = await read(waiter, `/api/v1/waiter/visits/${seeded.visitId}/orders`)
      expect(response.status).toBe(200)
      const view = response.body as unknown as WaiterOrderListView
      expect(view).toMatchObject({
        visitId: seeded.visitId,
        orderCount: 1,
        totalAmountVnd: 380_000 * 3 + 180_000,
        cancelledAmountVnd: 0,
        netAmountVnd: 380_000 * 3 + 180_000,
      })
      expect(view.orders[0]).toMatchObject({ visitSequence: 1, cancelledItemCount: 0 })

      const detail = await read(waiter, `/api/v1/waiter/orders/${order.orderId}`)
      const lines = (detail.body as { order: WaiterOrderDetail }).order.lines
      expect(lines[0]).toMatchObject({
        lineNo: 1,
        quantity: 3,
        cancelledQuantity: 0,
        netQuantity: 3,
        netTotalVnd: 1_140_000,
        lineVersion: 1,
        preparationStation: 'BAR',
        preparationStatus: 'SUBMITTED',
        canAdjustQuantity: true,
        pendingCancellation: null,
      })
      expect(lines[1]).toMatchObject({ preparationStation: 'KITCHEN', preparationStatus: 'SUBMITTED' })
    })

    it('Phiên khác không thấy đơn của Phiên này', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      await createOrder(waiter, seeded)
      const other = await createWalkIn(actor, { tableIds: [secondTableId], partySize: 2, businessDate })
      const response = await read(waiter, `/api/v1/waiter/visits/${other.visitId}/orders`)
      expect(response.status).toBe(200)
      expect((response.body as unknown as WaiterOrderListView).orderCount).toBe(0)
    })

    it('món READY hiện trạng thái trong màn đơn của Phiên và trong thông báo của người đã gọi', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const ticket = barTicket(order)
      let version = await advanceBarTicket(bar, ticket.ticketId, 'ACCEPTED', ticket.status === 'SUBMITTED' ? 1 : 1)
      version = await advanceBarTicket(bar, ticket.ticketId, 'PREPARING', version)
      await advanceBarTicket(bar, ticket.ticketId, 'READY', version)

      const detail = await read(waiter, `/api/v1/waiter/orders/${order.orderId}`)
      const lines = (detail.body as { order: WaiterOrderDetail }).order.lines
      expect(lines[0]).toMatchObject({ preparationStatus: 'READY', canAdjustQuantity: false })
      // Dòng của Bếp chưa ai nhận: trạng thái của nó không bị kéo theo.
      expect(lines[1]).toMatchObject({ preparationStatus: 'SUBMITTED', canAdjustQuantity: true })

      // Module 4 gửi thông báo READY cho chính người đã gọi món.
      const notifications = await read(waiter, '/api/v1/preparation/ready-notifications')
      expect(notifications.status).toBe(200)
      const body = notifications.body as { notifications: { ticketId: number; orderedByUserId: number }[] }
      expect(body.notifications.some((entry) => entry.ticketId === ticket.ticketId)).toBe(true)
      expect(body.notifications.every((entry) => entry.orderedByUserId === waiterUserId)).toBe(true)
    })
  })

  describe('2. Sửa số lượng khi quầy chưa nhận phiếu', () => {
    it('giảm số lượng và cập nhật đơn, phiếu, lịch sử và nhật ký cùng lúc', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)
      const ticket = barTicket(order)

      const response = await send(waiter, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/1`, {
        expectedLineVersion: 1,
        quantity: 1,
        reason: 'Khách bớt một ly',
        idempotencyKey: idem(),
      })
      expect(response.status, JSON.stringify(response.body)).toBe(200)
      const updated = (response.body as { order: WaiterOrderDetail }).order
      expect(updated.lines[0]).toMatchObject({ quantity: 1, netQuantity: 1, lineVersion: 2 })
      expect(updated.itemCount).toBe(2)
      expect(updated.totalAmountVnd).toBe(380_000 + 180_000)

      expect(await lineRow(order.orderId, 1)).toMatchObject({ quantity: 1, cancelled_quantity: 0, version: 2 })
      const ticketAfter = await ticketRow(ticket.ticketId)
      expect(Number(ticketAfter.item_count)).toBe(1)
      // Phiếu đổi version: Bar phải tải lại trước khi nhận, thay vì nhận một
      // con số đã cũ.
      expect(Number(ticketAfter.version)).toBe(2)

      const [changes] = await databasePool.execute<(RowDataPacket & {
        change_kind: string
        quantity_before: number
        quantity_after: number
        amount_delta_vnd: string | number
        reason: string | null
      })[]>('SELECT change_kind, quantity_before, quantity_after, amount_delta_vnd, reason FROM sales_order_line_changes')
      expect(changes).toHaveLength(1)
      expect(changes[0]).toMatchObject({ change_kind: 'QUANTITY_ADJUSTED', quantity_before: 3, quantity_after: 1 })
      expect(Number(changes[0]!.amount_delta_vnd)).toBe(-760_000)
      expect(changes[0]!.reason).toBe('Khách bớt một ly')

      const audit = await auditRows('SALES_ORDER_LINE_ADJUSTED')
      expect(audit).toHaveLength(1)
      expect(Number(audit[0]!.actor_user_id)).toBe(waiterUserId)
      const changesJson = typeof audit[0]!.changes === 'string'
        ? audit[0]!.changes
        : JSON.stringify(audit[0]!.changes)
      expect(changesJson).toContain('"quantityBefore":3')
      expect(changesJson).toContain('"quantityAfter":1')
      // Lý do là ô gõ tự do: nhật ký chỉ ghi có hay không, nguyên văn nằm ở
      // bảng lịch sử dòng.
      expect(changesJson).not.toContain('Khách bớt một ly')
      expect(changesJson).toContain('"hasReason":true')
    })

    it('tăng số lượng cũng đi qua cùng một đường', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)
      const response = await send(waiter, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/1`, {
        expectedLineVersion: 1, quantity: 5, idempotencyKey: idem(),
      })
      expect(response.status).toBe(200)
      expect((response.body as { order: WaiterOrderDetail }).order.totalAmountVnd).toBe(380_000 * 5 + 180_000)
      expect(Number((await ticketRow(barTicket(order).ticketId)).item_count)).toBe(5)
    })

    it('version cũ bị từ chối', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)
      await send(waiter, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/1`, {
        expectedLineVersion: 1, quantity: 2, idempotencyKey: idem(),
      })
      const stale = await send(waiter, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/1`, {
        expectedLineVersion: 1, quantity: 4, idempotencyKey: idem(),
      })
      expect(stale.status).toBe(409)
      expect((stale.body as { error: { code: string } }).error.code).toBe('ORDER_LINE_VERSION_CONFLICT')
      expect((await lineRow(order.orderId, 1)).quantity).toBe(2)
    })

    it('quầy đã nhận phiếu thì khóa sửa số lượng', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      await advanceBarTicket(bar, barTicket(order).ticketId, 'ACCEPTED', 1)

      const response = await send(waiter, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/1`, {
        expectedLineVersion: 1, quantity: 1, idempotencyKey: idem(),
      })
      expect(response.status).toBe(409)
      const error = (response.body as { error: { code: string; details: { ticketStatus: string } } }).error
      expect(error.code).toBe('ORDER_LINE_ALREADY_ACCEPTED')
      expect(error.details.ticketStatus).toBe('ACCEPTED')
      expect((await lineRow(order.orderId, 1)).quantity).toBe(3)

      // Dòng của Bếp vẫn sửa được: phiếu của Bếp chưa ai nhận.
      const kitchen = await send(waiter, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/2`, {
        expectedLineVersion: 1, quantity: 3, idempotencyKey: idem(),
      })
      expect(kitchen.status).toBe(200)
    })

    it('Lễ tân không có quyền sửa số lượng', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)
      const receptionist = await signIn('integration_reception', 'receptionist')
      const response = await send(receptionist, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/1`, {
        expectedLineVersion: 1, quantity: 1, idempotencyKey: idem(),
      })
      expect(response.status).toBe(403)
      expect((await lineRow(order.orderId, 1)).quantity).toBe(3)
    })

    it('gọi thêm tạo đơn mới và không chạm vào đơn đã gửi', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const first = await createOrder(waiter, seeded)
      const second = await createOrder(waiter, seeded, 1)
      expect(second.visitSequence).toBe(2)
      expect(second.orderId).not.toBe(first.orderId)
      const firstAfter = await orderRow(first.orderId)
      expect(Number(firstAfter.item_count)).toBe(4)
      expect(Number(firstAfter.total_amount_vnd)).toBe(380_000 * 3 + 180_000)
    })
  })

  describe('3. Phục vụ không tự hủy món', () => {
    it('yêu cầu hủy được ghi lại nhưng chưa hủy gì', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)
      const response = await requestCancellation(waiter, order, { quantity: 2, reason: 'Khách đổi ý' })
      expect(response.status, JSON.stringify(response.body)).toBe(201)
      expect((response.body as { cancellation: { status: string; policy: string } }).cancellation)
        .toMatchObject({ status: 'PENDING', policy: 'STANDARD', version: 1 })

      // Chưa có gì bị hủy: đó là cả điểm của việc phê duyệt.
      expect(await lineRow(order.orderId, 1)).toMatchObject({ quantity: 3, cancelled_quantity: 0 })
      expect(Number((await orderRow(order.orderId)).cancelled_amount_vnd)).toBe(0)

      const detail = await read(waiter, `/api/v1/waiter/orders/${order.orderId}`)
      expect((detail.body as { order: WaiterOrderDetail }).order.lines[0]!.pendingCancellation)
        .toMatchObject({ quantity: 2, reason: 'Khách đổi ý', requestedByUserId: waiterUserId })

      const audit = await auditRows('SALES_ORDER_CANCELLATION_REQUESTED')
      expect(audit).toHaveLength(1)
      expect(Number(audit[0]!.actor_user_id)).toBe(waiterUserId)
    })

    it('Phục vụ không phê duyệt được, kể cả yêu cầu của chính mình', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)
      const created = await requestCancellation(waiter, order)
      const cancellationId = (created.body as { cancellation: { cancellationId: number } }).cancellation.cancellationId

      for (const path of ['approve', 'reject']) {
        const response = await send(waiter, 'post', `/api/v1/orders/cancellations/${cancellationId}/${path}`, {
          expectedVersion: 1, idempotencyKey: idem(),
        })
        expect(response.status, path).toBe(403)
      }
      expect((await read(waiter, '/api/v1/orders/cancellations')).status).toBe(403)
      expect(await lineRow(order.orderId, 1)).toMatchObject({ cancelled_quantity: 0 })
    })

    it('thiếu lý do thì không tạo được yêu cầu', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)
      const response = await requestCancellation(waiter, order, { reason: '   ' })
      expect(response.status).toBe(400)
      expect((response.body as { error: { code: string } }).error.code).toBe('CANCEL_REASON_REQUIRED')
    })

    it('một dòng chỉ có một yêu cầu đang chờ, và không sửa số lượng khi đang chờ', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)
      expect((await requestCancellation(waiter, order)).status).toBe(201)

      const second = await requestCancellation(waiter, order)
      expect(second.status).toBe(409)
      expect((second.body as { error: { code: string } }).error.code).toBe('ORDER_CANCELLATION_PENDING')

      const adjust = await send(waiter, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/1`, {
        expectedLineVersion: 1, quantity: 1, idempotencyKey: idem(),
      })
      expect(adjust.status).toBe(409)
      expect((adjust.body as { error: { code: string } }).error.code).toBe('ORDER_LINE_CANCELLATION_PENDING')
    })

    it('không hủy nhiều hơn phần còn lại của dòng', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)
      const response = await requestCancellation(waiter, order, { quantity: 4 })
      expect(response.status).toBe(409)
      expect((response.body as { error: { code: string } }).error.code).toBe('ORDER_LINE_QUANTITY_EXCEEDED')
    })
  })

  describe('4. Phê duyệt và từ chối', () => {
    it('duyệt cập nhật dòng, đơn và phiếu trong cùng một lần, không xoá dòng nào', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)
      const ticket = barTicket(order)
      const created = await requestCancellation(waiter, order, { quantity: 2, reason: 'Khách đổi ý' })
      const cancellationId = (created.body as { cancellation: { cancellationId: number } }).cancellation.cancellationId

      const queue = await read(cashier, '/api/v1/orders/cancellations')
      expect(queue.status).toBe(200)
      const queueView = queue.body as unknown as CancellationQueueView
      expect(queueView.pendingCount).toBe(1)
      expect(queueView.entries[0]).toMatchObject({
        cancellationId,
        status: 'PENDING',
        policy: 'STANDARD',
        lineNo: 1,
        itemName: 'MACALLAN 12',
        station: 'BAR',
        ticketStatusAtRequest: 'SUBMITTED',
        quantity: 2,
        amountVnd: 760_000,
        reason: 'Khách đổi ý',
        requestedByUserId: waiterUserId,
        tableCodes: ['A1'],
      })

      const approved = await send(cashier, 'post', `/api/v1/orders/cancellations/${cancellationId}/approve`, {
        expectedVersion: 1, note: 'Đã xác nhận với khách', idempotencyKey: idem(),
      })
      expect(approved.status, JSON.stringify(approved.body)).toBe(200)
      expect(approved.body).toMatchObject({ cancellationId, status: 'APPROVED', version: 2 })

      const line = await lineRow(order.orderId, 1)
      // Dòng gốc còn nguyên: số lượng đã gọi vẫn là 3, phần bị hủy nằm riêng.
      expect(line).toMatchObject({ quantity: 3, cancelled_quantity: 2, net_quantity: 1 })
      const orderAfter = await orderRow(order.orderId)
      expect(Number(orderAfter.total_amount_vnd)).toBe(380_000 * 3 + 180_000)
      expect(Number(orderAfter.cancelled_amount_vnd)).toBe(760_000)
      expect(Number(orderAfter.cancelled_item_count)).toBe(2)
      expect(Number((await ticketRow(ticket.ticketId)).cancelled_item_count)).toBe(2)

      const detail = (approved.body as { order: WaiterOrderDetail }).order
      expect(detail.netAmountVnd).toBe(380_000 + 180_000)
      expect(detail.lines[0]).toMatchObject({ cancelledQuantity: 2, netQuantity: 1, pendingCancellation: null })

      const [changes] = await databasePool.execute<(RowDataPacket & {
        change_kind: string
        cancelled_after: number
        amount_delta_vnd: string | number
        cancellation_id: number | null
      })[]>('SELECT change_kind, cancelled_after, amount_delta_vnd, cancellation_id FROM sales_order_line_changes')
      expect(changes[0]).toMatchObject({ change_kind: 'CANCELLATION_APPROVED', cancelled_after: 2 })
      expect(Number(changes[0]!.amount_delta_vnd)).toBe(-760_000)
      expect(Number(changes[0]!.cancellation_id)).toBe(cancellationId)

      const audit = await auditRows('SALES_ORDER_CANCELLATION_APPROVED')
      expect(audit).toHaveLength(1)
      expect(Number(audit[0]!.actor_user_id)).toBe(cashierUserId)
      const json = typeof audit[0]!.changes === 'string' ? audit[0]!.changes : JSON.stringify(audit[0]!.changes)
      // Người yêu cầu và người duyệt là hai người khác nhau trên cùng một dòng.
      expect(json).toContain(`"requestedByUserId":${waiterUserId}`)
      expect(json).not.toContain('Đã xác nhận với khách')
    })

    it('từ chối không hủy gì và đóng yêu cầu', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)
      const created = await requestCancellation(waiter, order, { quantity: 2 })
      const cancellationId = (created.body as { cancellation: { cancellationId: number } }).cancellation.cancellationId

      const rejected = await send(cashier, 'post', `/api/v1/orders/cancellations/${cancellationId}/reject`, {
        expectedVersion: 1, note: 'Món đã pha', idempotencyKey: idem(),
      })
      expect(rejected.status).toBe(200)
      expect(rejected.body).toMatchObject({ status: 'REJECTED', version: 2 })
      expect(await lineRow(order.orderId, 1)).toMatchObject({ quantity: 3, cancelled_quantity: 0 })
      expect(Number((await orderRow(order.orderId)).cancelled_amount_vnd)).toBe(0)
      expect(await auditRows('SALES_ORDER_CANCELLATION_REJECTED')).toHaveLength(1)

      // Yêu cầu đã đóng thì dòng được sửa số lượng lại được, và xin hủy lại được.
      expect((await requestCancellation(waiter, order)).status).toBe(201)
    })

    it('quyết định hai lần và version cũ đều bị từ chối', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)
      const created = await requestCancellation(waiter, order)
      const cancellationId = (created.body as { cancellation: { cancellationId: number } }).cancellation.cancellationId

      const stale = await send(cashier, 'post', `/api/v1/orders/cancellations/${cancellationId}/approve`, {
        expectedVersion: 99, idempotencyKey: idem(),
      })
      expect(stale.status).toBe(409)
      expect((stale.body as { error: { code: string } }).error.code).toBe('ORDER_CANCELLATION_VERSION_CONFLICT')

      expect((await send(cashier, 'post', `/api/v1/orders/cancellations/${cancellationId}/approve`, {
        expectedVersion: 1, idempotencyKey: idem(),
      })).status).toBe(200)
      const again = await send(cashier, 'post', `/api/v1/orders/cancellations/${cancellationId}/approve`, {
        expectedVersion: 2, idempotencyKey: idem(),
      })
      expect(again.status).toBe(409)
      expect((again.body as { error: { code: string } }).error.code).toBe('ORDER_CANCELLATION_ALREADY_DECIDED')
      expect((await lineRow(order.orderId, 1)).cancelled_quantity).toBe(1)
    })

    it('hàng chờ và quyết định chỉ chạm tới yêu cầu của địa điểm mình', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      await createOrder(waiter, seeded)

      // Dựng một chuỗi hoàn chỉnh ở venue khác bằng SQL: không có đường nào qua
      // HTTP để tạo nó, và đó chính là điều cần kiểm — endpoint lọc theo venue
      // của SESSION, không theo id mà client gửi.
      const foreignCategory = await insertMenuCategory(otherVenueId, 'FOREIGN')
      const foreignItem = await insertMenuItem({
        venueId: otherVenueId, categoryId: foreignCategory, code: 'FOREIGN', name: 'Foreign secret',
        verifiedByUserId: actor.userId,
      })
      const foreignVariant = await insertMenuVariant({
        venueId: otherVenueId, itemId: foreignItem, code: 'GLASS', unit: 'GLASS',
      })
      const foreignPrice = await insertMenuPrice(otherVenueId, foreignVariant, 999_000)
      const [foreignVisit] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO visits (organization_id, venue_id, origin, guest_count, started_at, business_date,
           created_by_user_id)
         VALUES (?, ?, 'WALK_IN', 2, UTC_TIMESTAMP(3), ?, ?)`,
        [actor.organizationId, otherVenueId, businessDate, actor.userId],
      )
      const foreignVisitId = Number(foreignVisit.insertId)
      const [foreignOrder] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO sales_orders (organization_id, venue_id, visit_id, visit_sequence, business_date,
           ordered_by_user_id, ordered_by_membership_id, line_count, item_count, total_amount_vnd)
         VALUES (?, ?, ?, 1, ?, ?, ?, 1, 1, 999000)`,
        [actor.organizationId, otherVenueId, foreignVisitId, businessDate, actor.userId, actor.membershipId],
      )
      const foreignOrderId = Number(foreignOrder.insertId)
      const [foreignLine] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO sales_order_lines (organization_id, venue_id, order_id, line_no, menu_item_id,
           menu_item_variant_id, price_id, price_version, item_code, item_name, variant_display_name, unit_code,
           preparation_station, unit_price_vnd, quantity)
         VALUES (?, ?, ?, 1, ?, ?, ?, 1, 'FOREIGN', 'Foreign secret', 'Ly', 'GLASS', 'BAR', 999000, 1)`,
        [actor.organizationId, otherVenueId, foreignOrderId, foreignItem, foreignVariant, foreignPrice],
      )
      const [foreignCancellation] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO sales_order_cancellations (organization_id, venue_id, visit_id, order_id, line_id, line_no,
           quantity, reason, policy, status, station, ticket_status_at_request, requested_by_user_id,
           requested_by_membership_id)
         VALUES (?, ?, ?, ?, ?, 1, 1, 'Foreign reason', 'STANDARD', 'PENDING', 'BAR', 'SUBMITTED', ?, ?)`,
        [actor.organizationId, otherVenueId, foreignVisitId, foreignOrderId, Number(foreignLine.insertId),
          actor.userId, actor.membershipId],
      )

      const queue = await read(cashier, '/api/v1/orders/cancellations')
      const view = queue.body as unknown as CancellationQueueView
      expect(view.entries).toEqual([])
      expect(view.pendingCount).toBe(0)
      expect(JSON.stringify(queue.body)).not.toContain('Foreign secret')
      expect(JSON.stringify(queue.body)).not.toContain('Foreign reason')
      const direct = await send(waiter, 'post', `/api/v1/waiter/orders/${foreignOrderId}/lines/1/cancellations`, {
        direct: true, expectedLineVersion: 1, quantity: 1, reason: 'Test', idempotencyKey: idem(),
      })
      expect(direct.status).toBe(404)

      const decided = await send(
        cashier,
        'post',
        `/api/v1/orders/cancellations/${Number(foreignCancellation.insertId)}/approve`,
        { expectedVersion: 1, idempotencyKey: idem() },
      )
      expect(decided.status).toBe(404)
      expect((decided.body as { error: { code: string } }).error.code).toBe('ORDER_CANCELLATION_NOT_FOUND')
    })
  })

  describe('5. Món đã làm xong cần policy riêng', () => {
    async function readyOrder(waiter: Session, bar: Session, seeded: Seeded): Promise<WaiterOrderDetail> {
      const order = await createOrder(waiter, seeded)
      const ticket = barTicket(order)
      let version = await advanceBarTicket(bar, ticket.ticketId, 'ACCEPTED', 1)
      version = await advanceBarTicket(bar, ticket.ticketId, 'PREPARING', version)
      await advanceBarTicket(bar, ticket.ticketId, 'READY', version)
      const detail = await read(waiter, `/api/v1/waiter/orders/${order.orderId}`)
      return (detail.body as { order: WaiterOrderDetail }).order
    }

    it('Phục vụ không hủy được món đã READY bằng đường thường', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await readyOrder(waiter, bar, seeded)
      const response = await requestCancellation(waiter, order)
      expect(response.status).toBe(403)
      expect((response.body as { error: { code: string } }).error.code).toBe('ORDER_CANCEL_READY_DENIED')
    })

    it('người có quyền ghi hao vẫn phải xác nhận rõ ràng', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const owner = await signIn('integration_owner', 'admin')
      const order = await readyOrder(waiter, bar, seeded)

      const refused = await requestCancellation(owner, order)
      expect(refused.status).toBe(409)
      expect((refused.body as { error: { code: string } }).error.code).toBe('ORDER_LINE_ALREADY_READY')

      const accepted = await requestCancellation(owner, order, { acknowledgeWaste: true, reason: 'Khách bỏ về' })
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(201)
      expect((accepted.body as { cancellation: { policy: string } }).cancellation.policy).toBe('READY_WASTE')

      const [rows] = await databasePool.execute<(RowDataPacket & { policy: string; ticket_status_at_request: string })[]>(
        'SELECT policy, ticket_status_at_request FROM sales_order_cancellations',
      )
      expect(rows[0]).toMatchObject({ policy: 'READY_WASTE', ticket_status_at_request: 'READY' })
    })

    it('tính lại hao hụt theo tiến độ thật tại lúc duyệt hủy một phần', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)
      const ticket = barTicket(order)
      let ticketVersion = await advanceBarTicket(bar, ticket.ticketId, 'ACCEPTED', 1)
      ticketVersion = await advanceBarTicket(bar, ticket.ticketId, 'PREPARING', ticketVersion)
      expect(ticketVersion).toBe(3)
      const progress = await send(bar, 'post',
        `/api/v1/preparation/BAR/tickets/${ticket.ticketId}/lines/1/progress`, {
          doneQuantity: 2, expectedVersion: 0, idempotencyKey: idem(),
        })
      expect(progress.status, JSON.stringify(progress.body)).toBe(200)

      const requested = await requestCancellation(waiter, order, { quantity: 3 })
      expect(requested.status, JSON.stringify(requested.body)).toBe(201)
      await decide(cashier, cancellationIdOf(requested), 'approve')

      const [cancellations] = await databasePool.execute<(RowDataPacket & {
        policy: string; waste_quantity: number
      })[]>('SELECT policy, waste_quantity FROM sales_order_cancellations')
      expect(cancellations[0]).toMatchObject({ policy: 'READY_WASTE', waste_quantity: 2 })
      const [progressRows] = await databasePool.execute<(RowDataPacket & { done_quantity: number })[]>(
        'SELECT done_quantity FROM preparation_line_progress WHERE ticket_id = ? AND line_no = 1',
        [ticket.ticketId],
      )
      expect(Number(progressRows[0]!.done_quantity)).toBe(0)
    })
  })

  describe('6. Đồng thời và đổi bàn', () => {
    it('Bar nhận phiếu đúng lúc Phục vụ sửa số lượng: chỉ một bên thắng', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const ticket = barTicket(order)

      const [adjust, accept] = await Promise.all([
        send(waiter, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/1`, {
          expectedLineVersion: 1, quantity: 1, idempotencyKey: idem(),
        }),
        send(bar, 'post', `/api/v1/preparation/bar/tickets/${ticket.ticketId}/transition`, {
          toStatus: 'ACCEPTED', expectedVersion: 1, idempotencyKey: idem(),
        }),
      ])

      const line = await lineRow(order.orderId, 1)
      const ticketAfter = await ticketRow(ticket.ticketId)
      // Bất biến: số món trên phiếu luôn khớp số lượng của dòng. Không bao giờ
      // có cảnh Bar nhận 3 ly trong khi đơn đã thành 1.
      expect(Number(ticketAfter.item_count)).toBe(Number(line.quantity))

      if (adjust.status === 200) {
        // Phục vụ thắng: phiếu đổi version, nên lần nhận của Bar phải tải lại.
        expect(Number(line.quantity)).toBe(1)
        expect(accept.status).toBe(409)
        expect(['PREPARATION_VERSION_CONFLICT', 'CONCURRENT_UPDATE_RETRY'])
          .toContain((accept.body as { error: { code: string } }).error.code)
        expect(ticketAfter.status).toBe('SUBMITTED')
      } else {
        // Bar thắng: dòng giữ nguyên 3 và Phục vụ nhận đúng lý do bị khóa.
        expect(accept.status).toBe(200)
        expect(Number(line.quantity)).toBe(3)
        expect(adjust.status).toBe(409)
        expect(['ORDER_LINE_ALREADY_ACCEPTED', 'CONCURRENT_UPDATE_RETRY'])
          .toContain((adjust.body as { error: { code: string } }).error.code)
      }
    })

    it('hai lần duyệt đồng thời cùng một yêu cầu chỉ hủy một lần', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)
      const created = await requestCancellation(waiter, order, { quantity: 2 })
      const cancellationId = (created.body as { cancellation: { cancellationId: number } }).cancellation.cancellationId

      const results = await Promise.all([
        send(cashier, 'post', `/api/v1/orders/cancellations/${cancellationId}/approve`, {
          expectedVersion: 1, idempotencyKey: idem(),
        }),
        send(cashier, 'post', `/api/v1/orders/cancellations/${cancellationId}/approve`, {
          expectedVersion: 1, idempotencyKey: idem(),
        }),
      ])
      expect(results.filter((response) => response.status === 200)).toHaveLength(1)
      expect((await lineRow(order.orderId, 1)).cancelled_quantity).toBe(2)
      expect(Number((await orderRow(order.orderId)).cancelled_amount_vnd)).toBe(760_000)
    })

    it('ghép bàn không làm mất đơn, phần đã hủy hay yêu cầu đang chờ', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)
      const approved = await requestCancellation(waiter, order, { quantity: 1 })
      const cancellationId = (approved.body as { cancellation: { cancellationId: number } }).cancellation.cancellationId
      await send(cashier, 'post', `/api/v1/orders/cancellations/${cancellationId}/approve`, {
        expectedVersion: 1, idempotencyKey: idem(),
      })
      // Yêu cầu thứ hai, còn đang chờ, trên dòng của Bếp.
      await requestCancellation(waiter, order, { lineNo: 2, quantity: 1 })

      await mergeVisitTables({ ...actor }, {
        visitId: seeded.visitId, expectedVersion: 1, tableIds: [tableId, secondTableId],
      })

      const view = (await read(waiter, `/api/v1/waiter/visits/${seeded.visitId}/orders`))
        .body as unknown as WaiterOrderListView
      expect(view.tableCodes).toEqual(['A1', 'M5'])
      expect(view.orders.map((entry) => entry.orderId)).toEqual([order.orderId])
      expect(view.cancelledAmountVnd).toBe(380_000)
      expect(view.netAmountVnd).toBe(380_000 * 2 + 180_000)

      const detail = (await read(waiter, `/api/v1/waiter/orders/${order.orderId}`))
        .body as { order: WaiterOrderDetail }
      expect(detail.order.lines[0]).toMatchObject({ cancelledQuantity: 1, netQuantity: 2 })
      expect(detail.order.lines[1]!.pendingCancellation).toMatchObject({ quantity: 1 })

      // Hàng chờ của người duyệt vẫn thấy yêu cầu đang chờ sau khi đổi bàn,
      // với mã bàn đã cập nhật: đơn đi theo Phiên, không theo bàn.
      const queue = (await read(cashier, '/api/v1/orders/cancellations')).body as unknown as CancellationQueueView
      expect(queue.entries).toHaveLength(1)
      expect(queue.entries[0]).toMatchObject({ lineNo: 2, tableCodes: ['A1', 'M5'] })
    })
  })

  /**
   * L2 — phiếu chế biến phải ghi số CÒN PHẢI LÀM.
   *
   * Trước bản sửa, `ticketLinesBatch` đọc `sales_order_lines.quantity` và bỏ qua
   * `cancelled_quantity`, nên sau khi Thu ngân duyệt hủy một khay, Bếp vẫn thấy
   * "2× KHAY THỊT MUỐI" và làm hai khay trong khi khách chỉ trả một.
   */
  describe('7. L2 — số lượng trên phiếu chế biến', () => {
    it('không có gì bị hủy thì phiếu ghi nguyên số khách gọi', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)

      const { ticket } = await queueTicket(bar, 'BAR', barTicket(order).ticketId)
      expect(ticket!.lines).toHaveLength(1)
      expect(ticket!.lines[0]).toMatchObject({
        itemName: 'MACALLAN 12',
        variantDisplayName: 'Ly',
        quantity: 3,
        cancelledQuantity: 0,
        originalQuantity: 3,
      })
    })

    it('hủy một phần: phiếu ghi phần còn lại, giữ cả số gốc để đối chiếu', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const ticketId = barTicket(order).ticketId

      await decide(cashier, cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1 })), 'approve')

      const { ticket } = await queueTicket(bar, 'BAR', ticketId)
      expect(ticket!.lines[0]).toMatchObject({ quantity: 2, cancelledQuantity: 1, originalQuantity: 3 })
      // Đơn vị bán không bị mất cùng với số lượng.
      expect(ticket!.lines[0]!.variantDisplayName).toBe('Ly')
      // Thống kê phiếu: tổng lúc gửi KHÔNG đổi, phần đã hủy nằm riêng.
      const stats = await ticketRow(ticketId)
      expect(Number(stats.item_count)).toBe(3)
      expect(Number(stats.cancelled_item_count)).toBe(1)
    })

    it('hủy toàn bộ: phiếu ghi 0 và dòng vẫn còn để quầy biết là không làm', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const ticketId = barTicket(order).ticketId

      await decide(cashier, cancellationIdOf(await requestCancellation(waiter, order, { quantity: 3 })), 'approve')

      const { ticket } = await queueTicket(bar, 'BAR', ticketId)
      // Dòng KHÔNG bị lọc khỏi phiếu: "không có dòng" và "dòng đã hủy toàn bộ"
      // đọc giống nhau trên màn hình, và cái đầu trông như phiếu bị mất món.
      expect(ticket!.lines).toHaveLength(1)
      expect(ticket!.lines[0]).toMatchObject({ quantity: 0, cancelledQuantity: 3, originalQuantity: 3 })
      expect(ticket!.lines[0]!.quantity).toBeGreaterThanOrEqual(0)
    })

    it('phiếu Bếp trừ độc lập với phiếu Bar của cùng một đơn', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const bar = await signIn('module5_bar', 'preparation')
      const kitchen = await signIn('module5_bep', 'preparation')
      const order = await createOrder(waiter, seeded)
      const barTicketId = barTicket(order).ticketId
      const kitchenTicketId = order.tickets.find((candidate) => candidate.station === 'KITCHEN')!.ticketId

      // Chỉ hủy dòng của Bếp (dòng 2: 1 phần khoai).
      await decide(
        cashier,
        cancellationIdOf(await requestCancellation(waiter, order, { lineNo: 2, quantity: 1 })),
        'approve',
      )

      const kitchenView = await queueTicket(kitchen, 'KITCHEN', kitchenTicketId)
      expect(kitchenView.ticket!.lines[0]).toMatchObject({
        itemName: 'TRUFFLE FRIES', quantity: 0, cancelledQuantity: 1, originalQuantity: 1,
      })
      // Phiếu Bar của cùng đơn không bị trừ lây.
      const barView = await queueTicket(bar, 'BAR', barTicketId)
      expect(barView.ticket!.lines[0]).toMatchObject({ quantity: 3, cancelledQuantity: 0 })
      expect(Number((await ticketRow(barTicketId)).cancelled_item_count)).toBe(0)
      expect(Number((await ticketRow(kitchenTicketId)).cancelled_item_count)).toBe(1)
    })

    it('hủy sau khi quầy đã nhận phiếu vẫn trừ đúng trên phiếu đang làm', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const ticketId = barTicket(order).ticketId

      // SUBMITTED → ACCEPTED → PREPARING: quầy đang làm thì mới có khay bị bỏ.
      const accepted = await advanceBarTicket(bar, ticketId, 'ACCEPTED', 1)
      await advanceBarTicket(bar, ticketId, 'PREPARING', accepted)

      const detail = (await read(waiter, `/api/v1/waiter/orders/${order.orderId}`))
        .body as { order: WaiterOrderDetail }
      await decide(
        cashier,
        cancellationIdOf(await requestCancellation(waiter, detail.order, { quantity: 1 })),
        'approve',
      )

      const { ticket } = await queueTicket(bar, 'BAR', ticketId)
      expect(ticket!.status).toBe('PREPARING')
      expect(ticket!.lines[0]).toMatchObject({ quantity: 2, cancelledQuantity: 1, originalQuantity: 3 })
    })

    it('hàng đợi tự cập nhật: con trỏ thay đổi nên Bar/Bếp không phải tải lại tay', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const ticketId = barTicket(order).ticketId

      const before = await queueTicket(bar, 'BAR', ticketId)
      await decide(cashier, cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1 })), 'approve')
      const after = await queueTicket(bar, 'BAR', ticketId)

      // `changeCursor` là `venues.change_seq`, cũng là thứ đẩy sự kiện
      // `floor-changed` trên SSE mà màn hàng đợi đang nghe. Nó tiến nghĩa là
      // máy của quầy được đánh thức, không phải chờ ai bấm tải lại.
      expect(BigInt(after.snapshot.changeCursor)).toBeGreaterThan(BigInt(before.snapshot.changeCursor))
      expect(after.ticket!.lines[0]!.quantity).toBe(2)
    })

    it('lịch sử phiếu đã hoàn thành cũng ghi phần còn lại, không ghi số gốc', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)
      const ticketId = barTicket(order).ticketId

      await decide(cashier, cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1 })), 'approve')

      // Đưa phiếu tới COLLECTED để nó rời hàng đợi và vào lịch sử. Version đọc
      // lại từ snapshot vì lần duyệt hủy vừa rồi đã tăng version của phiếu.
      let version = (await queueTicket(bar, 'BAR', ticketId)).ticket!.version
      for (const toStatus of ['ACCEPTED', 'PREPARING', 'READY'] as const) {
        version = await advanceBarTicket(bar, ticketId, toStatus, version)
      }
      const collected = await send(bar, 'post', `/api/v1/preparation/bar/tickets/${ticketId}/transition`, {
        toStatus: 'COLLECTED', expectedVersion: version, idempotencyKey: idem(),
      })
      expect(collected.status, JSON.stringify(collected.body)).toBe(200)

      expect((await queueTicket(bar, 'BAR', ticketId)).ticket).toBeUndefined()
      const history = await historyTicket(bar, 'BAR', ticketId)
      expect(history!.lines[0]).toMatchObject({ quantity: 2, cancelledQuantity: 1, originalQuantity: 3 })
    })

    it('một lần từ chối không trừ gì trên phiếu', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const bar = await signIn('module5_bar', 'preparation')
      const order = await createOrder(waiter, seeded)

      await decide(cashier, cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1 })), 'reject')

      const { ticket } = await queueTicket(bar, 'BAR', barTicket(order).ticketId)
      expect(ticket!.lines[0]).toMatchObject({ quantity: 3, cancelledQuantity: 0, originalQuantity: 3 })
    })
  })

  /**
   * L5 (phần backend) — dòng món mang theo lần từ chối gần nhất.
   *
   * API chi tiết đơn trước đây chỉ join yêu cầu `PENDING`, nên một lần từ chối
   * không để lại dấu vết nào ở phía Phục vụ: yêu cầu biến mất và người gửi
   * thường bấm xin hủy lại. Khung cảnh báo đỏ là việc của Giai đoạn 3; ở đây chỉ
   * có hợp đồng dữ liệu.
   */
  describe('8. L5 — lần từ chối gần nhất của dòng món', () => {
    async function detailOf(session: Session, orderId: number): Promise<WaiterOrderDetail> {
      const response = await read(session, `/api/v1/waiter/orders/${orderId}`)
      expect(response.status, JSON.stringify(response.body)).toBe(200)
      return (response.body as { order: WaiterOrderDetail }).order
    }

    it('trả người từ chối, thời điểm, lý do và ghi chú quyết định', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)

      const cancellationId = cancellationIdOf(
        await requestCancellation(waiter, order, { quantity: 2, reason: 'Khách đổi sang bia' }),
      )
      await decide(cashier, cancellationId, 'reject', 1, 'Món đã rót xong, không hủy được')

      const detail = await detailOf(waiter, order.orderId)
      expect(detail.lines[0]!.pendingCancellation).toBeNull()
      const rejection = detail.lines[0]!.lastRejection!
      const { rejectedAt, ...rest } = rejection
      expect(rest).toEqual({
        cancellationId,
        quantity: 2,
        reason: 'Khách đổi sang bia',
        rejectedByUserId: cashierUserId,
        rejectedByDisplayName: 'module5_thungan',
        decisionNote: 'Món đã rót xong, không hủy được',
      })
      // Thời điểm là ISO-8601 UTC do server sinh, nên chỉ kiểm hình dạng.
      expect(rejectedAt).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/)
      // Dòng không bị trừ: từ chối không hủy gì.
      expect(detail.lines[0]).toMatchObject({ quantity: 3, cancelledQuantity: 0, netQuantity: 3 })
    })

    it('ghi chú trống trả về null chứ không phải chuỗi rỗng bịa ra', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)

      await decide(cashier, cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1 })), 'reject')

      expect((await detailOf(waiter, order.orderId)).lines[0]!.lastRejection!.decisionNote).toBeNull()
    })

    it('nhiều lần từ chối trên cùng dòng: chọn lần gần nhất, không nhân đôi dòng món', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)

      const first = cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1, reason: 'Lần một' }))
      await decide(cashier, first, 'reject', 1, 'Không duyệt lần một')
      const second = cancellationIdOf(await requestCancellation(waiter, order, { quantity: 2, reason: 'Lần hai' }))
      await decide(cashier, second, 'reject', 1, 'Không duyệt lần hai')

      const detail = await detailOf(waiter, order.orderId)
      // Đơn có đúng hai dòng món; hai lịch sử hủy trên một dòng không được biến
      // thành hai dòng món trên màn hình.
      expect(detail.lines).toHaveLength(2)
      expect(detail.lines[0]!.lastRejection).toMatchObject({
        cancellationId: second,
        quantity: 2,
        reason: 'Lần hai',
        decisionNote: 'Không duyệt lần hai',
      })
      // Lịch sử của lần một vẫn còn trong database.
      const [history] = await databasePool.execute<(RowDataPacket & { id: number; status: string })[]>(
        'SELECT id, status FROM sales_order_cancellations WHERE order_id = ? ORDER BY id',
        [order.orderId],
      )
      expect(history.map((row) => [Number(row.id), row.status]))
        .toEqual([[first, 'REJECTED'], [second, 'REJECTED']])
    })

    it('có yêu cầu mới đang chờ thì cảnh báo cũ không còn là trạng thái hiện hành', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)

      await decide(cashier, cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1 })), 'reject')
      const pending = cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1, reason: 'Xin lại' }))

      const detail = await detailOf(waiter, order.orderId)
      expect(detail.lines[0]!.pendingCancellation).toMatchObject({ cancellationId: pending, reason: 'Xin lại' })
      expect(detail.lines[0]!.lastRejection).toBeNull()
    })

    it('được duyệt ở lần sau thì cảnh báo từ chối cũ không còn', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)

      await decide(cashier, cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1 })), 'reject')
      const retry = await requestCancellation(waiter, await detailOf(waiter, order.orderId), { quantity: 1 })
      await decide(cashier, cancellationIdOf(retry), 'approve')

      const detail = await detailOf(waiter, order.orderId)
      expect(detail.lines[0]!.lastRejection).toBeNull()
      expect(detail.lines[0]).toMatchObject({ cancelledQuantity: 1, netQuantity: 2 })
    })

    it('đã duyệt một phần rồi lần sau bị từ chối: cảnh báo hiện, phần đã hủy giữ nguyên', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)

      await decide(cashier, cancellationIdOf(await requestCancellation(waiter, order, { quantity: 1 })), 'approve')
      const second = cancellationIdOf(
        await requestCancellation(waiter, await detailOf(waiter, order.orderId), { quantity: 1, reason: 'Xin hủy thêm' }),
      )
      await decide(cashier, second, 'reject', 1, 'Chỉ duyệt một lần')

      const detail = await detailOf(waiter, order.orderId)
      // Lần từ chối là mới nhất nên nó là trạng thái hiện hành, và phần đã hủy
      // của lần duyệt trước không bị cảnh báo này xoá đi.
      expect(detail.lines[0]!.lastRejection).toMatchObject({ cancellationId: second, reason: 'Xin hủy thêm' })
      expect(detail.lines[0]).toMatchObject({ cancelledQuantity: 1, netQuantity: 2 })
    })

    it('hai dòng trong một đơn mang hai cảnh báo riêng', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const cashier = await signIn('module5_thungan', 'cashier')
      const order = await createOrder(waiter, seeded)

      const barLine = cancellationIdOf(
        await requestCancellation(waiter, order, { lineNo: 1, quantity: 1, reason: 'Dòng Bar' }),
      )
      await decide(cashier, barLine, 'reject', 1, 'Ghi chú dòng Bar')
      const kitchenLine = cancellationIdOf(
        await requestCancellation(waiter, order, { lineNo: 2, quantity: 1, reason: 'Dòng Bếp' }),
      )
      await decide(cashier, kitchenLine, 'reject', 1, 'Ghi chú dòng Bếp')

      const detail = await detailOf(waiter, order.orderId)
      expect(detail.lines).toHaveLength(2)
      expect(detail.lines[0]!.lastRejection).toMatchObject({ cancellationId: barLine, reason: 'Dòng Bar' })
      expect(detail.lines[1]!.lastRejection).toMatchObject({ cancellationId: kitchenLine, reason: 'Dòng Bếp' })
    })

    it('lần từ chối ở địa điểm khác không lọt vào đơn của địa điểm này', async () => {
      const seeded = await seedCatalog()
      const waiter = await signIn('module5_phucvu', 'waiter')
      const order = await createOrder(waiter, seeded)

      // Dựng bằng SQL vì không có đường nào qua HTTP để tạo nó — và đó chính là
      // điều cần kiểm. `line_id` là khoá chính nên hai địa điểm không thể dùng
      // chung một dòng món; bài test này khẳng định tên người duyệt và ghi chú
      // quyết định của venue khác không xuất hiện trong payload của venue này,
      // và đơn của venue khác thì không đọc được.
      const foreignCategory = await insertMenuCategory(otherVenueId, 'FOREIGN_L5')
      const foreignItem = await insertMenuItem({
        venueId: otherVenueId, categoryId: foreignCategory, code: 'FOREIGN_L5', name: 'Foreign secret L5',
        verifiedByUserId: actor.userId,
      })
      const foreignVariant = await insertMenuVariant({
        venueId: otherVenueId, itemId: foreignItem, code: 'GLASS', unit: 'GLASS',
      })
      const foreignPrice = await insertMenuPrice(otherVenueId, foreignVariant, 777_000)
      const [foreignVisit] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO visits (organization_id, venue_id, origin, guest_count, started_at, business_date,
           created_by_user_id)
         VALUES (?, ?, 'WALK_IN', 2, UTC_TIMESTAMP(3), ?, ?)`,
        [actor.organizationId, otherVenueId, businessDate, actor.userId],
      )
      const foreignVisitId = Number(foreignVisit.insertId)
      const [foreignOrder] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO sales_orders (organization_id, venue_id, visit_id, visit_sequence, business_date,
           ordered_by_user_id, ordered_by_membership_id, line_count, item_count, total_amount_vnd)
         VALUES (?, ?, ?, 1, ?, ?, ?, 1, 1, 777000)`,
        [actor.organizationId, otherVenueId, foreignVisitId, businessDate, actor.userId, actor.membershipId],
      )
      const foreignOrderId = Number(foreignOrder.insertId)
      const [foreignLine] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO sales_order_lines (organization_id, venue_id, order_id, line_no, menu_item_id,
           menu_item_variant_id, price_id, price_version, item_code, item_name, variant_display_name, unit_code,
           preparation_station, unit_price_vnd, quantity)
         VALUES (?, ?, ?, 1, ?, ?, ?, 1, 'FOREIGN_L5', 'Foreign secret L5', 'Ly', 'GLASS', 'BAR', 777000, 1)`,
        [actor.organizationId, otherVenueId, foreignOrderId, foreignItem, foreignVariant, foreignPrice],
      )
      await databasePool.execute(
        `INSERT INTO sales_order_cancellations (organization_id, venue_id, visit_id, order_id, line_id, line_no,
           quantity, reason, policy, status, station, ticket_status_at_request, requested_by_user_id,
           requested_by_membership_id, decided_by_user_id, decided_at, decision_note)
         VALUES (?, ?, ?, ?, ?, 1, 1, 'Foreign reason L5', 'STANDARD', 'REJECTED', 'BAR', 'SUBMITTED', ?, ?, ?,
           UTC_TIMESTAMP(3), 'Foreign decision note L5')`,
        [actor.organizationId, otherVenueId, foreignVisitId, foreignOrderId, Number(foreignLine.insertId),
          actor.userId, actor.membershipId, actor.userId],
      )

      const detail = await detailOf(waiter, order.orderId)
      expect(detail.lines.every((line) => line.lastRejection === null)).toBe(true)
      const serialized = JSON.stringify(detail)
      expect(serialized).not.toContain('Foreign reason L5')
      expect(serialized).not.toContain('Foreign decision note L5')
      expect(serialized).not.toContain('Foreign secret L5')

      // Và đơn của địa điểm khác không đọc được bằng phiên này.
      expect((await read(waiter, `/api/v1/waiter/orders/${foreignOrderId}`)).status).toBe(404)
    })
  })

  it('luồng nghiệm thu 29 bước giữ đúng Phiên, số lượng, người gọi, người duyệt và audit', async () => {
    const checkpoints: string[] = []
    const mark = (label: string) => checkpoints.push(label)

    const seeded = await seedCatalog()
    mark('Lễ tân mở bàn')
    const waiter = await signIn('module5_phucvu', 'waiter')
    mark('Phục vụ đăng nhập')
    expect((await read(waiter, `/api/v1/waiter/visits/${seeded.visitId}/orders`)).status).toBe(200)
    mark('Phục vụ thấy Phiên mở')

    let order = await createOrder(waiter, seeded)
    expect(order.status).toBe('SUBMITTED')
    mark('Gửi đơn')
    expect(order.orderedByUserId).toBe(waiterUserId)
    mark('Ghi đúng người gọi')
    const initialBarTicket = order.tickets.find((ticket) => ticket.station === 'BAR')!
    const initialKitchenTicket = order.tickets.find((ticket) => ticket.station === 'KITCHEN')!
    expect(initialBarTicket).toBeDefined()
    mark('Sinh phiếu Bar')
    expect(initialKitchenTicket).toBeDefined()
    mark('Sinh phiếu Bếp')

    const adjusted = await send(waiter, 'patch', `/api/v1/waiter/orders/${order.orderId}/lines/1`, {
      expectedLineVersion: order.lines[0]!.lineVersion,
      quantity: 4,
      idempotencyKey: idem(),
    })
    expect(adjusted.status, JSON.stringify(adjusted.body)).toBe(200)
    mark('Sửa số lượng')
    order = (adjusted.body as { order: WaiterOrderDetail }).order
    expect(order.lines[0]).toMatchObject({ quantity: 4, netQuantity: 4 })
    mark('Đọc lại số lượng mới')

    const firstRequest = await requestCancellation(waiter, order, {
      lineNo: 1, quantity: 1, reason: 'Khách bớt một ly',
    })
    expect(firstRequest.status).toBe(201)
    mark('Gửi yêu cầu hủy thứ nhất')
    const secondRequest = await requestCancellation(waiter, order, {
      lineNo: 2, quantity: 1, reason: 'Khách xin bỏ món ăn',
    })
    expect(secondRequest.status).toBe(201)
    mark('Gửi yêu cầu hủy thứ hai')
    const cashier = await signIn('module5_thungan', 'cashier')
    const pending = await read(cashier, '/api/v1/orders/cancellations?status=PENDING')
    expect((pending.body as CancellationQueueView).pendingCount).toBe(2)
    mark('Thu ngân thấy hai yêu cầu')
    await decide(cashier, cancellationIdOf(firstRequest), 'approve', 1, 'Đồng ý bớt một ly')
    mark('Thu ngân duyệt một')
    await decide(cashier, cancellationIdOf(secondRequest), 'reject', 1, 'Món ăn đã xác nhận')
    mark('Thu ngân từ chối một')

    const refreshedOrder = await read(waiter, `/api/v1/waiter/orders/${order.orderId}`)
    expect(refreshedOrder.status).toBe(200)
    order = (refreshedOrder.body as { order: WaiterOrderDetail }).order
    expect(order.lines[0]).toMatchObject({ cancelledQuantity: 1, netQuantity: 3 })
    mark('Phục vụ thấy phần đã hủy')
    expect(order.lines[1]!.lastRejection).toMatchObject({
      rejectedByUserId: cashierUserId,
      rejectedByDisplayName: 'module5_thungan',
      decisionNote: 'Món ăn đã xác nhận',
    })
    mark('Phục vụ thấy rejection')
    const bar = await signIn('module5_bar', 'preparation')
    const kitchen = await signIn('module5_bep', 'preparation')
    const barProjection = await queueTicket(bar, 'BAR', initialBarTicket.ticketId)
    expect(barProjection.ticket?.lines[0]).toMatchObject({ quantity: 3, cancelledQuantity: 1, originalQuantity: 4 })
    mark('Bar thấy số lượng mới')
    const kitchenProjection = await queueTicket(kitchen, 'KITCHEN', initialKitchenTicket.ticketId)
    expect(kitchenProjection.ticket?.lines[0]).toMatchObject({ quantity: 1, cancelledQuantity: 0, originalQuantity: 1 })
    mark('Bếp giữ số lượng bị từ chối')

    const transition = async (
      session: Session,
      station: 'bar' | 'kitchen',
      ticketId: number,
      toStatus: 'ACCEPTED' | 'PREPARING' | 'READY',
    ) => {
      const current = await ticketRow(ticketId)
      const response = await send(session, 'post', `/api/v1/preparation/${station}/tickets/${ticketId}/transition`, {
        toStatus,
        expectedVersion: current.version,
        idempotencyKey: idem(),
      })
      expect(response.status, JSON.stringify(response.body)).toBe(200)
    }

    await transition(bar, 'bar', initialBarTicket.ticketId, 'ACCEPTED')
    mark('Bar tiếp nhận')
    await transition(bar, 'bar', initialBarTicket.ticketId, 'PREPARING')
    mark('Bar bắt đầu làm')
    await transition(bar, 'bar', initialBarTicket.ticketId, 'READY')
    mark('Bar hoàn thành')
    await transition(kitchen, 'kitchen', initialKitchenTicket.ticketId, 'ACCEPTED')
    mark('Bếp tiếp nhận')
    await transition(kitchen, 'kitchen', initialKitchenTicket.ticketId, 'PREPARING')
    mark('Bếp bắt đầu làm')
    await transition(kitchen, 'kitchen', initialKitchenTicket.ticketId, 'READY')
    mark('Bếp hoàn thành')

    const [visitRows] = await databasePool.execute<(RowDataPacket & { version: number })[]>(
      'SELECT version FROM visits WHERE venue_id = ? AND id = ?',
      [actor.venueId, seeded.visitId],
    )
    const moved = await send(waiter, 'post', `/api/v1/visits/${seeded.visitId}/move`, {
      version: Number(visitRows[0]!.version),
      tableIds: [secondTableId],
    })
    expect(moved.status, JSON.stringify(moved.body)).toBe(200)
    expect((moved.body as { visit: { id: number } }).visit.id).toBe(seeded.visitId)
    mark('Đổi bàn giữ nguyên Phiên')

    const bartender = await signIn('module5_bar', 'waiter')
    const bartenderOrder = await createOrder(bartender, seeded, 1)
    expect(bartenderOrder).toMatchObject({ orderedByUserId: barUserId, orderedByDisplayName: 'module5_bar' })
    mark('Bartender gọi món đứng tên mình')
    expect((await read(bartender, '/api/v1/orders/cancellations?status=PENDING')).status).toBe(403)
    mark('Bartender không duyệt hủy')

    const finalViewResponse = await read(waiter, `/api/v1/waiter/visits/${seeded.visitId}/orders`)
    const finalView = finalViewResponse.body as WaiterOrderListView
    expect(finalView.orderCount).toBe(2)
    expect(finalView.netAmountVnd).toBe(finalView.totalAmountVnd - finalView.cancelledAmountVnd)
    expect(new Set(finalView.orders.map((entry) => entry.orderedByUserId))).toEqual(new Set([waiterUserId, barUserId]))
    mark('Đối chiếu tổng tiền và người gọi')
    const createdAudit = await auditRows('SALES_ORDER_CREATED')
    expect(new Set(createdAudit.map((entry) => Number(entry.actor_user_id)))).toEqual(new Set([waiterUserId, barUserId]))
    expect(Number((await auditRows('SALES_ORDER_CANCELLATION_APPROVED'))[0]?.actor_user_id)).toBe(cashierUserId)
    expect(Number((await auditRows('SALES_ORDER_CANCELLATION_REJECTED'))[0]?.actor_user_id)).toBe(cashierUserId)
    mark('Đối chiếu người duyệt và audit')

    expect(checkpoints).toHaveLength(29)
  })
})
