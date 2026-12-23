/**
 * Việc 503 — đối soát cuối ngày phải CHỈ RA bill lệch và không làm mất khoản chưa thu.
 *
 * Bill và giao dịch được INSERT thẳng: đó là cách duy nhất dựng được những trạng thái hỏng mà luồng thu tiền không cho
 * phép tạo ra. Kịch bản đi qua API thật nằm ở `dot1-flow.mysql.test.ts`.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { createWaiterOrder } from '../src/modules/orders/order.repository.js'
import { dailyReconciliation } from '../src/modules/reports/report.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, otherVenueId, resetFixture, tableId,
} from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const owner = { ...actor, userId: 9802, membershipId: 9802, portal: 'admin' as const }
const nextDate = '2030-10-25'
const previousDate = '2030-10-23'
let sequence = 0

async function seated(date = businessDate): Promise<number> {
  return (await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate: date })).visitId
}

/** Đóng thẳng bằng SQL: dựng lượt đã đóng khi còn nợ (dữ liệu cũ), điều luồng đóng bàn không còn cho phép. */
async function leave(visitId: number): Promise<void> {
  await databasePool.execute(
    "UPDATE visits SET ended_at = GREATEST(started_at, UTC_TIMESTAMP(3)), ended_by_user_id = ?, end_reason = 'GUEST_LEFT' WHERE id = ?",
    [owner.userId, visitId])
  await databasePool.execute(
    `UPDATE table_allocations SET released_at = GREATEST(starts_at, UTC_TIMESTAMP(3)), released_by_user_id = ?,
       release_reason = 'GUEST_LEFT' WHERE visit_id = ?`,
    [owner.userId, visitId])
}

async function finishedVisit(date = businessDate): Promise<number> {
  const visitId = await seated(date)
  await leave(visitId)
  return visitId
}

async function bill(visitId: number, status: 'AWAITING_PAYMENT' | 'PAID' | 'VOIDED', totalVnd: number, date = businessDate): Promise<number> {
  sequence += 1
  const paid = status === 'PAID'
  const [result] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO bills (organization_id, venue_id, visit_id, business_date, bill_code, daily_seq, revision, status,
       vat_rate_basis_points, subtotal_vnd, vat_vnd, pre_round_total_vnd, rounding_adjustment_vnd, total_vnd,
       line_count, item_count, pricing_policy_snapshot, closed_by_user_id, paid_by_user_id, paid_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 0, ?, 1, 1, CAST('{}' AS JSON), ?, ?, ?)`,
    [actor.organizationId, actor.venueId, visitId, date, `R-${sequence}`, sequence, sequence, status, totalVnd, totalVnd, totalVnd,
      owner.userId, paid ? owner.userId : null, paid ? new Date() : null],
  )
  return result.insertId
}

async function capture(billId: number, amountVnd: number, options: { date?: string; confirmedAt?: string } = {}): Promise<void> {
  await databasePool.execute(
    `INSERT INTO bill_payments (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd,
       tendered_amount_vnd, collected_by_user_id, confirmed_by_user_id, confirmed_at)
     VALUES (?, ?, ?, ?, 'CASH', 'CAPTURED', ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, billId, options.date ?? businessDate, amountVnd, amountVnd, owner.userId, owner.userId,
      options.confirmedAt ?? `${businessDate} 15:00:00.000`],
  )
}

