import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import {
  DEFAULT_SHAREHOLDERS,
  referrerLabel,
  SHAREHOLDER_SOURCE_CODE,
  STAFF_SOURCE_CODE,
  type BookingReferrerView,
  type ReferrerKind,
  type StaffRole,
} from './referrer-model.js'

export interface ReferrerView {
  id: number
  kind: ReferrerKind
  displayName: string
  staffRole: StaffRole | null
  /** Nhãn in trên booking: "Mr Việt" hoặc "Bằng - PV". */
  label: string
  isActive: boolean
  /** Cổ đông là danh sách cố định: không thêm, sửa, ẩn được qua API. */
  isFixed: boolean
  version: number
}

interface ReferrerRow extends RowDataPacket {
  id: number
  kind: ReferrerKind
  display_name: string
  staff_role: StaffRole | null
  is_active: number
  version: number
}

function toView(row: ReferrerRow): ReferrerView {
  return {
    id: Number(row.id),
    kind: row.kind,
    displayName: row.display_name,
    staffRole: row.staff_role,
    label: referrerLabel(row.kind, row.display_name, row.staff_role),
    isActive: Number(row.is_active) !== 0,
    isFixed: row.kind === 'SHAREHOLDER',
    version: Number(row.version),
  }
}

const referrerColumns = 'id, kind, display_name, staff_role, is_active, version'

export async function listReferrers(
  actor: AuthenticatedActor,
  options: { includeInactive?: boolean } = {},
): Promise<ReferrerView[]> {
  const [rows] = await databasePool.execute<ReferrerRow[]>(
    `SELECT ${referrerColumns} FROM booking_referrers
     WHERE organization_id = ? AND venue_id = ? ${options.includeInactive ? '' : 'AND is_active = 1'}
     ORDER BY kind = 'STAFF', sort_order, display_name, id`,
    [actor.organizationId, actor.venueId],
  )
  return rows.map(toView)
}

async function findReferrerForUpdate(connection: PoolConnection, actor: AuthenticatedActor, id: number): Promise<ReferrerRow> {
  const [rows] = await connection.execute<ReferrerRow[]>(
    `SELECT ${referrerColumns} FROM booking_referrers
     WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, id],
  )
  const row = rows[0]
  if (!row) throw new AppError(404, 'REFERRER_NOT_FOUND', 'Không tìm thấy nhân viên.')
  return row
}

function duplicate(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ER_DUP_ENTRY'
}

async function logReferrerChange(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  action: 'BOOKING_REFERRER_CREATED' | 'BOOKING_REFERRER_UPDATED',
  id: number,
  versionBefore: number | null,
  versionAfter: number,
  change: Record<string, unknown>,
): Promise<void> {
  // Danh mục, không phải trạng thái sơ đồ: không cấp change_seq (giống các thao tác quản trị khác).
  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
       auth_session_id, action, entity_type, entity_id, entity_version_before, entity_version_after,
       changes, reason_code, is_undoable)
     VALUES (?, ?, NULL, 'USER', ?, ?, ?, ?, 'booking_referrer', ?, ?, ?, ?, 'MANUAL', 0)`,
    [
      actor.organizationId,
      actor.venueId,
      actor.userId,
      actor.membershipId,
      actor.authSessionId ?? null,
      action,
      id,
      versionBefore,
      versionAfter,
      JSON.stringify([{ type: 'booking_referrer', id, ...change }]),
    ],
  )
}

