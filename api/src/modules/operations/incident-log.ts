/**
 * Nhật ký sự cố — kiểm tra dữ liệu máy nhân viên gửi lên. Thuần, không đụng database.
 *
 * Dữ liệu ở đây do trình duyệt khai, nên chỉ dùng để chẩn đoán: người thao tác, quán và phiên luôn lấy từ
 * phiên đăng nhập, và không quyết định nghiệp vụ nào được dựa trên bảng này.
 */
import { AppError } from '../../errors/app-error.js'

export const INCIDENT_RETENTION_HOURS = 48
export const INCIDENT_RETENTION_MS = INCIDENT_RETENTION_HOURS * 3_600_000
export const MAX_INCIDENT_BATCH = 50

export const INCIDENT_KINDS = ['SCREEN', 'TAP', 'REQUEST', 'NOTICE', 'CRASH', 'FREEZE', 'NETWORK'] as const
export type IncidentKind = (typeof INCIDENT_KINDS)[number]

export interface IncidentInput {
  ref: string
  occurredAt: Date
  /** false: thao tác thuộc về người dùng trước trên cùng tab, không gán cho người đang gửi. */
  own: boolean
  kind: IncidentKind
  isError: boolean
  screen: string
  label: string
  method: string | null
  path: string | null
  status: number | null
  code: string | null
  message: string | null
  durationMs: number | null
}

const REF_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const METHOD_PATTERN = /^(GET|POST|PUT|PATCH|DELETE)$/

/** Che mọi chuỗi trông như số điện thoại. Máy nhân viên đã che; đây là lớp thứ hai. */
export function maskDigits(text: string): string {
  return text.replace(/\+?\d(?:[ .-]?\d){7,}/g, '•••')
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const masked = maskDigits(value.replace(/\s+/g, ' ').trim())
  return [...masked].slice(0, max).join('')
}

function optionalText(value: unknown, max: number): string | null {
  return text(value, max) || null
}

/** Bỏ query string: ô tìm kiếm đưa tên và số điện thoại khách vào đó. */
function pathOnly(value: unknown, max: number): string {
  return typeof value === 'string' ? text(value.split(/[?#]/)[0], max) : ''
}

function integer(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), max) : null
}

function invalid(): AppError {
  return new AppError(400, 'INVALID_INCIDENT_BATCH', 'Dữ liệu nhật ký sự cố không hợp lệ.')
}

/**
 * Giờ của dòng = giờ máy chủ lúc nhận trừ đi "cách đây bao lâu" theo đồng hồ máy nhân viên, nên máy đặt sai
 * giờ vẫn ra đúng giờ quán.
 */
export function parseIncidentBatch(body: unknown, now: Date): IncidentInput[] {
  const root = body as { sentAt?: unknown; events?: unknown } | null
  if (!root || typeof root !== 'object' || !Array.isArray(root.events)) throw invalid()
  if (typeof root.sentAt !== 'number' || !Number.isFinite(root.sentAt)) throw invalid()
  if (root.events.length === 0 || root.events.length > MAX_INCIDENT_BATCH) throw invalid()
  const sentAt = root.sentAt
  const parsed: IncidentInput[] = []
  for (const raw of root.events as unknown[]) {
    if (!raw || typeof raw !== 'object') throw invalid()
    const event = raw as Record<string, unknown>
    if (typeof event.ref !== 'string' || !REF_PATTERN.test(event.ref)) throw invalid()
    if (typeof event.at !== 'number' || !Number.isFinite(event.at)) throw invalid()
    if (!INCIDENT_KINDS.includes(event.kind as IncidentKind)) throw invalid()
    const age = Math.max(0, sentAt - event.at)
    // Quá hạn lưu thì bỏ, không ghi để rồi xoá ngay.
    if (age >= INCIDENT_RETENTION_MS) continue
    parsed.push({
      ref: event.ref,
      occurredAt: new Date(now.getTime() - age),
      own: event.own !== false,
      kind: event.kind as IncidentKind,
      isError: event.isError === true,
      screen: pathOnly(event.screen, 160),
      label: text(event.label, 160),
      method: typeof event.method === 'string' && METHOD_PATTERN.test(event.method) ? event.method : null,
      path: pathOnly(event.path, 200) || null,
      status: integer(event.status, 999),
      code: optionalText(event.code, 64),
      message: optionalText(event.message, 400),
      durationMs: integer(event.durationMs, 3_600_000),
    })
  }
  return parsed
}

export interface IncidentCursor {
  at: Date
  id: number
}

/** Con trỏ gồm cả giờ và id: dòng của một máy mất mạng tới sau nhưng có giờ sớm hơn. */
export function encodeCursor(cursor: IncidentCursor): string {
  return `${cursor.at.getTime()}.${cursor.id}`
}

export function parseCursor(value: unknown): IncidentCursor | undefined {
  if (value === undefined) return undefined
  const match = typeof value === 'string' ? /^(\d{1,15})\.(\d{1,15})$/.exec(value) : null
  if (!match) throw new AppError(400, 'INVALID_CURSOR', 'Tham số before không hợp lệ.')
  return { at: new Date(Number(match[1])), id: Number(match[2]) }
}

export function parseInstant(value: unknown, name: string): Date | undefined {
  if (value === undefined || value === '') return undefined
  const parsed = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : new Date(Number.NaN)
  if (Number.isNaN(parsed.getTime())) throw new AppError(400, 'INVALID_DATE', `Tham số ${name} không hợp lệ.`)
  return parsed
}
