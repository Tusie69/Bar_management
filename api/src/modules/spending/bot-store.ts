/** Phần đọc, ghi database của bot. Tách khỏi vòng lặp để kiểm được cảnh database hỏng. */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import { env } from '../../config/env.js'
import { databasePool } from '../../database/pool.js'
import type { ProofImage } from '../bills/proof-image.js'
import { inTransaction } from '../bills/transaction.js'
import { FatalBotError, type MessageEffect } from './spending.model.js'
import { applyTelegramMessage } from './spending.repository.js'
import type { TelegramUpdate } from './telegram-client.js'

export interface DueReceipt { id: number; fileId: string; attempts: number }

export interface BotStore {
  /** Vị trí đọc tiếp. Ném `FatalBotError` khi một bot khác đang chạy trên cùng database. */
  readOffset(): Promise<number | null>
  markAlive(): Promise<void>
  /** Ghi tin và vị trí đọc trong cùng transaction. */
  handle(update: TelegramUpdate): Promise<MessageEffect | null>
  /** Chỉ ghi vị trí đọc: tin này không ghi được. */
  skip(update: TelegramUpdate): Promise<void>
  dueReceipts(): Promise<DueReceipt[]>
  saveReceipt(id: number, image: ProofImage): Promise<void>
  /** `retryMinutes` trống: thôi thử. */
  failReceipt(id: number, code: string, retryMinutes: number | null): Promise<void>
}

/**
 * Sau một tuần không có tin, Telegram chọn lại mã tin ngẫu nhiên, có thể nhỏ hơn mã đang giữ. Telegram cũng chỉ giữ tin 24
 * giờ, nên vị trí cũ hơn hai ngày không còn tin nào để bỏ qua: hỏi lại từ đầu là đúng.
 */
const OFFSET_VALID_HOURS = 48
const LOCK_NAME = `telegram-bot:${env.database.name}`.slice(0, 64)

export function createBotStore(): BotStore & { close(): void } {
  let guard: PoolConnection | null = null

  /** Hai bot cùng chạy sẽ giành tin của nhau. Khoá nằm ở MySQL nên tự nhả khi tiến trình chết. */
  async function holdLock(): Promise<void> {
    if (guard) {
      try {
        const [rows] = await guard.query<(RowDataPacket & { mine: number | string | null })[]>(
          'SELECT IS_USED_LOCK(?) = CONNECTION_ID() AS mine', [LOCK_NAME])
        if (Number(rows[0]?.mine) === 1) return
      } catch { /* Kết nối đã đứt: lấy lại khoá bằng kết nối mới. */ }
      guard.destroy()
      guard = null
    }
    const connection = await databasePool.getConnection()
    try {
      const [rows] = await connection.query<(RowDataPacket & { locked: number | string | null })[]>(
        'SELECT GET_LOCK(?, 5) AS locked', [LOCK_NAME])
      if (Number(rows[0]?.locked) !== 1) throw new FatalBotError('Đã có một bot Telegram khác đang chạy trên database này.')
    } catch (error) {
      connection.destroy()
      throw error
    }
    guard = connection
  }

  const advance = (connection: PoolConnection, { updateId }: TelegramUpdate) => connection.execute(
    'UPDATE telegram_state SET update_offset = ?, last_update_at = UTC_TIMESTAMP(3) WHERE id = 1', [updateId + 1])

  return {
    async readOffset() {
      await holdLock()
      const [rows] = await databasePool.execute<(RowDataPacket & { update_offset: string | null })[]>(
        `SELECT IF(last_update_at > UTC_TIMESTAMP(3) - INTERVAL ${OFFSET_VALID_HOURS} HOUR, update_offset, NULL) AS update_offset
           FROM telegram_state WHERE id = 1`)
      const offset = rows[0]?.update_offset ?? null
      return offset === null ? null : Number(offset)
    },
    async markAlive() {
      await databasePool.execute('UPDATE telegram_state SET last_ok_at = UTC_TIMESTAMP(3) WHERE id = 1')
    },
    handle: (update) => inTransaction(undefined, async (connection) => {
      await advance(connection, update)
      return update.message ? applyTelegramMessage(update.message, connection) : null
    }),
    skip: (update) => inTransaction(undefined, async (connection) => { await advance(connection, update) }),
    async dueReceipts() {
      const [rows] = await databasePool.execute<(RowDataPacket & { id: string; file_id: string; attempts: number })[]>(
        `SELECT id, file_id, attempts FROM spending_receipts
          WHERE next_attempt_at <= UTC_TIMESTAMP(3) ORDER BY next_attempt_at, id LIMIT 10`)
      return rows.map((row) => ({ id: Number(row.id), fileId: row.file_id, attempts: Number(row.attempts) }))
    },
    async saveReceipt(id, image) {
      await databasePool.execute(
        `UPDATE spending_receipts SET image = ?, content_type = ?, byte_size = ?, attempts = attempts + 1, last_code = NULL,
                next_attempt_at = NULL WHERE id = ?`, [image.bytes, image.contentType, image.bytes.length, id])
    },
    async failReceipt(id, code, retryMinutes) {
      await databasePool.execute(
        `UPDATE spending_receipts SET attempts = attempts + 1, last_code = ?,
                next_attempt_at = UTC_TIMESTAMP(3) + INTERVAL ? MINUTE WHERE id = ?`, [code.slice(0, 40), retryMinutes, id])
    },
    close() { guard?.destroy(); guard = null },
  }
}
