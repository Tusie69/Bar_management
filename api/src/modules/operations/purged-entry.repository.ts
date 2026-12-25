/**
 * Q42 (25/12/2026) — Nhật ký hiện lại booking và lượt khách đã xóa hẳn (`purged_entries`, `purged_entry_rows`, migration 0084).
 *
 * Đây là nơi DUY NHẤT trong API đọc hai bảng đó (test `entry-purge.mysql.test.ts` giữ điều này). Sơ đồ, danh sách, báo cáo,
 * text Zalo và tra cứu khách vẫn không biết gì về lượt đã xóa. Chỉ người có `audit.read` của đúng quán đọc được.
 *
 * SĐT chỉ ra ba số cuối. Xem đủ số là một thao tác riêng, cần quyền mở số và để lại một dòng nhật ký.
 */
import type { RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { phoneKeyRing } from '../bookings/booking.repository.js'
import { revealPhoneNumber } from '../bookings/phone-security.js'
import { socialLabel } from '../tables/social-table.js'
import { CUSTOMER_PHONE_REVEAL_REASONS } from '../visits/customer-directory.repository.js'
import { AUDIT_ACTIONS } from './audit-actions.js'
import { getAuditConfig } from './audit.repository.js'

export interface PurgedPhoneAccess {
  at: string
  actor: string
  actionLabel: string
  /** Mở số sau khi booking đã bị xóa hẳn, từ chính màn Nhật ký. */
  afterPurge: boolean
}

export interface PurgedEntry {
  id: number
  kind: 'BOOKING' | 'WALK_IN' | 'SOCIAL'
  reservationId: number | null
  visitId: number | null
  purgedAt: string
  purgedBy: string
  businessDate: string
  tableCodes: string[]
  guestName: string | null
  phoneLast3: string | null
  partySize: number | null
  expectedAt: string | null
  sessionNo: number | null
  status: string | null
  source: string | null
  note: string | null
  createdAt: string | null
  createdBy: string | null
  arrivedAt: string | null
  phoneAccess: PurgedPhoneAccess[]
}

export interface PurgedEntryPage {
  entries: PurgedEntry[]
  nextCursor: number | null
}

interface HeaderRow extends RowDataPacket {
  id: number
  reservation_id: number | null
  visit_id: number | null
  business_date: string
  table_codes: unknown
  purged_by: string | null
  purged_at: Date
}

type Saved = Record<string, unknown>

/** Mọi hành động làm lộ số đầy đủ: mở số, bấm gọi, và xuất text có số. */
const PHONE_ACCESS_LABELS: Readonly<Record<string, string>> = {
  CUSTOMER_PHONE_REVEAL: AUDIT_ACTIONS.CUSTOMER_PHONE_REVEAL!.label,
  BOOKING_CALL_INITIATED: AUDIT_ACTIONS.BOOKING_CALL_INITIATED!.label,
  CONTACT_CALL_INITIATED: AUDIT_ACTIONS.BOOKING_CALL_INITIATED!.label,
  CUSTOMER_PHONE_EXPORT: 'Xuất text có SĐT',
}

const REMOVED_ACCOUNT = 'Tài khoản đã xoá'
const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
const number = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value))
/** Giờ trong JSON của MySQL là giờ UTC không kèm múi giờ. */
const instant = (value: unknown): string | null =>
  typeof value === 'string' ? new Date(`${value.slice(0, 23).replace(' ', 'T')}Z`).toISOString() : null
const marks = (values: readonly unknown[]): string => values.map(() => '?').join(', ')

interface Archived {
  reservation: Saved | undefined
  visit: Saved | undefined
  customer: Saved | undefined
  log: Saved[]
}

async function loadArchived(headers: readonly HeaderRow[]): Promise<Map<number, Archived>> {
  const byPurge = new Map<number, Archived>()
  if (!headers.length) return byPurge
  const [rows] = await databasePool.execute<(RowDataPacket & {
    purge_id: number; source_table: string; source_id: number | null; row_data: unknown
  })[]>(
    `SELECT purge_id, source_table, source_id, row_data FROM purged_entry_rows
      WHERE purge_id IN (${marks(headers)})
        AND (source_table IN ('reservations', 'visits', 'customers')
          OR (source_table = 'operation_log' AND row_data->>'$.action' IN (${marks(Object.keys(PHONE_ACCESS_LABELS))})))
      ORDER BY id`,
    [...headers.map((header) => header.id), ...Object.keys(PHONE_ACCESS_LABELS)],
  )
  for (const header of headers) {
    const own = rows.filter((row) => Number(row.purge_id) === Number(header.id))
    const find = (table: string, id: number | null) =>
      id === null ? undefined : own.find((row) => row.source_table === table && Number(row.source_id) === id)
    const saved = (row: { row_data: unknown } | undefined) => (row ? json(row.row_data) as Saved : undefined)
    const reservation = saved(find('reservations', number(header.reservation_id)))
    const visit = saved(find('visits', number(header.visit_id)))
    byPurge.set(Number(header.id), {
      reservation,
      visit,
      customer: saved(find('customers', number(reservation?.customer_id ?? visit?.customer_id))),
      log: own.filter((row) => row.source_table === 'operation_log').map((row) => json(row.row_data) as Saved),
    })
  }
  return byPurge
}

