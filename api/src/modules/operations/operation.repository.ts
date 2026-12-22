import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import {
  claimGroupForTables,
  createTableGroup,
  dissolveUnusedGroups,
  lockAndValidateAssignableTables,
  lockAndValidateSameKindTables,
} from '../tables/table-group.repository.js'
import {
  findSameTimeSessionConflicts, lockOccupancyConflicts, pickSeatedSession, toSessionNo, type OccupancyIntent, type SessionNo,
} from '../tables/table-occupancy.js'
import { insertSocialAllocation, lockSocialTable } from '../tables/social-table.js'
import { resolveLayoutExpansion } from '../tables/table-layout-group.repository.js'
import {
  baseAction, resolveUndoHistory, supportedActions, UNDO_HISTORY_ROWS, type UndoHistoryRow, type UndoStep,
} from './undo-history.js'

interface OperationRow extends RowDataPacket, UndoHistoryRow {
  entity_type: 'reservation' | 'visit'
  changes: unknown
}

/** Dòng sắp bù: `entity_version_after` là phiên bản khách/booking đang mang (requireNextStep). */
type CompensableRow = OperationRow & { entity_version_after: number }

interface EntityRow extends RowDataPacket {
  id: number
  version: number
  business_date: Date | string
  expected_at?: Date | string
  party_size?: number
  guest_count?: number
  status?: string
  ended_at?: Date | string | null
}

interface AllocationRow extends RowDataPacket {
  id: number
  table_id: number
  group_id: number | null
  hold_id?: number
  session_no?: number
}

interface TableChange {
  previousTableIds: number[]
  newTableIds: number[]
  /** Số phiên khách mang TRƯỚC thao tác, chỉ ghi khi thao tác đã đổi số phiên. */
  previousSessionNo?: SessionNo
}

export interface UndoStateItem {
  operationId: number
  action: string
  summary: string
}

export interface UndoState {
  undo: UndoStateItem | null
  redo: UndoStateItem | null
}

export interface CompensationResult {
  operationId: number
  changeSeq: number
  summary: string
  undoable: true
}

