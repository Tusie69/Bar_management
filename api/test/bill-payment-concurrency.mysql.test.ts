/**
 * Nhiều thu ngân thu tiền CÙNG LÚC cho các lượt khách KHÁC nhau, qua Express + MySQL thật.
 *
 * Hai hoá đơn không liên quan thì không được làm nhau thất bại: không lệnh nào trả
 * `CONCURRENT_UPDATE_RETRY`, mỗi hoá đơn thu đúng một lần, mỗi lượt khách đóng đúng một lần.
 *
 * Deadlock phụ thuộc thời điểm nên mỗi kịch bản lặp nhiều vòng. Cần `RUN_MYSQL_INTEGRATION=1`
 * và một database `*_test`, nếu không cả file skip.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import type { BillView, PaymentView } from '../src/modules/bills/bill.model.js'
import {
  actor,
  businessDate,
  clearFixture,
  initializeFixture,
  resetFixture,
  seedFixtureAccount,
  signInAtPortal,
  tableId,
} from './support/integration-fixture.js'
import {
  insertMenuCategory,
  insertMenuItem,
  insertMenuPrice,
  insertMenuVariant,
} from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

type SignedIn = Awaited<ReturnType<typeof signInAtPortal>>

/** Trước khi sửa, lỗi hiện ngay trong 1–3 vòng đầu. Đặt PAYMENT_CONCURRENCY_ROUNDS để ép lâu hơn. */
const ROUNDS = Number(process.env.PAYMENT_CONCURRENCY_ROUNDS ?? 5)
const TIMEOUT_MS = 30_000 + ROUNDS * 12_000
const tableIds = [tableId, 9871, 9872, 9873, 9874, 9875]

let keyCounter = 0
function nextKey(): string {
  keyCounter += 1
  return `pay-concurrent-${String(keyCounter).padStart(6, '0')}`
}

function post(session: SignedIn, path: string, body: Record<string, unknown>) {
  return session.agent.post(path).set('Origin', env.webOrigin)
    .set('X-CSRF-Token', session.csrfToken).send({ idempotencyKey: nextKey(), ...body })
}

type Reply = Awaited<ReturnType<typeof post>>

function outcome(reply: Reply): string {
  const code = (reply.body as { error?: { code?: string } }).error?.code
  return code === undefined ? String(reply.status) : `${reply.status} ${code}`
}

