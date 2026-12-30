/** Đợt 4, phiên F, Task 2 — thu bill tách mà khách còn ngồi, và trả đồ khi một phần món đã thu. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { RecalculatedBillView } from '../src/modules/bills/bill.model.js'
import type { PaymentResult } from '../src/modules/bills/payment.repository.js'
import { requestBill } from '../src/modules/tables/visit-bill-request.repository.js'
import { listBusinessDayEndCandidates, processBusinessDayEndCandidate } from '../src/modules/visits/business-day.worker.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import {
  billedOf, issue, pay, pick, resetBar, serve, sessionOf, splitOk, type Bar,
} from './support/bill-split-fixture.js'
import {
  enable, errorCode, get, key, mysqlDescribe, ok, openVisit, post, rows, type Session,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, seedFixtureAccount, signInAtPortal } from './support/integration-fixture.js'
import { pend, resetLeaderFixture, submit, visitAt, type LeaderFixture } from './support/leader-fixture.js'

const visitRow = async (visitId: number) => (await rows<{
  ended_at: string | null; paid_marked_at: string | null; bill_requested_at: string | null; version: number
}>('SELECT ended_at, paid_marked_at, bill_requested_at, version FROM visits WHERE id = ?', [visitId]))[0]!
const turns = async () => (await rows('SELECT id FROM table_turns')).length
const captured = async () => (await rows("SELECT id FROM bill_payments WHERE status = 'CAPTURED'")).length

mysqlDescribe('Đợt 4 — thu bill tách mà khách còn ngồi', () => {
  let bar: Bar
  let visitId: number
  let beer: number
  let cocktail: number

  beforeAll(initializeFixture)
  beforeEach(async () => {
    bar = await resetBar()
    visitId = await openVisit();
    [beer, cocktail] = await serve(visitId, [bar.beer, 3], [bar.cocktail, 1]) as [number, number]
  })

  /** Thu phần còn lại trước, để bill tách là bill cuối cùng của bàn. */
  const lastSplit = async () => {
    const { now } = await splitOk(bar.cashier, visitId, pick([beer, 1]))
    await ok(pay(bar.cashier, (await issue(bar.cashier, visitId)).id))
    expect((await visitRow(visitId)).ended_at).toBeNull()
    return now
  }

  it('bill thường: không hỏi gì, thu xong trả bàn như cũ', async () => {
    const { settlement } = await ok<PaymentResult>(pay(bar.cashier, (await issue(bar.cashier, visitId)).id))
    expect(settlement?.releasedTables).toHaveLength(1)
    expect((await visitRow(visitId)).paid_marked_at).not.toBeNull()
    expect(await turns()).toBe(1)
  })

  it('bill tách mà bàn còn nợ: thu bình thường, không hỏi', async () => {
    const { now } = await splitOk(bar.cashier, visitId, pick([beer, 1]))
    expect((await ok<PaymentResult>(pay(bar.cashier, now.id))).settlement).toBeNull()
  })

  it('bill tách làm bàn hết nợ mà thiếu lựa chọn: 409, chưa ghi tiền; cả tiền mặt lẫn xác nhận chuyển khoản', async () => {
    const now = await lastSplit()
    const refused = await pay(bar.cashier, now.id)
    expect([refused.status, errorCode(refused)]).toEqual([409, 'SEATED_CHOICE_REQUIRED'])
    expect((refused.body as { error: { message: string } }).error.message)
      .toBe('Khách còn ngồi hay trả bàn? Nếu không thấy chỗ chọn, tải lại ứng dụng.')
    expect(await captured()).toBe(1)

    const { payment } = await ok<PaymentResult>(post(bar.cashier, `/bills/${now.id}/payments`, { method: 'BANK_TRANSFER', idempotencyKey: key() }))
    const confirm = (patch: object) => post(bar.cashier, `/bills/${now.id}/payments/${payment.id}/confirm`,
      { observedTransfer: true, idempotencyKey: key(), ...patch })
    expect(errorCode(await confirm({}))).toBe('SEATED_CHOICE_REQUIRED')
    expect(errorCode(await confirm({ keepSeated: 'có' }))).toBe('INVALID_SEATED_CHOICE')
    expect(await captured()).toBe(1)
    expect((await ok<PaymentResult>(confirm({ keepSeated: true }))).settlement).toBeNull()
    expect(await captured()).toBe(2)
    expect((await visitRow(visitId)).ended_at).toBeNull()
  })

  it('chọn trả bàn: đóng lượt và cộng lượt như bill thường', async () => {
    const now = await lastSplit()
    expect((await ok<PaymentResult>(pay(bar.cashier, now.id, { keepSeated: false }))).settlement?.releasedTables).toHaveLength(1)
    expect(await turns()).toBe(1)
  })

  it('khách còn ngồi: giữ bàn, xoá báo tính tiền, gọi thêm được rồi thu nốt', async () => {
    const now = await lastSplit()
    await requestBill(actor, visitId)
    await ok(pay(bar.cashier, now.id, { keepSeated: true }))
    expect(await visitRow(visitId)).toMatchObject({ ended_at: null, paid_marked_at: null, bill_requested_at: null })
    expect(await turns()).toBe(0)

    await serve(visitId, [bar.cocktail, 1])
    const more = await issue(bar.cashier, visitId)
    expect(more).toMatchObject({ isSplit: false, itemCount: 1 })
    expect((await ok<PaymentResult>(pay(bar.cashier, more.id))).settlement?.releasedTables).toHaveLength(1)
    expect(await turns()).toBe(1)
  })

  it('khách còn ngồi mà không gọi thêm: trả bàn tay được', async () => {
    await ok(pay(bar.cashier, (await lastSplit()).id, { keepSeated: true }))
    const { version } = await visitRow(visitId)
    await closeVisit(actor, { visitId, expectedVersion: Number(version), reason: 'GUEST_LEFT' } as Parameters<typeof closeVisit>[1])
    expect((await visitRow(visitId)).ended_at).not.toBeNull()
  })

  it('khách còn ngồi qua 05:00: hệ thống tự trả bàn vì đã hết nợ', async () => {
    await ok(pay(bar.cashier, (await lastSplit()).id, { keepSeated: true }))
    const later = new Date(Date.now() + 36 * 3_600_000)
    const candidate = (await listBusinessDayEndCandidates(actor.organizationId, actor.venueId, later)).find((entry) => entry.id === visitId)!
    expect(await processBusinessDayEndCandidate(actor.organizationId, actor.venueId, candidate, later)).not.toBe('SKIPPED')
    expect((await visitRow(visitId)).ended_at).not.toBeNull()
  })

  it('thu chung có bill tách: phải chọn, và chỉ giữ bàn có bill tách', async () => {
    await enable('groupCollect')
    const { now, rest } = await (async () => {
      await issue(bar.cashier, visitId)
      return splitOk(bar.cashier, visitId, pick([beer, 1]))
    })()
    const body = {
      billIds: [now.id, rest!.id], expectedTotalVnd: now.totalVnd + rest!.totalVnd, method: 'CASH', tenderedAmountVnd: 900_000,
    }
    const collect = (patch: object) => post(bar.cashier, '/bill-groups', { ...body, idempotencyKey: key(), ...patch })
    const { bills } = await ok<{ bills: { billId: number; isSplit: boolean }[] }>(
      get(bar.cashier, `/bill-groups/preview?billIds=${now.id},${rest!.id}`))
    expect(bills.map((bill) => [bill.billId, bill.isSplit])).toEqual([[now.id, true], [rest!.id, false]])
    expect(errorCode(await collect({}))).toBe('SEATED_CHOICE_REQUIRED')
    expect(await captured()).toBe(0)
    expect(await ok<{ releasedTables: string[] }>(collect({ keepSeated: true }))).toMatchObject({ releasedTables: [] })
    expect((await visitRow(visitId)).ended_at).toBeNull()
  })

  it('3 bia đã thu 1: trả được 1 trong 2 chai còn lại, trả quá thì báo còn trả được mấy', async () => {
    const orderId = Number((await rows<{ order_id: number }>('SELECT order_id FROM sales_order_lines WHERE id = ?', [beer]))[0]!.order_id)
    await issue(bar.cashier, visitId)
    const { now, rest } = await splitOk(bar.cashier, visitId, pick([beer, 1]))
    await ok(pay(bar.cashier, now.id))
    await seedFixtureAccount(9871, 'dot4f_lan', 'WAITER')
    const waiter = await signInAtPortal('dot4f_lan', 'waiter')
    const giveBack = (quantity: number, expectedLineVersion = 1) => post(waiter, `/waiter/orders/${orderId}/lines/1/cancellations`,
      { direct: true, expectedLineVersion, quantity, reason: 'Khách trả', idempotencyKey: key() })
    const refused = await giveBack(3)
    expect([refused.status, errorCode(refused)]).toEqual([409, 'ORDER_LINE_BILLED'])
    expect((refused.body as { error: { details: object } }).error.details).toMatchObject({ returnableQuantity: 2 })
    await ok(giveBack(1))
    const { bill } = await ok<RecalculatedBillView>(post(bar.cashier, `/bills/${rest!.id}/recalculate`, { idempotencyKey: key() }))
    expect(bill!.itemCount).toBe(2)
    expect([await billedOf(beer), await billedOf(cocktail)]).toEqual([2, 1])
    // Hết phần chưa thu thì mới bị chặn hẳn.
    await ok(giveBack(1, 2))
    expect((await giveBack(1, 3)).body).toMatchObject({ error: { code: 'ORDER_LINE_BILLED', details: { returnableQuantity: 0 } } })
    expect((await sessionOf(bar.cashier, visitId)).bills.map((entry) => entry.needsRecalculation)).toEqual([false, true])
  })
})

