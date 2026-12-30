/** Đợt 4 · Phiên D: quản lý hoàn tiền từng món trên bill đã thu. Cần migration 0110. */
import type { ResultSetHeader } from 'mysql2/promise'
import type { Response } from 'supertest'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import { getSessionBills, listOutstandingBills } from '../src/modules/bills/bill.repository.js'
import { buildBillTotals } from '../src/modules/bills/bill-total.js'
import type { CashDrawerView } from '../src/modules/bills/cash-drawer.repository.js'
import type { DebtBookView } from '../src/modules/bills/debt.repository.js'
import type { BillGroupView } from '../src/modules/bills/group.repository.js'
import type { BillRefundView } from '../src/modules/bills/refund-history.js'
import type { RefundOptionsView, RefundPreviewView } from '../src/modules/bills/refund.repository.js'
import type { SettledBillsView } from '../src/modules/bills/void.repository.js'
import { issue, pay, pick, split } from './support/bill-split-fixture.js'
import {
  addTable, enable, errorCode, get, grant, key, mysqlDescribe, ok, post, put, rows, today, type Session,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture } from './support/integration-fixture.js'
import { resetLeaderFixture, submit, TABLE_A, TABLE_B, visitAt, type LeaderFixture, type MenuLine } from './support/leader-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

interface Placed { orderId: number; tickets: { ticketId: number; station: string }[] }
type Kind = 'NOT_MADE' | 'UNOPENED' | 'MADE' | 'VENUE_FAULT'
interface Item { orderLineId: number; quantity: number; returnKind: Kind; confirmMismatch?: boolean }

const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)

