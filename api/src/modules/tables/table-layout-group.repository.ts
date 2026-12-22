/**
 * C1 — Table Group as an independent layout entity (anh Luân, họp 08/11/2026).
 *
 * A cluster of merged tables is part of the floor layout, not part of a booking.
 * A receptionist merges two or more tables before anyone has booked or arrived,
 * and the cluster lives until a receptionist splits it: paying, Close Visit, a
 * cancelled booking, a No-show, the end of a shift, the business-day rollover and
 * a server restart all leave it alone. One cluster can therefore serve several
 * parties one after another.
 *
 * Three states stay separate, and nothing here conflates them:
 *   layout     — is this table on its own, or a member of a cluster (this file),
 *   operation  — empty / booked / in use (table_allocations, unchanged),
 *   history    — the bookings and visits that happened (append-only, never rewritten).
 *
 * Membership lives in table_group_members because ck_alloc_owner forces every
 * table_allocations row to belong to a hold or a visit, so allocations cannot
 * express a cluster with no guest. uq_group_member_active is what guarantees a
 * physical table belongs to at most one active cluster — in the database, so two
 * devices merging the same table concurrently cannot both succeed.
 */
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { assertNotSocialTable } from './social-table.js'
import { applicationNow } from '../../time/application-clock.js'
import { businessDateAt } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { groupDisplayCode } from './floor-projection.repository.js'
import { layoutGroupOnDate } from './layout-day.js'
import { createTableGroup, type GroupTableRow } from './table-group.repository.js'

export { layoutGroupOnDate }

export type LayoutGroupStatus = 'ACTIVE' | 'DISSOLVED'

export interface LayoutGroupTable {
  id: number
  code: string
  capacity: number
}

export interface LayoutGroupView {
  groupId: number
  groupCode: string
  symbolNo: number
  displayCode: string
  name: string
  status: LayoutGroupStatus
  version: number
  zoneId: number
  tableIds: number[]
  tableCodes: string[]
  tables: LayoutGroupTable[]
  totalCapacity: number
  formedAt: string
  dissolvedAt: string | null
  /** The booking or visit currently using the cluster, if any. */
  inUseBy: { kind: 'HOLD' | 'USAGE'; holdId: number | null; visitId: number | null } | null
}

export interface MutateLayoutGroupResult {
  operationId: number
  changeSeq: number
  summary: string
  undoable: false
  group: LayoutGroupView
}

export interface DissolveLayoutGroupResult {
  operationId: number
  changeSeq: number
  summary: string
  undoable: false
  groupId: number
  groupCode: string
  status: 'DISSOLVED'
  releasedTableIds: number[]
  releasedTables: string[]
  /** Ngày của sơ đồ đã sửa: thay đổi chỉ áp dụng cho ngày này. */
  businessDate: string
}

export interface CreateLayoutGroupInput {
  /** Either tableIds or tableCodes; the route accepts both spellings. */
  tableIds?: number[]
  tableCodes?: string[]
  name?: string
  /** Explicit go-ahead to pull a spare table into the cluster. */
  spareOverrideConfirmed?: boolean
  /** Ngày của sơ đồ đang sửa (ngày Lễ tân đang xem); mặc định hôm nay. Thay đổi chỉ áp dụng cho ngày đó. */
  businessDate?: string
  /** Giờ nghiệp vụ để biết "hôm nay" là ngày kinh doanh nào; mặc định đồng hồ của API (test truyền vào). */
  now?: Date
  /** Người gọi chỉ có `table.group.service` (Phục vụ): chỉ cụm trống, chỉ sơ đồ hôm nay. Route đặt, không lấy từ body. */
  serviceOnly?: true
}

export interface AddLayoutGroupMembersInput {
  groupId: number
  version: number
  tableIds?: number[]
  tableCodes?: string[]
  /** Explicit go-ahead to pull a spare table into the cluster. */
  spareOverrideConfirmed?: boolean
  /**
   * 13/12/2026 — gộp hai cụm đã ghép: bàn thêm vào đang thuộc cụm khác thì cụm đó giải tán và mọi bàn
   * của nó vào cụm này, trong cùng giao dịch. Phải lấy TRỌN cụm kia; lấy một phần vẫn bị từ chối.
   */
  absorbGroups?: boolean
  /** Optional removals from the original cluster, committed together with the additions. */
  removeTableIds?: number[]
  /** Ngày của sơ đồ đang sửa (ngày Lễ tân đang xem); mặc định hôm nay. Thay đổi chỉ áp dụng cho ngày đó. */
  businessDate?: string
  /** Giờ nghiệp vụ để biết "hôm nay" là ngày kinh doanh nào; mặc định đồng hồ của API (test truyền vào). */
  now?: Date
  /** Người gọi chỉ có `table.group.service` (Phục vụ): chỉ cụm trống, chỉ sơ đồ hôm nay. Route đặt, không lấy từ body. */
  serviceOnly?: true
}

/** 13/12/2026: bỏ riêng một số bàn khỏi cụm, cụm còn lại giữ nguyên danh tính. */
export interface RemoveLayoutGroupMembersInput {
  groupId: number
  version: number
  tableIds?: number[]
  tableCodes?: string[]
  /** Ngày của sơ đồ đang sửa (ngày Lễ tân đang xem); mặc định hôm nay. Thay đổi chỉ áp dụng cho ngày đó. */
  businessDate?: string
  /** Giờ nghiệp vụ để biết "hôm nay" là ngày kinh doanh nào; mặc định đồng hồ của API (test truyền vào). */
  now?: Date
  /** Người gọi chỉ có `table.group.service` (Phục vụ): chỉ cụm trống, chỉ sơ đồ hôm nay. Route đặt, không lấy từ body. */
  serviceOnly?: true
}

export interface RemoveLayoutGroupMembersResult {
  operationId: number
  changeSeq: number
  summary: string
  undoable: false
  groupId: number
  /** ACTIVE: cụm còn ≥ 2 bàn. DISSOLVED: còn dưới 2 bàn nên cụm đã giải tán. */
  status: 'ACTIVE' | 'DISSOLVED'
  group: LayoutGroupView | null
  /** Bàn trở thành bàn đơn: chỉ các bàn bỏ ra, hoặc mọi bàn khi cụm giải tán. */
  releasedTableIds: number[]
  /** Ngày của sơ đồ đã sửa: thay đổi chỉ áp dụng cho ngày này. */
  businessDate: string
}

export interface DissolveLayoutGroupInput {
  groupId: number
  /** Optional: when sent, the cluster must still be at this version. */
  version?: number
  /** Ngày của sơ đồ đang sửa (ngày Lễ tân đang xem); mặc định hôm nay. Thay đổi chỉ áp dụng cho ngày đó. */
  businessDate?: string
  /** Giờ nghiệp vụ để biết "hôm nay" là ngày kinh doanh nào; mặc định đồng hồ của API (test truyền vào). */
  now?: Date
  /** Người gọi chỉ có `table.group.service` (Phục vụ): chỉ cụm trống, chỉ sơ đồ hôm nay. Route đặt, không lấy từ body. */
  serviceOnly?: true
}

interface LayoutGroupRow extends RowDataPacket {
  id: number
  origin: 'CLAIM' | 'LAYOUT'
  symbol_no: number
  name: string | null
  version: number
  business_date: Date | string
  day_business_date: Date | string | null
  formed_at: Date
  dissolved_at: Date | null
}

interface MemberRow extends RowDataPacket {
  id: number
  table_id: number
  table_code: string
  table_capacity: number
  zone_id: number
}

interface ClaimRow extends RowDataPacket {
  table_id: number
  kind: 'HOLD' | 'USAGE'
  hold_id: number | null
  visit_id: number | null
}

