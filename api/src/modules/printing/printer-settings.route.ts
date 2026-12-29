/** Đợt 4 — mục Máy in ở trang Cấu hình: chương trình in của quán, máy in của từng trạm, in thử. */
import { randomBytes } from 'node:crypto'
import { isIPv4 } from 'node:net'

import { Router } from 'express'
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor, type AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import type { PreparationStation } from '../preparation/preparation.model.js'
import { changeVenueConfig, configBody, type VenueScope } from '../venues/venue-config.js'
import { hashAgentToken, ONLINE, syncPrintCapabilities } from './printing.repository.js'

export const printerSettingsRouter: Router = Router()

const MAX_AGENTS = 10
const STATION_LABEL: Record<PreparationStation, string> = { BAR: 'Bar', KITCHEN: 'Bếp' }

interface PrinterInput {
  station: PreparationStation
  agentId: number | null
  isEnabled: boolean
  paperMm: 58 | 80
  addressKind: 'NETWORK' | 'WINDOWS_SHARE'
  address: string
}

const invalid = () => new AppError(400, 'INVALID_PRINTER_SETTINGS', 'Cấu hình máy in không hợp lệ.')

/**
 * Địa chỉ này sẽ được chương trình in dùng để mở kết nối hoặc gọi lệnh in của Windows, nên chỉ nhận đúng hai dạng.
 * Chương trình in kiểm lại lần nữa trước khi dùng (`print-agent/src/transport.ts`).
 */