function dateOnly(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

function requireSession(actor: AuthenticatedActor): number {
  if (!actor.authSessionId) {
    throw new AppError(409, 'UNDO_SESSION_REQUIRED', 'Không xác định được phiên đăng nhập của thiết bị này.')
  }
  return actor.authSessionId
}

function actionSummary(action: string): string {
  const base = baseAction(action)
  if (base === 'RESERVATION_TABLES_REASSIGNED') return 'đổi bàn booking'
  if (base === 'RESERVATION_TABLES_MERGED') return 'ghép bàn booking'
  if (base === 'VISIT_TABLES_MOVED') return 'đổi bàn lượt khách'
  if (base === 'VISIT_CLOSED') return 'trả bàn'
  return 'ghép bàn lượt khách'
}

function parseChange(value: unknown): TableChange {
  let decoded = value
  if (typeof decoded === 'string') decoded = JSON.parse(decoded) as unknown
  const values = Array.isArray(decoded) ? decoded as unknown[] : []
  const first: unknown = values[0] ?? null
  if (!first || typeof first !== 'object') throw new AppError(409, 'NOT_UNDOABLE', 'Nhật ký thao tác không đủ dữ liệu để hoàn tác.')
  const record = first as Record<string, unknown>
  const previousTableIds = Array.isArray(record.previousTableIds) ? record.previousTableIds.map(Number) : []
  const newTableIds = Array.isArray(record.newTableIds)
    ? record.newTableIds.map(Number)
    : Array.isArray(record.tableIds) ? record.tableIds.map(Number) : []
  if (!previousTableIds.length || !newTableIds.length || [...previousTableIds, ...newTableIds].some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new AppError(409, 'NOT_UNDOABLE', 'Nhật ký thao tác không đủ dữ liệu để hoàn tác.')
  }
  return {
    previousTableIds: [...new Set(previousTableIds)].sort((a, b) => a - b),
    newTableIds: [...new Set(newTableIds)].sort((a, b) => a - b),
    ...(record.previousSessionNo === undefined ? {} : { previousSessionNo: toSessionNo(record.previousSessionNo) }),
  }
}

/** Nhật ký gần nhất của phiên đăng nhập này, dòng mới nhất trước. */
async function recentForSession(connection: PoolConnection, actor: AuthenticatedActor, lock = false): Promise<OperationRow[]> {
  const sessionId = requireSession(actor)
  const [rows] = await connection.execute<OperationRow[]>(
    `SELECT o.id, o.action, o.entity_type, o.entity_id, o.entity_version_before, o.entity_version_after, o.changes,
       o.is_undoable, compensation.id AS compensated_by
     FROM operation_log AS o
     LEFT JOIN operation_log AS compensation ON compensation.compensates_operation_id = o.id
     WHERE o.organization_id = ? AND o.venue_id = ? AND o.auth_session_id = ?
       AND o.actor_kind = 'USER'
     ORDER BY o.id DESC LIMIT ${UNDO_HISTORY_ROWS}${lock ? ' FOR UPDATE' : ''}`,
    [actor.organizationId, actor.venueId, sessionId],
  )
  return rows
}

function stateItem(step: UndoStep<OperationRow> | null): UndoStateItem | null {
  return step && {
    operationId: Number(step.row.id), action: step.row.action, summary: actionSummary(step.row.action),
  }
}

export async function getUndoState(actor: AuthenticatedActor): Promise<UndoState> {
  const connection = await databasePool.getConnection()
  try {
    const { undo, redo } = resolveUndoHistory(await recentForSession(connection, actor))
    return { undo: stateItem(undo), redo: stateItem(redo) }
  } finally {
    connection.release()
  }
}

/**
 * Thao tác được yêu cầu phải đúng là bước kế tiếp của phiên này. Trả về dòng nhật ký với phiên bản mà
 * khách/booking đang mang (các thao tác sau nó đã hoàn tác thì phiên bản đã tăng thêm).
 */
function requireNextStep(
  rows: OperationRow[],
  operationId: number,
  mode: 'undo' | 'redo',
): CompensableRow {
  const step = resolveUndoHistory(rows)[mode]
  if (!step || Number(step.row.id) !== operationId) {
    const latest = rows[0]
    if (!latest || Number(latest.id) !== operationId) {
      throw new AppError(
        409, 'NOT_LATEST_DEVICE_OPERATION', 'Chỉ được hoàn tác lần lượt từ thao tác mới nhất của thiết bị này.',
      )
    }
    if (!latest.is_undoable || latest.compensated_by !== null || !supportedActions.has(baseAction(latest.action))) {
      throw new AppError(409, 'NOT_UNDOABLE', 'Thao tác này không thể hoàn tác an toàn.')
    }
    throw mode === 'undo'
      ? new AppError(409, 'REDO_REQUIRED', 'Thao tác mới nhất đang chờ làm lại.')
      : new AppError(409, 'UNDO_REQUIRED', 'Không có thao tác hoàn tác nào để làm lại.')
  }
  if (step.currentVersion === null) {
    throw new AppError(
      409, 'UNDO_CONFLICT_MODIFIED',
      `${step.row.entity_type === 'reservation' ? 'Booking' : 'Lượt khách'} đã được thay đổi sau thao tác cần hoàn tác.`,
    )
  }
  return { ...step.row, entity_version_after: step.currentVersion }
}

async function nextVenueChangeSequence(connection: PoolConnection, actor: AuthenticatedActor): Promise<number> {
  const [rows] = await connection.execute<(RowDataPacket & { change_seq: string })[]>(
    'SELECT change_seq FROM venues WHERE organization_id = ? AND id = ? FOR UPDATE',
    [actor.organizationId, actor.venueId],
  )
  if (!rows[0]) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  const next = BigInt(rows[0].change_seq) + 1n
  await connection.execute(
    'UPDATE venues SET change_seq = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE organization_id = ? AND id = ?',
    [next.toString(), actor.organizationId, actor.venueId],
  )
  return Number(next)
}

/**
 * REC-BUG-022 (15/12/2026): nhóm cho các bàn được khôi phục. Các bàn đúng bằng một cụm sơ đồ (LAYOUT) của ngày
 * thì dùng lại cụm đó — trước đây hoàn tác luôn lập cụm tạm (CLAIM) mới, nên hoàn tác việc rời cụm sơ đồ để lại
 * một cụm tạm thừa trùng bàn với cụm sơ đồ. Còn lại: hai bàn trở lên lập cụm tạm, một bàn thì không nhóm.
 */
async function groupForRestoredTables(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  businessDate: string,
): Promise<number | null> {
  if (tableIds.length < 2) return null
  const expansion = await resolveLayoutExpansion(connection, actor, tableIds, businessDate)
  const desired = [...new Set(tableIds)].sort((left, right) => left - right)
  if (expansion.layoutGroupId !== null && expansion.tableIds.join(',') === desired.join(',')) {
    return expansion.layoutGroupId
  }
  return (await createTableGroup(connection, actor, { businessDate })).id
}

async function validateTables(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  guestCount: number,
): Promise<void> {
  const tables = tableIds.length > 1
    ? await lockAndValidateSameKindTables(connection, actor, tableIds)
    : await lockAndValidateAssignableTables(connection, actor, tableIds)
  if (tables.reduce((sum, table) => sum + Number(table.capacity), 0) < guestCount) {
    throw new AppError(409, 'INSUFFICIENT_TABLE_CAPACITY', 'Các bàn cần khôi phục không còn đủ sức chứa.')
  }
}

async function assertNoConflicts(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  intent: OccupancyIntent,
  businessDate: string,
  desiredTableIds: number[],
  currentAllocationIds: number[],
  sessionNo?: SessionNo,
): Promise<void> {
  // Same occupancy policy as every other allocation command, so a compensation
  // cannot restore a table an unreleased carry-over USAGE still holds.
  const rows = await lockOccupancyConflicts(
    connection, actor, intent, desiredTableIds, businessDate, currentAllocationIds, undefined, sessionNo,
  )
  if (rows.length) throw new AppError(409, 'UNDO_CONFLICT_MODIFIED', 'Không thể hoàn tác vì bàn cũ đã được sử dụng bởi thao tác khác.')
}

async function compensateReservation(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  operation: CompensableRow,
  currentTableIds: number[],
  desiredTableIds: number[],
): Promise<number> {
  const [entities] = await connection.execute<EntityRow[]>(
    `SELECT id, version, business_date, expected_at, party_size, status, session_no FROM reservations
     WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, operation.entity_id],
  )
  const entity = entities[0]
  if (!entity || entity.status !== 'BOOKED' || entity.version !== Number(operation.entity_version_after)) {
    throw new AppError(409, 'UNDO_CONFLICT_MODIFIED', 'Booking đã được thay đổi sau thao tác cần hoàn tác.')
  }
  if (entity.expected_at === undefined) {
    throw new AppError(409, 'NOT_UNDOABLE', 'Booking không có đủ dữ liệu thời gian để hoàn tác.')
  }
  const startsAt = entity.expected_at
  const [allocations] = await connection.execute<AllocationRow[]>(
    `SELECT a.id, a.table_id, a.group_id, a.hold_id FROM table_allocations AS a
     JOIN table_holds AS h ON h.venue_id = a.venue_id AND h.id = a.hold_id
     WHERE h.organization_id = ? AND h.venue_id = ? AND h.reservation_id = ?
       AND h.status = 'ACTIVE' AND a.kind = 'HOLD' AND a.released_at IS NULL
     ORDER BY a.table_id, a.id FOR UPDATE`,
    [actor.organizationId, actor.venueId, operation.entity_id],
  )
  const activeIds = allocations.map((row) => Number(row.table_id))
  if (activeIds.length !== currentTableIds.length || activeIds.some((id, index) => id !== currentTableIds[index])) {
    throw new AppError(409, 'UNDO_CONFLICT_MODIFIED', 'Bàn của booking đã được thay đổi sau thao tác cần hoàn tác.')
  }
  const businessDate = dateOnly(entity.business_date)
  // REC-BUG-001 (15/12/2026): booking giữ nguyên số phiên khi hoàn tác đổi bàn. Trước đây chỗ giữ khôi phục
  // không ghi `session_no` nên database đặt mặc định phiên 1, và mọi chỗ giữ phiên khác trên bàn cũ đều
  // chặn hoàn tác. Nay chỉ chỗ giữ CÙNG phiên mới chặn, như lúc gán bàn.
  const sessionNo = toSessionNo(entity.session_no)
  await validateTables(connection, actor, desiredTableIds, Number(entity.party_size))
  await assertNoConflicts(
    connection, actor, 'HOLD', businessDate, desiredTableIds, allocations.map((row) => Number(row.id)), sessionNo,
  )
  const sameTime = await findSameTimeSessionConflicts(
    connection, actor, desiredTableIds, businessDate, new Date(startsAt), Number(operation.entity_id),
  )
  if (sameTime.length) {
    throw new AppError(409, 'UNDO_CONFLICT_MODIFIED', 'Không thể hoàn tác vì bàn cũ đã có phiên khác hẹn đúng giờ này.')
  }
  await connection.execute(
    `UPDATE table_allocations SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason = 'UNDO'
     WHERE organization_id = ? AND venue_id = ? AND kind = 'HOLD' AND released_at IS NULL
       AND id IN (${allocations.map(() => '?').join(',')})`,
    [actor.userId, actor.organizationId, actor.venueId, ...allocations.map((row) => Number(row.id))],
  )
  await connection.execute(
    `UPDATE table_holds SET status = 'RELEASED', released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason_code = 'UNDO'
     WHERE organization_id = ? AND venue_id = ? AND reservation_id = ? AND status = 'ACTIVE'`,
    [actor.userId, actor.organizationId, actor.venueId, operation.entity_id],
  )
  await dissolveUnusedGroups(connection, actor, allocations.map((row) => row.group_id))
  const [hold] = await connection.execute<ResultSetHeader>(
    `INSERT INTO table_holds (organization_id, venue_id, hold_kind, reservation_id, starts_at, created_by_user_id)
     VALUES (?, ?, 'RESERVATION', ?, ?, ?)`,
    [actor.organizationId, actor.venueId, operation.entity_id, startsAt, actor.userId],
  )
  const groupId = await groupForRestoredTables(connection, actor, desiredTableIds, businessDate)
  for (const tableId of desiredTableIds) {
    await connection.execute(
      `INSERT INTO table_allocations
        (organization_id, venue_id, table_id, kind, hold_id, group_id, starts_at, business_date, session_no,
         created_by_user_id)
       VALUES (?, ?, ?, 'HOLD', ?, ?, ?, ?, ?, ?)`,
      [actor.organizationId, actor.venueId, tableId, hold.insertId, groupId,
        startsAt, businessDate, sessionNo, actor.userId],
    )
  }
  await connection.execute(
    `UPDATE reservations SET version = version + 1, updated_by_user_id = ?, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ?`,
    [actor.userId, actor.organizationId, actor.venueId, operation.entity_id, operation.entity_version_after],
  )
  return Number(operation.entity_version_after) + 1
}

async function compensateVisit(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  operation: CompensableRow,
  currentTableIds: number[],
  desiredTableIds: number[],
  previousSessionNo?: SessionNo,
): Promise<{ version: number; replacedSessionNo?: SessionNo }> {
  const [entities] = await connection.execute<EntityRow[]>(
    `SELECT id, version, business_date, guest_count, ended_at FROM visits
     WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, operation.entity_id],
  )
  const entity = entities[0]
  if (!entity || entity.ended_at !== null || entity.version !== Number(operation.entity_version_after)) {
    throw new AppError(409, 'UNDO_CONFLICT_MODIFIED', 'Lượt khách đã được thay đổi sau thao tác cần hoàn tác.')
  }
  const [allocations] = await connection.execute<AllocationRow[]>(
    `SELECT id, table_id, group_id, session_no FROM table_allocations
     WHERE organization_id = ? AND venue_id = ? AND visit_id = ? AND kind = 'USAGE' AND released_at IS NULL
     ORDER BY table_id, id FOR UPDATE`,
    [actor.organizationId, actor.venueId, operation.entity_id],
  )
  const activeIds = allocations.map((row) => Number(row.table_id))
  if (activeIds.length !== currentTableIds.length || activeIds.some((id, index) => id !== currentTableIds[index])) {
    throw new AppError(409, 'UNDO_CONFLICT_MODIFIED', 'Bàn của lượt khách đã được thay đổi sau thao tác cần hoàn tác.')
  }
  const businessDate = dateOnly(entity.business_date)
  await validateTables(connection, actor, desiredTableIds, Number(entity.guest_count))
  // 14/12/2026: cùng luật phiên với chuyển / ghép bàn (visit.repository) — booking phiên khác trên bàn không
  // chặn hoàn tác; khách giữ phiên đang mang nếu còn trống, không thì lấy số còn trống.
  // 19/12/2026: thao tác đã đổi số phiên (bàn mới có booking cùng phiên) thì hoàn tác trả lại đúng số cũ.
  const conflicts = await lockOccupancyConflicts(
    connection, actor, 'USAGE', desiredTableIds, businessDate, allocations.map((row) => Number(row.id)),
  )
  const currentSessionNo = toSessionNo(allocations[0]?.session_no)
  const sessionNo = pickSeatedSession(conflicts, previousSessionNo ?? currentSessionNo)
  if (sessionNo === null) {
    throw new AppError(409, 'UNDO_CONFLICT_MODIFIED', 'Không thể hoàn tác vì bàn cũ đã được sử dụng bởi thao tác khác.')
  }
  await connection.execute(
    `UPDATE table_allocations SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason = 'UNDO'
     WHERE organization_id = ? AND venue_id = ? AND visit_id = ? AND kind = 'USAGE' AND released_at IS NULL`,
    [actor.userId, actor.organizationId, actor.venueId, operation.entity_id],
  )
  await dissolveUnusedGroups(connection, actor, allocations.map((row) => row.group_id))
  const groupId = await groupForRestoredTables(connection, actor, desiredTableIds, businessDate)
  for (const tableId of desiredTableIds) {
    await connection.execute(
      `INSERT INTO table_allocations
        (organization_id, venue_id, table_id, kind, session_no, visit_id, group_id, starts_at, business_date,
         created_by_user_id)
       VALUES (?, ?, ?, 'USAGE', ?, ?, ?, UTC_TIMESTAMP(3), ?, ?)`,
      [actor.organizationId, actor.venueId, tableId, sessionNo, operation.entity_id, groupId, businessDate,
        actor.userId],
    )
  }
  await connection.execute(
    `UPDATE visits SET version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ?`,
    [actor.organizationId, actor.venueId, operation.entity_id, operation.entity_version_after],
  )
  return {
    version: Number(operation.entity_version_after) + 1,
    ...(sessionNo === currentSessionNo ? {} : { replacedSessionNo: currentSessionNo }),
  }
}

