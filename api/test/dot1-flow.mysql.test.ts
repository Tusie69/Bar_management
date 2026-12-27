/**
 * Đợt 1 — kịch bản liên nhóm: lượt khách → món → hai quầy → huỷ → bill → thu tiền → trả bàn → đối soát.
 *
 * Mỗi quán chạy một bản API riêng (đúng ORGANIZATION_ID/VENUE_ID của nó) trên cùng một database, như khi triển khai.
 * Mọi thao tác đi qua HTTP bằng tài khoản đúng vai trò; SQL chỉ dùng để dựng dữ liệu, dựng bill lệch và kiểm kết quả.
 *
 * Tên test bắt đầu bằng mã nhóm chịu trách nhiệm khi đỏ: [A1] lượt khách, [A2] món, [A3] bill, [A4] đối soát.
 * Test đỏ trên một nhánh là việc còn thiếu của nhóm đó, đừng nới điều kiện cho xanh.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import type { Express } from 'express'
import type { Pool, RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const clock = vi.hoisted(() => ({ now: '2030-10-24T23:30:00+07:00' }))
vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date(clock.now),
}))

import { hashPassword } from '../src/auth/password.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { provisionVenue, type VenueData } from '../src/database/provision-venue.js'
import { runBusinessDayEndSweep } from '../src/modules/visits/business-day.worker.js'
import { businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const nextDate = '2030-10-25'
const PASSWORD = 'mat-khau-chi-dung-cho-test-2030'
const VENUES = [{ id: 1, name: '21GAM' }, { id: 11, name: 'MID9' }, { id: 12, name: 'Blank' }] as const
const ROLES = {
  reception: ['RECEPTIONIST', 'receptionist'], waiter: ['WAITER', 'waiter'], bar: ['BAR', 'preparation'],
  kitchen: ['KITCHEN', 'preparation'], cashier: ['CASHIER', 'cashier'], cashier2: ['CASHIER', 'cashier'], owner: ['OWNER', 'admin'],
} as const
type VenueId = (typeof VENUES)[number]['id']
type RoleName = keyof typeof ROLES
type Method = 'get' | 'post' | 'put'

interface Line { lineNo: number; lineVersion: number; quantity: number }
interface Order { orderId: number; lines: Line[] }
interface Bill { id: number; billCode: string; status: string; subtotalVnd: number; vatVnd: number; totalVnd: number }
interface Payment { payment: { id: number; status: string }; settlement: { visitId: number } | null }

const apps = new Map<VenueId, { app: Express; pool: Pool }>()
let passwordHash: string

async function rows<T>(sql: string, values: (string | number)[] = []): Promise<(RowDataPacket & T)[]> {
  return (await databasePool.execute<(RowDataPacket & T)[]>(sql, values))[0]
}
const codeOf = (response: { body: unknown }) => (response.body as { error?: { code?: string } }).error?.code
function ok<T>(response: request.Response, status = 201): T {
  expect(response.status, JSON.stringify(response.body)).toBe(status)
  return response.body as T
}

/** Một quán đang chạy: bàn, menu và phiên đăng nhập của từng vai trò. */
class Venue {
  readonly id: VenueId
  tables: number[] = []
  private menu!: Record<'BAR' | 'KITCHEN', { variantId: number; priceId: number }>
  private sessions = new Map<RoleName, Promise<{ agent: ReturnType<typeof request.agent>; csrf: string }>>()

  constructor(id: VenueId) { this.id = id }