mysqlDescribe('Thu tiền cùng lúc cho nhiều lượt khách', () => {
  let cashier: SignedIn
  let waiter: SignedIn
  let variantId: number
  let priceId: number

  beforeAll(async () => {
    await initializeFixture()
  })

  afterAll(async () => {
    await clearFixture()
  })

  beforeEach(async () => {
    await resetFixture()
    await seedFixtureAccount(9871, 'concurrent_cashier', 'CASHIER')
    await seedFixtureAccount(9872, 'concurrent_waiter', 'WAITER')
    cashier = await signInAtPortal('concurrent_cashier', 'cashier')
    waiter = await signInAtPortal('concurrent_waiter', 'waiter')
    for (const [index, id] of tableIds.entries()) {
      if (id === tableId) continue
      await databasePool.execute(
        `INSERT INTO dining_tables
           (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
         VALUES (?, ?, ?, ?, ?, ?, 'TABLE', 4, ?, 60)`,
        [id, actor.organizationId, actor.venueId, tableId, `C${index}`, `C${index}`, index * 10],
      )
    }
    const categoryId = await insertMenuCategory(actor.venueId, 'WHISKY')
    const itemId = await insertMenuItem({
      venueId: actor.venueId, categoryId, code: 'MACALLAN_12',
      name: 'MACALLAN 12', station: 'BAR', verifiedByUserId: actor.userId,
    })
    variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: 'GLASS', unit: 'GLASS' })
    priceId = await insertMenuPrice(actor.venueId, variantId, 100_000)
    for (const [key, value] of [
      ['payment.vietqr.bank_bin', '"970415"'],
      ['payment.vietqr.account_number', '"103900007412"'],
      ['payment.vietqr.account_name', '"CONG TY 21GAM"'],
      ['payment.vietqr.is_demo', 'false'],
    ] as const) {
      await databasePool.execute(
        'INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES (?, ?, ?, CAST(? AS JSON))',
        [actor.organizationId, actor.venueId, key, value],
      )
    }
  })

  async function order(visitId: number): Promise<Reply> {
    return post(waiter, '/api/v1/waiter/orders', {
      visitId, lines: [{ variantId, priceId, priceVersion: 1, quantity: 1 }],
    })
  }

  /** Mỗi bàn một lượt khách đang ngồi, đã gọi món và đã xuất hoá đơn. */
  async function openBills(): Promise<BillView[]> {
    const bills: BillView[] = []
    for (const id of tableIds) {
      const { visitId } = await createWalkIn(actor, { tableIds: [id], partySize: 2, businessDate })
      expect(outcome(await order(visitId))).toBe('201')
      const closed = await post(cashier, '/api/v1/bills', { visitId })
      expect(outcome(closed)).toBe('201')
      bills.push((closed.body as { bill: BillView }).bill)
    }
    return bills
  }

  function payCash(bill: BillView, idempotencyKey = nextKey()) {
    return post(cashier, `/api/v1/bills/${bill.id}/payments`, {
      method: 'CASH', tenderedAmountVnd: bill.totalVnd, idempotencyKey,
    })
  }

  function requestTransfer(bill: BillView) {
    return post(cashier, `/api/v1/bills/${bill.id}/payments`, { method: 'BANK_TRANSFER' })
  }

  function confirm(bill: BillView, transfer: Reply) {
    const { payment } = transfer.body as { payment: PaymentView }
    return post(cashier, `/api/v1/bills/${bill.id}/payments/${payment.id}/confirm`, { observedTransfer: true })
  }

  async function expectSettledExactlyOnce(bills: BillView[]): Promise<void> {
    for (const bill of bills) {
      const [rows] = await databasePool.execute<RowDataPacket[]>(
        `SELECT b.status, v.ended_at IS NOT NULL AS closed,
                (SELECT COUNT(*) FROM bill_payments p WHERE p.bill_id = b.id AND p.status = 'CAPTURED') AS captured,
                (SELECT COUNT(*) FROM bill_payments p WHERE p.bill_id = b.id AND p.status = 'PENDING') AS pending,
                (SELECT COUNT(*) FROM table_turns t WHERE t.visit_id = v.id) AS turns,
                (SELECT COUNT(*) FROM table_allocations a WHERE a.visit_id = v.id AND a.released_at IS NULL) AS held
           FROM bills b JOIN visits v ON v.id = b.visit_id WHERE b.id = ?`,
        [bill.id],
      )
      const row = Object.fromEntries(Object.entries(rows[0]!).map(([key, value]) => [
        key, key === 'status' ? value : Number(value),
      ]))
      expect(row).toEqual({ status: 'PAID', closed: 1, captured: 1, pending: 0, turns: 1, held: 0 })
    }
  }

  it('tiền mặt: mọi hoá đơn thu được ngay lần bấm đầu', async () => {
    const outcomes: string[] = []
    for (let round = 0; round < ROUNDS; round += 1) {
      const bills = await openBills()
      const replies = await Promise.all(bills.map((bill) => payCash(bill)))
      outcomes.push(...replies.map(outcome))
      if (replies.every((reply) => reply.status === 201)) await expectSettledExactlyOnce(bills)
      else break
    }
    expect(outcomes.filter((value) => value !== '201')).toEqual([])
  }, TIMEOUT_MS)

  it('chuyển khoản: tạo giao dịch cùng lúc rồi xác nhận cùng lúc', async () => {
    const outcomes: string[] = []
    for (let round = 0; round < ROUNDS; round += 1) {
      const bills = await openBills()
      const transfers = await Promise.all(bills.map((bill) => requestTransfer(bill)))
      outcomes.push(...transfers.map(outcome))
      if (!transfers.every((reply) => reply.status === 201)) break
      const confirmed = await Promise.all(bills.map((bill, index) => confirm(bill, transfers[index]!)))
      outcomes.push(...confirmed.map(outcome))
      if (!confirmed.every((reply) => reply.status === 200)) break
      await expectSettledExactlyOnce(bills)
    }
    expect(outcomes.filter((value) => value !== '201' && value !== '200')).toEqual([])
  }, TIMEOUT_MS)

  it('trộn tiền mặt, xác nhận, đổi sang tiền mặt; bấm đúp vẫn chỉ thu một lần', async () => {
    const unexpected: string[] = []
    for (let round = 0; round < ROUNDS; round += 1) {
      const bills = await openBills()
      const [cashBill, sameKeyBill, confirmBillA, confirmBillB, switchBillA, switchBillB] = bills as
        [BillView, BillView, BillView, BillView, BillView, BillView]
      const transferA = await requestTransfer(confirmBillA)
      const transferB = await requestTransfer(confirmBillB)
      await requestTransfer(switchBillA)
      await requestTransfer(switchBillB)

      const sharedKey = nextKey()
      const [first, second, sameKeyFirst, sameKeySecond, ...others] = await Promise.all([
        payCash(cashBill), payCash(cashBill),
        payCash(sameKeyBill, sharedKey), payCash(sameKeyBill, sharedKey),
        confirm(confirmBillA, transferA), confirm(confirmBillB, transferB),
        payCash(switchBillA), payCash(switchBillB),
      ])
      unexpected.push(...others.map(outcome).filter((value) => value !== '201' && value !== '200'))

      // Hai mã khác nhau trên cùng hoá đơn: một lần thu, lần kia được báo rõ là đã thu.
      const doublePress = [outcome(first), outcome(second)].sort().join(' | ')
      if (doublePress !== '201 | 409 BILL_ALREADY_PAID') unexpected.push(doublePress)

      // Cùng một mã: cả hai nhận cùng một giao dịch.
      const sameKey = [outcome(sameKeyFirst), outcome(sameKeySecond)].join(' | ')
      if (sameKey !== '201 | 201') unexpected.push(sameKey)
      else {
        expect((sameKeyFirst.body as { payment: PaymentView }).payment.id)
          .toBe((sameKeySecond.body as { payment: PaymentView }).payment.id)
      }
      if (unexpected.length) break
      await expectSettledExactlyOnce(bills)
    }
    expect(unexpected).toEqual([])
  }, TIMEOUT_MS)
})
