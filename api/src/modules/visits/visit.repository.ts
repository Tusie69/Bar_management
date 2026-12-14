import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { assertNoteHasNoPhoneNumber } from '../../security/note-privacy.js'
import {
  createTableGroup,
  dissolveUnusedGroups,
  lockAndValidateSameKindTables,
  lockAndValidateSameZoneTables,
} from '../tables/table-group.repository.js'
import {
  lockOccupancyConflicts, pickSeatedSession, seatedSessionBusyMessage, toSessionNo, type SessionNo,
} from '../tables/table-occupancy.js'
import { acknowledgeCapacity } from '../tables/table-capacity.js'
import { addLayoutGroupMembers } from '../tables/table-layout-group.repository.js'
import { recordTableTurn } from './table-turn.repository.js'
import { applicationNow } from '../../time/application-clock.js'

export type CloseVisitMode = 'MANUAL' | 'AFTER_PAYMENT'
export type ManualCloseReason = 'GUEST_LEFT' | 'ENTRY_ERROR'

export interface CloseVisitInput {
  visitId: number
  expectedVersion: number
  mode: CloseVisitMode
  reason: ManualCloseReason
  note?: string
}

export interface ClosedVisitView {
  id: number
  businessDate: string
  status: 'CLOSED'
  endedAt: string
  endReason: ManualCloseReason
  version: number
  releasedTables: Array<{ id: number; code: string }>
  /** C2: the turn this close recorded, or null when the visit already had one. */
  turn: { turnId: number; scope: 'TABLE' | 'GROUP'; turnNo: number; counted: boolean } | null
  /** 13/12/2026: dòng nhật ký của lần Trả bàn này, để nút Hoàn tác gọi /operations/undo. */
  operationId: number
  undoable: boolean
}

interface LockedVisitRow extends RowDataPacket {
  id: number
  business_date: Date | string
  ended_at: Date | string | null
  version: number
  paid_marked_at: Date | string | null
  guest_count: number
  /** C2: the turn snapshot's giờ vào and tên khách, read under the same lock. */
  started_at?: Date | string
  contact_name?: string | null
  customer_name?: string | null
}

interface AllocationRow extends RowDataPacket {
  id: number
  table_id: number
  table_code: string
  business_date: Date | string
  group_id?: number | null
  session_no?: number
}

/** Phiên khách đang mang: mọi bàn của một khách cùng một số phiên. */
function seatedSessionOf(allocations: AllocationRow[]): SessionNo {
  return toSessionNo(allocations[0]?.session_no)
}

/**
 * Sự cố 14/12/2026 (gam21ofhanoi.com, ghế bar 18): mã nhóm của khách có thể là một CỤM SƠ ĐỒ (origin
 * LAYOUT) — booking đặt trên cụm thì chỗ giữ mang luôn id của cụm. Bàn nào mang mã cụm mà không nằm
 * trong danh sách bàn của cụm thì sơ đồ trả về nhóm lệch và web bỏ CẢ sơ đồ (INCONSISTENT_FLOOR_GROUP).
 */
async function layoutGroupInfo(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  groupId: number,
): Promise<{ version: number; memberIds: number[] } | null> {
  const [groups] = await connection.execute<(RowDataPacket & { origin: string; version: number })[]>(
    `SELECT origin, version FROM table_groups
     WHERE organization_id = ? AND venue_id = ? AND id = ? AND dissolved_at IS NULL`,
    [actor.organizationId, actor.venueId, groupId],
  )
  if (groups[0]?.origin !== 'LAYOUT') return null
  const [members] = await connection.execute<(RowDataPacket & { table_id: number })[]>(
    `SELECT table_id FROM table_group_members
     WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND left_at IS NULL`,
    [actor.organizationId, actor.venueId, groupId],
  )
  return { version: Number(groups[0].version), memberIds: members.map((row) => Number(row.table_id)) }
}

interface ClosedVisitRow extends RowDataPacket {
  ended_at: Date | string
  version: number
}

function dateOnly(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function isoDateTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(`${value}Z`)
  return date.toISOString()
}

