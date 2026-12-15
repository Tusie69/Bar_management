import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { businessDateAt } from '../bookings/business-date.js'
import { DEFAULT_VENUE_SHIFT, shiftFromCutoff } from '../venues/venue-shift.js'
import { applicationNow } from '../../time/application-clock.js'

export interface GroupTableRow extends RowDataPacket {
  id: number
  code: string
  kind: 'TABLE' | 'BAR_SEAT'
  capacity: number
  is_spare: number
  status: string
  zone_id: number
  is_bookable: number
}

async function lockMergeTables(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
): Promise<{ ids: number[]; tables: GroupTableRow[] }> {
  const ids = [...new Set(tableIds)].sort((a, b) => a - b)
  if (ids.length < 2) throw new AppError(400, 'MERGE_REQUIRES_MULTIPLE_TABLES', 'Cần chọn ít nhất hai bàn để ghép.')
  const placeholders = ids.map(() => '?').join(',')
  const [tables] = await connection.execute<GroupTableRow[]>(
    `SELECT dt.id, dt.code, dt.kind, dt.capacity, dt.is_spare, dt.status, dt.zone_id,
       z.is_bookable
     FROM dining_tables AS dt
     JOIN zones AS z ON z.organization_id = dt.organization_id
       AND z.venue_id = dt.venue_id AND z.id = dt.zone_id
     WHERE dt.organization_id = ? AND dt.venue_id = ? AND dt.id IN (${placeholders})
     ORDER BY dt.id FOR UPDATE`,
    [actor.organizationId, actor.venueId, ...ids],
  )
  if (tables.length !== ids.length || tables.some((table) => table.status !== 'ACTIVE')) {
    throw new AppError(400, 'TABLE_NOT_FOUND', 'Có bàn không tồn tại hoặc ngừng hoạt động.')
  }
  const spare = tables.find((table) => Boolean(table.is_spare))
  if (spare) throw new AppError(409, 'SPARE_TABLE_NOT_BOOKABLE', `Bàn ${spare.code} là bàn sơ cua.`)
  if (new Set(tables.map((table) => table.kind)).size !== 1) {
    throw new AppError(409, 'TABLE_KIND_MISMATCH', 'Không thể ghép bàn thường với ghế Bar.')
  }
  return { ids, tables }
}

export async function lockAndValidateAssignableTables(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
): Promise<GroupTableRow[]> {
  const ids = [...new Set(tableIds)].sort((left, right) => left - right)
  if (!ids.length) throw new AppError(400, 'TABLE_REQUIRED', 'Cần chọn ít nhất một bàn.')
  const placeholders = ids.map(() => '?').join(',')
  const [tables] = await connection.execute<GroupTableRow[]>(
    `SELECT dt.id, dt.code, dt.kind, dt.capacity, dt.is_spare, dt.status, dt.zone_id,
       z.is_bookable
     FROM dining_tables AS dt
     JOIN zones AS z ON z.organization_id = dt.organization_id
       AND z.venue_id = dt.venue_id AND z.id = dt.zone_id
     WHERE dt.organization_id = ? AND dt.venue_id = ? AND dt.id IN (${placeholders})
     ORDER BY dt.id FOR UPDATE`,
    [actor.organizationId, actor.venueId, ...ids],
  )
  if (tables.length !== ids.length || tables.some((table) => table.status !== 'ACTIVE')) {
    throw new AppError(400, 'TABLE_NOT_FOUND', 'Có bàn không tồn tại hoặc ngừng hoạt động.')
  }
  const nonBookable = tables.find((table) => !table.is_bookable)
  if (nonBookable) {
    throw new AppError(409, 'ZONE_NOT_BOOKABLE', `Khu của bàn ${nonBookable.code} không nhận booking.`)
  }
  const spare = tables.find((table) => Boolean(table.is_spare))
  if (spare) {
    throw new AppError(409, 'SPARE_TABLE_NOT_BOOKABLE', `Bàn ${spare.code} là bàn sơ cua và chưa được cấu hình để nhận khách.`)
  }
  if (new Set(tables.map((table) => Number(table.zone_id))).size !== 1) {
    throw new AppError(409, 'TABLE_ZONE_MISMATCH', 'Chỉ có thể gán các bàn trong cùng một khu vực.')
  }
  if (tables.length > 1 && new Set(tables.map((table) => table.kind)).size !== 1) {
    throw new AppError(409, 'TABLE_KIND_MISMATCH', 'Không thể ghép bàn thường với ghế Bar.')
  }
  return tables
}

export async function lockAndValidateSameZoneTables(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
): Promise<GroupTableRow[]> {
  const { tables } = await lockMergeTables(connection, actor, tableIds)
  if (new Set(tables.map((table) => Number(table.zone_id))).size !== 1) {
    throw new AppError(409, 'TABLE_ZONE_MISMATCH', 'Chỉ có thể ghép các bàn trong cùng một khu vực.')
  }
  return tables
}

