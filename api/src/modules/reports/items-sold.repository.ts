/**
 * Món đã bán của một khoảng ngày: món iPOS ở đêm lấy số iPOS, món app ở đêm lấy số app, cùng luật chọn nguồn với doanh thu.
 *
 * Tiền món đã trừ giảm giá riêng của món, nhưng chưa trừ giảm giá cả bill và chưa gồm phí dịch vụ, VAT, nên không bằng doanh thu.
 */
import type { RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { readIposConfig } from '../ipos/ipos-config.js'
import { linesOfBillSql, missingItemsSql } from '../ipos/item-lines.js'
import { loadNightSources, type NightSource } from '../ipos/night-source.js'
import type { VenueScope } from '../venues/venue-config.js'
import type { ReportRange } from './report.repository.js'

export interface ItemSold {
  name: string
  groupName: string | null
  quantity: number
  amountVnd: number
  /** Có mặt ở nguồn nào trong khoảng này. */
  sources: ('APP' | 'IPOS')[]
}
export interface ItemsSoldReport {
  range: ReportRange
  items: ItemSold[]
  /** Đêm lấy số iPOS có bill mà chưa tải file món. */
  missingItemNights: number
}
/** Một món của một đêm ở một nguồn. */
export interface SoldRow {
  source: 'APP' | 'IPOS'
  date: string
  /** Mã iPOS; trống khi không có mã. */
  code: string
  name: string
  groupName: string | null
  quantity: number
  amountVnd: number
}

interface Row extends RowDataPacket {
  date: Date; code: string; name: string; group_name: string | null; quantity: string | number; amount: string | number
}

/** Phép so chữ mặc định của bảng bỏ qua dấu: gộp theo nó thì "Mojito dừa" và "Mojito dứa" thành một món. */
const EXACT = 'COLLATE utf8mb4_0900_as_cs'
const tidy = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ')
const keyOf = (name: string) => tidy(name).toLocaleLowerCase('vi')

function add(left: number, right: number): number {
  const total = left + right
  if (!Number.isSafeInteger(total)) throw new AppError(500, 'REPORT_AMOUNT_UNREADABLE', 'Không đọc được số tiền trong báo cáo.')
  return total
}

/** Mã iPOS từng dùng cho hai món khác nhau thì bỏ mã, để các món đó gộp theo tên. */
export function withoutReusedCodes(rows: readonly SoldRow[], reused: readonly string[]): SoldRow[] {
  return rows.map((row) => (reused.includes(row.code) ? { ...row, code: '' } : row))
}

/** Mỗi phần tử là một quán: mã món chỉ có nghĩa trong quán đó, còn tên thì gộp chung. Không đoán món gần giống. */
export function mergeItems(venues: readonly (readonly SoldRow[])[]): ItemSold[] {
  const merged = new Map<string, ItemSold & { named: string; grouped: string }>()
  for (const rows of venues) {
    const latest = new Map<string, SoldRow>()
    for (const row of rows) if (row.code && row.date >= (latest.get(row.code)?.date ?? '')) latest.set(row.code, row)
    for (const row of rows) {
      const name = tidy(latest.get(row.code)?.name ?? row.name)
      const item = merged.get(keyOf(name)) ?? { name, groupName: null, quantity: 0, amountVnd: 0, sources: [], named: '', grouped: '' }
      merged.set(keyOf(name), item)
      if (row.date > item.named) { item.name = name; item.named = row.date }
      if (row.groupName !== null && row.date > item.grouped) { item.groupName = row.groupName; item.grouped = row.date }
      item.quantity = add(item.quantity, row.quantity)
      item.amountVnd = add(item.amountVnd, row.amountVnd)
      if (!item.sources.includes(row.source)) item.sources.push(row.source)
    }
  }
  return [...merged.values()].filter((item) => item.quantity > 0)
    .map(({ name, groupName, quantity, amountVnd, sources }) => ({ name, groupName, quantity, amountVnd, sources: sources.sort() }))
    .sort((left, right) => right.amountVnd - left.amountVnd || right.quantity - left.quantity || left.name.localeCompare(right.name, 'vi'))
}

async function venueRows(scope: VenueScope, range: ReportRange, today: string | undefined): Promise<{ rows: SoldRow[]; missing: number }> {
  const within = [scope.organizationId, scope.venueId, range.from, range.to]
  const [config, sources, [ipos], [missing], [app]] = await Promise.all([
    readIposConfig(scope),
    loadNightSources(scope, range, today),
    databasePool.query<Row[]>(
      `SELECT b.night AS date, item.item_code AS code, item.item_name ${EXACT} AS name, item.group_name, SUM(item.quantity) AS quantity,
              SUM(item.amount_vnd) AS amount
         FROM ipos_bills AS b JOIN ipos_bill_lines AS item ON ${linesOfBillSql('item', 'b')}
        WHERE b.organization_id = ? AND b.venue_id = ? AND b.night BETWEEN ? AND ? AND b.removed_at IS NULL
        GROUP BY b.night, item.item_code, item.item_name ${EXACT}, item.group_name
        ORDER BY 1, 2, 3, 4`, within),
    databasePool.query<(RowDataPacket & { date: Date })[]>(
      `SELECT DISTINCT b.night AS date FROM ipos_bills AS b
        WHERE b.organization_id = ? AND b.venue_id = ? AND b.night BETWEEN ? AND ? AND b.removed_at IS NULL AND ${missingItemsSql('b')}`, within),
    // Chỉ món có từ hai cỡ mới ghi cỡ: ghi luôn thì món một cỡ không bao giờ trùng tên với món trên iPOS.
    databasePool.query<Row[]>(
      `SELECT sold.date, '' AS code, sold.name, sold.group_name, SUM(sold.quantity) AS quantity, SUM(sold.quantity * sold.price) AS amount
         FROM (SELECT b.business_date AS date, c.name AS group_name, bl.unit_price_vnd AS price,
                      IF((SELECT COUNT(*) FROM menu_item_variants AS size WHERE size.venue_id = o.venue_id AND size.menu_item_id = o.menu_item_id) > 1,
                         CONCAT(bl.item_name, ' (', bl.variant_display_name, ')'), bl.item_name) ${EXACT} AS name,
                      CAST(bl.quantity AS SIGNED) - (SELECT IFNULL(SUM(rfl.quantity), 0) FROM bill_refund_lines AS rfl
                        WHERE rfl.bill_line_id = bl.id) AS quantity
                 FROM bills AS b
                 JOIN bill_lines AS bl ON bl.venue_id = b.venue_id AND bl.bill_id = b.id
                 JOIN sales_order_lines AS o ON o.id = bl.source_order_line_id
                 JOIN menu_items AS m ON m.venue_id = o.venue_id AND m.id = o.menu_item_id
                 JOIN menu_categories AS c ON c.venue_id = m.venue_id AND c.id = m.category_id
                WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date BETWEEN ? AND ? AND b.status = 'PAID') AS sold
        GROUP BY sold.date, sold.name, sold.group_name
        ORDER BY 1, 3, 4`, within),
  ])
  const read = (rows: Row[], source: 'APP' | 'IPOS') => rows.map((row): SoldRow => ({
    source, date: row.date.toISOString().slice(0, 10), code: row.code, name: row.name, groupName: row.group_name,
    quantity: Number(row.quantity), amountVnd: Number(row.amount),
  })).filter((row) => sources.of(row.date) === (source satisfies NightSource))
  return {
    rows: withoutReusedCodes([...read(ipos, 'IPOS'), ...read(app, 'APP')], config?.reusedItemCodes ?? []),
    missing: missing.filter((row) => sources.of(row.date.toISOString().slice(0, 10)) === 'IPOS').length,
  }
}

/** Một quán, hoặc cả ba quán cộng theo tên món. */
export async function itemsSold(scopes: readonly VenueScope[], range: ReportRange, today?: string): Promise<ItemsSoldReport> {
  const venues = await Promise.all(scopes.map((scope) => venueRows(scope, range, today)))
  return {
    range, items: mergeItems(venues.map(({ rows }) => rows)), missingItemNights: venues.reduce((total, { missing }) => total + missing, 0),
  }
}