async function assertVisitPermission(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  permissionCode: 'visit.end' | 'visit.move' | 'visit.combine',
): Promise<void> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT 1
     FROM memberships AS m
     JOIN users AS u ON u.id = m.user_id
     JOIN membership_roles AS mr
       ON mr.organization_id = m.organization_id AND mr.membership_id = m.id
     JOIN role_permissions AS rp ON rp.role_id = mr.role_id
     JOIN permissions AS p ON p.id = rp.permission_id
     WHERE m.organization_id = ? AND m.id = ? AND m.user_id = ?
       AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
       AND mr.revoked_at IS NULL AND (mr.venue_id IS NULL OR mr.venue_id = ?)
       AND p.code = ?
     LIMIT 1`,
    [actor.organizationId, actor.membershipId, actor.userId, actor.venueId, permissionCode],
  )
  if (!rows[0]) {
    throw new AppError(
      403,
      permissionCode === 'visit.end'
        ? 'VISIT_END_FORBIDDEN'
        : permissionCode === 'visit.combine'
          ? 'VISIT_COMBINE_FORBIDDEN'
          : 'VISIT_MOVE_FORBIDDEN',
      'Tài khoản không có quyền thực hiện thao tác với lượt khách.',
    )
  }
}

async function nextVenueChangeSequence(connection: PoolConnection, actor: AuthenticatedActor): Promise<string> {
  const [rows] = await connection.execute<(RowDataPacket & { change_seq: string })[]>(
    `SELECT change_seq FROM venues
     WHERE organization_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId],
  )
  const venue = rows[0]
  if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  const nextSequence = (BigInt(venue.change_seq) + 1n).toString()
  await connection.execute(
    `UPDATE venues SET change_seq = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND id = ?`,
    [nextSequence, actor.organizationId, actor.venueId],
  )
  return nextSequence
}

/**
 * TU-46 — đóng Phiên và nhả bàn, TRONG transaction của người gọi.
 *
 * Tách ra khỏi `closeVisit` vì luồng thanh toán phải làm đúng những bước này
 * nhưng trong CÙNG transaction đã ghi giao dịch thu tiền: nếu nhả bàn là một
 * transaction thứ hai thì có một khoảnh khắc tiền đã ghi mà bàn vẫn bận, và một
 * lần mất kết nối ở giữa sẽ để nó kẹt ở đó tới hết ca.
 *
 * Chép lại những câu SQL này sang module bill là cách để hai đường đóng Phiên
 * lệch nhau ở lần sửa đầu tiên — và lúc đó bàn trả bằng nút Trả bàn sạch sẽ còn
 * bàn trả bằng thanh toán thì quên một bước.
 *
 * Người gọi chịu trách nhiệm: mở transaction, kiểm quyền, và COMMIT.
 */
export interface CloseVisitWithinTransactionInput {
  visitId: number
  /** Đọc dưới cùng khóa dòng mà người gọi đang giữ, nên nó không thể cũ. */
  expectedVersion: number
  /** Ghi vào `visits.end_reason` — CHECK chỉ cho GUEST_LEFT / MERGED / ENTRY_ERROR. */
  reason: ManualCloseReason
  /**
   * Ghi vào `table_turns.end_reason`. Khác `reason` vì sổ lượt khách phân biệt
   * được "khách tự về" với "đóng sau khi thanh toán", và `countsAsServed` tính
   * cả hai là một lượt đã phục vụ.
   */
  turnEndReason: string
  /** Mã hành động trong nhật ký: `VISIT_CLOSED` hay `VISIT_CLOSED_AFTER_PAYMENT`. */
  auditAction: string
  note?: string
}

export async function closeVisitWithinTransaction(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: CloseVisitWithinTransactionInput,
): Promise<ClosedVisitView> {
  return runVisitClose(connection, actor, input)
}