function isoDateTime(value: Date | string): string {
  return (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
}

function dateOnly(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

export function layoutGroupCode(groupId: number): string {
  return `TG-${groupId}`
}

async function nextVenueChangeSequence(connection: PoolConnection, actor: AuthenticatedActor): Promise<string> {
  const [rows] = await connection.execute<(RowDataPacket & { change_seq: string })[]>(
    'SELECT change_seq FROM venues WHERE organization_id = ? AND id = ? FOR UPDATE',
    [actor.organizationId, actor.venueId],
  )
  if (!rows[0]) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  const next = (BigInt(rows[0].change_seq) + 1n).toString()
  await connection.execute(
    `UPDATE venues SET change_seq = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND id = ?`,
    [next, actor.organizationId, actor.venueId],
  )
  return next
}

/* ------------------------------------------------------------------ *
 * Input
 * ------------------------------------------------------------------ */

/**
 * Resolves the requested tables to ids. Codes are resolved against
 * dining_tables; nothing is inferred from the shape of a code.
 */
async function resolveTableIds(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: { tableIds?: number[]; tableCodes?: string[] },
): Promise<number[]> {
  const hasIds = Array.isArray(input.tableIds)
  const hasCodes = Array.isArray(input.tableCodes)
  if (!hasIds && !hasCodes) {
    throw new AppError(400, 'INVALID_TABLE_CODES', 'Cần gửi danh sách bàn dưới dạng tableIds hoặc tableCodes.')
  }
  if (hasIds && hasCodes) {
    throw new AppError(400, 'INVALID_TABLE_CODES', 'Chỉ gửi một trong hai: tableIds hoặc tableCodes.')
  }

  if (hasIds) {
    const ids = input.tableIds!
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new AppError(400, 'INVALID_TABLE_CODES', 'Mã bàn không hợp lệ.')
    }
    if (new Set(ids).size !== ids.length) {
      throw new AppError(400, 'DUPLICATE_TABLE_CODE', 'Danh sách bàn có mã trùng lặp.')
    }
    return [...ids].sort((left, right) => left - right)
  }

  const codes = input.tableCodes!
  if (!codes.length || codes.some((code) => typeof code !== 'string' || !code.trim())) {
    throw new AppError(400, 'INVALID_TABLE_CODES', 'Mã bàn không hợp lệ.')
  }
  const normalized = codes.map((code) => code.trim())
  if (new Set(normalized.map((code) => code.toUpperCase())).size !== normalized.length) {
    throw new AppError(400, 'DUPLICATE_TABLE_CODE', 'Danh sách bàn có mã trùng lặp.')
  }
  const placeholders = normalized.map(() => '?').join(',')
  const [rows] = await connection.execute<(RowDataPacket & { id: number; code: string })[]>(
    `SELECT id, code FROM dining_tables
     WHERE organization_id = ? AND venue_id = ? AND code IN (${placeholders})`,
    [actor.organizationId, actor.venueId, ...normalized],
  )
  const byCode = new Map(rows.map((row) => [row.code.toUpperCase(), Number(row.id)]))
  const missing = normalized.filter((code) => !byCode.has(code.toUpperCase()))
  if (missing.length) {
    throw new AppError(400, 'TABLE_NOT_FOUND', `Không tìm thấy bàn: ${missing.join(', ')}.`)
  }
  return normalized
    .map((code) => byCode.get(code.toUpperCase())!)
    .sort((left, right) => left - right)
}

/* ------------------------------------------------------------------ *
 * Validation
 * ------------------------------------------------------------------ */

async function lockLayoutTables(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  spareOverrideConfirmed: boolean | undefined,
  removals: readonly number[] = [],
): Promise<GroupTableRow[]> {
  const placeholders = tableIds.map(() => '?').join(',')
  const [tables] = await connection.execute<GroupTableRow[]>(
    `SELECT dt.id, dt.code, dt.kind, dt.capacity, dt.is_spare, dt.status, dt.zone_id, z.is_bookable
     FROM dining_tables AS dt
     JOIN zones AS z ON z.organization_id = dt.organization_id
       AND z.venue_id = dt.venue_id AND z.id = dt.zone_id
     WHERE dt.organization_id = ? AND dt.venue_id = ? AND dt.id IN (${placeholders})
     ORDER BY dt.id FOR UPDATE`,
    [actor.organizationId, actor.venueId, ...tableIds],
  )
  assertNotSocialTable(tables)
  if (tables.length !== tableIds.length) {
    throw new AppError(400, 'TABLE_NOT_FOUND', 'Có bàn không tồn tại.')
  }
  // Khoá mọi bàn liên quan, nhưng chỉ kiểm những bàn còn ở lại cụm: bàn ngừng phục vụ hay khác khu
  // đang được bỏ ra không được cản chính thao tác bỏ nó.
  const remaining = tables.filter((table) => !removals.includes(Number(table.id)))
  const inactive = remaining.find((table) => table.status !== 'ACTIVE')
  if (inactive) {
    throw new AppError(400, 'TABLE_NOT_FOUND', `Bàn ${inactive.code} đang ngừng hoạt động.`)
  }
  // A spare table may join a cluster (anh Luân, 10/11/2026), but never silently:
  // the operator has to see the warning and confirm it, and the confirmation is
  // checked here rather than trusted from the browser.
  const spareTables = remaining.filter((table) => Boolean(table.is_spare))
  if (spareTables.length && !spareOverrideConfirmed) {
    throw new AppError(
      409,
      'SPARE_TABLE_OVERRIDE_REQUIRED',
      `Bàn ${spareTables.map((table) => table.code).join(', ')} là bàn sơ cua.`
      + ' Xác nhận để ghép bàn sơ cua vào cụm.',
      { spareTableIds: spareTables.map((table) => Number(table.id)), spareTableCodes: spareTables.map((table) => table.code) },
    )
  }
  const nonBookable = remaining.find((table) => !table.is_bookable)
  if (nonBookable) {
    throw new AppError(409, 'ZONE_NOT_BOOKABLE', `Khu của bàn ${nonBookable.code} không nhận khách.`)
  }
  if (new Set(remaining.map((table) => table.kind)).size !== 1) {
    throw new AppError(409, 'TABLE_KIND_MISMATCH', 'Không thể ghép bàn thường với ghế Bar.')
  }
  return remaining
}

/**
 * Adjacency comes from the venue's configured table_adjacencies edges, never from
 * the shape of a table code. 0003 ships that table empty on purpose, so a venue
 * with no configured edges has nothing to check against and the rule is skipped
 * rather than silently blocking every merge.
 */
async function assertAdjacency(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
): Promise<void> {
  const [configured] = await connection.execute<(RowDataPacket & { total: number })[]>(
    'SELECT COUNT(*) AS total FROM table_adjacencies WHERE organization_id = ? AND venue_id = ?',
    [actor.organizationId, actor.venueId],
  )
  if (!Number(configured[0]?.total ?? 0)) return

  const placeholders = tableIds.map(() => '?').join(',')
  const [edges] = await connection.execute<(RowDataPacket & { low_table_id: number; high_table_id: number })[]>(
    `SELECT low_table_id, high_table_id FROM table_adjacencies
     WHERE organization_id = ? AND venue_id = ?
       AND low_table_id IN (${placeholders}) AND high_table_id IN (${placeholders})`,
    [actor.organizationId, actor.venueId, ...tableIds, ...tableIds],
  )
  const graph = new Map(tableIds.map((id) => [id, new Set<number>()]))
  for (const edge of edges) {
    graph.get(Number(edge.low_table_id))?.add(Number(edge.high_table_id))
    graph.get(Number(edge.high_table_id))?.add(Number(edge.low_table_id))
  }
  const visited = new Set<number>([tableIds[0]!])
  const queue = [tableIds[0]!]
  while (queue.length) {
    for (const neighbour of graph.get(queue.shift()!) ?? []) {
      if (visited.has(neighbour)) continue
      visited.add(neighbour)
      queue.push(neighbour)
    }
  }
  if (visited.size !== tableIds.length) {
    throw new AppError(409, 'TABLE_NOT_ADJACENT', 'Các bàn đã chọn không tạo thành một cụm liền nhau.')
  }
}

/** Tables already held by another active cluster. Locks the member rows. */
async function assertNotGroupedElsewhere(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  allowedGroupId: number | null,
  day: string,
): Promise<void> {
  const placeholders = tableIds.map(() => '?').join(',')
  // Sơ đồ của `day` đã được tách riêng (ensureDayPlan) nên chỉ cần xét cụm của chính ngày đó.
  const [rows] = await connection.execute<(RowDataPacket & { table_id: number; group_id: number; table_code: string })[]>(
    `SELECT m.table_id, m.group_id, dt.code AS table_code
     FROM table_group_members AS m
     JOIN dining_tables AS dt ON dt.venue_id = m.venue_id AND dt.id = m.table_id
     WHERE m.organization_id = ? AND m.venue_id = ? AND m.left_at IS NULL AND m.day_business_date = ?
       AND m.table_id IN (${placeholders})
     ORDER BY m.table_id FOR UPDATE`,
    [actor.organizationId, actor.venueId, day, ...tableIds],
  )
  const conflicts = rows.filter((row) => Number(row.group_id) !== allowedGroupId)
  if (conflicts.length) {
    throw new AppError(
      409,
      'TABLE_ALREADY_GROUPED',
      `Bàn ${conflicts.map((row) => row.table_code).join(', ')} đang thuộc một cụm khác.`,
      { conflictingTableIds: conflicts.map((row) => Number(row.table_id)) },
    )
  }
}

/**
 * B1.6: within one cluster every member must share one claim, or all be empty.
 * Two tables carrying two different bookings would make the cluster's identity
 * ambiguous and could lose a bill, so it is refused rather than guessed.
 */
async function assertSingleClaim(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  claims: { sql: string; params: string[] },
): Promise<ClaimRow | null> {
  const placeholders = tableIds.map(() => '?').join(',')
  const [rows] = await connection.execute<ClaimRow[]>(
    `SELECT a.table_id, a.kind, a.hold_id, a.visit_id
     FROM table_allocations AS a
     WHERE a.organization_id = ? AND a.venue_id = ? AND a.released_at IS NULL
       AND a.table_id IN (${placeholders})
       AND ${claims.sql}
     ORDER BY a.table_id, a.id FOR UPDATE`,
    [actor.organizationId, actor.venueId, ...tableIds, ...claims.params],
  )
  if (!rows.length) return null

  const claimKey = (row: ClaimRow): string => `${row.kind}:${row.visit_id ?? row.hold_id}`
  const keys = new Set(rows.map(claimKey))
  if (keys.size > 1) {
    throw new AppError(
      409,
      'TABLE_GROUP_MULTIPLE_CLAIMS',
      'Các bàn đang thuộc những booking hoặc lượt khách khác nhau.',
      { conflictingTableIds: [...new Set(rows.map((row) => Number(row.table_id)))] },
    )
  }
  const claimed = new Set(rows.map((row) => Number(row.table_id)))
  const empty = tableIds.filter((id) => !claimed.has(id))
  if (empty.length) {
    throw new AppError(
      409,
      'TABLE_GROUP_MIXED_STATE',
      'Không thể ghép bàn trống với bàn đang có khách hoặc đang được giữ.',
      { conflictingTableIds: empty },
    )
  }
  return rows[0]!
}

/**
 * 21/12/2026 — người gọi chỉ có `table.group.service` không động vào bàn đang giữ cho lịch hôm nay (booking hay
 * Bàn chờ). Gọi sau khi đã khoá bàn và đọc có khoá: màn Phục vụ không kiểm lại khi chỉ bỏ bàn, nên lịch Lễ tân
 * vừa đặt phải được thấy ở đây. Không nói lịch của ai.
 */
async function assertNotReservedToday(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  today: string,
): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { table_id: number; table_code: string })[]>(
    `SELECT a.table_id, dt.code AS table_code
     FROM table_allocations AS a
     JOIN dining_tables AS dt ON dt.venue_id = a.venue_id AND dt.id = a.table_id
     WHERE a.organization_id = ? AND a.venue_id = ? AND a.released_at IS NULL
       AND a.kind = 'HOLD' AND a.business_date = ? AND a.table_id IN (${tableIds.map(() => '?').join(',')})
     ORDER BY a.table_id, a.id FOR UPDATE OF a`,
    [actor.organizationId, actor.venueId, today, ...tableIds],
  )
  if (!rows.length) return
  // Một bàn có thể mang nhiều phiên đặt trong ngày.
  const reserved = new Map(rows.map((row) => [Number(row.table_id), row.table_code]))
  throw new AppError(
    409,
    'TABLE_RESERVED_FOR_BOOKING',
    `Bàn ${[...reserved.values()].join(', ')} có lịch đặt. Nhờ Lễ tân đổi.`,
    { conflictingTableIds: [...reserved.keys()] },
  )
}