export async function createStaffReferrer(
  actor: AuthenticatedActor,
  input: { displayName: string; staffRole: StaffRole },
): Promise<ReferrerView> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [orderRows] = await connection.execute<(RowDataPacket & { next_order: number })[]>(
      `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM booking_referrers
       WHERE organization_id = ? AND venue_id = ? AND kind = 'STAFF'`,
      [actor.organizationId, actor.venueId],
    )
    let insertId: number
    try {
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO booking_referrers
          (organization_id, venue_id, kind, display_name, staff_role, sort_order, created_by_user_id)
         VALUES (?, ?, 'STAFF', ?, ?, ?, ?)`,
        [
          actor.organizationId,
          actor.venueId,
          input.displayName,
          input.staffRole,
          Number(orderRows[0]?.next_order ?? 0),
          actor.userId,
        ],
      )
      insertId = result.insertId
    } catch (error) {
      if (duplicate(error)) {
        throw new AppError(409, 'REFERRER_DUPLICATE', 'Quán đã có nhân viên trùng tên và vai này.')
      }
      throw error
    }
    await logReferrerChange(connection, actor, 'BOOKING_REFERRER_CREATED', insertId, null, 1, {
      after: { displayName: input.displayName, staffRole: input.staffRole, isActive: true },
    })
    const created = await findReferrerForUpdate(connection, actor, insertId)
    await connection.commit()
    return toView(created)
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

export interface UpdateReferrerInput {
  expectedVersion: number
  displayName?: string
  staffRole?: StaffRole
  isActive?: boolean
}

export async function updateStaffReferrer(
  actor: AuthenticatedActor,
  id: number,
  input: UpdateReferrerInput,
): Promise<ReferrerView> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const current = await findReferrerForUpdate(connection, actor, id)
    if (current.kind !== 'STAFF') {
      throw new AppError(409, 'REFERRER_FIXED', 'Danh sách cổ đông là cố định, không sửa được.')
    }
    if (Number(current.version) !== input.expectedVersion) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Nhân viên vừa được người khác sửa. Vui lòng tải lại.')
    }
    const next = {
      displayName: input.displayName ?? current.display_name,
      staffRole: input.staffRole ?? (current.staff_role as StaffRole),
      isActive: input.isActive ?? Number(current.is_active) !== 0,
    }
    const before = {
      displayName: current.display_name,
      staffRole: current.staff_role,
      isActive: Number(current.is_active) !== 0,
    }
    if (next.displayName === before.displayName && next.staffRole === before.staffRole && next.isActive === before.isActive) {
      throw new AppError(400, 'REFERRER_NOT_CHANGED', 'Không có thông tin nào thay đổi.')
    }
    try {
      await connection.execute(
        `UPDATE booking_referrers
         SET display_name = ?, staff_role = ?, is_active = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
         WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ?`,
        [next.displayName, next.staffRole, next.isActive, actor.organizationId, actor.venueId, id, input.expectedVersion],
      )
    } catch (error) {
      if (duplicate(error)) {
        throw new AppError(409, 'REFERRER_DUPLICATE', 'Quán đã có nhân viên trùng tên và vai này.')
      }
      throw error
    }
    await logReferrerChange(connection, actor, 'BOOKING_REFERRER_UPDATED', id, input.expectedVersion, input.expectedVersion + 1, {
      before,
      after: next,
    })
    const updated = await findReferrerForUpdate(connection, actor, id)
    await connection.commit()
    return toView(updated)
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/** Tag phụ đã kiểm cho một booking: ghi xuống `reservation_referrers` theo đúng thứ tự này. */
export type ResolvedBookingReferrers = BookingReferrerView[]

interface StoredReferrerRow extends RowDataPacket {
  referrer_id: number
  kind: ReferrerKind
  label: string
}

async function storedBookingReferrers(
  connection: PoolConnection,
  reservationId: number,
): Promise<BookingReferrerView[]> {
  const [rows] = await connection.execute<StoredReferrerRow[]>(
    `SELECT referrer_id, kind, label FROM reservation_referrers
     WHERE reservation_id = ? ORDER BY position, referrer_id`,
    [reservationId],
  )
  return rows.map((row) => ({ id: Number(row.referrer_id), kind: row.kind, label: row.label }))
}

/**
 * Kiểm `referrerIds` theo nguồn đặt bàn và trả danh sách tag phụ sẽ lưu.
 *
 * - Cổ đông: ít nhất một, chỉ cổ đông của quán này. Thiếu `referrerIds` khi SỬA mà nguồn vẫn là Cổ đông
 *   thì giữ tag đang lưu.
 * - Nhân sự: không bắt buộc, tối đa một nhân viên.
 * - Nguồn khác: luôn rỗng (đổi nguồn là gỡ tag phụ cũ).
 *
 * Người đã ẩn (nhân viên nghỉ) vẫn giữ được trên booking đang có họ, nhưng không chọn mới được.
 */
export async function resolveBookingReferrers(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: { sourceCode: string; referrerIds: number[] | undefined; reservationId?: number },
): Promise<ResolvedBookingReferrers> {
  const kind: ReferrerKind | null = input.sourceCode === SHAREHOLDER_SOURCE_CODE
    ? 'SHAREHOLDER'
    : input.sourceCode === STAFF_SOURCE_CODE
      ? 'STAFF'
      : null
  const stored = input.reservationId === undefined ? [] : await storedBookingReferrers(connection, input.reservationId)
  if (kind === null) {
    if (input.referrerIds?.length) {
      throw new AppError(400, 'REFERRERS_NOT_ALLOWED', 'Chỉ nguồn Cổ đông và Nhân sự mới có tag phụ.')
    }
    return []
  }
  let ids = input.referrerIds
  if (ids === undefined) {
    const sameKind = stored.filter((item) => item.kind === kind)
    if (sameKind.length === stored.length && sameKind.length > 0) ids = sameKind.map((item) => item.id)
    else ids = []
  }
  if (kind === 'SHAREHOLDER' && ids.length === 0) {
    throw new AppError(400, 'SHAREHOLDER_REQUIRED', 'Nguồn Cổ đông phải chọn ít nhất một cổ đông.')
  }
  if (kind === 'STAFF' && ids.length > 1) {
    throw new AppError(400, 'STAFF_REFERRER_SINGLE', 'Nguồn Nhân sự chỉ chọn một nhân viên.')
  }
  if (ids.length === 0) return []

  const [rows] = await connection.execute<ReferrerRow[]>(
    `SELECT ${referrerColumns} FROM booking_referrers
     WHERE organization_id = ? AND venue_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
    [actor.organizationId, actor.venueId, ...ids],
  )
  const byId = new Map(rows.map((row) => [Number(row.id), row]))
  const storedIds = new Set(stored.map((item) => item.id))
  return ids.map((id) => {
    const row = byId.get(id)
    if (!row || row.kind !== kind) {
      throw new AppError(
        400,
        'REFERRER_NOT_FOUND',
        kind === 'SHAREHOLDER' ? 'Cổ đông không hợp lệ.' : 'Nhân viên không hợp lệ.',
      )
    }
    if (Number(row.is_active) === 0 && !storedIds.has(id)) {
      throw new AppError(400, 'REFERRER_INACTIVE', 'Nhân viên này đã ẩn khỏi danh sách.')
    }
    // Giữ nguyên nhãn cũ của người đã có trên booking: nhãn là sự thật lúc đặt.
    const kept = stored.find((item) => item.id === id)
    return { id, kind, label: kept?.label ?? referrerLabel(row.kind, row.display_name, row.staff_role) }
  })
}

