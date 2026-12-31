/**
 * Báo cáo kinh doanh và đối soát cuối ngày — chạy trên MySQL thật.
 *
 * Bill và giao dịch được INSERT thẳng chứ không đi qua luồng chốt bill / thu
 * tiền. Đây là test của mấy câu TỔNG HỢP, và chỉ có cách này mới dựng được
 * đúng những trạng thái khó mà báo cáo dễ cộng nhầm nhất: `VOIDED`,
 * `SUPERSEDED`, giao dịch `PENDING` và bill chưa thu.
 */
import type { ResultSetHeader } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { databasePool } from '../src/database/pool.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { businessReport, dailyReconciliation } from '../src/modules/reports/report.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, login, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test' ? describe : describe.skip
const owner = { ...actor, userId: 9802, membershipId: 9802, portal: 'admin' as const }
const range = { from: businessDate, to: businessDate }

let sequence = 0

/** Một lượt khách đã ngồi rồi rời bàn, để bàn còn trống cho lượt sau. */
async function finishedVisit(guestCount = 4) {
  const { visitId } = await createWalkIn(actor, { tableIds: [tableId], guestName: 'Khách Walk-in', partySize: guestCount, businessDate })
  await closeVisit(owner, { visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
  return visitId
}

interface BillInput {
  visitId: number
  status: 'AWAITING_PAYMENT' | 'PAID' | 'VOIDED' | 'SUPERSEDED'
  totalVnd: number
  date?: string
}

async function bill({ visitId, status, totalVnd, date = businessDate }: BillInput) {
  sequence += 1
  const subtotal = Math.round(totalVnd / 1.1 / 1000) * 1000
  const vat = totalVnd - subtotal
  const [result] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO bills (organization_id, venue_id, visit_id, business_date, bill_code, daily_seq, revision,
       status, vat_rate_basis_points, subtotal_vnd, vat_vnd, pre_round_total_vnd, rounding_adjustment_vnd,
       total_vnd, line_count, item_count, pricing_policy_snapshot, closed_by_user_id, paid_by_user_id, paid_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1000, ?, ?, ?, 0, ?, 1, 1, CAST('{}' AS JSON), ?, ?, ?)`,
    [actor.organizationId, actor.venueId, visitId, date, `B-TEST-${sequence}`, sequence, sequence,
      status, subtotal, vat, totalVnd, totalVnd, owner.userId,
      status === 'PAID' ? owner.userId : null, status === 'PAID' ? new Date() : null],
  )
  return result.insertId
}

interface PaymentInput {
  billId: number
  method: 'CASH' | 'BANK_TRANSFER'
  status: 'PENDING' | 'CAPTURED' | 'FAILED' | 'CANCELLED'
  amountVnd: number
  tenderedVnd?: number
  userId?: number
}

async function payment({ billId, method, status, amountVnd, tenderedVnd, userId = owner.userId }: PaymentInput) {
  const captured = status === 'CAPTURED'
  await databasePool.execute(
    `INSERT INTO bill_payments (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd,
       tendered_amount_vnd, qr_provider, qr_payload, qr_payload_sha256, collected_by_user_id,
       confirmed_by_user_id, confirmed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, billId, businessDate, method, status, amountVnd,
      method === 'CASH' ? (tenderedVnd ?? amountVnd) : null,
      method === 'BANK_TRANSFER' ? 'VIETQR' : null,
      method === 'BANK_TRANSFER' ? `QR-${billId}-${status}` : null,
      method === 'BANK_TRANSFER' ? 'a'.repeat(64) : null,
      userId, captured ? userId : null, captured ? new Date() : null],
  )
}

mysqlDescribe('Admin reports and reconciliation (gam21_platform_it_test only)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    sequence = 0
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('không có dữ liệu thì mọi con số là 0 và tỷ lệ là null, không phải NaN', async () => {
    const report = await businessReport(owner, range)
    expect(report.totals).toMatchObject({
      revenueVnd: 0, paidBills: 0, averageBillVnd: null, visits: 0, guests: 0,
      tableTurns: 0, revenuePerGuestVnd: null, outstandingVnd: 0,
    })
    expect(report.byDate).toEqual([{ businessDate, source: 'APP', gap: false, ignoredAppBills: 0, revenueVnd: 0, paidBills: 0, visits: 0, guests: 0,
      guestMix: {
        local: 0, russian: 0, european: 0, asian: 0, foreignUnknown: 0, unclassified: 0,
        asianCountries: { chinese: 0, indian: 0, japanese: 0, korean: 0, other: 0, unsplit: 0 },
      } }])
  })

  it('doanh thu chỉ cộng bill PAID, không cộng bill chưa thu / đã bỏ / bản cũ', async () => {
    const visitId = await finishedVisit(4)
    await bill({ visitId, status: 'PAID', totalVnd: 500_000 })
    await bill({ visitId, status: 'PAID', totalVnd: 300_000 })
    await bill({ visitId, status: 'AWAITING_PAYMENT', totalVnd: 120_000 })
    await bill({ visitId, status: 'VOIDED', totalVnd: 999_000 })
    await bill({ visitId, status: 'SUPERSEDED', totalVnd: 777_000 })

    const { totals } = await businessReport(owner, range)
    expect(totals.revenueVnd).toBe(800_000)
    expect(totals.paidBills).toBe(2)
    expect(totals.averageBillVnd).toBe(400_000)
    expect(totals.outstandingVnd).toBe(120_000)
    expect(totals.outstandingBills).toBe(1)
  })

  it('lượt nhập sai không vào lượt ghé, khách hay lượt sử dụng bàn', async () => {
    const counted = await finishedVisit(4)
    const mistake = await createWalkIn(actor, { tableIds: [tableId], guestName: 'Nhập nhầm', partySize: 9, businessDate })
    await closeVisit(owner, { visitId: mistake.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'ENTRY_ERROR' })
    await bill({ visitId: counted, status: 'PAID', totalVnd: 400_000 })

    const { totals } = await businessReport(owner, range)
    expect(totals.visits).toBe(1)
    expect(totals.guests).toBe(4)
    expect(totals.tableTurns).toBe(1)
    expect(totals.revenuePerGuestVnd).toBe(100_000)
  })

  it('mọi ngày trong khoảng đều có một điểm, kể cả ngày không bán được gì', async () => {
    const visitId = await finishedVisit(2)
    await bill({ visitId, status: 'PAID', totalVnd: 250_000 })
    const report = await businessReport(owner, { from: businessDate, to: '2030-10-26' })
    expect(report.byDate.map((point) => point.businessDate)).toEqual(['2030-10-24', '2030-10-25', '2030-10-26'])
    expect(report.byDate[0]).toMatchObject({ revenueVnd: 250_000, paidBills: 1, visits: 1, guests: 2 })
    expect(report.byDate[1]).toMatchObject({ revenueVnd: 0, paidBills: 0, visits: 0 })
  })

  it('tỷ lệ khách tới theo nguồn lấy mẫu số là booking chưa hủy', async () => {
    const [sources] = await databasePool.execute<(ResultSetHeader & { id: number })[] & { id: number }[]>(
      'SELECT id, code FROM booking_sources WHERE organization_id = ? ORDER BY id LIMIT 1', [actor.organizationId])
    const source = (sources as unknown as { id: number; code: string }[])[0]
    expect(source).toBeDefined()
    // Ba CHECK ràng buộc trạng thái với các cột đi kèm: CHECKED_IN cần một
    // Phiên thật, còn NO_SHOW / CANCELLED cần người đóng và lý do đóng.
    const seated = await finishedVisit(2)
    for (const status of ['CHECKED_IN', 'CHECKED_IN', 'NO_SHOW', 'CANCELLED']) {
      const closed = status === 'NO_SHOW' || status === 'CANCELLED'
      await databasePool.execute(
        `INSERT INTO reservations (organization_id, venue_id, source_id, contact_name, party_size, expected_at,
           business_date, status, created_by_user_id, visit_id, checked_in_at, checked_in_by_user_id,
           closed_at, closed_by_user_id, close_reason_code)
         VALUES (?, ?, ?, 'Khách đặt', 2, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, source!.id, `${businessDate} 20:00:00`, businessDate, status, owner.userId,
          status === 'CHECKED_IN' ? seated : null,
          status === 'CHECKED_IN' ? new Date() : null,
          status === 'CHECKED_IN' ? owner.userId : null,
          closed ? new Date() : null,
          closed ? owner.userId : null,
          status === 'NO_SHOW' ? 'NO_SHOW_CONFIRMED' : status === 'CANCELLED' ? 'CUSTOMER_REQUEST' : null])
    }
    const { bySource } = await businessReport(owner, range)
    const row = bySource.find((candidate) => candidate.code === source!.code)
    // 4 booking, 1 hủy → mẫu số 3, đã tới 2.
    expect(row).toMatchObject({ booked: 4, checkedIn: 2, noShow: 1, cancelled: 1 })
    expect(row!.arrivalRate).toBeCloseTo(0.667, 3)
  })

  it('đối soát khớp khi mỗi bill đã thu có đúng một giao dịch', async () => {
    const visitId = await finishedVisit(4)
    const cash = await bill({ visitId, status: 'PAID', totalVnd: 500_000 })
    const transfer = await bill({ visitId, status: 'PAID', totalVnd: 300_000 })
    await payment({ billId: cash, method: 'CASH', status: 'CAPTURED', amountVnd: 500_000, tenderedVnd: 600_000 })
    await payment({ billId: transfer, method: 'BANK_TRANSFER', status: 'CAPTURED', amountVnd: 300_000 })

    const result = await dailyReconciliation(owner, businessDate)
    expect(result).toMatchObject({ expectedVnd: 800_000, collectedVnd: 800_000, differenceVnd: 0, paidBills: 2 })
    expect(result.byMethod).toEqual([
      { method: 'CASH', capturedCount: 1, capturedVnd: 500_000, tenderedVnd: 600_000, changeVnd: 100_000 },
      { method: 'BANK_TRANSFER', capturedCount: 1, capturedVnd: 300_000, tenderedVnd: 0, changeVnd: 0 },
    ])
    expect(result.byCashier).toHaveLength(2)
    expect(result.byCashier[0]).toMatchObject({ userId: owner.userId, capturedVnd: 500_000 })
  })

  it('bill đã thu mà thiếu giao dịch thì lệch hiện ra âm, kèm danh sách bill còn treo', async () => {
    const visitId = await finishedVisit(4)
    const paidWithoutPayment = await bill({ visitId, status: 'PAID', totalVnd: 450_000 })
    const open = await bill({ visitId, status: 'AWAITING_PAYMENT', totalVnd: 200_000 })
    await payment({ billId: open, method: 'BANK_TRANSFER', status: 'PENDING', amountVnd: 200_000 })
    expect(paidWithoutPayment).toBeGreaterThan(0)

    const result = await dailyReconciliation(owner, businessDate)
    expect(result).toMatchObject({
      expectedVnd: 450_000, collectedVnd: 0, differenceVnd: -450_000,
      pendingCount: 1, pendingVnd: 200_000, outstandingVnd: 200_000,
    })
    expect(result.openBills).toHaveLength(1)
    expect(result.openBills[0]).toMatchObject({ billId: open, totalVnd: 200_000, visitId })
  })

  it('giao dịch hỏng và bill bỏ được đếm riêng, không trộn vào tiền đã thu', async () => {
    const visitId = await finishedVisit(4)
    const paid = await bill({ visitId, status: 'PAID', totalVnd: 100_000 })
    await bill({ visitId, status: 'VOIDED', totalVnd: 888_000 })
    await payment({ billId: paid, method: 'CASH', status: 'CAPTURED', amountVnd: 100_000 })
    await payment({ billId: paid, method: 'BANK_TRANSFER', status: 'FAILED', amountVnd: 100_000 })
    await payment({ billId: paid, method: 'CASH', status: 'CANCELLED', amountVnd: 100_000 })

    const result = await dailyReconciliation(owner, businessDate)
    expect(result).toMatchObject({
      collectedVnd: 100_000, differenceVnd: 0, failedCount: 1, cancelledCount: 1,
      voidedBills: 1, voidedVnd: 888_000,
    })
  })

  it('HTTP đòi report.read và từ chối khoảng ngày sai', async () => {
    const session = await login('integration_owner')
    await session.agent.get(`/api/v1/reports/business?from=${businessDate}&to=${businessDate}`).expect(200)
    await session.agent.get(`/api/v1/reports/reconciliation?date=${businessDate}`).expect(200)
    await session.agent.get('/api/v1/reports/business?from=2030-02-30&to=2030-03-01').expect(422)
    await session.agent.get(`/api/v1/reports/business?from=2030-10-26&to=${businessDate}`).expect(422)
    await session.agent.get('/api/v1/reports/business?from=2026-01-01&to=2030-01-01').expect(422)
    await session.agent.get('/api/v1/reports/reconciliation').expect(422)

    const reception = await login('integration_reception')
    await reception.agent.get(`/api/v1/reports/reconciliation?date=${businessDate}`).expect(403)
  })
})