interface ClosedVisitRow extends RowDataPacket {
  id: number
  version: number
  business_date: Date | string
  ended_at: Date | string | null
  paid_marked_at: Date | string | null
  social_no: number | null
}

interface ReleasedAllocationRow extends RowDataPacket {
  id: number
  table_id: number
  group_id: number | null
  starts_at: Date | string
  business_date: Date | string
  session_no: number
  group_dissolved: number | null
  shared_table: number
}

/** Đọc mã dòng phân bổ và lượt bàn mà lần Trả bàn đã ghi vào `changes`. */
function parseCloseChange(value: unknown): { allocationIds: number[]; turnId: number | null } {
  let decoded = value
  if (typeof decoded === 'string') decoded = JSON.parse(decoded) as unknown
  const entries = Array.isArray(decoded) ? decoded as Array<Record<string, unknown>> : []
  const allocation = entries.find((entry) => entry?.type === 'table_allocation')
  const turn = entries.find((entry) => entry?.type === 'table_turn')
  const allocationIds = Array.isArray(allocation?.ids) ? allocation.ids.map(Number) : []
  if (!allocationIds.length || allocationIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new AppError(409, 'NOT_UNDOABLE', 'Nhật ký trả bàn không đủ dữ liệu để hoàn tác.')
  }
  const turnId = turn && Number.isSafeInteger(Number(turn.id)) ? Number(turn.id) : null
  return { allocationIds, turnId }
}