/* ------------------------------------------------------------------ *
 * Read
 * ------------------------------------------------------------------ */

async function activeMembers(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  groupId: number,
  lock: boolean,
): Promise<MemberRow[]> {
  const [rows] = await connection.execute<MemberRow[]>(
    `SELECT m.id, m.table_id, dt.code AS table_code, dt.capacity AS table_capacity, dt.zone_id
     FROM table_group_members AS m
     JOIN dining_tables AS dt ON dt.venue_id = m.venue_id AND dt.id = m.table_id
     WHERE m.organization_id = ? AND m.venue_id = ? AND m.group_id = ? AND m.left_at IS NULL
     ORDER BY m.table_id${lock ? ' FOR UPDATE' : ''}`,
    [actor.organizationId, actor.venueId, groupId],
  )
  return rows
}

/* ------------------------------------------------------------------ *
 * Sơ đồ cụm theo ngày (13/12/2026, docs/superpowers/specs/2026-12-13-day-scoped-table-clusters-design.md)
 * ------------------------------------------------------------------ */

/** Ngày của sơ đồ đang sửa: ngày Lễ tân đang xem, mặc định hôm nay. Không sửa sơ đồ của ngày đã qua. */
function layoutDay(businessDate: string | undefined, today: string, serviceOnly?: true): string {
  if (businessDate === undefined) return today
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    throw new AppError(400, 'INVALID_BUSINESS_DATE', 'Ngày kinh doanh không hợp lệ.')
  }
  if (serviceOnly && businessDate !== today) {
    throw new AppError(403, 'PERMISSION_DENIED', 'Tài khoản chỉ được ghép, tách cụm bàn trống của hôm nay.')
  }
  if (businessDate < today) {
    throw new AppError(409, 'LAYOUT_DAY_PASSED', 'Không sửa được sơ đồ cụm của ngày đã qua.')
  }
  return businessDate
}

/** Khoá dòng của các bàn theo thứ tự id, không kiểm gì thêm. Ai đổi cụm hay ghi chỗ giữ đều khoá bàn trước. */
export async function lockTableRows(connection: PoolConnection, actor: AuthenticatedActor, tableIds: number[]): Promise<void> {
  const ids = [...new Set(tableIds)].sort((left, right) => left - right)
  if (!ids.length) return
  await connection.execute(
    `SELECT id FROM dining_tables
     WHERE organization_id = ? AND venue_id = ? AND id IN (${ids.map(() => '?').join(',')})
     ORDER BY id FOR UPDATE`,
    [actor.organizationId, actor.venueId, ...ids],
  )
}

/**
 * Bảo đảm ngày `day` có sơ đồ cụm riêng. Lần đầu: ghi table_group_day_plans, chép mọi cụm mặc định đang có
 * (cùng ký hiệu, tên, phiên bản) thành cụm của ngày đó, rồi chuyển các lượt giữ / khách của CHÍNH ngày đó
 * đang trỏ vào cụm mặc định sang bản chép — để sơ đồ, Tách bàn và đặt bàn của ngày đó chỉ thấy cụm của nó.
 */
export async function ensureDayPlan(connection: PoolConnection, actor: AuthenticatedActor, day: string): Promise<void> {
  const [inserted] = await connection.execute<ResultSetHeader>(
    `INSERT IGNORE INTO table_group_day_plans (organization_id, venue_id, business_date, created_by_user_id)
     VALUES (?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, day, actor.userId],
  )
  if (inserted.affectedRows !== 1) return
  // Khoá bàn trước khi đổi mã cụm, như mọi lệnh sửa cụm (xem resolveLayoutExpansion): máy khác đang đặt bàn
  // của cụm mặc định thì hoặc ghi xong trước và được chuyển sang bản chép, hoặc chờ rồi đọc thấy bản chép.
  const [clustered] = await connection.execute<(RowDataPacket & { table_id: number })[]>(
    `SELECT m.table_id FROM table_group_members AS m
     JOIN table_groups AS g ON g.organization_id = m.organization_id AND g.venue_id = m.venue_id AND g.id = m.group_id
     WHERE m.organization_id = ? AND m.venue_id = ? AND m.left_at IS NULL
       AND g.origin = 'LAYOUT' AND g.dissolved_at IS NULL AND g.day_business_date IS NULL`,
    [actor.organizationId, actor.venueId],
  )
  await lockTableRows(connection, actor, clustered.map((row) => Number(row.table_id)))

  const [defaults] = await connection.execute<LayoutGroupRow[]>(
    `SELECT id, origin, symbol_no, name, version, business_date, day_business_date, formed_at, dissolved_at
     FROM table_groups
     WHERE organization_id = ? AND venue_id = ? AND origin = 'LAYOUT'
       AND dissolved_at IS NULL AND day_business_date IS NULL
     ORDER BY id FOR UPDATE`,
    [actor.organizationId, actor.venueId],
  )
  for (const source of defaults) {
    const [members] = await connection.execute<(RowDataPacket & { table_id: number })[]>(
      `SELECT m.table_id FROM table_group_members AS m
       JOIN dining_tables AS dt ON dt.venue_id = m.venue_id AND dt.id = m.table_id AND dt.status <> 'RETIRED'
       WHERE m.organization_id = ? AND m.venue_id = ? AND m.group_id = ? AND m.left_at IS NULL
       ORDER BY m.table_id`,
      [actor.organizationId, actor.venueId, Number(source.id)],
    )
    // Cụm mặc định chỉ còn một bàn sống (bàn kia đã bỏ khỏi sơ đồ) không còn là cụm, như sơ đồ hiển thị.
    if (members.length < 2) continue
    const [copy] = await connection.execute<ResultSetHeader>(
      `INSERT INTO table_groups
        (organization_id, venue_id, origin, business_date, day_business_date, day_source_group_id,
         symbol_no, name, version, formed_at, formed_by_user_id)
       VALUES (?, ?, 'LAYOUT', ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?)`,
      [actor.organizationId, actor.venueId, day, day, Number(source.id), Number(source.symbol_no),
        source.name, Number(source.version), actor.userId],
    )
    for (const member of members) {
      await connection.execute(
        `INSERT INTO table_group_members
          (organization_id, venue_id, group_id, day_business_date, table_id, joined_at, joined_by_user_id)
         VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?)`,
        [actor.organizationId, actor.venueId, copy.insertId, day, Number(member.table_id), actor.userId],
      )
    }
    await connection.execute(
      `UPDATE table_allocations SET group_id = ?
       WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND business_date = ? AND released_at IS NULL`,
      [copy.insertId, actor.organizationId, actor.venueId, Number(source.id), day],
    )
  }
}

/**
 * Cụm mà thao tác trên ngày `day` thật sự sửa. Máy khách gửi id cụm nó thấy trên sơ đồ ngày đó: id cụm mặc
 * định (ngày chưa có sơ đồ riêng lúc nó tải) thì đổi sang bản chép của ngày; id cụm của ngày khác thì từ chối.
 */
async function groupForDay(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  groupId: number,
  day: string,
): Promise<LayoutGroupRow> {
  const group = await loadGroup(connection, actor, groupId, true)
  const groupDay = group.day_business_date === null ? null : dateOnly(group.day_business_date)
  if (groupDay === day) return group
  if (groupDay !== null) {
    throw new AppError(409, 'TABLE_GROUP_OTHER_DAY', 'Cụm bàn thuộc sơ đồ của ngày khác. Hãy tải lại sơ đồ.')
  }
  const [copies] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM table_groups
     WHERE organization_id = ? AND venue_id = ? AND day_business_date = ? AND day_source_group_id = ?
     ORDER BY id DESC LIMIT 1`,
    [actor.organizationId, actor.venueId, day, groupId],
  )
  if (!copies[0]) {
    throw new AppError(409, 'TABLE_GROUP_ALREADY_DISSOLVED', 'Cụm bàn không còn trên sơ đồ ngày này.')
  }
  return loadGroup(connection, actor, Number(copies[0].id), true)
}

