/**
 * Đợt 4 — đơn chờ leader duyệt (migration 0107).
 *
 * Đơn chờ nằm ở bảng riêng. Chỉ `approvePendingOrder` mới sinh ra `sales_orders`, bằng chính `placeOrder` của đơn gửi thẳng,
 * trong cùng transaction với việc đổi trạng thái đơn chờ. Vì vậy bill, kho, báo cáo, Bar/Bếp và máy in không phải biết tới
 * bảng này, và không có lúc nào đơn đã duyệt mà món chưa tới quầy.
 *
 * Ai duyệt được: leader đang giữ khu CÓ BÀN ĐÓ LÚC NÀY, hoặc người được giao thay trong ngày. Quản lý muốn duyệt thì giao khu
 * lại. Khu đọc từ bàn khách đang ngồi, không chép vào đơn, nên chuyển bàn là đơn tự sang leader mới.
 *
 * Thứ tự khoá: `visits` → `pending_orders` → `sales_orders` → dòng → phiếu → `venues`. Khoá `visits` luôn là câu ĐẦU TIÊN của
 * transaction: câu đọc thường đầu tiên mở ảnh chụp dữ liệu, chờ khoá xong mới đọc thì thấy đúng những gì vừa lưu.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { inTransaction } from '../bills/transaction.js'
import type { MenuUnitCode } from '../menu/menu.model.js'
import { isServiceManager, serviceBusinessDate, zonesLedBy } from '../service-teams/service-team.repository.js'
import { clearBillRequest } from '../tables/visit-bill-request.repository.js'
import { bumpVenueChangeSequence } from '../tables/waiter-visit-phase.repository.js'
import type { QueryExecutor, VenueScope } from '../venues/venue-config.js'
import { LEADER_ORDERS_KEY, leaderOrdersEnabled } from './leader-orders.settings.js'
import type {
  MenuPriceChange, MenuUnavailableVariant, PendingOrderView, PlacedWaiterOrder, PreparationStation, WaiterOrderDetail,
  WaiterOrderInput, WaiterOrderLineInput, WaitingOrderSummary,
} from './order.model.js'
import {
  inspectLines, lockOrderableVisit, placeOrder, readCatalogRows, resolveLines, type CatalogRow, type OrderAttribution, type VisitRow,
} from './order.repository.js'
import { createPendingOrderNotification } from './staff-notification.repository.js'

export const MAX_PENDING_REASON_LENGTH = 200

type PendingStatus = PendingOrderView['status']

export type SubmitResult =
  | { kind: 'PLACED'; order: PlacedWaiterOrder }
  | { kind: 'WAITING'; pendingOrder: PendingOrderView; billRequestCleared: boolean }

export type ExpireReason = 'PAID' | 'VISIT_CLOSED' | 'SHIFT_END'
const EXPIRE_TEXT: Record<ExpireReason, string> = {
  PAID: 'Bàn đã thanh toán',
  VISIT_CLOSED: 'Bàn đã trả',
  SHIFT_END: 'Hết ca',
}

const dateOnly = (value: Date | string): string => (value instanceof Date ? value.toISOString() : value).slice(0, 10)
const isoDateTime = (value: Date | string): string => (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()

const notZoneLeader = () =>
  new AppError(403, 'NOT_ZONE_LEADER', 'Chỉ leader đang giữ khu của bàn này mới duyệt hoặc huỷ được đơn.')

interface SeatRow extends RowDataPacket {
  visit_id: number
  table_code: string
  zone_code: string
  kind: string
}

/** Bàn khách đang ngồi cùng khu của nó, gom theo lượt khách. */
export async function readSeats(scope: VenueScope, visitIds: readonly number[], executor: QueryExecutor): Promise<Map<number, SeatRow[]>> {
  const seats = new Map<number, SeatRow[]>()
  if (!visitIds.length) return seats
  const [rows] = await executor.execute<SeatRow[]>(
    `SELECT a.visit_id, t.code AS table_code, z.code AS zone_code, t.kind
     FROM table_allocations AS a
     JOIN dining_tables AS t ON t.venue_id = a.venue_id AND t.id = a.table_id
     JOIN zones AS z ON z.venue_id = t.venue_id AND z.id = t.zone_id
     WHERE a.venue_id = ? AND a.visit_id IN (${visitIds.map(() => '?').join(', ')})
       AND a.kind = 'USAGE' AND a.released_at IS NULL
     ORDER BY t.code`,
    [scope.venueId, ...visitIds],
  )
  for (const row of rows) seats.set(Number(row.visit_id), [...(seats.get(Number(row.visit_id)) ?? []), row])
  return seats
}

