/** Việc 505, đợt 2 — khai công thức món và mốc bắt đầu trừ hàng đã bán. Cách tính nằm ở `sales-usage.ts`. */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { changeVenueConfig, type ConfigChange, type QueryExecutor, type VenueScope } from '../venues/venue-config.js'
import { objectOf, positiveId, type BaseUnit } from './inventory.model.js'
import { readMenu } from './vat.repository.js'

const MAX_ENTRIES = 200
const MAX_LINES = 30
/** Trước mọi đơn: công thức khai lần đầu áp dụng cho cả những phần đã bán. */
const ALWAYS = new Date('2000-01-01T00:00:00.000Z')

/**
 * NOW: quán đổi công thức từ bây giờ, phần đã bán giữ cách tính cũ.
 * CORRECTION: công thức đang có ghi sai, tính lại cả những phần đã bán theo nó.
 */
export type RecipeMode = 'NOW' | 'CORRECTION'
export interface RecipeEntry {
  variantId: number
  /** Công thức người khai đang nhìn thấy; `null` = chưa có. */
  recipeId: number | null
  mode: RecipeMode
  /** Rỗng = món này không dùng hàng trong kho. */
  lines: { itemId: number; milli: number }[]
}

const bad = (message: string) => new AppError(400, 'INVALID_BODY', message)

export function parseRecipeEntries(value: unknown): RecipeEntry[] {
  const { entries } = objectOf(value, ['entries'])
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_ENTRIES) throw bad(`Cần từ 1 đến ${MAX_ENTRIES} món.`)
  const seen = new Set<number>()
  return entries.map((raw: unknown): RecipeEntry => {
    const body = objectOf(raw, ['variantId', 'recipeId', 'mode', 'lines'])
    const variantId = positiveId(body.variantId, 'Món')
    if (seen.has(variantId)) throw bad('Mỗi món chỉ được có một công thức.')
    seen.add(variantId)
    if (body.mode !== 'NOW' && body.mode !== 'CORRECTION') throw bad('Cách áp dụng phải là NOW hoặc CORRECTION.')
    if (!Array.isArray(body.lines) || body.lines.length > MAX_LINES) throw bad(`Mỗi công thức có tối đa ${MAX_LINES} mặt hàng.`)
    const lines = body.lines.map((rawLine: unknown) => {
      const line = objectOf(rawLine, ['itemId', 'quantity'])
      const quantity = line.quantity
      const milli = typeof quantity === 'number' && Number.isFinite(quantity) ? Math.round(quantity * 1000) : 0
      if (milli < 1 || milli > 100_000_000 || Math.abs(milli / 1000 - (quantity as number)) > 1e-9) {
        throw new AppError(400, 'INVALID_STOCK_QUANTITY', 'Lượng dùng phải từ 0,001 đến 100.000, tối đa ba số lẻ.')
      }
      return { itemId: positiveId(line.itemId, 'Mặt hàng'), milli }
    })
    if (new Set(lines.map((line) => line.itemId)).size !== lines.length) throw bad('Một mặt hàng chỉ ghi một lần trong công thức.')
    return { variantId, recipeId: body.recipeId === null ? null : positiveId(body.recipeId, 'Công thức'), mode: body.mode, lines }
  })
}

export function parseSalesDeduction(value: unknown): { enabled: boolean; version: number } {
  const body = objectOf(value, ['enabled', 'version'])
  if (typeof body.enabled !== 'boolean') throw bad('enabled phải là true hoặc false.')
  return { enabled: body.enabled, version: body.version === 0 ? 0 : positiveId(body.version, 'Phiên bản') }
}

interface Recipe { id: number; effectiveFrom: Date; lines: { itemId: number; milli: number }[] }
interface StockItemRow extends RowDataPacket {
  id: string; name: string; category: string; base_unit: BaseUnit; unit_name: string; unit_content: number; is_active: number
}

