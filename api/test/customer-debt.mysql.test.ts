/** Đợt 3, Việc 4 — ghi nợ có người đứng ra, định mức, duyệt vượt, trả nợ từng phần. */
import type { ResultSetHeader } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import { listOutstandingBills } from '../src/modules/bills/bill.repository.js'
import type { CashDrawerView } from '../src/modules/bills/cash-drawer.repository.js'
import type { DebtBookView, DebtView } from '../src/modules/bills/debt.repository.js'
import { businessReport, dailyReconciliation } from '../src/modules/reports/report.repository.js'
import {
  addTable, DRINK_TOTAL_VND, enable, errorCode, get, grant, issuedBill, key, mysqlDescribe, ok, openVisit, order, post, put,
  resetCashierFixture, rows, today, type Session,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, login, otherVenueId } from './support/integration-fixture.js'

// Số điện thoại giả, chỉ dùng trong test.
const PHONE = '0900000123'

mysqlDescribe('Đợt 3 — Việc 4: ghi nợ', () => {
  let cashier: Session
  let owner: Session
  let staffId: number

  beforeAll(initializeFixture)
  beforeEach(async () => {
    ({ cashier } = await resetCashierFixture())
    await enable('credit', 'voidPaid')
    owner = await login('integration_owner')
    staffId = await addStaff('Công')
    await setLimit(200_000)
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  const addStaff = async (name: string, kind = 'STAFF', venueId = actor.venueId) => {
    const [result] = await databasePool.execute<ResultSetHeader>(
      'INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, staff_role) VALUES (?, ?, ?, ?, ?)',
      [actor.organizationId, venueId, kind, name, kind === 'STAFF' ? 'LT' : null])
    return result.insertId
  }
  const setLimit = async (limitVnd: number | null, id = staffId) =>
    expect((await put(owner, `/debts/limits/${id}`, { limitVnd })).status).toBe(204)
  const credit = (bill: BillView, patch: object = {}, session = cashier) => post(session, `/bills/${bill.id}/payments`, {
    method: 'CREDIT', idempotencyKey: key(),
    credit: { referrerId: staffId, customerName: 'Khách Thử', phoneNumber: PHONE, ...patch },
  })
  const book = (session = cashier) => ok<DebtBookView>(get(session, '/debts'))
  const repay = (debtId: number, amountVnd: number, patch: object = {}) =>
    post(cashier, `/debts/${debtId}/payments`, { method: 'CASH', amountVnd, idempotencyKey: key(), ...patch })
  let nextTable = 9820
  const anotherBill = async (quantity = 1) => issuedBill(await addTable(++nextTable, `N${nextTable}`), quantity)

  it('ghi nợ: bill xong, bàn trả, doanh thu tính một lần; SĐT chỉ có 3 số cuối', async () => {
    const bill = await issuedBill()
    const result = await ok<{ settlement: { releasedTables: string[] } | null; bill: BillView }>(credit(bill))
    expect(result.bill.status).toBe('PAID')
    expect(result.settlement!.releasedTables).toEqual(bill.tableCodes)

    const view = await book()
    expect(view.debts).toMatchObject([{
      billCode: bill.billCode, customerName: 'Khách Thử', phoneLast3: '123', referrerLabel: 'Công - LT',
      amountVnd: DRINK_TOTAL_VND, remainingVnd: DRINK_TOTAL_VND, status: 'OPEN',
    }])
    expect(view.staff).toMatchObject([{ limitVnd: 200_000, outstandingVnd: DRINK_TOTAL_VND, overLimit: false }])
    expect(JSON.stringify(view)).not.toContain(PHONE.slice(1))
    // Bill và nhật ký không mang tên hay số của khách.
    const logs = await rows('SELECT changes FROM operation_log')
    expect(JSON.stringify([logs, result.bill])).not.toMatch(/Khách Thử|900000123/)
    expect((await businessReport(actor, { from: today(), to: today() })).totals.revenueVnd).toBe(DRINK_TOTAL_VND)
    const day = await dailyReconciliation(actor, today())
    expect(day).toMatchObject({ differenceVnd: 0, mismatchCount: 0 })
    expect(day.byMethod.map((row) => [row.method, row.capturedVnd])).toEqual([
      ['CASH', 0], ['BANK_TRANSFER', 0], ['CREDIT', DRINK_TOTAL_VND],
    ])
  })

  it('trả từng phần: vào két của ca thu, không cộng doanh thu, trả đủ thì hết nợ', async () => {
    await enable('cashDrawer')
    await ok(post(cashier, '/cash-drawer/shifts', { openingVnd: 0, idempotencyKey: key() }))
    await ok(credit(await issuedBill()))
    const [{ id }] = (await book()).debts as [DebtView]
    expect(errorCode(await repay(id, DRINK_TOTAL_VND + 1))).toBe('DEBT_REPAYMENT_TOO_LARGE')
    const { debt } = await ok<{ debt: DebtView }>(repay(id, 30_000))
    expect(debt).toMatchObject({ repaidVnd: 30_000, remainingVnd: 80_000, status: 'OPEN' })
    expect(errorCode(await repay(id, 80_000, { method: 'BANK_TRANSFER' }))).toBe('TRANSFER_NOT_OBSERVED')
    await ok(repay(id, 80_000, { method: 'BANK_TRANSFER', observedTransfer: true }))
    expect((await book()).debts).toMatchObject([{ status: 'PAID', remainingVnd: 0, payments: [{ amountVnd: 30_000 }, { amountVnd: 80_000 }] }])
    expect(errorCode(await repay(id, 1))).toBe('DEBT_NOT_OPEN')

    expect((await ok<CashDrawerView>(get(cashier, '/cash-drawer'))).current).toMatchObject({
      cashInVnd: 0, debtRepaidVnd: 30_000, expectedVnd: 30_000,
    })
    const day = await dailyReconciliation(actor, today())
    expect(day.collectedVnd).toBe(DRINK_TOTAL_VND)
    expect(day.debtRepayments).toEqual([
      { method: 'BANK_TRANSFER', count: 1, amountVnd: 80_000 }, { method: 'CASH', count: 1, amountVnd: 30_000 },
    ])
    expect((await businessReport(actor, { from: today(), to: today() })).totals.revenueVnd).toBe(DRINK_TOTAL_VND)
  })

  it('bỏ lần trả nợ ghi nhầm thì nợ quay lại; két đã đếm thì không bỏ được', async () => {
    await enable('cashDrawer')
    const { shift } = await ok<{ shift: { id: number } }>(post(cashier, '/cash-drawer/shifts', { openingVnd: 0, idempotencyKey: key() }))
    await ok(credit(await issuedBill()))
    const [{ id }] = (await book()).debts as [DebtView]
    const payment = async (amount: number) => (await ok<{ debt: DebtView }>(repay(id, amount))).debt.payments.at(-1)!.id
    const undo = (paymentId: number) => post(cashier, `/debts/${id}/payments/${paymentId}/void`, { reason: 'Ghi nhầm khách', idempotencyKey: key() })
    const { debt } = await ok<{ debt: DebtView }>(undo(await payment(DRINK_TOTAL_VND)))
    expect(debt).toMatchObject({ status: 'OPEN', repaidVnd: 0 })
    const kept = await payment(10_000)
    await ok(post(cashier, `/cash-drawer/shifts/${shift.id}/count`, { countedVnd: 10_000, idempotencyKey: key() }))
    expect(errorCode(await undo(kept))).toBe('CASH_SHIFT_CLOSED')
  })

  it('định mức: chưa khai hoặc người không thuộc quán thì không ghi được', async () => {
    const bill = await issuedBill()
    await setLimit(null)
    expect(errorCode(await credit(bill))).toBe('DEBT_LIMIT_NOT_SET')
    expect(errorCode(await credit(bill, { referrerId: await addStaff('Mr Thử', 'SHAREHOLDER') }))).toBe('DEBT_LIMIT_NOT_SET')
    const outsider = await addStaff('Người quán khác', 'STAFF', otherVenueId)
    expect(errorCode(await put(owner, `/debts/limits/${outsider}`, { limitVnd: 1_000_000 }))).toBe('DEBT_STAFF_NOT_FOUND')
    expect(errorCode(await credit(bill, { referrerId: outsider }))).toBe('DEBT_LIMIT_NOT_SET')
    expect((await put(cashier, `/debts/limits/${staffId}`, { limitVnd: 1 })).status).toBe(403)
  })

  it('vượt định mức: chặn Thu ngân; Chủ quán duyệt kèm lý do thì ghi được đúng một lần', async () => {
    await ok(credit(await issuedBill()))
    const bill = await anotherBill()
    const refused = await credit(bill, { overLimitReason: 'Khách quen' })
    expect(errorCode(refused)).toBe('DEBT_LIMIT_EXCEEDED')
    expect((refused.body as { error: { details: object } }).error.details).toMatchObject({ overVnd: 20_000, canApprove: false })

    const ask = () => post(cashier, '/debts/requests', { billId: bill.id, referrerId: staffId, reason: 'Khách quen của Công' })
    expect((await ask()).status).toBe(204)
    expect(errorCode(await ask())).toBe('DEBT_REQUEST_EXISTS')
    const [request] = (await book(owner)).requests
    expect(request).toMatchObject({ billCode: bill.billCode, amountVnd: DRINK_TOTAL_VND, status: 'PENDING' })
    const decide = (session: Session) => post(session, `/debts/requests/${request!.id}/decide`, { approve: true, reason: 'Đồng ý lần này' })
    await grant(9861, 'debt.limit.manage')
    expect(errorCode(await decide(cashier))).toBe('DEBT_APPROVAL_FORBIDDEN')
    expect((await decide(owner)).status).toBe(204)
    expect(errorCode(await decide(owner))).toBe('DEBT_REQUEST_NOT_PENDING')

    await ok(credit(bill))
    const view = await book()
    expect(view.requests).toEqual([])
    expect(view.debts[0]).toMatchObject({ overLimitVnd: 20_000, approvalReason: 'Đồng ý lần này' })
    expect(view.staff[0]).toMatchObject({ overLimit: true })
    // Lần duyệt chỉ dùng cho bill đó.
    expect(errorCode(await credit(await anotherBill()))).toBe('DEBT_LIMIT_EXCEEDED')
  })

  it('Chủ quán tự ghi vượt định mức thì phải có lý do', async () => {
    const bill = await issuedBill(undefined, 3)
    expect(errorCode(await credit(bill, {}, owner))).toBe('DEBT_LIMIT_EXCEEDED')
    await ok(credit(bill, { overLimitReason: 'Bàn của Chủ quán' }, owner))
    expect((await book()).debts[0]).toMatchObject({ overLimitVnd: 3 * DRINK_TOTAL_VND - 200_000, approvalReason: 'Bàn của Chủ quán' })
  })

  it('hai bill ghi nợ cùng lúc không cùng lách qua một định mức; bấm hai lần chỉ ghi một khoản', async () => {
    const [a, b] = [await issuedBill(), await anotherBill()]
    const results = await Promise.all([credit(a), credit(b)])
    expect(results.map((result) => result.status).sort()).toEqual([201, 409])
    const body = {
      method: 'CREDIT', idempotencyKey: key(), credit: { referrerId: staffId, customerName: 'K', phoneNumber: PHONE },
    }
    await setLimit(1_000_000)
    const left = results[0].status === 201 ? b : a
    await Promise.all([1, 2].map(() => post(cashier, `/bills/${left.id}/payments`, body)))
    const { debts } = await book()
    expect(debts).toHaveLength(2)
    expect(new Set(debts.map((debt) => debt.customerKey)).size).toBe(1)
  })

  it('huỷ bill ghi nợ thì xoá nợ; đã trả một phần thì phải bỏ lần trả trước', async () => {
    await grant(9861, 'payment.void')
    const bill = await issuedBill()
    await ok(credit(bill))
    const [{ id }] = (await book()).debts as [DebtView]
    const voidBill = (refundMethod: string) =>
      post(cashier, `/bills/${bill.id}/void`, { refundMethod, reason: 'Ghi nhầm bàn', idempotencyKey: key() })
    expect(errorCode(await voidBill('CASH'))).toBe('REFUND_METHOD_NOT_ALLOWED')
    const { debt } = await ok<{ debt: DebtView }>(repay(id, 10_000))
    expect(errorCode(await voidBill('DEBT_CANCEL'))).toBe('DEBT_PARTLY_REPAID')
    await ok(post(cashier, `/debts/${id}/payments/${debt.payments[0]!.id}/void`, { reason: 'Trả lại khách', idempotencyKey: key() }))
    await ok(voidBill('DEBT_CANCEL'))
    expect((await book()).debts).toMatchObject([{ status: 'CANCELLED', remainingVnd: 0 }])
    expect((await dailyReconciliation(actor, today())).voids.cashEffectVnd).toBe(0)
  })

  it('mở số khách nợ cần quyền riêng và có nhật ký', async () => {
    await ok(credit(await issuedBill()))
    const [{ id }] = (await book()).debts as [DebtView]
    const reveal = () => post(cashier, `/debts/${id}/phone:reveal`, {})
    expect((await reveal()).status).toBe(403)
    await grant(9861, 'customer.phone.reveal')
    expect(await ok(reveal())).toEqual({ phoneNumber: '+84900000123' })
    expect(await rows("SELECT id FROM operation_log WHERE action = 'CUSTOMER_PHONE_REVEAL' AND entity_type = 'customer_debt'")).toHaveLength(1)
  })

  it('khách bỏ đi, không ai đứng ra: ở mục chưa thu kèm ghi chú', async () => {
    const visitId = await openVisit()
    await order(visitId)
    await databasePool.execute('UPDATE visits SET ended_at = UTC_TIMESTAMP(3), ended_by_user_id = ?, end_reason = ? WHERE id = ?',
      [actor.userId, 'GUEST_LEFT', visitId])
    const note = (value: string | null) => put(cashier, `/debts/unpaid-notes/${visitId}`, { note: value })
    expect((await note('Khách bỏ đi lúc đông')).status).toBe(204)
    expect((await listOutstandingBills(actor)).items).toMatchObject([{ visitId, note: 'Khách bỏ đi lúc đông' }])
    expect((await note(null)).status).toBe(204)
    expect((await listOutstandingBills(actor)).items[0]!.note).toBeNull()
    expect(errorCode(await put(cashier, '/debts/unpaid-notes/999999', { note: 'Không có lượt này' }))).toBe('UNPAID_VISIT_NOT_FOUND')
  })

  it('quán chưa bật: đúng câu từ chối cũ, thẻ Ghi nợ vẫn khoá, danh sách nợ không mở', async () => {
    const bill = await issuedBill()
    expect(bill.paymentMethods.find((option) => option.method === 'CREDIT')).toMatchObject({ available: true })
    await databasePool.execute("DELETE FROM venue_settings WHERE `key` = 'payment_features'")
    const refused = await credit(bill)
    expect([refused.status, errorCode(refused)]).toEqual([422, 'PAYMENT_METHOD_NOT_AVAILABLE'])
    expect(errorCode(await get(cashier, '/debts'))).toBe('PAYMENT_FEATURE_DISABLED')
    const { bill: reread } = await ok<{ bill: BillView }>(get(cashier, `/bills/${bill.id}`))
    expect(reread.paymentMethods.find((option) => option.method === 'CREDIT')).toMatchObject({ available: false, reason: 'Đang phát triển' })
  })
})
