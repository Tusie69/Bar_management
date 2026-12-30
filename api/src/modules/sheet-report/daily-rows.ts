/**
 * Số liệu từng ngày kinh doanh cho báo cáo Google Sheet. Chỉ đọc, chỉ ra số tổng: không tên khách, không SĐT.
 *
 * Doanh thu, số bill và số khách dùng đúng luật đếm của `businessReport` (bill `PAID`, bỏ lượt `ENTRY_ERROR`), nên
 * sheet và trang Báo cáo phải luôn ra cùng số. Quy tắc từng cột: docs/superpowers/specs/2026-12-25-bao-cao-google-sheet-design.md
 */
import type { RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../../database/pool.js'
import { netBillSql, netCapturedSql } from '../bills/refund-sql.js'
import { SHAREHOLDER_SOURCE_CODE, STAFF_SOURCE_CODE } from '../referrers/referrer-model.js'
import type { VenueScope } from '../venues/venue-config.js'
import { readVenueFeatures } from '../venues/venue-features.js'
import { guestMixFromRow, guestMixSelect, type GuestMixRow } from '../visits/guest-mix.js'

/** `null` là không có dữ liệu: ô để trống trên sheet, không phải số 0. */
export interface DailyRow {
  businessDate: string
  revenue: number | null
  bills: number | null
  marketingBills: number | null
  marketingRevenue: number | null
  shareholderBills: number | null
  shareholderRevenue: number | null
  staffBills: number | null
  staffRevenue: number | null
  guests: number | null
  bookingGuests: number | null
  walkInGuests: number | null
  shareholderGuests: number | null
  staffGuests: number | null
  earlyGuests: number | null
  lateGuests: number | null
  /** Khách của lượt có booking được Lễ tân chọn O / N. Walk-in không có O / N nên không nằm trong hai số này. */
  returningGuests: number | null
  newGuests: number | null
  localGuests: number | null
  foreignGuests: number | null
  asianGuests: number | null
  europeanGuests: number | null
  russianGuests: number | null
  foreignRevenue: number | null
  /** Cảnh báo cho người đọc; chuỗi rỗng là không có gì bất thường. */
  check: string
}

interface VisitFacts extends RowDataPacket, GuestMixRow {
  business_date: Date | string
  guest_count: number | string
  origin: string
  started_at: Date | string
  source_code: string | null
  classification: string | null
}

interface BillFacts extends RowDataPacket, GuestMixRow {
  business_date: Date | string
  status: 'PAID' | 'AWAITING_PAYMENT'
  total_vnd: number | string
  captured_vnd: number | string | null
  source_code: string | null
}

const DEFAULT_SPLIT = '21:30'

function dateOnly(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

function money(value: number | string): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('Không đọc được số tiền của bill.')
  return parsed
}

function groupByDate<T extends { business_date: Date | string }>(rows: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const date = dateOnly(row.business_date)
    const group = groups.get(date)
    if (group) group.push(row)
    else groups.set(date, [row])
  }
  return groups
}

export function datesBetween(from: string, to: string): string[] {
  const dates: string[] = []
  for (let day = Date.parse(`${from}T00:00:00Z`); day <= Date.parse(`${to}T00:00:00Z`); day += 86_400_000) {
    dates.push(new Date(day).toISOString().slice(0, 10))
  }
  return dates
}

/** Thời điểm chia khách sớm / muộn. Mốc sau nửa đêm ("00:30") thuộc ngày dương lịch kế tiếp. */
export function splitInstant(businessDate: string, split: string): number {
  const instant = Date.parse(`${businessDate}T${split}:00+07:00`)
  return split < '12:00' ? instant + 86_400_000 : instant
}

/** Nguồn của booking tạo sớm nhất: một lượt có thể gắn nhiều booking, JOIN thẳng sẽ đếm lượt đó nhiều lần. */
const sourceOfVisit = `(SELECT bs.code FROM reservations AS r
  JOIN booking_sources AS bs ON bs.organization_id = r.organization_id AND bs.id = r.source_id
  WHERE r.venue_id = v.venue_id AND r.visit_id = v.id ORDER BY r.created_at, r.id LIMIT 1)`
/** O / N Lễ tân chọn trên đúng booking đó. */
const classificationOfVisit = `(SELECT r.customer_classification FROM reservations AS r
  WHERE r.venue_id = v.venue_id AND r.visit_id = v.id ORDER BY r.created_at, r.id LIMIT 1)`

