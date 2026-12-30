/**
 * Yêu cầu 29/12/2026 — bàn ít dùng, Lễ tân hiện hoặc ẩn khi cần: C3, A7 của 21GAM; từ 30/12/2026 thêm G4, V8 của MID9 và N5, N6
 * của Blank. Ẩn là trạng thái RETIRED có sẵn (migration 0106, 0112), nên mọi màn đang bỏ qua bàn RETIRED tự đúng.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { applicationNow } from '../../time/application-clock.js'
import { businessDateAt } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { publishFloorChange } from './floor-change-stream.js'
import { layoutGroupOnDate } from './layout-day.js'

type VenueScope = Pick<AuthenticatedActor, 'organizationId' | 'venueId'>

/** Quán khác: `available` false, `codes` rỗng. */
export interface OptionalTablesView {
  available: boolean
  visible: boolean
  codes: string[]
}

export interface OptionalTableBlocker {
  code: string
  reason: 'OCCUPIED' | 'GROUPED' | 'BOOKED'
  /** Ngày kinh doanh của booking gần nhất; chỉ có khi `reason` là BOOKED. */
  date?: string
}

interface OptionalTableRow extends RowDataPacket {
  id: number
  code: string
  status: string
}

/** Mã quán -> bàn tuỳ chọn, theo thứ tự ghi trên nút của Lễ tân. */
const OPTIONAL_TABLE_CODES: Record<string, string[]> = { '21GAM': ['C3', 'A7'], MID9: ['G4', 'V8'], BLANK: ['N5', 'N6'] }

const optionalPairs = Object.entries(OPTIONAL_TABLE_CODES)
  .flatMap(([venue, codes]) => codes.map((code) => `('${venue}', '${code}')`)).join(', ')

const labelOrder = Object.values(OPTIONAL_TABLE_CODES).flat()
const codesOf = (tables: { code: string }[]) =>
  tables.map((table) => table.code).sort((left, right) => labelOrder.indexOf(left) - labelOrder.indexOf(right))

/** Khoá theo id như mọi lệnh khoá bàn (`lockTableRows`). */
const optionalTablesSql = `SELECT dt.id, dt.code, dt.status FROM dining_tables AS dt
  WHERE dt.organization_id = ? AND dt.venue_id = ? AND dt.kind = 'TABLE'
    AND EXISTS (SELECT 1 FROM venues AS v WHERE v.organization_id = dt.organization_id AND v.id = dt.venue_id
      AND v.status = 'ACTIVE' AND (v.code, dt.code) IN (${optionalPairs}))
  ORDER BY dt.id`

const isVisible = (table: OptionalTableRow) => table.status !== 'RETIRED'

export async function readOptionalTables(scope: VenueScope): Promise<OptionalTablesView> {
  const [tables] = await databasePool.execute<OptionalTableRow[]>(optionalTablesSql, [scope.organizationId, scope.venueId])
  return {
    available: tables.length > 0,
    visible: tables.some(isVisible),
    codes: codesOf(tables),
  }
}

/**
 * Bàn nào còn vướng thì không ẩn. Gọi khi đang khoá các bàn: ai đặt, ghép hay xếp khách đều khoá bàn trước, nên không có gì
 * mới chen vào được. Chỗ giữ đọc có khoá để chờ cả lệnh đổi ngày booking, lệnh duy nhất đổi ngày mà không khoá bàn.
 */
async function findBlockers(
  connection: PoolConnection, actor: AuthenticatedActor, tables: OptionalTableRow[],
): Promise<OptionalTableBlocker[]> {
  const today = businessDateAt(applicationNow(), await getVenueShift(actor, connection))
  const ids = tables.map((table) => Number(table.id))
  const placeholders = ids.map(() => '?').join(',')
  const [claims] = await connection.execute<(RowDataPacket & { table_id: number; kind: string; day: string })[]>(
    `SELECT table_id, kind, DATE_FORMAT(business_date, '%Y-%m-%d') AS day FROM table_allocations
     WHERE organization_id = ? AND venue_id = ? AND released_at IS NULL AND table_id IN (${placeholders})
     ORDER BY table_id, id FOR UPDATE`,
    [actor.organizationId, actor.venueId, ...ids],
  )
  // Ảnh chụp của giao dịch này có từ trước lúc chờ khoá nên đọc bản đã commit.
  const [grouped] = await committedReadPool.execute<(RowDataPacket & { table_id: number })[]>(
    `SELECT DISTINCT m.table_id FROM table_group_members AS m
     JOIN table_groups AS g ON g.venue_id = m.venue_id AND g.id = m.group_id
     WHERE m.organization_id = ? AND m.venue_id = ? AND m.left_at IS NULL AND m.table_id IN (${placeholders})
       AND (${layoutGroupOnDate('g')} OR (g.origin = 'LAYOUT' AND g.dissolved_at IS NULL AND g.day_business_date > ?))
       AND EXISTS (SELECT 1 FROM table_group_members AS other
         JOIN dining_tables AS ot ON ot.venue_id = other.venue_id AND ot.id = other.table_id AND ot.status <> 'RETIRED'
         WHERE other.venue_id = m.venue_id AND other.group_id = m.group_id AND other.left_at IS NULL
           AND other.table_id <> m.table_id)`,
    [actor.organizationId, actor.venueId, ...ids, today, today, today],
  )
  const groupedIds = new Set(grouped.map((row) => Number(row.table_id)))
  return tables.flatMap((table): OptionalTableBlocker[] => {
    const own = claims.filter((claim) => Number(claim.table_id) === Number(table.id))
    if (own.some((claim) => claim.kind === 'USAGE')) return [{ code: table.code, reason: 'OCCUPIED' }]
    // Booking trước nhóm ghép: còn booking thì chưa tách nhóm được.
    const date = own.map((claim) => claim.day).filter((day) => day >= today).sort()[0]
    if (date) return [{ code: table.code, reason: 'BOOKED', date }]
    return groupedIds.has(Number(table.id)) ? [{ code: table.code, reason: 'GROUPED' }] : []
  }).sort((left, right) => left.code.localeCompare(right.code))
}