export function validPrinterAddress(kind: PrinterInput['addressKind'], address: string): boolean {
  if (kind === 'NETWORK') {
    const [host = '', port, ...rest] = address.split(':')
    return isIPv4(host) && rest.length === 0 && (port === undefined || (/^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65_535))
  }
  return address.length <= 160 && /^\\\\[A-Za-z0-9][A-Za-z0-9.-]{0,62}\\[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/.test(address)
    && !address.includes('..') && !/[ .]$/.test(address)
}

function parsePrinters(value: unknown): PrinterInput[] {
  const { printers } = configBody(value, ['printers'], invalid)
  if (!Array.isArray(printers) || printers.length > 2) throw invalid()
  const parsed = printers.map((raw): PrinterInput => {
    const item = configBody(raw, ['station', 'agentId', 'isEnabled', 'paperMm', 'addressKind', 'address'], invalid)
    const { station, agentId, isEnabled, paperMm, addressKind } = item
    if ((station !== 'BAR' && station !== 'KITCHEN') || (agentId !== null && !(Number.isSafeInteger(agentId) && Number(agentId) > 0))
      || typeof isEnabled !== 'boolean' || (paperMm !== 58 && paperMm !== 80)
      || (addressKind !== 'NETWORK' && addressKind !== 'WINDOWS_SHARE') || typeof item.address !== 'string') throw invalid()
    const address = item.address.trim()
    if (!validPrinterAddress(addressKind, address)) {
      throw new AppError(400, 'INVALID_PRINTER_ADDRESS', addressKind === 'NETWORK'
        ? 'Địa chỉ máy in mạng phải là số IP, có thể kèm cổng, ví dụ 192.0.2.10 hoặc 192.0.2.10:9100.'
        : 'Tên máy in chia sẻ phải có dạng \\\\TEN-MAY\\TEN-MAY-IN, chỉ gồm chữ không dấu, số, dấu cách, gạch và chấm.')
    }
    if (isEnabled && agentId === null) {
      throw new AppError(400, 'PRINT_AGENT_REQUIRED', 'Hãy chọn máy tính chạy chương trình in trước khi bật.')
    }
    return { station, agentId: agentId as number | null, isEnabled, paperMm, addressKind, address }
  })
  if (new Set(parsed.map((item) => item.station)).size !== parsed.length) throw invalid()
  return parsed
}

interface PrinterRow extends RowDataPacket {
  station: PreparationStation
  agent_id: number | null
  is_enabled: number
  paper_mm: number
  address_kind: PrinterInput['addressKind']
  address: string
  last_error: string | null
}

const printerView = (row: PrinterRow): PrinterInput => ({
  station: row.station, agentId: row.agent_id === null ? null : Number(row.agent_id), isEnabled: Number(row.is_enabled) === 1,
  paperMm: Number(row.paper_mm) === 80 ? 80 : 58, addressKind: row.address_kind, address: row.address,
})

const iso = (value: Date | string | null) =>
  value === null ? null : (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()

async function readPrinterSettings(scope: VenueScope) {
  const [agents] = await databasePool.execute<(RowDataPacket & {
    id: number; name: string; last_seen_at: Date | string | null; online: number
  })[]>(
    `SELECT id, name, last_seen_at, COALESCE(last_seen_at >= UTC_TIMESTAMP(3) - INTERVAL ${ONLINE}, 0) AS online
       FROM print_agents WHERE organization_id = ? AND venue_id = ? AND revoked_at IS NULL ORDER BY id`,
    [scope.organizationId, scope.venueId])
  const [printers] = await databasePool.execute<PrinterRow[]>(
    `SELECT station, agent_id, is_enabled, paper_mm, address_kind, address, last_error
       FROM station_printers WHERE organization_id = ? AND venue_id = ? ORDER BY station`, [scope.organizationId, scope.venueId])
  const [tests] = await databasePool.execute<(RowDataPacket & {
    station: string; status: string; created_at: Date | string; error: string | null
  })[]>(
    `SELECT station, status, created_at, last_error_code AS error FROM preparation_print_outbox
      WHERE id IN (SELECT MAX(id) FROM preparation_print_outbox
        WHERE organization_id = ? AND venue_id = ? AND event_type = 'PRINT_TEST' GROUP BY station)`,
    [scope.organizationId, scope.venueId])
  return {
    agents: agents.map((row) => ({
      id: Number(row.id), name: row.name, lastSeenAt: iso(row.last_seen_at), isOnline: Number(row.online) === 1,
    })),
    printers: printers.map((row) => {
      const test = tests.find((item) => item.station === row.station)
      return {
        ...printerView(row), lastError: row.last_error,
        lastTest: test ? { status: test.status, requestedAt: iso(test.created_at), errorCode: test.error } : null,
      }
    }),
  }
}

async function savePrinters(actor: AuthenticatedActor, printers: PrinterInput[]): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const [rows] = await connection.execute<PrinterRow[]>(
      `SELECT station, agent_id, is_enabled, paper_mm, address_kind, address, last_error
         FROM station_printers WHERE organization_id = ? AND venue_id = ? FOR UPDATE`, [actor.organizationId, actor.venueId])
    const changes = []
    for (const input of printers) {
      const row = rows.find((item) => item.station === input.station)
      const before = row ? printerView(row) : null
      if (JSON.stringify(before) === JSON.stringify(input)) continue
      if (input.agentId !== null) {
        const [agents] = await connection.execute<RowDataPacket[]>(
          'SELECT 1 FROM print_agents WHERE organization_id = ? AND venue_id = ? AND id = ? AND revoked_at IS NULL',
          [actor.organizationId, actor.venueId, input.agentId])
        if (!agents.length) throw new AppError(404, 'PRINT_AGENT_NOT_FOUND', 'Không tìm thấy máy tính chạy chương trình in này.')
      }
      // Mốc chỉ dời khi chuyển từ tắt sang bật: đổi địa chỉ giữa ca không được làm mất phiếu đang chờ.
      const turnedOn = input.isEnabled && !before?.isEnabled ? 1 : 0
      await connection.execute<ResultSetHeader>(
        `INSERT INTO station_printers
           (venue_id, station, organization_id, agent_id, is_enabled, enabled_at, paper_mm, address_kind, address)
         VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?, ?, ?)
         ON DUPLICATE KEY UPDATE agent_id = VALUES(agent_id), is_enabled = VALUES(is_enabled),
           enabled_at = IF(? = 1, VALUES(enabled_at), enabled_at), paper_mm = VALUES(paper_mm),
           address_kind = VALUES(address_kind), address = VALUES(address), last_error = NULL, updated_at = UTC_TIMESTAMP(3)`,
        [actor.venueId, input.station, actor.organizationId, input.agentId, input.isEnabled ? 1 : 0,
          input.paperMm, input.addressKind, input.address, turnedOn])
      changes.push({
        type: 'station_printer', key: input.station, before, value: input,
        setting: `Máy in ${STATION_LABEL[input.station]}: ${input.isEnabled ? 'bật' : 'tắt'}, giấy ${input.paperMm} mm, ${input.address}`,
      })
    }
    if (changes.length) await syncPrintCapabilities(connection, actor)
    return changes
  })
}

async function createAgent(actor: AuthenticatedActor, name: string): Promise<{ agent: { id: number; name: string }; token: string }> {
  const token = `pa_${randomBytes(32).toString('base64url')}`
  let id = 0
  await changeVenueConfig(actor, async (connection) => {
    const [active] = await connection.execute<(RowDataPacket & { total: number })[]>(
      'SELECT COUNT(*) AS total FROM print_agents WHERE venue_id = ? AND revoked_at IS NULL', [actor.venueId])
    if (Number(active[0]!.total) >= MAX_AGENTS) {
      throw new AppError(409, 'TOO_MANY_PRINT_AGENTS', `Mỗi quán tối đa ${MAX_AGENTS} máy. Hãy thu hồi máy không còn dùng.`)
    }
    const [created] = await connection.execute<ResultSetHeader>(
      `INSERT INTO print_agents (organization_id, venue_id, name, token_sha256, created_by_user_id) VALUES (?, ?, ?, ?, ?)`,
      [actor.organizationId, actor.venueId, name, hashAgentToken(token), actor.userId])
    id = created.insertId
    return [{ type: 'print_agent_created', key: String(id), before: null, value: name, setting: `Tạo mã cho máy in phiếu: ${name}` }]
  })
  return { agent: { id, name }, token }
}