/** Công thức đang dùng của từng món. */
async function readCurrentRecipes(scope: VenueScope, executor: QueryExecutor): Promise<Map<number, Recipe>> {
  const [rows] = await executor.execute<(RowDataPacket & {
    id: string; variant_id: string; effective_from: Date; item_id: string | null; quantity_milli: string | null
  })[]>(
    `SELECT r.id, r.variant_id, r.effective_from, l.item_id, l.quantity_milli
       FROM stock_recipes AS r
       JOIN venues AS v ON v.id = r.venue_id AND v.organization_id = ?
       LEFT JOIN stock_recipe_lines AS l ON l.recipe_id = r.id
      WHERE r.venue_id = ? ORDER BY r.effective_from, r.id, l.item_id`, [scope.organizationId, scope.venueId])
  const recipes = new Map<number, Recipe>()
  for (const row of rows) {
    const variantId = Number(row.variant_id)
    let recipe = recipes.get(variantId)
    // Dòng sau ghi đè dòng trước nên còn lại đúng công thức mới nhất.
    if (recipe?.id !== Number(row.id)) {
      recipe = { id: Number(row.id), effectiveFrom: row.effective_from, lines: [] }
      recipes.set(variantId, recipe)
    }
    if (row.item_id !== null) recipe.lines.push({ itemId: Number(row.item_id), milli: Number(row.quantity_milli) })
  }
  return recipes
}

async function readItems(scope: VenueScope, executor: QueryExecutor): Promise<StockItemRow[]> {
  const [rows] = await executor.execute<StockItemRow[]>(
    `SELECT id, name, category, base_unit, unit_name, unit_content, is_active FROM stock_items
      WHERE organization_id = ? AND venue_id = ? ORDER BY category, name, id`, [scope.organizationId, scope.venueId])
  return rows
}

async function readSettings(scope: VenueScope, executor: QueryExecutor): Promise<{ from: Date | null; version: number }> {
  const [rows] = await executor.execute<(RowDataPacket & { sales_from: Date | null; version: number })[]>(
    'SELECT sales_from, version FROM stock_venue_settings WHERE venue_id = ?', [scope.venueId])
  return { from: rows[0]?.sales_from ?? null, version: Number(rows[0]?.version ?? 0) }
}

/** Số phần gọi trong 30 ngày, để món bán nhiều mà chưa có công thức đứng đầu. */
async function readSold(scope: VenueScope): Promise<Map<number, number>> {
  const [rows] = await databasePool.execute<(RowDataPacket & { variant_id: string; sold: string })[]>(
    `SELECT l.menu_item_variant_id AS variant_id, SUM(l.net_quantity) AS sold
       FROM sales_orders AS o JOIN sales_order_lines AS l ON l.venue_id = o.venue_id AND l.order_id = o.id
      WHERE o.organization_id = ? AND o.venue_id = ? AND o.business_date >= UTC_DATE() - INTERVAL 30 DAY
      GROUP BY l.menu_item_variant_id`, [scope.organizationId, scope.venueId])
  return new Map(rows.map((row) => [Number(row.variant_id), Number(row.sold)]))
}

/** `showSold`: có `stock.variance.read`. Biết số đã bán là suy ra được số đáng lẽ còn, nên thủ kho không được nhận. */
export async function readRecipeCatalog(scope: VenueScope, showSold: boolean) {
  const [items, menu, recipes, settings, sold] = await Promise.all([
    readItems(scope, databasePool), readMenu(scope, databasePool), readCurrentRecipes(scope, databasePool),
    readSettings(scope, databasePool), showSold ? readSold(scope) : null,
  ])
  return {
    /** `null` = chưa trừ hàng đã bán. */
    salesFrom: settings.from === null ? null : new Date(settings.from).toISOString(),
    settingsVersion: settings.version,
    items: items.map((row) => ({
      id: Number(row.id), name: row.name, category: row.category, baseUnit: row.base_unit, unitName: row.unit_name,
      unitContent: Number(row.unit_content), isActive: Boolean(row.is_active),
    })),
    menu: menu.map((row) => {
      const recipe = recipes.get(row.variantId)
      return {
        variantId: row.variantId, itemName: row.itemName, variantName: row.variantName, category: row.category, isSold: row.isSold,
        recipe: recipe
          ? { id: recipe.id, lines: recipe.lines.map((line) => ({ itemId: line.itemId, quantity: line.milli / 1000 })) }
          : null,
        ...(sold ? { soldQuantity: sold.get(row.variantId) ?? 0 } : {}),
      }
    }),
  }
}

