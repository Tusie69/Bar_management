/** Đợt 3, Việc 3 — tiền đầu ca, chi từ két, đếm két và bàn giao. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView, PaymentView } from '../src/modules/bills/bill.model.js'
import type { CashDrawerView, CashShiftView } from '../src/modules/bills/cash-drawer.repository.js'
import { dailyReconciliation } from '../src/modules/reports/report.repository.js'
import {
  addTable, DRINK_TOTAL_VND, enable, errorCode, get, grant, issuedBill, key, mysqlDescribe, ok, post,
  resetCashierFixture, rows, today, type Session,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, seedFixtureAccount, signInAtPortal } from './support/integration-fixture.js'

mysqlDescribe('Đợt 3 — Việc 3: két tiền mặt', () => {
  let cashier: Session

  beforeAll(initializeFixture)
  beforeEach(async () => {
    ({ cashier } = await resetCashierFixture())
    await enable('cashDrawer', 'voidPaid')
    await grant(9861, 'payment.void')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  const drawer = (session = cashier) => ok<CashDrawerView>(get(session, '/cash-drawer'))
  const send = (path: string, body: object = {}, session = cashier) =>
    post(session, `/cash-drawer/shifts${path}`, { idempotencyKey: key(), ...body })
  const shiftOf = async (pending: ReturnType<typeof send>) => (await ok<{ shift: CashShiftView }>(pending)).shift
  const open = (openingVnd = 1_000_000) => shiftOf(send('', { openingVnd }))
  const payCash = (bill: BillView) =>
    ok(post(cashier, `/bills/${bill.id}/payments`, { method: 'CASH', tenderedAmountVnd: 500_000, idempotencyKey: key() }))
  const secondCashier = async () => {
    await seedFixtureAccount(9862, 'dot3_cashier_2', 'CASHIER')
    return signInAtPortal('dot3_cashier_2', 'cashier')
  }

  it('tiền phải có = đầu ca + tiền mặt thu − hoàn − tiền thừa trả khách − chi', async () => {
    const { id } = await open()
    const [a, b, c] = [await issuedBill(), await issuedBill(await addTable(9811, 'K1'), 2), await issuedBill(await addTable(9812, 'K2'))]
    await payCash(a)
    await payCash(b)
    // Chuyển khoản thừa 40.000đ: tiền chuyển không vào két, tiền thừa trả khách lấy từ két.
    const { payment } = await ok<{ payment: PaymentView }>(
      post(cashier, `/bills/${c.id}/payments`, { method: 'BANK_TRANSFER', idempotencyKey: key() }))
    await ok(post(cashier, `/bills/${c.id}/payments/${payment.id}/confirm`, {
      observedTransfer: true, receivedAmountVnd: DRINK_TOTAL_VND + 40_000, idempotencyKey: key(),
    }))
    await ok(post(cashier, `/bills/${a.id}/void`, { refundMethod: 'CASH', reason: 'Thu nhầm bàn', idempotencyKey: key() }))
    const shift = await shiftOf(send(`/${id}/expenses`, { categoryCode: 'ICE_WATER', amountVnd: 90_000, reason: 'Mua đá viên' }))
    expect(shift).toMatchObject({
      openingVnd: 1_000_000, cashInVnd: 3 * DRINK_TOTAL_VND, refundVnd: DRINK_TOTAL_VND, overpaidReturnedVnd: 40_000,
      expenseVnd: 90_000, expectedVnd: 1_000_000 + 2 * DRINK_TOTAL_VND - 40_000 - 90_000,
    })
    expect(shift.expenses).toMatchObject([{ categoryLabel: 'Đá, nước', reason: 'Mua đá viên', voided: null }])
  })

  it('bỏ khoản chi ghi nhầm thì cộng lại, dòng vẫn còn kèm lý do', async () => {
    const { id } = await open()
    const { expenses } = await shiftOf(send(`/${id}/expenses`, { categoryCode: 'OTHER', amountVnd: 50_000, reason: 'Ghi nhầm' }))
    const path = `/${id}/expenses/${expenses[0]!.id}/void`
    const shift = await shiftOf(send(path, { reason: 'Ghi hai lần' }))
    expect(shift).toMatchObject({ expenseVnd: 0, expectedVnd: 1_000_000 })
    expect(shift.expenses[0]!.voided).toMatchObject({ reason: 'Ghi hai lần' })
    expect(errorCode(await send(path, { reason: 'Bỏ lần nữa' }))).toBe('CASH_EXPENSE_NOT_FOUND')
  })

  it('lệch thì bắt ghi lý do nhưng không chặn; đếm xong thì số đã chốt đứng yên', async () => {
    const { id } = await open()
    const refused = await send(`/${id}/count`, { countedVnd: 980_000 })
    expect([refused.status, errorCode(refused)]).toEqual([422, 'CASH_DIFFERENCE_REASON_REQUIRED'])
    expect(await shiftOf(send(`/${id}/count`, { countedVnd: 980_000, reason: 'Thối nhầm cho khách' }))).toMatchObject({
      status: 'COUNTED', expectedVnd: 1_000_000, countedVnd: 980_000, differenceVnd: -20_000,
      differenceReason: 'Thối nhầm cho khách',
    })
    expect(errorCode(await send(`/${id}/expenses`, { categoryCode: 'OTHER', amountVnd: 1_000, reason: 'Ghi muộn' }))).toBe('CASH_SHIFT_CLOSED')
    // Khoản thu sau khi đếm không chui vào két đã chốt; màn hình báo riêng.
    await payCash(await issuedBill())
    const view = await drawer()
    expect(view).toMatchObject({
      current: null, lastCountedVnd: 980_000, outsideDrawer: { count: 1, amountVnd: DRINK_TOTAL_VND },
    })
    expect(view.awaitingReceipt).toMatchObject([{ id, expectedVnd: 1_000_000, cashInVnd: 0 }])
  })

  it('khớp thì không cần lý do; người đếm không tự nhận, người khác nhận được một lần', async () => {
    const { id } = await open()
    const other = await secondCashier()
    expect(errorCode(await send(`/${id}/receive`, {}, other))).toBe('CASH_SHIFT_NOT_COUNTED')
    expect(await shiftOf(send(`/${id}/count`, { countedVnd: 1_000_000 }))).toMatchObject({ differenceVnd: 0, differenceReason: null })
    expect(errorCode(await send(`/${id}/receive`))).toBe('CASH_SHIFT_SELF_RECEIPT')
    expect(await shiftOf(send(`/${id}/receive`, {}, other))).toMatchObject({ status: 'RECEIVED' })
    expect(errorCode(await send(`/${id}/receive`, {}, other))).toBe('CASH_SHIFT_NOT_COUNTED')
  })

  it('mỗi quán một két mở; bấm hai lần cùng mã chỉ ghi một lần', async () => {
    const idempotencyKey = key()
    const first = await shiftOf(send('', { openingVnd: 500_000, idempotencyKey }))
    expect((await shiftOf(send('', { openingVnd: 500_000, idempotencyKey }))).id).toBe(first.id)
    expect(errorCode(await send('', { openingVnd: 500_000 }))).toBe('CASH_SHIFT_ALREADY_OPEN')
    const body = { categoryCode: 'OTHER', amountVnd: 10_000, reason: 'Gửi xe', idempotencyKey: key() }
    await Promise.all([send(`/${first.id}/expenses`, body), send(`/${first.id}/expenses`, body)])
    expect((await drawer()).current!.expenseVnd).toBe(10_000)
  })

  it('hai người mở két cùng lúc với một người đang thu tiền: không khoá chéo, chỉ một két mở', async () => {
    const other = await secondCashier()
    const bill = await issuedBill()
    const [one, two] = await Promise.all([
      send('', { openingVnd: 100_000 }), send('', { openingVnd: 200_000 }, other), payCash(bill),
    ])
    expect([one.status, two.status].sort()).toEqual([201, 409])
    const view = await drawer()
    // Bill thu trước hay sau lúc mở két đều có mặt ở đúng một chỗ.
    expect(view.current!.cashInVnd + view.outsideDrawer.amountVnd).toBe(DRINK_TOTAL_VND)
  })

  it('tiền thu cho ca trước nằm trong két đang giữ tiền và hiện riêng một dòng', async () => {
    await open()
    const bill = await issuedBill()
    const yesterday = new Date(Date.parse(`${today()}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
    await databasePool.execute('UPDATE bills SET business_date = ? WHERE id = ?', [yesterday, bill.id])
    await payCash(bill)
    expect((await drawer()).current).toMatchObject({ cashInVnd: DRINK_TOTAL_VND, cashInForEarlierVnd: DRINK_TOTAL_VND })
  })

  it('Đối soát mang theo két của ca; khoản chi đọc thẳng từ bảng cho Kế toán', async () => {
    const { id } = await open()
    await send(`/${id}/expenses`, { categoryCode: 'REPAIR', amountVnd: 70_000, reason: 'Sửa vòi nước' })
    expect((await dailyReconciliation(actor, today())).cashShifts).toMatchObject([{ id, expenseVnd: 70_000 }])
    expect(await rows('SELECT category_code, amount_vnd, DATE_FORMAT(business_date, "%Y-%m-%d") AS day FROM cash_drawer_expenses WHERE voided_at IS NULL'))
      .toMatchObject([{ category_code: 'REPAIR', day: today() }])
  })

  describe('quyền và công tắc', () => {
    it('quán chưa bật: thu tiền như cũ, két trả lời chưa bật', async () => {
      await databasePool.execute("DELETE FROM venue_settings WHERE `key` = 'payment_features'")
      expect(errorCode(await get(cashier, '/cash-drawer'))).toBe('PAYMENT_FEATURE_DISABLED')
      expect(errorCode(await send('', { openingVnd: 1 }))).toBe('PAYMENT_FEATURE_DISABLED')
      await payCash(await issuedBill())
      expect(await rows('SELECT cash_shift_id FROM bill_payments')).toMatchObject([{ cash_shift_id: null }])
    })

    it('Phục vụ không mở được; bỏ tích quyền thì Thu ngân cũng không', async () => {
      await seedFixtureAccount(9863, 'dot3_waiter', 'WAITER')
      const waiter = await signInAtPortal('dot3_waiter', 'waiter')
      expect((await get(waiter, '/cash-drawer')).status).toBe(403)
      await databasePool.execute(
        `INSERT INTO user_permission_overrides (organization_id, user_id, permission_id, is_enabled, updated_by_user_id)
         SELECT ?, 9861, id, 0, ? FROM permissions WHERE code = 'cash_drawer.manage'`, [actor.organizationId, actor.userId])
      expect((await send('', { openingVnd: 1 })).status).toBe(403)
    })

    it('không đụng được két của quán khác, và từ chối số tiền sai', async () => {
      const { id } = await open()
      expect(errorCode(await send(`/${id + 1000}/count`, { countedVnd: 0, reason: 'Thử mã khác' }))).toBe('CASH_SHIFT_NOT_FOUND')
      for (const amountVnd of [0, -5, 1.5, '1000', null]) {
        expect((await send(`/${id}/expenses`, { categoryCode: 'OTHER', amountVnd, reason: 'Số sai' })).status).toBe(422)
      }
      expect(errorCode(await send(`/${id}/expenses`, { categoryCode: 'LUONG', amountVnd: 1, reason: 'Nhóm lạ' }))).toBe('INVALID_EXPENSE_CATEGORY')
    })
  })
})
