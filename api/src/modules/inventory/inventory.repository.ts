/**
 * Việc 505 — đọc và ghi sổ kho của một quán.
 *
 * Module này CHỈ ĐỌC bảng của đơn và phiếu chế biến, không ghi: kho lỗi thì quán vẫn bán bình thường.
 *
 * Mọi lần ghi khoá dòng `venues` trước, nên trong một quán các lần ghi kho xếp hàng: hai máy không thể cùng tính theo một
 * "lần đếm gần nhất" đã cũ.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { applicationNow } from '../../time/application-clock.js'
import { formatVatRate } from '../bills/bill-total.js'
import { getBusinessDate } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import type { VenueInventory } from './combined-inventory.js'
import type { BaseUnit, CountInput, DocumentInput, DocumentKind, StockItemInput, StockItemUpdate } from './inventory.model.js'
import { itemUsage, needsReview, readVenueSales, salesCheck, type ItemUsage, type SalesCheck, type VenueSales } from './sales-usage.js'
import {
  countDue, latestUnitPriceVnd, milliFromUnits, stockLedger, stockLevel, unitsFromMilli, type CountCycle,
} from './stock-balance.js'

type Scope = Pick<AuthenticatedActor, 'organizationId' | 'venueId'>
type Executor = Pick<PoolConnection, 'execute'>

interface ItemRow extends RowDataPacket {
  id: number | string; code: string; name: string; category: string; base_unit: BaseUnit; unit_name: string
  unit_content: number; counts_tenths: number; count_cycle: CountCycle; min_quantity_milli: string | null
  vat_rate_basis_points: number | null; is_active: number; version: number
}
interface CountRow extends RowDataPacket {
  line_id: string; item_id: string; count_id: string; counted_at: Date; business_date: string; full_units: number
  open_tenths: number; quantity_milli: string; reviewed_at: Date | null; reviewed_variance_milli: string | null
  review_note: string | null; counted_by: string
}
interface MovementRow extends RowDataPacket {
  item_id: string; document_id: string; kind: DocumentKind; quantity_milli: string; amount_vnd: string | null
  effective_at: Date; created_at: Date; supplier_name: string | null; reason: string | null; created_by: string
}

const ms = (value: Date) => new Date(value).getTime()
const iso = (value: Date) => new Date(value).toISOString()
const signed = (row: MovementRow) => (row.kind === 'RECEIPT' ? 1 : -1) * Number(row.quantity_milli)

async function readLedger(scope: Scope, executor: Executor, itemId?: number) {
  const only = itemId === undefined ? '' : ' AND l.item_id = ?'
  const values = [scope.organizationId, scope.venueId, ...(itemId === undefined ? [] : [itemId])]
  const [counts] = await executor.execute<CountRow[]>(
    `SELECT l.id AS line_id, l.item_id, l.count_id, c.counted_at, DATE_FORMAT(c.business_date, '%Y-%m-%d') AS business_date,
            l.full_units, l.open_tenths, l.quantity_milli, l.reviewed_at, l.reviewed_variance_milli, l.review_note,
            u.display_name AS counted_by
       FROM stock_counts AS c
       JOIN stock_count_lines AS l ON l.venue_id = c.venue_id AND l.count_id = c.id
       JOIN users AS u ON u.id = c.counted_by_user_id
      WHERE c.organization_id = ? AND c.venue_id = ? AND c.voided_at IS NULL${only}
      ORDER BY c.counted_at, l.id`, values)
  const [movements] = await executor.execute<MovementRow[]>(
    `SELECT l.item_id, l.document_id, d.kind, l.quantity_milli, l.amount_vnd, l.effective_at, d.created_at,
            d.supplier_name, d.reason, u.display_name AS created_by
       FROM stock_documents AS d
       JOIN stock_document_lines AS l ON l.venue_id = d.venue_id AND l.document_id = d.id
       JOIN users AS u ON u.id = d.created_by_user_id
      WHERE d.organization_id = ? AND d.venue_id = ? AND d.voided_at IS NULL${only}
      ORDER BY l.effective_at, l.id`, values)
  return { counts, movements }
}

function groupByItem<T extends { item_id: string }>(rows: readonly T[]): Map<number, T[]> {
  const groups = new Map<number, T[]>()
  for (const row of rows) {
    const group = groups.get(Number(row.item_id))
    if (group) group.push(row)
    else groups.set(Number(row.item_id), [row])
  }
  return groups
}

function itemView(
  row: ItemRow, counts: CountRow[], movements: MovementRow[], sales: VenueSales, today: string, showVariance: boolean,
) {
  const content = Number(row.unit_content)
  const min = row.min_quantity_milli === null ? null : Number(row.min_quantity_milli)
  const ledger = stockLedger(
    counts.map((count) => ({ lineId: Number(count.line_id), at: ms(count.counted_at), milli: Number(count.quantity_milli) })),
    [
      ...movements.map((movement) => ({ at: ms(movement.effective_at), milli: signed(movement) })),
      ...itemUsage(sales, Number(row.id)).map(({ at, milli }) => ({ at, milli: -milli })),
    ],
  )
  // Lần đếm đầu không có khoảng nào trước nó nên cũng không có số lệch để xét.
  const checks = new Map(counts.map((count, index) => {
    const previous = counts[index - 1]
    return [Number(count.line_id), previous ? salesCheck(sales, ms(previous.counted_at), ms(count.counted_at)) : null]
  }))
  const variances = new Map(ledger.counts.map((line) => [line.lineId, line]))
  const open = counts.filter((count) => {
    const variance = variances.get(Number(count.line_id))?.varianceMilli ?? null
    const check = checks.get(Number(count.line_id))?.check ?? 'OFF'
    return variance !== null && needsReview(variance, check, content, Boolean(row.counts_tenths))
      && (count.reviewed_at === null || Number(count.reviewed_variance_milli) !== variance)
  })
  const last = counts.at(-1)
  const current: { check: SalesCheck; missing: string[] } = last
    ? salesCheck(sales, ms(last.counted_at), Number.POSITIVE_INFINITY)
    : { check: 'OFF', missing: [] }
  return {
    variances, checks, currentCheck: current.check, open: new Set(open.map((count) => Number(count.line_id))),
    view: {
      id: Number(row.id), code: row.code, name: row.name, category: row.category, baseUnit: row.base_unit,
      unitName: row.unit_name, unitContent: content, countsTenths: Boolean(row.counts_tenths), countCycle: row.count_cycle,
      minQuantity: min === null ? null : unitsFromMilli(min, content),
      vatRateBasisPoints: row.vat_rate_basis_points === null ? null : Number(row.vat_rate_basis_points),
      isActive: Boolean(row.is_active), version: Number(row.version),
      level: stockLevel(ledger.estimateMilli, min),
      due: Boolean(row.is_active) && countDue(row.count_cycle, last?.business_date ?? null, today),
      lastCount: last ? { id: Number(last.count_id), countedAt: iso(last.counted_at) } : null,
      lastUnitPriceVnd: latestUnitPriceVnd(movements.filter((movement) => movement.kind === 'RECEIPT').map((movement) => ({
        at: ms(movement.created_at), documentId: Number(movement.document_id),
        milli: Number(movement.quantity_milli), amountVnd: Number(movement.amount_vnd),
      })), content),
      // Chỉ người có `stock.variance.read` nhận hai trường này; thủ kho không được chép theo số đáng lẽ còn.
      ...(showVariance ? {
        estimate: ledger.estimateMilli === null ? null : unitsFromMilli(ledger.estimateMilli, content),
        openVariances: open.length,
        /** Số đáng lẽ còn đã trừ đủ hàng bán từ lần đếm gần nhất chưa. */
        salesCheck: current.check,
        missingRecipes: current.missing,
      } : {}),
    },
  }
}