async function readSplit(scope: VenueScope): Promise<string> {
  const [rows] = await databasePool.execute<(RowDataPacket & { value: unknown })[]>(
    "SELECT value FROM venue_settings WHERE organization_id = ? AND venue_id = ? AND `key` = 'guest_count_split'",
    [scope.organizationId, scope.venueId],
  )
  // Cột JSON: tuỳ driver, chuỗi về có hoặc không có ngoặc kép.
  const raw = rows[0]?.value
  const split = typeof raw === 'string' ? raw.replace(/^"|"$/g, '') : ''
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(split) ? split : DEFAULT_SPLIT
}

function buildDay(
  businessDate: string, visits: VisitFacts[], bills: BillFacts[], split: string, guestMixEnabled: boolean,
): DailyRow {
  const row: DailyRow = {
    businessDate, revenue: null, bills: null, marketingBills: null, marketingRevenue: null, shareholderBills: null,
    shareholderRevenue: null, staffBills: null, staffRevenue: null, guests: null, bookingGuests: null,
    walkInGuests: null, shareholderGuests: null, staffGuests: null, earlyGuests: null, lateGuests: null,
    returningGuests: null, newGuests: null, localGuests: null, foreignGuests: null, asianGuests: null,
    europeanGuests: null, russianGuests: null, foreignRevenue: null, check: '',
  }
  const checks: string[] = []

  if (visits.length) {
    const count = {
      guests: 0, booking: 0, walkIn: 0, shareholder: 0, staff: 0, early: 0, late: 0, returning: 0, fresh: 0,
      local: 0, asian: 0, european: 0, russian: 0, foreignUnknown: 0,
    }
    const boundary = splitInstant(businessDate, split)
    for (const visit of visits) {
      const guests = Number(visit.guest_count)
      count.guests += guests
      if (visit.source_code === SHAREHOLDER_SOURCE_CODE) count.shareholder += guests
      else if (visit.source_code === STAFF_SOURCE_CODE) count.staff += guests
      else if (visit.origin === 'RESERVATION') count.booking += guests
      else count.walkIn += guests

      const startedAt = visit.started_at instanceof Date
        ? visit.started_at.getTime() : Date.parse(`${visit.started_at.replace(' ', 'T')}Z`)
      if (startedAt < boundary) count.early += guests
      else count.late += guests

      if (visit.classification === 'RETURNING') count.returning += guests
      else if (visit.classification === 'NEW') count.fresh += guests

      const mix = guestMixFromRow(visit)
      if (mix) {
        count.local += mix.local
        count.asian += mix.asian
        count.european += mix.european
        count.russian += mix.russian
        count.foreignUnknown += mix.foreignUnknown
      }
    }
    row.guests = count.guests
    row.bookingGuests = count.booking
    row.walkInGuests = count.walkIn
    row.shareholderGuests = count.shareholder
    row.staffGuests = count.staff
    row.earlyGuests = count.early
    row.lateGuests = count.late
    if (count.returning + count.fresh > 0) {
      row.returningGuests = count.returning
      row.newGuests = count.fresh
    }
    const foreign = count.asian + count.european + count.russian + count.foreignUnknown
    const classified = count.local + foreign
    if (classified > 0) {
      row.localGuests = count.local
      row.foreignGuests = foreign
      row.asianGuests = count.asian
      row.europeanGuests = count.european
      row.russianGuests = count.russian
    }
    // Á + Âu + Nga phải bằng Khách NNN; phần Lễ tân nhập "Chưa rõ" là chỗ duy nhất làm lệch nên phải nói ra.
    if (count.foreignUnknown > 0) checks.push(`${count.foreignUnknown} khách NNN chưa rõ Âu/Nga/Á`)
    if (guestMixEnabled && classified < count.guests) checks.push(`${count.guests - classified} khách chưa phân loại`)
  }

  const paid = bills.filter((bill) => bill.status === 'PAID')
  if (paid.length) {
    const sum = { bills: 0, revenue: 0, shareholderBills: 0, shareholder: 0, staffBills: 0, staff: 0, foreign: 0 }
    let classifiedBills = 0
    let mismatched = 0
    for (const bill of paid) {
      const total = money(bill.total_vnd)
      sum.bills += 1
      sum.revenue += total
      if (bill.source_code === SHAREHOLDER_SOURCE_CODE) {
        sum.shareholderBills += 1
        sum.shareholder += total
      } else if (bill.source_code === STAFF_SOURCE_CODE) {
        sum.staffBills += 1
        sum.staff += total
      }
      if (money(bill.captured_vnd ?? 0) !== total) mismatched += 1
      const mix = guestMixFromRow(bill)
      if (mix) {
        classifiedBills += 1
        const foreign = mix.russian + mix.european + mix.asian + mix.foreignUnknown
        if (foreign > 0) sum.foreign += total * (foreign / (mix.local + foreign))
      }
    }
    row.revenue = sum.revenue
    row.bills = sum.bills
    row.shareholderBills = sum.shareholderBills
    row.shareholderRevenue = sum.shareholder
    row.staffBills = sum.staffBills
    row.staffRevenue = sum.staff
    row.marketingBills = sum.bills - sum.shareholderBills - sum.staffBills
    row.marketingRevenue = sum.revenue - sum.shareholder - sum.staff
    if (classifiedBills > 0) row.foreignRevenue = Math.round(sum.foreign)
    if (mismatched) checks.push(`${mismatched} bill lệch tiền thu`)
  } else if (visits.length) {
    checks.push('Chưa có bill trên app')
  }

  const open = bills.filter((bill) => bill.status === 'AWAITING_PAYMENT')
  if (open.length) {
    const amount = open.reduce((total, bill) => total + money(bill.total_vnd), 0)
    checks.push(`${open.length} bill chưa thu (${amount.toLocaleString('vi-VN')}đ)`)
  }
  row.check = checks.join('; ')
  return row
}