export async function lockAndValidateSameKindTables(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
): Promise<GroupTableRow[]> {
  const { tables } = await lockMergeTables(connection, actor, tableIds)
  const nonBookable = tables.find((table) => !table.is_bookable)
  if (nonBookable) {
    throw new AppError(409, 'ZONE_NOT_BOOKABLE', `Khu của bàn ${nonBookable.code} không nhận khách.`)
  }
  return tables
}

export async function lockAndValidateConnectedTables(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
): Promise<GroupTableRow[]> {
  const { ids, tables } = await lockMergeTables(connection, actor, tableIds)
  const placeholders = ids.map(() => '?').join(',')
  const [edges] = await connection.execute<(RowDataPacket & { low_table_id: number; high_table_id: number })[]>(
    `SELECT low_table_id, high_table_id FROM table_adjacencies
     WHERE organization_id = ? AND venue_id = ?
       AND low_table_id IN (${placeholders}) AND high_table_id IN (${placeholders})`,
    [actor.organizationId, actor.venueId, ...ids, ...ids],
  )
  const graph = new Map(ids.map((id) => [id, new Set<number>()]))
  for (const edge of edges) {
    graph.get(Number(edge.low_table_id))?.add(Number(edge.high_table_id))
    graph.get(Number(edge.high_table_id))?.add(Number(edge.low_table_id))
  }
  const visited = new Set<number>([ids[0]!])
  const queue = [ids[0]!]
  while (queue.length) {
    for (const neighbor of graph.get(queue.shift()!) ?? []) {
      if (!visited.has(neighbor)) { visited.add(neighbor); queue.push(neighbor) }
    }
  }
  if (visited.size !== ids.length) {
    throw new AppError(409, 'TABLES_NOT_ADJACENT', 'Các bàn đã chọn không tạo thành một nhóm liền kề.')
  }
  return tables
}

export interface CreateTableGroupOptions {
  /**
   * CLAIM (the default) is the implicit cluster of one booking or visit: scoped to
   * one business date and auto-dissolved when nothing uses it any more.
   * LAYOUT is an independent floor cluster that lives until a receptionist splits
   * it, so its business_date records only when it was formed.
   */
  origin?: 'CLAIM' | 'LAYOUT'
  /** Required for CLAIM; LAYOUT records the business date it was formed on. */
  businessDate?: string
  /**
   * 13/12/2026: cụm LAYOUT thuộc sơ đồ riêng của một ngày (table_group_day_plans). Ký hiệu chỉ cần khác các cụm
   * hiện trên sơ đồ ngày đó.
   */
  dayBusinessDate?: string
  name?: string
}