mysqlDescribe('503 · đối soát chỉ ra bill lệch (MySQL)', () => {
  let ids: { variantId: number; priceId: number }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    sequence = 0
    await databasePool.execute('UPDATE venues SET vat_rate_basis_points = 800 WHERE id = ?', [actor.venueId])
    const categoryId = await insertMenuCategory(actor.venueId, 'THU')
    const itemId = await insertMenuItem({
      venueId: actor.venueId, categoryId, code: 'MON_THU', name: 'Món thử', station: 'BAR', verifiedByUserId: owner.userId,
    })
    const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: 'GLASS', unit: 'GLASS' })
    ids = { variantId, priceId: await insertMenuPrice(actor.venueId, variantId, 50_000) }
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  const order = (visitId: number, quantity: number) => createWaiterOrder(owner, {
    visitId, idempotencyKey: `recon-${visitId}-${quantity}`,
    lines: [{ variantId: ids.variantId, priceId: ids.priceId, priceVersion: 1, quantity }],
  })

  it('hai bill lệch ngược chiều bù nhau: tổng lệch bằng 0 nhưng vẫn báo đủ hai bill', async () => {
    const visitId = await finishedVisit()
    const missing = await bill(visitId, 'PAID', 100_000)
    const unmarked = await bill(visitId, 'AWAITING_PAYMENT', 100_000)
    await capture(unmarked, 100_000)
    const healthy = await bill(visitId, 'PAID', 70_000)
    await capture(healthy, 70_000)

    const result = await dailyReconciliation(owner, businessDate)
    expect(result.differenceVnd).toBe(0)
    expect(result.mismatchCount).toBe(2)
    expect(result.mismatches).toMatchObject([
      { billId: missing, billCode: 'R-1', reason: 'MISSING_PAYMENT', expectedVnd: 100_000, collectedVnd: 0, differenceVnd: -100_000 },
      { billId: unmarked, billCode: 'R-2', reason: 'BILL_NOT_PAID', expectedVnd: 0, collectedVnd: 100_000, differenceVnd: 100_000 },
    ])
  })

  it('giao dịch ghi khác số tiền trên bill: nêu đúng bill và đúng khoản thiếu', async () => {
    const billId = await bill(await finishedVisit(), 'PAID', 108_000)
    await capture(billId, 100_000)
    const result = await dailyReconciliation(owner, businessDate)
    expect(result.differenceVnd).toBe(-8_000)
    expect(result.mismatches).toMatchObject([{ billId, reason: 'AMOUNT_MISMATCH', differenceVnd: -8_000 }])
  })

  it('giao dịch gắn nhầm ngày: cả hai ngày đều chỉ về cùng một bill, và tổng lệch từng ngày bằng tổng các dòng', async () => {
    const billId = await bill(await finishedVisit(), 'PAID', 200_000)
    await capture(billId, 200_000, { date: nextDate })
    const [own, wrong] = [await dailyReconciliation(owner, businessDate), await dailyReconciliation(owner, nextDate)]
    expect(own.mismatches).toMatchObject([{ billId, reason: 'DATE_MISMATCH', billBusinessDate: businessDate, differenceVnd: -200_000 }])
    expect(wrong.mismatches).toMatchObject([{ billId, reason: 'DATE_MISMATCH', billBusinessDate: businessDate, differenceVnd: 200_000 }])
    for (const result of [own, wrong]) {
      expect(result.mismatches.reduce((sum, row) => sum + row.differenceVnd, 0)).toBe(result.differenceVnd)
    }
  })

  it('ca sạch không có dòng lệch nào', async () => {
    const billId = await bill(await finishedVisit(), 'PAID', 108_000)
    await capture(billId, 108_000)
    expect(await dailyReconciliation(owner, businessDate)).toMatchObject({
      differenceVnd: 0, mismatchCount: 0, mismatches: [], openBillCount: 0, unbilledVisits: [], unbilledVnd: 0,
      receivableVnd: 108_000, earlierOpen: [], lateCaptured: { count: 0, amountVnd: 0, cashVnd: 0 },
    })
  })

  it('hơn 50 bill chưa thu: danh sách cắt ở 50 nhưng số bill và số tiền là số thật', async () => {
    const visitId = await finishedVisit()
    for (let index = 0; index < 53; index += 1) await bill(visitId, 'AWAITING_PAYMENT', 10_000)
    const result = await dailyReconciliation(owner, businessDate)
    expect(result.openBills).toHaveLength(50)
    expect(result.openBillCount).toBe(53)
    expect(result.outstandingVnd).toBe(530_000)
    expect(result.openBills[0]).toMatchObject({ tableCodes: ['A1'], visitClosed: true })
  })

  it('món chưa lên bill không biến mất, kể cả khi bàn đã đóng; món huỷ và món đã lên bill thì không tính', async () => {
    const visitId = await seated()
    await order(visitId, 3)
    await databasePool.execute('UPDATE sales_order_lines SET cancelled_quantity = 1')
    expect((await dailyReconciliation(owner, businessDate))).toMatchObject({
      unbilledVnd: 108_000, receivableVnd: 108_000, differenceVnd: 0,
      unbilledVisits: [{ visitId, tableCodes: ['A1'], itemCount: 2, subtotalVnd: 100_000, estimatedTotalVnd: 108_000, visitClosed: false }],
    })

    await leave(visitId)
    expect((await dailyReconciliation(owner, businessDate)).unbilledVisits).toMatchObject([{ visitId, visitClosed: true }])

    // Một phần đã lên bill: chỉ còn phần chưa lên. Bỏ bill thì món quay lại hàng chờ.
    const billId = await bill(visitId, 'AWAITING_PAYMENT', 54_000)
    const [lines] = await databasePool.execute<(RowDataPacket & { id: number; item_code: string })[]>('SELECT id FROM sales_order_lines')
    const lineId = lines[0]!.id
    const [billLine] = await databasePool.execute<ResultSetHeader>(
      `INSERT INTO bill_lines (organization_id, venue_id, bill_id, line_no, source_order_line_id, item_code, item_name,
         variant_display_name, unit_code, quantity, unit_price_vnd) VALUES (?, ?, ?, 1, ?, 'MON_THU', 'Món thử', 'Ly', 'GLASS', 1, 50000)`,
      [actor.organizationId, actor.venueId, billId, lineId],
    )
    await databasePool.execute(
      `INSERT INTO bill_line_sources (organization_id, venue_id, bill_id, bill_line_id, order_line_id, quantity) VALUES (?, ?, ?, ?, ?, 1)`,
      [actor.organizationId, actor.venueId, billId, billLine.insertId, lineId],
    )
    expect(await dailyReconciliation(owner, businessDate)).toMatchObject({
      outstandingVnd: 54_000, unbilledVnd: 54_000, receivableVnd: 108_000, unbilledVisits: [{ itemCount: 1 }],
    })
    await databasePool.execute("UPDATE bills SET status = 'VOIDED' WHERE id = ?", [billId])
    expect(await dailyReconciliation(owner, businessDate)).toMatchObject({ outstandingVnd: 0, unbilledVnd: 108_000 })
  })

  it('khoản chưa thu của ca trước hiện ở ca sau theo từng ngày, không cộng vào tổng của ca sau', async () => {
    const old = await seated(previousDate)
    await order(old, 1)
    await leave(old)
    await bill(old, 'AWAITING_PAYMENT', 90_000, previousDate)
    const today = await dailyReconciliation(owner, businessDate)
    expect(today.earlierOpen).toEqual([
      { businessDate: previousDate, billCount: 1, billVnd: 90_000, unbilledVisitCount: 1, unbilledVnd: 54_000 },
    ])
    expect(today).toMatchObject({ outstandingVnd: 0, unbilledVnd: 0, receivableVnd: 0 })
    // Ngày gốc vẫn giữ khoản đó, và ca trước nữa không bị báo khoản của tương lai.
    expect(await dailyReconciliation(owner, previousDate)).toMatchObject({ outstandingVnd: 90_000, unbilledVnd: 54_000, earlierOpen: [] })
  })

  it('thu sau giờ cắt ca: doanh thu ở đúng ca gốc một lần, ca sau chỉ thấy tiền vào két trong giờ của mình', async () => {
    const visitId = await finishedVisit()
    // 05:00 ngày 25/10 giờ Việt Nam là 22:00 ngày 24/10 giờ UTC.
    const onTime = await bill(visitId, 'PAID', 100_000)
    await capture(onTime, 100_000, { confirmedAt: '2030-10-24 21:59:59.999' })
    const late = await bill(visitId, 'PAID', 300_000)
    await capture(late, 300_000, { confirmedAt: '2030-10-24 22:00:00.000' })

    const own = await dailyReconciliation(owner, businessDate)
    expect(own).toMatchObject({ collectedVnd: 400_000, differenceVnd: 0, lateCaptured: { count: 1, amountVnd: 300_000, cashVnd: 300_000 } })
    const next = await dailyReconciliation(owner, nextDate)
    expect(next).toMatchObject({
      collectedVnd: 0, expectedVnd: 0, differenceVnd: 0,
      collectedForEarlierShifts: { count: 1, amountVnd: 300_000, cashVnd: 300_000 },
    })
    expect(own.collectedForEarlierShifts.count).toBe(0)
  })

  it('bill, món và khoản treo của quán khác không lọt vào', async () => {
    const visitId = await seated()
    await order(visitId, 2)
    await bill(visitId, 'AWAITING_PAYMENT', 60_000)
    await bill(visitId, 'PAID', 70_000)
    for (const date of [businessDate, nextDate]) {
      expect(await dailyReconciliation({ ...owner, venueId: otherVenueId }, date)).toMatchObject({
        expectedVnd: 0, collectedVnd: 0, outstandingVnd: 0, unbilledVnd: 0, mismatchCount: 0, openBillCount: 0,
        unbilledVisits: [], earlierOpen: [],
      })
    }
  })

  it('thu tiền ngay lúc đang đối soát: không bao giờ báo lệch giả', async () => {
    const visitId = await finishedVisit()
    const billIds: number[] = []
    for (let index = 0; index < 40; index += 1) billIds.push(await bill(visitId, 'AWAITING_PAYMENT', 10_000))
    let collecting = true
    const collect = async () => {
      for (const billId of billIds) {
        const connection = await databasePool.getConnection()
        try {
          await connection.beginTransaction()
          await connection.execute("UPDATE bills SET status = 'PAID', paid_at = UTC_TIMESTAMP(3), paid_by_user_id = ? WHERE id = ?", [owner.userId, billId])
          await connection.execute(
            `INSERT INTO bill_payments (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd,
               tendered_amount_vnd, collected_by_user_id, confirmed_by_user_id, confirmed_at)
             VALUES (?, ?, ?, ?, 'CASH', 'CAPTURED', 10000, 10000, ?, ?, UTC_TIMESTAMP(3))`,
            [actor.organizationId, actor.venueId, billId, businessDate, owner.userId, owner.userId],
          )
          await connection.commit()
        } finally { connection.release() }
      }
      collecting = false
    }
    const seen: number[] = []
    const watch = async () => {
      while (collecting) {
        const result = await dailyReconciliation(owner, businessDate)
        seen.push(result.differenceVnd, result.collectedVnd + result.outstandingVnd - 400_000)
      }
    }
    await Promise.all([collect(), watch(), watch()])
    expect(seen.length).toBeGreaterThan(4)
    expect(seen.filter((value) => value !== 0)).toEqual([])
  })
})
