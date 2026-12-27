/**
 * Yêu cầu 27/12/2026 — "Sửa số khách" của bàn Đã đặt và Đang ngồi.
 *
 * Chỉ đổi số khách và quốc tịch: không đụng giờ hẹn, chỗ giữ, tiền hay bill đã xuất, nên dùng được cả khi booking vào từ
 * Bàn chờ (giờ giữ chỗ khác giờ hẹn) và khi bàn đã gọi món, đã có bill hoặc đã thanh toán. Lượt khách và booking của nó
 * đổi cùng một giao dịch vì báo cáo đọc số từ cả hai bảng.
 */
import type { PoolConnection } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { entryTransaction, lockEntry, recordEntryChange, type EntryKind } from './entry-lock.js'
import { guestMixAssignments, guestMixFromRow, guestMixValues, sameGuestMix, type GuestMix } from './guest-mix.js'
import { requireGuestMix } from './guest-rules.js'

export interface GuestCountInput {
  expectedVersion: number
  partySize: number
  guestMix: GuestMix | null
  /** Quán bật nhóm khách: phải đủ quốc tịch. */
  requireGuestDetails?: boolean
}

export interface GuestCountResult {
  id: number
  version: number
  partySize: number
  guestMix: GuestMix | null
}

export async function updateEntryGuests(
  actor: AuthenticatedActor, kind: EntryKind, id: number, input: GuestCountInput, transaction?: PoolConnection,
): Promise<GuestCountResult> {
  return entryTransaction(transaction, async (connection) => {
    const { reservation, visit } = await lockEntry(connection, actor, kind, id, input.expectedVersion)
    if (kind === 'visit' && visit!.ended_at !== null) {
      throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Bàn này đã trả nên không sửa số khách được nữa.')
    }
    if (kind === 'reservation' && reservation!.status !== 'BOOKED') {
      throw new AppError(409, 'BOOKING_NOT_EDITABLE', 'Booking không còn ở trạng thái Đã đặt. Vui lòng tải lại.')
    }
    const row = visit ?? reservation!
    const before = { partySize: Number(visit ? visit.guest_count : reservation!.party_size), guestMix: guestMixFromRow(row) }
    if (input.requireGuestDetails) requireGuestMix(input.guestMix, before.guestMix)
    const after = { partySize: input.partySize, guestMix: input.guestMix }
    if (before.partySize === after.partySize && sameGuestMix(before.guestMix, after.guestMix)) {
      return { id, version: input.expectedVersion, ...after }
    }
    const values = [after.partySize, ...guestMixValues(after.guestMix)]
    if (visit) {
      await connection.execute(
        `UPDATE visits SET guest_count = ?, ${guestMixAssignments}, version = version + 1, updated_at = UTC_TIMESTAMP(3)
         WHERE id = ?`, [...values, visit.id])
    }
    if (reservation) {
      await connection.execute(
        `UPDATE reservations SET party_size = ?, ${guestMixAssignments}, updated_by_user_id = ?, version = version + 1,
           updated_at = UTC_TIMESTAMP(3) WHERE id = ?`, [...values, actor.userId, reservation.id])
    }
    await recordEntryChange(connection, actor, {
      action: kind === 'visit' ? 'VISIT_GUESTS_UPDATED' : 'RESERVATION_GUESTS_UPDATED', kind, id, versionBefore: input.expectedVersion,
      changes: [{
        type: 'guest_count', visitId: visit && Number(visit.id), reservationId: reservation && Number(reservation.id), before, after,
      }],
    })
    return { id, version: input.expectedVersion + 1, ...after }
  })
}
