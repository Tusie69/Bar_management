/**
 * Đợt 4 — hàng chờ in của Bar và Bếp (`preparation_print_outbox`).
 *
 * Máy chủ ở ngoài internet nên không gọi được máy in trong quán. Chương trình in ở quán hỏi việc, in, rồi báo kết quả:
 *
 *   PENDING ─nhận─► PROCESSING ─in được─► DELIVERED
 *      ▲               ├─ máy in hỏng: chờ 5, 15, 60 giây rồi thử lại, lần thứ tư thì FAILED
 *      └───────────────┴─ 60 giây không báo: cấp lại cho lần hỏi sau
 *
 * Thứ tự khoá: các bảng của đơn → `preparation_print_outbox` → `venues`. `station_printers` chỉ ghi ngoài transaction này.
 */
import { createHash, randomUUID } from 'node:crypto'

import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../../database/pool.js'
import type { PreparationStation } from '../preparation/preparation.model.js'
import type { QueryExecutor, VenueScope } from '../venues/venue-config.js'
import { readCancelContent, readTicketContent, testContent, type PrintContent, type PrintJob } from './print-ticket.js'

export const CLAIM_LIMIT = 5
const LEASE_SECONDS = 60
const RETRY_SECONDS = [5, 15, 60]
const MAX_ATTEMPTS = RETRY_SECONDS.length + 1
/** Phiếu cũ hơn mức này không tự in nữa: món thường đã làm theo màn hình, in ra chỉ gây làm trùng. */
const FRESH = '2 HOUR'
/** Cùng mức với `printing.enabled` của màn Bar/Bếp. */
export const ONLINE = '2 MINUTE'

/** Các lỗi biết chắc máy in chưa nhận byte nào; mọi lỗi khác coi như giấy có thể đã ra. */
const NOTHING_PRINTED = new Set([
  'PRINTER_UNREACHABLE', 'PRINTER_NOT_FOUND', 'PRINTER_ADDRESS_INVALID', 'PRINTER_OUT_OF_PAPER', 'RENDER_FAILED',
])

export interface PrintAgent extends VenueScope {
  id: number
}

export const hashAgentToken = (token: string) => createHash('sha256').update(token).digest('hex')

export async function findPrintAgent(tokenHash: string): Promise<PrintAgent | null> {
  const [rows] = await databasePool.execute<(RowDataPacket & { id: number; organization_id: number; venue_id: number })[]>(
    'SELECT id, organization_id, venue_id FROM print_agents WHERE token_sha256 = ? AND revoked_at IS NULL', [tokenHash])
  const row = rows[0]
  return row ? { id: Number(row.id), organizationId: Number(row.organization_id), venueId: Number(row.venue_id) } : null
}

interface PrinterRow extends RowDataPacket {
  station: PreparationStation
  enabled_at: string
  paper_mm: number
  address_kind: PrintJob['printer']['kind']
  address: string
}

interface JobRow extends RowDataPacket {
  id: number
  station: PreparationStation
  event_type: 'PRINT_TICKET' | 'PRINT_CANCEL' | 'PRINT_TEST'
  ticket_id: number | null
  cancellation_id: number | null
  status: 'PENDING' | 'PROCESSING'
  attempt_count: number
  print_count: number
  revised: number
  /** Có người bấm In lại, hoặc số lượng vừa sửa. */
  asked: number
  created_at: Date | string
}

/** Ghi tối đa một lần mỗi 10 giây: chương trình in hỏi 2 giây một lần cả đêm. */
async function recordHeartbeat(agent: PrintAgent): Promise<void> {
  const [seen] = await databasePool.execute<ResultSetHeader>(
    `UPDATE print_agents SET last_seen_at = UTC_TIMESTAMP(3)
      WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < UTC_TIMESTAMP(3) - INTERVAL 10 SECOND)`, [agent.id])
  if (!seen.affectedRows) return
  await syncPrintCapabilities(databasePool, agent)
}

