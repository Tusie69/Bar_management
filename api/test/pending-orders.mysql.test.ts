/** Đợt 4 · Phiên B: đơn chờ leader duyệt, qua Express và MySQL thật. Cần migration 0107. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { purgeVisit } from '../src/modules/visits/entry-purge.repository.js'
import { mergeVisitTables, moveVisit } from '../src/modules/visits/visit.repository.js'
import { errorCode, get, key, mysqlDescribe, ok, post, put, rows, today, type Session } from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture } from './support/integration-fixture.js'
import { insertMenuPrice } from './support/menu-fixture.js'
import {
  approval, approve, HOA, LAN, pend, resetLeaderFixture, submit, TABLE_A, TABLE_B, visitAt,
  type LeaderFixture, type PendingView,
} from './support/leader-fixture.js'

interface Notice {
  kind: string
  decision: string
  reason: string | null
  decidedByDisplayName: string | null
  pendingOrderId: number
  items: { itemName: string; quantity: number; approvedQuantity: number | null; dropReason: string | null }[]
}

mysqlDescribe('Đơn chờ leader duyệt', () => {
  let f: LeaderFixture
  beforeAll(initializeFixture)
  beforeEach(async () => { f = await resetLeaderFixture() })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  const count = async (table: string) => Number((await rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))[0]!.n)
  const counts = async () => ({
    orders: await count('sales_orders'), tickets: await count('preparation_tickets'), prints: await count('preparation_print_outbox'),
  })
  const queue = async (by: Session, query = 'scope=zone') =>
    (await ok<{ pendingOrders: PendingView[] }>(get(by, `/waiter/pending-orders?${query}`))).pendingOrders
  const notices = async (by: Session) => (await ok<{ notifications: Notice[] }>(get(by, '/waiter/notifications'))).notifications
  const approvalOf = async () => {
    const [row] = await rows<{ kind: string | null; by: string | null; orderer: string }>(
      'SELECT approval_kind AS kind, approved_by_user_id AS `by`, ordered_by_user_id AS orderer FROM sales_orders ORDER BY id DESC LIMIT 1')
    return { kind: row!.kind, by: row!.by === null ? null : Number(row!.by), orderer: Number(row!.orderer) }
  }
  const switchTo = (enabled: boolean) => put(f.owner, '/settings/leader-orders', { enabled })

  it('ai gửi thẳng, ai phải chờ', async () => {
    const visitA = await visitAt(TABLE_A)
    const visitB = await visitAt(TABLE_B)
    for (const by of [f.hoa, f.bartender, f.cashier, f.minh]) {
      expect((await submit(by, visitA, [f.beer])).status).toBe(202)
    }
    expect(await counts()).toEqual({ orders: 0, tickets: 0, prints: 0 })

    expect((await submit(f.lan, visitA, [f.beer])).status).toBe(201)
    expect(await approvalOf()).toMatchObject({ kind: 'SELF', by: LAN, orderer: LAN })
    expect((await submit(f.lan, visitB, [f.beer])).status).toBe(202)
    expect((await submit(f.owner, visitB, [f.beer])).status).toBe(201)
    expect((await approvalOf()).kind).toBe('SELF')

    await ok(put(f.owner, `/service-teams/covers/${today()}/A`, { membershipId: HOA }))
    expect((await submit(f.hoa, visitA, [f.beer])).status).toBe(201)
    expect((await submit(f.lan, visitA, [f.beer])).status).toBe(202)
  })

  it('quán tắt: mọi đơn gửi thẳng, không đánh dấu, máy cũ vẫn gửi được', async () => {
    await ok(switchTo(false))
    const response = await submit(f.hoa, await visitAt(), [f.beer], {})
    expect(response.status).toBe(201)
    expect(response.body).toMatchObject({ order: { itemCount: 1, orderedByUserId: HOA } })
    expect(await approvalOf()).toMatchObject({ kind: null, by: null })
  })

  it('khách đứng khu Social gửi thẳng dù quán bật', async () => {
    const visitId = await visitAt()
    await databasePool.execute(
      `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity)
       VALUES (9850, ?, ?, 9801, 'SOCIAL', 'SOCIAL', 'SOCIAL', 50)`, [actor.organizationId, actor.venueId])
    await databasePool.execute('UPDATE table_allocations SET table_id = 9850, shared_table = 1 WHERE visit_id = ?', [visitId])
    expect((await submit(f.hoa, visitId, [f.beer])).status).toBe(201)
    expect(await approvalOf()).toMatchObject({ kind: null })
  })

  it('máy còn chạy web cũ được báo tải lại, không có gì được ghi', async () => {
    const response = await submit(f.hoa, await visitAt(), [f.beer], {})
    expect([response.status, errorCode(response)]).toEqual([409, 'APP_UPDATE_REQUIRED'])
    expect((response.body as { error: { message: string } }).error.message).toBe('Tải lại ứng dụng rồi gửi lại đơn.')
    expect([await count('pending_orders'), await count('sales_orders')]).toEqual([0, 0])
  })

  it('đang chờ thì Bar/Bếp, máy in, tạm tính không thấy gì; duyệt xong mỗi trạm đúng một phiếu và một dòng in', async () => {
    const visitId = await visitAt()
    const waiting = await pend(f.hoa, visitId, [{ ...f.beer, quantity: 2, note: 'ít đá' }, f.wine, f.fries])
    expect(waiting).toMatchObject({
      status: 'WAITING', tableCodes: ['A1'], zoneCodes: ['A'], orderedByDisplayName: 'dot4_hoa', itemCount: 4,
      totalAmountVnd: 1_080_000, canDecide: false, canWithdraw: true, warnings: { variants: [], changes: [] },
    })
    expect(waiting.lines[0]).toMatchObject({ itemName: 'BIA', quantity: 2, note: 'ít đá' })
    expect(await counts()).toEqual({ orders: 0, tickets: 0, prints: 0 })
    expect(await ok(get(f.hoa, `/waiter/visits/${visitId}/items`))).toMatchObject({ netAmountVnd: 0, items: [] })

    expect((await queue(f.lan)).map((entry) => [entry.id, entry.canDecide])).toEqual([[waiting.id, true]])
    expect(await queue(f.minh)).toEqual([])
    expect((await queue(f.hoa, 'scope=mine')).map((entry) => entry.id)).toEqual([waiting.id])
    expect((await queue(f.cashier, `visitId=${visitId}`)).map((entry) => entry.canDecide)).toEqual([false])

    const approved = await approve(f.lan, waiting)
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    expect(approved.body).toMatchObject({ pendingOrder: { status: 'APPROVED' }, order: { itemCount: 4, totalAmountVnd: 1_080_000 } })
    expect(await counts()).toEqual({ orders: 1, tickets: 2, prints: 2 })
    expect(await approvalOf()).toMatchObject({ kind: 'LEADER', by: LAN, orderer: HOA })
    expect((await notices(f.hoa))[0]).toMatchObject({
      kind: 'PENDING_ORDER_DECIDED', decision: 'APPROVED', decidedByDisplayName: 'dot4_lan', pendingOrderId: waiting.id,
    })
    expect(await queue(f.lan)).toEqual([])
    // Ghi chú món không vào nhật ký.
    const [log] = await rows<{ n: number }>("SELECT COUNT(*) AS n FROM operation_log WHERE CAST(changes AS CHAR) LIKE '%ít đá%'")
    expect(Number(log!.n)).toBe(0)
  })

  it('bỏ hoặc giảm món phải có lý do; không tăng được; bỏ hết thì phải huỷ', async () => {
    const waiting = await pend(f.hoa, await visitAt(), [{ ...f.beer, quantity: 3 }, f.fries])
    const refused = async (change: Parameters<typeof approval>[1]) => errorCode(await approve(f.lan, waiting, approval(waiting, change)))
    expect(await refused({ 1: { quantity: 2 } })).toBe('DROP_REASON_REQUIRED')
    expect(await refused({ 2: { quantity: 0 } })).toBe('DROP_REASON_REQUIRED')
    expect(await refused({ 1: { quantity: 4, reason: 'thêm' } })).toBe('PENDING_LINE_INCREASED')
    expect(await refused({ 1: { quantity: 0, reason: 'x' }, 2: { quantity: 0, reason: 'x' } })).toBe('PENDING_ORDER_EMPTY')
    expect(errorCode(await approve(f.lan, waiting, { ...approval(waiting), lines: [{ lineNo: 1, quantity: 3 }] }))).toBe('INVALID_PENDING_LINES')
    expect(await counts()).toEqual({ orders: 0, tickets: 0, prints: 0 })

    const response = await approve(f.lan, waiting,
      approval(waiting, { 1: { quantity: 2, reason: 'Khách đổi ý' }, 2: { quantity: 0, reason: 'Bàn không gọi' } }))
    expect(response.body).toMatchObject({ order: { itemCount: 2, lines: [{ itemName: 'BIA', quantity: 2 }] } })
    expect(await counts()).toEqual({ orders: 1, tickets: 1, prints: 1 })
    expect((await notices(f.hoa))[0]).toMatchObject({
      decision: 'APPROVED_PARTIAL',
      items: [
        { itemName: 'BIA', quantity: 3, approvedQuantity: 2, dropReason: 'Khách đổi ý' },
        { itemName: 'KHOAI', quantity: 1, approvedQuantity: 0, dropReason: 'Bàn không gọi' },
      ],
    })
  })

  it('leader huỷ phải có lý do và phục vụ nhận tin; phục vụ rút được đơn của mình, người khác thì không', async () => {
    const visitId = await visitAt()
    const first = await pend(f.hoa, visitId, [f.beer])
    const cancel = (by: Session, order: PendingView, reason?: string) =>
      post(by, `/waiter/pending-orders/${order.id}/cancel`, { expectedVersion: order.version, reason, idempotencyKey: key() })
    const withdraw = (by: Session, order: PendingView) =>
      post(by, `/waiter/pending-orders/${order.id}/withdraw`, { expectedVersion: order.version, idempotencyKey: key() })
    expect(errorCode(await cancel(f.lan, first))).toBe('CANCEL_REASON_REQUIRED')
    for (const by of [f.minh, f.owner, f.hoa]) {
      expect(errorCode(await cancel(by, first, 'x'))).toBe('NOT_ZONE_LEADER')
      expect(errorCode(await approve(by, first))).toBe('NOT_ZONE_LEADER')
    }
    await ok(cancel(f.lan, first, 'Bàn không gọi'))
    expect((await notices(f.hoa))[0]).toMatchObject({ decision: 'CANCELLED', reason: 'Bàn không gọi' })
    expect(errorCode(await approve(f.lan, first))).toBe('PENDING_ORDER_DECIDED')

    const second = await pend(f.hoa, visitId, [f.beer])
    expect(errorCode(await withdraw(f.bartender, second))).toBe('NOT_YOUR_PENDING_ORDER')
    await ok(withdraw(f.hoa, second))
    expect(errorCode(await approve(f.lan, second))).toBe('PENDING_ORDER_DECIDED')
    expect(await notices(f.hoa)).toHaveLength(1)
    expect(await count('sales_orders')).toBe(0)
  })

  it('hai lần duyệt cùng lúc, hoặc duyệt cùng lúc với rút: một bên 409, nhiều nhất một đơn', async () => {
    const visitId = await visitAt()
    const first = await pend(f.hoa, visitId, [f.beer])
    const both = await Promise.all([approve(f.lan, first), approve(f.lan, first)])
    expect(both.map((response) => response.status).sort()).toEqual([200, 409])
    expect(await count('sales_orders')).toBe(1)

    const second = await pend(f.hoa, visitId, [f.beer])
    const [approved, withdrawn] = await Promise.all([
      approve(f.lan, second),
      post(f.hoa, `/waiter/pending-orders/${second.id}/withdraw`, { expectedVersion: second.version, idempotencyKey: key() }),
    ])
    expect([approved.status, withdrawn.status].sort()).toEqual([200, 409])
    expect(await count('sales_orders')).toBe(approved.status === 200 ? 2 : 1)
  })

  it('gửi lại cùng mã chống trùng trả đúng kết quả cũ, cả lúc gửi lẫn lúc duyệt', async () => {
    const body = { visitId: await visitAt(), lines: [f.beer], idempotencyKey: key(), acceptsPending: true }
    const first = await post(f.hoa, '/waiter/orders', body)
    const again = await post(f.hoa, '/waiter/orders', body)
    expect([first.status, again.status, again.body]).toEqual([202, 202, first.body])
    const waiting = (first.body as { pendingOrder: PendingView }).pendingOrder
    const decision = approval(waiting)
    const done = await approve(f.lan, waiting, decision)
    const replay = await approve(f.lan, waiting, decision)
    expect([done.status, replay.status, replay.body]).toEqual([200, 200, done.body])
    expect([await count('pending_orders'), await count('sales_orders')]).toEqual([1, 1])
  })

  it('giá đổi: phải xác nhận giá mới; món hết: phải bỏ dòng đó', async () => {
    const visitId = await visitAt()
    const waiting = await pend(f.hoa, visitId, [f.beer, f.fries])
    await databasePool.execute('UPDATE menu_variant_prices SET effective_to = UTC_TIMESTAMP(3), version = version + 1 WHERE id = ?', [f.beer.priceId])
    const priceId = await insertMenuPrice(actor.venueId, f.beer.variantId, 60_000)
    await databasePool.execute("UPDATE menu_item_variants SET availability_status = 'TEMPORARILY_UNAVAILABLE' WHERE id = ?", [f.fries.variantId])

    const [shown] = await queue(f.lan)
    expect(shown!.warnings).toMatchObject({
      variants: [{ variantId: f.fries.variantId, reason: 'TEMPORARILY_UNAVAILABLE' }],
      changes: [{ variantId: f.beer.variantId, currentPriceId: priceId, currentAmountVnd: 60_000 }],
    })
    const blind = await approve(f.lan, waiting)
    expect([blind.status, errorCode(blind)]).toEqual([409, 'ORDER_LINES_REJECTED'])
    expect((blind.body as { error: { details: object } }).error.details).toMatchObject({
      variants: [{ variantId: f.fries.variantId }], changes: [{ variantId: f.beer.variantId, currentAmountVnd: 60_000 }],
    })
    const dropped = approval(waiting, { 2: { quantity: 0, reason: 'Hết' } })
    expect(errorCode(await approve(f.lan, waiting, dropped))).toBe('MENU_PRICE_CHANGED')
    const change = shown!.warnings.changes[0]!
    const response = await approve(f.lan, waiting, {
      ...dropped, idempotencyKey: key(),
      confirmedPrices: [{ variantId: change.variantId, priceId: change.currentPriceId, priceVersion: change.currentPriceVersion }],
    })
    expect(response.body).toMatchObject({ order: { totalAmountVnd: 60_000 } })
  })

  it('đơn đi theo bàn: chuyển sang khu khác thì leader khu mới duyệt, bàn ghép hai khu thì cả hai thấy', async () => {
    const visitId = await visitAt(TABLE_A)
    const waiting = await pend(f.hoa, visitId, [f.beer])
    const { version } = (await rows<{ version: number }>('SELECT version FROM visits WHERE id = ?', [visitId]))[0]!
    const owner = { ...actor, userId: 9802, membershipId: 9802 }
    await moveVisit(owner, { visitId, expectedVersion: version, tableIds: [TABLE_B] })
    expect([await queue(f.lan), (await queue(f.minh)).map((entry) => [entry.id, entry.tableCodes])]).toEqual([[], [[waiting.id, ['B1']]]])
    expect(errorCode(await approve(f.lan, waiting))).toBe('NOT_ZONE_LEADER')

    await mergeVisitTables(owner, { visitId, expectedVersion: version + 1, tableIds: [TABLE_A, TABLE_B] })
    for (const by of [f.lan, f.minh]) {
      expect((await queue(by)).map((entry) => [entry.id, entry.zoneCodes, entry.canDecide])).toEqual([[waiting.id, ['A', 'B'], true]])
    }
    expect((await approve(f.lan, waiting)).status).toBe(200)
    expect(errorCode(await approve(f.minh, waiting))).toBe('PENDING_ORDER_DECIDED')
  })

  it('gửi đơn chờ xoá báo tính tiền; báo đặt sau đó còn nguyên khi leader duyệt', async () => {
    const visitId = await visitAt()
    await ok(submit(f.lan, visitId, [f.beer]))
    const requested = async () => (await rows<{ at: Date | null }>('SELECT bill_requested_at AS at FROM visits WHERE id = ?', [visitId]))[0]!.at !== null
    await ok(put(f.hoa, `/waiter/visits/${visitId}/bill-request`, {}))
    const response = await submit(f.hoa, visitId, [f.beer])
    expect(response.body).toMatchObject({ billRequestCleared: true })
    expect(await requested()).toBe(false)
    await ok(put(f.hoa, `/waiter/visits/${visitId}/bill-request`, {}))
    await ok(approve(f.lan, (response.body as { pendingOrder: PendingView }).pendingOrder))
    expect(await requested()).toBe(true)
  })

  it('người được giao khu rồi tự duyệt đơn của mình: đánh dấu SELF, không nhận tin', async () => {
    const waiting = await pend(f.hoa, await visitAt(), [f.beer])
    await ok(put(f.owner, `/service-teams/covers/${today()}/A`, { membershipId: HOA }))
    await ok(approve(f.hoa, waiting))
    expect(await approvalOf()).toMatchObject({ kind: 'SELF', by: HOA, orderer: HOA })
    expect(await notices(f.hoa)).toEqual([])
  })

  it('khu mất leader: đơn vẫn nhận và nằm chờ; còn đơn chờ thì không tắt được công tắc', async () => {
    await databasePool.execute("UPDATE users SET status = 'DISABLED' WHERE id = ?", [LAN])
    const waiting = await pend(f.hoa, await visitAt(), [f.beer])
    await pend(f.hoa, await visitAt(TABLE_B), [f.beer])
    const refused = await switchTo(false)
    expect([refused.status, errorCode(refused)]).toEqual([409, 'PENDING_ORDERS_OPEN'])
    expect((refused.body as { error: { message: string } }).error.message).toContain('2 đơn chờ leader ở bàn A1, B1')
    await ok(put(f.owner, `/service-teams/covers/${today()}/A`, { membershipId: HOA }))
    expect((await queue(f.hoa)).map((entry) => entry.id)).toEqual([waiting.id])
  })

  it('lượt đã có đơn chờ thì không xóa hẳn được như khách nhập nhầm', async () => {
    const visitId = await visitAt()
    await pend(f.hoa, visitId, [f.beer])
    const { version } = (await rows<{ version: number }>('SELECT version FROM visits WHERE id = ?', [visitId]))[0]!
    await expect(purgeVisit(actor, { id: visitId, version })).rejects.toMatchObject({ status: 409, code: 'ENTRY_HAS_SALES' })
  })
})
