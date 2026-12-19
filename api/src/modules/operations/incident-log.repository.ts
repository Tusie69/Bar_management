/** Nhật ký sự cố — ghi, đọc và xoá `incident_log`. Mọi câu đọc đều giới hạn trong 48 giờ và trong quán. */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import {
  encodeCursor,
  INCIDENT_RETENTION_HOURS,
  INCIDENT_RETENTION_MS,
  type IncidentCursor,
  type IncidentInput,
  type IncidentKind,
} from './incident-log.js'

const CONTEXT_SIZE = 30

export interface IncidentEntry {
  id: number
  occurredAt: string
  kind: IncidentKind
  isError: boolean
  actor: string | null
  actorUsername: string | null
  device: string | null
  screen: string
  label: string
  method: string | null
  path: string | null
  status: number | null
  code: string | null
  message: string | null
  durationMs: number | null
}

export interface IncidentQuery {
  from?: Date
  to?: Date
  userId?: number
  errorsOnly: boolean
  before?: IncidentCursor
  limit: number
}

interface IncidentRow extends RowDataPacket {
  id: number
  occurred_at: Date
  kind: IncidentKind
  is_error: number
  auth_session_id: number | null
  actor_name: string | null
  actor_username: string | null
  device_label: string | null
  screen: string
  label: string
  method: string | null
  path: string | null
  status: number | null
  code: string | null
  message: string | null
  duration_ms: number | null
}

const SELECT = `
  SELECT i.id, i.occurred_at, i.kind, i.is_error, i.auth_session_id, i.screen, i.label, i.method, i.path,
    i.status, i.code, i.message, i.duration_ms,
    u.display_name AS actor_name, u.username AS actor_username, s.device_label
  FROM incident_log AS i
  LEFT JOIN users AS u ON u.id = i.user_id
  LEFT JOIN auth_sessions AS s ON s.id = i.auth_session_id`

function toEntry(row: IncidentRow): IncidentEntry {
  return {
    id: Number(row.id),
    occurredAt: new Date(row.occurred_at).toISOString(),
    kind: row.kind,
    isError: Number(row.is_error) === 1,
    actor: row.actor_name,
    actorUsername: row.actor_username,
    device: row.device_label,
    screen: row.screen,
    label: row.label,
    method: row.method,
    path: row.path,
    status: row.status,
    code: row.code,
    message: row.message,
    durationMs: row.duration_ms,
  }
}

const windowStart = (now: Date): Date => new Date(now.getTime() - INCIDENT_RETENTION_MS)

export async function recordIncidents(actor: AuthenticatedActor, events: readonly IncidentInput[]): Promise<void> {
  if (events.length === 0) return
  const values = events.flatMap((event) => [
    actor.organizationId, actor.venueId, event.occurredAt, event.own ? actor.userId : null,
    actor.authSessionId ?? null, event.ref, event.kind, event.isError ? 1 : 0, event.screen, event.label,
    event.method, event.path, event.status, event.code, event.message, event.durationMs,
  ])
  const row = `(${Array.from({ length: 16 }, () => '?').join(', ')})`
  await databasePool.execute(
    `INSERT INTO incident_log
      (organization_id, venue_id, occurred_at, user_id, auth_session_id, client_ref, kind, is_error, screen,
       label, method, path, status, code, message, duration_ms)
     VALUES ${events.map(() => row).join(', ')}
     ON DUPLICATE KEY UPDATE incident_log.id = incident_log.id`,
    values,
  )
}

export async function listIncidents(actor: AuthenticatedActor, query: IncidentQuery, now: Date) {
  const start = windowStart(now)
  const from = query.from && query.from > start ? query.from : start
  let sql = `${SELECT} WHERE i.organization_id = ? AND i.venue_id = ? AND i.occurred_at >= ?`
  const parameters: (string | number | Date)[] = [actor.organizationId, actor.venueId, from]
  if (query.to) {
    sql += ' AND i.occurred_at <= ?'
    parameters.push(query.to)
  }
  if (query.userId !== undefined) {
    sql += ' AND i.user_id = ?'
    parameters.push(query.userId)
  }
  if (query.errorsOnly) sql += ' AND i.is_error = 1'
  if (query.before) {
    sql += ' AND (i.occurred_at < ? OR (i.occurred_at = ? AND i.id < ?))'
    parameters.push(query.before.at, query.before.at, query.before.id)
  }
  sql += ' ORDER BY i.occurred_at DESC, i.id DESC LIMIT ?'
  parameters.push(query.limit + 1)
  const [rows] = await databasePool.query<IncidentRow[]>(sql, parameters)
  const page = rows.slice(0, query.limit)
  const last = page.at(-1)
  return {
    entries: page.map(toEntry),
    nextCursor: rows.length > query.limit && last
      ? encodeCursor({ at: new Date(last.occurred_at), id: Number(last.id) })
      : null,
    retentionHours: INCIDENT_RETENTION_HOURS,
  }
}

/** Nhân viên có dòng trong 48 giờ qua, cho ô lọc. */
export async function listIncidentStaff(actor: AuthenticatedActor, now: Date) {
  const [rows] = await databasePool.execute<(RowDataPacket & { id: number; display_name: string })[]>(
    `SELECT u.id, u.display_name FROM users AS u
      WHERE u.id IN (SELECT i.user_id FROM incident_log AS i
        WHERE i.organization_id = ? AND i.venue_id = ? AND i.occurred_at >= ? AND i.user_id IS NOT NULL)
      ORDER BY u.display_name, u.id`,
    [actor.organizationId, actor.venueId, windowStart(now)],
  )
  return { staff: rows.map((row) => ({ id: Number(row.id), name: row.display_name })) }
}

/** Một dòng cùng các thao tác ngay trước nó trên đúng phiên máy đó, cũ nhất trước. */
export async function getIncidentContext(actor: AuthenticatedActor, id: number, now: Date) {
  const [targets] = await databasePool.execute<IncidentRow[]>(
    `${SELECT} WHERE i.id = ? AND i.organization_id = ? AND i.venue_id = ? AND i.occurred_at >= ?`,
    [id, actor.organizationId, actor.venueId, windowStart(now)],
  )
  const target = targets[0]
  if (!target) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Dòng nhật ký này không còn (chỉ lưu 48 giờ).')
  if (target.auth_session_id === null) return { entries: [toEntry(target)] }
  const [rows] = await databasePool.execute<IncidentRow[]>(
    `${SELECT} WHERE i.auth_session_id = ? AND i.organization_id = ? AND i.venue_id = ? AND i.occurred_at >= ?
        AND (i.occurred_at < ? OR (i.occurred_at = ? AND i.id <= ?))
      ORDER BY i.occurred_at DESC, i.id DESC LIMIT ${CONTEXT_SIZE}`,
    [target.auth_session_id, actor.organizationId, actor.venueId, windowStart(now),
      target.occurred_at, target.occurred_at, target.id],
  )
  return { entries: rows.reverse().map(toEntry) }
}

/** Xoá dòng quá hạn theo lô nhỏ để không giữ khoá lâu. Trả về số dòng đã xoá. */
export async function purgeExpiredIncidents(now: Date, batchSize = 5_000): Promise<number> {
  let total = 0
  for (;;) {
    const [result] = await databasePool.query<ResultSetHeader>(
      'DELETE FROM incident_log WHERE occurred_at < ? ORDER BY occurred_at LIMIT ?',
      [windowStart(now), batchSize],
    )
    total += result.affectedRows
    if (result.affectedRows < batchSize) return total
  }
}
