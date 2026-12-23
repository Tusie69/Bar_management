/**
 * Đợt 2 — phần dùng chung của các mục cấu hình theo quán trên trang Admin (VAT, tính năng, tài khoản nhận tiền, mẫu
 * bill, gọi món): khoá quán, ghi giá trị, ghi nhật ký trong một transaction.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'

export type VenueScope = Pick<AuthenticatedActor, 'organizationId' | 'venueId'>

export interface QueryExecutor {
  execute: typeof databasePool.execute
}

/** Một dòng nhật ký. `setting` là câu hiện ở cột chi tiết của màn Nhật ký, nên không được mang số tài khoản đầy đủ. */
export interface ConfigChange {
  type: string
  key?: string
  before: unknown
  value: unknown
  setting: string
}

/**
 * Khoá quán, chạy `apply` rồi ghi nhật ký. `apply` trả về những gì thật sự đổi; mảng rỗng thì không ghi gì cả.
 * Khoá này cũng là khoá mà việc xuất bill đang giữ, nên không bill nào ra với một nửa cấu hình mới.
 */
export async function changeVenueConfig(
  actor: AuthenticatedActor,
  apply: (connection: PoolConnection) => Promise<ConfigChange[]>,
): Promise<void> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [venues] = await connection.execute<(RowDataPacket & { version: number; change_seq: string })[]>(
      `SELECT version, change_seq FROM venues
       WHERE organization_id = ? AND id = ? AND status = 'ACTIVE' FOR UPDATE`,
      [actor.organizationId, actor.venueId],
    )
    const venue = venues[0]
    if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
    const changes = await apply(connection)
    if (changes.length) {
      const changeSeq = (BigInt(venue.change_seq) + 1n).toString()
      await connection.execute<ResultSetHeader>(
        `UPDATE venues SET change_seq = ?, updated_at = UTC_TIMESTAMP(3), version = version + 1
         WHERE organization_id = ? AND id = ?`,
        [changeSeq, actor.organizationId, actor.venueId],
      )
      await connection.execute(
        `INSERT INTO operation_log
          (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
           auth_session_id, action, entity_type, entity_id, entity_version_before,
           entity_version_after, changes, reason_code, is_undoable)
         VALUES (?, ?, ?, 'USER', ?, ?, ?, 'VENUE_SETTINGS_UPDATED', 'venue', ?, ?, ?, ?, 'MANUAL', 0)`,
        [
          actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId,
          actor.authSessionId ?? null, actor.venueId, venue.version, Number(venue.version) + 1,
          JSON.stringify(changes),
        ],
      )
    }
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/**
 * Giá trị luôn lưu dạng object JSON: tuỳ driver cột JSON về đã parse hoặc còn là chuỗi, và chỉ object mới phân biệt
 * được hai trường hợp đó. Chưa cấu hình thì trả object rỗng.
 */
export async function readConfigObject(
  scope: VenueScope, key: string, executor: QueryExecutor = databasePool,
): Promise<Record<string, unknown>> {
  const [rows] = await executor.execute<(RowDataPacket & { value: unknown })[]>(
    'SELECT `value` FROM venue_settings WHERE organization_id = ? AND venue_id = ? AND `key` = ?',
    [scope.organizationId, scope.venueId, key],
  )
  const raw = rows[0]?.value
  const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export async function saveConfigObject(
  scope: VenueScope, key: string, value: object, connection: PoolConnection,
): Promise<void> {
  await connection.execute<ResultSetHeader>(
    `INSERT INTO venue_settings (organization_id, venue_id, \`key\`, \`value\`) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`)`,
    [scope.organizationId, scope.venueId, key, JSON.stringify(value)],
  )
}

/** Thân yêu cầu phải là object chỉ có đúng các khoá đã khai; khoá lạ (vd. `venueId`) bị từ chối. */
export function configBody(value: unknown, keys: readonly string[], fail: () => AppError): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw fail()
  const body = value as Record<string, unknown>
  if (Object.keys(body).some((key) => !keys.includes(key)) || keys.some((key) => !(key in body))) throw fail()
  return body
}