export async function closeVisit(
  actor: AuthenticatedActor,
  input: CloseVisitInput,
): Promise<ClosedVisitView> {
  assertNoteHasNoPhoneNumber(input.note)
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    await assertVisitPermission(connection, actor, 'visit.end')

    // TU-46 đã xây luồng thanh toán, và nó tự đóng Phiên trong chính transaction
    // ghi giao dịch thu tiền (`closeVisitWithinTransaction`). Endpoint Trả bàn
    // thủ công này KHÔNG phải đường đó: nó không biết gì về bill, nên để nó
    // "đóng sau khi thanh toán" là cho phép trả bàn mà không có một đồng nào
    // được ghi nhận.
    if (input.mode === 'AFTER_PAYMENT') {
      throw new AppError(
        409,
        'PAYMENT_VERIFICATION_UNAVAILABLE',
        'Trả bàn sau thanh toán đi theo luồng thu tiền của bill, không qua endpoint này.',
      )
    }

    const result = await runVisitClose(connection, actor, {
      visitId: input.visitId,
      expectedVersion: input.expectedVersion,
      reason: input.reason,
      turnEndReason: input.reason,
      auditAction: 'VISIT_CLOSED',
      ...(input.note === undefined ? {} : { note: input.note }),
    })
    await connection.commit()
    return result
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

async function runVisitClose(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: CloseVisitWithinTransactionInput,
): Promise<ClosedVisitView> {
  {
    const [visitRows] = await connection.execute<LockedVisitRow[]>(
      `SELECT v.id, v.business_date, v.ended_at, v.version, v.paid_marked_at, v.guest_count,
         v.started_at, v.contact_name, c.display_name AS customer_name
       FROM visits AS v
       LEFT JOIN customers AS c ON c.organization_id = v.organization_id AND c.id = v.customer_id
       WHERE v.organization_id = ? AND v.venue_id = ? AND v.id = ?
       FOR UPDATE`,
      [actor.organizationId, actor.venueId, input.visitId],
    )
    const visit = visitRows[0]
    if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt khách.')
    if (visit.ended_at !== null) throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Lượt khách đã kết thúc trước đó.')
    if (visit.version !== input.expectedVersion) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Lượt khách vừa được thay đổi. Vui lòng tải lại.')
    }

    const [allocations] = await connection.execute<AllocationRow[]>(
      `SELECT a.id, a.table_id, dt.code AS table_code, a.business_date, a.group_id
       FROM table_allocations AS a
       JOIN dining_tables AS dt ON dt.venue_id = a.venue_id AND dt.id = a.table_id
       WHERE a.organization_id = ? AND a.venue_id = ? AND a.visit_id = ?
         AND a.kind = 'USAGE' AND a.released_at IS NULL
       ORDER BY a.table_id, a.id
       FOR UPDATE`,
      [actor.organizationId, actor.venueId, input.visitId],
    )
    if (!allocations.length) {
      throw new AppError(409, 'VISIT_HAS_NO_ACTIVE_TABLES', 'Lượt khách không còn bàn đang sử dụng để giải phóng.')
    }

    const visitBusinessDate = dateOnly(visit.business_date)
    if (allocations.some((allocation) => dateOnly(allocation.business_date) !== visitBusinessDate)) {
      throw new AppError(409, 'VISIT_ALLOCATION_DATE_MISMATCH', 'Ngày nghiệp vụ của lượt khách và bàn không nhất quán.')
    }

    const [visitUpdate] = await connection.execute<ResultSetHeader>(
      `UPDATE visits
       SET ended_at = UTC_TIMESTAMP(3), ended_by_user_id = ?, end_reason = ?,
           updated_at = UTC_TIMESTAMP(3), version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND id = ?
         AND ended_at IS NULL AND version = ?`,
      [actor.userId, input.reason, actor.organizationId, actor.venueId, input.visitId, input.expectedVersion],
    )
    if (visitUpdate.affectedRows !== 1) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Lượt khách vừa được thay đổi. Vui lòng tải lại.')
    }

    const allocationIds = allocations.map((allocation) => allocation.id)
    const placeholders = allocationIds.map(() => '?').join(',')
    const [allocationUpdate] = await connection.execute<ResultSetHeader>(
      `UPDATE table_allocations
       SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason = ?
       WHERE venue_id = ? AND id IN (${placeholders}) AND released_at IS NULL`,
      [actor.userId, input.reason, actor.venueId, ...allocationIds],
    )
    // Read back the instant the rows actually carry, so giờ ra on the turn is the
    // same timestamp the allocation and the visit were closed with.
    const [releasedRows] = await connection.execute<(RowDataPacket & { released_at: Date | string })[]>(
      `SELECT released_at FROM table_allocations WHERE venue_id = ? AND id = ?`,
      [actor.venueId, allocationIds[0]!],
    )
    const closedAt = releasedRows[0]?.released_at ?? applicationNow()
    if (allocationUpdate.affectedRows !== allocationIds.length) {
      throw new AppError(409, 'ALLOCATION_RELEASE_CONFLICT', 'Danh sách bàn vừa được thay đổi. Vui lòng tải lại.')
    }
    // Captured before dissolveUnusedGroups, which may retire an ad-hoc CLAIM
    // grouping and so change what the turn would have been scoped to.
    const closingAllocations = allocations.map((allocation) => ({
      tableId: Number(allocation.table_id),
      tableCode: allocation.table_code,
      groupId: allocation.group_id ?? null,
    }))

    // C1 stays true here: Close Visit frees the operational state and never
    // dissolves a LAYOUT cluster. dissolveUnusedGroups only retires CLAIM groups.
    await dissolveUnusedGroups(connection, actor, allocations.map((allocation) => allocation.group_id ?? null))

    const changeSequence = await nextVenueChangeSequence(connection, actor)

    // C2: the turn is written AFTER the venue row is locked for change_seq, on
    // purpose. Writing it earlier put an insert-intention lock on table_turns
    // before that row lock, so two devices closing two unrelated visits could
    // deadlock; taking the venue row first makes them serialise instead.
    // A rolled-back close still leaves no turn: this is the same transaction.
    const turn = await recordTableTurn(connection, actor, {
      visitId: input.visitId,
      businessDate: visitBusinessDate,
      allocations: closingAllocations,
      seatedAt: visit.started_at ?? applicationNow(),
      releasedAt: closedAt,
      guestCount: Number(visit.guest_count),
      guestName: visit.contact_name ?? visit.customer_name ?? 'Khách',
      endReason: input.turnEndReason,
      closedByUserId: actor.userId,
    })

    // 13/12/2026: Trả bàn bằng tay hoàn tác được (mở lại lượt khách, xem
    // operation.repository reopenClosedVisit). Đóng sau thanh toán thì không.
    const undoable = input.auditAction === 'VISIT_CLOSED' && actor.authSessionId ? 1 : 0
    const [operationInsert] = await connection.execute<ResultSetHeader>(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
         auth_session_id, action, entity_type, entity_id, entity_version_before,
         entity_version_after, changes, reason_code, reason_note, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, ?, 'visit', ?, ?, ?, ?, 'MANUAL', ?, ?)`,
      [
        actor.organizationId,
        actor.venueId,
        changeSequence,
        actor.userId,
        actor.membershipId,
        actor.authSessionId ?? null,
        input.auditAction,
        input.visitId,
        input.expectedVersion,
        input.expectedVersion + 1,
        JSON.stringify([
          { type: 'visit', id: input.visitId, versionBefore: input.expectedVersion, versionAfter: input.expectedVersion + 1 },
          { type: 'table_allocation', ids: allocationIds },
          ...(turn ? [{ type: 'table_turn', id: turn.turnId, scope: turn.scope, turnNo: turn.turnNo, counted: turn.counted }] : []),
        ]),
        input.note ?? null,
        undoable,
      ],
    )

    const [closedRows] = await connection.execute<ClosedVisitRow[]>(
      'SELECT ended_at, version FROM visits WHERE venue_id = ? AND id = ?',
      [actor.venueId, input.visitId],
    )
    const closed = closedRows[0]
    if (!closed) throw new AppError(500, 'VISIT_CLOSE_READ_FAILED', 'Không đọc lại được lượt khách vừa kết thúc.')

    return {
      id: input.visitId,
      businessDate: visitBusinessDate,
      status: 'CLOSED',
      endedAt: isoDateTime(closed.ended_at),
      endReason: input.reason,
      version: closed.version,
      releasedTables: allocations.map((allocation) => ({ id: Number(allocation.table_id), code: allocation.table_code })),
      turn: turn
        ? { turnId: turn.turnId, scope: turn.scope, turnNo: turn.turnNo, counted: turn.counted }
        : null,      operationId: Number(operationInsert.insertId),
      undoable: undoable === 1,
    }
  }
}

export interface MoveVisitInput {
  visitId: number
  expectedVersion: number
  tableIds: number[]
  note?: string
  /** §3.1: the receptionist's explicit go-ahead to seat more guests than capacity. */
  capacityOverrideConfirmed?: boolean
}

export interface MovedVisitView {
  id: number
  businessDate: string
  version: number
  previousTables: Array<{ id: number; code: string }>
  tables: Array<{ id: number; code: string }>
}

export async function moveVisit(actor: AuthenticatedActor, input: MoveVisitInput): Promise<MovedVisitView> {
  assertNoteHasNoPhoneNumber(input.note)
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    await assertVisitPermission(connection, actor, 'visit.move')
    const [visitRows] = await connection.execute<LockedVisitRow[]>(
      `SELECT id, business_date, ended_at, version, paid_marked_at, guest_count
       FROM visits WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, input.visitId],
    )
    const visit = visitRows[0]
    if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt khách.')
    if (visit.ended_at !== null) throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Lượt khách đã kết thúc trước đó.')
    if (visit.version !== input.expectedVersion) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Lượt khách vừa được thay đổi. Vui lòng tải lại.')
    }

    const [currentAllocations] = await connection.execute<AllocationRow[]>(
      `SELECT a.id, a.table_id, dt.code AS table_code, a.business_date, a.group_id, a.session_no
       FROM table_allocations AS a
       JOIN dining_tables AS dt ON dt.venue_id = a.venue_id AND dt.id = a.table_id
       WHERE a.organization_id = ? AND a.venue_id = ? AND a.visit_id = ?
         AND a.kind = 'USAGE' AND a.released_at IS NULL
       ORDER BY a.table_id, a.id FOR UPDATE`,
      [actor.organizationId, actor.venueId, input.visitId],
    )
    if (!currentAllocations.length) {
      throw new AppError(409, 'VISIT_HAS_NO_ACTIVE_TABLES', 'Lượt khách không còn bàn đang sử dụng để chuyển.')
    }
    const targetTableIds = [...new Set(input.tableIds)].sort((left, right) => left - right)
    if (!targetTableIds.length) throw new AppError(400, 'TABLE_REQUIRED', 'Cần chọn ít nhất một bàn mới.')
    const currentTableIds = currentAllocations.map((allocation) => Number(allocation.table_id))
    if (
      currentTableIds.length === targetTableIds.length
      && currentTableIds.every((tableId, index) => tableId === targetTableIds[index])
    ) {
      throw new AppError(409, 'TABLE_ASSIGNMENT_UNCHANGED', 'Lượt khách đang sử dụng đúng các bàn đã chọn.')
    }

    const targetPlaceholders = targetTableIds.map(() => '?').join(',')
    const [targetTables] = await connection.execute<(RowDataPacket & { id: number; code: string; is_spare: number; capacity: number })[]>(
      `SELECT id, code, is_spare, capacity FROM dining_tables
       WHERE organization_id = ? AND venue_id = ? AND status = 'ACTIVE' AND id IN (${targetPlaceholders})
       ORDER BY id FOR UPDATE`,
      [actor.organizationId, actor.venueId, ...targetTableIds],
    )
    if (targetTables.length !== targetTableIds.length) {
      throw new AppError(400, 'TABLE_NOT_FOUND', 'Có bàn không tồn tại hoặc ngừng hoạt động.')
    }
    if (targetTableIds.length > 1) await lockAndValidateSameKindTables(connection, actor, targetTableIds)
    const spareTable = targetTables.find((table) => Boolean(table.is_spare))
    if (spareTable) throw new AppError(409, 'SPARE_TABLE_NOT_BOOKABLE', `Bàn ${spareTable.code} là bàn sơ cua và chưa được cấu hình để nhận khách.`)
    const capacityOverride = acknowledgeCapacity({
      partySize: Number(visit.guest_count),
      tables: targetTables.map((table) => ({ code: table.code, capacity: Number(table.capacity) })),
      confirmed: input.capacityOverrideConfirmed,
    })
    const allocationIds = currentAllocations.map((allocation) => Number(allocation.id))
    const visitBusinessDate = dateOnly(visit.business_date)
    const conflicts = await lockOccupancyConflicts(
      connection, actor, 'USAGE', targetTableIds, visitBusinessDate, allocationIds,
    )
    // 14/12/2026: như walk-in — booking phiên khác ở lại bàn mới; khách giữ phiên của mình nếu còn trống.
    const sessionNo = pickSeatedSession(conflicts, seatedSessionOf(currentAllocations))
    if (sessionNo === null) throw new AppError(409, 'TABLE_ALREADY_OCCUPIED', seatedSessionBusyMessage(conflicts))

    const [releaseResult] = await connection.execute<ResultSetHeader>(
      `UPDATE table_allocations SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason = 'MOVED'
       WHERE organization_id = ? AND venue_id = ? AND visit_id = ? AND kind = 'USAGE' AND released_at IS NULL`,
      [actor.userId, actor.organizationId, actor.venueId, input.visitId],
    )
    if (releaseResult.affectedRows !== currentAllocations.length) {
      throw new AppError(409, 'ALLOCATION_MOVE_CONFLICT', 'Danh sách bàn đang sử dụng vừa được thay đổi.')
    }
    const previousGroupIds = [...new Set(currentAllocations
      .map((allocation) => allocation.group_id ?? null)
      .filter((groupId): groupId is number => groupId !== null))]
    if (previousGroupIds.length > 1) {
      throw new AppError(409, 'GROUP_STATE_INCONSISTENT', 'Visit đang có nhiều group identity.')
    }
    const targetGroupId = targetTableIds.length > 1
      ? previousGroupIds[0] ?? (await createTableGroup(connection, actor, { businessDate: visitBusinessDate })).id
      : null
    const newAllocationIds: number[] = []
    for (const tableId of targetTableIds) {
      const [allocationResult] = await connection.execute<ResultSetHeader>(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, session_no, visit_id, group_id, starts_at, business_date,
           created_by_user_id)
         VALUES (?, ?, ?, 'USAGE', ?, ?, ?, UTC_TIMESTAMP(3), ?, ?)`,
        [actor.organizationId, actor.venueId, tableId, sessionNo, input.visitId, targetGroupId, visitBusinessDate,
          actor.userId],
      )
      newAllocationIds.push(allocationResult.insertId)
    }
    await dissolveUnusedGroups(connection, actor, targetGroupId === null ? previousGroupIds : [])
    const [visitUpdate] = await connection.execute<ResultSetHeader>(
      `UPDATE visits SET version = version + 1, updated_at = UTC_TIMESTAMP(3)
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND ended_at IS NULL AND version = ?`,
      [actor.organizationId, actor.venueId, input.visitId, input.expectedVersion],
    )
    if (visitUpdate.affectedRows !== 1) throw new AppError(409, 'VERSION_CONFLICT', 'Lượt khách vừa được thay đổi. Vui lòng tải lại.')

    const changeSequence = await nextVenueChangeSequence(connection, actor)
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
         auth_session_id, action, entity_type, entity_id, entity_version_before,
         entity_version_after, changes, reason_code, reason_note, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'VISIT_TABLES_MOVED', 'visit', ?, ?, ?, ?, 'MANUAL', ?, ?)`,
      [
        actor.organizationId,
        actor.venueId,
        changeSequence,
        actor.userId,
        actor.membershipId,
        actor.authSessionId ?? null,
        input.visitId,
        input.expectedVersion,
        input.expectedVersion + 1,
        JSON.stringify([{
          type: 'visit_table_move',
          ...(capacityOverride ? { capacityOverride } : {}),
          previousAllocationIds: allocationIds,
          previousTableIds: currentTableIds,
          newAllocationIds,
          newTableIds: targetTableIds,
          sessionNo,
        }]),
        input.note ?? null,
        actor.authSessionId ? 1 : 0,
      ],
    )
    await connection.commit()
    return {
      id: input.visitId,
      businessDate: visitBusinessDate,
      version: input.expectedVersion + 1,
      previousTables: currentAllocations.map((allocation) => ({
        id: Number(allocation.table_id), code: allocation.table_code,
      })),
      tables: targetTables.map((table) => ({ id: Number(table.id), code: table.code })),
    }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

