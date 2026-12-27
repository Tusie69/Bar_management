/**
 * Yêu cầu 27/12/2026 — "Gắn khách" cho booking Đã đặt và lượt khách (đang ngồi hoặc đã đóng), và danh sách "Chưa gắn khách".
 *
 * Khác `assignAnonymousVisit` của Quản trị: dùng được cho cả Lễ tân, cho cả lượt đã gắn nhầm, và đổi booking, lượt khách,
 * mục chờ cùng một giao dịch.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { normalizeSearchText } from '../../lib/search-text.js'
import { redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import { guestTypeFrom } from '../bookings/booking-metadata.js'
import { phoneKeyRing } from '../bookings/booking.repository.js'
import { protectPhoneNumber } from '../bookings/phone-security.js'
import {
  customerClassification, enteredGuestName, findPhoneOwner, lockCustomer, markCustomerShareholder, resolveCustomer,
  type CustomerRow, type ResolvedCustomer,
} from './customer-identity.js'
import { entryTransaction, lockEntry, recordEntryChange, type EntryKind } from './entry-lock.js'
import { guestMixFromRow, guestMixSelect, type GuestMix, type GuestMixRow } from './guest-mix.js'

export type CustomerChoice =
  | { kind: 'existing'; customerId: number }
  | { kind: 'phone'; phoneNumber: string; name: string | null }
  /** Bỏ gắn: lượt về "Chưa gắn khách". */
  | { kind: 'none' }

export interface LinkCustomerInput {
  expectedVersion: number
  choice: CustomerChoice
  /** Lễ tân đã xác nhận đổi sang khách khác. Chưa có thì trả 409 kèm mã hồ sơ sẽ đổi sang. */
  confirmTransfer: boolean
}

export interface LinkCustomerResult {
  id: number
  version: number
  customer: { id: number; name: string | null; phoneLast3: string | null } | null
}

async function customerSummary(connection: PoolConnection, id: number) {
  const [rows] = await connection.execute<(RowDataPacket & { display_name: string | null; phone_last3: string | null; phone_hmac: Buffer | null })[]>(
    'SELECT display_name, phone_last3, phone_hmac FROM customers WHERE id = ?', [id])
  const row = rows[0]!
  return { id, name: redactPhoneNumbersInNote(row.display_name), phoneLast3: row.phone_last3, phoneHmac: row.phone_hmac }
}

/** Khách mà lựa chọn này trỏ tới. `current` là hồ sơ đang gắn, `null` khi chưa gắn. */
async function chosenCustomer(
  connection: PoolConnection, actor: AuthenticatedActor, input: LinkCustomerInput, current: CustomerRow | null, typedName: string | null,
): Promise<ResolvedCustomer | null> {
  const { choice, confirmTransfer } = input
  if (choice.kind === 'none') return null
  let customer: ResolvedCustomer | null
  if (choice.kind === 'existing') {
    customer = await resolveCustomer(connection, actor, { customerId: choice.customerId, name: typedName })
  } else {
    const phone = protectPhoneNumber(choice.phoneNumber, phoneKeyRing())
    const name = enteredGuestName(choice.name) ?? typedName
    // Đang gắn hồ sơ chỉ có tên mà số chưa của ai: đây là số của chính khách đó. Đã báo gắn nhầm thì không thêm.
    const isOwnNumber = current !== null && current.status === 'ACTIVE' && current.phone_hmac === null && !confirmTransfer
      && await findPhoneOwner(connection, actor, phone) === null
    customer = await resolveCustomer(connection, actor, { customerId: isOwnNumber ? Number(current.id) : null, name, phone })
  }
  if (current && customer && customer.id !== Number(current.id) && !confirmTransfer) {
    // `details` không được mang dữ liệu khách: chỉ mã hồ sơ, máy Lễ tân tự tra tên qua ô gợi ý.
    throw new AppError(409, 'CUSTOMER_TRANSFER_CONFIRM_REQUIRED',
      'Lượt này đang gắn với một khách khác. Hãy xác nhận trước khi chuyển.', { customerId: customer.id })
  }
  return customer
}

