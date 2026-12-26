/** Đợt 3, Việc 6 — ghi nhận khách quẹt thẻ: thu lẻ, thu chung, trả nợ, hoàn, đối soát tách bốn cách trả. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import type { CashDrawerView } from '../src/modules/bills/cash-drawer.repository.js'
import type { DebtView } from '../src/modules/bills/debt.repository.js'
import type { BillGroupView } from '../src/modules/bills/group.repository.js'
import { dailyReconciliation } from '../src/modules/reports/report.repository.js'
import {
  addTable, DRINK_TOTAL_VND, enable, errorCode, get, grant, issuedBill, key, mysqlDescribe, ok, post, put,
  resetCashierFixture, rows, today, type Session,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, login } from './support/integration-fixture.js'

mysqlDescribe('Đợt 3 — Việc 6: quẹt thẻ', () => {
  let cashier: Session

  beforeAll(initializeFixture)
  beforeEach(async () => {
    ({ cashier } = await resetCashierFixture())
    await enable('card', 'voidPaid', 'cashDrawer', 'groupCollect', 'credit')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  const pay = (bill: BillView, body: object) => post(cashier, `/bills/${bill.id}/payments`, { idempotencyKey: key(), ...body })
  const swipe = (bill: BillView, cardReference: unknown = 'ftx-0091 23') => pay(bill, { method: 'CARD', cardReference })

  it('ghi mã giao dịch, bill xong ngay, không vào két tiền mặt', async () => {
    await ok(post(cashier, '/cash-drawer/shifts', { openingVnd: 50_000, idempotencyKey: key() }))
    const bill = await issuedBill()
    expect(bill.paymentMethods.at(-1)).toMatchObject({ method: 'CARD', available: true })
    const { bill: paid } = await ok<{ bill: BillView }>(swipe(bill))
    expect(paid).toMatchObject({ status: 'PAID', settledPayment: { method: 'CARD', cardReference: 'FTX-0091 23' } })
    expect((await ok<CashDrawerView>(get(cashier, '/cash-drawer'))).current).toMatchObject({ cashInVnd: 0, expectedVnd: 50_000 })
  })

  it('không nhận số thẻ, kể cả khi viết cách ra; không lưu gì khi từ chối', async () => {
    const bill = await issuedBill()
    // Dãy số giả dài bằng số thẻ.
    for (const value of ['0000000000000000', '0000 0000 0000 0000', '0000-0000-0000-000', 'THE 0000000000000']) {
      expect(errorCode(await swipe(bill, value))).toBe('CARD_NUMBER_NOT_ALLOWED')
    }
    for (const value of [undefined, '', '12', 'mã giao dịch', 'x'.repeat(41)]) {
      expect(errorCode(await swipe(bill, value ?? null))).toBe('INVALID_CARD_REFERENCE')
    }
    expect(await rows('SELECT id FROM bill_payments')).toHaveLength(0)
    await ok(swipe(bill, '000012345678'))
  })

  it('đối soát tách riêng tiền mặt, chuyển khoản, thẻ và ghi nợ', async () => {
    const owner = await login('integration_owner')
    const bills = [await issuedBill()]
    for (const [index, code] of ['N1', 'N2', 'N3'].entries()) bills.push(await issuedBill(await addTable(9841 + index, code), index + 2))
    await ok(pay(bills[0]!, { method: 'CASH', tenderedAmountVnd: 110_000 }))
    const { payment } = await ok<{ payment: { id: number } }>(pay(bills[1]!, { method: 'BANK_TRANSFER' }))
    await ok(post(cashier, `/bills/${bills[1]!.id}/payments/${payment.id}/confirm`, { observedTransfer: true, idempotencyKey: key() }))
    await ok(swipe(bills[2]!))
    const [staff] = await databasePool.execute(
      "INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name) VALUES (?, ?, 'STAFF', 'Công')",
      [actor.organizationId, actor.venueId])
    const referrerId = (staff as { insertId: number }).insertId
    await put(owner, `/debts/limits/${referrerId}`, { limitVnd: 1_000_000 })
    await ok(pay(bills[3]!, { method: 'CREDIT', credit: { referrerId, customerName: 'K', phoneNumber: '0900000123' } }))
    const day = await dailyReconciliation(actor, today())
    expect(day.byMethod.map((row) => [row.method, row.capturedVnd])).toEqual([
      ['CASH', DRINK_TOTAL_VND], ['BANK_TRANSFER', 2 * DRINK_TOTAL_VND], ['CARD', 3 * DRINK_TOTAL_VND], ['CREDIT', 4 * DRINK_TOTAL_VND],
    ])
    expect(day).toMatchObject({ differenceVnd: 0, mismatchCount: 0 })

    // Khách trả nợ bằng thẻ.
    const [{ id }] = (await ok<{ debts: [DebtView] }>(get(cashier, '/debts'))).debts
    const repay = (body: object) => post(cashier, `/debts/${id}/payments`, { method: 'CARD', amountVnd: 40_000, idempotencyKey: key(), ...body })
    expect(errorCode(await repay({}))).toBe('INVALID_CARD_REFERENCE')
    const { debt } = await ok<{ debt: DebtView }>(repay({ cardReference: 'TRA-01' }))
    expect(debt.payments).toMatchObject([{ method: 'CARD', cardReference: 'TRA-01' }])
    expect((await dailyReconciliation(actor, today())).debtRepayments).toEqual([{ method: 'CARD', count: 1, amountVnd: 40_000 }])
  })

  it('hoàn trên máy thẻ chỉ dùng cho bill quẹt thẻ', async () => {
    await grant(9861, 'payment.void')
    const [card, cash] = [await issuedBill(), await issuedBill(await addTable(9841, 'N1'))]
    await ok(swipe(card))
    await ok(pay(cash, { method: 'CASH', tenderedAmountVnd: 110_000 }))
    const voidBill = (bill: BillView) =>
      post(cashier, `/bills/${bill.id}/void`, { refundMethod: 'CARD', reason: 'Quẹt nhầm bill', idempotencyKey: key() })
    expect(errorCode(await voidBill(cash))).toBe('REFUND_METHOD_NOT_ALLOWED')
    await ok(voidBill(card))
    expect((await dailyReconciliation(actor, today())).voids.cashEffectVnd).toBe(0)
  })

  it('thu chung nhiều bàn bằng một lần quẹt', async () => {
    const bills = [await issuedBill(), await issuedBill(await addTable(9841, 'N1'))]
    const collect = (body: object) => post(cashier, '/bill-groups', {
      billIds: bills.map((bill) => bill.id), expectedTotalVnd: 2 * DRINK_TOTAL_VND, method: 'CARD', idempotencyKey: key(), ...body,
    })
    expect(errorCode(await collect({ cardReference: '0000000000000000' }))).toBe('CARD_NUMBER_NOT_ALLOWED')
    const { group } = await ok<{ group: BillGroupView }>(collect({ cardReference: 'POS-77' }))
    expect(group).toMatchObject({ method: 'CARD', cardReference: 'POS-77', tenderedVnd: null, changeVnd: 0 })
  })

  it('quán chưa bật thì không có cách trả Thẻ và máy chủ từ chối', async () => {
    await databasePool.execute("DELETE FROM venue_settings WHERE `key` = 'payment_features'")
    const bill = await issuedBill()
    expect(bill.paymentMethods.map((option) => option.method)).toEqual(['CASH', 'BANK_TRANSFER', 'CREDIT'])
    expect(errorCode(await swipe(bill))).toBe('PAYMENT_FEATURE_DISABLED')
  })
})
