/**
 * Việc 505, đợt 2 — hàng đã dùng cho món đã bán = số phần đã làm × công thức lúc khách gọi. Chỉ ĐỌC bảng của đơn.
 *
 * "Đã làm" = phần còn tính tiền + phần đã làm xong rồi mới hủy. Món hủy trước khi làm thì không tốn hàng.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'

type Scope = Pick<AuthenticatedActor, 'organizationId' | 'venueId'>
type Executor = Pick<PoolConnection, 'execute'>

/** Các phần cùng món, cùng công thức, bán giữa hai lần đếm liền nhau của quán, gộp thành một dòng. */
export interface SoldGroup {
  /** Lần đếm ngay sau đó; chưa đếm lại thì là lúc bán phần gần nhất. */
  at: number
  variantId: number
  dish: string
  made: number
  /** `null`: món chưa có công thức, nên chưa biết đã dùng bao nhiêu hàng. */
  recipeId: number | null
}

export interface VenueSales {
  /** `null`: quán chưa bật trừ hàng đã bán. Đơn gửi trước mốc này không bị trừ. */
  from: number | null
  sold: SoldGroup[]
  /** Theo mặt hàng, rồi theo công thức: phần nghìn đơn vị gốc cho một phần bán ra. */
  portions: Map<number, Map<number, number>>
}

const ms = (value: Date) => new Date(value).getTime()

const EPOCH = '2000-01-01 00:00:00'

interface SoldBucket { variantId: number; lastAt: number; made: number; sampleLineId: number }

/** Cộng số phần theo món và theo khoảng giữa các mốc liền nhau. `marks` đã xếp tăng dần. */
async function readBuckets(scope: Scope, executor: Executor, from: Date, marks: readonly number[]): Promise<SoldBucket[]> {
  // INTERVAL() tìm nhị phân trong danh sách hằng số, nên một năm đơn hàng vẫn tính nhanh; hỏi mốc cho từng dòng đơn thì không.
  // Hằng số phải nằm thẳng trong câu lệnh, và chỉ là số do chính hàm này tính ra.
  const start = Date.parse(`${EPOCH.replace(' ', 'T')}Z`)
  const bounds = [0, ...marks].map((mark) => String(Math.trunc(mark === 0 ? 0 : (mark - start) * 1000))).join(',')
  const grouped = (source: string, made: string) =>
    `SELECT l.menu_item_variant_id AS variant_id, INTERVAL(TIMESTAMPDIFF(MICROSECOND, '${EPOCH}', o.submitted_at), ${bounds}) AS bucket,
            MAX(o.submitted_at) AS last_at, SUM(${made}) AS made, MAX(l.id) AS sample_line_id
       FROM ${source}
      WHERE o.organization_id = ? AND o.venue_id = ? AND o.submitted_at >= ? AND o.business_date >= DATE(?) - INTERVAL 1 DAY
        AND ${made} > 0
      GROUP BY variant_id, bucket`
  const values = [scope.organizationId, scope.venueId, from, from]
  type Row = RowDataPacket & { variant_id: string; last_at: Date; made: string; sample_line_id: string }
  // `business_date` chỉ để dùng được chỉ mục; mốc thật là `submitted_at`.
  const [sold] = await executor.execute<Row[]>(
    grouped('sales_orders AS o JOIN sales_order_lines AS l ON l.venue_id = o.venue_id AND l.order_id = o.id', 'l.net_quantity'), values)
  const [wasted] = await executor.execute<Row[]>(
    grouped(`sales_order_cancellations AS c
       JOIN sales_orders AS o ON o.venue_id = c.venue_id AND o.id = c.order_id AND c.status = 'APPROVED'
       JOIN sales_order_lines AS l ON l.id = c.line_id`, 'c.waste_quantity'), values)
  return [...sold, ...wasted].map((row) => ({
    variantId: Number(row.variant_id), lastAt: ms(row.last_at), made: Number(row.made), sampleLineId: Number(row.sample_line_id),
  }))
}

