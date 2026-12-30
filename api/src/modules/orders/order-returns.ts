/**
 * Đợt 4 — luật trả đồ khi quán bật "Leader duyệt đơn" (chưa thu tiền).
 *
 * Phục vụ, Bar, Bếp, Thu ngân chỉ XIN trả. Leader đang giữ khu của bàn hoặc quản lý mới quyết, và phải nói món đang ra sao:
 *
 * | Món ra sao    | Ai             | Bill          | Hao hụt     |
 * |---------------|----------------|---------------|-------------|
 * | `NOT_MADE`    | leader, quản lý | bỏ khỏi bill  | 0           |
 * | `UNOPENED`    | leader, quản lý | bỏ khỏi bill  | 0, về kho   | chỉ món bán theo chai
 * | `MADE`        | leader, quản lý | khách vẫn trả | như đã bán  |
 * | `VENUE_FAULT` | quản lý         | bỏ khỏi bill  | bằng số bỏ  |
 *
 * Kho tính số đã dùng = số bán còn lại + `waste_quantity`, nên "về kho" chính là ghi hao 0.
 */
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import type { MenuUnitCode } from '../menu/menu.model.js'
import { isServiceManager, serviceBusinessDate, zonesLedBy } from '../service-teams/service-team.repository.js'
import type { QueryExecutor } from '../venues/venue-config.js'
import { leaderOrdersEnabled } from './leader-orders.settings.js'
import type { PreparationStatus, ReturnKind } from './order.model.js'
import { readSeats } from './pending-order.repository.js'

const RETURN_KINDS: readonly ReturnKind[] = ['NOT_MADE', 'UNOPENED', 'MADE', 'VENUE_FAULT']

export interface ReturnDecision {
  returnKind?: ReturnKind
  /** Quầy đã nhận hoặc đã làm xong phiếu mà vẫn chọn "Chưa pha". */
  confirmMismatch?: boolean
}

/** Hai trường của thân request, dùng chung cho đường huỷ thẳng và đường duyệt. */
export function parseReturnDecision(raw: Record<string, unknown>): ReturnDecision {
  const { returnKind, confirmMismatch } = raw
  if (returnKind !== undefined && !RETURN_KINDS.includes(returnKind as ReturnKind)) {
    throw new AppError(400, 'INVALID_RETURN_KIND', 'Tình trạng món không hợp lệ.')
  }
  if (confirmMismatch !== undefined && typeof confirmMismatch !== 'boolean') {
    throw new AppError(400, 'INVALID_CONFIRM_MISMATCH', 'confirmMismatch phải là true hoặc false.')
  }
  return {
    ...(returnKind === undefined ? {} : { returnKind: returnKind as ReturnKind }),
    ...(confirmMismatch === undefined ? {} : { confirmMismatch }),
  }
}

/** Khu và quyền của người đang thao tác; `null` khi quán chưa bật, mọi luật cũ giữ nguyên. */
export interface ReturnAuthority {
  isManager: boolean
  ledZones: string[]
}

export async function readReturnAuthority(
  actor: AuthenticatedActor, executor: QueryExecutor = databasePool,
): Promise<ReturnAuthority | null> {
  if (!await leaderOrdersEnabled(actor, executor)) return null
  return {
    isManager: await isServiceManager(actor, executor),
    ledZones: await zonesLedBy(actor, await serviceBusinessDate(actor, executor), executor),
  }
}

/** Người này quyết được việc trả đồ của lượt khách này không. Khách đứng Social không thuộc khu nào nên chỉ quản lý. */
export async function mayDecideReturn(
  executor: QueryExecutor, actor: AuthenticatedActor, authority: ReturnAuthority, visitId: number,
): Promise<boolean> {
  if (authority.isManager) return true
  if (!authority.ledZones.length) return false
  const seats = (await readSeats(actor, [visitId], executor)).get(visitId) ?? []
  return seats.some((seat) => authority.ledZones.includes(seat.zone_code))
}

/** Cho màn "Đơn của bàn": hiện chỗ chọn món ra sao, hay chỉ nút xin trả. `null` khi quán chưa bật. */
export async function readReturnAccess(
  actor: AuthenticatedActor, visitId: number,
): Promise<{ canDecide: boolean; mayUseVenueFault: boolean } | null> {
  const authority = await readReturnAuthority(actor)
  return authority && {
    canDecide: await mayDecideReturn(databasePool, actor, authority, visitId), mayUseVenueFault: authority.isManager,
  }
}

export const returnDenied = () =>
  new AppError(403, 'NOT_ZONE_LEADER', 'Chỉ leader đang giữ khu của bàn này hoặc quản lý mới quyết định được việc trả đồ.')

/** Quán tắt mà máy còn gửi "món ra sao": màn hình đang theo luật cũ, làm theo sẽ sai ý (ví dụ `MADE` thành bỏ món). */
export function assertReturnRulesCurrent(authority: ReturnAuthority | null, returnKind: ReturnKind | undefined): void {
  if (!authority && returnKind) {
    throw new AppError(409, 'LEADER_ORDERS_CHANGED', 'Quán vừa đổi cách trả đồ. Tải lại màn hình rồi thử lại.')
  }
}

export function requireReturnKind(returnKind: ReturnKind | undefined): ReturnKind {
  if (returnKind) return returnKind
  throw new AppError(400, 'RETURN_KIND_REQUIRED',
    'Chọn món đang ra sao trước khi trả. Nếu không thấy chỗ chọn, tải lại ứng dụng.')
}

interface ReturnedLine {
  itemName: string
  unitCode: MenuUnitCode
  lineNo: number
  /** `null` khi món không có phiếu chế biến. */
  ticketStatus: PreparationStatus | null
}

/** Luật của từng tình trạng món, trên dữ liệu đã khoá. */
export function assertReturnAllowed(authority: ReturnAuthority, decision: ReturnDecision, line: ReturnedLine): void {
  const kind = requireReturnKind(decision.returnKind)
  if (kind === 'VENUE_FAULT' && !authority.isManager) {
    throw new AppError(403, 'VENUE_FAULT_NEEDS_MANAGER', 'Món lỗi do quán: chỉ quản lý mới bỏ khỏi bill được.')
  }
  if (kind === 'UNOPENED' && line.unitCode !== 'BOTTLE') {
    throw new AppError(409, 'RETURN_NOT_BOTTLE', `${line.itemName} không bán theo chai nên không trả nguyên về kho được.`,
      { lineNo: line.lineNo })
  }
  if (isReturnMismatch(kind, line.ticketStatus) && decision.confirmMismatch !== true) {
    throw new AppError(409, 'RETURN_KIND_MISMATCH',
      `Quầy đã ${line.ticketStatus === 'READY' || line.ticketStatus === 'COLLECTED' ? 'làm xong' : 'nhận làm'} ${line.itemName}. `
      + 'Vẫn ghi là chưa pha?',
      { lineNo: line.lineNo, ticketStatus: line.ticketStatus })
  }
}

export const isReturnMismatch = (kind: ReturnKind, ticketStatus: PreparationStatus | null): boolean =>
  kind === 'NOT_MADE' && ticketStatus !== null && ticketStatus !== 'SUBMITTED'
