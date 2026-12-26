/** Thu cùng lúc cho các lượt khách khác nhau bằng những cách trả của đợt 3: thẻ, ghi nợ, thu chung, đổi tài khoản nhận tiền. */
import type { ResultSetHeader } from 'mysql2/promise'
import type { Response } from 'supertest'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import {
  addTable, enable, errorCode, issuedBill, key, mysqlDescribe, ok, post, put, resetCashierFixture, rows,
  type Session,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, login, tableId } from './support/integration-fixture.js'

/** Deadlock phụ thuộc thời điểm; bản chưa sửa lỗi ngay trong vài vòng đầu. */
const ROUNDS = Number(process.env.PAYMENT_CONCURRENCY_ROUNDS ?? 5)
const TIMEOUT_MS = 30_000 + ROUNDS * 12_000

mysqlDescribe('Thu cùng lúc: thẻ, ghi nợ, thu chung', () => {
  let cashier: Session
  let tables: number[]
  let staffIds: number[]

  beforeAll(initializeFixture)
  beforeEach(async () => {
    ({ cashier } = await resetCashierFixture())
    await enable('card', 'credit', 'groupCollect', 'cashDrawer')
    await ok(post(cashier, '/cash-drawer/shifts', { openingVnd: 0, idempotencyKey: key() }))
    tables = [tableId]
    for (let index = 1; index < 6; index += 1) tables.push(await addTable(9840 + index, `M${index}`))
    staffIds = []
    for (const name of ['Công', 'Dung']) {
      const [result] = await databasePool.execute<ResultSetHeader>(
        "INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, staff_role) VALUES (?, ?, 'STAFF', ?, 'LT')",
        [actor.organizationId, actor.venueId, name])
      staffIds.push(result.insertId)
      await databasePool.execute(
        `INSERT INTO staff_debt_limits (referrer_id, organization_id, venue_id, limit_vnd, updated_by_user_id)
         VALUES (?, ?, ?, 1000000000, ?)`,
        [result.insertId, actor.organizationId, actor.venueId, actor.userId])
    }
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  type Bills = [BillView, BillView, BillView, BillView, BillView, BillView]
  const issueAll = async () => {
    const bills: BillView[] = []
    for (const table of tables) bills.push(await issuedBill(table))
    return bills as Bills
  }
  const pay = (bill: BillView, body: object) => post(cashier, `/bills/${bill.id}/payments`, { idempotencyKey: key(), ...body })
  const card = (bill: BillView) => pay(bill, { method: 'CARD', cardReference: `FTX-${bill.id}` })
  const cash = (bill: BillView) => pay(bill, { method: 'CASH', tenderedAmountVnd: bill.totalVnd })
  const credit = (bill: BillView, staff: number) => pay(bill, {
    method: 'CREDIT', credit: { referrerId: staffIds[staff], customerName: 'Khách Thử', phoneNumber: '0900000123' },
  })
  const group = (...bills: BillView[]) => post(cashier, '/bill-groups', {
    billIds: bills.map((bill) => bill.id), expectedTotalVnd: bills.reduce((sum, bill) => sum + bill.totalVnd, 0),
    method: 'CARD', cardReference: `FTX-G${bills[0]!.id}`, idempotencyKey: key(),
  })

  async function repeat(round: (bills: Bills) => Promise<Response[]>): Promise<void> {
    const failed: string[] = []
    for (let index = 0; index < ROUNDS && !failed.length; index += 1) {
      const bills = await issueAll()
      const replies = await round(bills)
      failed.push(...replies.filter((reply) => reply.status !== 201).map((reply) => `${reply.status} ${errorCode(reply)}`))
      if (failed.length) break
      for (const bill of bills) {
        const [row] = await rows<Record<string, unknown>>(
          `SELECT b.status, v.ended_at IS NOT NULL AS closed,
                  (SELECT COUNT(*) FROM bill_payments p WHERE p.bill_id = b.id AND p.status = 'CAPTURED') AS captured,
                  (SELECT COUNT(*) FROM bill_payments p WHERE p.bill_id = b.id AND p.status = 'PENDING') AS pending
             FROM bills b JOIN visits v ON v.id = b.visit_id WHERE b.id = ?`, [bill.id])
        expect([row!.status, Number(row!.closed), Number(row!.captured), Number(row!.pending)]).toEqual(['PAID', 1, 1, 0])
      }
    }
    expect(failed).toEqual([])
  }

  it('sáu bàn cùng quẹt thẻ', () => repeat((bills) => Promise.all(bills.map(card))), TIMEOUT_MS)

  it('ghi nợ hai nhân viên xen với tiền mặt và thẻ', () => repeat(([a, b, c, d, e, f]) =>
    Promise.all([credit(a, 0), credit(b, 1), cash(c), cash(d), card(e), card(f)])), TIMEOUT_MS)

  it('hai nhóm thu chung xen với hai bàn lẻ', () => repeat(([a, b, c, d, e, f]) =>
    Promise.all([group(a, b), group(c, d), cash(e), card(f)])), TIMEOUT_MS)

  it('đổi mã QR sang tài khoản dự phòng rồi thu cách khác: mỗi bill chỉ còn một mã chờ', async () => {
    await ok(put(await login('integration_owner'), '/settings/backup-payment-account', {
      account: { bankBin: '970407', accountNumber: '000033334444', accountName: 'QUAN DU PHONG', isDemo: false },
    }))
    const qr = (bill: BillView, account: string) => pay(bill, { method: 'BANK_TRANSFER', account })
    await repeat(async (bills) => {
      const first = await Promise.all(bills.map((bill) => qr(bill, 'PRIMARY')))
      const switched = await Promise.all(bills.map((bill) => qr(bill, 'BACKUP')))
      const again = await Promise.all(bills.map((bill) => qr(bill, 'BACKUP')))
      const ids = (replies: Response[]) => replies.map((reply) => (reply.body as { payment?: { id: number } }).payment?.id)
      if (switched.every((reply) => reply.status === 201)) {
        expect(ids(switched)).not.toEqual(ids(first))
        expect(ids(again)).toEqual(ids(switched))
      }
      return [...first, ...switched, ...again, ...await Promise.all(bills.map(card))]
    })
  }, TIMEOUT_MS)
})
