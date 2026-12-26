import { createHash } from 'node:crypto'

import type { RequestHandler, Response } from 'express'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import { requireAuthenticatedActor } from '../auth/authenticated-actor.js'
import { env } from '../config/env.js'
import { databasePool } from '../database/pool.js'
import { AppError } from '../errors/app-error.js'

/**
 * FX-04 — chống tạo trùng bằng header `Idempotency-Key` (tuỳ chọn; không gửi thì xử lý như cũ).
 * Dùng bảng idempotency_keys đã có sẵn trong schema gốc (0001): khóa chính (tổ chức, mã), lưu user,
 * endpoint, hash nội dung (SHA-256 nhị phân) và kết quả — không cần migration mới.
 *
 * Cơ chế: mở 1 transaction, chèn dòng (tổ chức, mã) vào idempotency_keys rồi giữ transaction
 * trong lúc route xử lý. Request trùng mã gửi đồng thời sẽ chờ ở lệnh INSERT (khóa trùng khóa duy nhất)
 * cho tới khi request đầu xong:
 * - request đầu thành công (2xx) → lưu status + body, COMMIT → request sau nhận lỗi trùng, đọc và trả lại
 *   đúng kết quả cũ (header `Idempotent-Replayed: true`);
 * - request đầu lỗi → ROLLBACK, không lưu gì → request sau (hoặc lần bấm Lưu lại) được xử lý như mới.
 * Cùng mã nhưng khác người dùng, đường dẫn hoặc nội dung sau khi đã thành công → 422 IDEMPOTENCY_KEY_REUSED
 * (không bao giờ trả kết quả của người khác). Hạn 24 giờ.
 */
const keyPattern = /^[A-Za-z0-9_-]{8,64}$/
const ttlHours = 24
const activeConnections = new WeakMap<Response, PoolConnection>()
const afterCommitCallbacks = new WeakMap<Response, Array<() => void | Promise<void>>>()

type IdempotencyTestFault = 'FAIL_COMPLETION' | 'DROP_CONNECTION_BEFORE_COMMIT' | 'DROP_RESPONSE_AFTER_COMMIT'
const testFaults = new Map<string, IdempotencyTestFault>()

/** The active transaction is exposed only to protected route handlers. */
export function idempotencyTransaction(response: Response): PoolConnection | undefined {
  return activeConnections.get(response)
}

/**
 * Registers a side effect that is allowed to run only after the idempotency
 * transaction is durable. Routes without an idempotency transaction have
 * already committed their repository transaction, so their callback can run
 * immediately. Callback failures never roll back an already committed write.
 */
export function afterIdempotencyCommit(response: Response, callback: () => void | Promise<void>): void {
  if (!activeConnections.has(response)) {
    void Promise.resolve().then(callback).catch((error: unknown) => console.error(error))
    return
  }
  const callbacks = afterCommitCallbacks.get(response) ?? []
  callbacks.push(callback)
  afterCommitCallbacks.set(response, callbacks)
}

/** Deterministic transport/finalization fault injection; unavailable outside disposable test databases. */
export function injectIdempotencyFaultForTest(key: string, fault: IdempotencyTestFault): void {
  if (env.nodeEnv !== 'test' || !/_test$/.test(env.database.name)) {
    throw new Error('Idempotency fault injection requires NODE_ENV=test and a *_test database')
  }
  testFaults.set(key, fault)
}

function consumeTestFault(key: string, fault: IdempotencyTestFault): boolean {
  if (testFaults.get(key) !== fault) return false
  testFaults.delete(key)
  return true
}

interface StoredResponseRow extends RowDataPacket {
  user_id: number | string
  endpoint: string
  request_hash: Buffer
  response_status: number | null
  response_body: unknown
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ER_DUP_ENTRY'
}

export function requestHash(scope: string, body: unknown): Buffer {
  return createHash('sha256').update(`${scope}\n${JSON.stringify(body ?? null)}`).digest()
}

/**
 * Module Phục vụ 3 — mã chống trùng nằm TRONG body, không phải trong header.
 *
 * Hợp đồng của máy Phục vụ chỉ cho client gửi bảy trường, và `idempotencyKey`
 * là một trong bảy; một header bắt buộc thêm sẽ là trường thứ tám mà mọi client
 * (kể cả mock và E2E) phải tự nhớ gửi. Middleware này đọc nó từ body, kiểm định
 * dạng, rồi đặt vào header để `idempotent()` bên dưới dùng nguyên cơ chế cũ —
 * một bảng `idempotency_keys`, một transaction, không có đường thứ hai.
 *
 * Mã là BẮT BUỘC ở đây (khác `idempotent()`, nơi thiếu header nghĩa là bỏ qua):
 * một lần bấm "Gửi đơn" mà không có mã thì hai lần chạm vào cùng cái nút sẽ
 * thành hai đơn, và khách nhận hai lần món.
 */
export function requireBodyIdempotencyKey(field: string): RequestHandler {
  return (request, _response, next) => {
    const body = request.body as Record<string, unknown> | null | undefined
    const value = body && typeof body === 'object' ? body[field] : undefined
    if (typeof value !== 'string' || !keyPattern.test(value)) {
      throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Mã chống trùng không hợp lệ.')
    }
    const header = request.get('Idempotency-Key')
    if (header !== undefined && header !== value) {
      throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Mã chống trùng trong header và body không khớp.')
    }
    request.headers['idempotency-key'] = value
    next()
  }
}