const HEADER_SQL = `SELECT p.id, p.reservation_id, p.visit_id, DATE_FORMAT(p.business_date, '%Y-%m-%d') AS business_date,
    p.table_codes, u.display_name AS purged_by, p.purged_at
  FROM purged_entries p LEFT JOIN users u ON u.id = p.purged_by_user_id
  WHERE p.organization_id = ? AND p.venue_id = ?`

export async function listPurgedEntries(
  actor: AuthenticatedActor, query: { from?: string; to?: string; limit: number; beforeId?: number },
): Promise<PurgedEntryPage> {
  const { retentionDays } = await getAuditConfig(actor)
  const limit = Math.min(query.limit, 100)
  const values: (string | number)[] = [actor.organizationId, actor.venueId, retentionDays]
  let sql = `${HEADER_SQL} AND p.purged_at >= UTC_TIMESTAMP(3) - INTERVAL ? DAY`
  // Cùng cách hiểu hai ô ngày với bảng nhật ký ngay trên cùng trang.
  if (query.from) { sql += ' AND p.purged_at >= ?'; values.push(`${query.from} 00:00:00`) }
  if (query.to) { sql += ' AND p.purged_at < ? + INTERVAL 1 DAY'; values.push(`${query.to} 00:00:00`) }
  if (query.beforeId !== undefined) { sql += ' AND p.id < ?'; values.push(query.beforeId) }
  const [found] = await databasePool.execute<HeaderRow[]>(`${sql} ORDER BY p.id DESC LIMIT ?`, [...values, limit + 1])
  const headers = found.slice(0, limit)
  const archived = await loadArchived(headers)
  const all = [...archived.values()]

  // Hồ sơ khách quen không bị gỡ theo, nên tên và ba số cuối đọc ở bảng khách đang dùng.
  const customerIds = all.flatMap(({ reservation, visit, customer }) => {
    const id = number(reservation?.customer_id ?? visit?.customer_id)
    return id === null || customer ? [] : [id]
  })
  const customers = new Map<number, { name: string | null; last3: string | null }>()
  if (customerIds.length) {
    const [rows] = await databasePool.execute<(RowDataPacket & { id: number; display_name: string | null; phone_last3: string | null })[]>(
      `SELECT id, display_name, phone_last3 FROM customers WHERE organization_id = ? AND id IN (${marks(customerIds)})`,
      [actor.organizationId, ...customerIds],
    )
    for (const row of rows) customers.set(Number(row.id), { name: row.display_name, last3: row.phone_last3 })
  }

  const [later] = headers.length
    ? await databasePool.execute<(RowDataPacket & { entity_id: number; action: string; actor_user_id: number | null; occurred_at: Date })[]>(
      `SELECT entity_id, action, actor_user_id, occurred_at FROM operation_log
        WHERE organization_id = ? AND venue_id = ? AND entity_type = 'purged_entry' AND entity_id IN (${marks(headers)}) ORDER BY id`,
      [actor.organizationId, actor.venueId, ...headers.map((header) => header.id)],
    )
    : [[]]

  const userIds = [...new Set([
    ...all.flatMap(({ reservation, visit, log }) =>
      [number(reservation?.created_by_user_id ?? visit?.created_by_user_id), ...log.map((row) => number(row.actor_user_id))]),
    ...later.map((row) => number(row.actor_user_id)),
  ].filter((id): id is number => id !== null))]
  const users = new Map<number, string>()
  if (userIds.length) {
    const [rows] = await databasePool.execute<(RowDataPacket & { id: number; display_name: string })[]>(
      `SELECT id, display_name FROM users WHERE id IN (${marks(userIds)})`, userIds)
    for (const row of rows) users.set(Number(row.id), row.display_name)
  }
  const userName = (id: number | null) => (id === null ? 'Hệ thống' : users.get(id) ?? REMOVED_ACCOUNT)

  const sourceIds = [...new Set(all.flatMap(({ reservation }) => (reservation ? [Number(reservation.source_id)] : [])))]
  const sources = new Map<number, string>()
  if (sourceIds.length) {
    const [rows] = await databasePool.execute<(RowDataPacket & { id: number; name: string })[]>(
      `SELECT id, name FROM booking_sources WHERE organization_id = ? AND id IN (${marks(sourceIds)})`,
      [actor.organizationId, ...sourceIds])
    for (const row of rows) sources.set(Number(row.id), row.name)
  }

  const entries = headers.map((header): PurgedEntry => {
    const { reservation, visit, customer, log } = archived.get(Number(header.id))!
    const live = customers.get(number(reservation?.customer_id ?? visit?.customer_id) ?? 0)
    const socialNo = reservation ? null : number(visit?.social_no)
    const main = reservation ?? visit
    const name = text(reservation?.contact_name) ?? text(visit?.contact_name) ?? text(customer?.display_name) ?? live?.name ?? null
    return {
      id: Number(header.id),
      kind: reservation ? 'BOOKING' : socialNo === null ? 'WALK_IN' : 'SOCIAL',
      reservationId: number(header.reservation_id),
      visitId: number(header.visit_id),
      purgedAt: new Date(header.purged_at).toISOString(),
      purgedBy: header.purged_by ?? REMOVED_ACCOUNT,
      businessDate: header.business_date,
      tableCodes: json(header.table_codes) as string[],
      guestName: socialNo === null ? name : socialLabel(name, socialNo),
      phoneLast3: text(reservation?.phone_last3) ?? text(customer?.phone_last3) ?? live?.last3 ?? null,
      partySize: number(reservation?.party_size ?? visit?.guest_count),
      expectedAt: instant(reservation?.expected_at),
      sessionNo: number(reservation?.session_no),
      status: text(reservation?.status),
      source: reservation ? sources.get(Number(reservation.source_id)) ?? null : null,
      note: text(main?.note),
      createdAt: instant(main?.created_at),
      createdBy: main ? userName(number(main.created_by_user_id)) : null,
      arrivedAt: instant(visit?.started_at),
      phoneAccess: [
        ...log.map((row) => ({
          at: instant(row.occurred_at)!,
          actor: userName(number(row.actor_user_id)),
          actionLabel: PHONE_ACCESS_LABELS[String(row.action)] ?? String(row.action),
          afterPurge: false,
        })),
        ...later.filter((row) => Number(row.entity_id) === Number(header.id)).map((row) => ({
          at: new Date(row.occurred_at).toISOString(),
          actor: userName(number(row.actor_user_id)),
          actionLabel: PHONE_ACCESS_LABELS[row.action] ?? row.action,
          afterPurge: true,
        })),
      ].sort((a, b) => a.at.localeCompare(b.at)),
    }
  })
  return { entries, nextCursor: found.length > limit ? entries.at(-1)!.id : null }
}