export type StockItemView = ReturnType<typeof itemView>['view']

async function readItemRows(scope: Scope, executor: Executor, itemId?: number): Promise<ItemRow[]> {
  const [rows] = await executor.execute<ItemRow[]>(
    `SELECT id, code, name, category, base_unit, unit_name, unit_content, counts_tenths, count_cycle, min_quantity_milli,
            vat_rate_basis_points, is_active, version
       FROM stock_items WHERE organization_id = ? AND venue_id = ?${itemId === undefined ? '' : ' AND id = ?'}
      ORDER BY category, name, id`,
    [scope.organizationId, scope.venueId, ...(itemId === undefined ? [] : [itemId])])
  return rows
}

async function today(scope: Scope): Promise<string> {
  return getBusinessDate(applicationNow(), await getVenueShift(scope))
}

/** Sổ của mọi mặt hàng trong quán, kể cả hàng đã ẩn. */
async function readVenueLedgers(actor: AuthenticatedActor, showVariance: boolean) {
  const [rows, ledger, sales, date] = await Promise.all([
    readItemRows(actor, databasePool), readLedger(actor, databasePool), readVenueSales(actor, databasePool), today(actor),
  ])
  const counts = groupByItem(ledger.counts)
  const movements = groupByItem(ledger.movements)
  const ledgers = rows.map((row) => {
    const itemCounts = counts.get(Number(row.id)) ?? []
    return { counts: itemCounts, ...itemView(row, itemCounts, movements.get(Number(row.id)) ?? [], sales, date, showVariance) }
  })
  return {
    date, ledgers,
    /** Chỉ `true` khi mọi hàng đã đếm đều trừ đủ. Còn thiếu một công thức thì vẫn phải báo là tồn có thể cao hơn thật. */
    salesDeducted: sales.from !== null
      && ledgers.every(({ view, currentCheck }) => !view.isActive || view.lastCount === null || currentCheck === 'FULL'),
  }
}

