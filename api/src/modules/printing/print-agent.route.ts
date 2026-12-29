/**
 * Đợt 4 — hai lời gọi của chương trình in ở quán. Không có cookie, không có Origin: danh tính là mã `Bearer` của máy.
 *
 * Mã chỉ so bằng bản băm. Không ghi mã vào nhật ký hay vào thông báo lỗi.
 */
import { Router, type Request } from 'express'

import { AppError } from '../../errors/app-error.js'
import { realNow } from '../../time/application-clock.js'
import type { PreparationStation } from '../preparation/preparation.model.js'
import { publishCommittedFloorChange } from '../tables/floor-change-stream.js'
import {
  CLAIM_LIMIT, claimPrintJobs, findPrintAgent, hashAgentToken, reportPrintResult, type PrintAgent,
} from './printing.repository.js'

export const printAgentRouter: Router = Router()

const WINDOW_MS = 15 * 60 * 1000
/** Cùng một mã sai từ một địa chỉ: như đăng nhập. */
const MAX_PER_TOKEN = 5
/** Nhiều mã sai khác nhau từ một địa chỉ: đang dò. Cao hơn mức trên vì ba quán có thể ra internet chung một địa chỉ. */
const MAX_PER_ADDRESS = 20
const failures = new Map<string, { count: number; resetsAt: number }>()
/** Mã đã đúng ít nhất một lần từ lúc API chạy: không bị chặn lây vì máy khác cùng mạng dò mã. */
const knownTokens = new Set<string>()

export function clearPrintAgentFailuresForTests(): void {
  failures.clear()
  knownTokens.clear()
}

const denied = () => new AppError(401, 'PRINT_AGENT_UNAUTHORIZED', 'Mã của chương trình in không đúng hoặc đã bị thu hồi.')

function blocked(key: string, limit: number): boolean {
  const current = failures.get(key)
  return current !== undefined && current.resetsAt > realNow().getTime() && current.count >= limit
}

function recordFailure(key: string): void {
  const now = realNow().getTime()
  for (const [other, entry] of failures) if (entry.resetsAt <= now) failures.delete(other)
  const current = failures.get(key)
  if (current) current.count += 1
  else failures.set(key, { count: 1, resetsAt: now + WINDOW_MS })
}

async function authenticate(request: Request): Promise<PrintAgent> {
  const token = /^Bearer (\S{1,200})$/.exec(request.get('Authorization') ?? '')?.[1]
  if (!token) throw denied()
  const hash = hashAgentToken(token)
  const address = request.ip ?? 'unknown'
  if (blocked(`${address}:${hash}`, MAX_PER_TOKEN) || (!knownTokens.has(hash) && blocked(address, MAX_PER_ADDRESS))) {
    throw new AppError(429, 'PRINT_AGENT_RATE_LIMITED', 'Thử mã sai quá nhiều lần. Vui lòng thử lại sau.')
  }
  const agent = await findPrintAgent(hash)
  if (!agent) {
    knownTokens.delete(hash)
    if (!failures.has(`${address}:${hash}`)) recordFailure(address)
    recordFailure(`${address}:${hash}`)
    throw denied()
  }
  knownTokens.add(hash)
  return agent
}

const body = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}

const STATIONS: readonly PreparationStation[] = ['BAR', 'KITCHEN']

function parseStations(value: unknown): readonly PreparationStation[] {
  if (value === undefined) return STATIONS
  if (!Array.isArray(value) || !value.length || !value.every((item) => STATIONS.includes(item as PreparationStation))) {
    throw new AppError(400, 'INVALID_PREPARATION_STATION', 'Trạm in phải là BAR hoặc KITCHEN.')
  }
  return value as PreparationStation[]
}

/** Chương trình in chỉ xin từng phiếu một, để máy in treo không làm các phiếu sau hết hạn giữ. */
function parseLimit(value: unknown): number {
  if (value === undefined) return CLAIM_LIMIT
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > CLAIM_LIMIT) {
    throw new AppError(400, 'INVALID_LIMIT', `Mỗi lần nhận từ 1 đến ${CLAIM_LIMIT} phiếu.`)
  }
  return Number(value)
}

const ERROR_CODES = new Set([
  'PRINTER_UNREACHABLE', 'PRINTER_TIMEOUT', 'PRINTER_NOT_FOUND', 'PRINTER_ADDRESS_INVALID', 'PRINTER_WRITE_FAILED',
  'PRINTER_OUT_OF_PAPER', 'PRINTER_PAPER_ENDED', 'RENDER_FAILED',
])

const publish = (agent: PrintAgent, changed: boolean) =>
  changed ? publishCommittedFloorChange(agent.organizationId, agent.venueId) : undefined

printAgentRouter.post('/claim', async (request, response) => {
  const agent = await authenticate(request)
  const { stations, limit } = body(request.body)
  const { jobs, changed } = await claimPrintJobs(agent, parseStations(stations), parseLimit(limit))
  await publish(agent, changed)
  response.set('Cache-Control', 'no-store').json({ jobs })
})

printAgentRouter.post('/jobs/:id/result', async (request, response) => {
  const agent = await authenticate(request)
  const input = body(request.body)
  const jobId = Number(request.params.id)
  if (!Number.isSafeInteger(jobId) || jobId <= 0 || typeof input.leaseId !== 'string' || !/^[0-9a-f-]{36}$/.test(input.leaseId)
    || typeof input.ok !== 'boolean') {
    throw new AppError(400, 'INVALID_PRINT_RESULT', 'Kết quả in không hợp lệ.')
  }
  const errorCode = input.ok ? null : ERROR_CODES.has(String(input.errorCode)) ? String(input.errorCode) : 'UNKNOWN'
  const { accepted, changed } = await reportPrintResult(agent, { jobId, leaseId: input.leaseId, ok: input.ok, errorCode })
  await publish(agent, changed)
  response.set('Cache-Control', 'no-store').json({ accepted })
})
