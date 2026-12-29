/** Đợt 4 · Phiên B: leader hoặc quản lý quyết định trả đồ khi chưa thu tiền. Cần migration 0107. */
import type { Response } from 'supertest'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import { get, errorCode, key, mysqlDescribe, ok, post, put, rows, type Session } from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture } from './support/integration-fixture.js'
import {
  HOA, resetLeaderFixture, submit, TABLE_A, TABLE_B, visitAt, type LeaderFixture, type MenuLine,
} from './support/leader-fixture.js'

interface Placed { orderId: number; tickets: { ticketId: number; station: string }[] }
interface Queue {
  returnKindRequired: boolean
  pendingCount: number
  decidableCount: number
  entries: { cancellationId: number; canDecide: boolean; mayUseVenueFault: boolean; unitCode: string; returnKind: string | null }[]
}

mysqlDescribe('Trả đồ khi quán bật leader duyệt đơn', () => {
  let f: LeaderFixture
  beforeAll(initializeFixture)
  beforeEach(async () => { f = await resetLeaderFixture() })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  /** Đơn đã tới quầy: leader của khu tự lên. */
  async function place(visitId: number, lines: MenuLine[], by = f.lan): Promise<Placed> {
    return (await ok<{ order: Placed }>(submit(by, visitId, lines))).order
  }
  /** Đưa phiếu Bar tới trạng thái cho trước. */
  async function brew(order: Placed, to: 'ACCEPTED' | 'READY' = 'READY'): Promise<void> {
    const { ticketId } = order.tickets.find((ticket) => ticket.station === 'BAR')!
    let version = 1
    for (const toStatus of to === 'READY' ? ['ACCEPTED', 'PREPARING', 'READY'] : ['ACCEPTED']) {
      const moved = await ok<{ ticket: { version: number } }>(post(f.bartender, `/preparation/bar/tickets/${ticketId}/transition`,
        { toStatus, expectedVersion: version, idempotencyKey: key() }))
      version = moved.ticket.version
    }
  }
  const ask = (by: Session, order: Placed, extra: object = {}, lineNo = 1) =>
    post(by, `/waiter/orders/${order.orderId}/lines/${lineNo}/cancellations`,
      { direct: true, expectedLineVersion: 1, quantity: 1, reason: 'Khách trả', idempotencyKey: key(), ...extra })
  const idOf = (response: Response) => (response.body as { cancellation: { cancellationId: number } }).cancellation.cancellationId
  const decide = (by: Session, id: number, extra: object = {}, path: 'approve' | 'reject' = 'approve') =>
    post(by, `/orders/cancellations/${id}/${path}`, { expectedVersion: 1, idempotencyKey: key(), ...extra })
  const queue = async (by: Session) => ok<Queue>(get(by, '/orders/cancellations'))
  const owed = async (visitId: number) =>
    (await ok<{ bill: { subtotalVnd: number } }>(get(f.hoa, `/waiter/visits/${visitId}/bill`))).bill.subtotalVnd
  const saved = async (id: number) => (await rows<{ status: string; kind: string | null; waste: number }>(
    'SELECT status, return_kind AS kind, waste_quantity AS waste FROM sales_order_cancellations WHERE id = ?', [id]))[0]!

  it('phục vụ, bar, thu ngân, leader khu khác bấm huỷ thẳng: chỉ thành yêu cầu chờ, tiền chưa đổi', async () => {
    const visitId = await visitAt()
    for (const by of [f.hoa, f.bartender, f.minh]) {
      const order = await place(visitId, [f.beer])
      const response = await ask(by, order)
      expect([response.status, (response.body as { cancellation: { status: string } }).cancellation.status]).toEqual([201, 'PENDING'])
    }
    // Món đã xong cũng vậy: người xin không phải xác nhận ghi hao, leader mới là người nói món ra sao.
    const ready = await place(visitId, [f.beer])
    await brew(ready)
    expect((await ask(f.hoa, ready)).body).toMatchObject({ cancellation: { status: 'PENDING' } })
    expect(await owed(visitId)).toBe(200_000)
    // Huỷ cả đơn cũng nằm chờ.
    const whole = await place(visitId, [f.beer, f.fries])
    const group = await ok<{ cancellation: { groupId: number; pendingQuantity: number } }>(post(f.hoa,
      `/waiter/orders/${whole.orderId}/cancellations`, { direct: true, reason: 'Khách về', idempotencyKey: key() }))
    expect(group.cancellation.pendingQuantity).toBe(2)
    expect(await owed(visitId)).toBe(330_000)
    // Leader duyệt cả nhóm một lần.
    await ok(post(f.lan, `/orders/cancellations/groups/${group.cancellation.groupId}/approve`,
      { returnKind: 'NOT_MADE', idempotencyKey: key() }))
    expect(await owed(visitId)).toBe(200_000)
  })

  it('sửa số lượng đơn đã gửi bị từ chối, kể cả leader; quán tắt thì sửa được như trước', async () => {
    const order = await place(await visitAt(), [f.beer])
    const adjust = (by: Session) => by.agent.patch(`/api/v1/waiter/orders/${order.orderId}/lines/1`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', by.csrfToken)
      .send({ quantity: 2, expectedLineVersion: 1, idempotencyKey: key() })
    for (const by of [f.hoa, f.lan]) {
      const response = await adjust(by)
      expect([response.status, errorCode(response)]).toEqual([409, 'ORDER_LINE_ADJUST_NEEDS_RETURN'])
    }
    await ok(put(f.owner, '/settings/leader-orders', { enabled: false }))
    expect((await adjust(f.hoa)).status).toBe(200)
  })

  /** Bảng quyết định của thiết kế. `paid`: khách còn phải trả sau quyết định, tính trên 2 chai 900.000. */
  const table = [
    { kind: 'NOT_MADE', brewed: false, by: ['lan', 'owner'], denied: ['minh', 'cashier', 'hoa'], status: 'APPROVED', paid: 900_000, waste: 0 },
    { kind: 'UNOPENED', brewed: true, by: ['lan', 'owner'], denied: ['minh', 'cashier', 'hoa'], status: 'APPROVED', paid: 900_000, waste: 0 },
    { kind: 'MADE', brewed: true, by: ['lan', 'owner'], denied: ['minh', 'cashier', 'hoa'], status: 'REJECTED', paid: 1_800_000, waste: 0 },
    { kind: 'VENUE_FAULT', brewed: true, by: ['owner'], denied: ['lan', 'minh', 'cashier', 'hoa'], status: 'APPROVED', paid: 900_000, waste: 1 },
  ] as const
  for (const billed of [false, true]) {
    it.each(table)(`$kind, ${billed ? 'sau' : 'trước'} khi xuất tạm tính`, async ({ kind, brewed, by, denied, status, paid, waste }) => {
      for (const decider of by) {
        const visitId = await visitAt(decider === 'lan' ? TABLE_A : TABLE_B)
        // Bàn B thuộc khu của Minh: ở đó Minh là leader, nên chỉ thử người bị cấm ở bàn A hoặc với món lỗi của quán.
        const order = await place(visitId, [{ ...f.wine, quantity: 2 }], decider === 'lan' ? f.lan : f.owner)
        if (brewed) await brew(order)
        const issued = billed
          ? (await ok<{ bill: BillView }>(post(f.cashier, '/bills', { visitId, idempotencyKey: key() }))).bill : null
        const asked = await ask(f.hoa, order)
        expect(asked.status, JSON.stringify(asked.body)).toBe(201)
        const id = idOf(asked)
        for (const name of denied) {
          if (decider !== 'lan' && name === 'minh' && kind !== 'VENUE_FAULT') continue
          const refused = await decide(f[name], id, { returnKind: kind })
          expect([name, refused.status]).toEqual([name, 403])
        }
        await ok(decide(f[decider], id, { returnKind: kind }))
        expect(await saved(id)).toMatchObject({ status, kind, waste })
        expect(await owed(visitId)).toBe(paid)
        if (issued) {
          // Bill đã xuất: thu theo số cũ bị chặn cho tới khi tính lại, trừ khi không bỏ món nào.
          const pay = await post(f.cashier, `/bills/${issued.id}/payments`,
            { method: 'CASH', tenderedAmountVnd: 9_000_000, idempotencyKey: key() })
          expect([pay.status, errorCode(pay)]).toEqual(status === 'APPROVED' ? [409, 'BILL_LINES_CHANGED'] : [201, undefined])
        }
      }
    })
  }

  it('leader khu mình bấm thẳng thì phải nói món ra sao, và có hiệu lực ngay', async () => {
    const visitId = await visitAt()
    const order = await place(visitId, [{ ...f.beer, quantity: 2 }])
    // Bản web cũ và màn Bar không có chỗ chọn: yêu cầu nằm lại hàng chờ, rồi duyệt thiếu lựa chọn thì bị từ chối.
    const silent = await ask(f.lan, await place(visitId, [f.fries]))
    expect(silent.body).toMatchObject({ cancellation: { status: 'PENDING' } })
    const bare = await decide(f.lan, idOf(silent))
    expect([bare.status, errorCode(bare)]).toEqual([400, 'RETURN_KIND_REQUIRED'])
    await ok(decide(f.lan, idOf(silent), { returnKind: 'NOT_MADE' }))
    const wrong = await ask(f.lan, order, { returnKind: 'SPILLED' })
    expect([wrong.status, errorCode(wrong)]).toEqual([400, 'INVALID_RETURN_KIND'])
    expect((await ask(f.lan, order, { returnKind: 'NOT_MADE' })).body).toMatchObject({ cancellation: { status: 'APPROVED' } })
    expect(await owed(visitId)).toBe(50_000)
    // "Đã pha": ghi lại quyết định, khách vẫn trả tiền.
    const made = await ask(f.lan, order, { returnKind: 'MADE', expectedLineVersion: 2 })
    expect(made.body).toMatchObject({ cancellation: { status: 'REJECTED' } })
    expect(await saved(idOf(made))).toMatchObject({ status: 'REJECTED', kind: 'MADE' })
    expect(await owed(visitId)).toBe(50_000)
    const fault = await ask(f.lan, order, { returnKind: 'VENUE_FAULT', expectedLineVersion: 2 })
    expect([fault.status, errorCode(fault)]).toEqual([403, 'VENUE_FAULT_NEEDS_MANAGER'])
  })

  it('đơn của bàn nói người xem quyết được việc trả đồ hay không', async () => {
    const visitId = await visitAt()
    const returns = async (by: Session) => (await ok<{ returns: unknown }>(get(by, `/waiter/visits/${visitId}/orders`))).returns
    expect(await returns(f.lan)).toEqual({ canDecide: true, mayUseVenueFault: false })
    expect(await returns(f.owner)).toEqual({ canDecide: true, mayUseVenueFault: true })
    expect(await returns(f.hoa)).toEqual({ canDecide: false, mayUseVenueFault: false })
    await ok(put(f.owner, '/settings/leader-orders', { enabled: false }))
    expect(await returns(f.lan)).toBeNull()
  })

  it('chai còn nguyên chỉ dành cho món bán theo chai', async () => {
    const order = await place(await visitAt(), [f.beer])
    const response = await ask(f.lan, order, { returnKind: 'UNOPENED' })
    expect([response.status, errorCode(response)]).toEqual([409, 'RETURN_NOT_BOTTLE'])
  })

  it('chọn chưa pha khi phiếu đang làm hoặc đã xong: cảnh báo, xác nhận rồi mới nhận, nhật ký ghi trạng thái phiếu', async () => {
    const visitId = await visitAt()
    for (const status of ['ACCEPTED', 'READY'] as const) {
      const order = await place(visitId, [f.beer])
      await brew(order, status)
      const id = idOf(await ask(f.hoa, order))
      const warned = await decide(f.lan, id, { returnKind: 'NOT_MADE' })
      expect([warned.status, errorCode(warned)]).toEqual([409, 'RETURN_KIND_MISMATCH'])
      expect((warned.body as { error: { details: object } }).error.details).toMatchObject({ ticketStatus: status })
      await ok(decide(f.lan, id, { returnKind: 'NOT_MADE', confirmMismatch: true }))
      expect(await saved(id)).toMatchObject({ status: 'APPROVED', kind: 'NOT_MADE', waste: 0 })
      const [log] = await rows<{ changes: unknown }>(
        "SELECT changes FROM operation_log WHERE action = 'SALES_ORDER_CANCELLATION_APPROVED' AND entity_id = ?", [id])
      expect(JSON.stringify(log!.changes)).toContain(`"ticketStatus":"${status}"`)
      expect(JSON.stringify(log!.changes)).toContain('"confirmedMismatch":true')
    }
    expect(await owed(visitId)).toBe(0)
  })

  it('hàng chờ: leader chỉ thấy khu mình, quản lý thấy hết, thu ngân xem được nhưng không quyết được', async () => {
    const orderA = await place(await visitAt(TABLE_A), [f.wine])
    const orderB = await place(await visitAt(TABLE_B), [f.beer], f.minh)
    const [a, b] = [idOf(await ask(f.hoa, orderA)), idOf(await ask(f.hoa, orderB))]
    const seen = async (by: Session) => (await queue(by)).entries.map((entry) => [entry.cancellationId, entry.canDecide])
    expect(await seen(f.lan)).toEqual([[a, true]])
    expect(await seen(f.minh)).toEqual([[b, true]])
    expect(await seen(f.owner)).toEqual([[b, true], [a, true]])
    expect(await seen(f.cashier)).toEqual([[b, false], [a, false]])
    expect((await get(f.hoa, '/orders/cancellations')).status).toBe(403)
    expect(await queue(f.lan)).toMatchObject({
      returnKindRequired: true, pendingCount: 1, decidableCount: 1,
      entries: [{ unitCode: 'BOTTLE', returnKind: null, mayUseVenueFault: false }],
    })
    expect((await queue(f.owner)).entries[0]).toMatchObject({ mayUseVenueFault: true })
    // Từ chối vì bàn không xin trả: không cần nói món ra sao, người xin nhận tin.
    await ok(decide(f.lan, a, { note: 'Bàn không trả' }, 'reject'))
    const { notifications } = await ok<{ notifications: { decision: string; decisionNote: string }[] }>(get(f.hoa, '/waiter/notifications'))
    expect(notifications[0]).toMatchObject({ decision: 'REJECTED', decisionNote: 'Bàn không trả' })
  })

  it('bill đã thu: từ chối và nói hoàn tiền từng món có ở đợt sau, dù bàn còn mở hay đã đóng', async () => {
    const visitId = await visitAt()
    const order = await place(visitId, [f.wine])
    const { bill } = await ok<{ bill: BillView }>(post(f.cashier, '/bills', { visitId, idempotencyKey: key() }))
    await place(visitId, [f.beer])
    const pay = (id: number) => ok(post(f.cashier, `/bills/${id}/payments`, { method: 'CASH', tenderedAmountVnd: 9_000_000, idempotencyKey: key() }))
    await pay(bill.id)
    const refused = async () => {
      const response = await ask(f.lan, order, { returnKind: 'UNOPENED' })
      expect([response.status, errorCode(response)]).toEqual([409, 'ORDER_LINE_BILLED'])
      expect((response.body as { error: { message: string } }).error.message)
        .toBe('Bill đã thu. Hoàn tiền từng món sẽ có ở đợt sau.')
    }
    await refused()
    await pay((await ok<{ bill: BillView }>(post(f.cashier, '/bills', { visitId, idempotencyKey: key() }))).bill.id)
    await refused()
  })

  it('tiến độ của quầy khớp phần còn lại: trả chai nguyên đã xong thì không còn tính là đã làm', async () => {
    const order = await place(await visitAt(), [{ ...f.wine, quantity: 3 }])
    await brew(order)
    const { ticketId } = order.tickets[0]!
    await databasePool.execute(
      `INSERT INTO preparation_line_progress (organization_id, venue_id, ticket_id, line_id, line_no, station, done_quantity, updated_by_user_id,
         updated_by_membership_id)
       SELECT ?, ?, ?, id, line_no, 'BAR', 3, ?, ? FROM sales_order_lines WHERE order_id = ? ON DUPLICATE KEY UPDATE done_quantity = 3`,
      [actor.organizationId, actor.venueId, ticketId, HOA, HOA, order.orderId])
    await ok(ask(f.lan, order, { returnKind: 'UNOPENED' }))
    const done = async () => Number((await rows<{ n: number }>('SELECT done_quantity AS n FROM preparation_line_progress WHERE ticket_id = ?', [ticketId]))[0]!.n)
    expect(await done()).toBe(2)
    await ok(ask(f.lan, order, { returnKind: 'NOT_MADE', confirmMismatch: true, expectedLineVersion: 2 }))
    expect(await done()).toBe(1)
  })
})