/** Đơn này đi thẳng dưới danh nghĩa nào, hay `null` nếu phải chờ. */
async function directAttribution(
  connection: PoolConnection, actor: AuthenticatedActor, visitId: number,
): Promise<OrderAttribution | null> {
  if (!await leaderOrdersEnabled(actor, connection)) return {}
  const seats = (await readSeats(actor, [visitId], connection)).get(visitId) ?? []
  // Khách đứng không gắn với khu nào nên không có leader để chờ.
  if (seats.some((seat) => seat.kind === 'SOCIAL')) return {}
  const led = await zonesLedBy(actor, await serviceBusinessDate(actor, connection), connection)
  if (seats.some((seat) => led.includes(seat.zone_code)) || await isServiceManager(actor, connection)) {
    return { approval: { kind: 'SELF', byUserId: actor.userId } }
  }
  return null
}

/** Một lần bấm "Gửi đơn": ra đơn thật, hoặc ra đơn chờ leader của khu. */
export async function submitWaiterOrder(
  actor: AuthenticatedActor, input: WaiterOrderInput & { acceptsPending: boolean }, transaction?: PoolConnection,
): Promise<SubmitResult> {
  return inTransaction(transaction, async (connection) => {
    const visit = await lockOrderableVisit(connection, actor, input.visitId)
    const direct = await directAttribution(connection, actor, input.visitId)
    if (direct) {
      const order = await placeOrder(connection, actor, visit, input, direct)
      return { kind: 'PLACED', order: { ...order, billRequestCleared: await clearBillRequest(connection, actor, input.visitId) } }
    }
    if (!input.acceptsPending) {
      // Bản web cũ tưởng 2xx nào cũng là "đã tới quầy". Từ chối trước khi ghi, để không đơn nào nằm chờ mà không ai biết.
      throw new AppError(409, 'APP_UPDATE_REQUIRED', 'Tải lại ứng dụng rồi gửi lại đơn.')
    }
    const id = await insertPendingOrder(connection, actor, visit, input)
    const billRequestCleared = await clearBillRequest(connection, actor, input.visitId)
    await bumpVenueChangeSequence(connection, actor)
    await assertStillEnabled(connection, actor)
    return { kind: 'WAITING', pendingOrder: await readPendingOrder(connection, actor, id), billRequestCleared }
  })
}

/**
 * Đang giữ khoá `venues`, cũng là khoá mà việc tắt công tắc phải giữ. Quản lý vừa tắt xong trong lúc đơn này chờ khoá thì đơn
 * không được nằm lại: không còn màn nào để duyệt nó.
 */
async function assertStillEnabled(connection: PoolConnection, actor: AuthenticatedActor): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { value: unknown })[]>(
    'SELECT `value` FROM venue_settings WHERE organization_id = ? AND venue_id = ? AND `key` = ? FOR SHARE',
    [actor.organizationId, actor.venueId, LEADER_ORDERS_KEY],
  )
  const raw = rows[0]?.value
  const value = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { enabled?: unknown } | undefined
  if (value?.enabled !== true) {
    throw new AppError(409, 'LEADER_ORDERS_CHANGED', 'Quán vừa tắt duyệt đơn. Gửi lại đơn để món tới thẳng quầy.')
  }
}