export async function listStockItems(actor: AuthenticatedActor, showVariance: boolean) {
  const [{ date, ledgers, salesDeducted }, [tickets]] = await Promise.all([
    readVenueLedgers(actor, showVariance),
    databasePool.execute<(RowDataPacket & { total: string })[]>(
      `SELECT COUNT(*) AS total FROM preparation_tickets
        WHERE organization_id = ? AND venue_id = ? AND status IN ('SUBMITTED','ACCEPTED','PREPARING')
          AND item_count > cancelled_item_count`, [actor.organizationId, actor.venueId]),
  ])
  return {
    businessDate: date,
    salesDeducted,
    /** Bar/Bếp còn phiếu chưa xong: đếm lúc này dễ lệch. Chỉ cảnh báo. */
    unfinishedTickets: Number(tickets[0]?.total ?? 0),
    items: ledgers.map(({ view }) => view),
  }
}

/** Hàng đã dùng cho món bán, gộp theo từng khoảng giữa hai lần đếm của chính mặt hàng này. */
function salesEntries(usage: readonly ItemUsage[], counts: readonly CountRow[]) {
  const marks = counts.map((count) => ms(count.counted_at))
  type Group = { at: number; milli: number; dishes: Map<string, { name: string; made: number; milli: number }> }
  const groups = new Map<number, Group>()
  for (const { at, milli, dish, made } of usage) {
    const index = marks.findIndex((mark) => at <= mark)
    const group: Group = groups.get(index) ?? { at, milli: 0, dishes: new Map() }
    group.at = index === -1 ? Math.max(group.at, at) : marks[index]!
    group.milli += milli
    const line = group.dishes.get(dish) ?? { name: dish, made: 0, milli: 0 }
    line.made += made
    line.milli += milli
    group.dishes.set(dish, line)
    groups.set(index, group)
  }
  return [...groups.values()].map((group) => ({
    ...group, dishes: [...group.dishes.values()].sort((a, b) => b.milli - a.milli),
  }))
}

export async function getStockItem(actor: AuthenticatedActor, itemId: number, showVariance: boolean) {
  const row = (await readItemRows(actor, databasePool, itemId))[0]
  if (!row) throw new AppError(404, 'STOCK_ITEM_NOT_FOUND', 'Không tìm thấy mặt hàng này trong kho của quán.')
  const [ledger, sales] = await Promise.all([readLedger(actor, databasePool, itemId), readVenueSales(actor, databasePool)])
  const { view, variances, checks, currentCheck, open } =
    itemView(row, ledger.counts, ledger.movements, sales, await today(actor), showVariance)
  const units = (milli: number) => unitsFromMilli(milli, view.unitContent)
  const entries = [
    ...ledger.movements.map((movement) => ({
      type: movement.kind, id: Number(movement.document_id), at: iso(movement.effective_at), by: movement.created_by,
      quantity: units(signed(movement)), amountVnd: movement.amount_vnd === null ? null : Number(movement.amount_vnd),
      supplierName: movement.supplier_name, reason: movement.reason,
    })),
    ...ledger.counts.map((count) => {
      const lineId = Number(count.line_id)
      const line = variances.get(lineId)
      const value = (milli: number | null | undefined) => (milli === null || milli === undefined ? null : units(milli))
      return {
        type: 'COUNT' as const, id: Number(count.count_id), lineId, at: iso(count.counted_at), by: count.counted_by,
        quantity: units(Number(count.quantity_milli)),
        ...(showVariance ? {
          expected: value(line?.expectedMilli), variance: value(line?.varianceMilli), needsReview: open.has(lineId),
          reviewedAt: count.reviewed_at === null ? null : iso(count.reviewed_at), reviewNote: count.review_note,
          salesCheck: checks.get(lineId)?.check ?? null, missingRecipes: checks.get(lineId)?.missing ?? [],
        } : {}),
      }
    }),
    // Thủ kho không nhận dòng này: từ số đã bán suy ra được số đáng lẽ còn.
    ...(showVariance ? salesEntries(itemUsage(sales, itemId), ledger.counts).map((entry) => ({
      type: 'SALES' as const, at: new Date(entry.at).toISOString(), quantity: units(-entry.milli),
      dishes: entry.dishes.map((dish) => ({ name: dish.name, made: dish.made, quantity: units(dish.milli) })),
    })) : []),
  ]
  // Cùng thời điểm thì lần đếm đứng trên phiếu đã nằm trong nó (danh sách mới nhất trước).
  entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || Number(b.type === 'COUNT') - Number(a.type === 'COUNT'))
  return { salesDeducted: currentCheck === 'FULL', item: view, entries: entries.slice(0, 200) }
}

// ------------------------------------------------------------------ ghi --------------------------------------------------

interface LogEntry { action: string; entityType: string; entityId: number; before: number | null; after: number; setting: string }

