/** Đợt 3, Việc 2 — huỷ bill đã thu, hoàn tiền, và báo cáo sau khi huỷ. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView, PaymentView } from '../src/modules/bills/bill.model.js'
import { closeBill, getSessionBills, listOutstandingBills } from '../src/modules/bills/bill.repository.js'
import type { BillVoidView, SettledBillsView } from '../src/modules/bills/void.repository.js'
import { businessReport, dailyReconciliation } from '../src/modules/reports/report.repository.js'
import {
  DRINK_TOTAL_VND, enable, errorCode, get, grant, issuedBill, key, mysqlDescribe, ok, openVisit, order, post,
  resetCashierFixture, rows, today, type Session,
} from './support/cashier-fixture.js'
import {
  actor, clearFixture, initializeFixture, login, otherVenueId, seedFixtureAccount, signInAtPortal, tableId,
} from './support/integration-fixture.js'

const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)

mysqlDescribe('Đợt 3 — Việc 2: huỷ bill đã thu', () => {
  let cashier: Session
  let owner: Session

  beforeAll(initializeFixture)
  beforeEach(async () => {
    ({ cashier } = await resetCashierFixture())
    await enable('voidPaid')
    await grant(9861, 'payment.void')
    owner = await login('integration_owner')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  const payCash = async (bill: BillView) =>
    ok(post(cashier, `/bills/${bill.id}/payments`, { method: 'CASH', tenderedAmountVnd: bill.totalVnd, idempotencyKey: key() }))
  const payTransfer = async (bill: BillView) => {
    const { payment } = await ok<{ payment: PaymentView }>(
      post(cashier, `/bills/${bill.id}/payments`, { method: 'BANK_TRANSFER', idempotencyKey: key() }))
    await ok(post(cashier, `/bills/${bill.id}/payments/${payment.id}/confirm`, { observedTransfer: true, idempotencyKey: key() }))
  }
  const voidBill = (bill: BillView, body: object = {}, session = cashier) =>
    post(session, `/bills/${bill.id}/void`, { refundMethod: 'CASH', reason: 'Thu nhầm bàn', idempotencyKey: key(), ...body })
  /** Đưa bill và lần thu về ca hôm qua, như khi huỷ sang ca sau. */
  const moveToYesterday = async (bill: BillView) => {
    const date = dayBefore(bill.businessDate)
    await databasePool.execute('UPDATE bills SET business_date = ? WHERE id = ?', [date, bill.id])
    await databasePool.execute(
      'UPDATE bill_payments SET business_date = ?, confirmed_at = confirmed_at - INTERVAL 1 DAY WHERE bill_id = ?', [date, bill.id])
    return date
  }

  it('huỷ trong ca: bill VOIDED, ghi đủ bàn, lượt, cách hoàn, người hoàn, lý do; món về chưa thu', async () => {
    const bill = await issuedBill()
    await payCash(bill)
    const { void: result } = await ok<{ void: BillVoidView }>(voidBill(bill))
    expect(result).toMatchObject({
      billCode: bill.billCode, visitId: bill.visitId, tableLabel: bill.tableCodes[0], refundMethod: 'CASH',
      refundAmountVnd: DRINK_TOTAL_VND, reason: 'Thu nhầm bàn', businessDate: today(),
    })
    expect(await rows('SELECT status, paid_at FROM bills WHERE id = ?', [bill.id])).toMatchObject([{ status: 'VOIDED', paid_at: null }])
    // Lần thu còn nguyên người thu và giờ thu.
    const [payment] = await rows<{ status: string; confirmed_at: unknown }>('SELECT status, confirmed_at FROM bill_payments WHERE bill_id = ?', [bill.id])
    expect(payment!.status).toBe('REFUNDED')
    expect(payment!.confirmed_at).not.toBeNull()
    const [log] = await rows<{ changes: unknown }>("SELECT changes FROM operation_log WHERE action = 'BILL_PAYMENT_VOIDED'")
    expect(JSON.stringify(log!.changes)).toContain('Thu nhầm bàn')
  })

  it('bàn đã có khách mới: khoản cũ vào danh sách chưa thu, không gắn lại vào bàn, rồi thu lại được', async () => {
    const bill = await issuedBill()
    await payCash(bill)
    const newcomers = await openVisit(tableId)
    await order(newcomers)
    await ok(voidBill(bill))

    const { items } = await listOutstandingBills(actor)
    expect(items.map((item) => item.visitId)).toEqual([bill.visitId])
    expect(items[0]).toMatchObject({ dueTotalVnd: DRINK_TOTAL_VND, tableCodes: bill.tableCodes })
    // Khách đang ngồi không thấy món cũ, và lượt cũ vẫn đóng.
    expect((await getSessionBills(actor, newcomers)).unbilledLineCount).toBe(1)
    expect(await rows('SELECT ended_at FROM visits WHERE id = ? AND ended_at IS NULL', [bill.visitId])).toEqual([])
    expect(await rows('SELECT visit_id FROM table_allocations WHERE table_id = ? AND released_at IS NULL', [tableId]))
      .toMatchObject([{ visit_id: String(newcomers) }])

    const again = await closeBill(actor, { visitId: bill.visitId, idempotencyKey: key() })
    expect(again.totalVnd).toBe(bill.totalVnd)
    expect(again.billCode).not.toBe(bill.billCode)
    await payCash(again)
    expect((await listOutstandingBills(actor)).items).toEqual([])
    expect((await dailyReconciliation(actor, today())).collectedVnd).toBe(DRINK_TOTAL_VND)
  })

  it('bàn còn khách và còn bill khác: huỷ một bill không đụng bill kia', async () => {
    const first = await issuedBill()
    await order(first.visitId, 2)
    await payCash(first)
    await ok(voidBill(first))
    const session = await getSessionBills(actor, first.visitId)
    expect(session.status).toBe('SERVING')
    expect(session.unbilledLines.reduce((sum, line) => sum + line.quantity, 0)).toBe(3)
  })

  it('doanh thu và đối soát trừ đúng khi huỷ trong ca', async () => {
    await payCash(await issuedBill())
    const second = await issuedBill(tableId, 2)
    await payTransfer(second)
    await ok(voidBill(second))
    const date = today()
    const result = await dailyReconciliation(actor, date)
    expect(result).toMatchObject({ expectedVnd: DRINK_TOTAL_VND, collectedVnd: DRINK_TOTAL_VND, differenceVnd: 0, mismatchCount: 0 })
    // Thu chuyển khoản mà trả lại tiền mặt: két hụt đúng số đó.
    expect(result.voids.cashEffectVnd).toBe(-second.totalVnd)
    expect(result.voids.items).toMatchObject([{ billCode: second.billCode, paymentMethod: 'BANK_TRANSFER', refundMethod: 'CASH' }])
    expect((await businessReport(actor, { from: date, to: date })).totals.revenueVnd).toBe(DRINK_TOTAL_VND)
  })

  it('huỷ sang ca sau: chỉ Chủ quán hoặc Admin có quyền sửa; doanh thu ca cũ giảm, tiền hoàn ghi ở ca này', async () => {
    const bill = await issuedBill()
    await payCash(bill)
    const yesterday = await moveToYesterday(bill)
    const refused = await voidBill(bill)
    expect([refused.status, errorCode(refused)]).toEqual([403, 'VOID_EARLIER_SHIFT_FORBIDDEN'])
    expect((await get(cashier, `/bills/settled?businessDate=${yesterday}`)).body).toMatchObject({ canVoid: false })

    await seedFixtureAccount(9871, 'dot3_viewer', 'ADMIN')
    await databasePool.execute("UPDATE membership_roles SET access_level = 'READ_ONLY' WHERE membership_id = 9871")
    expect((await voidBill(bill, {}, await signInAtPortal('dot3_viewer', 'admin'))).status).toBe(403)

    expect((await get(owner, `/bills/settled?businessDate=${yesterday}`)).body).toMatchObject({ canVoid: true })
    await ok(voidBill(bill, {}, owner))
    const [before, now] = [await dailyReconciliation(actor, yesterday), await dailyReconciliation(actor, today())]
    expect(before).toMatchObject({ expectedVnd: 0, collectedVnd: 0, differenceVnd: 0 })
    expect(now).toMatchObject({ expectedVnd: 0, collectedVnd: 0, differenceVnd: 0 })
    // Tiền mặt vào két hôm qua, ra khỏi két hôm nay.
    expect([before.voids.cashEffectVnd, now.voids.cashEffectVnd]).toEqual([DRINK_TOTAL_VND, -DRINK_TOTAL_VND])
    expect(now.voids.items).toMatchObject([{ billBusinessDate: yesterday, refundBusinessDate: today() }])
  })

  it('bắt buộc lý do và cách hoàn; chưa thu, đã huỷ, hoặc quán khác thì từ chối', async () => {
    const bill = await issuedBill()
    expect(errorCode(await voidBill(bill))).toBe('BILL_NOT_PAID')
    await payCash(bill)
    expect(errorCode(await voidBill(bill, { reason: ' ' }))).toBe('INVALID_VOID_REASON')
    expect(errorCode(await voidBill(bill, { refundMethod: undefined }))).toBe('INVALID_REFUND_METHOD')
    expect(errorCode(await voidBill(bill, { refundMethod: 'DEBT_CANCEL' }))).toBe('REFUND_METHOD_NOT_ALLOWED')
    expect((await post(cashier, `/bills/${bill.id + 999}/void`, { refundMethod: 'CASH', reason: 'Sai quán', idempotencyKey: key() })).status).toBe(404)
    await ok(voidBill(bill))
    expect(errorCode(await voidBill(bill))).toBe('BILL_ALREADY_VOIDED')
    expect(await rows('SELECT 1 FROM bill_voids WHERE venue_id = ?', [otherVenueId])).toEqual([])
  })

  it('bấm hai lần hoặc hai máy cùng huỷ thì chỉ hoàn một lần', async () => {
    const bill = await issuedBill()
    await payCash(bill)
    const body = { idempotencyKey: key() }
    const same = await Promise.all([voidBill(bill, body), voidBill(bill, body), voidBill(bill)])
    expect(same.filter((response) => response.status === 200).length).toBeGreaterThanOrEqual(1)
    expect(await rows('SELECT id FROM bill_voids')).toHaveLength(1)
  })

  it('không có quyền thì 403; quán chưa bật thì 501 như trước; danh sách đã thu hiện bill huỷ', async () => {
    const bill = await issuedBill()
    await payCash(bill)
    await databasePool.execute('DELETE FROM user_permission_overrides WHERE user_id = 9861')
    expect((await voidBill(bill)).status).toBe(403)
    await databasePool.execute("DELETE FROM venue_settings WHERE `key` = 'payment_features'")
    expect((await voidBill(bill)).status).toBe(501)
    await enable('voidPaid')
    await ok(voidBill(bill, { refundMethod: 'BANK_TRANSFER' }, owner))
    const list = (await get(cashier, '/bills/settled')).body as SettledBillsView
    expect(list).toMatchObject({ canVoid: false, items: [{ billCode: bill.billCode, method: 'CASH', void: { refundMethod: 'BANK_TRANSFER' } }] })
  })
})