async function insertPendingOrder(
  connection: PoolConnection, actor: AuthenticatedActor, visit: VisitRow, input: WaiterOrderInput,
): Promise<number> {
  const resolved = resolveLines(input.lines, await readCatalogRows(connection, actor, input.lines.map((line) => line.variantId)))
  const [created] = await connection.execute<ResultSetHeader>(
    `INSERT INTO pending_orders
       (organization_id, venue_id, visit_id, business_date, ordered_by_user_id, ordered_by_membership_id, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, Number(visit.id), dateOnly(visit.business_date), actor.userId, actor.membershipId,
      input.idempotencyKey],
  )
  for (const [index, line] of resolved.entries()) {
    await connection.execute(
      `INSERT INTO pending_order_lines
         (venue_id, pending_order_id, line_no, menu_item_variant_id, price_id, price_version, item_name, variant_display_name,
          unit_code, preparation_station, unit_price_vnd, quantity, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [actor.venueId, created.insertId, index + 1, line.input.variantId, line.priceId, line.priceVersion, line.row.item_name,
        line.row.variant_display_name, line.row.unit_code, line.row.preparation_station, line.unitPriceVnd, line.input.quantity,
        line.input.note ?? null],
    )
  }
  await recordPendingOrder(connection, actor, 'PENDING_ORDER_SUBMITTED', created.insertId, 1, null, {
    visitId: Number(visit.id),
    itemCount: resolved.reduce((total, line) => total + line.input.quantity, 0),
    totalAmountVnd: resolved.reduce((total, line) => total + line.unitPriceVnd * line.input.quantity, 0),
  })
  return created.insertId
}

/** Nhật ký chỉ có mã, số lượng, tiền và lý do quyết định; không bao giờ có ghi chú món. */
async function recordPendingOrder(
  connection: PoolConnection, actor: AuthenticatedActor | VenueScope, action: string, id: number, versionAfter: number,
  reason: string | null, change: Record<string, unknown>,
): Promise<void> {
  const user = 'userId' in actor ? actor : null
  await connection.execute(
    `INSERT INTO operation_log
       (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id, action, entity_type,
        entity_id, entity_version_before, entity_version_after, changes, reason_code, reason_note, is_undoable)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_order', ?, ?, ?, CAST(? AS JSON), ?, ?, 0)`,
    [actor.organizationId, actor.venueId, user ? 'USER' : 'SYSTEM', user?.userId ?? null, user?.membershipId ?? null,
      user?.authSessionId ?? null, action, id, versionAfter === 1 ? null : versionAfter - 1, versionAfter,
      JSON.stringify([{ type: action.toLowerCase(), ...change }]), user ? 'MANUAL' : 'AUTO', reason],
  )
}

interface PendingRow extends RowDataPacket {
  id: number
  version: number
  status: PendingStatus
  visit_id: number
  ordered_by_user_id: number
  ordered_by_name: string
  submitted_at: Date | string
  decided_by_name: string | null
  decided_at: Date | string | null
  reason: string | null
  order_id: number | null
}

interface PendingLineRow extends RowDataPacket {
  pending_order_id: number
  line_no: number
  menu_item_variant_id: number
  price_id: number
  price_version: number
  item_name: string
  variant_display_name: string
  unit_code: MenuUnitCode
  preparation_station: PreparationStation
  unit_price_vnd: string | number
  quantity: number
  approved_quantity: number | null
  drop_reason: string | null
  note: string | null
}

async function readLines(scope: VenueScope, ids: readonly number[], executor: QueryExecutor): Promise<PendingLineRow[]> {
  if (!ids.length) return []
  const [rows] = await executor.execute<PendingLineRow[]>(
    `SELECT pending_order_id, line_no, menu_item_variant_id, price_id, price_version, item_name, variant_display_name, unit_code,
       preparation_station, unit_price_vnd, quantity, approved_quantity, drop_reason, note
     FROM pending_order_lines WHERE venue_id = ? AND pending_order_id IN (${ids.map(() => '?').join(', ')})
     ORDER BY pending_order_id, line_no`,
    [scope.venueId, ...ids],
  )
  return rows
}

const lineInput = (row: PendingLineRow, quantity = row.quantity): WaiterOrderLineInput => ({
  variantId: Number(row.menu_item_variant_id),
  priceId: Number(row.price_id),
  priceVersion: Number(row.price_version),
  quantity,
  ...(row.note ? { note: row.note } : {}),
})

