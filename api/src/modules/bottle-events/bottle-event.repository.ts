/**
 * Q27 (25/12/2026) — ngày sự kiện phải gọi tối thiểu số chai rượu Admin khai (migration 0091).
 *
 * Không có phí và không tự thêm tiền vào bill: hệ thống chỉ nhắc, và đòi một lý do khi Phục vụ xem tạm tính của bàn chưa đủ.
 *
 * Luật đếm: theo LƯỢT KHÁCH, nên bàn ghép là một mức chung; theo ngày của ca trên lượt khách; chỉ món đơn vị "chai"
 * (`BOTTLE`) thuộc nhóm đã chọn hoặc nhóm con của nó, trừ phần đã huỷ. Ly bán lẻ cùng nhóm rượu không được tính là chai.
 * PO chỉ nêu khách Walk-in và khách đặt bàn, nên khách đứng ở Social chưa phải gọi chai; chuyển sang bàn thật thì có.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { applicationNow } from '../../time/application-clock.js'
import { getBusinessDate, validateCalendarDate } from '../bookings/business-date.js'
import { socialVisitSql } from '../tables/social-table.js'
import { changeVenueConfig, configBody, type QueryExecutor } from '../venues/venue-config.js'
import { listOrderingCategories } from '../venues/venue-ordering.js'
import { getVenueShift } from '../venues/venue-shift.js'

export interface BottleEventInput {
  businessDate: string
  name: string
  minBottles: number
  categoryCodes: string[]
}

export interface BottleEvent extends BottleEventInput {
  id: number
  version: number
}

/** Tình trạng chai của một lượt khách đang mở, vào ngày có sự kiện. */
export interface VisitBottleStatus {
  visitId: number
  eventName: string
  requiredBottles: number
  orderedBottles: number
  /** Chưa đủ chai. */
  short: boolean
  /** Chưa đủ nhưng đã có người ghi lý do cho đi tiếp, với đúng số chai hiện có trở lên. */
  waived: boolean
}

export interface BottleWaiver {
  id: number
  visitId: number
  businessDate: string
  eventName: string
  requiredBottles: number
  orderedBottles: number
  reason: string
  createdBy: string
  createdAt: string
}

const NAME_MAX = 120
const MAX_BOTTLES = 20
export const WAIVER_REASON_MAX = 200

interface EventRow extends RowDataPacket {
  id: number
  business_date: string
  name: string
  min_bottles: number
  category_codes: unknown
  version: number
}

const EVENT_COLUMNS = "id, DATE_FORMAT(business_date, '%Y-%m-%d') AS business_date, name, min_bottles, category_codes, version"

function toEvent(row: EventRow): BottleEvent {
  const codes = typeof row.category_codes === 'string' ? JSON.parse(row.category_codes) as unknown : row.category_codes
  return {
    id: Number(row.id),
    businessDate: row.business_date,
    name: row.name,
    minBottles: Number(row.min_bottles),
    categoryCodes: codes as string[],
    version: Number(row.version),
  }
}

export function parseBottleEvent(value: unknown): BottleEventInput {
  const fail = () => new AppError(
    400, 'INVALID_BOTTLE_EVENT',
    `Cần ngày của ca, tên sự kiện (tối đa ${NAME_MAX} ký tự), số chai từ 1 đến ${MAX_BOTTLES} và ít nhất một nhóm món.`,
  )
  const body = configBody(value, ['businessDate', 'name', 'minBottles', 'categoryCodes'], fail)
  const businessDate = validateCalendarDate(body.businessDate)
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : ''
  const { minBottles, categoryCodes } = body
  if (!name || name.length > NAME_MAX) throw fail()
  if (typeof minBottles !== 'number' || !Number.isInteger(minBottles) || minBottles < 1 || minBottles > MAX_BOTTLES) throw fail()
  if (!Array.isArray(categoryCodes) || !categoryCodes.length || categoryCodes.length > 50) throw fail()
  if (categoryCodes.some((code) => typeof code !== 'string' || !code)) throw fail()
  return { businessDate, name, minBottles, categoryCodes: [...new Set(categoryCodes as string[])].sort() }
}

async function currentBusinessDate(actor: AuthenticatedActor): Promise<string> {
  return getBusinessDate(applicationNow(), await getVenueShift(actor))
}

