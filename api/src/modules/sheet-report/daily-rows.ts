/**
 * Số liệu từng ngày kinh doanh cho báo cáo Google Sheet. Chỉ đọc, chỉ ra số tổng: không tên khách, không SĐT.
 *
 * Doanh thu, số bill và số khách dùng đúng luật đếm của `businessReport` (bill `PAID`, bỏ lượt `ENTRY_ERROR`), nên
 * sheet và trang Báo cáo phải luôn ra cùng số. Quán còn bán trên iPOS thì tiền của đêm lấy theo `ipos/night-source.ts`,
 * còn khách vẫn từ app. Quy tắc từng cột: docs/superpowers/specs/2026-12-25-bao-cao-google-sheet-design.md
 */
import type { RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../../database/pool.js'
import { netBillSql, netCapturedSql } from '../bills/refund-sql.js'
import { readIposConfig } from '../ipos/ipos-config.js'
import { loadNightSources } from '../ipos/night-source.js'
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

/** `bills` là `null` khi tiền của đêm này không lấy từ app: chỉ dựng phần khách. */
function buildDay(
  businessDate: string, visits: VisitFacts[], bills: BillFacts[] | null, split: string, guestMixEnabled: boolean,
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

  if (!bills) {
    row.check = checks.join('; ')
    return row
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

interface AppFacts {
  /** Dòng của một ngày; `withMoney` là `false` thì bỏ phần tiền và bill. */
  row(date: string, withMoney: boolean): DailyRow
  paidBills(date: string): number
}

/** Ngày trước `startDate` coi như trống dù app có dữ liệu chạy thử. */
async function loadAppFacts(scope: VenueScope, from: string, to: string, startDate?: string): Promise<AppFacts> {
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
  const visible = <T>(groups: Map<string, T[]>, date: string): T[] => (!startDate || date >= startDate ? groups.get(date) ?? [] : [])
  return {
    row: (date, withMoney) => buildDay(date, visible(visitsByDate, date), withMoney ? visible(billsByDate, date) : null, split, guestMix),
    paidBills: (date) => visible(billsByDate, date).filter((bill) => bill.status === 'PAID').length,
  }
}

/** Chỉ số của app, mỗi ngày trong khoảng đúng một dòng. Tin Zalo dùng hàm này: lúc hết ca chưa thể có file iPOS của đêm. */
export async function loadAppDailyRows(scope: VenueScope, from: string, to: string, startDate?: string): Promise<DailyRow[]> {
  const facts = await loadAppFacts(scope, from, to, startDate)
  return datesBetween(from, to).map((date) => facts.row(date, true))
}

/**
 * Như trên, nhưng đêm còn bán trên iPOS lấy tiền của iPOS. iPOS không chia bill theo MKT, CĐT, NV hay khách nước ngoài nên các
 * cột đó để trống. `today` là ngày kinh doanh đang chạy; `startDate` không chặn số iPOS vì đó là số bán thật.
 */
export async function loadDailyRows(
  scope: VenueScope, from: string, to: string, today: string, startDate?: string,
): Promise<DailyRow[]> {
  const [facts, sources] = await Promise.all([
    loadAppFacts(scope, from, to, startDate), loadNightSources(scope, { from, to }, today),
  ])
  return datesBetween(from, to).map((date) => {
    const source = sources.of(date)
    if (source === 'APP') return facts.row(date, true)
    const row = facts.row(date, false)
    const checks: string[] = []
    const night = sources.money(date)
    // File phủ cả đêm quán nghỉ: để trống như app, không ghi 0.
    if (night?.bills) {
      row.revenue = night.totalVnd
      row.bills = night.bills
      checks.push('Số iPOS')
    } else if (sources.isGap(date)) checks.push('Chưa có file iPOS')
    const ignored = facts.paidBills(date)
    if (ignored) checks.push(`App có ${ignored} bill, chưa tính`)
    row.check = [...checks, row.check].filter(Boolean).join('; ')
    return row
  })
}

const TOUCHED_WITHIN_MS = 2 * 86_400_000

/**
 * Tháng ("YYYY-MM") có số iPOS vừa đổi trong hai ngày qua, để lần chạy thường ghi lại cả tháng cũ: file vừa nhập hoặc vừa gỡ, và
 * mọi tháng từ đêm iPOS đầu tiên khi vừa đổi ngày chuyển sang app.
 */
export async function touchedMonths(scopes: readonly VenueScope[], now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - TOUCHED_WITHIN_MS)
  const currentMonth = new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 7)
  const months = new Set<string>()
  const add = (from: string, to: string) => {
    for (const date of datesBetween(from, to)) if (date.slice(0, 7) <= currentMonth) months.add(date.slice(0, 7))
  }
  for (const scope of scopes) {
    const [imports] = await databasePool.query<(RowDataPacket & { period_from: Date; period_to: Date })[]>(
      `SELECT period_from, period_to FROM ipos_imports
        WHERE organization_id = ? AND venue_id = ? AND (imported_at >= ? OR undone_at >= ?)`,
      [scope.organizationId, scope.venueId, since, since],
    )
    for (const item of imports) add(dateOnly(item.period_from), dateOnly(item.period_to))
    const changedAt = (await readIposConfig(scope))?.appFromChangedAt
    if (!changedAt || Date.parse(changedAt) < since.getTime()) continue
    const first = await firstIposNight(scope)
    if (first) add(first, `${currentMonth}-01`)
  }
  return [...months].sort()
}

async function firstIposNight(scope: VenueScope): Promise<string | null> {
  const [[row]] = await databasePool.query<(RowDataPacket & { night: Date | null })[]>(
    'SELECT MIN(night) AS night FROM ipos_bills WHERE organization_id = ? AND venue_id = ? AND removed_at IS NULL',
    [scope.organizationId, scope.venueId],
  )
  return row?.night ? dateOnly(row.night) : null
}

/** Ngày kinh doanh sớm nhất có lượt khách hoặc bill iPOS ở các quán; `null` khi chưa có gì. */
export async function firstBusinessDate(scopes: readonly VenueScope[]): Promise<string | null> {
  let first: string | null = null
  for (const scope of scopes) {
    const [rows] = await databasePool.execute<(RowDataPacket & { first_date: Date | string | null })[]>(
      'SELECT MIN(business_date) AS first_date FROM visits WHERE organization_id = ? AND venue_id = ?',
      [scope.organizationId, scope.venueId],
    )
    const visited = rows[0]?.first_date
    for (const date of [visited ? dateOnly(visited) : null, await firstIposNight(scope)]) {
      if (date && (first === null || date < first)) first = date
    }
  }
  return first
}