/** Đơn cũ nhất đứng trước. */
async function readPendingOrders(
  executor: QueryExecutor, actor: AuthenticatedActor, where: string, values: (string | number)[],
): Promise<PendingOrderView[]> {
  const [rows] = await executor.execute<PendingRow[]>(
    `SELECT p.id, p.version, p.status, p.visit_id, p.ordered_by_user_id, ou.display_name AS ordered_by_name, p.submitted_at,
       du.display_name AS decided_by_name, p.decided_at, p.reason, p.order_id
     FROM pending_orders AS p
     JOIN users AS ou ON ou.id = p.ordered_by_user_id
     LEFT JOIN users AS du ON du.id = p.decided_by_user_id
     WHERE p.organization_id = ? AND p.venue_id = ? AND ${where}
     ORDER BY p.submitted_at, p.id`,
    [actor.organizationId, actor.venueId, ...values],
  )
  if (!rows.length) return []
  const lines = await readLines(actor, rows.map((row) => Number(row.id)), executor)
  const seats = await readSeats(actor, [...new Set(rows.map((row) => Number(row.visit_id)))], executor)
  const led = await zonesLedBy(actor, await serviceBusinessDate(actor, executor), executor)
  const waiting = new Set(rows.filter((row) => row.status === 'WAITING').map((row) => Number(row.id)))
  const variantIds = [...new Set(lines.filter((line) => waiting.has(Number(line.pending_order_id)))
    .map((line) => Number(line.menu_item_variant_id)))]
  const catalog = variantIds.length ? await readCatalogRows(executor, actor, variantIds, false) : new Map<number, CatalogRow>()

  return rows.map((row): PendingOrderView => {
    const id = Number(row.id)
    const own = lines.filter((line) => Number(line.pending_order_id) === id)
    const seated = seats.get(Number(row.visit_id)) ?? []
    const zoneCodes = [...new Set(seated.map((seat) => seat.zone_code))]
    const isWaiting = row.status === 'WAITING'
    const inspected = isWaiting ? inspectLines(own.map((line) => lineInput(line)), catalog) : null
    const warnings: { variants: MenuUnavailableVariant[]; changes: MenuPriceChange[] } =
      { variants: inspected?.variants ?? [], changes: inspected?.changes ?? [] }
    return {
      id,
      version: row.version,
      status: row.status,
      visitId: Number(row.visit_id),
      tableCodes: seated.map((seat) => seat.table_code),
      zoneCodes,
      orderedByUserId: Number(row.ordered_by_user_id),
      orderedByDisplayName: row.ordered_by_name,
      submittedAt: isoDateTime(row.submitted_at),
      itemCount: own.reduce((total, line) => total + line.quantity, 0),
      totalAmountVnd: own.reduce((total, line) => total + Number(line.unit_price_vnd) * line.quantity, 0),
      lines: own.map((line) => ({
        lineNo: line.line_no,
        variantId: Number(line.menu_item_variant_id),
        itemName: line.item_name,
        variantDisplayName: line.variant_display_name,
        unitCode: line.unit_code,
        preparationStation: line.preparation_station,
        unitPriceVnd: Number(line.unit_price_vnd),
        quantity: line.quantity,
        approvedQuantity: line.approved_quantity,
        dropReason: line.drop_reason,
        note: line.note,
      })),
      canDecide: isWaiting && zoneCodes.some((zone) => led.includes(zone)),
      canWithdraw: isWaiting && Number(row.ordered_by_user_id) === actor.userId,
      warnings,
      decidedByDisplayName: row.decided_by_name,
      decidedAt: row.decided_at === null ? null : isoDateTime(row.decided_at),
      reason: row.reason,
      orderId: row.order_id === null ? null : Number(row.order_id),
    }
  })
}

async function readPendingOrder(connection: PoolConnection, actor: AuthenticatedActor, id: number): Promise<PendingOrderView> {
  return (await readPendingOrders(connection, actor, 'p.id = ?', [id]))[0]!
}

/** Chỉ đơn còn đang chờ. `mine`: đơn mình gửi; `zone`: đơn ở khu mình đang giữ; `visitId`: đơn của một lượt khách. */
export async function listPendingOrders(
  actor: AuthenticatedActor, scope: 'mine' | 'zone' | { visitId: number },
): Promise<PendingOrderView[]> {
  if (scope === 'mine') return readPendingOrders(databasePool, actor, "p.status = 'WAITING' AND p.ordered_by_user_id = ?", [actor.userId])
  if (scope !== 'zone') return readPendingOrders(databasePool, actor, "p.status = 'WAITING' AND p.visit_id = ?", [scope.visitId])
  const zones = await zonesLedBy(actor, await serviceBusinessDate(actor))
  if (!zones.length) return []
  return readPendingOrders(databasePool, actor,
    `p.status = 'WAITING' AND EXISTS (SELECT 1 FROM table_allocations AS a
       JOIN dining_tables AS t ON t.venue_id = a.venue_id AND t.id = a.table_id
       JOIN zones AS z ON z.venue_id = t.venue_id AND z.id = t.zone_id
       WHERE a.venue_id = p.venue_id AND a.visit_id = p.visit_id AND a.kind = 'USAGE' AND a.released_at IS NULL
         AND z.code IN (${zones.map(() => '?').join(', ')}))`, zones)
}