export async function createTableGroup(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  options: CreateTableGroupOptions,
): Promise<{ id: number; symbolNo: number }> {
  const origin = options.origin ?? 'CLAIM'
  // FOR UPDATE on the venue row serialises symbol allocation for this venue, so
  // two devices forming a cluster at the same moment queue instead of colliding.
  // TU-38: the same read carries the shift cutoff, so the operating day of an implicit
  // cluster follows the venue's configuration without a second query.
  const [venueRows] = await connection.execute<(RowDataPacket & {
    group_symbol_count: number; business_day_cutoff_local: string
  })[]>(
    `SELECT group_symbol_count,
       TIME_FORMAT(business_day_cutoff_local, '%H:%i:%s') AS business_day_cutoff_local
     FROM venues WHERE organization_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId],
  )
  const cutoffLocal = venueRows[0]?.business_day_cutoff_local ?? DEFAULT_VENUE_SHIFT.cutoffLocal
  const businessDate = options.dayBusinessDate ?? options.businessDate
    ?? businessDateAt(applicationNow(), shiftFromCutoff(cutoffLocal))
  const dayBusinessDate = origin === 'LAYOUT' ? options.dayBusinessDate ?? null : null
  const maximum = Number(venueRows[0]?.group_symbol_count ?? 0)
  // A default LAYOUT cluster outlives its business date, so its symbol is reserved
  // venue wide; a CLAIM symbol is only reserved within its own business date.
  // 13/12/2026: cụm của sơ đồ ngày D chỉ giữ ký hiệu trong ngày D (cụm của ngày khác không tính).
  const [usedRows] = await connection.execute<(RowDataPacket & { symbol_no: number })[]>(
    `SELECT symbol_no FROM table_groups
     WHERE organization_id = ? AND venue_id = ? AND dissolved_at IS NULL
       AND ((origin = 'LAYOUT' AND (day_business_date IS NULL OR day_business_date = ?))
         OR (origin = 'CLAIM' AND business_date = ?)) FOR UPDATE`,
    [actor.organizationId, actor.venueId, businessDate, businessDate],
  )
  const used = new Set(usedRows.map((row) => Number(row.symbol_no)))
  const symbolNo = Array.from({ length: maximum }, (_, index) => index + 1).find((value) => !used.has(value))
  if (!symbolNo) throw new AppError(409, 'GROUP_SYMBOL_UNAVAILABLE', 'Đã dùng hết ký hiệu nhóm trong ngày nghiệp vụ.')
  const [result] = await connection.execute<ResultSetHeader>(
    `INSERT INTO table_groups
      (organization_id, venue_id, origin, business_date, day_business_date, symbol_no, name, formed_at, formed_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?)`,
    [actor.organizationId, actor.venueId, origin, businessDate, dayBusinessDate, symbolNo, options.name ?? null,
      actor.userId],
  )
  return { id: result.insertId, symbolNo }
}

/**
 * HF-1412 (sự cố 14/12/2026, ghế bar 18): mã nhóm mà một khách / booking được phép mang trên `tableIds`.
 *
 * Cụm sơ đồ (LAYOUT) là thành viên CỐ ĐỊNH của sơ đồ, nên chỉ được dùng lại khi nó chứa đủ mọi bàn của khách.
 * Một chỗ giữ / ngồi mang mã cụm trên bàn không thuộc cụm làm sơ đồ lệch (web từng bỏ cả sơ đồ). Khi đó khách
 * nhận một nhóm tạm (CLAIM) mới, đúng như đặt bàn "cụm + bàn lẻ" (resolveLayoutExpansion): cụm không bị sửa,
 * nên không vướng luật của cụm (cùng khu, liền kề, một khách mỗi cụm kể cả booking phiên khác) và hoàn tác
 * không để lại bàn thừa trong cụm.
 *
 * Nhóm tạm (CLAIM) đi theo khách nên dùng lại được trên bất kỳ bàn nào. `null` (bàn đơn) giữ nguyên.
 * Trả `changed: true` khi phải lập nhóm mới: người gọi phải đổi mã nhóm của các chỗ giữ / ngồi CÒN LẠI của
 * khách sang nhóm mới, để một khách không mang hai mã nhóm.
 */
export async function claimGroupForTables(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  groupId: number | null,
  tableIds: number[],
  businessDate: string,
): Promise<{ groupId: number | null; changed: boolean; symbolNo?: number }> {
  if (groupId === null) return { groupId: null, changed: false }
  // Báo cáo 15/12/2026: khoá dòng nhóm (`FOR UPDATE`) như mọi lệnh sửa cụm sơ đồ, để thành viên cụm không
  // đổi giữa lúc đọc ở đây và lúc ghi chỗ ngồi; và bỏ qua nhóm đã tan — mã đó không được dùng lại.
  const [groups] = await connection.execute<(RowDataPacket & { origin: string; dissolved_at: Date | null })[]>(
    `SELECT origin, dissolved_at FROM table_groups
     WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, groupId],
  )
  const group = groups[0]
  if (!group || group.dissolved_at !== null) {
    if (tableIds.length < 2) return { groupId: null, changed: true }
    const created = await createTableGroup(connection, actor, { businessDate })
    return { groupId: created.id, changed: true, symbolNo: created.symbolNo }
  }
  if (group.origin !== 'LAYOUT') return { groupId, changed: false }
  const [members] = await connection.execute<(RowDataPacket & { table_id: number })[]>(
    `SELECT table_id FROM table_group_members
     WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND left_at IS NULL`,
    [actor.organizationId, actor.venueId, groupId],
  )
  const memberIds = new Set(members.map((row) => Number(row.table_id)))
  if (tableIds.every((tableId) => memberIds.has(tableId))) return { groupId, changed: false }
  if (tableIds.length < 2) return { groupId: null, changed: true }
  const created = await createTableGroup(connection, actor, { businessDate })
  return { groupId: created.id, changed: true, symbolNo: created.symbolNo }
}

/**
 * Dissolves a CLAIM cluster once nothing uses it any more: it only ever existed to
 * give one booking or visit a group identity.
 *
 * C1 (anh Luân, 08/11/2026): a LAYOUT cluster is explicitly excluded. It is part of
 * the floor layout, not of a guest, so Close Visit, Cancel, No-show, a reassignment
 * and an undo must all leave it standing — only Tách bàn ends it.
 */
export async function dissolveUnusedGroups(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  groupIds: Array<number | null>,
): Promise<void> {
  for (const groupId of new Set(groupIds.filter((id): id is number => id !== null))) {
    const [active] = await connection.execute<RowDataPacket[]>(
      `SELECT id FROM table_allocations WHERE venue_id = ? AND group_id = ? AND released_at IS NULL LIMIT 1`,
      [actor.venueId, groupId],
    )
    if (!active.length) {
      // A database clock adjustment must not put dissolution before formation.
      await connection.execute(
        `UPDATE table_groups SET dissolved_at = GREATEST(formed_at, UTC_TIMESTAMP(3)), dissolved_by_user_id = ?
         WHERE organization_id = ? AND venue_id = ? AND id = ? AND dissolved_at IS NULL
           AND origin = 'CLAIM'`,
        [actor.userId, actor.organizationId, actor.venueId, groupId],
      )
    }
  }
}