/** Sự kiện từ `from` (mặc định ca hiện tại) trở đi, cho lời nhắc của Lễ tân và danh sách của Admin. */
export async function listBottleEvents(actor: AuthenticatedActor, from?: string): Promise<BottleEvent[]> {
  const [rows] = await databasePool.execute<EventRow[]>(
    `SELECT ${EVENT_COLUMNS} FROM bottle_events
      WHERE organization_id = ? AND venue_id = ? AND business_date >= ? ORDER BY business_date LIMIT 200`,
    [actor.organizationId, actor.venueId, from ?? await currentBusinessDate(actor)],
  )
  return rows.map(toEvent)
}

async function lockEvent(connection: PoolConnection, actor: AuthenticatedActor, id: number, version: number): Promise<BottleEvent> {
  const [rows] = await connection.execute<EventRow[]>(
    `SELECT ${EVENT_COLUMNS} FROM bottle_events WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, id],
  )
  if (!rows[0]) throw new AppError(404, 'BOTTLE_EVENT_NOT_FOUND', 'Không tìm thấy ngày sự kiện này ở quán.')
  const event = toEvent(rows[0])
  if (event.version !== version) {
    throw new AppError(409, 'VERSION_CONFLICT', 'Ngày sự kiện vừa được sửa trên máy khác. Vui lòng tải lại.')
  }
  return event
}

/** Ngày đã qua ca thì giữ nguyên, để lý do đã ghi hôm đó vẫn đối chiếu được. */
function assertNotPast(businessDate: string, today: string): void {
  if (businessDate < today) throw new AppError(400, 'BOTTLE_EVENT_PAST', 'Ngày của ca này đã qua, không khai hay sửa được nữa.')
}

async function assertCategories(connection: PoolConnection, actor: AuthenticatedActor, codes: string[], known: string[]): Promise<void> {
  const active = new Set([...(await listOrderingCategories(actor, connection)).map(({ code }) => code), ...known])
  if (codes.some((code) => !active.has(code))) {
    throw new AppError(400, 'MENU_CATEGORY_NOT_FOUND', 'Nhóm món này không có hoặc đang tắt ở quán.')
  }
}

const describe = (event: BottleEventInput): string =>
  `${event.businessDate} "${event.name}", tối thiểu ${event.minBottles} chai, nhóm ${event.categoryCodes.join(', ')}`

const duplicateDate = (error: unknown): unknown =>
  (error as { code?: string }).code === 'ER_DUP_ENTRY'
    ? new AppError(409, 'BOTTLE_EVENT_DATE_TAKEN', 'Ngày này đã có sự kiện. Sửa sự kiện đang có.')
    : error

export async function createBottleEvent(actor: AuthenticatedActor, input: BottleEventInput): Promise<void> {
  assertNotPast(input.businessDate, await currentBusinessDate(actor))
  await changeVenueConfig(actor, async (connection) => {
    await assertCategories(connection, actor, input.categoryCodes, [])
    try {
      await connection.execute(
        `INSERT INTO bottle_events (organization_id, venue_id, business_date, name, min_bottles, category_codes, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, CAST(? AS JSON), ?)`,
        [actor.organizationId, actor.venueId, input.businessDate, input.name, input.minBottles,
          JSON.stringify(input.categoryCodes), actor.userId],
      )
    } catch (error) {
      throw duplicateDate(error)
    }
    return [{ type: 'bottle_event', before: null, value: input, setting: `Thêm ngày sự kiện ${describe(input)}` }]
  })
}

export async function updateBottleEvent(
  actor: AuthenticatedActor, id: number, version: number, input: BottleEventInput,
): Promise<void> {
  const today = await currentBusinessDate(actor)
  assertNotPast(input.businessDate, today)
  await changeVenueConfig(actor, async (connection) => {
    const before = await lockEvent(connection, actor, id, version)
    assertNotPast(before.businessDate, today)
    await assertCategories(connection, actor, input.categoryCodes, before.categoryCodes)
    try {
      await connection.execute(
        `UPDATE bottle_events SET business_date = ?, name = ?, min_bottles = ?, category_codes = CAST(? AS JSON),
           version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
        [input.businessDate, input.name, input.minBottles, JSON.stringify(input.categoryCodes), id],
      )
    } catch (error) {
      throw duplicateDate(error)
    }
    return [{
      type: 'bottle_event', before, value: input, setting: `Sửa ngày sự kiện: ${describe(before)} → ${describe(input)}`,
    }]
  })
}