export async function mergeVisitTables(
  actor: AuthenticatedActor,
  input: MoveVisitInput,
): Promise<{ visit: MovedVisitView; group: { id: number; symbolNo: number; tableIds: number[] } }> {
  assertNoteHasNoPhoneNumber(input.note)
  const connection = await databasePool.getConnection()
  const requested = [...new Set(input.tableIds)].sort((a, b) => a - b)
  try {
    await connection.beginTransaction()
    await assertVisitPermission(connection, actor, 'visit.combine')
    const [visitRows] = await connection.execute<LockedVisitRow[]>(
      `SELECT id, business_date, ended_at, version, paid_marked_at, guest_count FROM visits
       WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, input.visitId],
    )
    const visit = visitRows[0]
    if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt khách.')
    if (visit.ended_at) throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Lượt khách đã kết thúc.')
    if (visit.version !== input.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'Lượt khách vừa được thay đổi.')
    const tables = await lockAndValidateSameZoneTables(connection, actor, requested)
    const [allocations] = await connection.execute<(AllocationRow & { group_id: number | null })[]>(
      `SELECT a.id, a.table_id, dt.code AS table_code, a.business_date, a.group_id, a.session_no
       FROM table_allocations a JOIN dining_tables dt ON dt.venue_id = a.venue_id AND dt.id = a.table_id
       WHERE a.organization_id = ? AND a.venue_id = ? AND a.visit_id = ?
         AND a.kind = 'USAGE' AND a.released_at IS NULL ORDER BY a.table_id FOR UPDATE`,
      [actor.organizationId, actor.venueId, input.visitId],
    )
    if (!allocations.length) throw new AppError(409, 'VISIT_HAS_NO_ACTIVE_TABLES', 'Visit không còn bàn nguồn để ghép.')
    const currentIds = allocations.map((row) => Number(row.table_id))
    if (currentIds.some((id) => !requested.includes(id))) throw new AppError(409, 'MERGE_CANNOT_REMOVE_TABLES', 'Ghép bàn không được loại bỏ bàn đang dùng.')
    const additions = requested.filter((id) => !currentIds.includes(id))
    if (!additions.length) throw new AppError(409, 'TABLE_ASSIGNMENT_UNCHANGED', 'Nhóm bàn không thay đổi.')
    const capacityOverride = acknowledgeCapacity({
      partySize: Number(visit.guest_count),
      tables: tables.map((table) => ({ code: table.code, capacity: Number(table.capacity) })),
      confirmed: input.capacityOverrideConfirmed,
    })
    // 14/12/2026: như walk-in — booking phiên khác ở lại bàn ghép thêm. Một khách chỉ mang MỘT số phiên, nên
    // phiên được chọn phải trống trên mọi bàn (bàn đang ngồi và bàn thêm), không tính chỗ của chính khách này.
    const conflicts = await lockOccupancyConflicts(
      connection, actor, 'USAGE', requested, dateOnly(visit.business_date),
      allocations.map((row) => Number(row.id)),
    )
    const currentSession = seatedSessionOf(allocations)
    const sessionNo = pickSeatedSession(conflicts, currentSession)
    if (sessionNo === null) throw new AppError(409, 'TABLE_ALREADY_OCCUPIED', seatedSessionBusyMessage(conflicts))
    if (sessionNo !== currentSession) {
      await connection.execute(
        `UPDATE table_allocations SET session_no = ? WHERE venue_id = ? AND id IN (${allocations.map(() => '?').join(',')})`,
        [sessionNo, actor.venueId, ...allocations.map((row) => Number(row.id))],
      )
    }
    const groupIds = [...new Set(allocations.map((row) => row.group_id).filter((id): id is number => id !== null))]
    if (groupIds.length > 1) throw new AppError(409, 'GROUP_STATE_INCONSISTENT', 'Visit đang có nhiều group identity.')
    let group: { id: number; symbolNo: number }
    let growLayout: { version: number; tableIds: number[] } | null = null
    if (groupIds[0]) {
      const [rows] = await connection.execute<(RowDataPacket & { symbol_no: number })[]>(
        'SELECT symbol_no FROM table_groups WHERE venue_id = ? AND id = ? AND dissolved_at IS NULL FOR UPDATE',
        [actor.venueId, groupIds[0]],
      )
      if (!rows[0]) throw new AppError(409, 'GROUP_STATE_INCONSISTENT', 'Group của visit không còn hoạt động.')
      group = { id: groupIds[0], symbolNo: Number(rows[0].symbol_no) }
      // Sự cố 14/12/2026 — xem bước "thêm bàn vào cụm" ngay sau khi ghi chỗ ngồi bên dưới.
      const layout = await layoutGroupInfo(connection, actor, group.id)
      const outsideCluster = layout === null ? [] : additions.filter((tableId) => !layout.memberIds.includes(tableId))
      if (layout !== null && outsideCluster.length) growLayout = { version: layout.version, tableIds: outsideCluster }
    } else {
      group = await createTableGroup(connection, actor, { businessDate: dateOnly(visit.business_date) })
      await connection.execute(
        `UPDATE table_allocations SET group_id = ? WHERE venue_id = ? AND id IN (${allocations.map(() => '?').join(',')})`,
        [group.id, actor.venueId, ...allocations.map((row) => Number(row.id))],
      )
    }
    for (const tableId of additions) {
      await connection.execute(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, session_no, visit_id, group_id, starts_at, business_date,
           created_by_user_id)
         VALUES (?, ?, ?, 'USAGE', ?, ?, ?, UTC_TIMESTAMP(3), ?, ?)`,
        [actor.organizationId, actor.venueId, tableId, sessionNo, input.visitId, group.id, dateOnly(visit.business_date),
          actor.userId],
      )
    }
    // Sự cố 14/12/2026 (ghế bar 18): khách đang ngồi trên CỤM SƠ ĐỒ (vd. G17 = ghế 19+20) mà ghép thêm bàn thì
    // bàn thêm phải vào luôn danh sách bàn của cụm, như thao tác "Thêm bàn vào cụm". Trước đây chỉ chỗ ngồi mang
    // mã cụm nên sơ đồ lệch và web bỏ cả sơ đồ. Gọi SAU khi ghi chỗ ngồi: lúc đó mọi bàn của cụm cùng một khách
    // nên quy tắc "không ghép bàn trống với bàn có khách" vẫn qua. Dùng lại đúng hàm của cụm để giữ mọi quy tắc
    // khác (cùng khu, liền kề nếu quán có khai báo, không thuộc cụm khác); bàn sơ cua đã được bước chọn bàn của
    // Ghép bàn xử lý nên không hỏi lại. Lỗi ở đây hoàn tác cả lần ghép (cùng giao dịch).
    if (growLayout !== null) {
      await addLayoutGroupMembers(actor, {
        groupId: group.id,
        version: growLayout.version,
        tableIds: growLayout.tableIds,
        businessDate: dateOnly(visit.business_date),
        spareOverrideConfirmed: true,
      }, connection)
    }
    await connection.execute(
      `UPDATE visits SET version = version + 1, updated_at = UTC_TIMESTAMP(3)
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ?`,
      [actor.organizationId, actor.venueId, input.visitId, input.expectedVersion],
    )
    const changeSequence = await nextVenueChangeSequence(connection, actor)
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
         action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'VISIT_TABLES_MERGED', 'visit', ?, ?, ?, ?, 'MANUAL', ?)`,
      [actor.organizationId, actor.venueId, changeSequence, actor.userId, actor.membershipId,
        actor.authSessionId ?? null, input.visitId, input.expectedVersion, input.expectedVersion + 1,
        JSON.stringify([{ type: 'table_group', groupId: group.id, previousTableIds: currentIds, tableIds: requested,
          sessionNo, ...(sessionNo !== currentSession ? { previousSessionNo: currentSession } : {}),
          ...(capacityOverride ? { capacityOverride } : {}) }]),
        actor.authSessionId ? 1 : 0],
    )
    await connection.commit()
    return {
      visit: {
        id: input.visitId, businessDate: dateOnly(visit.business_date), version: input.expectedVersion + 1,
        previousTables: allocations.map((row) => ({ id: Number(row.table_id), code: row.table_code })),
        tables: tables.map((table) => ({ id: Number(table.id), code: table.code })),
      },
      group: { ...group, tableIds: requested },
    }
  } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
}