  async seed(): Promise<void> {
    await databasePool.execute('UPDATE venues SET vat_rate_basis_points = 800 WHERE id = ?', [this.id])
    for (const [index, [name, [role]]] of Object.entries(ROLES).entries()) {
      const id = 20_000 + this.id * 100 + index
      await databasePool.execute('INSERT INTO users (id, username, display_name, password_hash) VALUES (?, ?, ?, ?)',
        [id, `v${this.id}_${name}`, `${name} ${this.id}`, passwordHash])
      await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, ?)', [id, this.id, id])
      await databasePool.execute(
        'INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id) SELECT ?, ?, id, ? FROM roles WHERE code = ?',
        [this.id, id, this.id, role])
    }
    const categoryId = await insertMenuCategory(this.id, 'THU')
    const item = async (station: 'BAR' | 'KITCHEN', amount: number) => {
      const itemId = await insertMenuItem({
        venueId: this.id, categoryId, code: `MON_${station}`, name: `Món ${station}`, station, verifiedByUserId: 20_000 + this.id * 100,
      })
      const variantId = await insertMenuVariant({ venueId: this.id, itemId, code: 'GLASS', unit: 'GLASS' })
      return { variantId, priceId: await insertMenuPrice(this.id, variantId, amount) }
    }
    this.menu = { BAR: await item('BAR', 40_000), KITCHEN: await item('KITCHEN', 60_000) }
    for (const [key, value] of [['bank_bin', '970407'], ['account_number', '0000000000'], ['account_name', 'TAI KHOAN THU']]) {
      await databasePool.execute(
        'INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES (?, ?, ?, CAST(? AS JSON))',
        [this.id, this.id, `payment.vietqr.${key}`, JSON.stringify(value)])
    }
    this.tables = (await rows<{ id: number }>(
      "SELECT id FROM dining_tables WHERE venue_id = ? AND kind = 'TABLE' AND status = 'ACTIVE' AND capacity >= 2 ORDER BY id LIMIT 4", [this.id],
    )).map((row) => Number(row.id))
  }

  /** Gửi như trình duyệt: đủ Origin, CSRF, khoá chống lặp ở header và trong thân. */
  async as(role: RoleName, method: Method, path: string, body: object = {}, key: string = randomUUID()): Promise<request.Response> {
    let session = this.sessions.get(role)
    if (!session) {
      session = (async () => {
        const agent = request.agent(apps.get(this.id)!.app)
        const response = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin)
          .send({ username: `v${this.id}_${role}`, password: PASSWORD, portal: ROLES[role][1] })
        return { agent, csrf: ok<{ csrfToken: string }>(response, 200).csrfToken }
      })()
      this.sessions.set(role, session)
    }
    const { agent, csrf } = await session
    const call = agent[method](`/api/v1${path}`).set('Origin', env.webOrigin)
    return method === 'get'
      ? call
      : call.set('X-CSRF-Token', csrf).set('Idempotency-Key', key).send({ ...body, idempotencyKey: key })
  }

  async cookie(role: RoleName): Promise<string> {
    const response = await request(apps.get(this.id)!.app).post('/api/v1/auth/login').set('Origin', env.webOrigin)
      .send({ username: `v${this.id}_${role}`, password: PASSWORD, portal: ROLES[role][1] })
    ok(response, 200)
    return (response.headers['set-cookie'] as unknown as string[]).map((value) => value.split(';')[0]).join('; ')
  }

  /** MID9 và Blank bắt buộc quốc tịch; form của 21GAM không gửi. */
  get mix(): object {
    return this.id === 1 ? {} : { guestMix: { local: 2, russian: 0, european: 0, asian: 0, foreignUnknown: 0 } }
  }
  async seat(index: number, date = businessDate): Promise<number> {
    return ok<{ visitId: number }>(await this.as('reception', 'post', '/bookings/walk-ins', {
      partySize: 2, businessDate: date, tableIds: [this.tables[index]!], ...this.mix,
    })).visitId
  }
  async group(guestName: string): Promise<number> {
    return ok<{ visitId: number }>(await this.as('reception', 'post', '/social/groups', { partySize: 2, guestName, ...this.mix })).visitId
  }
  send(visitId: number, items: Partial<Record<'BAR' | 'KITCHEN', number>>, key?: string, role: RoleName = 'waiter') {
    return this.as(role, 'post', '/waiter/orders', {
      visitId,
      lines: Object.entries(items).map(([station, quantity]) => ({ ...this.menu[station as 'BAR' | 'KITCHEN'], priceVersion: 1, quantity })),
    }, key)
  }
  async order(visitId: number, items: Partial<Record<'BAR' | 'KITCHEN', number>>): Promise<Order> {
    return ok<{ order: Order }>(await this.send(visitId, items)).order
  }
  cancel(role: RoleName, orderId: number, line: Line, extra: object = {}) {
    return this.as(role, 'post', `/waiter/orders/${orderId}/lines/${line.lineNo}/cancellations`, {
      direct: true, expectedLineVersion: line.lineVersion, quantity: line.quantity, reason: 'Khách đổi ý (test)', ...extra,
    })
  }
  /** Bản cũ còn bước duyệt: duyệt luôn để kịch bản đi tiếp. Việc phải huỷ được ngay có test riêng. */
  async approvePending(): Promise<void> {
    for (const row of await rows<{ id: number; version: number }>(
      "SELECT id, version FROM sales_order_cancellations WHERE venue_id = ? AND status = 'PENDING'", [this.id])) {
      await this.as('cashier', 'post', `/orders/cancellations/${row.id}/approve`, { expectedVersion: Number(row.version) })
    }
  }
  /** Quầy đi hết ba bước cho mọi phiếu đang chờ, trả về số phiếu đã làm. */
  async cook(name: 'bar' | 'kitchen', role: RoleName = name): Promise<number> {
    const station = name.toUpperCase()
    const { tickets } = ok<{ tickets: { ticketId: number; version: number; status: string }[] }>(
      await this.as(role, 'get', `/preparation/${station}/tickets`), 200)
    const open = tickets.filter((ticket) => ticket.status === 'SUBMITTED')
    for (const ticket of open) {
      for (const [step, toStatus] of ['ACCEPTED', 'PREPARING', 'READY'].entries()) {
        ok(await this.as(role, 'post', `/preparation/${station}/tickets/${ticket.ticketId}/transition`,
          { toStatus, expectedVersion: ticket.version + step }), 200)
      }
    }
    return open.length
  }
  async bill(visitId: number, role: RoleName = 'cashier'): Promise<Bill> {
    return ok<{ bill: Bill }>(await this.as(role, 'post', '/bills', { visitId })).bill
  }
  payCash(bill: Bill, role: RoleName = 'cashier', key?: string) {
    return this.as(role, 'post', `/bills/${bill.id}/payments`, { method: 'CASH', tenderedAmountVnd: bill.totalVnd }, key)
  }
  async payTransfer(bill: Bill): Promise<void> {
    const pending = ok<Payment>(await this.as('cashier', 'post', `/bills/${bill.id}/payments`, { method: 'BANK_TRANSFER' }))
    expect(pending.payment.status).toBe('PENDING')
    ok(await this.as('cashier', 'post', `/bills/${bill.id}/payments/${pending.payment.id}/confirm`, { observedTransfer: true }), 200)
  }
  async reconciliation(date = businessDate) {
    return ok<import('../src/modules/reports/report.repository.js').DailyReconciliation>(
      await this.as('owner', 'get', `/reports/reconciliation?date=${date}`), 200)
  }
  async visit(id: number) {
    return (await rows<{ ended_at: Date | null; version: number }>('SELECT ended_at, version FROM visits WHERE id = ?', [id]))[0]!
  }
  /** Lượt đang giữ bàn, đọc từ màn Lễ tân và màn Phục vụ. */
  async claims(tableIndex: number): Promise<(number | null)[]> {
    const read = async (role: RoleName, path: string) => {
      const { tables } = ok<{ tables: { tableId: number; claim: { visitId: number | null } | null }[] }>(
        await this.as(role, 'get', `${path}?date=${businessDate}`), 200)
      return tables.find((table) => table.tableId === this.tables[tableIndex])!.claim?.visitId ?? null
    }
    return [await read('reception', '/tables'), await read('waiter', '/tables/service')]
  }
}