export async function deleteBottleEvent(actor: AuthenticatedActor, id: number, version: number): Promise<void> {
  const today = await currentBusinessDate(actor)
  await changeVenueConfig(actor, async (connection) => {
    const before = await lockEvent(connection, actor, id, version)
    assertNotPast(before.businessDate, today)
    await connection.execute('DELETE FROM bottle_events WHERE id = ?', [id])
    return [{ type: 'bottle_event', before, value: null, setting: `Xoá ngày sự kiện ${describe(before)}` }]
  })
}

/** Lượt khách đang mở, chưa trả tiền, vào ngày có sự kiện; `visitId` thì chỉ lượt đó. Không có sự kiện thì rỗng. */
export async function listVisitBottleStatus(
  actor: AuthenticatedActor, visitId?: number, executor: QueryExecutor = databasePool,
): Promise<VisitBottleStatus[]> {
  const [rows] = await executor.execute<(RowDataPacket & {
    visit_id: number; name: string; min_bottles: number; ordered: string | number; waived_at: number | null; waived_for: number | null
  })[]>(
    `SELECT v.id AS visit_id, e.name, e.min_bottles,
        (SELECT COALESCE(SUM(l.net_quantity), 0)
           FROM sales_orders o
           JOIN sales_order_lines l ON l.venue_id = o.venue_id AND l.order_id = o.id AND l.unit_code = 'BOTTLE'
           JOIN menu_items mi ON mi.venue_id = l.venue_id AND mi.id = l.menu_item_id
           JOIN menu_categories mc ON mc.venue_id = mi.venue_id AND mc.id = mi.category_id
           LEFT JOIN menu_categories pc ON pc.venue_id = mc.venue_id AND pc.id = mc.parent_id
          WHERE o.venue_id = v.venue_id AND o.visit_id = v.id
            AND (JSON_CONTAINS(e.category_codes, JSON_QUOTE(CONVERT(mc.code USING utf8mb4)))
              OR JSON_CONTAINS(e.category_codes, JSON_QUOTE(CONVERT(COALESCE(pc.code, mc.code) USING utf8mb4))))) AS ordered,
        w.ordered_bottles AS waived_at, w.required_bottles AS waived_for
       FROM visits v
       JOIN bottle_events e ON e.venue_id = v.venue_id AND e.business_date = v.business_date
       LEFT JOIN bottle_waivers w ON w.id = (
         SELECT MAX(x.id) FROM bottle_waivers x WHERE x.venue_id = v.venue_id AND x.visit_id = v.id)
      WHERE v.organization_id = ? AND v.venue_id = ? AND ${visitId === undefined ? 'v.ended_at IS NULL AND v.paid_marked_at IS NULL' : 'v.id = ?'}
        AND NOT ${socialVisitSql('v')}
      ORDER BY v.id`,
    [actor.organizationId, actor.venueId, ...(visitId === undefined ? [] : [visitId])],
  )
  return rows.map((row) => {
    const orderedBottles = Number(row.ordered)
    const requiredBottles = Number(row.min_bottles)
    const short = orderedBottles < requiredBottles
    return {
      visitId: Number(row.visit_id),
      eventName: row.name,
      requiredBottles,
      orderedBottles,
      short,
      // Huỷ bớt chai hoặc Admin nâng mức sau khi đã ghi lý do thì phải ghi lại.
      waived: short && row.waived_at !== null && orderedBottles >= Number(row.waived_at)
        && requiredBottles <= Number(row.waived_for),
    }
  })
}

/** Cửa của bill tạm tính và của báo tính tiền: chưa đủ chai và chưa ai ghi lý do thì chưa cho qua. */
export async function assertBottleMinimum(
  actor: AuthenticatedActor, visitId: number, executor?: QueryExecutor,
): Promise<void> {
  const [status] = await listVisitBottleStatus(actor, visitId, executor)
  if (!status?.short || status.waived) return
  throw new AppError(
    409, 'BOTTLE_MINIMUM_NOT_MET',
    `Hôm nay có sự kiện "${status.eventName}": bàn cần ít nhất ${status.requiredBottles} chai, đang có ${status.orderedBottles}. Ghi lý do để xem tạm tính.`,
    { ...status },
  )
}