/** `preparation_print_capabilities` là chỗ màn Bar/Bếp và nút In lại đang đọc; suy lại từ máy in và chương trình in. */
export async function syncPrintCapabilities(executor: QueryExecutor, scope: VenueScope): Promise<void> {
  await executor.execute(
    `INSERT INTO preparation_print_capabilities
       (organization_id, venue_id, station, adapter_name, is_enabled, worker_heartbeat_at)
     SELECT sp.organization_id, sp.venue_id, sp.station, 'print-agent', sp.is_enabled, a.last_seen_at
       FROM station_printers sp
       LEFT JOIN print_agents a ON a.venue_id = sp.venue_id AND a.id = sp.agent_id AND a.revoked_at IS NULL
      WHERE sp.organization_id = ? AND sp.venue_id = ?
     ON DUPLICATE KEY UPDATE adapter_name = VALUES(adapter_name), is_enabled = VALUES(is_enabled),
       worker_heartbeat_at = VALUES(worker_heartbeat_at), updated_at = UTC_TIMESTAMP(3)`,
    [scope.organizationId, scope.venueId],
  )
}

const CLAIMABLE = `((o.status = 'PENDING' AND o.available_at <= UTC_TIMESTAMP(3))
  OR (o.status = 'PROCESSING' AND o.lease_until <= UTC_TIMESTAMP(3)))`
const FRESH_SINCE = 'COALESCE(o.retry_requested_at, o.created_at)'

/** Cũ nhất trước. `stations` để mỗi trạm ở quán in độc lập với trạm kia. */
export async function claimPrintJobs(
  agent: PrintAgent, stations: readonly PreparationStation[], limit: number,
): Promise<{ jobs: PrintJob[]; changed: boolean }> {
  await recordHeartbeat(agent)
  const [printers] = await databasePool.execute<PrinterRow[]>(
    `SELECT station, DATE_FORMAT(enabled_at, '%Y-%m-%d %H:%i:%s.%f') AS enabled_at, paper_mm, address_kind, address
       FROM station_printers WHERE venue_id = ? AND agent_id = ? AND is_enabled = 1`, [agent.venueId, agent.id])
  const mine = new Map(printers.filter((row) => stations.includes(row.station)).map((row) => [row.station, row]))
  if (!mine.size) return { jobs: [], changed: false }

  // `updated_at` không bao giờ nhỏ hơn hai mốc của FRESH_SINCE, nên điều kiện trên nó chỉ để dùng được chỉ mục.
  const [candidates] = await databasePool.execute<(RowDataPacket & { id: number })[]>(
    `SELECT o.id FROM preparation_print_outbox o
      WHERE o.venue_id = ? AND o.updated_at >= UTC_TIMESTAMP(3) - INTERVAL ${FRESH} AND ${CLAIMABLE}
        AND ${FRESH_SINCE} >= UTC_TIMESTAMP(3) - INTERVAL ${FRESH}
        AND (${[...mine.keys()].map(() => `(o.station = ? AND ${FRESH_SINCE} >= ?)`).join(' OR ')})
      ORDER BY o.id LIMIT ${limit}`,
    [agent.venueId, ...[...mine.values()].flatMap((row) => [row.station, row.enabled_at])],
  )
  if (!candidates.length) return { jobs: [], changed: false }

  const connection = await databasePool.getConnection()
  try {
    // Đọc số món SAU khi giữ được dòng việc: mỗi câu đọc phải thấy lần huỷ vừa commit, không phải ảnh chụp cũ.
    await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
    await connection.beginTransaction()
    const [rows] = await connection.execute<JobRow[]>(
      `SELECT o.id, o.station, o.event_type, o.ticket_id, o.cancellation_id, o.status, o.attempt_count, o.print_count, o.created_at, o.revised,
              o.retry_requested_at IS NOT NULL AS asked
         FROM preparation_print_outbox o
        WHERE o.id IN (${candidates.map(() => '?').join(', ')}) AND ${CLAIMABLE}
        ORDER BY o.id FOR UPDATE SKIP LOCKED`,
      candidates.map((row) => Number(row.id)),
    )
    const jobs: PrintJob[] = []
    let changed = false
    for (const row of rows) {
      const taken = await takeJob(connection, agent, row, mine.get(row.station)!)
      if (taken === 'FAILED') changed = true
      else if (taken) jobs.push(taken)
    }
    if (changed) await bumpVenue(connection, agent)
    await connection.commit()
    return { jobs, changed }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

async function takeJob(
  connection: PoolConnection, agent: PrintAgent, row: JobRow, printer: PrinterRow,
): Promise<PrintJob | 'FAILED' | null> {
  const id = Number(row.id)
  const settle = (status: 'FAILED' | 'SKIPPED', error: string | null) => connection.execute(
    `UPDATE preparation_print_outbox SET status = ?, last_error_code = ?, lease_id = NULL, lease_until = NULL,
       updated_at = UTC_TIMESTAMP(3) WHERE id = ?`, [status, error, id])
  if (Number(row.attempt_count) >= MAX_ATTEMPTS) {
    await settle('FAILED', 'NO_REPORT')
    return 'FAILED'
  }
  if (row.event_type === 'PRINT_CANCEL') {
    const paper = await ticketPaper(connection, agent.venueId, Number(row.ticket_id))
    // Phiếu gốc đang ở chỗ máy in: chưa biết giấy có ra không, nên chưa biết có cần phiếu HUỶ không.
    if (paper === 'UNKNOWN') return null
    if (paper === 'NONE') {
      await settle('SKIPPED', null)
      return null
    }
  }
  // Máy in đứt một lúc thì quầy làm theo màn hình. Có lại máy in mà in cả phiếu đã làm xong là pha trùng món.
  if (row.event_type === 'PRINT_TICKET' && Number(row.asked) === 0
    && await isTicketDone(connection, agent.venueId, Number(row.ticket_id))) {
    await settle('SKIPPED', null)
    return null
  }
  const content = await readContent(connection, agent.venueId, row)
  if (!content.lines.length) {
    await settle('SKIPPED', null)
    return null
  }
  // Việc quá hạn giữ mà không ai báo: giấy có thể đã ra.
  const unreported = row.status === 'PROCESSING' ? 1 : 0
  const reprint = Number(row.print_count) + unreported > 0
  if (row.event_type === 'PRINT_TICKET' && !reprint) {
    // Tờ đầu tiên đã trừ sẵn các món huỷ trước lúc này.
    await connection.execute(
      `UPDATE preparation_print_outbox SET status = 'SKIPPED', updated_at = UTC_TIMESTAMP(3)
        WHERE venue_id = ? AND ticket_id = ? AND event_type = 'PRINT_CANCEL' AND status = 'PENDING'`, [agent.venueId, Number(row.ticket_id)])
  }
  const leaseId = randomUUID()
  await connection.execute(
    `UPDATE preparation_print_outbox
        SET status = 'PROCESSING', claimed_at = UTC_TIMESTAMP(3), lease_id = ?,
            lease_until = UTC_TIMESTAMP(3) + INTERVAL ${LEASE_SECONDS} SECOND, attempt_count = attempt_count + 1,
            print_count = print_count + ?, updated_at = UTC_TIMESTAMP(3)
      WHERE id = ?`, [leaseId, unreported, id])
  return {
    id, leaseId, station: row.station, kind: row.event_type === 'PRINT_CANCEL' ? 'CANCEL' : 'TICKET',
    reprint, revised: reprint && Number(row.revised) === 1, paperMm: Number(printer.paper_mm) === 80 ? 80 : 58,
    printer: { kind: printer.address_kind, address: printer.address }, ...content,
  }
}

async function isTicketDone(connection: PoolConnection, venueId: number, ticketId: number): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    "SELECT 1 FROM preparation_tickets WHERE venue_id = ? AND id = ? AND status IN ('READY','COLLECTED')", [venueId, ticketId])
  return rows.length > 0
}

