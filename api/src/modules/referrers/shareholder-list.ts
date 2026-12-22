/**
 * 22/12/2026 — một danh sách cổ đông duy nhất cho mỗi quán (migration 0079).
 *
 * `booking_referrers` (kind SHAREHOLDER) là danh sách; trang Cổ đông và form đặt bàn cùng đọc nó.
 * `customer_id` nối một cổ đông với hồ sơ khách. `customers.is_shareholder` là nhãn 💎 trên hồ sơ:
 * - bật 💎 (booking, sửa hồ sơ, thêm cổ đông có SĐT) thì khách vào danh sách của quán đang đăng nhập;
 * - tắt 💎 ở hồ sơ thì ẩn khỏi danh sách mọi quán;
 * - ẩn / hiện lại trong danh sách thì nhãn 💎 đổi theo, trừ khi quán khác còn giữ người đó.
 *
 * Mọi hàm ở đây chạy trong transaction của nơi gọi, và nơi gọi đã khoá hồ sơ khách trước.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import { MAX_REFERRER_NAME_LENGTH } from './referrer-model.js'

interface CustomerRow extends RowDataPacket {
  display_name: string | null
  phone_last3: string | null
  has_phone: number
}

interface ListedRow extends RowDataPacket {
  id: number
  display_name: string
  customer_id: number | null
  is_active: number
  version: number
  linked_has_phone: number | null
}

export async function logReferrerChange(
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

/** Bật / tắt nhãn 💎 trên hồ sơ khách, có nhật ký. Không đổi gì thì không ghi. */
export async function setCustomerShareholderFlag(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customerId: number,
  isShareholder: boolean,
): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { version: number })[]>(
    `SELECT version FROM customers
     WHERE organization_id = ? AND id = ? AND status = 'ACTIVE' AND is_shareholder <> ? FOR UPDATE`,
    [actor.organizationId, customerId, isShareholder ? 1 : 0],
  )
  if (!rows[0]) return
  const version = Number(rows[0].version)
  await connection.execute(
    `UPDATE customers SET is_shareholder = ?, updated_at = UTC_TIMESTAMP(3), version = version + 1
     WHERE organization_id = ? AND id = ?`,
    [isShareholder ? 1 : 0, actor.organizationId, customerId],
  )
  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
       action, entity_type, entity_id, entity_version_before, entity_version_after, changes,
       reason_code, is_undoable)
     VALUES (?, ?, 'USER', ?, ?, ?, 'CUSTOMER_PROFILE_UPDATED', 'customer', ?, ?, ?, ?, 'MANUAL', 0)`,
    [
      actor.organizationId,
      actor.venueId,
      actor.userId,
      actor.membershipId,
      actor.authSessionId ?? null,
      customerId,
      version,
      version + 1,
      JSON.stringify([{ type: 'customer_profile', fields: ['isShareholder'], isShareholder, surface: 'SHAREHOLDERS' }]),
    ],
  )
}

const listedColumns = `b.id, b.display_name, b.customer_id, b.is_active, b.version,
  (SELECT c.phone_hmac IS NOT NULL FROM customers AS c WHERE c.id = b.customer_id) AS linked_has_phone`

export async function findShareholderByName(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  name: string,
): Promise<ListedRow | null> {
  const [rows] = await connection.execute<ListedRow[]>(
    `SELECT ${listedColumns} FROM booking_referrers AS b
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.kind = 'SHAREHOLDER' AND b.display_name = ? FOR UPDATE OF b`,
    [actor.organizationId, actor.venueId, name],
  )
  return rows[0] ?? null
}

/** Hiện lại và/hoặc nối hồ sơ khách. Không đổi gì thì không ghi. */
export async function linkShareholder(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  row: ListedRow,
  customerId: number | null,
): Promise<number> {
  const id = Number(row.id)
  const wasActive = Number(row.is_active) !== 0
  const linked = row.customer_id === null ? null : Number(row.customer_id)
  if (wasActive && linked === customerId) return id
  await connection.execute(
    `UPDATE booking_referrers
     SET customer_id = ?, is_active = 1, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
    [customerId, id],
  )
  await logReferrerChange(connection, actor, 'BOOKING_REFERRER_UPDATED', id, Number(row.version), Number(row.version) + 1, {
    before: { displayName: row.display_name, isActive: wasActive, customerId: linked },
    after: { displayName: row.display_name, isActive: true, customerId },
  })
  return id
}

export async function insertShareholder(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  name: string,
  customerId: number | null,
): Promise<number> {
  const [result] = await connection.execute<ResultSetHeader>(
    `INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, sort_order, customer_id, created_by_user_id)
     SELECT ?, ?, 'SHAREHOLDER', ?, COALESCE(MAX(sort_order), -1) + 1, ?, ? FROM booking_referrers
     WHERE organization_id = ? AND venue_id = ? AND kind = 'SHAREHOLDER'`,
    [actor.organizationId, actor.venueId, name, customerId, actor.userId, actor.organizationId, actor.venueId],
  ).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === 'ER_DUP_ENTRY') {
      throw new AppError(409, 'REFERRER_DUPLICATE', 'Quán đã có cổ đông trùng tên này.')
    }
    throw error
  })
  await logReferrerChange(connection, actor, 'BOOKING_REFERRER_CREATED', result.insertId, null, 1, {
    after: { displayName: name, staffRole: null, isActive: true, customerId },
  })
  return result.insertId
}