/** `connection` là transaction của `idempotent()` khi có; lúc đó chính middleware commit hoặc rollback. */
async function writeStock<T>(
  actor: AuthenticatedActor, connection: PoolConnection | undefined,
  apply: (connection: PoolConnection) => Promise<{ result: T; log: LogEntry }>,
): Promise<T> {
  const own = connection === undefined
  const active = connection ?? await databasePool.getConnection()
  try {
    if (own) await active.beginTransaction()
    const [venues] = await active.execute<(RowDataPacket & { change_seq: string })[]>(
      "SELECT change_seq FROM venues WHERE organization_id = ? AND id = ? AND status = 'ACTIVE' FOR UPDATE",
      [actor.organizationId, actor.venueId])
    if (!venues[0]) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
    const { result, log } = await apply(active)
    const changeSeq = (BigInt(venues[0].change_seq) + 1n).toString()
    await active.execute(
      'UPDATE venues SET change_seq = ?, updated_at = UTC_TIMESTAMP(3) WHERE organization_id = ? AND id = ?',
      [changeSeq, actor.organizationId, actor.venueId])
    await active.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id, action,
         entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL', 0)`,
      [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId, actor.authSessionId ?? null,
        log.action, log.entityType, log.entityId, log.before, log.after, JSON.stringify([{ type: 'stock', setting: log.setting }])])
    if (own) await active.commit()
    return result
  } catch (error) {
    if (own) await active.rollback()
    throw error
  } finally {
    if (own) active.release()
  }
}

const isDuplicate = (error: unknown) => (error as { code?: unknown } | null)?.code === 'ER_DUP_ENTRY'
const codeTaken = (code: string) => new AppError(409, 'STOCK_CODE_TAKEN', `Quán đã có mặt hàng mang mã ${code}.`)
const stale = () => new AppError(409, 'VERSION_CONFLICT', 'Dữ liệu vừa được máy khác thay đổi. Hãy tải lại.')

export const vatDenied = () => new AppError(403, 'PERMISSION_DENIED', 'Tài khoản này không được khai mức VAT.')
const vatText = (rate: number | null) => (rate === null ? 'theo mức chung' : formatVatRate(rate))

const itemValues = (input: StockItemInput) => [
  input.code, input.name, input.category, input.baseUnit, input.unitName, input.unitContent, input.countsTenths ? 1 : 0,
  input.countCycle, input.minQuantity === null ? null : milliFromUnits(input.minQuantity, input.unitContent),
]