const DECIDED_TEXT: Record<Exclude<PendingStatus, 'WAITING'>, string> = {
  APPROVED: 'đã được duyệt',
  CANCELLED: 'đã bị huỷ',
  WITHDRAWN: 'đã được rút lại',
  EXPIRED: 'đã tự huỷ',
}

interface LockedPending {
  visitId: number
  orderedBy: { userId: number; membershipId: number }
}

/** Khoá lượt khách rồi khoá đơn chờ, và chắc rằng đơn còn chờ đúng bản mà người bấm đang nhìn. */
async function lockPendingOrder(
  connection: PoolConnection, actor: AuthenticatedActor, input: { id: number; expectedVersion: number },
  lockVisit: (visitId: number) => Promise<unknown>,
): Promise<LockedPending> {
  // Lượt khách của một đơn không bao giờ đổi, nên đọc mã trước bằng kết nối riêng là an toàn.
  const [found] = await committedReadPool.execute<(RowDataPacket & { visit_id: number })[]>(
    'SELECT visit_id FROM pending_orders WHERE organization_id = ? AND venue_id = ? AND id = ?',
    [actor.organizationId, actor.venueId, input.id],
  )
  if (!found[0]) throw new AppError(404, 'PENDING_ORDER_NOT_FOUND', 'Không tìm thấy đơn chờ.')
  const visitId = Number(found[0].visit_id)
  await lockVisit(visitId)
  const [rows] = await connection.execute<(RowDataPacket & {
    status: PendingStatus; version: number; ordered_by_user_id: number; ordered_by_membership_id: number
  })[]>(
    `SELECT status, version, ordered_by_user_id, ordered_by_membership_id FROM pending_orders
     WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, input.id],
  )
  const pending = rows[0]!
  if (pending.status !== 'WAITING') {
    throw new AppError(409, 'PENDING_ORDER_DECIDED', `Đơn này ${DECIDED_TEXT[pending.status]}.`, { status: pending.status })
  }
  if (pending.version !== input.expectedVersion) {
    throw new AppError(409, 'VERSION_CONFLICT', 'Đơn vừa được thay đổi trên máy khác. Vui lòng tải lại.')
  }
  return {
    visitId,
    orderedBy: { userId: Number(pending.ordered_by_user_id), membershipId: Number(pending.ordered_by_membership_id) },
  }
}

const lockVisitRow = (connection: PoolConnection, actor: AuthenticatedActor) => async (visitId: number) => {
  await connection.execute('SELECT id FROM visits WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE',
    [actor.organizationId, actor.venueId, visitId])
}

async function assertLeadsVisit(connection: PoolConnection, actor: AuthenticatedActor, visitId: number): Promise<void> {
  const led = await zonesLedBy(actor, await serviceBusinessDate(actor, connection), connection)
  const seats = (await readSeats(actor, [visitId], connection)).get(visitId) ?? []
  if (!seats.some((seat) => led.includes(seat.zone_code))) throw notZoneLeader()
}

async function settlePending(
  connection: PoolConnection, scope: VenueScope, id: number,
  result: { status: Exclude<PendingStatus, 'WAITING'>; byUserId: number | null; reason?: string; orderId?: number },
): Promise<void> {
  await connection.execute(
    `UPDATE pending_orders SET status = ?, decided_by_user_id = ?, decided_at = UTC_TIMESTAMP(3), reason = ?, order_id = ?,
       version = version + 1
     WHERE venue_id = ? AND id = ?`,
    [result.status, result.byUserId, result.reason ?? null, result.orderId ?? null, scope.venueId, id],
  )
}

export interface ApprovePendingOrderInput {
  id: number
  expectedVersion: number
  /** Đủ mọi dòng của đơn; `quantity: 0` là bỏ món. */
  lines: { lineNo: number; quantity: number; reason?: string }[]
  /** Giá mới mà leader đã đọc cho khách. Không gửi thì giá đổi làm lần duyệt bị từ chối. */
  confirmedPrices?: { variantId: number; priceId: number; priceVersion: number }[]
  idempotencyKey: string
}

export async function approvePendingOrder(
  actor: AuthenticatedActor, input: ApprovePendingOrderInput, transaction?: PoolConnection,
): Promise<{ pendingOrder: PendingOrderView; order: WaiterOrderDetail }> {
  return inTransaction(transaction, async (connection) => {
    let visit: VisitRow | undefined
    const pending = await lockPendingOrder(connection, actor, input, async (visitId) => {
      visit = await lockOrderableVisit(connection, actor, visitId)
    })
    await assertLeadsVisit(connection, actor, pending.visitId)
    const lines = await readLines(actor, [input.id], connection)
    const decisions = decideLines(lines, input.lines)
    const confirmed = new Map(input.confirmedPrices?.map((price) => [price.variantId, price]))
    const kept = decisions.filter((entry) => entry.quantity > 0)
      .map((entry) => ({ ...lineInput(entry.line, entry.quantity), ...confirmed.get(Number(entry.line.menu_item_variant_id)) }))

    for (const entry of decisions) {
      await connection.execute(
        'UPDATE pending_order_lines SET approved_quantity = ?, drop_reason = ? WHERE venue_id = ? AND pending_order_id = ? AND line_no = ?',
        [entry.quantity, entry.reason, actor.venueId, input.id, entry.line.line_no],
      )
    }
    const self = pending.orderedBy.userId === actor.userId
    const order = await placeOrder(connection, actor, visit!,
      { visitId: pending.visitId, lines: kept, idempotencyKey: input.idempotencyKey },
      { orderedBy: pending.orderedBy, approval: { kind: self ? 'SELF' : 'LEADER', byUserId: actor.userId } })
    await settlePending(connection, actor, input.id, { status: 'APPROVED', byUserId: actor.userId, orderId: order.orderId })
    const dropped = decisions.filter((entry) => entry.reason !== null)
    await recordPendingOrder(connection, actor, 'PENDING_ORDER_APPROVED', input.id, input.expectedVersion + 1, null, {
      visitId: pending.visitId, orderId: order.orderId,
      dropped: dropped.map((entry) => ({
        lineNo: entry.line.line_no, quantity: entry.line.quantity, approvedQuantity: entry.quantity, reason: entry.reason,
      })),
    })
    if (!self) {
      await createPendingOrderNotification(connection, actor, {
        targetUserId: pending.orderedBy.userId, visitId: pending.visitId, orderId: order.orderId, pendingOrderId: input.id,
        decision: dropped.length ? 'APPROVED_PARTIAL' : 'APPROVED', lineCount: order.lineCount, quantity: order.itemCount,
        amountVnd: order.totalAmountVnd, reason: null, decidedByUserId: actor.userId,
      })
    }
    return { pendingOrder: await readPendingOrder(connection, actor, input.id), order }
  })
}

function decideLines(
  lines: readonly PendingLineRow[], decided: ApprovePendingOrderInput['lines'],
): { line: PendingLineRow; quantity: number; reason: string | null }[] {
  const byLine = new Map(decided.map((entry) => [entry.lineNo, entry]))
  if (byLine.size !== decided.length || decided.length !== lines.length || lines.some((line) => !byLine.has(line.line_no))) {
    throw new AppError(400, 'INVALID_PENDING_LINES', 'Danh sách món duyệt không khớp với đơn. Vui lòng tải lại.')
  }
  const result = lines.map((line) => {
    const { quantity, reason } = byLine.get(line.line_no)!
    if (quantity > line.quantity) {
      throw new AppError(400, 'PENDING_LINE_INCREASED', 'Không tăng số lượng khi duyệt. Muốn thêm món thì lên đơn mới.')
    }
    if (quantity < line.quantity && !reason) {
      throw new AppError(400, 'DROP_REASON_REQUIRED', `Ghi lý do bỏ bớt ${line.item_name}.`)
    }
    return { line, quantity, reason: quantity < line.quantity ? reason! : null }
  })
  if (result.every((entry) => entry.quantity === 0)) {
    throw new AppError(409, 'PENDING_ORDER_EMPTY', 'Bỏ hết món thì dùng Huỷ đơn.')
  }
  return result
}

export async function cancelPendingOrder(
  actor: AuthenticatedActor, input: { id: number; expectedVersion: number; reason: string }, transaction?: PoolConnection,
): Promise<PendingOrderView> {
  return inTransaction(transaction, async (connection) => {
    const pending = await lockPendingOrder(connection, actor, input, lockVisitRow(connection, actor))
    await assertLeadsVisit(connection, actor, pending.visitId)
    await settlePending(connection, actor, input.id, { status: 'CANCELLED', byUserId: actor.userId, reason: input.reason })
    await recordPendingOrder(connection, actor, 'PENDING_ORDER_CANCELLED', input.id, input.expectedVersion + 1, input.reason,
      { visitId: pending.visitId })
    const view = await readPendingOrder(connection, actor, input.id)
    if (pending.orderedBy.userId !== actor.userId) {
      await createPendingOrderNotification(connection, actor, {
        targetUserId: pending.orderedBy.userId, visitId: pending.visitId, orderId: null, pendingOrderId: input.id,
        decision: 'CANCELLED', lineCount: view.lines.length, quantity: view.itemCount, amountVnd: view.totalAmountVnd,
        reason: input.reason, decidedByUserId: actor.userId,
      })
    }
    await bumpVenueChangeSequence(connection, actor)
    return view
  })
}

export async function withdrawPendingOrder(
  actor: AuthenticatedActor, input: { id: number; expectedVersion: number }, transaction?: PoolConnection,
): Promise<PendingOrderView> {
  return inTransaction(transaction, async (connection) => {
    const pending = await lockPendingOrder(connection, actor, input, lockVisitRow(connection, actor))
    if (pending.orderedBy.userId !== actor.userId) {
      throw new AppError(403, 'NOT_YOUR_PENDING_ORDER', 'Chỉ người gửi mới rút lại được đơn này.')
    }
    await settlePending(connection, actor, input.id, { status: 'WITHDRAWN', byUserId: actor.userId })
    await recordPendingOrder(connection, actor, 'PENDING_ORDER_WITHDRAWN', input.id, input.expectedVersion + 1, null,
      { visitId: pending.visitId })
    await bumpVenueChangeSequence(connection, actor)
    return readPendingOrder(connection, actor, input.id)
  })
}

/**
 * Tự huỷ mọi đơn còn chờ của một lượt khách, hoặc chỉ các đơn gửi trước `submittedBefore`. Người gọi ĐANG khoá lượt khách và sẽ tự tăng `change_seq`.
 *
 * Tìm đơn bằng kết nối khác rồi mới khoá đúng dòng theo mã. Mọi thay đổi của đơn chờ đều khoá lượt khách trước, nên bản đã
 * commit là bản mới nhất. Lý do: transaction thu tiền và tiến trình 05:00 chưa được mở ảnh chụp dữ liệu ở bước này, còn
 * `FOR UPDATE` lọc theo lượt khách mà không khớp dòng nào thì khoá khoảng trống chỉ mục và chặn đơn của bàn khác.
 */
export async function expirePendingOrders(
  connection: PoolConnection, scope: VenueScope, visitId: number, reason: ExpireReason, submittedBefore?: Date,
): Promise<number> {
  const [found] = await committedReadPool.execute<(RowDataPacket & { id: number; amount_vnd: string | number; quantity: string | number; line_count: number })[]>(
    `SELECT p.id, COUNT(*) AS line_count, SUM(l.quantity) AS quantity, SUM(l.quantity * l.unit_price_vnd) AS amount_vnd
     FROM pending_orders AS p JOIN pending_order_lines AS l ON l.venue_id = p.venue_id AND l.pending_order_id = p.id
     WHERE p.organization_id = ? AND p.venue_id = ? AND p.visit_id = ? AND p.status = 'WAITING'${submittedBefore ? ' AND p.submitted_at < ?' : ''}
     GROUP BY p.id ORDER BY p.id`,
    [scope.organizationId, scope.venueId, visitId, ...(submittedBefore ? [submittedBefore] : [])],
  )
  for (const entry of found) {
    const id = Number(entry.id)
    const [rows] = await connection.execute<(RowDataPacket & { version: number; ordered_by_user_id: number })[]>(
      'SELECT version, ordered_by_user_id FROM pending_orders WHERE venue_id = ? AND id = ? FOR UPDATE', [scope.venueId, id],
    )
    await settlePending(connection, scope, id, { status: 'EXPIRED', byUserId: null, reason: EXPIRE_TEXT[reason] })
    await recordPendingOrder(connection, { organizationId: scope.organizationId, venueId: scope.venueId },
      'PENDING_ORDER_EXPIRED', id, rows[0]!.version + 1, EXPIRE_TEXT[reason], { visitId, reason })
    await createPendingOrderNotification(connection, scope, {
      targetUserId: Number(rows[0]!.ordered_by_user_id), visitId, orderId: null, pendingOrderId: id, decision: 'EXPIRED',
      lineCount: Number(entry.line_count), quantity: Number(entry.quantity), amountVnd: Number(entry.amount_vnd),
      reason: EXPIRE_TEXT[reason], decidedByUserId: null,
    })
  }
  return found.length
}

/** Đơn còn chờ của từng lượt khách, dạng gọn cho màn thu tiền. Lượt không có đơn chờ thì vắng mặt. */
export async function readWaitingOrders(
  scope: VenueScope, visitIds: readonly number[], executor: QueryExecutor = databasePool,
): Promise<Map<number, WaitingOrderSummary[]>> {
  const waiting = new Map<number, WaitingOrderSummary[]>()
  if (!visitIds.length) return waiting
  const [rows] = await executor.execute<(RowDataPacket & {
    id: number; visit_id: number; item_name: string; variant_display_name: string; quantity: number
  })[]>(
    `SELECT p.id, p.visit_id, l.item_name, l.variant_display_name, l.quantity
     FROM pending_orders AS p JOIN pending_order_lines AS l ON l.venue_id = p.venue_id AND l.pending_order_id = p.id
     WHERE p.organization_id = ? AND p.venue_id = ? AND p.status = 'WAITING'
       AND p.visit_id IN (${visitIds.map(() => '?').join(', ')})
     ORDER BY p.submitted_at, p.id, l.line_no`,
    [scope.organizationId, scope.venueId, ...visitIds],
  )
  for (const row of rows) {
    const visitId = Number(row.visit_id)
    const orders = waiting.get(visitId) ?? []
    waiting.set(visitId, orders)
    let order = orders.find((entry) => entry.id === Number(row.id))
    if (!order) orders.push(order = { id: Number(row.id), itemCount: 0, items: [] })
    order.itemCount += row.quantity
    order.items.push({ itemName: row.item_name, variantDisplayName: row.variant_display_name, quantity: row.quantity })
  }
  return waiting
}

/**
 * Xuất bill hoặc thu tiền khi bàn còn đơn chờ: Thu ngân phải biết trước, vì thu xong thì đơn đó tự huỷ. Gọi sau khi đã khoá
 * các lượt khách này.
 */
export async function assertPendingOrdersAcknowledged(
  connection: PoolConnection, scope: VenueScope, visitIds: readonly number[], acknowledged: boolean | undefined,
): Promise<void> {
  if (acknowledged) return
  const waiting = await readWaitingOrders(scope, visitIds, connection)
  if (!waiting.size) return
  const seats = await readSeats(scope, [...waiting.keys()], connection)
  const tables = [...waiting].map(([visitId, pendingOrders]) =>
    ({ visitId, tableCodes: (seats.get(visitId) ?? []).map((seat) => seat.table_code), pendingOrders }))
    .sort((a, b) => a.tableCodes.join().localeCompare(b.tableCodes.join()))
  throw new AppError(409, 'PENDING_ORDERS_WAITING',
    `${tables.map((table) => `Bàn ${table.tableCodes.join(', ')} còn ${table.pendingOrders.length} đơn chờ leader`).join('. ')}.`,
    { tables })
}

/** Đơn còn chờ trên cả quán, để không cho tắt công tắc khi còn đơn chưa ai quyết. */
export async function openPendingOrders(scope: VenueScope, executor: QueryExecutor): Promise<{ count: number; tableCodes: string[] }> {
  const [rows] = await executor.execute<(RowDataPacket & { visit_id: number })[]>(
    "SELECT visit_id FROM pending_orders WHERE organization_id = ? AND venue_id = ? AND status = 'WAITING'",
    [scope.organizationId, scope.venueId],
  )
  const seats = await readSeats(scope, [...new Set(rows.map((row) => Number(row.visit_id)))], executor)
  return { count: rows.length, tableCodes: [...new Set([...seats.values()].flat().map((seat) => seat.table_code))].sort() }
}
