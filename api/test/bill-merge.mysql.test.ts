/** Đợt 4, phiên F, Task 3 — gộp bill nhiều bàn: một tờ, một tổng, một lần trả; doanh thu vẫn ở bàn gọi món. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { RecalculatedBillView } from '../src/modules/bills/bill.model.js'
import { listOpenBills, listOutstandingBills } from '../src/modules/bills/bill.repository.js'
import type { CashDrawerView } from '../src/modules/bills/cash-drawer.repository.js'
import type { BillGroupView, GroupBillView } from '../src/modules/bills/group.repository.js'
import type { BillMergeView, MergePreviewView } from '../src/modules/bills/merge.repository.js'
import { updatePaymentFeatures } from '../src/modules/bills/payment-features.js'
import { businessReport, dailyReconciliation } from '../src/modules/reports/report.repository.js'
import { createSocialGroup, setSocialEnabled } from '../src/modules/social/social.repository.js'
import { moveVisit } from '../src/modules/visits/visit.repository.js'
import {
  issue, pay, pick, resetBar, returned, serve, sessionOf, split, splitOk, type Bar,
} from './support/bill-split-fixture.js'
import {
  addTable, enable, errorCode, get, grant, key, mysqlDescribe, ok, openVisit, post, rows, today,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture } from './support/integration-fixture.js'
import { pend, resetLeaderFixture, submit, visitAt } from './support/leader-fixture.js'

type Collected = { merge: BillMergeView; group: BillGroupView; releasedTables: string[] }
const message = (response: { body: unknown }) => (response.body as { error: { message: string } }).error.message
const BEER = 51_000 // 45.500 + VAT 4.550 = 50.050, lên nghìn
const COCKTAIL = 133_000 // 120.300 + 12.030 = 132.330, lên nghìn

mysqlDescribe('Đợt 4 — gộp bill nhiều bàn', () => {
  let bar: Bar
  let b6: number
  let b7: number
  let beer: number

  beforeAll(initializeFixture)
  beforeEach(async () => {
    bar = await resetBar()
    b6 = await openVisit(await addTable(9841, 'B6'))
    b7 = await openVisit(await addTable(9842, 'B7'))
    await serve(b6, [bar.cocktail, 1]);
    [beer] = await serve(b7, [bar.beer, 1]) as [number]
  })

  const preview = (payerVisitId = b6, visitIds = [b7]) => post(bar.cashier, '/bill-merges/preview', { payerVisitId, visitIds })
  const merge = (patch: object = {}) => post(bar.cashier, '/bill-merges', {
    payerVisitId: b6, visitIds: [b7], expectedTotalVnd: BEER + COCKTAIL, idempotencyKey: key(), ...patch,
  })
  const mergeOk = async (patch: object = {}) => (await ok<{ merge: BillMergeView }>(merge(patch))).merge
  const read = async (id: number) => (await ok<{ merge: BillMergeView }>(get(bar.cashier, `/bill-merges/${id}`))).merge
  const add = (id: number, visitId: number, expectedAddedVnd: number) =>
    post(bar.cashier, `/bill-merges/${id}/bills`, { visitId, expectedAddedVnd, idempotencyKey: key() })
  const remove = (id: number, billId: number) =>
    post(bar.cashier, `/bill-merges/${id}/bills/${billId}/remove`, { idempotencyKey: key() })
  const collect = (id: number, expectedTotalVnd: number, patch: object = {}) => post(bar.cashier, `/bill-merges/${id}/collect`, {
    expectedTotalVnd, method: 'CASH', tenderedAmountVnd: 9_000_000, keepSeatedVisitIds: [], idempotencyKey: key(), ...patch,
  })
  const partOf = (view: BillMergeView, visitId: number) => view.parts.filter((part) => part.visitId === visitId)

  it('xem trước rồi gộp: món chưa lên bill được xuất bill, một tổng, một mã QR; B7 biết mình đã gộp vào đâu', async () => {
    const issued = await issue(bar.cashier, b7)
    await ok(post(bar.cashier, `/bills/${issued.id}/payments`, { method: 'BANK_TRANSFER', idempotencyKey: key() }))
    const seen = await ok<{ preview: MergePreviewView }>(preview())
    expect(seen.preview).toMatchObject({ payer: { visitId: b6, tableLabel: 'B6' }, totalVnd: BEER + COCKTAIL })
    expect(seen.preview.tables.map((table) => [table.tableLabel, table.totalVnd, table.lines.map((line) => line.itemName)]))
      .toEqual([['B6', COCKTAIL, ['COCKTAIL']], ['B7', BEER, ['BIA']]])
    expect(await rows('SELECT id FROM bills')).toHaveLength(1)

    const view = await mergeOk()
    expect(view).toMatchObject({
      status: 'OPEN', payer: { visitId: b6, tableLabel: 'B6' }, totalVnd: BEER + COCKTAIL, collectionGroupId: null,
      subtotalVnd: 165_800, vatVnd: 16_580, roundingAdjustmentVnd: 1_620, qr: { amountVnd: BEER + COCKTAIL },
    })
    expect(view.parts.map((part) => [part.tableLabel, part.totalVnd, part.newItemCount])).toEqual([['B6', COCKTAIL, 0], ['B7', BEER, 0]])
    expect(view.parts[1]).toMatchObject({ billId: issued.id, lines: [{ itemName: 'BIA', quantity: 1 }] })
    expect(view.parts[1]!.mergedBy).not.toBe('')
    expect(view.qr!.payload).toContain(`5406${BEER + COCKTAIL}`)
    // Mã QR riêng của B7 không còn hiệu lực.
    expect(await rows('SELECT status, failure_code FROM bill_payments')).toEqual([{ status: 'CANCELLED', failure_code: 'BILL_MERGED' }])

    const [bill] = (await sessionOf(bar.cashier, b7)).bills
    expect(bill!.merge).toMatchObject({ id: view.id, status: 'OPEN', payerTableLabel: 'B6', mergedAt: view.parts[1]!.mergedAt })
    const list = (await listOpenBills(actor, today())).items
    expect(list.map((item) => item.merge?.payerTableLabel)).toEqual(['B6', 'B6'])
    expect(await read(view.id)).toEqual(view)
  })

  it('B7 gọi thêm: tổng nhóm không đổi, được nhắc có món mới, gộp thêm là một bill thứ hai', async () => {
    const { id } = await mergeOk()
    await serve(b7, [bar.beer, 2])
    const before = await read(id)
    expect(before.totalVnd).toBe(BEER + COCKTAIL)
    expect(partOf(before, b7)[0]).toMatchObject({ newItemCount: 2, newTotalVnd: 101_000 })
    expect(errorCode(await add(id, b7, 1_000))).toBe('GROUP_TOTAL_CHANGED')
    const after = (await ok<{ merge: BillMergeView }>(add(id, b7, 101_000))).merge
    expect(after.totalVnd).toBe(BEER + COCKTAIL + 101_000)
    expect(partOf(after, b7)).toHaveLength(2)
    expect(partOf(after, b7).map((part) => part.newItemCount)).toEqual([0, 0])
    expect(partOf(after, b7)[1]!.mergedAt >= partOf(after, b7)[0]!.mergedAt).toBe(true)
    expect(errorCode(await add(id, b7, 0))).toBe('INVALID_EXPECTED_TOTAL')
    expect(errorCode(await add(id, b7, 1_000))).toBe('MERGE_TABLE_EMPTY')
  })

  it('B7 gọi thêm mà để tự trả: bill mới thu riêng được, bill đã gộp thì không', async () => {
    const { id } = await mergeOk()
    await serve(b7, [bar.beer, 1])
    const own = await issue(bar.cashier, b7)
    expect(own.merge).toBeNull()
    await ok(pay(bar.cashier, own.id))
    expect((await rows('SELECT ended_at FROM visits WHERE id = ?', [b7]))[0]).toMatchObject({ ended_at: null })
    expect((await read(id)).totalVnd).toBe(BEER + COCKTAIL)
  })

  it('bill đang gộp: không thu lẻ, ghi nợ, thu chung hay tách riêng được; câu báo nói bàn nào trả', async () => {
    await enable('groupCollect', 'credit')
    const c1 = await openVisit(await addTable(9843, 'C1'))
    await serve(c1, [bar.beer, 1])
    const other = await issue(bar.cashier, c1)
    const view = await mergeOk()
    const billId = partOf(view, b7)[0]!.billId
    const refused = [
      await pay(bar.cashier, billId),
      await post(bar.cashier, `/bills/${billId}/payments`, { method: 'BANK_TRANSFER', idempotencyKey: key() }),
      await post(bar.cashier, '/bill-groups', {
        billIds: [billId, other.id], expectedTotalVnd: 2 * BEER, method: 'CASH', tenderedAmountVnd: 900_000, idempotencyKey: key(),
      }),
      await split(bar.cashier, b7, pick([beer, 1])),
      await merge({ payerVisitId: c1, visitIds: [b7], expectedTotalVnd: 2 * BEER }),
      await preview(c1, [b7]),
    ]
    expect(refused.map(errorCode)).toEqual(Array(6).fill('BILL_IN_MERGE'))
    expect(message(refused[0]!)).toBe('Bill này đã gộp vào bill bàn B6. Thu ở bill gộp, hoặc bỏ gộp trước.')
    const { bills } = await ok<{ bills: GroupBillView[] }>(get(bar.cashier, '/bill-groups/candidates'))
    expect(bills.map((bill) => bill.billId)).toEqual([other.id])
    expect(await rows("SELECT id FROM bill_payments WHERE status = 'CAPTURED'")).toHaveLength(0)
  })

  it('hai máy cùng gộp B7 vào hai bàn: chỉ một máy được; một bàn không nằm trong hai nhóm', async () => {
    const c1 = await openVisit(await addTable(9843, 'C1'))
    await serve(c1, [bar.beer, 1])
    const both = await Promise.all([merge(), merge({ payerVisitId: c1, expectedTotalVnd: 2 * BEER })])
    expect(both.map((response) => response.status).sort()).toEqual([201, 409])
    expect(await rows('SELECT id FROM bill_merges')).toHaveLength(1)
    expect(await rows('SELECT id FROM bill_merge_members')).toHaveLength(2)
  })

  it('gộp sai điều kiện: tổng đã đổi, bàn không còn gì, trùng bàn, tắt công tắc', async () => {
    expect(errorCode(await merge({ expectedTotalVnd: 1_000 }))).toBe('GROUP_TOTAL_CHANGED')
    expect(errorCode(await merge({ visitIds: [b6] }))).toBe('INVALID_BILL_MERGE')
    expect(errorCode(await merge({ visitIds: [] }))).toBe('INVALID_BILL_MERGE')
    const empty = await openVisit(await addTable(9843, 'C1'))
    const nothing = await merge({ visitIds: [empty] })
    expect([errorCode(nothing), message(nothing)]).toEqual(['MERGE_TABLE_EMPTY', 'C1 không còn món nào chưa thu để gộp.'])
    await updatePaymentFeatures(actor, { splitMerge: false })
    expect(errorCode(await merge())).toBe('PAYMENT_FEATURE_DISABLED')
    expect(await rows('SELECT id FROM bills')).toHaveLength(0)
  })

  it('còn nhóm đang gộp thì không tắt công tắc được', async () => {
    const view = await mergeOk()
    await expect(updatePaymentFeatures(actor, { splitMerge: false })).rejects.toMatchObject({ code: 'BILL_MERGES_OPEN' })
    await ok(remove(view.id, partOf(view, b7)[0]!.billId))
    await updatePaymentFeatures(actor, { splitMerge: false })
  })

  it('tính lại một bill trong nhóm: bill mới thay chỗ, giữ giờ và người gộp, không kéo món mới vào', async () => {
    const [two] = await serve(b7, [bar.beer, 2]) as [number]
    const view = await mergeOk({ expectedTotalVnd: COCKTAIL + 151_000 })
    const old = partOf(view, b7)[0]!
    await serve(b7, [bar.cocktail, 1])
    await returned(two, 1)
    expect(partOf(await read(view.id), b7)[0]!.needsRecalculation).toBe(true)
    expect(errorCode(await collect(view.id, view.totalVnd))).toBe('BILL_LINES_CHANGED')
    const { bill } = await ok<RecalculatedBillView>(post(bar.cashier, `/bills/${old.billId}/recalculate`, { idempotencyKey: key() }))
    expect(bill).toMatchObject({ itemCount: 2, merge: { id: view.id, mergedAt: old.mergedAt } })
    const after = await read(view.id)
    expect(partOf(after, b7)).toHaveLength(1)
    expect(partOf(after, b7)[0]).toMatchObject({ billId: bill!.id, mergedAt: old.mergedAt, mergedBy: old.mergedBy, newItemCount: 1 })
  })

  it('tờ tách và tờ còn lại cùng ở bill gộp, khách trả đồ: tính lại ở tờ tách thì trừ vào tờ còn lại, cả hai vẫn ở trong nhóm', async () => {
    const [cider] = await serve(b7, [bar.beer, 2]) as [number]
    await issue(bar.cashier, b7)
    const { now, rest } = await splitOk(bar.cashier, b7, pick([cider, 1]))
    const { id } = await mergeOk({ expectedTotalVnd: COCKTAIL + now.totalVnd + rest!.totalVnd })
    await returned(cider, 1)
    const { bill } = await ok<RecalculatedBillView>(post(bar.cashier, `/bills/${now.id}/recalculate`, { idempotencyKey: key() }))
    expect(bill).toMatchObject({ id: now.id, totalVnd: BEER, needsRecalculation: false, merge: { id, status: 'OPEN' } })
    const view = await read(id)
    expect(view).toMatchObject({ status: 'OPEN', totalVnd: COCKTAIL + BEER + BEER })
    expect(partOf(view, b7).map((part) => part.totalVnd)).toEqual([BEER, BEER])
    await ok(collect(id, view.totalVnd))
  })

  it('tính lại mà hết món thì bill rời nhóm, còn một bàn thì nhóm rã', async () => {
    const view = await mergeOk()
    await returned(beer, 1)
    await ok(post(bar.cashier, `/bills/${partOf(view, b7)[0]!.billId}/recalculate`, { idempotencyKey: key() }))
    expect((await read(view.id)).status).toBe('DISSOLVED')
    await ok(pay(bar.cashier, partOf(view, b6)[0]!.billId))
  })

  it('bỏ gộp: bill về bàn cũ, thu lẻ được ngay; nhóm ba bàn chỉ rã khi còn một bàn hoặc bàn trả rời đi', async () => {
    const c1 = await openVisit(await addTable(9843, 'C1'))
    await serve(c1, [bar.beer, 1])
    const view = await mergeOk({ visitIds: [b7, c1], expectedTotalVnd: COCKTAIL + 2 * BEER })
    const mine = partOf(view, b7)[0]!.billId
    const { merge: left } = await ok<{ merge: BillMergeView }>(remove(view.id, mine))
    expect(left).toMatchObject({ status: 'OPEN', totalVnd: COCKTAIL + BEER })
    expect(errorCode(await remove(view.id, mine))).toBe('MERGE_BILL_NOT_FOUND')
    await ok(pay(bar.cashier, mine))
    const { merge: gone } = await ok<{ merge: BillMergeView }>(remove(view.id, partOf(view, b6)[0]!.billId))
    expect(gone).toMatchObject({ status: 'DISSOLVED', parts: [], totalVnd: 0 })
    expect(errorCode(await collect(view.id, COCKTAIL))).toBe('MERGE_CLOSED')
    await ok(pay(bar.cashier, partOf(view, c1)[0]!.billId))
  })

  it('thu một lần: doanh thu đúng bàn gọi món, tiền vào két một lần, bàn hết nợ được trả trừ bàn còn khách ngồi', async () => {
    await enable('cashDrawer', 'voidPaid')
    await ok(post(bar.cashier, '/cash-drawer/shifts', { openingVnd: 100_000, idempotencyKey: key() }))
    const { id, totalVnd } = await mergeOk()
    expect(errorCode(await collect(id, totalVnd - 1_000))).toBe('GROUP_TOTAL_CHANGED')
    expect(errorCode(await collect(id, totalVnd, { keepSeatedVisitIds: undefined }))).toBe('INVALID_SEATED_CHOICE')
    const result = await ok<Collected>(collect(id, totalVnd, { tenderedAmountVnd: 200_000, keepSeatedVisitIds: [b6] }))
    expect(result.releasedTables).toEqual(['B7'])
    expect(result.group).toMatchObject({ totalVnd, tenderedVnd: 200_000, changeVnd: 200_000 - totalVnd })
    expect(result.group.bills.map((bill) => [bill.tableLabel, bill.totalVnd])).toEqual(
      expect.arrayContaining([['B6', COCKTAIL], ['B7', BEER]]))
    expect(result.merge).toMatchObject({ status: 'COLLECTED', collectionGroupId: result.group.id, totalVnd })
    expect((await rows('SELECT ended_at FROM visits WHERE id = ?', [b6]))[0]).toMatchObject({ ended_at: null })
    expect((await businessReport(actor, { from: today(), to: today() })).totals.revenueVnd).toBe(totalVnd)
    expect(await dailyReconciliation(actor, today())).toMatchObject({ collectedVnd: totalVnd, differenceVnd: 0, mismatchCount: 0 })
    expect((await ok<CashDrawerView>(get(bar.cashier, '/cash-drawer'))).current).toMatchObject({ cashInVnd: totalVnd })
    expect(errorCode(await collect(id, totalVnd))).toBe('MERGE_CLOSED')
    expect(errorCode(await add(id, b6, 1_000))).toBe('MERGE_CLOSED')

    // Huỷ cả lần thu: món về lại chờ thu, tờ bill gộp vẫn xem được.
    await grant(9861, 'payment.void')
    await ok(post(bar.cashier, `/bill-groups/${result.group.id}/void`, { refundMethod: 'CASH', reason: 'Thu nhầm', idempotencyKey: key() }))
    expect(await read(id)).toMatchObject({ status: 'COLLECTED', totalVnd })
    expect((await listOutstandingBills(actor)).totalCount).toBe(1)
    expect((await issue(bar.cashier, b6)).merge).toBeNull()
  })

  it('chuyển khoản: mã QR trên tờ gộp trùng mã ghi vào lần thu; bấm hai lần chỉ thu một lần', async () => {
    const { id, totalVnd, qr } = await mergeOk()
    const body = { method: 'BANK_TRANSFER', tenderedAmountVnd: undefined, observedTransfer: true, idempotencyKey: key() }
    const twice = await Promise.all([collect(id, totalVnd, body), collect(id, totalVnd, body)])
    expect(twice.some((response) => response.status === 201)).toBe(true)
    expect(await rows('SELECT DISTINCT qr_payload FROM bill_payments')).toEqual([{ qr_payload: qr!.payload }])
    expect(await rows('SELECT id FROM bill_collection_groups')).toHaveLength(1)
  })

  it('thu và gộp thêm cùng lúc: không có bill nào vừa vào nhóm vừa lọt khỏi lần thu', async () => {
    const { id, totalVnd } = await mergeOk()
    await serve(b7, [bar.beer, 1])
    const [paid, added] = await Promise.all([collect(id, totalVnd), add(id, b7, BEER)])
    expect([paid.status, added.status].sort()).toEqual([201, 409])
    const view = await read(id)
    const states = await rows<{ status: string }>(
      'SELECT b.status FROM bill_merge_members m JOIN bills b ON b.id = m.bill_id WHERE m.merge_id = ? AND m.removed_at IS NULL', [id])
    expect(new Set(states.map((row) => row.status))).toEqual(new Set([view.status === 'COLLECTED' ? 'PAID' : 'AWAITING_PAYMENT']))
  })

  it('khách đứng và bill tách gộp vào bàn khác được', async () => {
    await databasePool.execute("UPDATE venues SET code = 'MID9' WHERE id = ?", [actor.venueId])
    await setSocialEnabled(actor, true)
    const { visitId: socialVisit } = await createSocialGroup(
      actor, { partySize: 2, guestName: 'Áo đỏ', guestMix: null, businessDate: today() })
    await serve(socialVisit, [bar.beer, 1])
    const [two] = await serve(b7, [bar.beer, 1]) as [number]
    await issue(bar.cashier, b7)
    await splitOk(bar.cashier, b7, pick([two, 1]))
    const view = await mergeOk({ visitIds: [b7, socialVisit], expectedTotalVnd: COCKTAIL + 3 * BEER })
    expect(view.parts.map((part) => part.isSplit)).toEqual(expect.arrayContaining([true, false]))
    expect(partOf(view, b7)).toHaveLength(2)
    expect(partOf(view, socialVisit)[0]!.tableLabel).toContain('Áo đỏ')
    expect((await ok<Collected>(collect(view.id, view.totalVnd))).releasedTables).toEqual(expect.arrayContaining(['B6', 'B7']))
  })

  it('đổi bàn sau khi gộp: tờ bill ghi bàn mới, vẫn thu một lần và trả đúng bàn khách đang ngồi', async () => {
    const { id, totalVnd } = await mergeOk()
    await moveVisit(actor, { visitId: b7, expectedVersion: Number((await rows('SELECT version FROM visits WHERE id = ?', [b7]))[0]!.version), tableIds: [await addTable(9843, 'B8')] })
    await moveVisit(actor, { visitId: b6, expectedVersion: Number((await rows('SELECT version FROM visits WHERE id = ?', [b6]))[0]!.version), tableIds: [9842] })
    const view = await read(id)
    expect(view).toMatchObject({ status: 'OPEN', totalVnd, payer: { visitId: b6, tableLabel: 'B7' } })
    expect(view.parts.map((part) => [part.tableLabel, part.totalVnd])).toEqual([['B7', COCKTAIL], ['B8', BEER]])
    expect((await ok<Collected>(collect(id, totalVnd))).releasedTables.sort()).toEqual(['B7', 'B8'])
    expect((await businessReport(actor, { from: today(), to: today() })).totals.revenueVnd).toBe(totalVnd)
  })

  it('lượt đã đóng còn nợ cũng trả hộ được', async () => {
    await issue(bar.cashier, b7)
    await databasePool.execute(
      "UPDATE visits SET ended_at = GREATEST(started_at, UTC_TIMESTAMP(3)), ended_by_user_id = ?, end_reason = 'GUEST_LEFT' WHERE id = ?",
      [actor.userId, b7])
    await databasePool.execute(
      `UPDATE table_allocations SET released_at = GREATEST(starts_at, UTC_TIMESTAMP(3)), released_by_user_id = ?,
         release_reason = 'GUEST_LEFT' WHERE visit_id = ?`,
      [actor.userId, b7])
    const { id, totalVnd } = await mergeOk()
    expect((await ok<Collected>(collect(id, totalVnd))).releasedTables).toEqual(['B6'])
  })
})

mysqlDescribe('Đợt 4 — gộp bill khi quán bật leader duyệt đơn', () => {
  beforeAll(initializeFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('còn đơn chờ leader ở bất kỳ bàn nào trong nhóm thì nhắc trước khi gộp và trước khi thu', async () => {
    const f = await resetLeaderFixture()
    await enable('splitMerge')
    const [first, second] = [await visitAt(), await visitAt(await addTable(9844, 'D9'))]
    for (const visitId of [first, second]) await ok(submit(f.lan, visitId, [f.wine]))
    await pend(f.hoa, second, [f.beer])
    const { preview } = await ok<{ preview: MergePreviewView }>(
      post(f.cashier, '/bill-merges/preview', { payerVisitId: first, visitIds: [second] }))
    const body = { payerVisitId: first, visitIds: [second], expectedTotalVnd: preview.totalVnd }
    const merge = (patch: object = {}) => post(f.cashier, '/bill-merges', { ...body, idempotencyKey: key(), ...patch })
    expect(errorCode(await merge())).toBe('PENDING_ORDERS_WAITING')
    const { merge: view } = await ok<{ merge: BillMergeView }>(merge({ acknowledgePendingOrders: true }))
    const collect = (patch: object = {}) => post(f.cashier, `/bill-merges/${view.id}/collect`, {
      expectedTotalVnd: view.totalVnd, method: 'CASH', tenderedAmountVnd: 9_000_000, keepSeatedVisitIds: [], idempotencyKey: key(), ...patch,
    })
    expect(errorCode(await collect())).toBe('PENDING_ORDERS_WAITING')
    await ok(collect({ acknowledgePendingOrders: true }))
  })
})