export async function insertStockItem(connection: Executor, actor: AuthenticatedActor, input: StockItemInput): Promise<number> {
  try {
    const [inserted] = await connection.execute<ResultSetHeader>(
      `INSERT INTO stock_items (code, name, category, base_unit, unit_name, unit_content, counts_tenths, count_cycle,
         min_quantity_milli, vat_rate_basis_points, organization_id, venue_id, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...itemValues(input), input.vatRateBasisPoints ?? null, actor.organizationId, actor.venueId, actor.userId])
    return inserted.insertId
  } catch (error) {
    if (isDuplicate(error)) throw codeTaken(input.code)
    throw error
  }
}

export const createStockItem = (actor: AuthenticatedActor, input: StockItemInput, connection?: PoolConnection) =>
  writeStock(actor, connection, async (active) => {
    const id = await insertStockItem(active, actor, input)
    return {
      result: { id, code: input.code },
      log: { action: 'STOCK_ITEM_CREATED', entityType: 'stock_item', entityId: id, before: null, after: 1, setting: `Thêm ${input.name}${input.vatRateBasisPoints ? ` · VAT ${vatText(input.vatRateBasisPoints)}` : ''}` },
    }
  })

/** `mayChangeVat`: có `stock.vat.manage`. Gửi lại đúng mức cũ thì không cần quyền đó. */
export const updateStockItem = (actor: AuthenticatedActor, itemId: number, input: StockItemUpdate, mayChangeVat: boolean) =>
  writeStock(actor, undefined, async (active) => {
    const before = (await readItemRows(actor, active, itemId))[0]
    if (!before) throw new AppError(404, 'STOCK_ITEM_NOT_FOUND', 'Không tìm thấy mặt hàng này trong kho của quán.')
    if (Number(before.version) !== input.version) throw stale()
    const vatBefore = before.vat_rate_basis_points === null ? null : Number(before.vat_rate_basis_points)
    const vat = input.vatRateBasisPoints === undefined ? vatBefore : input.vatRateBasisPoints
    if (vat !== vatBefore && !mayChangeVat) throw vatDenied()
    if (before.base_unit !== input.baseUnit || Number(before.unit_content) !== input.unitContent) {
      const [used] = await active.execute<RowDataPacket[]>(
        `(SELECT 1 FROM stock_document_lines WHERE venue_id = ? AND item_id = ? LIMIT 1)
         UNION ALL (SELECT 1 FROM stock_count_lines WHERE venue_id = ? AND item_id = ? LIMIT 1)
         UNION ALL (SELECT 1 FROM stock_recipe_lines WHERE venue_id = ? AND item_id = ? LIMIT 1)`,
        [actor.venueId, itemId, actor.venueId, itemId, actor.venueId, itemId])
      if (used.length) {
        throw new AppError(409, 'STOCK_UNIT_IN_USE', 'Mặt hàng đã có phiếu, lần đếm hoặc công thức nên không đổi được dung tích. Hãy ẩn nó và thêm mặt hàng mới.')
      }
    }
    try {
      await active.execute(
        `UPDATE stock_items SET code = ?, name = ?, category = ?, base_unit = ?, unit_name = ?, unit_content = ?, counts_tenths = ?,
           count_cycle = ?, min_quantity_milli = ?, vat_rate_basis_points = ?, is_active = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
         WHERE venue_id = ? AND id = ?`,
        [...itemValues(input), vat, input.isActive ? 1 : 0, actor.venueId, itemId])
    } catch (error) {
      if (isDuplicate(error)) throw codeTaken(input.code)
      throw error
    }
    const verb = Boolean(before.is_active) === input.isActive ? 'Sửa' : input.isActive ? 'Hiện lại' : 'Ẩn'
    return {
      result: { id: itemId, version: input.version + 1 },
      log: {
        action: 'STOCK_ITEM_UPDATED', entityType: 'stock_item', entityId: itemId, before: input.version, after: input.version + 1,
        setting: `${verb} ${input.name}${vat === vatBefore ? '' : ` · VAT ${vatText(vatBefore)} → ${vatText(vat)}`}`,
      },
    }
  })

/** Mặt hàng đang dùng của quán, theo id. Id của quán khác không có trong kết quả nên bị từ chối như không tồn tại. */
async function activeItems(actor: AuthenticatedActor, connection: PoolConnection, ids: number[]): Promise<Map<number, ItemRow>> {
  const items = new Map((await readItemRows(actor, connection)).filter((row) => row.is_active).map((row) => [Number(row.id), row]))
  if (ids.some((id) => !items.has(id))) {
    throw new AppError(422, 'STOCK_ITEM_UNAVAILABLE', 'Có mặt hàng không còn dùng trong kho của quán. Hãy tải lại danh sách.')
  }
  return items
}

interface LastCountRow extends RowDataPacket { item_id: string; count_id: string; counted_at: Date; business_date: string }

export const createStockDocument = (actor: AuthenticatedActor, input: DocumentInput, connection?: PoolConnection) =>
  writeStock(actor, connection, async (active) => {
    const now = applicationNow().getTime()
    const businessDate = await today(actor)
    const items = await activeItems(actor, active, input.lines.map((line) => line.itemId))
    const [lastRows] = await active.execute<LastCountRow[]>(
      `SELECT l.item_id, c.id AS count_id, c.counted_at, DATE_FORMAT(c.business_date, '%Y-%m-%d') AS business_date
         FROM stock_counts AS c JOIN stock_count_lines AS l ON l.venue_id = c.venue_id AND l.count_id = c.id
        WHERE c.organization_id = ? AND c.venue_id = ? AND c.voided_at IS NULL ORDER BY c.counted_at, c.id`,
      [actor.organizationId, actor.venueId])
    // Dòng sau ghi đè dòng trước nên còn lại đúng lần đếm gần nhất.
    const lastCounts = new Map(lastRows.map((row) => [Number(row.item_id), row]))

    const unanswered: { itemId: number; itemName: string; lastCountId: number; countedAt: string }[] = []
    const lines = input.lines.map((line) => {
      const last = lastCounts.get(line.itemId)
      const milli = milliFromUnits(line.quantity, Number(items.get(line.itemId)!.unit_content))
      if (!last) {
        if (line.timing) throw stale()
        return { ...line, milli, at: now }
      }
      const countedAt = ms(last.counted_at)
      if (line.timing && line.timing.lastCountId !== Number(last.count_id)) throw stale()
      if (!line.timing && (last.business_date === businessDate || now - countedAt < 86_400_000)) {
        unanswered.push({
          itemId: line.itemId, itemName: items.get(line.itemId)!.name, lastCountId: Number(last.count_id), countedAt: iso(last.counted_at),
        })
      }
      return { ...line, milli, at: line.timing?.answer === 'BEFORE_LAST_COUNT' ? countedAt : Math.max(now, countedAt + 1) }
    })
    if (unanswered.length) {
      throw new AppError(409, 'STOCK_TIMING_REQUIRED',
        'Có mặt hàng vừa được đếm. Cần cho biết hàng này vào, ra trước hay sau lần đếm đó.', { items: unanswered })
    }

    const [inserted] = await active.execute<ResultSetHeader>(
      `INSERT INTO stock_documents (organization_id, venue_id, kind, business_date, supplier_name, reason, created_by_user_id,
         created_by_membership_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [actor.organizationId, actor.venueId, input.kind, businessDate, input.supplierName, input.reason, actor.userId,
        actor.membershipId, new Date(now)])
    for (const [index, line] of lines.entries()) {
      await active.execute(
        `INSERT INTO stock_document_lines (venue_id, document_id, line_no, item_id, quantity_milli, amount_vnd, effective_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [actor.venueId, inserted.insertId, index + 1, line.itemId, line.milli, line.amountVnd, new Date(line.at)])
    }
    const kind = { RECEIPT: 'Nhập', WASTE: 'Ghi hao', OTHER_OUT: 'Xuất khác' }[input.kind]
    return {
      result: { id: inserted.insertId },
      log: {
        action: 'STOCK_DOCUMENT_CREATED', entityType: 'stock_document', entityId: inserted.insertId, before: null, after: 1,
        setting: `${kind} ${lines.length} mặt hàng`,
      },
    }
  })

export const submitStockCount = (actor: AuthenticatedActor, input: CountInput, connection?: PoolConnection) =>
  writeStock(actor, connection, async (active) => {
    const items = await activeItems(actor, active, input.lines.map((line) => line.itemId))
    const whole = input.lines.find((line) => line.openTenths > 0 && !items.get(line.itemId)!.counts_tenths)
    if (whole) throw new AppError(422, 'STOCK_TENTHS_NOT_ALLOWED', `${items.get(whole.itemId)!.name} chỉ đếm số nguyên.`)
    // Không bao giờ trùng hay lùi trước một mốc đã ghi, kể cả khi hai lần ghi rơi vào cùng mili giây.
    const [marks] = await active.execute<(RowDataPacket & { counted: Date | null; moved: Date | null })[]>(
      `SELECT (SELECT MAX(counted_at) FROM stock_counts WHERE organization_id = ? AND venue_id = ?) AS counted,
              (SELECT MAX(effective_at) FROM stock_document_lines WHERE venue_id = ?) AS moved`,
      [actor.organizationId, actor.venueId, actor.venueId])
    const countedAt = Math.max(
      applicationNow().getTime(), marks[0]?.counted ? ms(marks[0].counted) + 1 : 0, marks[0]?.moved ? ms(marks[0].moved) : 0)
    const [inserted] = await active.execute<ResultSetHeader>(
      `INSERT INTO stock_counts (organization_id, venue_id, business_date, counted_at, note, counted_by_user_id, counted_by_membership_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [actor.organizationId, actor.venueId, await today(actor), new Date(countedAt), input.note, actor.userId, actor.membershipId])
    for (const line of input.lines) {
      const content = Number(items.get(line.itemId)!.unit_content)
      await active.execute(
        `INSERT INTO stock_count_lines (venue_id, count_id, item_id, full_units, open_tenths, quantity_milli) VALUES (?, ?, ?, ?, ?, ?)`,
        [actor.venueId, inserted.insertId, line.itemId, line.fullUnits, line.openTenths,
          milliFromUnits(line.fullUnits + line.openTenths / 10, content)])
    }
    return {
      result: { id: inserted.insertId, countedAt: new Date(countedAt).toISOString() },
      log: {
        action: 'STOCK_COUNT_SUBMITTED', entityType: 'stock_count', entityId: inserted.insertId, before: null, after: 1,
        setting: `Đếm ${input.lines.length} mặt hàng`,
      },
    }
  })

const VOIDABLE = {
  document: { table: 'stock_documents', entityType: 'stock_document', action: 'STOCK_DOCUMENT_VOIDED', label: 'phiếu', code: 'STOCK_DOCUMENT' },
  count: { table: 'stock_counts', entityType: 'stock_count', action: 'STOCK_COUNT_VOIDED', label: 'lần đếm', code: 'STOCK_COUNT' },
} as const

export const voidStockEntry = (
  actor: AuthenticatedActor, kind: keyof typeof VOIDABLE, id: number, input: { version: number; reason: string },
) => writeStock(actor, undefined, async (active) => {
  const target = VOIDABLE[kind]
  const [rows] = await active.execute<(RowDataPacket & { version: number; voided_at: Date | null })[]>(
    `SELECT version, voided_at FROM ${target.table} WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, id])
  if (!rows[0]) throw new AppError(404, `${target.code}_NOT_FOUND`, `Không tìm thấy ${target.label} này trong kho của quán.`)
  if (rows[0].voided_at !== null) throw new AppError(409, `${target.code}_ALREADY_VOIDED`, `Một máy khác đã hủy ${target.label} này.`)
  if (Number(rows[0].version) !== input.version) throw stale()
  await active.execute(
    `UPDATE ${target.table} SET voided_at = ?, voided_by_user_id = ?, void_reason = ?, version = version + 1 WHERE venue_id = ? AND id = ?`,
    [applicationNow(), actor.userId, input.reason, actor.venueId, id])
  return {
    result: { id },
    log: {
      action: target.action, entityType: target.entityType, entityId: id, before: input.version, after: input.version + 1,
      setting: `Hủy ${target.label} #${id}`,
    },
  }
})

export const reviewStockVariance = (
  actor: AuthenticatedActor, lineId: number, input: { varianceSeen: number; note: string | null },
) => writeStock(actor, undefined, async (active) => {
  const [rows] = await active.execute<(RowDataPacket & { item_id: string; count_id: string })[]>(
    `SELECT l.item_id, l.count_id FROM stock_count_lines AS l JOIN stock_counts AS c ON c.venue_id = l.venue_id AND c.id = l.count_id
      WHERE c.organization_id = ? AND c.venue_id = ? AND l.id = ? AND c.voided_at IS NULL`,
    [actor.organizationId, actor.venueId, lineId])
  if (!rows[0]) throw new AppError(404, 'STOCK_COUNT_NOT_FOUND', 'Không tìm thấy lần đếm này trong kho của quán.')
  const itemId = Number(rows[0].item_id)
  const item = (await readItemRows(actor, active, itemId))[0]!
  const ledger = await readLedger(actor, active, itemId)
  const sales = await readVenueSales(actor, active)
  const variance = itemView(item, ledger.counts, ledger.movements, sales, await today(actor), true).variances.get(lineId)?.varianceMilli ?? null
  if (variance === null) throw new AppError(409, 'STOCK_VARIANCE_UNKNOWN', 'Lần đếm đầu kỳ chưa có số lệch để xem.')
  // Số vừa đổi vì có phiếu bổ sung: người duyệt phải nhìn thấy số mới trước.
  if (unitsFromMilli(variance, Number(item.unit_content)) !== input.varianceSeen) throw stale()
  await active.execute(
    `UPDATE stock_count_lines SET reviewed_at = ?, reviewed_by_user_id = ?, reviewed_variance_milli = ?, review_note = ?
      WHERE venue_id = ? AND id = ?`,
    [applicationNow(), actor.userId, variance, input.note, actor.venueId, lineId])
  return {
    result: { lineId },
    log: {
      action: 'STOCK_VARIANCE_REVIEWED', entityType: 'stock_count', entityId: Number(rows[0].count_id), before: null, after: 1,
      setting: `Đã xem số lệch của ${item.name}`,
    },
  }
})

// ------------------------------------------------------------ danh sách phiếu --------------------------------------------

export async function listStockHistory(actor: AuthenticatedActor) {
  const scope = [actor.organizationId, actor.venueId]
  const [documents] = await databasePool.execute<(RowDataPacket & {
    id: string; kind: DocumentKind; created_at: Date; supplier_name: string | null; reason: string | null; created_by: string
    voided_at: Date | null; void_reason: string | null; version: number
  })[]>(
    `SELECT d.id, d.kind, d.created_at, d.supplier_name, d.reason, u.display_name AS created_by, d.voided_at, d.void_reason, d.version
       FROM stock_documents AS d JOIN users AS u ON u.id = d.created_by_user_id
      WHERE d.organization_id = ? AND d.venue_id = ? ORDER BY d.id DESC LIMIT 50`, scope)
  const [counts] = await databasePool.execute<(RowDataPacket & {
    id: string; counted_at: Date; note: string | null; counted_by: string; voided_at: Date | null; void_reason: string | null; version: number
  })[]>(
    `SELECT c.id, c.counted_at, c.note, u.display_name AS counted_by, c.voided_at, c.void_reason, c.version
       FROM stock_counts AS c JOIN users AS u ON u.id = c.counted_by_user_id
      WHERE c.organization_id = ? AND c.venue_id = ? ORDER BY c.id DESC LIMIT 50`, scope)
  const [suppliers] = await databasePool.execute<(RowDataPacket & { supplier_name: string })[]>(
    `SELECT supplier_name FROM stock_documents
      WHERE organization_id = ? AND venue_id = ? AND supplier_name IS NOT NULL GROUP BY supplier_name ORDER BY MAX(id) DESC LIMIT 30`, scope)

  const linesOf = async (table: 'stock_document_lines' | 'stock_count_lines', parent: string, ids: string[], amount: string) => {
    const groups = new Map<number, { itemId: number; itemName: string; unitName: string; quantity: number; amountVnd: number | null }[]>()
    if (!ids.length) return groups
    const [rows] = await databasePool.execute<(RowDataPacket & {
      parent_id: string; item_id: string; name: string; unit_name: string; unit_content: number; quantity_milli: string; amount_vnd: string | null
    })[]>(
      `SELECT l.${parent} AS parent_id, l.item_id, i.name, i.unit_name, i.unit_content, l.quantity_milli, ${amount} AS amount_vnd
         FROM ${table} AS l JOIN stock_items AS i ON i.venue_id = l.venue_id AND i.id = l.item_id
        WHERE l.venue_id = ? AND l.${parent} IN (${ids.map(() => '?').join(', ')}) ORDER BY l.id`, [actor.venueId, ...ids])
    for (const row of rows) {
      const line = {
        itemId: Number(row.item_id), itemName: row.name, unitName: row.unit_name,
        quantity: unitsFromMilli(Number(row.quantity_milli), Number(row.unit_content)),
        amountVnd: row.amount_vnd === null ? null : Number(row.amount_vnd),
      }
      groups.set(Number(row.parent_id), [...(groups.get(Number(row.parent_id)) ?? []), line])
    }
    return groups
  }
  const [documentLines, countLines] = await Promise.all([
    linesOf('stock_document_lines', 'document_id', documents.map((row) => row.id), 'l.amount_vnd'),
    linesOf('stock_count_lines', 'count_id', counts.map((row) => row.id), 'NULL'),
  ])
  return {
    suppliers: suppliers.map((row) => row.supplier_name),
    documents: documents.map((row) => ({
      id: Number(row.id), kind: row.kind, createdAt: iso(row.created_at), createdBy: row.created_by, supplierName: row.supplier_name,
      reason: row.reason, voidedAt: row.voided_at === null ? null : iso(row.voided_at), voidReason: row.void_reason,
      version: Number(row.version), lines: documentLines.get(Number(row.id)) ?? [],
    })),
    counts: counts.map((row) => ({
      id: Number(row.id), countedAt: iso(row.counted_at), countedBy: row.counted_by, note: row.note,
      voidedAt: row.voided_at === null ? null : iso(row.voided_at), voidReason: row.void_reason,
      version: Number(row.version), lines: countLines.get(Number(row.id)) ?? [],
    })),
  }
}

/** Tồn của một quán cho màn Tổng kho. Người gọi phải đã kiểm `stock.variance.read` tại chính quán đó. */
export async function readVenueInventory(actor: AuthenticatedActor): Promise<VenueInventory> {
  const [venues] = await databasePool.execute<(RowDataPacket & { name: string })[]>(
    'SELECT name FROM venues WHERE organization_id = ? AND id = ?', [actor.organizationId, actor.venueId])
  const { items, salesDeducted } = await listStockItems(actor, true)
  return {
    venueId: actor.venueId, venueName: venues[0]?.name ?? '', salesDeducted,
    items: items.filter((item) => item.isActive)
      .map((item) => ({ ...item, estimate: item.estimate ?? null, openVariances: item.openVariances ?? 0 })),
  }
}

/**
 * OPEN: cần hỏi lại. REVIEWED: đã có người xem đúng số này. INCONCLUSIVE: đếm thiếu nhưng chưa trừ đủ hàng đã bán.
 * SMALL: nhỏ hơn mức người đếm phân biệt được.
 */
export type VarianceStatus = 'OPEN' | 'REVIEWED' | 'INCONCLUSIVE' | 'SMALL'

/**
 * Mọi lần đếm khác sổ của một quán trong `days` ngày kinh doanh gần nhất. Gồm cả hàng đã ẩn: ẩn một mặt hàng không được
 * làm mất số lệch của nó. Người gọi phải đã kiểm `stock.variance.read` tại chính quán đó.
 */
export async function readVenueVariances(actor: AuthenticatedActor, days: number) {
  const [[venues], { date, ledgers, salesDeducted }] = await Promise.all([
    databasePool.execute<(RowDataPacket & { name: string })[]>(
      'SELECT name FROM venues WHERE organization_id = ? AND id = ?', [actor.organizationId, actor.venueId]),
    readVenueLedgers(actor, true),
  ])
  const first = new Date(Date.parse(`${date}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10)
  let olderOpen = 0
  const rows = ledgers.flatMap(({ view, counts, variances, checks, open }) => counts.flatMap((count) => {
    const lineId = Number(count.line_id)
    const line = variances.get(lineId)
    const milli = line?.varianceMilli ?? null
    if (!line || milli === null || milli === 0) return []
    if (count.business_date < first) {
      if (open.has(lineId)) olderOpen += 1
      return []
    }
    const check = checks.get(lineId) ?? { check: 'OFF' as const, missing: [] }
    const reviewed = count.reviewed_at !== null && Number(count.reviewed_variance_milli) === milli
    const status: VarianceStatus = open.has(lineId) ? 'OPEN'
      : reviewed ? 'REVIEWED'
        : milli < 0 && check.check !== 'FULL' ? 'INCONCLUSIVE' : 'SMALL'
    const units = (value: number) => unitsFromMilli(value, view.unitContent)
    return [{
      venueId: actor.venueId, itemId: view.id, lineId, code: view.code, name: view.name, category: view.category,
      unitName: view.unitName, isActive: view.isActive, countedAt: iso(count.counted_at), countedBy: count.counted_by,
      counted: units(Number(count.quantity_milli)), expected: units(line.expectedMilli ?? 0), variance: units(milli),
      lastUnitPriceVnd: view.lastUnitPriceVnd, salesCheck: check.check, missingRecipes: check.missing, status,
    }]
  }))
  return {
    venue: { venueId: actor.venueId, venueName: venues[0]?.name ?? '', salesDeducted, olderOpen },
    rows,
  }
}