export async function recordBottleWaiver(
  actor: AuthenticatedActor, input: { visitId: number; reason: string; idempotencyKey: string }, connection: PoolConnection,
): Promise<VisitBottleStatus> {
  const [visits] = await connection.execute<(RowDataPacket & { business_date: string; orders: number })[]>(
    `SELECT DATE_FORMAT(v.business_date, '%Y-%m-%d') AS business_date,
        (SELECT COUNT(*) FROM sales_orders o WHERE o.venue_id = v.venue_id AND o.visit_id = v.id) AS orders
       FROM visits v WHERE v.organization_id = ? AND v.venue_id = ? AND v.id = ? AND v.ended_at IS NULL FOR UPDATE`,
    [actor.organizationId, actor.venueId, input.visitId],
  )
  const visit = visits[0]
  if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy Phiên bàn đang mở trong địa điểm này.')
  // Chưa gọi món thì chưa có tạm tính để xem; nhờ vậy lượt nhập nhầm vẫn xoá hẳn được.
  if (!Number(visit.orders)) throw new AppError(409, 'VISIT_WITHOUT_ORDERS', 'Bàn chưa gọi món nên chưa có tạm tính.')
  const [status] = await listVisitBottleStatus(actor, input.visitId, connection)
  if (!status?.short) throw new AppError(409, 'BOTTLE_MINIMUM_MET', 'Bàn đã đủ số chai hoặc hôm nay không có sự kiện.')
  const [saved] = await connection.execute<ResultSetHeader>(
    `INSERT INTO bottle_waivers
       (organization_id, venue_id, visit_id, business_date, event_name, required_bottles, ordered_bottles, reason, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, input.visitId, visit.business_date, status.eventName, status.requiredBottles,
      status.orderedBottles, input.reason, actor.userId],
  )
  // Lý do là ô gõ tự do nên không chép vào nhật ký; nguyên văn ở `bottle_waivers`, Admin đọc trong trang Cấu hình.
  await connection.execute(
    `INSERT INTO operation_log
       (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id, idempotency_key,
        action, entity_type, entity_id, changes, reason_code, is_undoable)
     VALUES (?, ?, 'USER', ?, ?, ?, ?, 'BOTTLE_MINIMUM_WAIVED', 'visit', ?, CAST(? AS JSON), 'MANUAL', 0)`,
    [actor.organizationId, actor.venueId, actor.userId, actor.membershipId, actor.authSessionId ?? null, input.idempotencyKey,
      input.visitId, JSON.stringify([{
        type: 'bottle_waiver', waiverId: saved.insertId, hasReason: true,
        setting: `${status.eventName}: cần ${status.requiredBottles} chai, có ${status.orderedBottles}`,
      }])],
  )
  return { ...status, waived: true }
}

/** Các lần cho xem tạm tính khi chưa đủ chai, mới nhất trước, cho Admin. */
export async function listBottleWaivers(actor: AuthenticatedActor): Promise<BottleWaiver[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & {
    id: number; visit_id: number; business_date: string; event_name: string; required_bottles: number; ordered_bottles: number
    reason: string; display_name: string; created_at: Date
  })[]>(
    `SELECT w.id, w.visit_id, DATE_FORMAT(w.business_date, '%Y-%m-%d') AS business_date, w.event_name, w.required_bottles,
        w.ordered_bottles, w.reason, u.display_name, w.created_at
       FROM bottle_waivers w JOIN users u ON u.id = w.created_by_user_id
      WHERE w.organization_id = ? AND w.venue_id = ? ORDER BY w.id DESC LIMIT 100`,
    [actor.organizationId, actor.venueId],
  )
  return rows.map((row) => ({
    id: Number(row.id),
    visitId: Number(row.visit_id),
    businessDate: row.business_date,
    eventName: row.event_name,
    requiredBottles: Number(row.required_bottles),
    orderedBottles: Number(row.ordered_bottles),
    reason: row.reason,
    createdBy: row.display_name,
    createdAt: new Date(row.created_at).toISOString(),
  }))
}
