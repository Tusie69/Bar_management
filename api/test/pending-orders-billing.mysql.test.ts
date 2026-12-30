/** Đợt 4 · Phiên B: thu tiền, trả bàn và hết ca khi bàn còn đơn chờ leader. Cần migration 0107. */
import type { Response } from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import { runBusinessDayEndSweep } from '../src/modules/visits/business-day.worker.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import {
  enable, errorCode, get, key, mysqlDescribe, ok, post, put, rows, today, type Session,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture } from './support/integration-fixture.js'
import {
  approve, LAN, pend, resetLeaderFixture, submit, TABLE_A, TABLE_B, visitAt, type LeaderFixture, type PendingView,
} from './support/leader-fixture.js'

interface FloorTable {
  tableId: number
  waiterPhase: string | null
  pendingOrderCount: number
  oldestPendingAt: string | null
  assignee: { membershipId: number; name: string } | null
}

mysqlDescribe('Thu tiền và hết ca khi còn đơn chờ', () => {
  let f: LeaderFixture
  beforeAll(initializeFixture)
  beforeEach(async () => { f = await resetLeaderFixture() })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  /** Món đã tới quầy: leader khu A tự lên ở bàn A, leader khu B ở bàn B. */
  const served = async (table = TABLE_A) => {
    const visitId = await visitAt(table)
    await ok(submit(table === TABLE_A ? f.lan : f.minh, visitId, [f.beer]))
    return visitId
  }
  const close = (visitId: number, extra: object = {}) => post(f.cashier, '/bills', { visitId, idempotencyKey: key(), ...extra })
  const bill = async (visitId: number, extra: object = {}) => (await ok<{ bill: BillView }>(close(visitId, extra))).bill
  const pay = (id: number, extra: object = {}) =>
    post(f.cashier, `/bills/${id}/payments`, { method: 'CASH', tenderedAmountVnd: 9_000_000, idempotencyKey: key(), ...extra })
  const ack = { acknowledgePendingOrders: true }
  const statusOf = async (order: PendingView) =>
    (await rows<{ status: string; reason: string | null }>('SELECT status, reason FROM pending_orders WHERE id = ?', [order.id]))[0]!
  const visitOf = async (visitId: number) =>
    (await rows<{ ended_at: Date | null; version: number }>('SELECT ended_at, version FROM visits WHERE id = ?', [visitId]))[0]!
  const refusal = (response: Response) => [response.status, errorCode(response)]
  const listed = (response: Response) => (response.body as {
    error: { details: { tables: { visitId: number; tableCodes: string[]; pendingOrders: { id: number }[] }[] } }
  }).error.details.tables.map((table) => [table.tableCodes, table.pendingOrders.map((order) => order.id)])
  const lastNotice = async (by: Session) =>
    (await ok<{ notifications: { decision: string; reason: string; tableCodes: string[] }[] }>(get(by, '/waiter/notifications'))).notifications[0]

  it('tạm tính và màn thu tiền nói bàn còn đơn chờ nào', async () => {
    const visitId = await served()
    const waiting = await pend(f.hoa, visitId, [{ ...f.wine, quantity: 2 }, f.fries])
    const expected = [{
      id: waiting.id, itemCount: 3,
      items: [
        { itemName: 'VANG', variantDisplayName: 'Chai', quantity: 2 }, { itemName: 'KHOAI', variantDisplayName: 'Phần', quantity: 1 },
      ],
    }]
    const { preview } = await ok<{ preview: object }>(get(f.cashier, `/bills/preview?visitId=${visitId}`))
    // Món chưa duyệt không vào tạm tính: chỉ có ly bia 50.000 cộng VAT.
    expect(preview).toMatchObject({ pendingOrders: expected, totalVnd: 55_000 })
    const { session } = await ok<{ session: object }>(get(f.cashier, `/bills/session/${visitId}`))
    expect(session).toMatchObject({ pendingOrders: expected })
  })

  it('xuất bill rồi thu tiền phải xác nhận còn đơn chờ; thu xong thì đơn chờ tự huỷ và phục vụ nhận tin', async () => {
    const visitId = await served()
    const waiting = await pend(f.hoa, visitId, [f.wine])
    const refusedClose = await close(visitId)
    expect(refusal(refusedClose)).toEqual([409, 'PENDING_ORDERS_WAITING'])
    expect(listed(refusedClose)).toEqual([[['A1'], [waiting.id]]])
    expect((refusedClose.body as { error: { message: string } }).error.message).toBe('Bàn A1 còn 1 đơn chờ leader.')
    const { id } = await bill(visitId, ack)
    expect((await statusOf(waiting)).status).toBe('WAITING')

    expect(refusal(await pay(id))).toEqual([409, 'PENDING_ORDERS_WAITING'])
    expect((await visitOf(visitId)).ended_at).toBeNull()
    await ok(pay(id, ack))
    expect((await visitOf(visitId)).ended_at).not.toBeNull()
    expect(await statusOf(waiting)).toMatchObject({ status: 'EXPIRED', reason: 'Bàn đã thanh toán' })
    expect(await lastNotice(f.hoa)).toMatchObject({ decision: 'EXPIRED', reason: 'Bàn đã thanh toán', tableCodes: ['A1'] })
    expect((await approve(f.lan, waiting)).status).toBe(409)
  })

  it('chuyển khoản: hỏi cả lúc đưa mã QR lẫn lúc xác nhận tiền về', async () => {
    const visitId = await served()
    const { id } = await bill(visitId)
    const waiting = await pend(f.hoa, visitId, [f.wine])
    expect(refusal(await pay(id, { method: 'BANK_TRANSFER' }))).toEqual([409, 'PENDING_ORDERS_WAITING'])
    const { payment } = await ok<{ payment: { id: number } }>(pay(id, { method: 'BANK_TRANSFER', ...ack }))
    const confirm = (extra: object = {}) =>
      post(f.cashier, `/bills/${id}/payments/${payment.id}/confirm`, { observedTransfer: true, idempotencyKey: key(), ...extra })
    expect(refusal(await confirm())).toEqual([409, 'PENDING_ORDERS_WAITING'])
    await ok(confirm(ack))
    expect((await statusOf(waiting)).status).toBe('EXPIRED')
  })

  it('thu một bill mà bàn còn món khác chưa thu: bàn chưa đóng nên đơn chờ còn nguyên', async () => {
    const visitId = await served()
    const { id } = await bill(visitId)
    await ok(submit(f.lan, visitId, [f.fries]))
    const waiting = await pend(f.hoa, visitId, [f.wine])
    await ok(pay(id, ack))
    expect((await visitOf(visitId)).ended_at).toBeNull()
    expect((await statusOf(waiting)).status).toBe('WAITING')
    expect((await approve(f.lan, waiting)).status).toBe(200)
  })

  it('thu chung: liệt kê từng bàn còn đơn chờ', async () => {
    await enable('groupCollect')
    const visits = [await served(TABLE_A), await served(TABLE_B)]
    const bills = [await bill(visits[0]!), await bill(visits[1]!)]
    const waiting = [await pend(f.hoa, visits[0]!, [f.wine]), await pend(f.hoa, visits[1]!, [f.wine])]
    const collect = (extra: object = {}) => post(f.cashier, '/bill-groups', {
      billIds: bills.map((entry) => entry.id), expectedTotalVnd: bills.reduce((total, entry) => total + entry.totalVnd, 0),
      method: 'CASH', tenderedAmountVnd: 900_000, idempotencyKey: key(), ...extra,
    })
    const refused = await collect()
    expect(refusal(refused)).toEqual([409, 'PENDING_ORDERS_WAITING'])
    expect(listed(refused)).toEqual([[['A1'], [waiting[0]!.id]], [['B1'], [waiting[1]!.id]]])
    await ok(collect(ack))
    for (const order of waiting) expect((await statusOf(order)).status).toBe('EXPIRED')
  })

  it('leader duyệt đúng lúc thu tiền: hoặc món vào và bàn còn mở, hoặc đơn tự huỷ và bàn đóng', async () => {
    for (let round = 0; round < 4; round += 1) {
      const visitId = await served()
      const { id } = await bill(visitId)
      const waiting = await pend(f.hoa, visitId, [f.wine])
      const [approved, paid] = await Promise.all([approve(f.lan, waiting), pay(id, ack)])
      const { ended_at: endedAt, version } = await visitOf(visitId)
      const { status } = await statusOf(waiting)
      expect(paid.status, JSON.stringify(paid.body)).toBe(201)
      expect([approved.status, status, endedAt === null]).toEqual(
        approved.status === 200 ? [200, 'APPROVED', true] : [409, 'EXPIRED', false])
      if (endedAt === null) {
        // Dọn bàn cho vòng sau: thu nốt chai vang vừa vào.
        await ok(pay((await bill(visitId)).id))
        expect(version).toBeGreaterThan(0)
      }
    }
  })

  describe('còn yêu cầu trả đồ chưa ai quyết', () => {
    const askReturn = async (visitId: number) => {
      const [line] = await rows<{ order_id: number }>('SELECT id AS order_id FROM sales_orders WHERE visit_id = ?', [visitId])
      const response = await post(f.hoa, `/waiter/orders/${line!.order_id}/lines/1/cancellations`,
        { direct: true, expectedLineVersion: 1, quantity: 1, reason: 'Khách trả', idempotencyKey: key() })
      return (await ok<{ cancellation: { cancellationId: number } }>(Promise.resolve(response))).cancellation.cancellationId
    }
    const decide = (id: number, path: string, extra: object) =>
      ok(post(f.lan, `/orders/cancellations/${id}/${path}`, { expectedVersion: 1, idempotencyKey: key(), ...extra }))
    const pending = [409, 'ORDER_CANCELLATION_PENDING']

    it('bill đã xuất: chưa thu được bằng cách nào; leader nói đã pha thì thu như cũ', async () => {
      await enable('groupCollect')
      const visitId = await served()
      const { id, totalVnd } = await bill(visitId)
      const { payment } = await ok<{ payment: { id: number } }>(pay(id, { method: 'BANK_TRANSFER' }))
      const first = await askReturn(visitId)
      expect(refusal(await pay(id))).toEqual(pending)
      expect(refusal(await pay(id, { method: 'BANK_TRANSFER' }))).toEqual(pending)
      expect(refusal(await post(f.cashier, `/bills/${id}/payments/${payment.id}/confirm`, { observedTransfer: true, idempotencyKey: key() }))).toEqual(pending)
      const other = await bill(await served(TABLE_B))
      expect(refusal(await post(f.cashier, '/bill-groups', {
        billIds: [id, other.id], expectedTotalVnd: totalVnd + other.totalVnd, method: 'CASH', tenderedAmountVnd: 900_000, idempotencyKey: key(),
      }))).toEqual(pending)
      expect((await visitOf(visitId)).ended_at).toBeNull()

      await decide(first, 'approve', { returnKind: 'MADE' })
      await ok(post(f.cashier, `/bills/${id}/payments/${payment.id}/confirm`, { observedTransfer: true, idempotencyKey: key() }))
      expect((await visitOf(visitId)).ended_at).not.toBeNull()
    })

    it('chỉ chặn bill có món đang xin trả; quán đã tắt thì thu như trước', async () => {
      const visitId = await served()
      const { id } = await bill(visitId)
      await askReturn(visitId)
      await ok(submit(f.lan, visitId, [f.fries]))
      await ok(put(f.owner, '/settings/leader-orders', { enabled: false }))
      await ok(pay(id))
    })
  })

  it('trả bàn bằng tay: đơn chờ tự huỷ', async () => {
    const visitId = await visitAt()
    const waiting = await pend(f.hoa, visitId, [f.wine])
    await closeVisit({ ...actor, userId: 9802, membershipId: 9802 },
      { visitId, expectedVersion: (await visitOf(visitId)).version, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    expect(await statusOf(waiting)).toMatchObject({ status: 'EXPIRED', reason: 'Bàn đã trả' })
  })

  it('hết ca: huỷ đơn chờ của bàn được đóng lẫn bàn giữ lại vì còn nợ, và báo các máy tải lại', async () => {
    const empty = await visitAt(TABLE_B)
    const owing = await served(TABLE_A)
    const waiting = [await pend(f.hoa, empty, [f.wine]), await pend(f.hoa, owing, [f.wine])]
    const seq = async () => Number((await rows<{ n: string }>('SELECT change_seq AS n FROM venues WHERE id = ?', [actor.venueId]))[0]!.n)
    const before = await seq()
    const sweep = () => runBusinessDayEndSweep({
      organizationId: actor.organizationId, venueId: actor.venueId, now: new Date(Date.now() + 2 * 86_400_000),
    })
    expect(await sweep()).toEqual({ closed: 1, skipped: 1 })
    for (const order of waiting) expect(await statusOf(order)).toMatchObject({ status: 'EXPIRED', reason: 'Hết ca' })
    expect((await visitOf(owing)).ended_at).toBeNull()
    expect((await visitOf(empty)).ended_at).not.toBeNull()
    expect(await seq()).toBe(before + 2)
    // Lần quét sau không còn gì để huỷ thì không làm cả quán tải lại.
    expect(await sweep()).toEqual({ closed: 0, skipped: 1 })
    expect(await seq()).toBe(before + 2)
  })

  it('bàn giữ lại qua 05:00 vì còn nợ: đơn gọi sau giờ đó vẫn chờ leader, chỉ đơn của ca cũ bị huỷ', async () => {
    const owing = await served(TABLE_A)
    const [before, after] = [await pend(f.hoa, owing, [f.wine]), await pend(f.hoa, owing, [f.fries])]
    const day = 86_400_000
    await databasePool.execute('UPDATE pending_orders SET submitted_at = ? WHERE id = ?', [new Date(Date.now() + 1.5 * day), after.id])
    await runBusinessDayEndSweep({ organizationId: actor.organizationId, venueId: actor.venueId, now: new Date(Date.now() + 2 * day) })
    expect([(await statusOf(before)).status, (await statusOf(after)).status]).toEqual(['EXPIRED', 'WAITING'])
  })

  it('sơ đồ Phục vụ: số đơn chờ, đơn chờ lâu nhất, người lo bàn; bàn có đơn chờ không bị coi là chưa gọi món', async () => {
    const shown = async (table: number) =>
      (await ok<{ tables: FloorTable[] }>(get(f.hoa, `/tables/service?date=${today()}`))).tables.find((entry) => entry.tableId === table)!
    const visitId = await visitAt()
    expect(await shown(TABLE_A)).toMatchObject({ waiterPhase: 'ARRIVED', pendingOrderCount: 0, oldestPendingAt: null, assignee: null })
    const waiting = await pend(f.hoa, visitId, [f.wine])
    await pend(f.hoa, visitId, [f.fries])
    expect((await put(f.lan, `/service-teams/tables/${TABLE_A}/assignee`, { membershipId: LAN })).status).toBe(204)
    expect(await shown(TABLE_A)).toMatchObject({
      waiterPhase: 'AWAITING_FOOD', pendingOrderCount: 2,
      oldestPendingAt: (await ok<{ pendingOrders: { id: number; submittedAt: string }[] }>(get(f.lan, '/waiter/pending-orders?scope=zone')))
        .pendingOrders.find((order) => order.id === waiting.id)!.submittedAt,
      assignee: { membershipId: LAN, name: 'dot4_lan' },
    })
    expect(await shown(TABLE_B)).toMatchObject({ waiterPhase: null, pendingOrderCount: 0, assignee: null })
  })
})
