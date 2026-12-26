/** Đợt 3, Việc 5 — thu một lần cho nhiều bill của nhiều bàn không ghép. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import { closeBill, listOutstandingBills } from '../src/modules/bills/bill.repository.js'
import type { CashDrawerView } from '../src/modules/bills/cash-drawer.repository.js'
import type { BillGroupView, GroupBillView, GroupPreviewView } from '../src/modules/bills/group.repository.js'
import { businessReport, dailyReconciliation } from '../src/modules/reports/report.repository.js'
import { createSocialGroup, setSocialEnabled } from '../src/modules/social/social.repository.js'
import {
  addTable, DRINK_TOTAL_VND, enable, errorCode, get, grant, issuedBill, key, mysqlDescribe, ok, order, post,
  resetCashierFixture, rows, today, type Session,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, otherVenueId } from './support/integration-fixture.js'

mysqlDescribe('Đợt 3 — Việc 5: thu chung nhiều bàn', () => {
  let cashier: Session
  let bills: BillView[]
  let totalVnd: number

  beforeAll(initializeFixture)
  beforeEach(async () => {
    ({ cashier } = await resetCashierFixture())
    await enable('groupCollect', 'voidPaid')
    bills = [await issuedBill(), await issuedBill(await addTable(9831, 'N1'), 2), await issuedBill(await addTable(9832, 'N2'), 3)]
    totalVnd = 6 * DRINK_TOTAL_VND
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  const ids = (list = bills) => list.map((bill) => bill.id)
  const collect = (patch: object = {}) => post(cashier, '/bill-groups', {
    billIds: ids(), expectedTotalVnd: totalVnd, method: 'CASH', tenderedAmountVnd: 700_000, idempotencyKey: key(), ...patch,
  })
  const voidIt = (path: string, patch: object = {}) =>
    post(cashier, path, { refundMethod: 'CASH', reason: 'Thu nhầm nhóm', idempotencyKey: key(), ...patch })
  const statuses = async () => (await rows<{ status: string }>('SELECT status FROM bills ORDER BY id')).map((row) => row.status)

  it('thu tiền mặt: mỗi bill giữ mã, bàn, số tiền; tổng thu bằng tổng các bill; cả ba bàn được trả', async () => {
    const { bills: candidates } = await ok<{ bills: GroupBillView[] }>(get(cashier, '/bill-groups/candidates'))
    expect(candidates.map((bill) => [bill.tableLabel, bill.totalVnd])).toEqual([
      [bills[0]!.tableCodes.join(','), DRINK_TOTAL_VND], ['N1', 2 * DRINK_TOTAL_VND], ['N2', 3 * DRINK_TOTAL_VND],
    ])
    const { group, releasedTables } = await ok<{ group: BillGroupView; releasedTables: string[] }>(collect())
    expect(group).toMatchObject({ method: 'CASH', totalVnd, tenderedVnd: 700_000, changeVnd: 40_000, void: null })
    expect(group.bills.map((bill) => [bill.billCode, bill.totalVnd])).toEqual(bills.map((bill) => [bill.billCode, bill.totalVnd]))
    expect(releasedTables).toHaveLength(3)
    expect(await statuses()).toEqual(['PAID', 'PAID', 'PAID'])
    expect((await ok<{ group: BillGroupView }>(get(cashier, `/bill-groups/${group.id}`))).group).toEqual(group)

    expect((await businessReport(actor, { from: today(), to: today() })).totals.revenueVnd).toBe(totalVnd)
    expect(await dailyReconciliation(actor, today())).toMatchObject({ collectedVnd: totalVnd, differenceVnd: 0, mismatchCount: 0 })
  })

  it('một bill đã thu ở máy khác thì không bill nào của nhóm được thu', async () => {
    await ok(post(cashier, `/bills/${bills[2]!.id}/payments`, { method: 'CASH', tenderedAmountVnd: 330_000, idempotencyKey: key() }))
    const refused = await collect()
    expect(errorCode(refused)).toBe('BILL_ALREADY_PAID')
    expect((refused.body as { error: { details: object } }).error.details).toMatchObject({ billCode: bills[2]!.billCode })
    expect(await statuses()).toEqual(['AWAITING_PAYMENT', 'AWAITING_PAYMENT', 'PAID'])
    expect(await rows('SELECT id FROM bill_collection_groups')).toHaveLength(0)
    expect(errorCode(await get(cashier, `/bill-groups/preview?billIds=${ids().join(',')}`))).toBe('GROUP_BILL_UNAVAILABLE')
  })

  it('bấm hai lần thu một lần; hai nhóm có chung bill thì chỉ một nhóm thu được', async () => {
    const same = { billIds: ids(bills.slice(0, 2)), expectedTotalVnd: 3 * DRINK_TOTAL_VND, idempotencyKey: key() }
    const twice = await Promise.all([collect(same), collect(same)])
    expect(twice.some((response) => response.status === 201)).toBe(true)
    expect(await rows('SELECT id FROM bill_collection_groups')).toHaveLength(1)

    const more = [await issuedBill(await addTable(9833, 'N3')), await issuedBill(await addTable(9834, 'N4'))]
    const pair = (list: BillView[]) => ({ billIds: ids(list), expectedTotalVnd: list.reduce((sum, bill) => sum + bill.totalVnd, 0) })
    const results = await Promise.all([collect(pair([bills[2]!, more[0]!])), collect(pair([more[1]!, more[0]!]))])
    expect(results.map((response) => response.status).sort()).toEqual([201, 409])
    expect(await rows("SELECT id FROM bill_payments WHERE status = 'CAPTURED'")).toHaveLength(4)
  })

  it('chuyển khoản: mã QR đúng tổng, khách chuyển thừa ghi một lần, quán bắt buộc ảnh thì cần một ảnh hoặc lý do', async () => {
    await enable('transferProof', 'cashDrawer')
    await ok(post(cashier, '/cash-drawer/shifts', { openingVnd: 100_000, idempotencyKey: key() }))
    const preview = await ok<GroupPreviewView>(get(cashier, `/bill-groups/preview?billIds=${ids().join(',')}`))
    expect(preview).toMatchObject({ totalVnd, backupQr: null, qr: { amountVnd: totalVnd } })
    expect(preview.qr!.payload).toContain(`5406${totalVnd}`)
    expect(preview.qr!.transferNote).toContain(`${bills[0]!.billCode}-G3`)

    const transfer = { method: 'BANK_TRANSFER', tenderedAmountVnd: undefined, receivedAmountVnd: totalVnd + 40_000 }
    expect(errorCode(await collect(transfer))).toBe('TRANSFER_NOT_OBSERVED')
    expect(errorCode(await collect({ ...transfer, observedTransfer: true }))).toBe('TRANSFER_PROOF_REQUIRED')
    expect(errorCode(await collect({ ...transfer, observedTransfer: true, receivedAmountVnd: totalVnd - 1_000 })))
      .toBe('TRANSFER_AMOUNT_INSUFFICIENT')
    const { group } = await ok<{ group: BillGroupView }>(
      collect({ ...transfer, observedTransfer: true, proofSkipReason: 'Khách không cho chụp' }))
    expect(group).toMatchObject({ method: 'BANK_TRANSFER', receivingAccount: 'PRIMARY', overpaidVnd: 40_000, changeVnd: 0 })
    // Trả lại 40.000đ tiền mặt đúng một lần.
    expect((await ok<CashDrawerView>(get(cashier, '/cash-drawer'))).current).toMatchObject({
      cashInVnd: 0, overpaidReturnedVnd: 40_000, expectedVnd: 60_000,
    })
    const payments = await rows<{ qr_payload: string }>('SELECT DISTINCT qr_payload FROM bill_payments')
    expect(payments).toEqual([{ qr_payload: preview.qr!.payload }])
  })

  it('huỷ được cả lần thu, không huỷ lẻ một bill trong nhóm', async () => {
    const { group } = await ok<{ group: BillGroupView }>(collect())
    expect((await voidIt(`/bill-groups/${group.id}/void`)).status).toBe(403)
    await grant(9861, 'payment.void')
    expect(errorCode(await voidIt(`/bills/${bills[0]!.id}/void`))).toBe('BILL_IN_GROUP')
    const settled = await ok<{ items: { groupId: number | null }[] }>(get(cashier, '/bills/settled'))
    expect(settled.items.map((item) => item.groupId)).toEqual([group.id, group.id, group.id])

    const { group: voided } = await ok<{ group: BillGroupView }>(voidIt(`/bill-groups/${group.id}/void`))
    expect(voided.void).toMatchObject({ reason: 'Thu nhầm nhóm', refundMethod: 'CASH' })
    expect(voided.bills.map((bill) => bill.tableLabel)).toEqual(group.bills.map((bill) => bill.tableLabel))
    expect(await statuses()).toEqual(['VOIDED', 'VOIDED', 'VOIDED'])
    expect((await listOutstandingBills(actor)).totalCount).toBe(3)
    expect((await dailyReconciliation(actor, today())).collectedVnd).toBe(0)
    expect(errorCode(await voidIt(`/bill-groups/${group.id}/void`))).toBe('BILL_ALREADY_VOIDED')
  })

  it('hai bill của cùng một bàn trong nhóm: bàn chỉ trả một lần, sau bill cuối', async () => {
    await order(bills[0]!.visitId)
    const extra = await closeBill(actor, { visitId: bills[0]!.visitId, idempotencyKey: key() })
    const { releasedTables, group } = await ok<{ group: BillGroupView; releasedTables: string[] }>(
      collect({ billIds: [extra.id, bills[0]!.id], expectedTotalVnd: 2 * DRINK_TOTAL_VND }))
    expect(releasedTables).toEqual(bills[0]!.tableCodes)
    expect(group.bills.map((bill) => bill.billId)).toEqual([bills[0]!.id, extra.id])
  })

  it('một bàn vừa gọi thêm món: không xuất được tờ theo tổng cũ, nên không bàn nào được thu', async () => {
    const { visitId, totalVnd: billedVnd } = bills[1]!
    await order(visitId)
    const due = async () => (await ok<{ items: { visitId: number; dueTotalVnd: number }[] }>(
      get(cashier, `/bills?businessDate=${today()}`))).items.find((item) => item.visitId === visitId)!.dueTotalVnd
    const seen = await due() - billedVnd
    expect(seen).toBe(DRINK_TOTAL_VND)

    await order(visitId)
    const refused = await post(cashier, '/bills', { visitId, expectedTotalVnd: seen, idempotencyKey: key() })
    expect(errorCode(refused)).toBe('BILL_TOTAL_CHANGED')
    expect(await due()).toBe(billedVnd + 2 * DRINK_TOTAL_VND)
    expect(await statuses()).toEqual(['AWAITING_PAYMENT', 'AWAITING_PAYMENT', 'AWAITING_PAYMENT'])
    expect(await rows('SELECT id FROM bill_payments')).toHaveLength(0)
  })

  it('nhóm khách đứng ở MID9 thu chung được với nhau và với một bàn', async () => {
    await databasePool.execute("UPDATE venues SET code = 'MID9' WHERE id = ?", [actor.venueId])
    await setSocialEnabled(actor, true)
    const standing: BillView[] = []
    for (const guestName of ['Nhóm Một', 'Nhóm Hai']) {
      const { visitId } = await createSocialGroup(actor, { partySize: 2, guestName, guestMix: null, businessDate: today() })
      await order(visitId)
      standing.push(await closeBill(actor, { visitId, idempotencyKey: key() }))
    }
    const { group } = await ok<{ group: BillGroupView }>(
      collect({ billIds: ids([bills[0]!, ...standing]), expectedTotalVnd: 3 * DRINK_TOTAL_VND }))
    expect(new Set(group.bills.map((bill) => bill.tableLabel)).size).toBe(3)
    expect(await rows('SELECT id FROM visits WHERE ended_at IS NOT NULL')).toHaveLength(3)
  })

  it('từ chối: tổng đã đổi, đưa thiếu tiền, chỉ một bill, bill trùng, bill quán khác', async () => {
    expect(errorCode(await collect({ expectedTotalVnd: totalVnd - 1_000 }))).toBe('GROUP_TOTAL_CHANGED')
    expect(errorCode(await collect({ tenderedAmountVnd: totalVnd - 1_000 }))).toBe('CASH_AMOUNT_INSUFFICIENT')
    expect(errorCode(await collect({ billIds: [bills[0]!.id] }))).toBe('INVALID_BILL_GROUP')
    expect(errorCode(await collect({ billIds: [bills[0]!.id, bills[0]!.id] }))).toBe('INVALID_BILL_GROUP')
    expect(errorCode(await collect({ method: 'CREDIT' }))).toBe('INVALID_PAYMENT_METHOD')
    const { group } = await ok<{ group: BillGroupView }>(collect())
    await expect(
      import('../src/modules/bills/group.repository.js').then((module) => module.getBillGroup({ ...actor, venueId: otherVenueId }, group.id)),
    ).rejects.toMatchObject({ code: 'BILL_GROUP_NOT_FOUND' })
  })

  it('quán chưa bật thì không thu chung được', async () => {
    await databasePool.execute("DELETE FROM venue_settings WHERE `key` = 'payment_features'")
    expect(errorCode(await get(cashier, '/bill-groups/candidates'))).toBe('PAYMENT_FEATURE_DISABLED')
    expect(errorCode(await collect())).toBe('PAYMENT_FEATURE_DISABLED')
    expect(await statuses()).toEqual(['AWAITING_PAYMENT', 'AWAITING_PAYMENT', 'AWAITING_PAYMENT'])
  })
})