mysqlDescribe('Hoàn tiền từng món trên bill đã thu', () => {
  let f: LeaderFixture
  /** 45.500đ và 300đ: giá lẻ để thấy phần làm tròn. */
  let tea: MenuLine
  let ice: MenuLine

  beforeAll(initializeFixture)
  beforeEach(async () => {
    f = await resetLeaderFixture()
    await enable('voidPaid', 'cashDrawer', 'splitMerge', 'groupCollect', 'credit')
    const categoryId = await insertMenuCategory(actor.venueId, 'LE')
    const item = async (code: string, amount: number): Promise<MenuLine> => {
      const itemId = await insertMenuItem({
        venueId: actor.venueId, categoryId, code, name: code, station: 'BAR', verifiedByUserId: actor.userId,
      })
      const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: 'GLASS', unit: 'GLASS' })
      return { variantId, priceId: await insertMenuPrice(actor.venueId, variantId, amount), priceVersion: 1, quantity: 1 }
    }
    tea = await item('TRA', 45_500)
    ice = await item('DA', 300)
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  const place = async (visitId: number, ...lines: MenuLine[]) => {
    const { order } = await ok<{ order: Placed }>(submit(f.owner, visitId, lines))
    const ids = (await rows<{ id: number }>('SELECT id FROM sales_order_lines WHERE order_id = ? ORDER BY line_no', [order.orderId]))
      .map((row) => Number(row.id))
    return { ...order, ids }
  }
  const brew = async (order: Placed, to: 'ACCEPTED' | 'READY' = 'READY') => {
    const { ticketId } = order.tickets.find((ticket) => ticket.station === 'BAR')!
    let version = 1
    for (const toStatus of to === 'READY' ? ['ACCEPTED', 'PREPARING', 'READY'] : ['ACCEPTED']) {
      version = (await ok<{ ticket: { version: number } }>(post(f.bartender, `/preparation/bar/tickets/${ticketId}/transition`,
        { toStatus, expectedVersion: version, idempotencyKey: key() }))).ticket.version
    }
  }
  /** Bàn gọi món, xuất bill và thu tiền mặt. */
  const paid = async (lines: MenuLine[], table = TABLE_A, method: object = {}) => {
    const visitId = await visitAt(table)
    const order = await place(visitId, ...lines)
    const bill = await issue(f.cashier, visitId)
    await ok(pay(f.cashier, bill.id, method))
    return { visitId, order, bill }
  }
  const one = (orderLineId: number, returnKind: Kind = 'NOT_MADE', quantity = 1, extra: object = {}): Item =>
    ({ orderLineId, quantity, returnKind, ...extra })
  const preview = (billId: number, items: Item[], by: Session = f.owner) => post(by, `/bills/${billId}/refunds/preview`, { items })
  const refundWith = (billId: number, items: Item[], patch: object = {}, by: Session = f.owner) =>
    post(by, `/bills/${billId}/refunds`, { items, method: 'CASH', reason: 'Khách trả món', idempotencyKey: key(), ...patch })
  /** Như màn hình làm: xem trước rồi gửi đúng số vừa thấy. */
  const refund = async (billId: number, items: Item[], patch: object = {}): Promise<BillRefundView> => {
    const seen = (await ok<{ preview: RefundPreviewView }>(preview(billId, items))).preview
    return (await ok<{ refund: BillRefundView }>(
      refundWith(billId, items, { expectedAmountVnd: seen.amountVnd, ...patch }))).refund
  }
  const lineOf = async (id: number) => (await rows<{ net: number; cancelled: number; waste: number }>(
    `SELECT net_quantity AS net, cancelled_quantity AS cancelled,
            (SELECT IFNULL(SUM(waste_quantity), 0) FROM sales_order_cancellations WHERE line_id = l.id AND status = 'APPROVED') AS waste
       FROM sales_order_lines AS l WHERE id = ?`, [id])).map((row) => [Number(row.net), Number(row.cancelled), Number(row.waste)])[0]
  const billOf = async (id: number) => (await ok<{ bill: BillView }>(get(f.owner, `/bills/${id}`))).bill
  const drawer = async () => (await ok<CashDrawerView>(get(f.cashier, '/cash-drawer'))).current!
  const openDrawer = () => ok(post(f.cashier, '/cash-drawer/shifts', { openingVnd: 500_000, idempotencyKey: key() }))
  const voidBill = (billId: number) =>
    post(f.owner, `/bills/${billId}/void`, { refundMethod: 'CASH', reason: 'Thu nhầm bàn', idempotencyKey: key() })
  const stored = () => rows<{ amount: number }>('SELECT amount_vnd AS amount FROM bill_refunds ORDER BY id')
  const moveToYesterday = async (bill: BillView) => {
    const date = dayBefore(bill.businessDate)
    await rows('UPDATE bills SET business_date = ? WHERE id = ?', [date, bill.id])
    await rows('UPDATE bill_payments SET business_date = ? WHERE bill_id = ?', [date, bill.id])
    return date
  }

  it('chưa pha: hoàn đúng phần giảm, không hao hụt, không trừ kho; bill gốc giữ nguyên; két giảm đúng số', async () => {
    await openDrawer()
    const { bill, order } = await paid([f.wine, { ...f.beer, quantity: 3 }])
    expect(bill.totalVnd).toBe(1_155_000)
    const items = [one(order.ids[1]!, 'NOT_MADE', 2)]
    expect((await ok<{ preview: RefundPreviewView }>(preview(bill.id, items))).preview)
      .toEqual({ amountVnd: 110_000, keptTotalVnd: 1_045_000, methods: ['CASH', 'BANK_TRANSFER'] })
    expect(await stored()).toEqual([])
    const done = await refund(bill.id, items)
    expect(done).toMatchObject({
      billId: bill.id, billCode: bill.billCode, amountVnd: 110_000, method: 'CASH', reason: 'Khách trả món', businessDate: today(),
      items: [{ orderLineId: order.ids[1], itemName: 'BIA', quantity: 2, returnKind: 'NOT_MADE' }],
    })
    expect(done.refundedBy).not.toBe('')
    expect(await lineOf(order.ids[1]!)).toEqual([1, 2, 0])
    const after = await billOf(bill.id)
    expect(after).toMatchObject({ status: 'PAID', totalVnd: 1_155_000, refundedVnd: 110_000, refunds: [{ id: done.id, amountVnd: 110_000 }] })
    expect(after.lines.map((line) => line.quantity)).toEqual(bill.lines.map((line) => line.quantity))
    expect(await rows('SELECT status FROM bill_payments')).toEqual([{ status: 'CAPTURED' }])
    expect(await drawer()).toMatchObject({ cashInVnd: 1_155_000, refundVnd: 110_000, expectedVnd: 500_000 + 1_045_000 })
    const [log] = await rows<{ changes: unknown }>("SELECT changes FROM operation_log WHERE action = 'BILL_ITEMS_REFUNDED'")
    expect(JSON.stringify(log!.changes)).toContain('"amountVnd":110000')
  })

  it('chưa pha mà quầy đã nhận hoặc đã xong: hỏi lại, đồng ý thì hoàn', async () => {
    for (const [status, table] of [['ACCEPTED', TABLE_A], ['READY', TABLE_B]] as const) {
      const visitId = await visitAt(table)
      const order = await place(visitId, { ...f.beer, quantity: 2 })
      await brew(order, status)
      const bill = await issue(f.cashier, visitId)
      await ok(pay(f.cashier, bill.id))
      const asked = await refundWith(bill.id, [one(order.ids[0]!)], { expectedAmountVnd: 55_000 })
      expect([asked.status, errorCode(asked)]).toEqual([409, 'RETURN_KIND_MISMATCH'])
      expect((await refund(bill.id, [one(order.ids[0]!, 'NOT_MADE', 1, { confirmMismatch: true })])).amountVnd).toBe(55_000)
      expect(await lineOf(order.ids[0]!)).toEqual([1, 1, 0])
    }
  })

  it('chai còn nguyên về kho, lỗi của quán ghi hao, đã pha thì không hoàn, món không bán theo chai thì không trả nguyên', async () => {
    const { bill, order } = await paid([{ ...f.wine, quantity: 2 }, { ...f.beer, quantity: 2 }])
    const [wine, beer] = order.ids as [number, number]
    for (const [item, code] of [
      [one(wine, 'MADE'), 'REFUND_ITEM_MADE'], [one(beer, 'UNOPENED'), 'RETURN_NOT_BOTTLE'],
      [{ orderLineId: beer, quantity: 1 }, 'RETURN_KIND_REQUIRED'], [{ ...one(beer), returnKind: 'X' }, 'INVALID_RETURN_KIND'],
    ] as [Item, string][]) {
      expect(errorCode(await refundWith(bill.id, [item], { expectedAmountVnd: 55_000 }))).toBe(code)
      expect(errorCode(await preview(bill.id, [item]))).toBe(code)
    }
    expect((await refund(bill.id, [one(wine, 'UNOPENED'), one(beer, 'VENUE_FAULT')])).amountVnd).toBe(1_045_000)
    expect(await lineOf(wine)).toEqual([1, 1, 0])
    expect(await lineOf(beer)).toEqual([1, 1, 1])
    expect(await rows('SELECT policy, return_kind AS kind FROM sales_order_cancellations ORDER BY line_id')).toMatchObject([
      { policy: 'STANDARD', kind: 'UNOPENED' }, { policy: 'READY_WASTE', kind: 'VENUE_FAULT' },
    ])
  })

  it('hoàn hai lần rồi huỷ bill: tổng trả lại bằng đúng số đã thu, kể cả VAT 8% và giá lẻ', async () => {
    await rows('UPDATE venues SET vat_rate_basis_points = 800 WHERE id = ?', [actor.venueId])
    await openDrawer()
    const { bill, order, visitId } = await paid([{ ...tea, quantity: 3 }, { ...ice, quantity: 5 }])
    expect(bill.totalVnd).toBe(buildBillTotals([{ quantity: 1, unitPriceVnd: 0, amountVnd: 138_000 }], 800).totalVnd)
    await refund(bill.id, [one(order.ids[0]!)])
    await refund(bill.id, [one(order.ids[0]!), one(order.ids[1]!, 'NOT_MADE', 2)])
    // Sau mỗi lần hoàn, bill còn lại đúng bằng một bill chỉ có các món còn giữ.
    const kept = buildBillTotals([{ quantity: 1, unitPriceVnd: 0, amountVnd: 45_500 + 3 * 300 }], 800)
    const [net] = await rows<Record<'subtotal' | 'vat' | 'rounding' | 'total', number>>(
      `SELECT b.subtotal_vnd - SUM(r.subtotal_vnd) AS subtotal, b.vat_vnd - SUM(r.vat_vnd) AS vat,
              b.rounding_adjustment_vnd - SUM(r.rounding_vnd) AS rounding, b.total_vnd - SUM(r.amount_vnd) AS total
         FROM bills AS b JOIN bill_refunds AS r ON r.bill_id = b.id WHERE b.id = ? GROUP BY b.id`, [bill.id])
    expect([net!.subtotal, net!.vat, net!.rounding, net!.total].map(Number))
      .toEqual([kept.subtotalVnd, kept.vatVnd, kept.roundingAdjustmentVnd, kept.totalVnd])

    const { void: gone } = await ok<{ void: { refundAmountVnd: number } }>(voidBill(bill.id))
    expect(gone.refundAmountVnd).toBe(kept.totalVnd)
    expect((await stored()).reduce((sum, row) => sum + Number(row.amount), 0) + gone.refundAmountVnd).toBe(bill.totalVnd)
    expect(await drawer()).toMatchObject({ refundVnd: bill.totalVnd, expectedVnd: 500_000 })
    // Chỉ phần còn lại quay về chờ thu.
    expect((await listOutstandingBills(actor)).items).toMatchObject([{ visitId, dueTotalVnd: kept.totalVnd }])
    expect(errorCode(await refundWith(bill.id, [one(order.ids[0]!)], { expectedAmountVnd: 1_000 }))).toBe('BILL_NOT_PAID')
  })

  it('hoàn hết món: bill vẫn đã thu, còn 0đ, không huỷ được nữa', async () => {
    const { bill, order } = await paid([f.beer, tea])
    await refund(bill.id, [one(order.ids[0]!), one(order.ids[1]!)])
    expect(await billOf(bill.id)).toMatchObject({ status: 'PAID', refundedVnd: bill.totalVnd })
    expect((await ok<{ options: RefundOptionsView }>(get(f.owner, `/bills/${bill.id}/refund-options`))).options.items).toEqual([])
    const again = await refundWith(bill.id, [one(order.ids[0]!)], { expectedAmountVnd: 1_000 })
    expect([again.status, errorCode(again)]).toEqual([409, 'REFUND_QUANTITY_EXCEEDED'])
    const gone = await voidBill(bill.id)
    expect([gone.status, errorCode(gone)]).toEqual([409, 'BILL_FULLY_REFUNDED'])
    expect((await billOf(bill.id)).status).toBe('PAID')
  })

  it('làm tròn làm số hoàn về 0: nói rõ, không ghi lần hoàn 0đ', async () => {
    const { bill, order } = await paid([tea, ice])
    for (const response of [
      await preview(bill.id, [one(order.ids[1]!)]), await refundWith(bill.id, [one(order.ids[1]!)], { expectedAmountVnd: 1_000 }),
    ]) expect([response.status, errorCode(response)]).toEqual([409, 'REFUND_AMOUNT_ZERO'])
    expect(await stored()).toEqual([])
    expect(await lineOf(order.ids[1]!)).toEqual([1, 0, 0])
  })

  it('món tách ra hai bill: hoàn 1 ly ở bill đã thu không làm bill chưa thu sai số', async () => {
    const visitId = await visitAt()
    const beer = (await place(visitId, { ...f.beer, quantity: 3 })).ids[0]!
    const { now } = await ok<{ now: BillView }>(split(f.cashier, visitId, pick([beer, 2])))
    await ok(pay(f.cashier, now.id))
    const rest = (await getSessionBills(actor, visitId)).bills.find((bill) => bill.id !== now.id && bill.status !== 'VOIDED')
      ?? await issue(f.cashier, visitId)
    expect(rest.totalVnd).toBe(55_000)

    expect((await refund(now.id, [one(beer)])).amountVnd).toBe(55_000)
    const left = await billOf(rest.id)
    expect(left).toMatchObject({ status: 'AWAITING_PAYMENT', totalVnd: 55_000, needsRecalculation: false, refundedVnd: 0 })
    expect((await getSessionBills(actor, visitId)).unbilledLineCount).toBe(0)
    // Bill đã thu chỉ còn 1 ly để hoàn, không phải số của cả dòng món.
    expect(errorCode(await refundWith(now.id, [one(beer, 'NOT_MADE', 2)], { expectedAmountVnd: 110_000 }))).toBe('REFUND_QUANTITY_EXCEEDED')
    // Phần chưa thu vẫn xin trả được đúng 1 ly.
    const [line] = await rows<{ order_id: number; version: number }>('SELECT order_id, version FROM sales_order_lines WHERE id = ?', [beer])
    const giveBack = (quantity: number) => post(f.owner, `/waiter/orders/${line!.order_id}/lines/1/cancellations`, {
      direct: true, returnKind: 'NOT_MADE', expectedLineVersion: Number(line!.version), quantity, reason: 'Khách trả', idempotencyKey: key(),
    })
    const tooMany = await giveBack(2)
    expect((tooMany.body as { error: unknown }).error).toMatchObject({ code: 'ORDER_LINE_BILLED', details: { returnableQuantity: 1 } })
    await ok(pay(f.cashier, rest.id, { keepSeated: false }))
    expect((await rows('SELECT ended_at FROM visits WHERE id = ? AND ended_at IS NULL', [visitId]))).toEqual([])
  })

  it('món đã gọi mà khách còn ngồi: hoàn xong không có món nào quay về chờ thu', async () => {
    const visitId = await visitAt()
    const first = await place(visitId, { ...f.beer, quantity: 2 }, f.fries)
    const { now } = await ok<{ now: BillView }>(split(f.cashier, visitId, pick([first.ids[0]!, 2])))
    await ok(pay(f.cashier, now.id, { keepSeated: true }))
    await refund(now.id, [one(first.ids[0]!)])
    expect((await getSessionBills(actor, visitId)).unbilledLines.map((line) => line.itemName)).toEqual(['KHOAI'])
    const next = await issue(f.cashier, visitId)
    expect(next).toMatchObject({ totalVnd: 88_000, itemCount: 1 })
  })

  it('bill trong lần thu chung: hoàn được từng món, huỷ cả lần thu sau đó chỉ trả phần còn lại', async () => {
    await openDrawer()
    const bills: { bill: BillView; ids: number[] }[] = []
    for (const table of [TABLE_A, TABLE_B, await addTable(9841, 'B6')]) {
      const visitId = await visitAt(table)
      const { ids } = await place(visitId, f.beer, tea)
      bills.push({ bill: await issue(f.cashier, visitId), ids })
    }
    const total = bills.reduce((sum, { bill }) => sum + bill.totalVnd, 0)
    const { group } = await ok<{ group: BillGroupView }>(post(f.cashier, '/bill-groups', {
      billIds: bills.map(({ bill }) => bill.id), expectedTotalVnd: total, method: 'CASH', tenderedAmountVnd: total, idempotencyKey: key(),
    }))
    const [a, b] = bills as [typeof bills[0], typeof bills[0]]
    const partial = await refund(a.bill.id, [one(a.ids[0]!)])
    const whole = await refund(b.bill.id, [one(b.ids[0]!), one(b.ids[1]!)])
    const left = (await ok<{ group: BillGroupView }>(get(f.owner, `/bill-groups/${group.id}`))).group
    expect(left).toMatchObject({ totalVnd: total, refundedVnd: partial.amountVnd + whole.amountVnd })
    expect(left.bills.map((bill) => bill.refundedVnd)).toEqual([partial.amountVnd, whole.amountVnd, 0])
    await ok(post(f.owner, `/bill-groups/${group.id}/void`, { refundMethod: 'CASH', reason: 'Thu nhầm', idempotencyKey: key() }))
    expect(await rows('SELECT refund_amount_vnd AS n FROM bill_voids ORDER BY bill_id').then((all) => all.map((row) => Number(row.n))))
      .toEqual([a.bill.totalVnd - partial.amountVnd, 0, bills[2]!.bill.totalVnd])
    expect(await drawer()).toMatchObject({ refundVnd: total, expectedVnd: 500_000 })
  })

  it('bill ghi nợ: giảm nợ; khách đã trả gần hết thì phải bỏ lần trả nợ trước', async () => {
    const [staff] = await databasePool.execute<ResultSetHeader>(
      "INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, staff_role) VALUES (?, ?, 'STAFF', 'Công', 'LT')",
      [actor.organizationId, actor.venueId])
    expect((await put(f.owner, `/debts/limits/${staff.insertId}`, { limitVnd: 5_000_000 })).status).toBe(204)
    const credit = { method: 'CREDIT', tenderedAmountVnd: undefined,
      credit: { referrerId: staff.insertId, customerName: 'Khách Thử', phoneNumber: '0900000123' } }
    const { bill, order } = await paid([{ ...f.beer, quantity: 4 }], TABLE_A, credit)
    const beer = order.ids[0]!
    const debt = async () => (await ok<DebtBookView>(get(f.owner, '/debts'))).debts[0]!
    const repay = async (amountVnd: number) => ok(post(f.owner, `/debts/${(await debt()).id}/payments`,
      { method: 'CASH', amountVnd, idempotencyKey: key() }))
    expect((await ok<{ preview: RefundPreviewView }>(preview(bill.id, [one(beer)]))).preview.methods).toEqual(['DEBT_CANCEL'])
    expect(errorCode(await refundWith(bill.id, [one(beer)], { expectedAmountVnd: 55_000 }))).toBe('REFUND_METHOD_NOT_ALLOWED')

    await refund(bill.id, [one(beer)], { method: 'DEBT_CANCEL' })
    expect(await debt()).toMatchObject({ amountVnd: 165_000, remainingVnd: 165_000, status: 'OPEN' })
    await repay(100_000)
    const blocked = await refundWith(bill.id, [one(beer, 'NOT_MADE', 2)], { method: 'DEBT_CANCEL', expectedAmountVnd: 110_000 })
    expect([blocked.status, errorCode(blocked)]).toEqual([409, 'DEBT_PARTLY_REPAID'])
    expect(await lineOf(beer)).toEqual([3, 1, 0])
    await repay(10_000)
    await refund(bill.id, [one(beer)], { method: 'DEBT_CANCEL' })
    expect(await debt()).toMatchObject({ amountVnd: 110_000, repaidVnd: 110_000, remainingVnd: 0, status: 'PAID' })
  })

  it('bill ghi nợ chưa trả đồng nào mà hoàn hết: khoản nợ được xoá', async () => {
    const [staff] = await databasePool.execute<ResultSetHeader>(
      "INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, staff_role) VALUES (?, ?, 'STAFF', 'Công', 'LT')",
      [actor.organizationId, actor.venueId])
    await put(f.owner, `/debts/limits/${staff.insertId}`, { limitVnd: 5_000_000 })
    const { bill, order } = await paid([f.beer], TABLE_A, { method: 'CREDIT', tenderedAmountVnd: undefined,
      credit: { referrerId: staff.insertId, customerName: 'Khách Thử', phoneNumber: '0900000123' } })
    await refund(bill.id, [one(order.ids[0]!)], { method: 'DEBT_CANCEL' })
    expect((await ok<DebtBookView>(get(f.owner, '/debts'))).debts[0]).toMatchObject({ status: 'CANCELLED', remainingVnd: 0 })
  })

  it('chỉ quản lý hoàn được; quán chưa bật leader, bill chưa thu, quán khác thì từ chối', async () => {
    const { bill, order } = await paid([{ ...f.beer, quantity: 2 }])
    const items = [one(order.ids[0]!)]
    const attempt = (by: Session): Promise<Response> => refundWith(bill.id, items, { expectedAmountVnd: 55_000 }, by)
    for (const by of [f.cashier, f.hoa, f.lan]) expect((await attempt(by)).status).toBe(403)
    // Thu ngân được huỷ bill vẫn chưa phải quản lý.
    await grant(9861, 'payment.void')
    for (const response of [await attempt(f.cashier), await preview(bill.id, items, f.cashier),
      await get(f.cashier, `/bills/${bill.id}/refund-options`)]) {
      expect([response.status, errorCode(response)]).toEqual([403, 'REFUND_NEEDS_MANAGER'])
    }
    const settled = async (by: Session) => ok<SettledBillsView>(get(by, '/bills/settled'))
    expect([(await settled(f.cashier)).canRefund, (await settled(f.owner)).canRefund]).toEqual([false, true])
    // Người được tick quyền quản lý thì làm được, không cần là Chủ quán.
    await grant(9861, 'service_team.manage')
    await ok(attempt(f.cashier))
    expect((await settled(f.owner)).items[0]).toMatchObject({ refundedVnd: 55_000, refunds: [{ amountVnd: 55_000 }] })

    await ok(put(f.owner, '/settings/leader-orders', { enabled: false }))
    const off = await attempt(f.owner)
    expect([off.status, errorCode(off)]).toEqual([409, 'REFUND_NOT_ENABLED'])
    expect((await settled(f.owner)).canRefund).toBe(false)
    await ok(put(f.owner, '/settings/leader-orders', { enabled: true }))

    const waiting = await visitAt(TABLE_B)
    const other = await place(waiting, f.beer)
    const open = await issue(f.cashier, waiting)
    expect(errorCode(await refundWith(open.id, [one(other.ids[0]!)], { expectedAmountVnd: 55_000 }))).toBe('BILL_NOT_PAID')
    expect(errorCode(await refundWith(bill.id, [one(other.ids[0]!)], { expectedAmountVnd: 55_000 }))).toBe('REFUND_ITEM_NOT_ON_BILL')
    expect(errorCode(await refundWith(999_999_999, items, { expectedAmountVnd: 55_000 }))).toBe('BILL_NOT_FOUND')
  })

  it('bill ca trước: người được tick quyền không hoàn được, Chủ quán hoàn được và tiền ra ở ca này', async () => {
    const { bill, order } = await paid([{ ...f.beer, quantity: 2 }])
    await grant(9861, 'payment.void')
    await grant(9861, 'service_team.manage')
    const yesterday = await moveToYesterday(bill)
    const refused = await refundWith(bill.id, [one(order.ids[0]!)], { expectedAmountVnd: 55_000 }, f.cashier)
    expect([refused.status, errorCode(refused)]).toEqual([403, 'VOID_EARLIER_SHIFT_FORBIDDEN'])
    expect(await ok<SettledBillsView>(get(f.cashier, `/bills/settled?businessDate=${yesterday}`))).toMatchObject({ canRefund: false })
    expect((await refund(bill.id, [one(order.ids[0]!)])).businessDate).toBe(today())
  })

  it('hai máy cùng hoàn một món: một máy được; gửi lại cùng khoá chỉ hoàn một lần', async () => {
    const { bill, order } = await paid([f.beer, tea])
    const items = [one(order.ids[0]!)]
    const amount = (await ok<{ preview: RefundPreviewView }>(preview(bill.id, items))).preview.amountVnd
    const both = await Promise.all([1, 2].map(() => refundWith(bill.id, items, { expectedAmountVnd: amount })))
    expect(both.map((response) => response.status).sort()).toEqual([201, 409])
    expect(await stored()).toHaveLength(1)

    const body = { expectedAmountVnd: bill.totalVnd - amount, idempotencyKey: key() }
    const [first, second] = [await refundWith(bill.id, [one(order.ids[1]!)], body), await refundWith(bill.id, [one(order.ids[1]!)], body)]
    expect((second.body as { refund: BillRefundView }).refund.id).toBe((first.body as { refund: BillRefundView }).refund.id)
    expect(await stored()).toHaveLength(2)
  })

  it('số tiền vừa đổi, chọn trùng món, thiếu lý do hay số tiền: từ chối, không ghi gì', async () => {
    const { bill, order } = await paid([{ ...f.beer, quantity: 3 }])
    const beer = order.ids[0]!
    const changed = await refundWith(bill.id, [one(beer)], { expectedAmountVnd: 50_000 })
    expect((changed.body as { error: unknown }).error).toMatchObject({ code: 'REFUND_AMOUNT_CHANGED', details: { amountVnd: 55_000 } })
    for (const [send, code] of [
      [() => refundWith(bill.id, [one(beer), one(beer)], { expectedAmountVnd: 110_000 }), 'INVALID_REFUND_ITEMS'],
      [() => refundWith(bill.id, [], { expectedAmountVnd: 1_000 }), 'INVALID_REFUND_ITEMS'],
      [() => refundWith(bill.id, [one(beer, 'NOT_MADE', 0)], { expectedAmountVnd: 1_000 }), 'INVALID_REFUND_ITEMS'],
      [() => refundWith(bill.id, [one(beer)], { expectedAmountVnd: 55_000, reason: 'x' }), 'INVALID_REFUND_REASON'],
      [() => refundWith(bill.id, [one(beer)], {}), 'INVALID_REFUND_AMOUNT'],
      [() => refundWith(bill.id, [one(beer)], { expectedAmountVnd: 55_000, method: 'CARD' }), 'REFUND_METHOD_NOT_ALLOWED'],
    ] as [() => Promise<Response>, string][]) expect(errorCode(await send())).toBe(code)
    expect(await stored()).toEqual([])
    expect(await lineOf(beer)).toEqual([3, 0, 0])
  })

  it('trả món đã thu ở màn trả đồ: nói nhờ quản lý hoàn tiền, kèm mã bill để quản lý mở thẳng', async () => {
    const { bill, order } = await paid([f.beer])
    const response = await post(f.hoa, `/waiter/orders/${order.orderId}/lines/1/cancellations`,
      { direct: true, expectedLineVersion: 1, quantity: 1, reason: 'Khách trả', idempotencyKey: key() })
    expect((response.body as { error: unknown }).error).toMatchObject({
      code: 'ORDER_LINE_BILLED', message: 'Bill đã thu. Nhờ quản lý hoàn tiền món này.', details: { returnableQuantity: 0, billIds: [bill.id] },
    })
  })
})