/** Mỗi ngày trong khoảng đúng một dòng. Ngày trước `startDate` để trống dù app có dữ liệu chạy thử. */
export async function loadDailyRows(
  scope: VenueScope, from: string, to: string, startDate?: string,
): Promise<DailyRow[]> {
  const params = [scope.organizationId, scope.venueId, from, to]
  const mix = guestMixSelect((column) => `v.${column}`)
  const [visits] = await databasePool.execute<VisitFacts[]>(
    `SELECT v.business_date, v.guest_count, v.origin, v.started_at, ${mix}, ${sourceOfVisit} AS source_code,
       ${classificationOfVisit} AS classification
     FROM visits AS v
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date BETWEEN ? AND ?
       AND (v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR')`,
    params,
  )
  const [bills] = await databasePool.execute<BillFacts[]>(
    `SELECT b.business_date, b.status, ${netBillSql('b')} AS total_vnd, ${mix}, ${sourceOfVisit} AS source_code,
       (SELECT SUM(${netCapturedSql('p')}) FROM bill_payments AS p
        WHERE p.venue_id = b.venue_id AND p.bill_id = b.id AND p.status = 'CAPTURED') AS captured_vnd
     FROM bills AS b
     JOIN visits AS v ON v.venue_id = b.venue_id AND v.id = b.visit_id
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date BETWEEN ? AND ?
       AND b.status IN ('PAID', 'AWAITING_PAYMENT')`,
    params,
  )
  const split = await readSplit(scope)
  const { guestMix } = await readVenueFeatures(scope)
  const visitsByDate = groupByDate(visits)
  const billsByDate = groupByDate(bills)
  return datesBetween(from, to).map((date) => {
    const visible = !startDate || date >= startDate
    return buildDay(
      date, visible ? visitsByDate.get(date) ?? [] : [], visible ? billsByDate.get(date) ?? [] : [], split, guestMix,
    )
  })
}

/** Ngày kinh doanh sớm nhất có lượt khách ở các quán; `null` khi chưa có gì. */
export async function firstBusinessDate(scopes: readonly VenueScope[]): Promise<string | null> {
  let first: string | null = null
  for (const scope of scopes) {
    const [rows] = await databasePool.execute<(RowDataPacket & { first_date: Date | string | null })[]>(
      'SELECT MIN(business_date) AS first_date FROM visits WHERE organization_id = ? AND venue_id = ?',
      [scope.organizationId, scope.venueId],
    )
    const value = rows[0]?.first_date
    if (value && (first === null || dateOnly(value) < first)) first = dateOnly(value)
  }
  return first
}
