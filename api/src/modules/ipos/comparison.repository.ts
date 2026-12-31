/**
 * Mã 406 — đối chiếu bill iPOS đã nhập với bill trong app, theo từng đêm của quán. Chỉ đọc và tính lúc xem, nên bill app sửa sau thì
 * kết quả tự đúng theo.
 *
 * Đêm của iPOS tính 15:00 đến 14:59; đêm của app là ngày kinh doanh ghi trên bill. Bàn vào lúc 23:00 và trả lúc 05:30 thuộc cùng một
 * đêm ở cả hai bên.
 */
import type { RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { accountingBills, type DateRange } from '../accounting/accounting.repository.js'
import { tableKey, type IposConfig } from './ipos-config.js'
import { missingItemsSql } from './item-lines.js'
import { requireIposConfig } from './ipos-import.repository.js'
import { matchNight, nightStatus, type NightMatch, type NightStatus, type Side } from './match.js'

export interface Money {
  bills: number; goodsVnd: number; discountVnd: number; feeVnd: number; vatVnd: number; roundingVnd: number; totalVnd: number
  /** Tổng tiền theo hình thức trả. */
  methods: Record<string, number>
}
export interface NightSummary {
  night: string
  status: NightStatus
  /** Trống khi chưa có file phủ đêm này. Bill 0 đồng không nằm trong các số này. */
  ipos: Money | null
  /** Trống khi app chưa có bill đã thu nào. */
  app: Money | null
  /** Tiền món của app trừ iPOS. */
  differenceVnd: number | null
  unpaidAppBills: number
  zeroIposBills: number
  /** Bill iPOS có tiền món nhưng chưa tải file món. */
  billsWithoutItems: number
}
export interface BillView {
  id: string; code: string; table: string; closedAt: string; goodsVnd: number; totalVnd: number; method: string | null
  /** Có từ hai bill ngang nhau ở bên kia nên không ghép. */
  ambiguous: boolean
}
export interface NightDetail extends NightSummary {
  iposOnly: BillView[]
  appOnly: BillView[]
  amountDiff: { ipos: BillView; app: BillView }[]
  matched: { ipos: BillView; app: BillView; otherTable: boolean; methodDiffers: boolean }[]
  zero: { ipos: BillView[]; app: BillView[] }
}

/** Một bill của một trong hai bên: phần để ghép, và phần để hiện và cộng. */
interface Entry extends Side {
  night: string; code: string; table: string
  discountVnd: number; feeVnd: number; vatVnd: number; roundingVnd: number
  missingItems?: boolean
}
interface NightEntries { ipos: Entry[]; app: Entry[]; unpaid: number; covered: boolean }

const dateOnly = (value: Date) => value.toISOString().slice(0, 10)

async function iposEntries(actor: AuthenticatedActor, config: IposConfig, range: DateRange): Promise<Entry[]> {
  const [rows] = await databasePool.query<(RowDataPacket & {
    code: string; night: Date; closed_at: Date; table_name: string; method: string
    gross_vnd: string; discount_vnd: string; service_fee_vnd: string; tax_vnd: string; total_vnd: string; missing_items: number
  })[]>(
    `SELECT b.code, b.night, b.closed_at, b.table_name, b.method, b.gross_vnd, b.discount_vnd, b.service_fee_vnd, b.tax_vnd, b.total_vnd,
            ${missingItemsSql('b')} AS missing_items
       FROM ipos_bills AS b WHERE b.organization_id = ? AND b.venue_id = ? AND b.night BETWEEN ? AND ? AND b.removed_at IS NULL
      ORDER BY b.closed_at, b.code`, [actor.organizationId, actor.venueId, range.from, range.to])
  return rows.map((row) => {
    const key = tableKey(row.table_name, config)
    return {
      id: `ipos:${row.code}`, night: dateOnly(row.night), code: row.code, table: row.table_name, tables: key === null ? [] : [key],
      closedAt: row.closed_at, method: row.method, goodsVnd: Number(row.gross_vnd), discountVnd: Number(row.discount_vnd),
      feeVnd: Number(row.service_fee_vnd), vatVnd: Number(row.tax_vnd), roundingVnd: 0, totalVnd: Number(row.total_vnd),
      missingItems: Number(row.missing_items) === 1,
    }
  })
}

async function entriesByNight(actor: AuthenticatedActor, range: DateRange): Promise<Map<string, NightEntries>> {
  const config = await requireIposConfig(actor)
  const [ipos, { bills }, [imports]] = await Promise.all([
    iposEntries(actor, config, range),
    // Dùng chung với thẻ Bill của khu Kế toán: số đã trừ phần hoàn món.
    accountingBills(actor, range),
    databasePool.query<(RowDataPacket & { period_from: Date; period_to: Date })[]>(
      `SELECT period_from, period_to FROM ipos_imports
        WHERE organization_id = ? AND venue_id = ? AND undone_at IS NULL AND period_from <= ? AND period_to >= ?`,
      [actor.organizationId, actor.venueId, range.to, range.from]),
  ])
  const nights = new Map<string, NightEntries>()
  const entriesOf = (night: string): NightEntries => {
    const found = nights.get(night)
    if (found) return found
    const covered = imports.some((item) => dateOnly(item.period_from) <= night && night <= dateOnly(item.period_to))
    const created = { ipos: [], app: [], unpaid: 0, covered }
    nights.set(night, created)
    return created
  }
  for (const entry of ipos) entriesOf(entry.night).ipos.push(entry)
  for (const bill of bills) {
    if (bill.status === 'AWAITING_PAYMENT') entriesOf(bill.businessDate).unpaid += 1
    if (bill.status !== 'PAID' || bill.paidAt === null) continue
    entriesOf(bill.businessDate).app.push({
      id: `app:${bill.billId}`, night: bill.businessDate, code: bill.billCode, table: bill.tables,
      tables: bill.tables.split(', ').map((code) => tableKey(code, config)).filter((key) => key !== null),
      closedAt: new Date(bill.paidAt), method: bill.method, goodsVnd: bill.subtotalVnd, discountVnd: 0, feeVnd: 0, vatVnd: bill.vatVnd,
      roundingVnd: bill.roundingVnd, totalVnd: bill.totalVnd,
    })
  }
  return nights
}

function moneyOf(entries: readonly Entry[]): Money {
  const sum = (field: 'goodsVnd' | 'discountVnd' | 'feeVnd' | 'vatVnd' | 'roundingVnd' | 'totalVnd') =>
    entries.reduce((total, entry) => total + entry[field], 0)
  const methods: Record<string, number> = {}
  for (const entry of entries) methods[entry.method ?? 'OTHER'] = (methods[entry.method ?? 'OTHER'] ?? 0) + entry.totalVnd
  return {
    bills: entries.length, goodsVnd: sum('goodsVnd'), discountVnd: sum('discountVnd'), feeVnd: sum('feeVnd'), vatVnd: sum('vatVnd'),
    roundingVnd: sum('roundingVnd'), totalVnd: sum('totalVnd'), methods,
  }
}

function summarize(night: string, entries: NightEntries): { summary: NightSummary; match: NightMatch } {
  const match = matchNight(entries.ipos, entries.app)
  const status = nightStatus(match, entries.covered)
  const counted = (side: Entry[], zero: Side[]) => { const skip = new Set(zero.map((bill) => bill.id)); return side.filter((entry) => !skip.has(entry.id)) }
  const ipos = entries.covered ? moneyOf(counted(entries.ipos, match.zero.ipos)) : null
  const app = entries.app.length ? moneyOf(counted(entries.app, match.zero.app)) : null
  return {
    match,
    summary: {
      night, status, ipos, app, differenceVnd: ipos && app ? app.goodsVnd - ipos.goodsVnd : null,
      unpaidAppBills: entries.unpaid, zeroIposBills: match.zero.ipos.length,
      billsWithoutItems: entries.ipos.filter((entry) => entry.missingItems).length,
    },
  }
}

/** Các đêm có bill ở ít nhất một bên, mới nhất trước. */
export async function compareNights(actor: AuthenticatedActor, range: DateRange): Promise<NightSummary[]> {
  const nights = await entriesByNight(actor, range)
  return [...nights].sort(([left], [right]) => (left < right ? 1 : -1)).map(([night, entries]) => summarize(night, entries).summary)
}

export async function compareNight(actor: AuthenticatedActor, night: string): Promise<NightDetail> {
  const nights = await entriesByNight(actor, { from: night, to: night })
  return detailOf(night, nights.get(night) ?? { ipos: [], app: [], unpaid: 0, covered: false })
}

/** Chi tiết của mọi đêm lệch trong khoảng, cho file Excel: một lần gọi thay vì mỗi đêm một lần. */
export async function compareDifferences(actor: AuthenticatedActor, range: DateRange): Promise<Omit<NightDetail, 'matched'>[]> {
  const nights = await entriesByNight(actor, range)
  return [...nights].sort(([left], [right]) => (left < right ? 1 : -1)).map(([night, entries]) => detailOf(night, entries))
    .filter((detail) => detail.status === 'DIFFERENT')
    .map(({ iposOnly, appOnly, amountDiff, zero, ...detail }) => ({ ...summaryOf(detail), iposOnly, appOnly, amountDiff, zero }))
}

const summaryOf = ({ night, status, ipos, app, differenceVnd, unpaidAppBills, zeroIposBills, billsWithoutItems }: NightSummary): NightSummary =>
  ({ night, status, ipos, app, differenceVnd, unpaidAppBills, zeroIposBills, billsWithoutItems })

function detailOf(night: string, entries: NightEntries): NightDetail {
  const { summary, match } = summarize(night, entries)
  const known = new Map([...entries.ipos, ...entries.app].map((entry) => [entry.id, entry]))
  const ambiguous = new Set(match.ambiguousIds)
  const view = ({ id }: Side): BillView => {
    const { code, table, closedAt, goodsVnd, totalVnd, method } = known.get(id)!
    return { id, code, table, closedAt: closedAt.toISOString(), goodsVnd, totalVnd, method, ambiguous: ambiguous.has(id) }
  }
  const views = (sides: readonly Side[]) => sides.map(view).sort((left, right) => left.closedAt.localeCompare(right.closedAt) || left.code.localeCompare(right.code))
  const pairs = match.pairs.map((pair) => ({ kind: pair.kind, methodDiffers: pair.methodDiffers, ipos: view(pair.ipos), app: view(pair.app) }))
    .sort((left, right) => left.ipos.closedAt.localeCompare(right.ipos.closedAt) || left.ipos.code.localeCompare(right.ipos.code))
  return {
    ...summary, iposOnly: views(match.iposOnly), appOnly: views(match.appOnly),
    amountDiff: pairs.filter((pair) => pair.kind === 'AMOUNT_DIFF').map(({ ipos, app }) => ({ ipos, app })),
    matched: pairs.filter((pair) => pair.kind !== 'AMOUNT_DIFF')
      .map(({ ipos, app, kind, methodDiffers }) => ({ ipos, app, otherTable: kind === 'MATCHED_OTHER_TABLE', methodDiffers })),
    zero: { ipos: views(match.zero.ipos), app: views(match.zero.app) },
  }
}