/** Số đầy đủ của một booking đã xóa hẳn. Quyền và hạn mức số lần do route kiểm. */
export async function revealPurgedPhone(actor: AuthenticatedActor, id: number, reason: string): Promise<string> {
  if (!CUSTOMER_PHONE_REVEAL_REASONS.has(reason)) {
    throw new AppError(422, 'INVALID_REVEAL_REASON', 'Lý do xem số điện thoại không hợp lệ.')
  }
  const { retentionDays } = await getAuditConfig(actor)
  const [headers] = await databasePool.execute<HeaderRow[]>(
    `${HEADER_SQL} AND p.purged_at >= UTC_TIMESTAMP(3) - INTERVAL ? DAY AND p.id = ?`,
    [actor.organizationId, actor.venueId, retentionDays, id])
  if (!headers[0]) throw new AppError(404, 'PURGED_ENTRY_NOT_FOUND', 'Không tìm thấy booking đã xóa hẳn này ở quán.')
  const { reservation, visit, customer } = (await loadArchived(headers)).get(Number(headers[0].id))!
  const saved = [reservation, customer].find((row) => text(row?.phone_ciphertext) !== null)
  let phone: { ciphertext: Buffer; keyId: number } | null = saved
    ? { ciphertext: Buffer.from(String(saved.phone_ciphertext), 'hex'), keyId: Number(saved.phone_key_id) }
    : null
  const customerId = number(reservation?.customer_id ?? visit?.customer_id)
  if (!phone && customerId !== null) {
    const [rows] = await databasePool.execute<(RowDataPacket & { phone_ciphertext: Buffer | null; phone_key_id: number | null })[]>(
      'SELECT phone_ciphertext, phone_key_id FROM customers WHERE organization_id = ? AND id = ?', [actor.organizationId, customerId])
    if (rows[0]?.phone_ciphertext && rows[0].phone_key_id !== null) {
      phone = { ciphertext: rows[0].phone_ciphertext, keyId: Number(rows[0].phone_key_id) }
    }
  }
  if (!phone) throw new AppError(422, 'BOOKING_PHONE_UNAVAILABLE', 'Booking không có số điện thoại hợp lệ.')
  const phoneNumber = revealPhoneNumber(phone.ciphertext, phone.keyId, phoneKeyRing())
  // Ghi nhật ký trước khi trả số: ghi hỏng thì không lộ số.
  await databasePool.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
       action, entity_type, entity_id, changes, reason_code, is_undoable)
     VALUES (?, ?, 'USER', ?, ?, ?, 'CUSTOMER_PHONE_REVEAL', 'purged_entry', ?, ?, ?, 0)`,
    [actor.organizationId, actor.venueId, actor.userId, actor.membershipId, actor.authSessionId ?? null,
      id, JSON.stringify([{ type: 'phone_access', purgedEntryId: id }]), reason],
  )
  return phoneNumber
}