/**
 * 13/12/2026 — hoàn tác Trả bàn: mở lại đúng lượt khách trên đúng các bàn cũ.
 *
 * Chỉ khi chưa có gì xảy ra sau đó: lượt khách chưa bị sửa hay thanh toán, chưa ai
 * ngồi vào các bàn ấy (kể cả ngồi rồi đã đi), và lượt bàn vừa ghi vẫn là lượt mới
 * nhất của bàn/cụm — để số lượt 1/2/3 không bị thủng. Lượt bàn bị xoá vì lượt khách
 * lại đang mở; Trả bàn lần sau ghi lượt mới như thường.
 */
async function reopenClosedVisit(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  operation: CompensableRow,
): Promise<number> {
  const conflict = (message: string) => new AppError(409, 'UNDO_CONFLICT_MODIFIED', message)
  const { allocationIds, turnId } = parseCloseChange(operation.changes)
  const [visits] = await connection.execute<ClosedVisitRow[]>(
    `SELECT id, version, business_date, ended_at, paid_marked_at, social_no FROM visits
     WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, operation.entity_id],
  )
  const visit = visits[0]
  if (!visit || visit.ended_at === null || visit.version !== Number(operation.entity_version_after)) {
    throw conflict('Lượt khách đã được thay đổi sau khi trả bàn.')
  }
  if (visit.paid_marked_at !== null) throw conflict('Lượt khách đã thanh toán, không mở lại được.')

  // Nhóm đã rời Social mang khoá thừa này cũng không sao; nhóm còn ở Social thì phải khoá trước allocation.
  const socialTable = visit.social_no === null ? null : await lockSocialTable(connection, actor)
  const [released] = await connection.execute<ReleasedAllocationRow[]>(
    `SELECT a.id, a.table_id, a.group_id, a.starts_at, a.business_date, a.session_no, a.shared_table,
       g.dissolved_at IS NOT NULL AS group_dissolved
     FROM table_allocations AS a
     LEFT JOIN table_groups AS g ON g.venue_id = a.venue_id AND g.id = a.group_id
     WHERE a.organization_id = ? AND a.venue_id = ? AND a.visit_id = ? AND a.kind = 'USAGE'
       AND a.released_at IS NOT NULL AND a.id IN (${allocationIds.map(() => '?').join(',')})
     ORDER BY a.table_id, a.id FOR UPDATE`,
    [actor.organizationId, actor.venueId, operation.entity_id, ...allocationIds],
  )
  if (released.length !== allocationIds.length) throw conflict('Bàn của lượt khách đã được thay đổi sau khi trả bàn.')
  const tableIds = [...new Set(released.map((row) => Number(row.table_id)))].sort((a, b) => a - b)
  const businessDate = dateOnly(visit.business_date)

  if (released.some((row) => Number(row.shared_table) === 1)) {
    // Nhóm Social: bàn ảo không bao giờ bận, chỉ cần khu Social còn bật.
    if (socialTable?.status !== 'ACTIVE') throw conflict('Không thể hoàn tác vì khu Social đã tắt.')
    await insertSocialAllocation(connection, actor, {
      visitId: Number(operation.entity_id), businessDate, createdByUserId: actor.userId, startsAt: released[0]!.starts_at,
    })
    return reopenVisit(connection, actor, operation)
  }

  // Bàn vẫn phục vụ được (chưa bị khoá, chưa bỏ khỏi sơ đồ).
  if (tableIds.length > 1) await lockAndValidateSameKindTables(connection, actor, tableIds)
  else await lockAndValidateAssignableTables(connection, actor, tableIds)

  // Có ai đã ngồi vào các bàn này sau khi trả — kể cả đã đi — thì không mở lại. Không tính chỗ đã gỡ bằng
  // Hoàn tác: kéo khách khác vào rồi hoàn tác việc kéo đó thì coi như họ chưa ngồi bàn này.
  const [usedAfter] = await connection.execute<RowDataPacket[]>(
    `SELECT 1 FROM table_allocations
     WHERE organization_id = ? AND venue_id = ? AND kind = 'USAGE'
       AND table_id IN (${tableIds.map(() => '?').join(',')})
       AND (visit_id IS NULL OR visit_id <> ?) AND created_at >= ?
       AND (release_reason IS NULL OR release_reason <> 'UNDO')
     LIMIT 1 FOR UPDATE`,
    [actor.organizationId, actor.venueId, ...tableIds, operation.entity_id, visit.ended_at],
  )
  if (usedAfter.length) throw conflict('Không thể hoàn tác vì bàn đã có khách khác ngồi sau khi trả.')
  // REC-BUG-006 (15/12/2026): cùng luật phiên với hoàn tác chuyển bàn (`compensateVisit`) — booking phiên
  // khác đang giữ bàn không chặn mở lại lượt khách. Khách giữ phiên cũ nếu còn trống, không thì lấy số
  // còn trống; bàn đang có khách ngồi hoặc đã đủ 5 phiên thì vẫn từ chối.
  const occupancy = await lockOccupancyConflicts(connection, actor, 'USAGE', tableIds, businessDate)
  const sessionNo = pickSeatedSession(occupancy, toSessionNo(released[0]?.session_no))
  if (sessionNo === null) throw conflict('Không thể hoàn tác vì bàn cũ đã được sử dụng bởi thao tác khác.')

  if (turnId !== null) {
    const [later] = await connection.execute<RowDataPacket[]>(
      `SELECT 1 FROM table_turns AS later
       JOIN table_turns AS t ON t.venue_id = later.venue_id AND t.scope = later.scope
         AND t.scope_key = later.scope_key AND later.id > t.id
       WHERE t.venue_id = ? AND t.id = ?
       LIMIT 1`,
      [actor.venueId, turnId],
    )
    if (later.length) throw conflict('Không thể hoàn tác vì bàn đã có lượt khách mới.')
    await connection.execute(
      'DELETE FROM table_turns WHERE organization_id = ? AND venue_id = ? AND id = ? AND visit_id = ?',
      [actor.organizationId, actor.venueId, turnId, operation.entity_id],
    )
  }

  // Cụm cũ còn sống (cụm ghép LAYOUT không bị tan khi trả bàn) thì dùng lại; cụm
  // tạm của lượt khách đã tan thì lập cụm mới cho đủ bàn.
  const groupIds = [...new Set(released.map((row) => row.group_id))]
  const keepGroup = groupIds.length === 1 && groupIds[0] !== null && !Number(released[0]!.group_dissolved)
    ? Number(groupIds[0])
    : null
  // HF-1412: cụm sơ đồ chỉ dùng lại khi các bàn vẫn thuộc cụm (cụm có thể đã đổi thành viên sau khi trả bàn).
  const groupId = keepGroup !== null
    ? (await claimGroupForTables(connection, actor, keepGroup, tableIds, businessDate)).groupId
    : tableIds.length > 1 ? (await createTableGroup(connection, actor, { businessDate })).id : null
  for (const row of released) {
    await connection.execute(
      `INSERT INTO table_allocations
        (organization_id, venue_id, table_id, kind, visit_id, group_id, starts_at, business_date,
         session_no, created_by_user_id)
       VALUES (?, ?, ?, 'USAGE', ?, ?, ?, ?, ?, ?)`,
      [actor.organizationId, actor.venueId, row.table_id, operation.entity_id, groupId,
        row.starts_at, dateOnly(row.business_date), sessionNo, actor.userId],
    )
  }
  return reopenVisit(connection, actor, operation)
}

/** Bước cuối của mở lại lượt khách, khi chỗ ngồi đã khôi phục xong. */
async function reopenVisit(connection: PoolConnection, actor: AuthenticatedActor, operation: CompensableRow): Promise<number> {
  const [update] = await connection.execute<ResultSetHeader>(
    `UPDATE visits SET ended_at = NULL, ended_by_user_id = NULL, end_reason = NULL,
       version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ?`,
    [actor.organizationId, actor.venueId, operation.entity_id, operation.entity_version_after],
  )
  if (update.affectedRows !== 1) {
    throw new AppError(409, 'UNDO_CONFLICT_MODIFIED', 'Lượt khách đã được thay đổi sau khi trả bàn.')
  }
  return Number(operation.entity_version_after) + 1
}

export async function compensateOperation(
  actor: AuthenticatedActor,
  operationId: number,
  mode: 'undo' | 'redo',
  transaction?: PoolConnection,
): Promise<CompensationResult> {
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()
    const operation = requireNextStep(await recentForSession(connection, actor, true), operationId, mode)
    if (baseAction(operation.action) === 'VISIT_CLOSED') {
      const nextVersion = await reopenClosedVisit(connection, actor, operation)
      const changeSeq = await nextVenueChangeSequence(connection, actor)
      const [insert] = await connection.execute<ResultSetHeader>(
        `INSERT INTO operation_log
          (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
           action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code,
           is_undoable, compensates_operation_id)
         VALUES (?, ?, ?, 'USER', ?, ?, ?, 'UNDO_VISIT_CLOSED', 'visit', ?, ?, ?, CAST(? AS JSON), 'UNDO', 0, ?)`,
        [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId, requireSession(actor),
          operation.entity_id, operation.entity_version_after, nextVersion,
          JSON.stringify([{ type: 'operation_compensation', reopenedVisitId: operation.entity_id, sourceOperationId: operation.id }]),
          operation.id],
      )
      if (ownsTransaction) await connection.commit()
      return { operationId: insert.insertId, changeSeq, summary: 'Đã hoàn tác trả bàn.', undoable: true }
    }
    const change = parseChange(operation.changes)
    const { version: nextVersion, replacedSessionNo } = operation.entity_type === 'reservation'
      ? {
        version: await compensateReservation(
          connection, actor, operation, change.newTableIds, change.previousTableIds,
        ),
        replacedSessionNo: undefined,
      }
      : await compensateVisit(
        connection, actor, operation, change.newTableIds, change.previousTableIds, change.previousSessionNo,
      )
    const changeSeq = await nextVenueChangeSequence(connection, actor)
    const action = `${mode === 'undo' ? 'UNDO' : 'REDO'}_${baseAction(operation.action)}`
    const [insert] = await connection.execute<ResultSetHeader>(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
         action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code,
         is_undoable, compensates_operation_id)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, ?, ?, ?, ?, ?, CAST(? AS JSON), ?, 1, ?)`,
      [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId, requireSession(actor),
        action, operation.entity_type, operation.entity_id, operation.entity_version_after, nextVersion,
        JSON.stringify([{ type: 'operation_compensation', previousTableIds: change.newTableIds,
          newTableIds: change.previousTableIds, sourceOperationId: operation.id,
          ...(replacedSessionNo === undefined ? {} : { previousSessionNo: replacedSessionNo }) }]),
        mode === 'undo' ? 'UNDO' : 'REDO', operation.id],
    )
    if (ownsTransaction) await connection.commit()
    return {
      operationId: insert.insertId,
      changeSeq,
      summary: `${mode === 'undo' ? 'Đã hoàn tác' : 'Đã làm lại'} ${actionSummary(operation.action)}.`,
      undoable: true,
    }
  } catch (error) {
    if (ownsTransaction) await connection.rollback()
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}
