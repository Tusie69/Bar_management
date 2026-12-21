import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'

/**
 * Yêu cầu 21/12/2026 — công tắc tự đếm cho TỪNG số của cửa sổ Đếm khách (migration 0071).
 *
 * `reservedTables` là ô "Đã đặt" (`live.bookedTables`: khách đặt chưa tới đang giữ bàn), khác `bookedTables`
 * là ô "Tổng bàn đặt". Bật = hệ thống đếm; tắt = Lễ tân tự điền, chưa điền là 0.
 */
export const AUTO_COUNT_KEYS = [
  'bookedTables', 'bookedGuests', 'returningGuests', 'newGuests',
  'walkInTables', 'reservedTables', 'inUseTables',
  'outTables', 'cancelledTables',
] as const

export type AutoCountKey = (typeof AUTO_COUNT_KEYS)[number]
export type AutoCounts = Record<AutoCountKey, boolean>

const AUTO_COUNTS_KEY = 'auto_counts'
/** Công tắc chung cho Bàn out + Bàn hủy trước migration 0071. */
const LEGACY_OUT_CANCEL_KEY = 'auto_out_cancel_count'

type VenueScope = Pick<AuthenticatedActor, 'organizationId' | 'venueId'>
interface QueryExecutor {
  execute: typeof databasePool.execute
}

/** Không có cấu hình = bật. Cột JSON: tuỳ driver, giá trị về đã parse hoặc còn là chuỗi, nên nhận cả hai. */
export async function getAutoCounts(actor: VenueScope, executor: QueryExecutor = databasePool): Promise<AutoCounts> {
  const [rows] = await executor.execute<(RowDataPacket & { key: string; value: unknown })[]>(
    'SELECT `key`, `value` FROM venue_settings WHERE organization_id = ? AND venue_id = ? AND `key` IN (?, ?)',
    [actor.organizationId, actor.venueId, AUTO_COUNTS_KEY, LEGACY_OUT_CANCEL_KEY],
  )
  const read = (key: string): unknown => {
    const value = rows.find((row) => row.key === key)?.value
    return typeof value === 'string' ? (JSON.parse(value) as unknown) : value
  }
  const stored = (read(AUTO_COUNTS_KEY) ?? {}) as Partial<Record<AutoCountKey, unknown>>
  const legacyOff = read(LEGACY_OUT_CANCEL_KEY) === false
  return Object.fromEntries(
    AUTO_COUNT_KEYS.map((key) => {
      const value = stored[key]
      if (typeof value === 'boolean') return [key, value]
      return [key, !(legacyOff && (key === 'outTables' || key === 'cancelledTables'))]
    }),
  ) as AutoCounts
}

export async function saveAutoCounts(actor: VenueScope, counts: AutoCounts, executor: QueryExecutor): Promise<void> {
  await executor.execute<ResultSetHeader>(
    `INSERT INTO venue_settings (organization_id, venue_id, \`key\`, \`value\`)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`)`,
    [actor.organizationId, actor.venueId, AUTO_COUNTS_KEY, JSON.stringify(counts)],
  )
}

/** Thân của `PUT /settings/auto-counts`: một hoặc nhiều công tắc; số không gửi giữ nguyên. */
export function parseAutoCountsUpdate(value: unknown): Partial<AutoCounts> {
  const entries = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : []
  const valid = entries.length > 0 && entries.every(
    ([key, on]) => (AUTO_COUNT_KEYS as readonly string[]).includes(key) && typeof on === 'boolean',
  )
  if (!valid) {
    throw new AppError(400, 'INVALID_AUTO_COUNTS', `Chỉ nhận true/false cho: ${AUTO_COUNT_KEYS.join(', ')}.`)
  }
  return Object.fromEntries(entries)
}

export async function updateAutoCounts(actor: AuthenticatedActor, input: Partial<AutoCounts>): Promise<void> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    // Khoá quán: hai máy bật/tắt hai công tắc cùng lúc không ghi đè nhau.
    const [venueRows] = await connection.execute<(RowDataPacket & { version: number; change_seq: string })[]>(
      `SELECT version, change_seq FROM venues
       WHERE organization_id = ? AND id = ? AND status = 'ACTIVE' FOR UPDATE`,
      [actor.organizationId, actor.venueId],
    )
    const venue = venueRows[0]
    if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
    const before = await getAutoCounts(actor, connection)
    const after: AutoCounts = { ...before, ...input }
    const changed = AUTO_COUNT_KEYS.filter((key) => before[key] !== after[key])
    if (changed.length) {
      await saveAutoCounts(actor, after, connection)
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
          JSON.stringify(changed.map((key) => ({
            type: 'auto_count', key, before: before[key], value: after[key],
          }))),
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
