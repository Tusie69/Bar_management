/**
 * Khai mức VAT cho hàng trong kho và nối món bán với mặt hàng (Q25, Q54).
 *
 * Chưa có gì ở đây tham gia vào tiền của bill: bill vẫn tính theo mức chung của quán cho tới khi làm phần VAT từng món.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { formatVatRate } from '../bills/bill-total.js'
import { changeVenueConfig, type ConfigChange, type QueryExecutor, type VenueScope } from '../venues/venue-config.js'
import { readVatRate } from '../venues/venue-vat.js'
import { objectOf, positiveId } from './inventory.model.js'
import { parseItemVat, resolveVat } from './vat-rate.js'

const MAX_ENTRIES = 500

export type VatEntry =
  | { type: 'ITEM'; itemId: number; version: number; rate: number | null }
  /** `version` là 0 khi món chưa được khai lần nào. */
  | { type: 'MENU'; variantId: number; version: number; stockItemId: number | null; rate: number | null }

export function parseVatEntries(value: unknown): VatEntry[] {
  const bad = (message: string) => new AppError(400, 'INVALID_BODY', message)
  const { entries } = objectOf(value, ['entries'])
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_ENTRIES) throw bad(`Cần từ 1 đến ${MAX_ENTRIES} dòng.`)
  const seen = new Set<string>()
  return entries.map((raw: unknown): VatEntry => {
    const type = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).type : undefined
    let entry: VatEntry
    if (type === 'ITEM') {
      const body = objectOf(raw, ['type', 'itemId', 'version', 'vatRateBasisPoints'])
      entry = {
        type, itemId: positiveId(body.itemId, 'Mặt hàng'), version: positiveId(body.version, 'Phiên bản'),
        rate: parseItemVat(body.vatRateBasisPoints),
      }
    } else if (type === 'MENU') {
      const body = objectOf(raw, ['type', 'variantId', 'version', 'stockItemId', 'vatRateBasisPoints'])
      entry = {
        type, variantId: positiveId(body.variantId, 'Món'), version: body.version === 0 ? 0 : positiveId(body.version, 'Phiên bản'),
        stockItemId: body.stockItemId === null ? null : positiveId(body.stockItemId, 'Mặt hàng'),
        rate: parseItemVat(body.vatRateBasisPoints),
      }
      if (entry.stockItemId !== null && entry.rate !== null) throw bad('Món đã nối với hàng trong kho thì không khai mức riêng.')
    } else throw bad('Loại dòng phải là ITEM hoặc MENU.')
    const key = entry.type === 'ITEM' ? `ITEM-${entry.itemId}` : `MENU-${entry.variantId}`
    if (seen.has(key)) throw bad('Mỗi mặt hàng hoặc món chỉ được có một dòng.')
    seen.add(key)
    return entry
  })
}

interface ItemRow extends RowDataPacket {
  id: string; code: string; name: string; category: string; vat_rate_basis_points: number | null; is_active: number; version: number
}
interface MenuRow extends RowDataPacket {
  variant_id: string; item_name: string; variant_name: string; unit_code: string; category_name: string; is_sold: number
  stock_item_id: string | null; own_rate: number | null; version: number | null
}

const optionalNumber = (value: number | string | null) => (value === null ? null : Number(value))

async function readItems(scope: VenueScope, executor: QueryExecutor) {
  const [rows] = await executor.execute<ItemRow[]>(
    `SELECT id, code, name, category, vat_rate_basis_points, is_active, version
       FROM stock_items WHERE organization_id = ? AND venue_id = ? ORDER BY category, name, id`,
    [scope.organizationId, scope.venueId])
  return rows.map((row) => ({
    id: Number(row.id), code: row.code, name: row.name, category: row.category,
    vatRateBasisPoints: optionalNumber(row.vat_rate_basis_points), isActive: Boolean(row.is_active), version: Number(row.version),
  }))
}

/** Mọi biến thể chưa bỏ khỏi thực đơn, kể cả món đang tạm ngừng bán: tới lúc bán lại thì mức đã khai sẵn. */
export async function readMenu(scope: VenueScope, executor: QueryExecutor) {
  const [rows] = await executor.execute<MenuRow[]>(
    `SELECT mv.id AS variant_id, mi.name AS item_name, mv.display_name AS variant_name, mv.unit_code, mc.name AS category_name,
            (mc.is_active = 1 AND mv.is_sellable = 1 AND mi.source_status = 'VERIFIED') AS is_sold,
            vat.stock_item_id, vat.vat_rate_basis_points AS own_rate, vat.version
       FROM menu_item_variants AS mv
       JOIN venues AS ve ON ve.id = mv.venue_id AND ve.organization_id = ?
       JOIN menu_items AS mi ON mi.venue_id = mv.venue_id AND mi.id = mv.menu_item_id
       JOIN menu_categories AS mc ON mc.venue_id = mi.venue_id AND mc.id = mi.category_id
       LEFT JOIN menu_variant_vat AS vat ON vat.venue_id = mv.venue_id AND vat.variant_id = mv.id
      WHERE mv.venue_id = ? AND mv.is_active = 1 AND mi.is_active = 1 AND mi.source_status <> 'REJECTED'
      ORDER BY mc.display_order, mc.name, mi.display_order, mi.name, mv.display_order, mv.id`,
    [scope.organizationId, scope.venueId])
  return rows.map((row) => ({
    variantId: Number(row.variant_id), itemName: row.item_name, variantName: row.variant_name, unitCode: row.unit_code,
    category: row.category_name, isSold: Boolean(row.is_sold), stockItemId: optionalNumber(row.stock_item_id),
    vatRateBasisPoints: optionalNumber(row.own_rate), version: Number(row.version ?? 0),
  }))
}