export function idempotent(scope: string): RequestHandler {
  return async (request, response, next) => {
    const key = request.get('Idempotency-Key')
    if (key === undefined) {
      next()
      return
    }
    if (!keyPattern.test(key)) {
      throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Mã chống trùng không hợp lệ.')
    }
    const actor = requireAuthenticatedActor(request)
    // A membership can span venues. Bind the stored endpoint and hash to the active venue so a
    // successful response can never be replayed into another venue for the same user/key.
    const endpoint = `${scope}@venue:${actor.venueId}`
    const hash = requestHash(endpoint, request.body)
    const owner = [actor.organizationId, key] as const

    // Dọn mã hết hạn ngoài transaction (autocommit, không giữ khóa chéo với request đồng thời):
    // đúng mã này nếu đã hết hạn, và một ít mã hết hạn khác để bảng không phình ra.
    await databasePool.execute(
      `DELETE FROM idempotency_keys
       WHERE organization_id = ? AND idem_key = ? AND expires_at <= UTC_TIMESTAMP(3)`,
      [...owner],
    )
    await databasePool.execute(
      `DELETE FROM idempotency_keys WHERE expires_at <= UTC_TIMESTAMP(3) ORDER BY expires_at LIMIT 200`,
    )
    const connection: PoolConnection = await databasePool.getConnection()
    let settled = false
    const settle = async (commit: boolean): Promise<void> => {
      if (settled) return
      settled = true
      let callbacks: Array<() => void | Promise<void>> = []
      try {
        if (commit) {
          await connection.commit()
          callbacks = afterCommitCallbacks.get(response) ?? []
        } else await connection.rollback()
      } finally {
        activeConnections.delete(response)
        afterCommitCallbacks.delete(response)
        connection.release()
      }
      for (const callback of callbacks) {
        try {
          await callback()
        } catch (error) {
          console.error(error)
        }
      }
    }

    try {
      await connection.beginTransaction()
      await connection.execute(
        `INSERT INTO idempotency_keys
          (organization_id, idem_key, user_id, endpoint, request_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL ${ttlHours} HOUR)`,
        [...owner, actor.userId, endpoint, hash],
      )
    } catch (error) {
      await settle(false).catch(() => undefined)
      if (!isDuplicateKey(error)) throw error
      const [rows] = await databasePool.execute<StoredResponseRow[]>(
        `SELECT user_id, endpoint, request_hash, response_status, response_body FROM idempotency_keys
         WHERE organization_id = ? AND idem_key = ?`,
        [...owner],
      )
      const stored = rows[0]
      if (stored && Number(stored.user_id) !== actor.userId) {
        throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Mã chống trùng đã được dùng cho một yêu cầu khác.')
      }
      if (!stored || stored.response_status === null) {
        throw new AppError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Yêu cầu trước vẫn đang được xử lý. Vui lòng thử lại.')
      }
      if (stored.endpoint !== endpoint || !Buffer.from(stored.request_hash).equals(hash)) {
        throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Mã chống trùng đã được dùng cho một yêu cầu khác.')
      }
      response.set('Idempotent-Replayed', 'true').status(stored.response_status).json(stored.response_body)
      return
    }

    activeConnections.set(response, connection)
    afterCommitCallbacks.set(response, [])
    const sendJson = response.json.bind(response)
    response.json = ((body: unknown) => {
      if (settled) return sendJson(body)
      const status = response.statusCode
      void (async () => {
        if (status >= 200 && status < 300) {
          try {
            if (consumeTestFault(key, 'FAIL_COMPLETION')) {
              throw new Error('Injected idempotency completion failure')
            }
            await connection.execute(
              `UPDATE idempotency_keys SET response_status = ?, response_body = CAST(? AS JSON)
               WHERE organization_id = ? AND idem_key = ?`,
              [status, JSON.stringify(body ?? null), ...owner],
            )
            // P2-06: đọc trong chính transaction này, nên số trả về không bao giờ vượt quá những gì đã lưu tới đây.
            const [venues] = await connection.execute<(RowDataPacket & { change_seq: number | string })[]>(
              'SELECT change_seq FROM venues WHERE organization_id = ? AND id = ?',
              [actor.organizationId, actor.venueId],
            )
            if (venues[0]) response.set('X-Change-Seq', String(venues[0].change_seq))
            if (consumeTestFault(key, 'DROP_CONNECTION_BEFORE_COMMIT')) connection.destroy()
            await settle(true)
            if (consumeTestFault(key, 'DROP_RESPONSE_AFTER_COMMIT')) {
              response.destroy(new Error('Injected response loss after idempotency commit'))
              return
            }
          } catch (error) {
            await settle(false).catch(() => undefined)
            console.error(error)
            response.status(500)
            sendJson({
              error: {
                code: 'IDEMPOTENCY_FINALIZATION_FAILED',
                message: 'Không thể hoàn tất yêu cầu chống trùng. Vui lòng thử lại.',
              },
            })
            return
          }
        } else {
          await settle(false).catch(() => undefined)
        }
        sendJson(body)
      })()
      return response
    }) as Response['json']
    // Lưới an toàn: phản hồi kết thúc mà không qua res.json (vd res.send) → không lưu, trả kết nối.
    response.on('finish', () => {
      void settle(false).catch(() => undefined)
    })
    next()
  }
}