/**
 * Đưa một hồ sơ khách vào danh sách cổ đông của quán đang đăng nhập, trả mã dòng trong danh sách.
 *
 * Đã nối sẵn thì chỉ hiện lại nếu đang ẩn. Trùng tên một cổ đông có sẵn thì coi là cùng người (Lễ tân thêm tên
 * trước, SĐT đến sau), trừ khi hai bên có hai SĐT khác nhau: lúc đó thêm 3 số cuối vào tên để phân biệt.
 */
export async function ensureShareholderListed(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customerId: number,
  preferredName?: string,
): Promise<number> {
  const [linkedRows] = await connection.execute<ListedRow[]>(
    `SELECT ${listedColumns} FROM booking_referrers AS b
     WHERE b.organization_id = ? AND b.venue_id = ? AND b.kind = 'SHAREHOLDER' AND b.customer_id = ?
     ORDER BY b.is_active DESC, b.id LIMIT 1 FOR UPDATE OF b`,
    [actor.organizationId, actor.venueId, customerId],
  )
  if (linkedRows[0]) return linkShareholder(connection, actor, linkedRows[0], customerId)

  const [customers] = await connection.execute<CustomerRow[]>(
    `SELECT display_name, phone_last3, phone_hmac IS NOT NULL AS has_phone FROM customers
     WHERE organization_id = ? AND id = ?`,
    [actor.organizationId, customerId],
  )
  const customer = customers[0]
  if (!customer) throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Không tìm thấy khách.')
  const hasPhone = Number(customer.has_phone) !== 0
  const cleaned = (preferredName ?? redactPhoneNumbersInNote(customer.display_name) ?? '').replace(/\s+/g, ' ').trim()
  let name = cleaned.slice(0, MAX_REFERRER_NAME_LENGTH).trim() || `Khách ·${customer.phone_last3 ?? customerId}`

  let same = await findShareholderByName(connection, actor, name)
  if (same && same.customer_id !== null && hasPhone && Number(same.linked_has_phone) !== 0) {
    const suffix = ` ·${customer.phone_last3}`
    name = `${name.slice(0, MAX_REFERRER_NAME_LENGTH - suffix.length).trim()}${suffix}`
    same = await findShareholderByName(connection, actor, name)
  }
  if (!same) return insertShareholder(connection, actor, name, customerId)
  const takeOver = same.customer_id === null || (hasPhone && Number(same.linked_has_phone) === 0)
  return linkShareholder(connection, actor, same, takeOver ? customerId : Number(same.customer_id))
}

/** Hồ sơ bị bỏ 💎: ẩn khỏi danh sách cổ đông của mọi quán trong tổ chức. */
export async function hideShareholderEverywhere(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customerId: number,
): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number; version: number; display_name: string })[]>(
    `SELECT id, version, display_name FROM booking_referrers
     WHERE organization_id = ? AND kind = 'SHAREHOLDER' AND customer_id = ? AND is_active = 1 FOR UPDATE`,
    [actor.organizationId, customerId],
  )
  for (const row of rows) {
    await connection.execute(
      `UPDATE booking_referrers SET is_active = 0, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
      [row.id],
    )
    await logReferrerChange(connection, actor, 'BOOKING_REFERRER_UPDATED', Number(row.id), Number(row.version), Number(row.version) + 1, {
      before: { displayName: row.display_name, isActive: true },
      after: { displayName: row.display_name, isActive: false },
    })
  }
}

/** Đổi tên hồ sơ thì tên trong danh sách đổi theo, nếu đang trùng tên cũ và quán chưa có ai tên mới. */
export async function renameListedShareholder(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customerId: number,
  before: string | null,
  after: string | null,
): Promise<void> {
  const next = after?.replace(/\s+/g, ' ').trim().slice(0, MAX_REFERRER_NAME_LENGTH).trim()
  if (!before || !next || before === next) return
  await connection.execute(
    `UPDATE IGNORE booking_referrers SET display_name = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND kind = 'SHAREHOLDER' AND customer_id = ? AND display_name = ?`,
    [next, actor.organizationId, customerId, before.trim().slice(0, MAX_REFERRER_NAME_LENGTH)],
  )
}

/** Sau khi ẩn / hiện một cổ đông trong danh sách: nhãn 💎 của hồ sơ đã nối đổi theo. */
export async function syncFlagFromList(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customerId: number,
): Promise<void> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT id FROM booking_referrers
     WHERE organization_id = ? AND kind = 'SHAREHOLDER' AND customer_id = ? AND is_active = 1 LIMIT 1`,
    [actor.organizationId, customerId],
  )
  await setCustomerShareholderFlag(connection, actor, customerId, rows.length > 0)
}