mysqlDescribe('Đợt 1 — kịch bản liên nhóm trên ba quán (MySQL)', () => {
  const venues = {} as Record<VenueId, Venue>

  beforeAll(async () => {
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
  beforeEach(async () => {
    clock.now = '2030-10-24T23:30:00+07:00'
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
    for (const { id } of VENUES) {
      venues[id] = new Venue(id)
      await venues[id].seed()
    }
  }, 60_000)
  afterAll(async () => {
    await clearFixture()
    for (const { pool } of apps.values()) await pool.end()
    await databasePool.end()
  })

  describe.each(VENUES)('$name', ({ id }) => {
    const at = () => venues[id]

    it('[A1+A2+A3+A4] cả ca của một bàn: gửi trùng, hai quầy, huỷ hai món, hai máy cùng thu, trả bàn, đối soát', async () => {
      const venue = at()
      const visitId = await venue.seat(0)
      expect(await venue.claims(0)).toEqual([visitId, visitId])

      // Ba đơn, mỗi đơn bấm hai lần cùng khoá; máy nào báo đang xử lý thì gửi lại như ứng dụng làm khi mất mạng.
      const orders: Order[] = []
      for (const items of [{ BAR: 1, KITCHEN: 1 }, { BAR: 1 }, { KITCHEN: 1 }]) {
        const key = randomUUID()
        const both = await Promise.all([venue.send(visitId, items, key), venue.send(visitId, items, key)])
        for (const response of both) if (response.status !== 201) expect(codeOf(response)).toBe('IDEMPOTENCY_IN_PROGRESS')
        orders.push(ok<{ order: Order }>(await venue.send(visitId, items, key)).order)
      }
      expect(await rows('SELECT id FROM sales_orders WHERE visit_id = ?', [visitId])).toHaveLength(3)
      expect(await Promise.all([venue.cook('bar'), venue.cook('kitchen')])).toEqual([2, 2])

      // Hai món đã làm xong bị huỷ: một ở Bar, một ở Bếp. Bản cũ thì huỷ món đã xong cần Chủ quán, nên thử lần lượt.
      for (const order of orders.slice(1)) {
        const response = await venue.cancel('waiter', order.orderId, order.lines[0]!, { acknowledgeWaste: true })
        if (response.status !== 201) ok(await venue.cancel('owner', order.orderId, order.lines[0]!, { acknowledgeWaste: true }))
        await venue.approvePending()
      }
      const bill = await venue.bill(visitId)
      expect(bill).toMatchObject({ subtotalVnd: 100_000, vatVnd: 8_000, totalVnd: 108_000 })
      expect(await venue.reconciliation()).toMatchObject({ outstandingVnd: 108_000, unbilledVnd: 0, collectedVnd: 0 })

      const keys = [randomUUID(), randomUUID()]
      const paid = await Promise.all([venue.payCash(bill, 'cashier', keys[0]), venue.payCash(bill, 'cashier2', keys[1])])
      expect(paid.map((response) => response.status).sort()).toEqual([201, 409])
      const winner = paid[0].status === 201 ? 0 : 1
      // Mất phản hồi rồi gửi lại: nhận đúng giao dịch cũ.
      const again = await venue.payCash(bill, winner === 0 ? 'cashier' : 'cashier2', keys[winner])
      expect(ok<Payment>(again).payment.id).toBe((paid[winner].body as Payment).payment.id)
      expect(await rows("SELECT id FROM bill_payments WHERE bill_id = ? AND status = 'CAPTURED'", [bill.id])).toHaveLength(1)

      expect((await venue.visit(visitId)).ended_at).not.toBeNull()
      expect(await venue.claims(0)).toEqual([null, null])
      expect(await venue.reconciliation()).toMatchObject({
        expectedVnd: 108_000, collectedVnd: 108_000, differenceVnd: 0, mismatchCount: 0, openBillCount: 0, receivableVnd: 108_000, unbilledVisits: [],
      })
      await venue.seat(0)
    })

    it('[A4] một Lễ tân được tích đủ quyền làm trọn ca thay Phục vụ, Pha chế, Bếp và Thu ngân', async () => {
      const v = at()
      const visitId = await v.seat(0)
      expect((await v.send(visitId, { BAR: 1 }, undefined, 'reception')).status).toBe(403)

      // Đúng bộ mã mà nút "Tích đủ quyền trong ca" gửi lên: quyền gốc của bốn vai kia.
      const codes = await rows<{ code: string }>(
        `SELECT DISTINCT p.code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
           JOIN permissions p ON p.id = rp.permission_id
          WHERE r.code IN ('WAITER', 'BAR', 'KITCHEN', 'CASHIER')`)
      const { accounts } = ok<{ accounts: { id: number; username: string; version: number }[] }>(
        await v.as('owner', 'get', '/accounts'), 200)
      const reception = accounts.find((account) => account.username === `v${v.id}_reception`)!
      ok(await v.as('owner', 'post', `/accounts/${reception.id}/permissions`, {
        version: reception.version, permissions: Object.fromEntries(codes.map(({ code }) => [code, true])),
      }), 200)

      ok(await v.send(visitId, { BAR: 1, KITCHEN: 1 }, undefined, 'reception'))
      expect(await v.cook('bar', 'reception')).toBe(1)
      expect(await v.cook('kitchen', 'reception')).toBe(1)
      const bill = await v.bill(visitId, 'reception')
      expect(ok<Payment>(await v.payCash(bill, 'reception')).payment.status).toBe('CAPTURED')
    })

    it('[A3] tạm tính trả tiền món trước VAT để màn Phục vụ hiển thị', async () => {
      const venue = at()
      const visitId = await venue.seat(0)
      await venue.order(visitId, { BAR: 1, KITCHEN: 1 })
      const { bill } = ok<{ bill: { subtotalVnd: number } }>(
        await venue.as('waiter', 'get', `/waiter/visits/${visitId}/bill`), 200)
      expect(bill.subtotalVnd).toBe(100_000)
    })

    it.each(['waiter', 'bar', 'kitchen', 'cashier'] as const)('[A2] Q19: %s huỷ món trực tiếp, không chờ duyệt', async (role) => {
      const venue = at()
      const visitId = await venue.seat(0)
      const order = await venue.order(visitId, role === 'kitchen' ? { KITCHEN: 1 } : { BAR: 1 })
      ok(await venue.cancel(role, order.orderId, order.lines[0]!))
      expect(await rows('SELECT net_quantity FROM sales_order_lines WHERE order_id = ?', [order.orderId])).toEqual([{ net_quantity: 0 }])
      expect(await venue.reconciliation()).toMatchObject({ unbilledVnd: 0, receivableVnd: 0 })
    })

    it('[A2] Lễ tân không huỷ được món; Bếp không huỷ được món của Bar', async () => {
      const venue = at()
      const order = await venue.order(await venue.seat(0), { BAR: 1 })
      for (const role of ['reception', 'kitchen'] as const) {
        expect((await venue.cancel(role, order.orderId, order.lines[0]!)).status, role).toBeGreaterThanOrEqual(403)
      }
      await venue.approvePending()
      expect(await rows('SELECT net_quantity FROM sales_order_lines WHERE order_id = ?', [order.orderId])).toEqual([{ net_quantity: 1 }])
    })

    it('[A2+A3] huỷ món khi bill đã xuất nhưng chưa thu: món rời khỏi tiền phải thu, không thu được số cũ', async () => {
      const venue = at()
      const visitId = await venue.seat(0)
      const order = await venue.order(visitId, { BAR: 1, KITCHEN: 1 })
      const bill = await venue.bill(visitId)
      const kitchen = (await rows<{ line_no: number }>(
        "SELECT line_no FROM sales_order_lines WHERE order_id = ? AND preparation_station = 'KITCHEN'", [order.orderId]))[0]!
      ok(await venue.cancel('waiter', order.orderId, order.lines.find((line) => line.lineNo === Number(kitchen.line_no))!))

      expect((await venue.payCash(bill)).status).toBe(409)
      expect(await rows('SELECT id FROM bill_payments WHERE bill_id = ?', [bill.id])).toEqual([])
      const { bill: renewed } = ok<{ bill: Bill }>(await venue.as('cashier', 'post', `/bills/${bill.id}/recalculate`))
      // 40.000đ + 8% = 43.200đ, làm tròn lên nghìn.
      expect(renewed.totalVnd).toBe(44_000)
      expect(await venue.reconciliation()).toMatchObject({ outstandingVnd: 44_000, openBillCount: 1, unbilledVnd: 0 })
      ok(await venue.payCash(renewed))
      expect(await venue.reconciliation()).toMatchObject({ collectedVnd: 44_000, differenceVnd: 0, mismatchCount: 0, receivableVnd: 44_000 })
      expect(await venue.claims(0)).toEqual([null, null])
    })

    it('[A2] bill đã thu: không vai nào huỷ được món hay bỏ bill, khoản đã thu giữ nguyên', async () => {
      const venue = at()
      const visitId = await venue.seat(0)
      const order = await venue.order(visitId, { BAR: 1, KITCHEN: 1 })
      const bill = await venue.bill(visitId)
      ok(await venue.payCash(bill))
      for (const role of ['waiter', 'bar', 'kitchen', 'cashier', 'owner'] as const) {
        for (const line of order.lines) {
          expect((await venue.cancel(role, order.orderId, line, { acknowledgeWaste: true })).status, role).toBeGreaterThanOrEqual(400)
        }
        expect((await venue.as(role, 'post', `/bills/${bill.id}/void`, { reason: 'thử' })).status, role).toBeGreaterThanOrEqual(400)
      }
      await venue.approvePending()
      expect(await rows('SELECT net_quantity FROM sales_order_lines WHERE order_id = ? ORDER BY line_no', [order.orderId]))
        .toEqual([{ net_quantity: 1 }, { net_quantity: 1 }])
      expect(await rows('SELECT status, total_vnd FROM bills WHERE id = ?', [bill.id])).toEqual([{ status: 'PAID', total_vnd: '108000' }])
      expect(await rows('SELECT status, amount_vnd FROM bill_payments WHERE bill_id = ?', [bill.id])).toEqual([{ status: 'CAPTURED', amount_vnd: '108000' }])
      expect(await venue.reconciliation()).toMatchObject({ collectedVnd: 108_000, differenceVnd: 0, mismatchCount: 0 })
    })

    it('[A4] ca có tiền mặt, chuyển khoản, bill chưa thu, món chưa lên bill: tổng khớp; làm lệch một bill thì chỉ đúng bill đó', async () => {
      const venue = at()
      const visits = [await venue.seat(0), await venue.seat(1), await venue.seat(2), await venue.seat(3)]
      for (const visitId of visits) await venue.order(visitId, { BAR: 1, KITCHEN: 1 })
      const cash = await venue.bill(visits[0]!)
      ok(await venue.payCash(cash))
      const transfer = await venue.bill(visits[1]!)
      await venue.payTransfer(transfer)
      const open = await venue.bill(visits[2]!)

      const clean = await venue.reconciliation()
      expect(clean).toMatchObject({
        expectedVnd: 216_000, collectedVnd: 216_000, differenceVnd: 0, mismatchCount: 0,
        openBillCount: 1, outstandingVnd: 108_000, openBills: [{ billId: open.id, visitId: visits[2] }],
        unbilledVnd: 108_000, unbilledVisits: [{ visitId: visits[3] }], receivableVnd: 432_000,
      })
      expect(clean.byMethod.map((row) => [row.method, row.capturedVnd])).toEqual([['CASH', 108_000], ['BANK_TRANSFER', 108_000]])

      await databasePool.execute('UPDATE bill_payments SET amount_vnd = amount_vnd - 8000 WHERE bill_id = ?', [transfer.id])
      expect(await venue.reconciliation()).toMatchObject({
        differenceVnd: -8_000, mismatchCount: 1,
        mismatches: [{ billId: transfer.id, billCode: transfer.billCode, reason: 'AMOUNT_MISMATCH', expectedVnd: 108_000, collectedVnd: 100_000 }],
      })
    })

    it('[A1] còn món hoặc bill chưa thu thì không đóng lượt được, bàn vẫn giữ khách', async () => {
      const venue = at()
      const visitId = await venue.seat(0)
      await venue.order(visitId, { BAR: 1 })
      const close = async () => venue.as('reception', 'post', `/visits/${visitId}/close`,
        { version: Number((await venue.visit(visitId)).version), mode: 'MANUAL', reason: 'GUEST_LEFT' })
      expect((await close()).status).toBe(409)
      const bill = await venue.bill(visitId)
      expect((await close()).status).toBe(409)
      expect(await venue.claims(0)).toEqual([visitId, visitId])
      ok(await venue.payCash(bill))
      expect(await venue.claims(0)).toEqual([null, null])
    })

    it('[A2+A3] gửi món đúng lúc thu tiền: đơn đã nhận thì lượt còn mở, đơn bị từ chối thì không để lại dấu vết', async () => {
      const venue = at()
      const visitId = await venue.seat(0)
      await venue.order(visitId, { BAR: 1 })
      const bill = await venue.bill(visitId)
      const [sent, paid] = await Promise.all([venue.send(visitId, { KITCHEN: 1 }), venue.payCash(bill)])
      ok(paid)
      const saved = await rows('SELECT id FROM sales_orders WHERE visit_id = ?', [visitId])
      const tickets = await rows('SELECT id FROM preparation_tickets WHERE venue_id = ?', [id])
      const closed = (await venue.visit(visitId)).ended_at !== null
      expect([sent.status === 201, saved.length, tickets.length, closed]).toEqual(sent.status === 201 ? [true, 2, 2, false] : [false, 1, 1, true])
      expect((await venue.reconciliation()).unbilledVisits).toHaveLength(sent.status === 201 ? 1 : 0)
    })

    describe('qua giờ cắt ca 05:00', () => {
      async function overnight() {
        const venue = at()
        const visitId = await venue.seat(0)
        await venue.order(visitId, { BAR: 1, KITCHEN: 1 })
        const bill = await venue.bill(visitId)
        clock.now = '2030-10-25T06:00:00+07:00'
        for (let sweep = 0; sweep < 2; sweep += 1) await runBusinessDayEndSweep({ organizationId: id, venueId: id, now: new Date(clock.now) })
        return { venue, visitId, bill }
      }

      it('[A4] khoản chưa thu vẫn thấy ở ngày gốc và ở ca sau, không cộng hai lần', async () => {
        const { venue, visitId } = await overnight()
        expect(await venue.reconciliation()).toMatchObject({ outstandingVnd: 108_000, openBills: [{ visitId }] })
        expect(await venue.reconciliation(nextDate)).toMatchObject({
          outstandingVnd: 0, receivableVnd: 0, earlierOpen: [{ businessDate, billCount: 1, billVnd: 108_000 }],
        })
      })

      it('[A1] Thu ngân vẫn thu được bill cũ, doanh thu về đúng ca gốc một lần', async () => {
        const { venue, visitId, bill } = await overnight()
        expect((await venue.visit(visitId)).ended_at).toBeNull()
        ok(await venue.payCash(bill))
        expect(await venue.reconciliation()).toMatchObject({ collectedVnd: 108_000, differenceVnd: 0, outstandingVnd: 0, mismatchCount: 0 })
        expect(await venue.reconciliation(nextDate)).toMatchObject({ collectedVnd: 0, expectedVnd: 0, earlierOpen: [] })
      })

      it('[A1+A3] Thu ngân ca sau tìm thấy khoản tồn ở danh sách trong ngày hoặc danh sách khoản tồn', async () => {
        const { venue, visitId } = await overnight()
        const lists = [
          await venue.as('cashier', 'get', `/bills?businessDate=${nextDate}`), await venue.as('cashier', 'get', '/bills/outstanding'),
        ]
        const found = lists.flatMap((response) => (response.body as { items?: { visitId: number }[] }).items ?? [])
        expect(found.map((item) => item.visitId)).toContain(visitId)
      })
    })
  })

  describe('khu Social', () => {
    it('[A1+A2+A3+A4] MID9: hai nhóm gọi món xen kẽ, bill riêng, chuyển bàn thật rồi vẫn thu đúng khoản', async () => {
      const venue = venues[11]
      ok(await venue.as('reception', 'put', '/settings/social', { enabled: true }), 200)
      const first = await venue.group('Nhóm thử một')
      const second = await venue.group('Nhóm thử hai')
      await venue.order(first, { BAR: 1 })
      await venue.order(second, { BAR: 2 })
      await venue.order(first, { KITCHEN: 1 })
      expect(await Promise.all([venue.cook('bar'), venue.cook('kitchen')])).toEqual([2, 1])
      expect((await venue.reconciliation()).unbilledVisits).toMatchObject([
        { visitId: first, socialLabel: 'Nhóm thử một', estimatedTotalVnd: 108_000 },
        { visitId: second, socialLabel: 'Nhóm thử hai', estimatedTotalVnd: 87_000 },
      ])

      const secondBill = await venue.bill(second)
      ok(await venue.payCash(secondBill))
      expect((await venue.visit(first)).ended_at).toBeNull()

      const firstBill = await venue.bill(first)
      expect(firstBill.totalVnd).toBe(108_000)
      ok(await venue.as('reception', 'post', `/visits/${first}/move`,
        { version: Number((await venue.visit(first)).version), tableIds: [venue.tables[0]!] }), 200)
      expect(await venue.claims(0)).toEqual([first, first])
      expect((await venue.reconciliation()).openBills).toMatchObject([{ billId: firstBill.id, visitId: first, tableCodes: [expect.not.stringMatching('SOCIAL')] }])
      await venue.payTransfer(firstBill)
      expect(await venue.claims(0)).toEqual([null, null])
      expect(await venue.reconciliation()).toMatchObject({ collectedVnd: 195_000, differenceVnd: 0, mismatchCount: 0, receivableVnd: 195_000 })
    })

    it.each([1, 12] as const)('[A1] quán %i không bật được Social', async (id) => {
      const venue = venues[id]
      expect((await venue.as('reception', 'put', '/settings/social', { enabled: true })).status).toBeGreaterThanOrEqual(400)
      expect((await venue.as('reception', 'post', '/social/groups', { partySize: 2 })).status).toBeGreaterThanOrEqual(400)
      expect(await rows("SELECT id FROM dining_tables WHERE venue_id = ? AND kind = 'SOCIAL'", [id])).toEqual([])
    })

    it('[A1] Blank: Bàn Đứng là bàn vật lý, một bàn một khách, bill như bàn thường', async () => {
      const venue = venues[12]
      const [standing] = await rows<{ id: number }>("SELECT id FROM dining_tables WHERE venue_id = 12 AND code = 'DUNG1' AND kind = 'TABLE'")
      venue.tables = [Number(standing!.id)]
      const visitId = await venue.seat(0)
      expect((await venue.as('reception', 'post', '/bookings/walk-ins',
        { partySize: 2, businessDate, tableIds: venue.tables, ...venue.mix })).status).toBe(409)
      await venue.order(visitId, { BAR: 1, KITCHEN: 1 })
      expect((await venue.reconciliation()).unbilledVisits).toMatchObject([{ tableCodes: ['DUNG1'], socialLabel: null }])
      ok(await venue.payCash(await venue.bill(visitId)))
      expect(await venue.claims(0)).toEqual([null, null])
    })
  })

  it('cách ly quán: phiên quán này bị quán kia từ chối, ID của quán khác không đọc, huỷ hay thu được', async () => {
    const home = venues[11]
    const visitId = await home.seat(0)
    const order = await home.order(visitId, { BAR: 1, KITCHEN: 1 })
    const bill = await home.bill(visitId)
    const cookie = await home.cookie('owner')
    for (const id of [1, 12] as const) {
      const other = venues[id]
      expect((await request(apps.get(id)!.app).get(`/api/v1/reports/reconciliation?date=${businessDate}`).set('Cookie', cookie)).status).toBe(401)
      const denied = [
        await other.as('owner', 'get', `/bills/${bill.id}`),
        await other.as('cashier', 'get', `/bills/session/${visitId}`),
        await other.as('waiter', 'get', `/waiter/orders/${order.orderId}`),
        await other.cancel('waiter', order.orderId, order.lines[0]!),
        await other.cancel('kitchen', order.orderId, order.lines[1]!),
        await other.as('cashier', 'post', '/bills', { visitId }),
        await other.payCash(bill),
      ]
      for (const response of denied) expect([403, 404]).toContain(response.status)
      expect(await other.reconciliation()).toMatchObject({ outstandingVnd: 0, openBillCount: 0, receivableVnd: 0, unbilledVisits: [] })
    }
    expect(await home.reconciliation()).toMatchObject({ outstandingVnd: 108_000, collectedVnd: 0 })
  })

  it('chỉ người có quyền báo cáo mở được đối soát', async () => {
    for (const role of ['reception', 'waiter', 'bar', 'kitchen', 'cashier'] as const) {
      expect((await venues[11].as(role, 'get', `/reports/reconciliation?date=${businessDate}`)).status, role).toBe(403)
    }
  })
})