export async function readVenueSales(scope: Scope, executor: Executor): Promise<VenueSales> {
  const [settings] = await executor.execute<(RowDataPacket & { sales_from: Date | null })[]>(
    'SELECT sales_from FROM stock_venue_settings WHERE venue_id = ?', [scope.venueId])
  const from = settings[0]?.sales_from ?? null
  if (from === null) return { from: null, sold: [], portions: new Map() }
  const [countRows] = await executor.execute<(RowDataPacket & { counted_at: Date })[]>(
    `SELECT DISTINCT counted_at FROM stock_counts
      WHERE organization_id = ? AND venue_id = ? AND voided_at IS NULL AND counted_at >= ? ORDER BY counted_at`,
    [scope.organizationId, scope.venueId, from])
  const [recipeRows] = await executor.execute<(RowDataPacket & { id: string; variant_id: string; effective_from: Date })[]>(
    'SELECT id, variant_id, effective_from FROM stock_recipes WHERE venue_id = ? ORDER BY effective_from, id', [scope.venueId])
  const [lines] = await executor.execute<(RowDataPacket & { item_id: string; recipe_id: string; quantity_milli: string })[]>(
    'SELECT item_id, recipe_id, quantity_milli FROM stock_recipe_lines WHERE venue_id = ?', [scope.venueId])

  const counts = countRows.map((row) => ms(row.counted_at))
  const recipes = new Map<number, { id: number; from: number }[]>()
  for (const row of recipeRows) {
    const variantId = Number(row.variant_id)
    recipes.set(variantId, [...(recipes.get(variantId) ?? []), { id: Number(row.id), from: ms(row.effective_from) }])
  }
  // Đơn gửi đúng lúc đếm thuộc khoảng trước lần đếm; đơn gửi đúng lúc đổi công thức theo công thức mới.
  const marks = [...new Set([
    ...counts.map((at) => at + 1),
    ...recipeRows.map((row) => ms(row.effective_from)).filter((at) => at > ms(from)),
  ])].sort((a, b) => a - b)
  const buckets = await readBuckets(scope, executor, from, marks)

  // Tên món theo lần bán gần nhất.
  const samples = new Map<number, number>()
  for (const bucket of buckets) samples.set(bucket.variantId, Math.max(bucket.sampleLineId, samples.get(bucket.variantId) ?? 0))
  const names = new Map<number, string>()
  if (samples.size) {
    const [rows] = await executor.execute<(RowDataPacket & { variant_id: string; item_name: string; variant_display_name: string })[]>(
      `SELECT menu_item_variant_id AS variant_id, item_name, variant_display_name FROM sales_order_lines
        WHERE venue_id = ? AND id IN (${[...samples].map(() => '?').join(', ')})`, [scope.venueId, ...samples.values()])
    for (const row of rows) names.set(Number(row.variant_id), `${row.item_name} (${row.variant_display_name})`)
  }

  const portions = new Map<number, Map<number, number>>()
  for (const line of lines) {
    const byRecipe = portions.get(Number(line.item_id)) ?? new Map<number, number>()
    byRecipe.set(Number(line.recipe_id), Number(line.quantity_milli))
    portions.set(Number(line.item_id), byRecipe)
  }
  // Xếp theo thời gian để tìm lần đếm kế tiếp bằng một lượt đi.
  let next = 0
  const sold = buckets.sort((a, b) => a.lastAt - b.lastAt || a.variantId - b.variantId).map(({ variantId, lastAt, made }) => {
    while (next < counts.length && counts[next]! < lastAt) next += 1
    return {
      at: counts[next] ?? lastAt, variantId, dish: names.get(variantId) ?? '', made,
      recipeId: recipes.get(variantId)?.findLast((recipe) => recipe.from <= lastAt)?.id ?? null,
    }
  })
  return { from: ms(from), portions, sold }
}

export interface ItemUsage { at: number; milli: number; dish: string; made: number }

export function itemUsage(sales: VenueSales, itemId: number): ItemUsage[] {
  const portions = sales.portions.get(itemId)
  if (!portions) return []
  return sales.sold.flatMap(({ at, recipeId, dish, made }) => {
    const portion = recipeId === null ? undefined : portions.get(recipeId)
    return portion === undefined ? [] : [{ at, milli: portion * made, dish, made }]
  })
}

/**
 * Số lệch của một khoảng giữa hai lần đếm đáng tin tới đâu khi nó ÂM (đếm thiếu).
 *
 *   OFF      chưa trừ hàng đã bán trong khoảng này: thiếu là bình thường
 *   PARTIAL  bắt đầu trừ ở giữa khoảng: một phần hàng bán chưa được trừ
 *   MISSING  có món đã bán mà chưa có công thức: có thể chính món đó dùng hàng này
 *   FULL     đã trừ đủ: thiếu là cần hỏi lại
 */
export type SalesCheck = 'OFF' | 'PARTIAL' | 'MISSING' | 'FULL'

export function salesCheck(sales: VenueSales, after: number, until: number): { check: SalesCheck; missing: string[] } {
  if (sales.from === null || until <= sales.from) return { check: 'OFF', missing: [] }
  const missing = [...new Set(sales.sold.filter((group) => group.recipeId === null && group.at > after && group.at <= until)
    .map((group) => group.dish))]
  if (after < sales.from) return { check: 'PARTIAL', missing }
  return { check: missing.length ? 'MISSING' : 'FULL', missing }
}

/**
 * Có đáng gọi Admin xem lại không. Công thức làm số trên sổ có lẻ mà người đếm chỉ ghi được chai nguyên hoặc phần mười ước
 * bằng mắt, nên lệch nhỏ hơn mức người đếm phân biệt được thì bỏ qua: 0,2 đơn vị nếu đếm phần mười, 1 đơn vị nếu đếm nguyên.
 */
export function needsReview(varianceMilli: number, check: SalesCheck, unitContent: number, countsTenths: boolean): boolean {
  if (check === 'OFF') return varianceMilli > 0
  const step = unitContent * (countsTenths ? 200 : 1000)
  return varianceMilli >= step || (check === 'FULL' && varianceMilli <= -step)
}