const UNIT = { ML: 'ml', G: 'g', PIECE: 'cái' } as const
const stale = () => new AppError(409, 'VERSION_CONFLICT', 'Dữ liệu vừa được máy khác thay đổi. Hãy tải lại.')
const signature = (lines: readonly { itemId: number; milli: number }[]) =>
  lines.map((line) => `${line.itemId}:${line.milli}`).sort().join(',')

/** Lưu cả loạt hoặc không món nào. Công thức đã đúng như yêu cầu thì bỏ qua, nên bấm Lưu hai lần không thành hai bản. */
export async function saveRecipes(actor: AuthenticatedActor, entries: readonly RecipeEntry[]): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const items = new Map((await readItems(actor, connection)).map((row) => [Number(row.id), row]))
    const menu = new Map((await readMenu(actor, connection)).map((row) => [row.variantId, row]))
    const recipes = await readCurrentRecipes(actor, connection)
    const text = (lines: readonly { itemId: number; milli: number }[] | undefined) => {
      if (!lines) return 'chưa có'
      if (!lines.length) return 'không dùng hàng trong kho'
      return lines.map(({ itemId, milli }) => {
        const item = items.get(itemId)!
        return `${item.name} ${(milli / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 3 })} ${UNIT[item.base_unit]}`
      }).join(', ')
    }
    const changes: ConfigChange[] = []
    for (const entry of entries) {
      const dish = menu.get(entry.variantId)
      if (!dish) throw new AppError(404, 'MENU_VARIANT_NOT_FOUND', 'Không tìm thấy món này trong thực đơn của quán.')
      const current = recipes.get(entry.variantId)
      if (current && signature(current.lines) === signature(entry.lines)) continue
      if ((current?.id ?? null) !== entry.recipeId) throw stale()
      if (entry.lines.some((line) => !items.get(line.itemId)?.is_active)) {
        throw new AppError(422, 'STOCK_ITEM_UNAVAILABLE', 'Có mặt hàng không còn dùng trong kho của quán. Hãy tải lại danh sách.')
      }
      const from = !current ? ALWAYS : entry.mode === 'CORRECTION' ? current.effectiveFrom : null
      const [inserted] = await connection.execute<ResultSetHeader>(
        `INSERT INTO stock_recipes (venue_id, variant_id, effective_from, created_by_user_id)
         VALUES (?, ?, COALESCE(?, UTC_TIMESTAMP(3)), ?)`, [actor.venueId, entry.variantId, from, actor.userId])
      for (const line of entry.lines) {
        await connection.execute(
          'INSERT INTO stock_recipe_lines (venue_id, recipe_id, item_id, quantity_milli) VALUES (?, ?, ?, ?)',
          [actor.venueId, inserted.insertId, line.itemId, line.milli])
      }
      changes.push({
        type: 'stock_recipe', key: String(entry.variantId), before: current ?? null,
        value: { id: inserted.insertId, lines: entry.lines, mode: entry.mode },
        setting: `Công thức ${dish.itemName} (${dish.variantName}): ${text(current?.lines)} → ${text(entry.lines)}`
          + (current ? (entry.mode === 'NOW' ? ' · từ bây giờ' : ' · sửa cả phần đã bán') : ''),
      })
    }
    return changes
  })
}

/** Bật là ghi mốc BÂY GIỜ; đang bật mà bật nữa thì giữ nguyên mốc cũ. */
export async function setSalesDeduction(actor: AuthenticatedActor, input: { enabled: boolean; version: number }): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const current = await readSettings(actor, connection)
    if ((current.from !== null) === input.enabled) return []
    if (current.version !== input.version) throw stale()
    await connection.execute(
      `INSERT INTO stock_venue_settings (venue_id, sales_from, updated_by_user_id)
       VALUES (?, IF(?, UTC_TIMESTAMP(3), NULL), ?) AS fresh
       ON DUPLICATE KEY UPDATE sales_from = fresh.sales_from, updated_by_user_id = fresh.updated_by_user_id,
         updated_at = UTC_TIMESTAMP(3), version = stock_venue_settings.version + 1`,
      [actor.venueId, input.enabled ? 1 : 0, actor.userId])
    return [{
      type: 'stock_sales_deduction', before: current.from !== null, value: input.enabled,
      setting: input.enabled ? 'Kho: bắt đầu trừ hàng đã bán' : 'Kho: ngừng trừ hàng đã bán',
    }]
  })
}