export async function linkEntryCustomer(
  actor: AuthenticatedActor, kind: EntryKind, id: number, input: LinkCustomerInput, transaction?: PoolConnection,
): Promise<LinkCustomerResult> {
  return entryTransaction(transaction, async (connection) => {
    const { reservation, visit, waitlist } = await lockEntry(connection, actor, kind, id, input.expectedVersion)
    if (visit?.end_reason === 'ENTRY_ERROR') throw new AppError(409, 'ENTRY_NOT_LINKABLE', 'Lượt này đã khai là nhập nhầm nên không gắn khách.')
    if (!visit && reservation!.status !== 'BOOKED') {
      throw new AppError(409, 'BOOKING_NOT_EDITABLE', 'Booking không còn ở trạng thái Đã đặt. Vui lòng tải lại.')
    }
    const currentId = visit?.customer_id ?? reservation?.customer_id ?? null
    const current = currentId === null ? null : await lockCustomer(connection, actor, Number(currentId))
    const typedName = enteredGuestName(visit?.contact_name) ?? enteredGuestName(reservation?.contact_name)
    const customer = await chosenCustomer(connection, actor, input, current, typedName)
    const customerId = customer?.id ?? null
    const summary = customerId === null ? null : await customerSummary(connection, customerId)
    const view = summary && { id: summary.id, name: summary.name, phoneLast3: summary.phoneLast3 }

    const changes = (row: { customer_id: number | null } | null) => row !== null && Number(row.customer_id ?? 0) !== Number(customerId ?? 0)
    if (!changes(visit) && !changes(reservation) && !customer?.phoneAdded) return { id, version: input.expectedVersion, customer: view }

    // Tên đã nhập trên lượt được giữ. Chưa có thì đọc từ hồ sơ; bỏ gắn thì chép tên hồ sơ xuống để lượt không mất tên.
    const contactName = (stored: string | null, fallback: string): string | null => enteredGuestName(stored)
      ?? (summary?.name ? null : customerId === null ? current?.display_name ?? stored ?? fallback : stored)
    if (visit) {
      await connection.execute(
        'UPDATE visits SET customer_id = ?, contact_name = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?',
        [customerId, contactName(visit.contact_name, 'Khách Walk-in'), visit.id])
    }
    for (const entry of waitlist) {
      await connection.execute(
        'UPDATE waitlist_entries SET customer_id = ?, contact_name = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?',
        [customerId, contactName(entry.contact_name, 'Khách chờ'), entry.id])
    }
    let classification = reservation?.customer_classification ?? 'UNCLASSIFIED'
    if (reservation) {
      if (customerId !== null && classification === 'UNCLASSIFIED') {
        classification = await customerClassification(connection, actor, customerId, visit?.started_at ?? null)
      }
      const name = contactName(reservation.contact_name, 'Khách')
      // Số chép trên booking phải là số của khách đang gắn; khác thì bỏ, booking đọc số từ hồ sơ.
      const keepsPhone = reservation.phone_hmac !== null && summary?.phoneHmac?.equals(reservation.phone_hmac)
      await connection.execute(
        `UPDATE reservations SET customer_id = ?, contact_name = ?, contact_name_search = ?, customer_classification = ?, guest_type = ?,
           ${keepsPhone ? '' : 'phone_ciphertext = NULL, phone_key_id = NULL, phone_hmac = NULL, phone_hmac_key_id = NULL, phone_last3 = NULL,'}
           updated_by_user_id = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
        [customerId, name, name && normalizeSearchText(name), classification, guestTypeFrom(classification), actor.userId, reservation.id])
      // Booking 💎 chỉ có tên: tới lúc biết là ai mới bật nhãn cổ đông của hồ sơ.
      await markCustomerShareholder(connection, actor, customerId, Boolean(reservation.is_shareholder))
    }
    await recordEntryChange(connection, actor, {
      action: kind === 'visit' ? 'VISIT_CUSTOMER_LINKED' : 'RESERVATION_CUSTOMER_LINKED', kind, id, versionBefore: input.expectedVersion,
      changes: [
        // Chỉ mã hồ sơ: xóa hẳn lượt nhập nhầm đọc dòng này như với sửa booking (`traceCustomers`).
        {
          type: 'booking_customer', customerId, created: customer?.created ?? false, renamed: customer?.renamed ?? false,
          replacedCustomerId: currentId !== null && Number(currentId) !== customerId ? Number(currentId) : null,
        },
        {
          type: 'customer_link', visitId: visit && Number(visit.id), reservationId: reservation && Number(reservation.id),
          phoneAdded: customer?.phoneAdded ?? false, ...(reservation ? { classification } : {}),
        },
      ],
    })
    return { id, version: input.expectedVersion + 1, customer: view }
  })
}

export interface UnlinkedEntryView {
  kind: EntryKind
  id: number
  version: number
  /** Tên đã nhập; `null` khi lượt không có tên. */
  guestName: string | null
  partySize: number
  guestMix: GuestMix | null
  businessDate: string
  /** Giờ hẹn của booking, giờ vào của lượt khách. */
  at: string
  status: 'BOOKED' | 'SEATED' | 'CLOSED'
  tableCodes: string[]
}

interface UnlinkedRow extends RowDataPacket, GuestMixRow {
  kind: EntryKind
  id: number
  version: number
  contact_name: string | null
  party_size: number
  business_date: Date | string
  occurred_at: Date
  status: UnlinkedEntryView['status']
  table_codes: string | null
}

const UNLINKED_LIMIT = 300

/**
 * Lượt khách và booking chưa gắn hồ sơ. Theo ngày kinh doanh, theo tên (không dấu), hoặc cả hai. Lượt có tên đứng trước:
 * đó là những lượt còn hỏi ra được là ai.
 */
export async function listUnlinkedEntries(
  actor: AuthenticatedActor, filter: { date: string | null; name: string | null },
): Promise<UnlinkedEntryView[]> {
  const pattern = filter.name === null ? null : `%${normalizeSearchText(filter.name)}%`
  const where = (alias: string, nameSql: string) => ({
    sql: `${filter.date === null ? '' : ` AND ${alias}.business_date = ?`}${pattern === null ? '' : ` AND ${nameSql} LIKE ?`}`,
    values: [...(filter.date === null ? [] : [filter.date]), ...(pattern === null ? [] : [pattern])],
  })
  // `visits` không có cột tên không dấu. Bảng mã 0900_ai_ci bỏ qua dấu và hoa thường, chỉ còn chữ đ.
  const visitName = "REPLACE(REPLACE(v.contact_name, 'đ', 'd'), 'Đ', 'd') COLLATE utf8mb4_0900_ai_ci"
  const visits = where('v', visitName)
  const bookings = where('r', 'r.contact_name_search')
  const [rows] = await databasePool.execute<UnlinkedRow[]>(
    `SELECT 'visit' AS kind, v.id, v.version, v.contact_name, v.guest_count AS party_size, ${guestMixSelect((column) => `v.${column}`)},
       v.business_date, v.started_at AS occurred_at, IF(v.ended_at IS NULL, 'SEATED', 'CLOSED') AS status,
       (SELECT GROUP_CONCAT(DISTINCT IF(t.kind = 'SOCIAL', 'Social', t.code) ORDER BY t.id) FROM table_allocations AS a
         JOIN dining_tables AS t ON t.venue_id = a.venue_id AND t.id = a.table_id
         WHERE a.venue_id = v.venue_id AND a.visit_id = v.id AND a.kind = 'USAGE'
           AND (v.ended_at IS NOT NULL OR a.released_at IS NULL)) AS table_codes
     FROM visits AS v
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.customer_id IS NULL
       AND (v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR')${visits.sql}
     UNION ALL
     SELECT 'reservation', r.id, r.version, r.contact_name, r.party_size, ${guestMixSelect((column) => `r.${column}`)},
       r.business_date, r.expected_at, 'BOOKED',
       (SELECT GROUP_CONCAT(DISTINCT t.code ORDER BY t.id) FROM table_holds AS h
         JOIN table_allocations AS a ON a.venue_id = h.venue_id AND a.hold_id = h.id AND a.released_at IS NULL
         JOIN dining_tables AS t ON t.venue_id = a.venue_id AND t.id = a.table_id
         WHERE h.venue_id = r.venue_id AND h.reservation_id = r.id AND h.status = 'ACTIVE')
     FROM reservations AS r
     WHERE r.organization_id = ? AND r.venue_id = ? AND r.customer_id IS NULL AND r.status = 'BOOKED'${bookings.sql}
     ORDER BY occurred_at DESC, id DESC LIMIT ${UNLINKED_LIMIT}`,
    [actor.organizationId, actor.venueId, ...visits.values, actor.organizationId, actor.venueId, ...bookings.values],
  )
  const entries = rows.map((row): UnlinkedEntryView => ({
    kind: row.kind,
    id: Number(row.id),
    version: Number(row.version),
    guestName: redactPhoneNumbersInNote(enteredGuestName(row.contact_name)),
    partySize: Number(row.party_size),
    guestMix: guestMixFromRow(row),
    businessDate: row.business_date instanceof Date ? row.business_date.toISOString().slice(0, 10) : String(row.business_date).slice(0, 10),
    at: row.occurred_at.toISOString(),
    status: row.status,
    tableCodes: row.table_codes ? row.table_codes.split(',') : [],
  }))
  return [...entries.filter((entry) => entry.guestName !== null), ...entries.filter((entry) => entry.guestName === null)]
}