export function sameReferrers(left: readonly BookingReferrerView[], right: readonly BookingReferrerView[]): boolean {
  return left.length === right.length && left.every((item, index) => item.id === right[index]?.id)
}

export async function readBookingReferrers(
  connection: PoolConnection,
  reservationId: number,
): Promise<BookingReferrerView[]> {
  return storedBookingReferrers(connection, reservationId)
}

export async function writeBookingReferrers(
  connection: PoolConnection,
  reservationId: number,
  referrers: ResolvedBookingReferrers,
): Promise<void> {
  await connection.execute('DELETE FROM reservation_referrers WHERE reservation_id = ?', [reservationId])
  for (const [position, item] of referrers.entries()) {
    await connection.execute(
      `INSERT INTO reservation_referrers (reservation_id, referrer_id, kind, label, position)
       VALUES (?, ?, ?, ?, ?)`,
      [reservationId, item.id, item.kind, item.label, position],
    )
  }
}

/** Tag phụ của nhiều booking một lượt (sơ đồ bàn). */
export async function readReferrersForReservations(
  connection: PoolConnection | typeof databasePool,
  reservationIds: readonly number[],
): Promise<Map<number, BookingReferrerView[]>> {
  const result = new Map<number, BookingReferrerView[]>()
  const ids = [...new Set(reservationIds)]
  if (!ids.length) return result
  const [rows] = await connection.execute<(StoredReferrerRow & { reservation_id: number })[]>(
    `SELECT reservation_id, referrer_id, kind, label FROM reservation_referrers
     WHERE reservation_id IN (${ids.map(() => '?').join(',')})
     ORDER BY reservation_id, position, referrer_id`,
    ids,
  )
  for (const row of rows) {
    const key = Number(row.reservation_id)
    const list = result.get(key) ?? []
    list.push({ id: Number(row.referrer_id), kind: row.kind, label: row.label })
    result.set(key, list)
  }
  return result
}

/** Dựng quán mới: sáu cổ đông cố định, chỉ khi quán chưa có cổ đông nào. */
export async function ensureDefaultShareholders(
  connection: PoolConnection,
  organizationId: number,
  venueId: number,
): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { total: number })[]>(
    `SELECT COUNT(*) AS total FROM booking_referrers
     WHERE organization_id = ? AND venue_id = ? AND kind = 'SHAREHOLDER'`,
    [organizationId, venueId],
  )
  if (Number(rows[0]?.total ?? 0) > 0) return
  for (const [index, name] of DEFAULT_SHAREHOLDERS.entries()) {
    await connection.execute(
      `INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, sort_order)
       VALUES (?, ?, 'SHAREHOLDER', ?, ?)`,
      [organizationId, venueId, name, index],
    )
  }
}