function readContent(connection: PoolConnection, venueId: number, row: JobRow): Promise<PrintContent> | PrintContent {
  if (row.event_type === 'PRINT_TEST') return testContent(row.created_at)
  return row.event_type === 'PRINT_CANCEL'
    ? readCancelContent(connection, venueId, Number(row.ticket_id), Number(row.cancellation_id))
    : readTicketContent(connection, venueId, Number(row.ticket_id))
}

/** Phiếu món đã ra giấy chưa. `UNKNOWN` khi nó đang được gửi cho máy in. */
async function ticketPaper(
  executor: QueryExecutor, venueId: number, ticketId: number, lock = '',
): Promise<'NONE' | 'PRINTED' | 'UNKNOWN'> {
  const [rows] = await executor.execute<(RowDataPacket & { status: string; print_count: number })[]>(
    `SELECT status, print_count FROM preparation_print_outbox
      WHERE venue_id = ? AND ticket_id = ? AND event_type = 'PRINT_TICKET' ${lock}`, [venueId, ticketId])
  const row = rows[0]
  if (!row) return 'NONE'
  if (Number(row.print_count) > 0) return 'PRINTED'
  return row.status === 'PROCESSING' ? 'UNKNOWN' : 'NONE'
}

export async function reportPrintResult(
  agent: PrintAgent, input: { jobId: number; leaseId: string; ok: boolean; errorCode: string | null },
): Promise<{ accepted: boolean; changed: boolean }> {
  const connection = await databasePool.getConnection()
  let station: PreparationStation
  let changed = false
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<JobRow[]>(
      `SELECT id, station, event_type, attempt_count FROM preparation_print_outbox
        WHERE id = ? AND venue_id = ? AND lease_id = ? AND status = 'PROCESSING' FOR UPDATE`,
      [input.jobId, agent.venueId, input.leaseId])
    const row = rows[0]
    if (!row) {
      await connection.rollback()
      return { accepted: false, changed: false }
    }
    station = row.station
    // In thử thì người bấm đang đứng chờ kết quả: hỏng là báo luôn.
    const wait = row.event_type === 'PRINT_TEST' ? undefined : RETRY_SECONDS[Number(row.attempt_count) - 1]
    const status = input.ok ? 'DELIVERED' : wait === undefined ? 'FAILED' : 'PENDING'
    const printed = input.ok || !NOTHING_PRINTED.has(input.errorCode ?? '')
    await connection.execute(
      `UPDATE preparation_print_outbox
          SET status = ?, print_count = print_count + ?, last_error_code = ?, lease_id = NULL, lease_until = NULL,
              delivered_at = IF(? = 1, UTC_TIMESTAMP(3), delivered_at),
              available_at = UTC_TIMESTAMP(3) + INTERVAL ? SECOND, updated_at = UTC_TIMESTAMP(3)
        WHERE id = ?`,
      [status, printed ? 1 : 0, input.ok ? null : input.errorCode, input.ok ? 1 : 0, wait ?? 0, Number(row.id)])
    if (status === 'FAILED' && row.event_type !== 'PRINT_TEST') {
      changed = true
      await bumpVenue(connection, agent)
    }
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  await databasePool.execute('UPDATE station_printers SET last_error = ? WHERE venue_id = ? AND station = ?',
    [input.ok ? null : input.errorCode, agent.venueId, station])
  return { accepted: true, changed }
}

