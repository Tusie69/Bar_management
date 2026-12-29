/** Đợt 4, phiên F, Task 1 — tách bill tới từng phần món. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView, RecalculatedBillView } from '../src/modules/bills/bill.model.js'
import type { SplitPreviewView } from '../src/modules/bills/split.repository.js'
import { updatePaymentFeatures } from '../src/modules/bills/payment-features.js'
import {
  billedOf, draftOf, issue, pay, pick, previewOf, resetBar, returned, serve, sessionOf, split, splitOk, type Bar,
} from './support/bill-split-fixture.js'
import { errorCode, get, key, mysqlDescribe, ok, openVisit, post, rows } from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture } from './support/integration-fixture.js'

mysqlDescribe('Đợt 4 — tách bill theo từng phần món', () => {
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
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  const quantities = (bill: { lines: { itemName: string; quantity: number }[] }) =>
    bill.lines.reduce<Record<string, number>>((sum, line) => ({ ...sum, [line.itemName]: (sum[line.itemName] ?? 0) + line.quantity }), {})
  const statuses = async () => (await rows<{ status: string }>('SELECT status FROM bills ORDER BY id')).map((row) => row.status)
  const recalculate = (billId: number) => post(bar.cashier, `/bills/${billId}/recalculate`, { idempotencyKey: key() })

  it('xem trước: hai bên cộng lại đủ số phần, báo đúng phần tăng do làm tròn', async () => {
    const draft = await draftOf(bar.cashier, visitId)
    expect(draft).toMatchObject({
      openBillIds: [],
      items: [
        { orderLineId: beer, itemName: 'BIA', quantity: 3, unitPriceVnd: 45_500 },
        { orderLineId: cocktail, itemName: 'COCKTAIL', quantity: 1 },
      ],
    })
    const { preview } = await ok<{ preview: SplitPreviewView }>(previewOf(bar.cashier, visitId, pick([beer, 1])))
    expect(quantities(preview.now)).toEqual({ BIA: 1 })
    expect(quantities(preview.rest)).toEqual({ BIA: 2, COCKTAIL: 1 })
    // 50.050 → 51.000 và 232.430 → 233.000, so với một bill 282.480 → 283.000.
    expect([preview.now.totals.totalVnd, preview.rest.totals.totalVnd, preview.extraRoundingVnd]).toEqual([51_000, 233_000, 1_000])
    expect(await rows('SELECT id FROM bills')).toHaveLength(0)
  })

  it('bàn chưa có tạm tính: phần tách thành bill có ghi chú đã che số, phần còn lại để chưa lên bill', async () => {
    const { now, rest } = await splitOk(bar.cashier, visitId, pick([beer, 1]), { note: 'Anh áo đỏ 0912345678 về trước' })
    expect(rest).toBeNull()
    expect(now).toMatchObject({ isSplit: true, revision: 1, status: 'AWAITING_PAYMENT', totalVnd: 51_000, splitFromBillId: null })
    expect(now.splitNote).toContain('Anh áo đỏ')
    expect(now.splitNote).not.toContain('0912345678')
    const session = await sessionOf(bar.cashier, visitId)
    expect(quantities({ lines: session.unbilledLines })).toEqual({ BIA: 2, COCKTAIL: 1 })
    expect([await billedOf(beer), await billedOf(cocktail)]).toEqual([1, 0])
    expect(await issue(bar.cashier, visitId)).toMatchObject({ isSplit: false, revision: 2, totalVnd: 233_000 })
  })

  it('có tạm tính: bill chưa thu bị thay bằng đúng hai bill mới, mã QR đang chờ bị huỷ', async () => {
    const first = await issue(bar.cashier, visitId)
    await ok(post(bar.cashier, `/bills/${first.id}/payments`, { method: 'BANK_TRANSFER', idempotencyKey: key() }))
    const [more] = await serve(visitId, [bar.beer, 1]) as [number]
    const second = await issue(bar.cashier, visitId)
    expect((await draftOf(bar.cashier, visitId)).openBillIds).toEqual([first.id, second.id])

    const { now, rest } = await splitOk(bar.cashier, visitId, pick([beer, 2]))
    expect(await statuses()).toEqual(['VOIDED', 'VOIDED', 'AWAITING_PAYMENT', 'AWAITING_PAYMENT'])
    expect([now.isSplit, now.revision, now.splitFromBillId, quantities(now)]).toEqual([true, 3, first.id, { BIA: 2 }])
    expect([rest!.isSplit, rest!.revision, rest!.splitFromBillId]).toEqual([false, 4, first.id])
    expect(rest!.lines.reduce((sum, line) => sum + line.quantity, 0)).toBe(3)
    expect([await billedOf(beer), await billedOf(cocktail), await billedOf(more)]).toEqual([3, 1, 1])
    expect(await rows('SELECT status, failure_code FROM bill_payments')).toEqual([{ status: 'CANCELLED', failure_code: 'BILL_SPLIT' }])
    expect(await rows("SELECT id FROM operation_log WHERE action = 'BILL_SPLIT'")).toHaveLength(1)
  })

  it('món đã thu không tách lại được', async () => {
    const { now } = await splitOk(bar.cashier, visitId, pick([beer, 1]))
    await ok(pay(bar.cashier, now.id))
    expect((await draftOf(bar.cashier, visitId)).items.map((item) => [item.orderLineId, item.quantity]))
      .toEqual([[beer, 2], [cocktail, 1]])
    expect(errorCode(await split(bar.cashier, visitId, pick([beer, 3])))).toBe('SPLIT_LINES_CHANGED')
  })

  it('từ chối: chọn hết, chọn quá số còn lại, dòng của bàn khác, tổng đổi, công tắc tắt; không bill nào bị đụng', async () => {
    const bill = await issue(bar.cashier, visitId)
    const everything = await split(bar.cashier, visitId, pick([beer, 3], [cocktail, 1]))
    expect([everything.status, errorCode(everything)]).toEqual([422, 'SPLIT_NEEDS_REST'])
    for (const selection of [pick([beer, 4]), pick([999_999, 1])]) {
      const response = await split(bar.cashier, visitId, selection)
      expect([response.status, errorCode(response)]).toEqual([409, 'SPLIT_LINES_CHANGED'])
    }
    const changed = await split(bar.cashier, visitId, pick([beer, 1]), { expectedNowTotalVnd: 50_000 })
    expect([changed.status, errorCode(changed)]).toEqual([409, 'BILL_TOTAL_CHANGED'])
    for (const selection of [[], pick([beer, 0]), pick([beer, 1], [beer, 1])]) {
      expect((await previewOf(bar.cashier, visitId, selection)).status).toBe(400)
    }
    await updatePaymentFeatures(actor, { splitMerge: false })
    for (const response of [
      await get(bar.cashier, `/bills/session/${visitId}/split`), await previewOf(bar.cashier, visitId, pick([beer, 1])),
      await post(bar.cashier, '/bills/split', {
        visitId, selection: pick([beer, 1]), openBillIds: [bill.id], expectedNowTotalVnd: 51_000, idempotencyKey: key(),
      }),
    ]) expect([response.status, errorCode(response)]).toEqual([409, 'PAYMENT_FEATURE_DISABLED'])
    expect(await statuses()).toEqual(['AWAITING_PAYMENT'])
  })

  it('tính lại bill tách sau khi trả món: chỉ giữ món của chính nó, không gom món còn lại', async () => {
    const { now } = await splitOk(bar.cashier, visitId, pick([beer, 2], [cocktail, 1]), { note: 'Hai khách về trước' })
    await serve(visitId, [bar.beer, 2])
    await returned(cocktail, 1)
    const { bill } = await ok<RecalculatedBillView>(recalculate(now.id))
    expect(quantities(bill!)).toEqual({ BIA: 2 })
    expect(bill).toMatchObject({ isSplit: true, splitNote: 'Hai khách về trước', needsRecalculation: false })
    expect(quantities({ lines: (await sessionOf(bar.cashier, visitId)).unbilledLines })).toEqual({ BIA: 3 })
  })

  it('hai bill cùng bị báo cũ vì chung một dòng đơn: món trả trừ vào phần còn lại, bill tách giữ nguyên', async () => {
    await issue(bar.cashier, visitId)
    const { now, rest } = await splitOk(bar.cashier, visitId, pick([beer, 2]))
    await returned(beer, 1)
    const stale = async () => Object.fromEntries((await sessionOf(bar.cashier, visitId)).bills.map((bill) => [bill.id, bill.needsRecalculation]))
    expect(await stale()).toEqual({ [now.id]: true, [rest!.id]: true })
    const { bill } = await ok<RecalculatedBillView>(recalculate(now.id))
    expect(bill).toMatchObject({ id: now.id, billCode: now.billCode, totalVnd: now.totalVnd, needsRecalculation: false })
    const { bills } = await sessionOf(bar.cashier, visitId)
    expect(bills.map((item) => [item.isSplit, quantities(item)])).toEqual(expect.arrayContaining([[true, { BIA: 2 }], [false, { COCKTAIL: 1 }]]))
    expect(Object.values(await stale())).toEqual([false, false])
    expect(await billedOf(beer)).toBe(2)
  })

  it('phần còn lại không đủ để trừ thì bill tách mới giảm', async () => {
    await issue(bar.cashier, visitId)
    const { now } = await splitOk(bar.cashier, visitId, pick([beer, 2]))
    await returned(beer, 2)
    const { bill } = await ok<RecalculatedBillView>(recalculate(now.id))
    expect(quantities(bill!)).toEqual({ BIA: 1 })
    expect(await billedOf(beer)).toBe(1)
  })

  it('tách tiếp khi tờ tách trước chưa thu: tờ trước và mã QR của nó giữ nguyên, món của nó không chọn lại được', async () => {
    await issue(bar.cashier, visitId)
    const { now: first } = await splitOk(bar.cashier, visitId, pick([beer, 1]), { note: 'Khách A' })
    await ok(post(bar.cashier, `/bills/${first.id}/payments`, { method: 'BANK_TRANSFER', idempotencyKey: key() }))
    const draft = await draftOf(bar.cashier, visitId)
    expect(draft.items.map((item) => [item.orderLineId, item.quantity])).toEqual([[beer, 2], [cocktail, 1]])
    expect(draft.splitBills).toEqual([{ billId: first.id, billCode: first.billCode, totalVnd: 51_000, note: 'Khách A' }])

    const { now: second, rest } = await splitOk(bar.cashier, visitId, pick([beer, 1]))
    expect([quantities(second), quantities(rest!)]).toEqual([{ BIA: 1 }, { BIA: 1, COCKTAIL: 1 }])
    expect(await rows('SELECT status FROM bills WHERE id = ?', [first.id])).toEqual([{ status: 'AWAITING_PAYMENT' }])
    expect(await rows('SELECT status FROM bill_payments')).toEqual([{ status: 'PENDING' }])
    expect([await billedOf(beer), await billedOf(cocktail)]).toEqual([3, 1])
  })

  it('bỏ tách: món về lại phần còn lại; bill đã thu hoặc bill thường thì không bỏ được', async () => {
    const undo = (billId: number) => post(bar.cashier, `/bills/${billId}/unsplit`, { idempotencyKey: key() })
    const issued = await issue(bar.cashier, visitId)
    expect(errorCode(await undo(issued.id))).toBe('BILL_NOT_SPLIT')
    const { now } = await splitOk(bar.cashier, visitId, pick([beer, 1]))
    const { rest } = await ok<{ rest: BillView | null }>(undo(now.id))
    expect(quantities(rest!)).toEqual({ BIA: 3, COCKTAIL: 1 })
    expect(rest).toMatchObject({ isSplit: false, totalVnd: issued.totalVnd })
    expect((await statuses()).filter((status) => status !== 'VOIDED')).toEqual(['AWAITING_PAYMENT'])
    expect(await rows("SELECT id FROM operation_log WHERE action = 'BILL_UNSPLIT'")).toHaveLength(1)

    const { now: again } = await splitOk(bar.cashier, visitId, pick([beer, 1]))
    await ok(pay(bar.cashier, again.id))
    expect(errorCode(await undo(again.id))).toBe('BILL_ALREADY_PAID')
  })

  it('bỏ tách khi bàn chưa có tạm tính: món về lại chờ lên bill', async () => {
    const { now } = await splitOk(bar.cashier, visitId, pick([beer, 1]))
    expect(await ok<{ rest: BillView | null }>(post(bar.cashier, `/bills/${now.id}/unsplit`, { idempotencyKey: key() }))).toEqual({ rest: null })
    expect(quantities({ lines: (await sessionOf(bar.cashier, visitId)).unbilledLines })).toEqual({ BIA: 3, COCKTAIL: 1 })
  })

  it('bill tách hết món thì mất, không kéo món còn lại vào', async () => {
    const { now } = await splitOk(bar.cashier, visitId, pick([cocktail, 1]))
    await returned(cocktail, 1)
    expect((await ok<RecalculatedBillView>(recalculate(now.id))).bill).toBeNull()
    expect(quantities({ lines: (await sessionOf(bar.cashier, visitId)).unbilledLines })).toEqual({ BIA: 3 })
  })

  it('hai máy cùng tách một bàn: một máy được, máy kia nhận 409; không món nào nằm trên hai bill', async () => {
    const body = (line: number) => ({
      visitId, selection: pick([line, 1]), openBillIds: [], expectedNowTotalVnd: line === beer ? 51_000 : 133_000, idempotencyKey: key(),
    })
    const results = await Promise.all([post(bar.cashier, '/bills/split', body(beer)), post(bar.cashier, '/bills/split', body(cocktail))])
    expect(results.map((response) => response.status).sort()).toEqual([201, 409])
    expect(errorCode(results.find((response) => response.status === 409)!)).toBe('SPLIT_LINES_CHANGED')
    expect(await statuses()).toEqual(['AWAITING_PAYMENT'])
    expect(await billedOf(beer) + await billedOf(cocktail)).toBe(1)
  })

  it('một máy tách khi máy kia đang thu: chỉ một bên thành công, tiền và món vẫn khớp', async () => {
    const bill: BillView = await issue(bar.cashier, visitId)
    const [paid, cut] = await Promise.all([
      pay(bar.cashier, bill.id),
      post(bar.cashier, '/bills/split', {
        visitId, selection: pick([beer, 1]), openBillIds: [bill.id], expectedNowTotalVnd: 51_000, idempotencyKey: key(),
      }),
    ])
    expect([paid.status, cut.status].sort()).toEqual([201, 409])
    expect([await billedOf(beer), await billedOf(cocktail)]).toEqual([3, 1])
    expect(await rows("SELECT id FROM bill_payments WHERE status = 'CAPTURED'")).toHaveLength(paid.status === 201 ? 1 : 0)
  })
})
