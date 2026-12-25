/** Số từng ngày của báo cáo Google Sheet trên MySQL thật, đối chiếu với `businessReport` của trang Admin. */
import type { ResultSetHeader } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { businessReport } from '../src/modules/reports/report.repository.js'
import { firstBusinessDate, loadDailyRows, type DailyRow } from '../src/modules/sheet-report/daily-rows.js'
import { actor, businessDate, clearFixture, initializeFixture, otherVenueId, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test' ? describe : describe.skip
const userId = 9802
const nextDate = '2030-10-25'
let sequence = 0

interface VisitInput {
  guests: number
  origin?: 'RESERVATION' | 'WALK_IN' | 'WAITLIST'
  sources?: string[]
  /** O / N của các booking trong `sources`. */
  classification?: 'RETURNING' | 'NEW' | 'UNCLASSIFIED'
  /** Giờ UTC; 14:30 là 21:30 giờ Việt Nam. */
  startedAt?: string
  /** [Việt, Nga, Âu, Á, chưa rõ]. */
  mix?: [number, number, number, number, number]
  error?: boolean
  venueId?: number
}

async function visit({
  guests, origin = 'WALK_IN', sources = [], classification = 'UNCLASSIFIED', startedAt = `${businessDate} 13:00:00`, mix, error = false, venueId = actor.venueId,
}: VisitInput): Promise<number> {
  const [created] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO visits (organization_id, venue_id, origin, guest_count, started_at, business_date, created_by_user_id,
       guests_local, guests_russian, guests_european, guests_asian, guests_foreign_unknown,
       ended_at, ended_by_user_id, end_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, venueId, origin, guests, startedAt, businessDate, userId,
      ...(mix ?? [null, null, null, null, null]),
      error ? startedAt : null, error ? userId : null, error ? 'ENTRY_ERROR' : null],
  )
  for (const [index, code] of sources.entries()) {
    await databasePool.execute(
      `INSERT INTO reservations (organization_id, venue_id, source_id, contact_name, party_size, expected_at,
         business_date, status, created_by_user_id, visit_id, checked_in_at, checked_in_by_user_id, created_at,
         customer_classification, guest_type)
       SELECT ?, ?, id, 'Khách đặt', ?, ?, ?, 'CHECKED_IN', ?, ?, ?, ?, ?, ?, ?
       FROM booking_sources WHERE organization_id = ? AND code = ?`,
      [actor.organizationId, venueId, guests, startedAt, businessDate, userId, created.insertId, startedAt, userId,
        `${businessDate} 10:0${index}:00`, classification,
        { RETURNING: 'REGULAR', NEW: 'NEW', UNCLASSIFIED: null }[classification], actor.organizationId, code],
    )
  }
  return created.insertId
}

async function bill(visitId: number, status: 'AWAITING_PAYMENT' | 'PAID' | 'VOIDED' | 'SUPERSEDED', total: number, captured = total) {
  sequence += 1
  const [created] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO bills (organization_id, venue_id, visit_id, business_date, bill_code, daily_seq, revision,
       status, vat_rate_basis_points, subtotal_vnd, vat_vnd, pre_round_total_vnd, rounding_adjustment_vnd,
       total_vnd, line_count, item_count, pricing_policy_snapshot, closed_by_user_id, paid_by_user_id, paid_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 0, ?, 1, 1, CAST('{}' AS JSON), ?, ?, ?)`,
    [actor.organizationId, actor.venueId, visitId, businessDate, `B-SHEET-${sequence}`, sequence, sequence, status,
      total, total, total, userId, status === 'PAID' ? userId : null, status === 'PAID' ? new Date() : null],
  )
  if (status !== 'PAID' || captured === 0) return
  await databasePool.execute(
    `INSERT INTO bill_payments (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd,
       tendered_amount_vnd, collected_by_user_id, confirmed_by_user_id, confirmed_at)
     VALUES (?, ?, ?, ?, 'CASH', 'CAPTURED', ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, created.insertId, businessDate, captured, captured, userId, userId, new Date()],
  )
}