/**
 * SQL + tham số: lượt khách / lượt giữ nào làm bàn "bận" trên sơ đồ ngày `day`. Hôm nay: khách đang ngồi (ngày
 * nào cũng vậy) và lượt giữ của hôm nay, như trước. Ngày khác: chỉ lượt giữ / khách của chính ngày đó.
 */
function claimsOnDay(day: string, today: string): { sql: string; params: string[] } {
  return day === today ? { sql: claimCountsToday, params: [today] } : { sql: 'a.business_date = ?', params: [day] }
}

/** `table.group.service` chỉ dành cho bàn trống; ghép bàn cho khách đang ngồi đi qua /visits/:id/merge. */
const serviceOnlyInUseMessage = 'Bàn đang có khách. Chỉ ghép, tách được cụm bàn trống.'

function groupInUseError(claim: ClaimRow, message: string): AppError {
  return new AppError(409, 'TABLE_GROUP_IN_USE', message, {
    holdId: claim.hold_id === null ? null : Number(claim.hold_id),
    visitId: claim.visit_id === null ? null : Number(claim.visit_id),
  })
}

function dayMonth(businessDate: string): string {
  return `${businessDate.slice(8, 10)}/${businessDate.slice(5, 7)}`
}

/**
 * 13/12/2026 (Lễ tân: "ghép bàn hôm nay mà bị chặn vì booking ngày mai là vô lý"): khi dựng, sửa hay
 * tách cụm, chỉ khách đang ngồi (USAGE, ngày nào cũng vậy) và lượt giữ của CHÍNH ngày kinh doanh hôm
 * nay mới tính là bàn bận. Lượt giữ cho booking ngày khác không hiện trên sơ đồ hôm nay, nên không chặn.
 * Booking đó giữ nhóm bàn riêng của nó; tới ngày, đặt/check-in vào một bàn của cụm sẽ lấy cả cụm như
 * mọi booking khác.
 */
const claimCountsToday = "(a.kind = 'USAGE' OR a.business_date = ?)"

async function todayBusinessDate(connection: PoolConnection, actor: AuthenticatedActor, now?: Date): Promise<string> {
  return businessDateAt(now ?? applicationNow(), await getVenueShift(actor, connection))
}

async function currentClaim(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  /** Lệnh sửa cụm truyền `claims`: đọc có khoá để thấy booking máy khác vừa ghi trong lúc lệnh này chờ. */
  claims?: { sql: string; params: string[] },
  /**
   * Sự cố 20/12/2026: tách / bỏ bàn khỏi cụm sơ đồ `layoutGroupId` thì bỏ qua lượt khách / lượt giữ đang gắn
   * với một NHÓM TẠM (CLAIM) khác còn hoạt động. Lượt đó không dùng cụm sơ đồ này (vd. booking đặt trên cụm
   * rồi ghép thêm bàn ngoài cụm → chuyển sang nhóm tạm, sau đó Tách và nhả vài bàn), nên tách cụm sơ đồ không
   * đụng tới nó. Lượt gắn chính cụm này, gắn cụm sơ đồ khác hoặc không có nhóm vẫn chặn như cũ.
   * Người gọi `serviceOnly` không được bỏ qua: quyền đó chỉ dành cho cụm mà mọi bàn đều trống.
   */
  layoutGroupId?: number,
): Promise<ClaimRow | null> {
  if (!tableIds.length) return null
  const placeholders = tableIds.map(() => '?').join(',')
  const otherClaimGroup = layoutGroupId === undefined ? '' : `
       AND NOT EXISTS (
         SELECT 1 FROM table_groups AS cg
         WHERE cg.organization_id = a.organization_id AND cg.venue_id = a.venue_id AND cg.id = a.group_id
           AND cg.id <> ? AND cg.origin = 'CLAIM' AND cg.dissolved_at IS NULL)`
  const [rows] = await connection.execute<ClaimRow[]>(
    `SELECT a.table_id, a.kind, a.hold_id, a.visit_id FROM table_allocations AS a
     WHERE a.organization_id = ? AND a.venue_id = ? AND a.released_at IS NULL
       AND a.table_id IN (${placeholders})
       ${claims === undefined ? '' : `AND ${claims.sql}`}${otherClaimGroup}
     ORDER BY CASE WHEN a.kind = 'USAGE' THEN 0 ELSE 1 END, a.id DESC
     LIMIT 1${claims === undefined ? '' : ' FOR UPDATE'}`,
    [actor.organizationId, actor.venueId, ...tableIds, ...(claims?.params ?? []),
      ...(layoutGroupId === undefined ? [] : [layoutGroupId])],
  )
  return rows[0] ?? null
}

async function buildView(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  group: LayoutGroupRow,
  members: MemberRow[],
): Promise<LayoutGroupView> {
  const tables = members.map((row) => ({
    id: Number(row.table_id),
    code: row.table_code,
    capacity: Number(row.table_capacity),
  }))
  const claim = group.dissolved_at === null
    ? await currentClaim(connection, actor, tables.map((table) => table.id))
    : null
  const symbolNo = Number(group.symbol_no)
  return {
    groupId: Number(group.id),
    groupCode: layoutGroupCode(Number(group.id)),
    symbolNo,
    displayCode: groupDisplayCode(symbolNo),
    name: group.name ?? groupDisplayCode(symbolNo),
    status: group.dissolved_at === null ? 'ACTIVE' : 'DISSOLVED',
    version: Number(group.version),
    zoneId: Number(members[0]?.zone_id ?? 0),
    tableIds: tables.map((table) => table.id),
    tableCodes: tables.map((table) => table.code),
    tables,
    // Capacity always comes from the member tables' real data, never a constant.
    totalCapacity: tables.reduce((total, table) => total + table.capacity, 0),
    formedAt: isoDateTime(group.formed_at),
    dissolvedAt: group.dissolved_at === null ? null : isoDateTime(group.dissolved_at),
    inUseBy: claim === null
      ? null
      : {
          kind: claim.kind,
          holdId: claim.hold_id === null ? null : Number(claim.hold_id),
          visitId: claim.visit_id === null ? null : Number(claim.visit_id),
        },
  }
}

async function loadGroup(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  groupId: number,
  lock: boolean,
): Promise<LayoutGroupRow> {
  const [rows] = await connection.execute<LayoutGroupRow[]>(
    `SELECT id, origin, symbol_no, name, version, business_date, day_business_date, formed_at, dissolved_at
     FROM table_groups
     WHERE organization_id = ? AND venue_id = ? AND id = ?${lock ? ' FOR UPDATE' : ''}`,
    [actor.organizationId, actor.venueId, groupId],
  )
  const group = rows[0]
  if (!group || group.origin !== 'LAYOUT') {
    throw new AppError(404, 'TABLE_GROUP_NOT_FOUND', 'Không tìm thấy cụm bàn.')
  }
  return group
}