async function revokeAgent(actor: AuthenticatedActor, id: number): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const [rows] = await connection.execute<(RowDataPacket & { name: string })[]>(
      `SELECT name FROM print_agents WHERE organization_id = ? AND venue_id = ? AND id = ? AND revoked_at IS NULL FOR UPDATE`,
      [actor.organizationId, actor.venueId, id])
    const agent = rows[0]
    if (!agent) throw new AppError(404, 'PRINT_AGENT_NOT_FOUND', 'Không tìm thấy máy tính chạy chương trình in này.')
    await connection.execute('UPDATE print_agents SET revoked_at = UTC_TIMESTAMP(3) WHERE id = ?', [id])
    // Máy in vẫn để bật: màn Bar/Bếp phải báo mất kết nối, không được im lặng.
    await connection.execute(
      'UPDATE station_printers SET agent_id = NULL, updated_at = UTC_TIMESTAMP(3) WHERE venue_id = ? AND agent_id = ?', [actor.venueId, id])
    await syncPrintCapabilities(connection, actor)
    return [{ type: 'print_agent_revoked', key: String(id), before: agent.name, value: null, setting: `Thu hồi mã của máy in phiếu: ${agent.name}` }]
  })
}

async function requestTestPrint(actor: AuthenticatedActor, station: PreparationStation): Promise<void> {
  const [rows] = await databasePool.execute<(RowDataPacket & { online: number })[]>(
    `SELECT COALESCE(a.last_seen_at >= UTC_TIMESTAMP(3) - INTERVAL ${ONLINE}, 0) AS online
       FROM station_printers sp LEFT JOIN print_agents a ON a.venue_id = sp.venue_id AND a.id = sp.agent_id
      WHERE sp.organization_id = ? AND sp.venue_id = ? AND sp.station = ? AND sp.is_enabled = 1`,
    [actor.organizationId, actor.venueId, station])
  if (!rows[0]) throw new AppError(409, 'PRINTER_NOT_CONFIGURED', 'Hãy lưu và bật máy in của trạm này trước.')
  if (Number(rows[0].online) !== 1) {
    throw new AppError(409, 'PRINT_AGENT_OFFLINE', 'Chương trình in ở quán chưa kết nối. Hãy kiểm tra máy tính chạy chương trình in.')
  }
  // Bấm nhiều lần trong lúc tờ trước chưa xong thì vẫn chỉ một tờ.
  await databasePool.execute(
    `INSERT INTO preparation_print_outbox (organization_id, venue_id, ticket_id, station, event_type)
     SELECT ?, ?, NULL, ?, 'PRINT_TEST' FROM DUAL WHERE NOT EXISTS (
       SELECT 1 FROM preparation_print_outbox waiting WHERE waiting.venue_id = ? AND waiting.station = ?
         AND waiting.event_type = 'PRINT_TEST' AND waiting.status IN ('PENDING','PROCESSING')
         AND waiting.updated_at >= UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE)`,
    [actor.organizationId, actor.venueId, station, actor.venueId, station])
}

printerSettingsRouter.use(['/printers', '/print-agents'], requireAuthentication, (_request, response, next) => {
  response.set('Cache-Control', 'no-store')
  next()
})
const manage = requirePermission('venue.settings.manage')

printerSettingsRouter.get('/printers', manage, async (request, response) => {
  response.json(await readPrinterSettings(requireAuthenticatedActor(request)))
})

printerSettingsRouter.put('/printers', requireCsrfProtection, manage, async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  await savePrinters(actor, parsePrinters(request.body as unknown))
  response.json(await readPrinterSettings(actor))
})

printerSettingsRouter.post('/printers/:station/test', requireCsrfProtection, manage, async (request, response) => {
  const { station } = request.params
  if (station !== 'BAR' && station !== 'KITCHEN') throw invalid()
  const actor = requireAuthenticatedActor(request)
  await requestTestPrint(actor, station)
  response.json(await readPrinterSettings(actor))
})

/** Không dùng `idempotent()`: lớp đó lưu nguyên thân trả lời vào database, tức là lưu cả mã. */
printerSettingsRouter.post('/print-agents', requireCsrfProtection, manage, async (request, response) => {
  const { name } = configBody(request.body as unknown, ['name'], invalid)
  const trimmed = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : ''
  if (!trimmed || trimmed.length > 60) throw new AppError(400, 'INVALID_PRINT_AGENT_NAME', 'Tên máy phải có từ 1 đến 60 ký tự.')
  response.status(201).json(await createAgent(requireAuthenticatedActor(request), trimmed))
})

printerSettingsRouter.delete('/print-agents/:id', requireCsrfProtection, manage, async (request, response) => {
  const id = Number(request.params.id)
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError(404, 'PRINT_AGENT_NOT_FOUND', 'Không tìm thấy máy tính chạy chương trình in này.')
  const actor = requireAuthenticatedActor(request)
  await revokeAgent(actor, id)
  response.json(await readPrinterSettings(actor))
})