/** Màn Bar/Bếp tải lại theo con trỏ này, nên dải đỏ hiện ngay khi phiếu hỏng hẳn. */
async function bumpVenue(connection: PoolConnection, scope: VenueScope): Promise<void> {
  await connection.execute(
    `UPDATE venues SET change_seq = change_seq + 1, version = version + 1, updated_at = UTC_TIMESTAMP(3)
      WHERE organization_id = ? AND id = ?`, [scope.organizationId, scope.venueId])
}

/**
 * Một lần bỏ món vừa được duyệt: phiếu đã ra giấy (hoặc đang ở máy in) thì xếp một phiếu HUỶ. Chưa ra giấy thì không cần,
 * vì phiếu món lấy số còn hiệu lực lúc in. Gọi trong transaction của lần huỷ; khoá dòng việc để không lọt giữa lúc cấp việc.
 */
export async function queueCancelSlip(
  connection: PoolConnection, scope: VenueScope, ticketId: number | null, cancellationId: number,
): Promise<void> {
  if (ticketId === null || await ticketPaper(connection, scope.venueId, ticketId, 'FOR UPDATE') === 'NONE') return
  await connection.execute(
    `INSERT INTO preparation_print_outbox (organization_id, venue_id, ticket_id, station, event_type, cancellation_id)
     SELECT organization_id, venue_id, id, station, 'PRINT_CANCEL', ? FROM preparation_tickets WHERE venue_id = ? AND id = ?`,
    [cancellationId, scope.venueId, ticketId])
}

// MySQL gán từ trái sang phải: `print_count` phải đứng trước `status` thì mới đọc được trạng thái cũ.
const REQUEUE = `print_count = print_count + IF(status = 'PROCESSING', 1, 0), status = 'PENDING', attempt_count = 0,
  retry_requested_at = UTC_TIMESTAMP(3), available_at = UTC_TIMESTAMP(3), claimed_at = NULL, delivered_at = NULL,
  lease_id = NULL, lease_until = NULL, last_error_code = NULL, updated_at = UTC_TIMESTAMP(3)`

/**
 * Quán không dùng leader sửa được số lượng đơn đã gửi: giấy cũ sai số thì in lại cả phiếu. Chưa ra giấy thì thôi, và
 * version của dòng không tăng nghĩa là số gửi lên bằng đúng số đang có.
 */