export async function listLayoutGroups(
  actor: AuthenticatedActor,
  options: { includeDissolved?: boolean; limit?: number; businessDate?: string; now?: Date } = {},
): Promise<{ groups: LayoutGroupView[] }> {
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 200)
  const connection = await databasePool.getConnection()
  try {
    // Mặc định: các cụm trên sơ đồ hôm nay (hoặc ngày được hỏi). includeDissolved: mọi cụm, kể cả lịch sử.
    const day = options.businessDate ?? await todayBusinessDate(connection, actor, options.now)
    const [rows] = await connection.execute<LayoutGroupRow[]>(
      `SELECT g.id, g.origin, g.symbol_no, g.name, g.version, g.business_date, g.day_business_date,
         g.formed_at, g.dissolved_at
       FROM table_groups AS g
       WHERE g.organization_id = ? AND g.venue_id = ? AND g.origin = 'LAYOUT'
         ${options.includeDissolved ? '' : `AND ${layoutGroupOnDate('g')}`}
       ORDER BY g.id DESC
       LIMIT ${limit}`,
      [actor.organizationId, actor.venueId, ...(options.includeDissolved ? [] : [day, day])],
    )
    const groups: LayoutGroupView[] = []
    for (const row of rows) {
      // A dissolved cluster has no active members; its history is read from the
      // audit log, so the view reports the cluster without resurrecting members.
      groups.push(await buildView(connection, actor, row, await activeMembers(connection, actor, Number(row.id), false)))
    }
    return { groups }
  } finally {
    connection.release()
  }
}

export async function getLayoutGroup(
  actor: AuthenticatedActor,
  groupId: number,
): Promise<{ group: LayoutGroupView }> {
  const connection = await databasePool.getConnection()
  try {
    const group = await loadGroup(connection, actor, groupId, false)
    return { group: await buildView(connection, actor, group, await activeMembers(connection, actor, groupId, false)) }
  } finally {
    connection.release()
  }
}

/* ------------------------------------------------------------------ *
 * Write
 * ------------------------------------------------------------------ */

function assertName(name: unknown): string | null {
  if (name === undefined || name === null) return null
  if (typeof name !== 'string') throw new AppError(400, 'INVALID_GROUP_NAME', 'Tên cụm bàn không hợp lệ.')
  const trimmed = name.trim()
  if (!trimmed) return null
  if (trimmed.length > 60) throw new AppError(400, 'INVALID_GROUP_NAME', 'Tên cụm bàn không được vượt quá 60 ký tự.')
  return trimmed
}

/**
 * A unique-key collision here means another device committed a conflicting merge
 * between our locks and our insert. It is a concurrency outcome, not a bug, so it
 * surfaces as a conflict the client can resolve by reloading.
 */
function translateConstraintError(error: unknown): never {
  const code = (error as { code?: string } | null)?.code
  const message = (error as { sqlMessage?: string } | null)?.sqlMessage ?? ''
  if (code === 'ER_DUP_ENTRY' && message.includes('uq_group_member_active')) {
    throw new AppError(409, 'TABLE_ALREADY_GROUPED', 'Một bàn vừa được ghép vào cụm khác. Hãy tải lại sơ đồ.')
  }
  if (code === 'ER_DUP_ENTRY') {
    throw new AppError(409, 'TABLE_GROUP_CONFLICT', 'Cụm bàn vừa được thay đổi trên máy khác. Hãy tải lại sơ đồ.')
  }
  throw error
}

