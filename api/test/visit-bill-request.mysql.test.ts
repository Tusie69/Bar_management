/**
 * 26/12/2026 — Phục vụ báo tính tiền, qua Express + MySQL thật. Cần migration 0103.
 *
 * Báo gắn với LƯỢT KHÁCH: ai gọi món được thì báo và bỏ báo được, đổi hay ghép bàn vẫn còn, gọi thêm món thì tự bỏ.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import type { BillListItem, BillView, SessionBillsView } from '../src/modules/bills/bill.model.js'
import { requestBill, withdrawBillRequest } from '../src/modules/tables/visit-bill-request.repository.js'
import { requestOrderCancellation } from '../src/modules/orders/order-adjustment.repository.js'
import { mergeVisitTables, moveVisit } from '../src/modules/visits/visit.repository.js'
import {
  addTable, enable, errorCode, get, issuedBill, key, mysqlDescribe, ok, openVisit, order, post, put, resetCashierFixture, rows,
  today, type Session,
} from './support/cashier-fixture.js'
import {
  actor, clearFixture, initializeFixture, login, otherVenueId, seedFixtureAccount, signInAtPortal, tableId,
} from './support/integration-fixture.js'

interface FloorView {
  tables: { tableId: number; waiterPhase: string | null; billRequest: { requestedAt: string; byName: string } | null }[]
}

mysqlDescribe('Báo tính tiền (MySQL)', () => {
  let lan: Session
  let nam: Session
  let cashier: Session

  beforeAll(initializeFixture)
  beforeEach(async () => {
    cashier = (await resetCashierFixture()).cashier
    await seedFixtureAccount(9871, 'bao_lan', 'WAITER')
    await seedFixtureAccount(9872, 'bao_nam', 'BAR')
    lan = await signInAtPortal('bao_lan', 'waiter')
    nam = await signInAtPortal('bao_nam', 'waiter')
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  const path = (visitId: number) => `/waiter/visits/${visitId}/bill-request`
  const ask = (visitId: number, by = lan) => put(by, path(visitId), {})
  const withdraw = (visitId: number, by = lan) =>
    by.agent.delete(`/api/v1${path(visitId)}`).set('Origin', env.webOrigin).set('X-CSRF-Token', by.csrfToken).send({})
  const shown = async (table = tableId) =>
    (await ok<FloorView>(get(lan, `/tables/service?date=${today()}`))).tables.find((entry) => entry.tableId === table)!
  const changeSeq = async () =>
    Number((await rows<{ change_seq: string }>('SELECT change_seq FROM venues WHERE id = ?', [actor.venueId]))[0]!.change_seq)

  it('ghi đúng người và giờ báo, mọi máy Phục vụ thấy, trạng thái bàn không đổi', async () => {
    const visitId = await openVisit()
    await order(visitId)
    expect((await shown()).billRequest).toBeNull()
    const phase = (await shown()).waiterPhase

    expect(await ok(ask(visitId))).toEqual({ billRequested: true, changed: true })

    const table = await shown()
    expect(table.billRequest?.byName).toBe('bao_lan')
    expect(Math.abs(Date.now() - Date.parse(table.billRequest!.requestedAt))).toBeLessThan(60_000)
    expect(table.waiterPhase).toBe(phase)
  })

  it('báo lần hai giữ người báo đầu tiên và không làm cả quán tải lại', async () => {
    const visitId = await openVisit()
    await order(visitId)
    await ok(ask(visitId))
    const before = await changeSeq()
    // `changed: false`: máy của Nam không được mời Hoàn tác báo của Lan.
    expect(await ok(ask(visitId, nam))).toEqual({ billRequested: true, changed: false })
    expect((await shown()).billRequest?.byName).toBe('bao_lan')
    expect(await changeSeq()).toBe(before)
  })

  it('hai máy báo cùng lúc: một người được ghi, không máy nào lỗi', async () => {
    const visitId = await openVisit()
    await order(visitId)
    const before = await changeSeq()
    const answers = await Promise.all([ask(visitId), ask(visitId, nam), ask(visitId)])
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200])
    expect(answers.filter((answer) => (answer.body as { changed: boolean }).changed)).toHaveLength(1)
    expect(await changeSeq()).toBe(before + 1)
  })

  it('người khác bỏ báo được; bỏ lần hai không báo lỗi', async () => {
    const visitId = await openVisit()
    await order(visitId)
    await ok(ask(visitId))
    expect((await withdraw(visitId, nam)).body).toEqual({ billRequested: false })
    expect((await shown()).billRequest).toBeNull()
    expect((await withdraw(visitId, nam)).status).toBe(200)
  })

  it('từ chối bàn chưa có món, món đã hủy hết, bàn đã trả tiền và lượt đã đóng', async () => {
    const visitId = await openVisit()
    let refused = await ask(visitId)
    expect([refused.status, errorCode(refused)]).toEqual([409, 'VISIT_HAS_NO_ITEMS'])

    await order(visitId)
    const [placed] = await rows<{ id: number }>('SELECT id FROM sales_orders WHERE visit_id = ?', [visitId])
    await requestOrderCancellation(actor, {
      orderId: Number(placed!.id), reason: 'Khách đổi ý không uống nữa', direct: true, idempotencyKey: key(),
    })
    refused = await ask(visitId)
    expect([refused.status, errorCode(refused)]).toEqual([409, 'VISIT_HAS_NO_ITEMS'])

    const other = await addTable(9873, 'A9')
    const bill = await issuedBill(other)
    await databasePool.execute(
      'UPDATE visits SET paid_marked_at = UTC_TIMESTAMP(3), paid_marked_by_user_id = ? WHERE id = ?', [actor.userId, bill.visitId])
    refused = await ask(bill.visitId)
    expect([refused.status, errorCode(refused)]).toEqual([409, 'VISIT_ALREADY_PAID'])

    await databasePool.execute(
      "UPDATE visits SET ended_at = UTC_TIMESTAMP(3), ended_by_user_id = ?, end_reason = 'GUEST_LEFT' WHERE id = ?",
      [actor.userId, visitId])
    refused = await ask(visitId)
    expect([refused.status, errorCode(refused)]).toEqual([409, 'VISIT_CLOSED'])
  })

  it('quán khác, mã sai và người không được gọi món đều bị từ chối', async () => {
    const visitId = await openVisit()
    await order(visitId)
    const elsewhere = { ...actor, venueId: otherVenueId }
    await expect(requestBill(elsewhere, visitId)).rejects.toMatchObject({ status: 404, code: 'VISIT_NOT_FOUND' })
    await ok(ask(visitId))
    await expect(withdrawBillRequest(elsewhere, visitId)).resolves.toBe(false)
    expect((await shown()).billRequest?.byName).toBe('bao_lan')
    await ok(withdraw(visitId))

    expect((await ask(999_999)).status).toBe(404)
    expect((await put(lan, '/waiter/visits/abc/bill-request', {})).status).toBe(400)
    expect((await ask(visitId, await login())).status).toBe(403)
    const noCsrf = await lan.agent.put(`/api/v1${path(visitId)}`).set('Origin', env.webOrigin).send({})
    expect(noCsrf.status).toBe(403)
    expect((await shown()).billRequest).toBeNull()
  })

  it('gọi thêm món thì báo tự bỏ và phản hồi nói rõ; đơn bị từ chối thì báo còn nguyên', async () => {
    const visitId = await openVisit()
    await order(visitId)
    await ok(ask(visitId))
    const [price] = await rows<{ id: number; variant_id: number }>(
      'SELECT id, variant_id FROM menu_variant_prices WHERE venue_id = ? ORDER BY id DESC LIMIT 1', [actor.venueId])
    const line = { variantId: Number(price!.variant_id), priceId: Number(price!.id), priceVersion: 1, quantity: 1 }

    const wrongPrice = await post(lan, '/waiter/orders', {
      visitId, idempotencyKey: key(), lines: [{ ...line, priceVersion: 99 }],
    })
    expect(wrongPrice.status).toBe(409)
    expect((await shown()).billRequest?.byName).toBe('bao_lan')

    const body = { visitId, idempotencyKey: key(), lines: [line] }
    const placed = await ok<{ order: { billRequestCleared: boolean } }>(post(lan, '/waiter/orders', body))
    expect(placed.order.billRequestCleared).toBe(true)
    expect((await shown()).billRequest).toBeNull()

    // Báo lại rồi gửi trùng mã: đơn cũ được trả về và báo mới KHÔNG bị xóa theo.
    await ok(ask(visitId))
    await ok(post(lan, '/waiter/orders', body))
    expect((await shown()).billRequest?.byName).toBe('bao_lan')

    const next = await ok<{ order: { billRequestCleared: boolean } }>(
      post(lan, '/waiter/orders', { ...body, idempotencyKey: key() }))
    expect(next.order.billRequestCleared).toBe(true)
    const last = await ok<{ order: { billRequestCleared: boolean } }>(
      post(lan, '/waiter/orders', { ...body, idempotencyKey: key() }))
    expect(last.order.billRequestCleared).toBe(false)
  })

  it('đổi bàn rồi ghép bàn: báo đi theo khách', async () => {
    const second = await addTable(9874, 'A7')
    const third = await addTable(9875, 'A8')
    const visitId = await openVisit()
    await order(visitId)
    await ok(ask(visitId))
    const version = async () =>
      Number((await rows<{ version: number }>('SELECT version FROM visits WHERE id = ?', [visitId]))[0]!.version)

    await moveVisit(actor, { visitId, expectedVersion: await version(), tableIds: [second] })
    expect((await shown(second)).billRequest?.byName).toBe('bao_lan')
    expect((await shown()).billRequest).toBeNull()

    await mergeVisitTables(actor, { visitId, expectedVersion: await version(), tableIds: [second, third] })
    expect((await shown(third)).billRequest?.byName).toBe('bao_lan')
  })

  it('ngày sự kiện, bàn chưa đủ chai thì phải ghi lý do trước', async () => {
    const visitId = await openVisit()
    await order(visitId)
    await databasePool.execute(
      `INSERT INTO bottle_events (organization_id, venue_id, business_date, name, min_bottles, category_codes, created_by_user_id)
       VALUES (?, ?, ?, 'Đêm nhạc', 1, CAST('["WHISKY"]' AS JSON), ?)`,
      [actor.organizationId, actor.venueId, today(), actor.userId])
    const refused = await ask(visitId)
    expect([refused.status, errorCode(refused)]).toEqual([409, 'BOTTLE_MINIMUM_NOT_MET'])
    expect((await shown()).billRequest).toBeNull()

    await ok(post(lan, `/bottle-events/visits/${visitId}/waivers`, { reason: 'Khách quen, quản lý đồng ý', idempotencyKey: key() }))
    await ok(ask(visitId))
    expect((await shown()).billRequest?.byName).toBe('bao_lan')
  })

  const listed = async (visitId: number) =>
    (await ok<{ items: BillListItem[] }>(get(cashier, `/bills?businessDate=${today()}`))).items
      .find((item) => item.visitId === visitId)!
  const session = async (visitId: number) =>
    (await ok<{ session: SessionBillsView }>(get(cashier, `/bills/session/${visitId}`))).session

  it('Thu ngân thấy ai báo và ai đang gọi món, ở cả danh sách và màn của bàn', async () => {
    const visitId = await openVisit()
    await order(visitId)
    expect(await listed(visitId)).toMatchObject({ billRequest: null, orderingBy: null })

    await ok(ask(visitId))
    await ok(put(nam, `/waiter/visits/${visitId}/ordering`, {}))
    const { billRequest } = await shown()
    for (const view of [await listed(visitId), await session(visitId)]) {
      expect(view).toMatchObject({ billRequest, orderingBy: 'bao_nam' })
    }

    // Máy của Nam tắt ngang: dấu gọi món hết hạn sau 3 phút, báo tính tiền thì không.
    await databasePool.execute(
      'UPDATE visits SET ordering_since = UTC_TIMESTAMP(3) - INTERVAL 181 SECOND WHERE id = ?', [visitId])
    for (const view of [await listed(visitId), await session(visitId)]) {
      expect(view).toMatchObject({ billRequest, orderingBy: null })
    }
  })

  it('trả đủ tiền thì báo mất; hủy bill đã thu xong không thấy báo cũ', async () => {
    await enable('voidPaid')
    const visitId = await openVisit()
    await order(visitId)
    await ok(ask(visitId))
    const bill = (await ok<{ bill: BillView }>(post(cashier, '/bills', { visitId, idempotencyKey: key() }))).bill
    // Xuất hóa đơn chưa phải là thu tiền: bàn vẫn đang chờ Thu ngân ra.
    expect((await listed(visitId)).billRequest?.byName).toBe('bao_lan')
    await ok(post(cashier, `/bills/${bill.id}/payments`, {
      method: 'CASH', tenderedAmountVnd: bill.totalVnd, idempotencyKey: key(),
    }))
    const [paid] = await rows<{ bill_requested_at: Date | null; bill_requested_by_user_id: number | null }>(
      'SELECT bill_requested_at, bill_requested_by_user_id FROM visits WHERE id = ?', [visitId])
    expect(paid).toMatchObject({ bill_requested_at: null, bill_requested_by_user_id: null })
    expect((await session(visitId)).billRequest).toBeNull()
  })

  it('lượt đã đóng khi còn nợ không còn mang báo', async () => {
    const visitId = await openVisit()
    await order(visitId)
    await ok(ask(visitId))
    await databasePool.execute(
      "UPDATE visits SET ended_at = UTC_TIMESTAMP(3), ended_by_user_id = ?, end_reason = 'GUEST_LEFT' WHERE id = ?",
      [actor.userId, visitId])
    expect(await session(visitId)).toMatchObject({ status: 'CLOSED_UNPAID', billRequest: null, orderingBy: null })
    const { items } = await ok<{ items: BillListItem[] }>(get(cashier, '/bills/outstanding'))
    expect(items.find((item) => item.visitId === visitId)?.billRequest).toBeNull()
  })

  it('nhóm khách đứng ở MID9 cũng báo được và hiện trong danh sách nhóm', async () => {
    await databasePool.execute("UPDATE venues SET code = 'MID9' WHERE id = ?", [actor.venueId])
    const reception = await login()
    await ok(put(reception, '/settings/social', { enabled: true }))
    const added = await reception.agent.post('/api/v1/social/groups').set('Origin', env.webOrigin)
      .set('X-CSRF-Token', reception.csrfToken).set('Idempotency-Key', key()).send({
        partySize: 2, guestMix: { local: 2, russian: 0, european: 0, asian: 0, foreignUnknown: 0 },
      })
    const { visitId } = added.body as { visitId: number }
    await order(visitId)
    await ok(ask(visitId))
    const view = await ok<{ social: { groups: { visitId: number; billRequest: { byName: string } | null }[] } | null }>(
      get(lan, `/tables/service?date=${today()}`))
    expect(view.social?.groups.find((group) => group.visitId === visitId)?.billRequest?.byName).toBe('bao_lan')
  })
})