export async function readVatCatalog(scope: VenueScope) {
  const [venueRate, items, menu] = await Promise.all([
    readVatRate(scope), readItems(scope, databasePool), readMenu(scope, databasePool),
  ])
  const rates = new Map(items.map((item) => [item.id, item.vatRateBasisPoints]))
  return {
    venueVatRateBasisPoints: venueRate,
    /** `false`: bill vẫn dùng mức chung của quán cho mọi món. Web phải nói rõ điều này. */
    usedByBills: false,
    items,
    menu: menu.map((row) => {
      const { rate, source } = resolveVat({
        stockItemId: row.stockItemId, stockItemRate: row.stockItemId === null ? null : rates.get(row.stockItemId) ?? null,
        ownRate: row.vatRateBasisPoints,
      }, venueRate)
      return { ...row, effectiveVatRateBasisPoints: rate, source }
    }),
  }
}

const label = (rate: number | null) => (rate === null ? 'theo mức chung' : formatVatRate(rate))

/** Lưu cả loạt hoặc không dòng nào. Dòng đã đúng như yêu cầu thì bỏ qua, nên bấm Lưu hai lần không báo lỗi. */
export async function saveVatEntries(actor: AuthenticatedActor, entries: readonly VatEntry[]): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    // Quán đang bị khoá FOR UPDATE và mọi lần ghi kho cũng khoá dòng đó, nên đọc ở đây không thể cũ.
    const items = new Map((await readItems(actor, connection)).map((item) => [item.id, item]))
    const menu = new Map((await readMenu(actor, connection)).map((row) => [row.variantId, row]))
    const stale = () => new AppError(409, 'VERSION_CONFLICT', 'Dữ liệu vừa được máy khác thay đổi. Hãy tải lại.')
    const changes: ConfigChange[] = []
    for (const entry of entries) {
      if (entry.type === 'ITEM') {
        const item = items.get(entry.itemId)
        if (!item) throw new AppError(404, 'STOCK_ITEM_NOT_FOUND', 'Không tìm thấy mặt hàng này trong kho của quán.')
        if (item.vatRateBasisPoints === entry.rate) continue
        if (item.version !== entry.version) throw stale()
        await connection.execute<ResultSetHeader>(
          `UPDATE stock_items SET vat_rate_basis_points = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
            WHERE organization_id = ? AND venue_id = ? AND id = ?`, [entry.rate, actor.organizationId, actor.venueId, item.id])
        changes.push({
          type: 'stock_item_vat', key: String(item.id), before: item.vatRateBasisPoints, value: entry.rate,
          setting: `VAT hàng ${item.name}: ${label(item.vatRateBasisPoints)} → ${label(entry.rate)}`,
        })
        continue
      }
      const row = menu.get(entry.variantId)
      if (!row) throw new AppError(404, 'MENU_VARIANT_NOT_FOUND', 'Không tìm thấy món này trong thực đơn của quán.')
      if (row.stockItemId === entry.stockItemId && row.vatRateBasisPoints === entry.rate) continue
      if (row.version !== entry.version) throw stale()
      const target = entry.stockItemId === null ? null : items.get(entry.stockItemId)
      if (target === undefined || (target && !target.isActive)) {
        throw new AppError(422, 'STOCK_ITEM_UNAVAILABLE', 'Có mặt hàng không còn dùng trong kho của quán. Hãy tải lại danh sách.')
      }
      await connection.execute<ResultSetHeader>(
        `INSERT INTO menu_variant_vat (venue_id, variant_id, stock_item_id, vat_rate_basis_points, updated_by_user_id)
         VALUES (?, ?, ?, ?, ?) AS fresh
         ON DUPLICATE KEY UPDATE stock_item_id = fresh.stock_item_id, vat_rate_basis_points = fresh.vat_rate_basis_points,
           updated_by_user_id = fresh.updated_by_user_id, updated_at = UTC_TIMESTAMP(3), version = menu_variant_vat.version + 1`,
        [actor.venueId, row.variantId, entry.stockItemId, entry.rate, actor.userId])
      const from = row.stockItemId === null ? label(row.vatRateBasisPoints) : `theo hàng ${items.get(row.stockItemId)?.name ?? ''}`
      changes.push({
        type: 'menu_variant_vat', key: String(row.variantId),
        before: { stockItemId: row.stockItemId, rate: row.vatRateBasisPoints },
        value: { stockItemId: entry.stockItemId, rate: entry.rate },
        setting: `VAT món ${row.itemName} (${row.variantName}): ${from} → ${target ? `theo hàng ${target.name}` : label(entry.rate)}`,
      })
    }
    return changes
  })
}