/** Bàn hiện lại là bàn rời: gỡ khỏi cụm còn sót (vd. A6 + A7 trước 08/12/2026). Sơ đồ các ngày đã qua giữ nguyên. */
async function leaveStaleGroups(connection: PoolConnection, actor: AuthenticatedActor, ids: number[]): Promise<void> {
  const today = businessDateAt(applicationNow(), await getVenueShift(actor, connection))
  await connection.execute(
    `UPDATE table_group_members
     SET left_at = UTC_TIMESTAMP(3), left_by_user_id = ?, left_reason = 'MEMBER_REMOVED'
     WHERE organization_id = ? AND venue_id = ? AND left_at IS NULL AND table_id IN (${ids.map(() => '?').join(',')})
       AND (day_business_date IS NULL OR day_business_date >= ?)`,
    [actor.userId, actor.organizationId, actor.venueId, ...ids, today],
  )
}

/** Khoá bàn trước, quán sau, cùng thứ tự với đặt bàn. Đã đúng trạng thái thì không ghi gì. */
async function changeVisibility(connection: PoolConnection, actor: AuthenticatedActor, visible: boolean): Promise<string | null> {
  const [tables] = await connection.execute<OptionalTableRow[]>(
    `${optionalTablesSql} FOR UPDATE OF dt`, [actor.organizationId, actor.venueId],
  )
  if (!tables.length) throw new AppError(404, 'OPTIONAL_TABLES_UNAVAILABLE', 'Quán này không có bàn tuỳ chọn.')
  const changing = tables.filter((table) => isVisible(table) !== visible)
  if (!changing.length) return null
  const ids = changing.map((table) => Number(table.id))
  if (visible) await leaveStaleGroups(connection, actor, ids)
  else {
    const blockers = await findBlockers(connection, actor, changing)
    if (blockers.length) {
      throw new AppError(
        409, 'OPTIONAL_TABLE_IN_USE', `Chưa ẩn được: bàn ${blockers.map((table) => table.code).join(', ')} đang được dùng.`,
        { tables: blockers },
      )
    }
  }
  await connection.execute(
    `UPDATE dining_tables SET status = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND venue_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
    [visible ? 'ACTIVE' : 'RETIRED', actor.organizationId, actor.venueId, ...ids],
  )
  const [venues] = await connection.execute<(RowDataPacket & { version: number; change_seq: string })[]>(
    'SELECT version, change_seq FROM venues WHERE organization_id = ? AND id = ? FOR UPDATE',
    [actor.organizationId, actor.venueId],
  )
  const venue = venues[0]
  if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  const changeSeq = (BigInt(venue.change_seq) + 1n).toString()
  await connection.execute(
    `UPDATE venues SET change_seq = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND id = ?`,
    [changeSeq, actor.organizationId, actor.venueId],
  )
  const codes = codesOf(changing)
  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
       action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
     VALUES (?, ?, ?, 'USER', ?, ?, ?, 'VENUE_SETTINGS_UPDATED', 'venue', ?, ?, ?, ?, 'MANUAL', 0)`,
    [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId, actor.authSessionId ?? null,
      actor.venueId, Number(venue.version), Number(venue.version) + 1,
      JSON.stringify([{
        type: 'optional_tables', codes, before: !visible, value: visible,
        setting: `${visible ? 'Hiện' : 'Ẩn'} bàn ${codes.join(', ')}`,
      }])],
  )
  return changeSeq
}

export async function setOptionalTablesVisible(actor: AuthenticatedActor, visible: boolean): Promise<void> {
  const connection = await databasePool.getConnection()
  let changeSeq: string | null
  try {
    await connection.beginTransaction()
    changeSeq = await changeVisibility(connection, actor, visible)
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  if (changeSeq !== null) {
    await publishFloorChange({ organizationId: actor.organizationId, venueId: actor.venueId, changeSeq })
  }
}