export async function reprintAdjustedTicket(
  executor: QueryExecutor, scope: VenueScope, line: { orderId: number; lineNo: number; versionBefore: number },
): Promise<void> {
  await executor.execute(
    `UPDATE preparation_print_outbox SET ${REQUEUE}, revised = 1
      WHERE venue_id = ? AND event_type = 'PRINT_TICKET' AND (print_count > 0 OR status = 'PROCESSING')
        AND ticket_id = (SELECT t.id FROM preparation_tickets t
          JOIN sales_order_lines l ON l.venue_id = t.venue_id AND l.order_id = t.order_id AND l.preparation_station = t.station
          WHERE t.venue_id = ? AND t.order_id = ? AND l.line_no = ? AND l.version > ?)`,
    [scope.venueId, scope.venueId, line.orderId, line.lineNo, line.versionBefore])
}

/** Hỏng hẳn, hoặc để quá 2 giờ mà chưa in: cần người bấm In lại. */
const NEEDS_HAND = `(o.status = 'FAILED' OR (o.status IN ('PENDING','PROCESSING')
  AND ${FRESH_SINCE} < UTC_TIMESTAMP(3) - INTERVAL ${FRESH}))`

/** In lại những tờ của phiếu này đang hỏng, kể cả phiếu HUỶ; không có tờ nào hỏng thì in lại phiếu món. */
export async function requeueTicketPrints(connection: PoolConnection, scope: VenueScope, ticketId: number): Promise<number | null> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number; broken: number; event_type: string })[]>(
    `SELECT o.id, o.event_type, ${NEEDS_HAND} AS broken FROM preparation_print_outbox o
      WHERE o.organization_id = ? AND o.venue_id = ? AND o.ticket_id = ? ORDER BY o.id FOR UPDATE`,
    [scope.organizationId, scope.venueId, ticketId])
  const broken = rows.filter((row) => Number(row.broken) === 1)
  const chosen = (broken.length ? broken : rows.filter((row) => row.event_type === 'PRINT_TICKET')).map((row) => Number(row.id))
  if (!chosen.length) return null
  await connection.execute(
    `UPDATE preparation_print_outbox SET ${REQUEUE}, retry_request_count = retry_request_count + 1
      WHERE id IN (${chosen.map(() => '?').join(', ')})`, chosen)
  return chosen[0]!
}

export type PrintStatus = 'NOT_PRINTED' | 'PRINTED' | 'FAILED'

/**
 * Trạng thái in cho màn Bar/Bếp. Phiếu có từ trước lúc nối máy in là `NOT_PRINTED`, không phải hỏng: máy in chưa từng nhận nó.
 */
export async function readPrintState(
  scope: VenueScope, station: PreparationStation, ticketIds: readonly number[],
): Promise<{ configured: boolean; statusOf: (ticketId: number) => PrintStatus }> {
  const [printers] = await databasePool.execute<(RowDataPacket & { enabled_at: string })[]>(
    `SELECT DATE_FORMAT(enabled_at, '%Y-%m-%d %H:%i:%s.%f') AS enabled_at FROM station_printers
      WHERE organization_id = ? AND venue_id = ? AND station = ? AND is_enabled = 1`,
    [scope.organizationId, scope.venueId, station])
  const printer = printers[0]
  if (!printer || !ticketIds.length) return { configured: printer !== undefined, statusOf: () => 'NOT_PRINTED' }
  const [rows] = await databasePool.execute<(RowDataPacket & { ticket_id: number; broken: number; printed: number })[]>(
    `SELECT o.ticket_id, MAX(${NEEDS_HAND} AND ${FRESH_SINCE} >= ?) AS broken,
            MAX(o.event_type = 'PRINT_TICKET' AND o.status = 'DELIVERED') AS printed
       FROM preparation_print_outbox o
      WHERE o.venue_id = ? AND o.ticket_id IN (${ticketIds.map(() => '?').join(', ')}) GROUP BY o.ticket_id`,
    [printer.enabled_at, scope.venueId, ...ticketIds])
  const states = new Map(rows.map((row) => [Number(row.ticket_id),
    Number(row.broken) === 1 ? 'FAILED' as const : Number(row.printed) === 1 ? 'PRINTED' as const : 'NOT_PRINTED' as const]))
  return { configured: true, statusOf: (ticketId) => states.get(ticketId) ?? 'NOT_PRINTED' }
}