async function setting(key: string, value: unknown) {
  await databasePool.execute(
    `INSERT INTO venue_settings (organization_id, venue_id, \`key\`, value)
     VALUES (?, ?, ?, CAST(? AS JSON))`,
    [actor.organizationId, actor.venueId, key, JSON.stringify(value)],
  )
}

async function today(startDate?: string): Promise<DailyRow> {
  const [row] = await loadDailyRows(actor, businessDate, businessDate, startDate)
  if (!row) throw new Error('Thiếu dòng của ngày')
  return row
}

mysqlDescribe('Báo cáo Google Sheet (gam21_platform_it_test only)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    sequence = 0
    await databasePool.execute(
      "INSERT INTO booking_sources (organization_id, code, name) VALUES (?, 'SHAREHOLDER', 'Cổ đông'), (?, 'STAFF', 'Nhân viên')",
      [actor.organizationId, actor.organizationId])
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('chia bill và khách theo nguồn; tổng bằng trang Báo cáo Admin', async () => {
    const hotline = await visit({ guests: 4, origin: 'RESERVATION', sources: ['HOTLINE'] })
    const shareholder = await visit({ guests: 6, origin: 'RESERVATION', sources: ['SHAREHOLDER'] })
    const staff = await visit({ guests: 2, origin: 'RESERVATION', sources: ['STAFF'] })
    const walkIn = await visit({ guests: 3 })
    await visit({ guests: 1, origin: 'WAITLIST' })
    await visit({ guests: 50, error: true })
    await bill(hotline, 'PAID', 400_000)
    await bill(hotline, 'PAID', 100_000)
    await bill(shareholder, 'PAID', 900_000)
    await bill(staff, 'PAID', 200_000)
    await bill(walkIn, 'PAID', 300_000)
    await bill(walkIn, 'VOIDED', 999_000)
    await bill(walkIn, 'SUPERSEDED', 888_000)

    const row = await today()
    expect(row).toMatchObject({
      revenue: 1_900_000, bills: 5, marketingBills: 3, marketingRevenue: 800_000,
      shareholderBills: 1, shareholderRevenue: 900_000, staffBills: 1, staffRevenue: 200_000,
      guests: 16, bookingGuests: 4, shareholderGuests: 6, staffGuests: 2, walkInGuests: 4, check: '',
    })
    const { totals } = await businessReport(
      { ...actor, userId, membershipId: userId, portal: 'admin' as const }, { from: businessDate, to: businessDate })
    expect([row.revenue, row.bills, row.guests]).toEqual([totals.revenueVnd, totals.paidBills, totals.guests])
  })

  it('lượt gắn hai booking không bị đếm đôi và lấy nguồn của booking tạo trước', async () => {
    const id = await visit({ guests: 5, origin: 'RESERVATION', sources: ['SHAREHOLDER', 'HOTLINE'] })
    await bill(id, 'PAID', 500_000)
    expect(await today()).toMatchObject({ guests: 5, shareholderGuests: 5, bookingGuests: 0, bills: 1, shareholderRevenue: 500_000 })
  })

  it('khách sớm/muộn theo mốc của quán, đúng mốc là muộn, sau nửa đêm vẫn thuộc ngày kinh doanh', async () => {
    await visit({ guests: 1, startedAt: `${businessDate} 14:29:59` })
    await visit({ guests: 2, startedAt: `${businessDate} 14:30:00` })
    await visit({ guests: 4, startedAt: `${businessDate} 19:00:00` })
    expect(await today()).toMatchObject({ earlyGuests: 1, lateGuests: 6 })
    await setting('guest_count_split', '22:30')
    expect(await today()).toMatchObject({ earlyGuests: 3, lateGuests: 4 })
  })

  it('doanh thu khách nước ngoài chia theo đầu người, làm tròn một lần cho cả ngày', async () => {
    await setting('features', { guestMix: true })
    const mixed = await visit({ guests: 3, mix: [2, 1, 0, 0, 0] })
    const foreign = await visit({ guests: 2, mix: [0, 0, 1, 0, 1] })
    await visit({ guests: 7 })
    await bill(mixed, 'PAID', 100_000)
    await bill(mixed, 'PAID', 100_000)
    await bill(foreign, 'PAID', 50_000)
    expect(await today()).toMatchObject({
      localGuests: 2, foreignGuests: 3, foreignRevenue: 116_667,
      check: '1 khách nước ngoài chưa rõ Á/Âu/Nga; 7 khách chưa phân loại',
    })
  })

  it('khách quen / khách lạ đếm người theo O / N của booking đã tới; walk-in và booking không chọn thì không tính', async () => {
    await visit({ guests: 4, origin: 'RESERVATION', sources: ['HOTLINE'], classification: 'RETURNING' })
    await visit({ guests: 3, origin: 'RESERVATION', sources: ['HOTLINE', 'HOTLINE'], classification: 'NEW' })
    await visit({ guests: 2, origin: 'RESERVATION', sources: ['HOTLINE'] })
    await visit({ guests: 5 })
    await visit({ guests: 9, origin: 'RESERVATION', sources: ['HOTLINE'], classification: 'NEW', error: true })
    expect(await today()).toMatchObject({ guests: 14, returningGuests: 4, newGuests: 3 })
  })

  it('chưa booking nào chọn O / N thì hai cột để trống', async () => {
    await visit({ guests: 5 })
    expect(await today()).toMatchObject({ returningGuests: null, newGuests: null })
  })

  it('Á, Âu, Nga cộng lại bằng Foreigner; khách nhập "Chưa rõ" thì có cảnh báo', async () => {
    await visit({ guests: 10, mix: [4, 1, 2, 3, 0] })
    expect(await today()).toMatchObject({ foreignGuests: 6, russianGuests: 1, europeanGuests: 2, asianGuests: 3 })
    expect((await today()).check).not.toContain('chưa rõ')
    await visit({ guests: 2, mix: [0, 0, 0, 0, 2] })
    const row = await today()
    expect(row).toMatchObject({ foreignGuests: 8, russianGuests: 1, europeanGuests: 2, asianGuests: 3 })
    expect(row.check).toContain('2 khách nước ngoài chưa rõ Á/Âu/Nga')
  })

  it('quán tắt đếm theo nhóm: ba cột nhóm khách để trống, không cảnh báo', async () => {
    const id = await visit({ guests: 4 })
    await bill(id, 'PAID', 100_000)
    expect(await today()).toMatchObject({ localGuests: null, foreignGuests: null, foreignRevenue: null, check: '' })
  })

  it('không có dữ liệu là trống; có khách mà chưa có bill thì tiền trống và có cảnh báo', async () => {
    await visit({ guests: 4 })
    const rows = await loadDailyRows(actor, businessDate, nextDate)
    expect(rows.map((row) => [row.businessDate, row.guests, row.revenue, row.bills, row.check])).toEqual([
      [businessDate, 4, null, null, 'Chưa có bill trên app'], [nextDate, null, null, null, ''],
    ])
  })

  it('cảnh báo bill chưa thu và bill lệch tiền', async () => {
    const id = await visit({ guests: 4 })
    await bill(id, 'PAID', 500_000, 400_000)
    await bill(id, 'AWAITING_PAYMENT', 1_200_000)
    expect(await today()).toMatchObject({
      revenue: 500_000, bills: 1, check: '1 bill lệch tiền thu; 1 bill chưa thu (1.200.000đ)',
    })
  })

  it('trước ngày bắt đầu thì để trống; không lấy số của quán khác', async () => {
    await visit({ guests: 9, venueId: otherVenueId })
    expect((await today()).guests).toBeNull()
    await visit({ guests: 4 })
    expect((await today(nextDate)).guests).toBeNull()
    expect((await today(businessDate)).guests).toBe(4)
    expect(await firstBusinessDate([actor])).toBe(businessDate)
  })
})