mysqlDescribe('Đợt 4 — tách bill khi quán bật leader duyệt đơn', () => {
  let f: LeaderFixture
  let cashier: Session
  beforeAll(initializeFixture)
  beforeEach(async () => {
    f = await resetLeaderFixture()
    cashier = f.cashier
    await enable('splitMerge')
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  const wineOrder = async (visitId: number, quantity: number) => {
    const { order } = await ok<{ order: { orderId: number } }>(submit(f.lan, visitId, [{ ...f.wine, quantity }]))
    const [line] = await rows<{ id: number }>('SELECT id FROM sales_order_lines WHERE order_id = ?', [order.orderId])
    return { orderId: order.orderId, lineId: Number(line!.id) }
  }

  it('khách còn ngồi thì đơn chờ leader không bị huỷ; trả bàn thì huỷ', async () => {
    const visitId = await visitAt()
    const { lineId } = await wineOrder(visitId, 2)
    const { now } = await splitOk(cashier, visitId, pick([lineId, 1]))
    await ok(pay(cashier, (await issue(cashier, visitId)).id))
    await pend(f.hoa, visitId, [f.beer])
    expect(errorCode(await pay(cashier, now.id, { keepSeated: true }))).toBe('PENDING_ORDERS_WAITING')
    await ok(pay(cashier, now.id, { keepSeated: true, acknowledgePendingOrders: true }))
    expect(await rows('SELECT status FROM pending_orders')).toEqual([{ status: 'WAITING' }])
  })

  it('leader trả được phần chưa thu của món đã tách, không trả được phần đã thu', async () => {
    const visitId = await visitAt()
    const { orderId, lineId } = await wineOrder(visitId, 3)
    const { now } = await splitOk(cashier, visitId, pick([lineId, 1]))
    await ok(pay(cashier, now.id))
    const giveBack = (quantity: number, expectedLineVersion = 1) => post(f.lan, `/waiter/orders/${orderId}/lines/1/cancellations`,
      { direct: true, returnKind: 'UNOPENED', expectedLineVersion, quantity, reason: 'Chai nguyên', idempotencyKey: key() })
    const refused = await giveBack(3)
    expect(refused.body).toMatchObject({ error: { code: 'ORDER_LINE_BILLED', details: { returnableQuantity: 2 } } })
    await ok(giveBack(2))
    expect(errorCode(await giveBack(1, 2))).toBe('ORDER_LINE_BILLED')
  })

  it('hàng chờ trả đồ: yêu cầu trong phần chưa thu vẫn quyết được', async () => {
    const visitId = await visitAt()
    const { orderId, lineId } = await wineOrder(visitId, 3)
    const { now } = await splitOk(cashier, visitId, pick([lineId, 1]))
    await ok(pay(cashier, now.id))
    const asked = await ok<{ cancellation: { cancellationId: number } }>(post(f.hoa, `/waiter/orders/${orderId}/lines/1/cancellations`,
      { direct: true, expectedLineVersion: 1, quantity: 2, reason: 'Khách trả', idempotencyKey: key() }))
    const { entries } = (await f.lan.agent.get('/api/v1/orders/cancellations')).body as { entries: { blockedReason: string | null }[] }
    expect(entries.map((entry) => entry.blockedReason)).toEqual([null])
    await ok(post(f.lan, `/orders/cancellations/${asked.cancellation.cancellationId}/approve`,
      { expectedVersion: 1, returnKind: 'UNOPENED', idempotencyKey: key() }))
  })
})
