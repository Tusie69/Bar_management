/**
 * Khoá một lượt cùng các dòng liên kết của nó cho hai thao tác sửa cả booking lẫn lượt khách một lúc: sửa số khách
 * (`visit-guests.repository.ts`) và gắn khách (`customer-link.repository.ts`).
 *
 * Thứ tự khoá theo xóa hẳn lượt nhập nhầm: booking → lượt khách → mục chờ → hồ sơ khách → venues.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import type { BookingClassification } from '../bookings/booking-metadata.js'
import type { GuestMixRow } from './guest-mix.js'

export type EntryKind = 'visit' | 'reservation'

export interface EntryReservation extends RowDataPacket, GuestMixRow {
  id: number
  version: number
  status: string
  visit_id: number | null
  customer_id: number | null
  contact_name: string | null
  phone_hmac: Buffer | null
  party_size: number
  customer_classification: BookingClassification | null
  is_shareholder: number
}

export interface EntryVisit extends RowDataPacket, GuestMixRow {
  id: number
  version: number
  customer_id: number | null
  contact_name: string | null
  guest_count: number
  started_at: Date
  ended_at: Date | null
  end_reason: string | null
}

export interface EntryWaitlist extends RowDataPacket {
  id: number
  customer_id: number | null
  contact_name: string | null
}

export interface LockedEntry {
  reservation: EntryReservation | null
  visit: EntryVisit | null
  /** Mục chờ đã thành lượt khách này. Mục chờ đã thành booking đọc tên và khách từ booking nên không có ở đây. */
  waitlist: EntryWaitlist[]
}

const conflict = () => new AppError(409, 'VERSION_CONFLICT', 'Lượt này vừa được thay đổi trên máy khác. Vui lòng tải lại.')

export async function lockEntry(
  connection: PoolConnection, actor: AuthenticatedActor, kind: EntryKind, id: number, expectedVersion: number,
): Promise<LockedEntry> {
  const scope = [actor.organizationId, actor.venueId]
  // Đọc mã liên kết ngoài transaction, để ảnh chụp dữ liệu chỉ bắt đầu sau khi đã khoá xong.
  const [links] = await committedReadPool.execute<(RowDataPacket & { id: number; visit_id: number | null })[]>(
    `SELECT id, visit_id FROM reservations WHERE organization_id = ? AND venue_id = ? AND ${kind === 'visit' ? 'visit_id' : 'id'} = ?
     ORDER BY created_at, id LIMIT 1`,
    [...scope, id],
  )
  const link = links[0]
  if (kind === 'reservation' && !link) throw new AppError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đặt bàn.')
  const visitId = kind === 'visit' ? id : link?.visit_id ?? null

  const [reservations] = link
    ? await connection.execute<EntryReservation[]>(
      'SELECT * FROM reservations WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE', [...scope, link.id])
    : [[] as EntryReservation[]]
  const [visits] = visitId === null
    ? [[] as EntryVisit[]]
    : await connection.execute<EntryVisit[]>(
      'SELECT * FROM visits WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE', [...scope, visitId])
  const reservation = reservations[0] ?? null
  const visit = visits[0] ?? null
  if (kind === 'visit' && !visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt khách.')
  const target = kind === 'visit' ? visit : reservation
  if (!target || Number(target.version) !== expectedVersion) throw conflict()
  // Booking vừa được check-in hoặc hủy check-in giữa lúc đọc mã và lúc khoá.
  if (link && (!reservation || Number(reservation.visit_id ?? 0) !== Number(visitId ?? 0))) throw conflict()

  const [waitlist] = visitId === null
    ? [[] as EntryWaitlist[]]
    : await connection.execute<EntryWaitlist[]>(
      `SELECT id, customer_id, contact_name FROM waitlist_entries
       WHERE organization_id = ? AND venue_id = ? AND visit_id = ? AND kind = 'WALK_IN' ORDER BY id FOR UPDATE`,
      [...scope, visitId])
  return { reservation, visit, waitlist }
}

/** Tăng `venues.change_seq` để mọi máy tải lại, và ghi một dòng nhật ký không hoàn tác được. */
export async function recordEntryChange(
  connection: PoolConnection, actor: AuthenticatedActor,
  entry: { action: string; kind: EntryKind; id: number; versionBefore: number; changes: unknown[] },
): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { change_seq: string })[]>(
    'SELECT change_seq FROM venues WHERE organization_id = ? AND id = ? FOR UPDATE', [actor.organizationId, actor.venueId])
  if (!rows[0]) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  const changeSeq = (BigInt(rows[0].change_seq) + 1n).toString()
  await connection.execute(
    `UPDATE venues SET change_seq = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND id = ?`,
    [changeSeq, actor.organizationId, actor.venueId],
  )
  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
       action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
     VALUES (?, ?, ?, 'USER', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL', 0)`,
    [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId, actor.authSessionId ?? null,
      entry.action, entry.kind, entry.id, entry.versionBefore, entry.versionBefore + 1, JSON.stringify(entry.changes)],
  )
}

/** Chạy trong transaction của Idempotency-Key nếu có. Hai lệnh kẹt khoá nhau thì báo tải lại, không ra lỗi 500. */
export async function entryTransaction<T>(
  existing: PoolConnection | undefined, run: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  const connection = existing ?? await databasePool.getConnection()
  try {
    if (!existing) await connection.beginTransaction()
    const result = await run(connection)
    if (!existing) await connection.commit()
    return result
  } catch (error) {
    if (!existing) await connection.rollback()
    const code = (error as { code?: unknown }).code
    if (code === 'ER_LOCK_DEADLOCK' || code === 'ER_LOCK_WAIT_TIMEOUT') throw conflict()
    throw error
  } finally {
    if (!existing) connection.release()
  }
}