export async function createLayoutGroup(
  actor: AuthenticatedActor,
  input: CreateLayoutGroupInput,
  transaction?: PoolConnection,
): Promise<MutateLayoutGroupResult> {
  const name = assertName(input.name)
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()
    const today = await todayBusinessDate(connection, actor, input.now)
    const day = layoutDay(input.businessDate, today, input.serviceOnly)
    const tableIds = await resolveTableIds(connection, actor, input)
    // A cluster is at least two physical tables; one table is not a cluster.
    if (tableIds.length < 2) {
      throw new AppError(400, 'MERGE_REQUIRES_MULTIPLE_TABLES', 'Cần chọn ít nhất hai bàn để ghép.')
    }

    const tables = await lockLayoutTables(connection, actor, tableIds, input.spareOverrideConfirmed)
    await assertAdjacency(connection, actor, tableIds)
    // Ghép trên sơ đồ ngày `day` chỉ sửa sơ đồ của ngày đó.
    await ensureDayPlan(connection, actor, day)
    if (input.serviceOnly) await assertNotReservedToday(connection, actor, tableIds, today)
    await assertNotGroupedElsewhere(connection, actor, tableIds, null, day)
    const claim = await assertSingleClaim(connection, actor, tableIds, claimsOnDay(day, today))
    if (input.serviceOnly && claim) throw groupInUseError(claim, serviceOnlyInUseMessage)

    // createTableGroup takes the venue row FOR UPDATE to allocate a symbol, which
    // serialises every cluster creation in this venue: two devices merging at the
    // same moment queue instead of racing.
    const created = await createTableGroup(connection, actor, {
      origin: 'LAYOUT', dayBusinessDate: day, ...(name ? { name } : {}),
    })
    for (const tableId of tableIds) {
      await connection.execute(
        `INSERT INTO table_group_members
          (organization_id, venue_id, group_id, day_business_date, table_id, joined_at, joined_by_user_id)
         VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?)`,
        [actor.organizationId, actor.venueId, created.id, day, tableId, actor.userId],
      ).catch(translateConstraintError)
    }

    const group = await loadGroup(connection, actor, created.id, false)
    const members = await activeMembers(connection, actor, created.id, false)
    const view = await buildView(connection, actor, group, members)
    const changeSeq = await nextVenueChangeSequence(connection, actor)
    const [logged] = await connection.execute<ResultSetHeader>(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
         action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'TABLE_GROUP_FORMED', 'table_group', ?, NULL, ?, CAST(? AS JSON), 'MANUAL', 0)`,
      [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId,
        actor.authSessionId ?? null, created.id, view.version,
        JSON.stringify([{
          type: 'table_group_formed',
          origin: 'LAYOUT',
          groupId: created.id,
          groupCode: view.groupCode,
          symbolNo: view.symbolNo,
          memberTableIds: view.tableIds,
          memberTableCodes: view.tableCodes,
          totalCapacity: view.totalCapacity,
          // Audited: which spare tables were pulled in, and that someone confirmed it.
          spareTableCodes: tables.filter((table) => Boolean(table.is_spare)).map((table) => table.code),
          spareOverrideConfirmed: Boolean(input.spareOverrideConfirmed),
          businessDate: day,
        }])],
    )

    if (ownsTransaction) await connection.commit()
    return {
      operationId: logged.insertId,
      changeSeq: Number(changeSeq),
      summary: `Đã ghép ${view.tableCodes.join(' + ')} thành cụm ${view.displayCode} (${view.totalCapacity} chỗ)`
        + `${day === today ? '' : ` cho ngày ${dayMonth(day)}`}.`,
      undoable: false,
      group: view,
    }
  } catch (error) {
    if (ownsTransaction) await connection.rollback()
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

/**
 * 13/12/2026 — gộp cụm: giải tán các cụm LAYOUT khác đang chứa bàn thêm vào, để bàn của chúng vào cụm
 * đích. Chỉ khi lấy TRỌN cụm đó và cụm đó không còn lượt giữ hay khách nào, kể cả booking ngày khác:
 * lượt giữ ấy trỏ tới mã cụm, giải tán sẽ làm nó mồ côi. Lấy một phần cụm thì bỏ qua, để
 * `assertNotGroupedElsewhere` từ chối như trước. Không ghi nhật ký riêng: thao tác thêm bàn ghi chung.
 */
async function absorbWholeGroups(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  targetGroupId: number,
  additions: number[],
  day: string,
): Promise<{ groupId: number; groupCode: string; tableIds: number[] }[]> {
  const placeholders = additions.map(() => '?').join(',')
  const [owners] = await connection.execute<(RowDataPacket & { group_id: number })[]>(
    `SELECT DISTINCT m.group_id
     FROM table_group_members AS m
     JOIN table_groups AS g ON g.organization_id = m.organization_id AND g.venue_id = m.venue_id AND g.id = m.group_id
     WHERE m.organization_id = ? AND m.venue_id = ? AND m.left_at IS NULL AND g.origin = 'LAYOUT'
       AND g.dissolved_at IS NULL AND m.day_business_date = ? AND m.group_id <> ? AND m.table_id IN (${placeholders})
     ORDER BY m.group_id`,
    [actor.organizationId, actor.venueId, day, targetGroupId, ...additions],
  )
  const absorbed: { groupId: number; groupCode: string; tableIds: number[] }[] = []
  for (const owner of owners) {
    const groupId = Number(owner.group_id)
    const group = await loadGroup(connection, actor, groupId, true)
    const members = await activeMembers(connection, actor, groupId, true)
    const memberIds = members.map((row) => Number(row.table_id))
    if (!memberIds.every((id) => additions.includes(id))) continue
    const [inUse] = await connection.execute<(RowDataPacket & { id: number })[]>(
      `SELECT id FROM table_allocations
       WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND released_at IS NULL LIMIT 1`,
      [actor.organizationId, actor.venueId, groupId],
    )
    if (inUse.length) {
      throw new AppError(
        409,
        'TABLE_GROUP_IN_USE',
        `Cụm ${layoutGroupCode(groupId)} đang có khách hoặc đang giữ cho booking. Nhả bàn hoặc đổi bàn trước khi gộp.`,
      )
    }
    await connection.execute(
      `UPDATE table_group_members
       SET left_at = UTC_TIMESTAMP(3), left_by_user_id = ?, left_reason = 'GROUP_MERGED'
       WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND left_at IS NULL`,
      [actor.userId, actor.organizationId, actor.venueId, groupId],
    )
    const [dissolved] = await connection.execute<ResultSetHeader>(
      `UPDATE table_groups
       SET dissolved_at = UTC_TIMESTAMP(3), dissolved_by_user_id = ?, version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND dissolved_at IS NULL AND version = ?`,
      [actor.userId, actor.organizationId, actor.venueId, groupId, Number(group.version)],
    )
    if (dissolved.affectedRows !== 1) {
      throw new AppError(409, 'TABLE_GROUP_CONFLICT', 'Cụm bàn vừa được thay đổi trên máy khác.')
    }
    absorbed.push({ groupId, groupCode: layoutGroupCode(groupId), tableIds: memberIds })
  }
  return absorbed
}

export async function addLayoutGroupMembers(
  actor: AuthenticatedActor,
  input: AddLayoutGroupMembersInput,
  transaction?: PoolConnection,
): Promise<MutateLayoutGroupResult> {
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()
    const today = await todayBusinessDate(connection, actor, input.now)
    const day = layoutDay(input.businessDate, today, input.serviceOnly)
    const requested = await resolveTableIds(connection, actor, input)
    if (!requested.length) {
      throw new AppError(400, 'INVALID_TABLE_CODES', 'Cần chọn ít nhất một bàn để thêm vào cụm.')
    }

    await ensureDayPlan(connection, actor, day)
    const group = await groupForDay(connection, actor, input.groupId, day)
    const groupId = Number(group.id)
    if (group.dissolved_at !== null) {
      throw new AppError(409, 'TABLE_GROUP_ALREADY_DISSOLVED', 'Cụm bàn đã được tách trước đó.')
    }
    if (Number(group.version) !== input.version) {
      throw new AppError(409, 'TABLE_GROUP_VERSION_CONFLICT', 'Cụm bàn vừa được thay đổi trên máy khác.', {
        currentVersion: Number(group.version),
      })
    }

    const existing = await activeMembers(connection, actor, groupId, true)
    const existingIds = existing.map((row) => Number(row.table_id))
    const additions = requested.filter((id) => !existingIds.includes(id))
    if (!additions.length) {
      throw new AppError(409, 'TABLE_ASSIGNMENT_UNCHANGED', 'Các bàn đã chọn đều đã thuộc cụm này.')
    }
    const removals = [...new Set(input.removeTableIds ?? [])]
    if (removals.some((id) => !existingIds.includes(id))) {
      throw new AppError(409, 'TABLE_NOT_IN_GROUP', 'Bàn đã chọn không thuộc cụm này.')
    }
    if (removals.length && existingIds.length + additions.length - removals.length < 2) {
      throw new AppError(400, 'INVALID_TABLE_CODES', 'Cần chọn ít nhất hai bàn để ghép cụm.')
    }

    const combined = [...new Set([...existingIds, ...additions])].sort((left, right) => left - right)
    const tables = await lockLayoutTables(connection, actor, combined, input.spareOverrideConfirmed, removals)
    await assertAdjacency(connection, actor, tables.map((table) => Number(table.id)))
    // `combined` gồm cả bàn sắp bỏ ra; cụm bị gộp chỉ được gộp khi mọi bàn của nó nằm trong `additions`.
    if (input.serviceOnly) await assertNotReservedToday(connection, actor, combined, today)
    const absorbedGroups = input.absorbGroups
      ? await absorbWholeGroups(connection, actor, groupId, additions, day)
      : []
    await assertNotGroupedElsewhere(connection, actor, additions, null, day)
    const claim = await assertSingleClaim(connection, actor, combined, claimsOnDay(day, today))
    if (input.serviceOnly && claim) throw groupInUseError(claim, serviceOnlyInUseMessage)

    for (const tableId of additions) {
      await connection.execute(
        `INSERT INTO table_group_members
          (organization_id, venue_id, group_id, day_business_date, table_id, joined_at, joined_by_user_id)
         VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?)`,
        [actor.organizationId, actor.venueId, groupId, day, tableId, actor.userId],
      ).catch(translateConstraintError)
    }
    const [bumped] = await connection.execute<ResultSetHeader>(
      `UPDATE table_groups SET version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ? AND dissolved_at IS NULL`,
      [actor.organizationId, actor.venueId, groupId, input.version],
    )
    if (bumped.affectedRows !== 1) {
      throw new AppError(409, 'TABLE_GROUP_VERSION_CONFLICT', 'Cụm bàn vừa được thay đổi trên máy khác.')
    }

    const updated = await loadGroup(connection, actor, groupId, false)
    const view = await buildView(connection, actor, updated, await activeMembers(connection, actor, groupId, false))
    const changeSeq = await nextVenueChangeSequence(connection, actor)
    const [logged] = await connection.execute<ResultSetHeader>(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
         action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'TABLE_GROUP_MEMBERS_ADDED', 'table_group', ?, ?, ?, CAST(? AS JSON), 'MANUAL', 0)`,
      [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId,
        actor.authSessionId ?? null, groupId, input.version, view.version,
        JSON.stringify([{
          type: 'table_group_members_added',
          groupId,
          businessDate: day,
          groupCode: view.groupCode,
          addedTableIds: additions,
          previousTableIds: existingIds,
          memberTableIds: view.tableIds,
          totalCapacity: view.totalCapacity,
          spareTableCodes: tables.filter((table) => Boolean(table.is_spare)).map((table) => table.code),
          spareOverrideConfirmed: Boolean(input.spareOverrideConfirmed),
          ...(absorbedGroups.length ? { absorbedGroups } : {}),
        }])],
    )

    if (removals.length) {
      // The id may be the new day copy. Both mutations share the same transaction,
      // including their logs, so a refused removal also rolls back absorption.
      const removed = await removeLayoutGroupMembers(actor, {
        groupId, version: view.version, tableIds: removals, businessDate: day, ...(input.now ? { now: input.now } : {}),
        ...(input.serviceOnly ? { serviceOnly: input.serviceOnly } : {}),
      }, connection)
      if (!removed.group) throw new AppError(409, 'TABLE_GROUP_ALREADY_DISSOLVED', 'Cụm bàn đã được tách trước đó.')
      if (ownsTransaction) await connection.commit()
      return {
        operationId: removed.operationId,
        changeSeq: removed.changeSeq,
        summary: `Đã cập nhật cụm ${removed.group.displayCode} gồm ${removed.group.tableCodes.join(' + ')} (${removed.group.totalCapacity} chỗ).`,
        undoable: false,
        group: removed.group,
      }
    }
    if (ownsTransaction) await connection.commit()
    return {
      operationId: logged.insertId,
      changeSeq: Number(changeSeq),
      summary: absorbedGroups.length
        ? `Đã gộp ${absorbedGroups.map((group) => group.groupCode).join(', ')} vào cụm ${view.displayCode}; cụm nay có ${view.totalCapacity} chỗ.`
        : `Đã thêm bàn vào cụm ${view.displayCode}; cụm nay có ${view.totalCapacity} chỗ.`,
      undoable: false,
      group: view,
    }
  } catch (error) {
    if (ownsTransaction) await connection.rollback()
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

/**
 * 13/12/2026 — bỏ riêng bàn khỏi cụm (Lễ tân: "tách một bàn ra, đừng tách hết").
 *
 * Cụm giữ id, ký hiệu và lịch sử; bàn bỏ ra nhận left_at với lý do MEMBER_REMOVED. Còn dưới hai bàn
 * thì không còn là cụm: đi đúng đường Tách bàn trong cùng transaction. Cụm đang có khách hay đang giữ
 * cho booking thì từ chối như Tách bàn — tách bàn của khách đi qua /split, nơi chọn bàn giữ lại.
 */
export async function removeLayoutGroupMembers(
  actor: AuthenticatedActor,
  input: RemoveLayoutGroupMembersInput,
  transaction?: PoolConnection,
): Promise<RemoveLayoutGroupMembersResult> {
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()
    const today = await todayBusinessDate(connection, actor, input.now)
    const day = layoutDay(input.businessDate, today, input.serviceOnly)
    const requested = await resolveTableIds(connection, actor, input)
    if (!requested.length) {
      throw new AppError(400, 'INVALID_TABLE_CODES', 'Cần chọn ít nhất một bàn để tách khỏi cụm.')
    }

    // Bỏ bàn trên sơ đồ ngày `day` chỉ sửa sơ đồ của ngày đó.
    await ensureDayPlan(connection, actor, day)
    const group = await groupForDay(connection, actor, input.groupId, day)
    const groupId = Number(group.id)
    if (group.dissolved_at !== null) {
      throw new AppError(409, 'TABLE_GROUP_ALREADY_DISSOLVED', 'Cụm bàn đã được tách trước đó.')
    }
    if (Number(group.version) !== input.version) {
      throw new AppError(409, 'TABLE_GROUP_VERSION_CONFLICT', 'Cụm bàn vừa được thay đổi trên máy khác.', {
        currentVersion: Number(group.version),
      })
    }

    const existing = await activeMembers(connection, actor, groupId, true)
    const existingIds = existing.map((row) => Number(row.table_id))
    if (requested.some((id) => !existingIds.includes(id))) {
      throw new AppError(409, 'TABLE_NOT_IN_GROUP', 'Bàn đã chọn không thuộc cụm này.')
    }

    if (input.serviceOnly) await assertNotReservedToday(connection, actor, existingIds, today)

    const remaining = existingIds.filter((id) => !requested.includes(id))
    if (remaining.length < 2) {
      const dissolved = await dissolveLayoutGroup(
        actor,
        {
          groupId, version: input.version, businessDate: day, ...(input.now ? { now: input.now } : {}),
          ...(input.serviceOnly ? { serviceOnly: input.serviceOnly } : {}),
        },
        connection,
      )
      if (ownsTransaction) await connection.commit()
      return {
        operationId: dissolved.operationId,
        changeSeq: dissolved.changeSeq,
        summary: dissolved.summary,
        undoable: false,
        groupId,
        status: 'DISSOLVED',
        group: null,
        releasedTableIds: dissolved.releasedTableIds,
        businessDate: day,
      }
    }

    const claim = await currentClaim(
      connection, actor, existingIds, claimsOnDay(day, today), input.serviceOnly ? undefined : groupId,
    )
    if (claim) {
      throw groupInUseError(
        claim,
        day === today
          ? 'Cụm bàn đang có khách hoặc đang được giữ cho một booking. Dùng Tách bàn để chọn bàn giữ lại.'
          : `Ngày ${dayMonth(day)} cụm bàn đang được giữ cho một booking. Đổi bàn cho booking đó trước khi tách.`,
      )
    }
    // Phần còn lại vẫn phải là một cụm hợp lệ: bỏ bàn ở giữa không được làm cụm đứt đôi.
    await assertAdjacency(connection, actor, remaining)

    const placeholders = requested.map(() => '?').join(',')
    await connection.execute(
      `UPDATE table_group_members
       SET left_at = UTC_TIMESTAMP(3), left_by_user_id = ?, left_reason = 'MEMBER_REMOVED'
       WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND left_at IS NULL
         AND table_id IN (${placeholders})`,
      [actor.userId, actor.organizationId, actor.venueId, groupId, ...requested],
    )
    const [bumped] = await connection.execute<ResultSetHeader>(
      `UPDATE table_groups SET version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ? AND dissolved_at IS NULL`,
      [actor.organizationId, actor.venueId, groupId, input.version],
    )
    if (bumped.affectedRows !== 1) {
      throw new AppError(409, 'TABLE_GROUP_VERSION_CONFLICT', 'Cụm bàn vừa được thay đổi trên máy khác.')
    }

    const updated = await loadGroup(connection, actor, groupId, false)
    const view = await buildView(connection, actor, updated, await activeMembers(connection, actor, groupId, false))
    const removedCodes = existing.filter((row) => requested.includes(Number(row.table_id))).map((row) => row.table_code)
    const changeSeq = await nextVenueChangeSequence(connection, actor)
    const [logged] = await connection.execute<ResultSetHeader>(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
         action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'TABLE_GROUP_MEMBERS_REMOVED', 'table_group', ?, ?, ?, CAST(? AS JSON), 'MANUAL', 0)`,
      [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId,
        actor.authSessionId ?? null, groupId, input.version, view.version,
        JSON.stringify([{
          type: 'table_group_members_removed',
          groupId,
          groupCode: view.groupCode,
          businessDate: day,
          removedTableIds: requested,
          removedTableCodes: removedCodes,
          previousTableIds: existingIds,
          memberTableIds: view.tableIds,
          totalCapacity: view.totalCapacity,
        }])],
    )

    if (ownsTransaction) await connection.commit()
    return {
      operationId: logged.insertId,
      changeSeq: Number(changeSeq),
      summary: `Đã tách ${removedCodes.join(', ')} khỏi cụm ${view.displayCode}`
        + `${day === today ? '' : ` cho ngày ${dayMonth(day)}`}; cụm còn ${view.totalCapacity} chỗ.`,
      undoable: false,
      groupId,
      status: 'ACTIVE',
      group: view,
      releasedTableIds: requested,
      businessDate: day,
    }
  } catch (error) {
    if (ownsTransaction) await connection.rollback()
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

/**
 * Tách bàn. The only way a layout cluster ever ends.
 *
 * Member rows and allocation rows are append-only, so no booking or visit history
 * is touched: the cluster's members get left_at, the cluster gets dissolved_at,
 * and every past booking keeps pointing at the tables it actually used.
 *
 * 13/12/2026: tách trên sơ đồ ngày D chỉ tách cụm của ngày D; ngày khác vẫn dùng cụm mặc định.
 */
export async function dissolveLayoutGroup(
  actor: AuthenticatedActor,
  input: DissolveLayoutGroupInput,
  transaction?: PoolConnection,
): Promise<DissolveLayoutGroupResult> {
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()
    const today = await todayBusinessDate(connection, actor, input.now)
    const day = layoutDay(input.businessDate, today, input.serviceOnly)
    await ensureDayPlan(connection, actor, day)
    const group = await groupForDay(connection, actor, input.groupId, day)
    const groupId = Number(group.id)
    if (group.dissolved_at !== null) {
      throw new AppError(409, 'TABLE_GROUP_ALREADY_DISSOLVED', 'Cụm bàn đã được tách trước đó.')
    }
    if (input.version !== undefined && Number(group.version) !== input.version) {
      throw new AppError(409, 'TABLE_GROUP_VERSION_CONFLICT', 'Cụm bàn vừa được thay đổi trên máy khác.', {
        currentVersion: Number(group.version),
      })
    }

    const members = await activeMembers(connection, actor, groupId, true)
    if (!members.length) {
      throw new AppError(409, 'TABLE_GROUP_ALREADY_DISSOLVED', 'Cụm bàn không còn bàn thành viên.')
    }
    const tableIds = members.map((row) => Number(row.table_id))

    // Splitting a cluster that a party is sitting on, or that a booking is holding,
    // would break that claim apart. The receptionist closes or moves the party
    // first; nothing here closes a visit on its own. Chỉ xét khách / booking của
    // chính ngày D: booking tối nay không chặn việc tách cụm của ngày mai.
    if (input.serviceOnly) await assertNotReservedToday(connection, actor, tableIds, today)
    const claim = await currentClaim(
      connection, actor, tableIds, claimsOnDay(day, today), input.serviceOnly ? undefined : groupId,
    )
    if (claim) {
      throw groupInUseError(
        claim,
        day === today
          ? 'Cụm bàn đang có khách hoặc đang được giữ cho một booking. Nhả bàn hoặc đổi bàn trước khi tách.'
          : `Ngày ${dayMonth(day)} cụm bàn đang được giữ cho một booking. Đổi bàn cho booking đó trước khi tách.`,
      )
    }

    await connection.execute(
      `UPDATE table_group_members
       SET left_at = UTC_TIMESTAMP(3), left_by_user_id = ?, left_reason = 'GROUP_DISSOLVED'
       WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND left_at IS NULL`,
      [actor.userId, actor.organizationId, actor.venueId, groupId],
    )
    const [dissolved] = await connection.execute<ResultSetHeader>(
      `UPDATE table_groups
       SET dissolved_at = UTC_TIMESTAMP(3), dissolved_by_user_id = ?, version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND dissolved_at IS NULL AND version = ?`,
      [actor.userId, actor.organizationId, actor.venueId, groupId, Number(group.version)],
    )
    if (dissolved.affectedRows !== 1) {
      throw new AppError(409, 'TABLE_GROUP_CONFLICT', 'Cụm bàn vừa được thay đổi trên máy khác.')
    }

    const changeSeq = await nextVenueChangeSequence(connection, actor)
    const releasedCodes = members.map((row) => row.table_code)
    const [logged] = await connection.execute<ResultSetHeader>(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
         action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'TABLE_GROUP_DISSOLVED', 'table_group', ?, ?, ?, CAST(? AS JSON), 'MANUAL', 0)`,
      [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId,
        actor.authSessionId ?? null, groupId, Number(group.version), Number(group.version) + 1,
        JSON.stringify([{
          type: 'table_group_dissolved',
          groupId,
          groupCode: layoutGroupCode(groupId),
          symbolNo: Number(group.symbol_no),
          formedOnBusinessDate: dateOnly(group.business_date),
          businessDate: day,
          releasedTableIds: tableIds,
          releasedTableCodes: releasedCodes,
        }])],
    )

    if (ownsTransaction) await connection.commit()
    return {
      operationId: logged.insertId,
      changeSeq: Number(changeSeq),
      summary: `Đã tách cụm ${groupDisplayCode(Number(group.symbol_no))}`
        + `${day === today ? '' : ` cho ngày ${dayMonth(day)}`}, trả lại ${releasedCodes.join(', ')}.`,
      undoable: false,
      groupId,
      groupCode: layoutGroupCode(groupId),
      status: 'DISSOLVED',
      releasedTableIds: tableIds,
      releasedTables: releasedCodes,
      businessDate: day,
    }
  } catch (error) {
    if (ownsTransaction) await connection.rollback()
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

/**
 * Expands a requested set of tables to every member of any active layout cluster
 * it touches, so a booking, check-in, walk-in or move on one table of a cluster
 * covers the whole cluster. Chosen over making the client send the cluster id and
 * version: the client never has to know the membership, and there is no window
 * between reading it and acting on it.
 */
export interface LayoutExpansion {
  /** The requested tables plus every other member of the clusters they touch. */
  tableIds: number[]
  /**
   * The cluster to record on the allocations, when the expanded set is exactly one
   * active cluster. The booking then reuses the layout cluster's identity instead
   * of creating a second, implicit CLAIM cluster over the same tables.
   */
  layoutGroupId: number | null
}

export async function resolveLayoutExpansion(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  businessDate: string,
  options: LayoutExpansionOptions = {},
): Promise<LayoutExpansion> {
  const expansion = await readLayoutExpansion(connection, actor, tableIds, businessDate, options)
  if (!expansion.tableIds.length) return expansion
  // 19/12/2026: máy khác có thể đang tách / sửa chính cụm này. Mọi lệnh sửa cụm đều khoá các bàn của cụm, nên
  // khoá bàn rồi đọc lại bản đã commit thì thành viên cụm không đổi được nữa cho tới khi ghi xong chỗ giữ.
  // Không đọc lại bằng `connection`: ảnh chụp của giao dịch này có từ trước lúc chờ khoá.
  await lockTableRows(connection, actor, expansion.tableIds)
  const current = await readLayoutExpansion(committedReadPool, actor, tableIds, businessDate, options)
  // Cụm vừa được ghép thêm bàn: bàn mới chưa khoá, khoá tiếp sẽ ngược thứ tự và kẹt với máy kia.
  if (current.tableIds.some((id) => !expansion.tableIds.includes(id))) {
    throw new AppError(409, 'GROUP_STATE_CHANGED', 'Nhóm ghép vừa được thay đổi, hãy tải lại sơ đồ.')
  }
  return current
}

interface LayoutExpansionOptions {
  /**
   * Walk-in (chốt 19/12/2026): khách đã tách và chỉ giữ một phần cụm, đang ngồi hay chưa đến, thì bàn vừa
   * nhả nhận khách ngay, như bàn lẻ. Cụm được giữ lại cho phiên khác nên không kéo bàn của khách đã tách vào
   * lượt mới.
   */
  skipPartlyOccupied?: boolean
}

async function readLayoutExpansion(
  connection: Pool | PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  /** Ngày kinh doanh của booking / lượt khách: chỉ kéo theo cụm trên sơ đồ của ngày đó. */
  businessDate: string,
  options: LayoutExpansionOptions,
): Promise<LayoutExpansion> {
  const requested = [...new Set(tableIds)].sort((left, right) => left - right)
  if (!requested.length) return { tableIds: [], layoutGroupId: null }

  const placeholders = requested.map(() => '?').join(',')
  const [groups] = await connection.execute<(RowDataPacket & { group_id: number })[]>(
    `SELECT DISTINCT m.group_id FROM table_group_members AS m
     JOIN table_groups AS g ON g.organization_id = m.organization_id AND g.venue_id = m.venue_id AND g.id = m.group_id
     WHERE m.organization_id = ? AND m.venue_id = ? AND m.left_at IS NULL AND ${layoutGroupOnDate('g')}
       AND m.table_id IN (${placeholders})`,
    [actor.organizationId, actor.venueId, businessDate, businessDate, ...requested],
  )
  if (!groups.length) return { tableIds: requested, layoutGroupId: null }

  const groupPlaceholders = groups.map(() => '?').join(',')
  const [memberRows] = await connection.execute<(RowDataPacket & { group_id: number; table_id: number; status: string })[]>(
    `SELECT m.group_id, m.table_id, dt.status
     FROM table_group_members AS m
     JOIN dining_tables AS dt ON dt.organization_id = m.organization_id
       AND dt.venue_id = m.venue_id AND dt.id = m.table_id
     WHERE m.organization_id = ? AND m.venue_id = ? AND m.left_at IS NULL
       AND m.group_id IN (${groupPlaceholders})`,
    [actor.organizationId, actor.venueId, ...groups.map((row) => Number(row.group_id))],
  )
  // Hotfix 10/12/2026 (Walk-in A6 báo TABLE_NOT_FOUND): bàn đã bỏ khỏi sơ đồ (RETIRED, vd. A7) không
  // còn là thành viên cụm, và cụm chỉ còn một bàn thì không còn là cụm — đúng như sơ đồ hiển thị
  // (floor-projection). Nếu không, chọn A6 sẽ bị kéo thêm A7 rồi bị từ chối vì A7 không còn phục vụ.
  const liveMembersByGroup = new Map<number, number[]>()
  for (const row of memberRows) {
    if (row.status === 'RETIRED') continue
    const groupId = Number(row.group_id)
    liveMembersByGroup.set(groupId, [...(liveMembersByGroup.get(groupId) ?? []), Number(row.table_id)])
  }
  for (const [groupId, tableIdsInGroup] of liveMembersByGroup) {
    if (tableIdsInGroup.length < 2) liveMembersByGroup.delete(groupId)
  }
  const pulledIn = [...liveMembersByGroup.values()].flat().filter((id) => !requested.includes(id))
  if (options.skipPartlyOccupied && pulledIn.length) {
    // Chỗ giữ phủ cả bàn được chọn là của phiên vẫn giữ trọn cụm, không phải của khách đã tách.
    const [taken] = await connection.execute<(RowDataPacket & { table_id: number })[]>(
      `SELECT DISTINCT a.table_id FROM table_allocations AS a
       WHERE a.organization_id = ? AND a.venue_id = ? AND a.released_at IS NULL
         AND a.table_id IN (${pulledIn.map(() => '?').join(',')})
         AND (a.kind = 'USAGE' OR (a.business_date = ? AND NOT EXISTS (
           SELECT 1 FROM table_allocations AS own
           WHERE own.venue_id = a.venue_id AND own.hold_id = a.hold_id AND own.released_at IS NULL
             AND own.table_id IN (${placeholders}))))`,
      [actor.organizationId, actor.venueId, ...pulledIn, businessDate, ...requested],
    )
    const takenIds = new Set(taken.map((row) => Number(row.table_id)))
    for (const [groupId, tableIdsInGroup] of liveMembersByGroup) {
      if (tableIdsInGroup.some((id) => takenIds.has(id))) liveMembersByGroup.delete(groupId)
    }
  }
  if (!liveMembersByGroup.size) return { tableIds: requested, layoutGroupId: null }

  const groupIds = [...liveMembersByGroup.keys()]
  const members = [...liveMembersByGroup.values()].flat()
  const expanded = [...new Set([...requested, ...members])]
    .sort((left, right) => left - right)

  // Exactly one cluster, and nothing outside it: the cluster owns this claim.
  // Several clusters, or a cluster plus a loose table, keep the existing CLAIM
  // grouping so the layout identity is never silently reshaped by a booking.
  const singleGroup = groupIds.length === 1 && expanded.length === members.length
  return { tableIds: expanded, layoutGroupId: singleGroup ? groupIds[0]! : null }
}

/** The active layout cluster a table belongs to, or null. */
export async function activeLayoutGroupIdForTable(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableId: number,
): Promise<number | null> {
  const [rows] = await connection.execute<(RowDataPacket & { group_id: number })[]>(
    `SELECT group_id FROM table_group_members
     WHERE organization_id = ? AND venue_id = ? AND left_at IS NULL AND day_business_date IS NULL
       AND table_id = ? LIMIT 1`,
    [actor.organizationId, actor.venueId, tableId],
  )
  return rows[0] ? Number(rows[0].group_id) : null
}
