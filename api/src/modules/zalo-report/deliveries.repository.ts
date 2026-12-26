/** Sổ gửi: bảo đảm một quán, một ngày chỉ có một tiến trình gửi tại một lúc. */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../../database/pool.js'
import type { VenueScope } from '../venues/venue-config.js'
import type { SendOutcome } from './zalo-bot.js'

/** Quá bấy nhiêu mà vẫn `SENDING` là tiến trình đã chết giữa chừng: một lần gửi chỉ chờ 20 giây. */
const STALE_SENDING_MINUTES = 5

type DeliveryStatus = 'RETRY' | 'SENDING' | 'SENT' | 'UNKNOWN' | 'FAILED'

export interface Claim { attempt: number; resend: boolean }

/**
 * Giành quyền gửi; `null` là không được gửi (đã gửi xong, đã hỏng hẳn, hoặc tiến trình khác đang gửi).
 *
 * `force` là người gõ lệnh gửi lại: bỏ qua mọi trạng thái, trừ khi đang có tiến trình khác gửi.
 */
export async function claimDelivery(scope: VenueScope, businessDate: string, force = false): Promise<Claim | null> {
  const key = [scope.venueId, businessDate]
  await databasePool.execute(
    `INSERT INTO zalo_report_deliveries (venue_id, business_date, organization_id) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE venue_id = venue_id`,
    [...key, scope.organizationId],
  )
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<(RowDataPacket & {
      status: DeliveryStatus
      attempts: number | string
      is_resend: number | string
      stale: number | string
    })[]>(
      `SELECT status, attempts, is_resend,
              IFNULL(last_attempt_at < UTC_TIMESTAMP(3) - INTERVAL ${STALE_SENDING_MINUTES} MINUTE, 1) AS stale
         FROM zalo_report_deliveries WHERE venue_id = ? AND business_date = ? FOR UPDATE`,
      key,
    )
    const row = rows[0]!
    const alreadyResent = Number(row.is_resend) !== 0
    const died = row.status === 'SENDING' && Number(row.stale) !== 0
    const uncertain = row.status === 'UNKNOWN' || died
    const allowed = force ? row.status !== 'SENDING' || died : row.status === 'RETRY' || (uncertain && !alreadyResent)
    if (!allowed) {
      await connection.rollback()
      return null
    }
    const resend = alreadyResent || uncertain || row.status === 'SENT'
    const attempt = Number(row.attempts) + 1
    await connection.execute<ResultSetHeader>(
      `UPDATE zalo_report_deliveries SET status = 'SENDING', attempts = ?, is_resend = ?, last_attempt_at = UTC_TIMESTAMP(3)
        WHERE venue_id = ? AND business_date = ?`,
      [attempt, resend ? 1 : 0, ...key],
    )
    await connection.commit()
    return { attempt, resend }
  } catch (error) {
    await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    connection.release()
  }
}

const STATUS_OF: Record<SendOutcome['kind'], DeliveryStatus> = {
  sent: 'SENT', retry: 'RETRY', unknown: 'UNKNOWN', rejected: 'FAILED',
}

/** Chỉ ghi khi vẫn là lần gửi của mình: lần gửi bị coi là đã chết không được đè lên lần sau. */
export async function finishDelivery(
  scope: VenueScope, businessDate: string, claim: Claim, outcome: SendOutcome,
): Promise<void> {
  await databasePool.execute(
    `UPDATE zalo_report_deliveries
        SET status = ?, last_code = ?, sent_at = IF(? = 1, UTC_TIMESTAMP(3), sent_at)
      WHERE venue_id = ? AND business_date = ? AND status = 'SENDING' AND attempts = ?`,
    [STATUS_OF[outcome.kind], outcome.code.slice(0, 40), outcome.kind === 'sent' ? 1 : 0,
      scope.venueId, businessDate, claim.attempt],
  )
}
