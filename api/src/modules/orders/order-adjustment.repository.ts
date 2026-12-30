import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { hasPermission } from '../../auth/auth.service.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { billedQuantitySql } from '../bills/refund-sql.js'
import type { MenuUnitCode } from '../menu/menu.model.js'
import { queueCancelSlip } from '../printing/printing.repository.js'
import { socialLabelSql } from '../tables/social-table.js'
import type {
  CancellationPolicy,
  CancellationStatus,
  PreparationStation,
  PreparationStatus,
  ReturnKind,
  WaiterOrderDetail,
} from './order.model.js'
import { MAX_LINE_QUANTITY, getWaiterOrder } from './order.repository.js'
import {
  assertReturnAllowed, assertReturnRulesCurrent, isReturnMismatch, mayDecideReturn, readReturnAuthority, requireReturnKind,
  returnDenied, type ReturnDecision,
} from './order-returns.js'
import { readSeats } from './pending-order.repository.js'
import { readReadyCancelApproval } from './ready-cancel-approval.js'
import { createCancellationNotification } from './staff-notification.repository.js'

/**
 * Module Phục vụ 5 — sửa số lượng và hủy món trên một đơn ĐÃ GỬI.
 *
 * Ba luật của module này, và lý do từng luật:
 *
 * 1. **Sửa số lượng chỉ khi quầy chưa nhận phiếu.** Module 4 nhận việc theo
 *    PHIẾU (một phiếu cho mỗi quầy của một đơn), không theo từng dòng, nên mức
 *    chi tiết thật sự có là "phiếu của quầy mang dòng này còn SUBMITTED hay
 *    không". Sau khi phiếu được ACCEPTED, người ở Bar đã bắt đầu làm theo con
 *    số in trên phiếu; sửa con số đó ở database không đổi được việc đã làm.
 * 2. Q19: hủy trực tiếp ghi yêu cầu và quyết định cùng giao dịch.
 *    Giữ luồng duyệt cho máy cũ và các yêu cầu đang chờ.
 * 3. **Không bao giờ DELETE một dòng đơn.** Hủy cộng vào `cancelled_quantity`
 *    và để lại một dòng lịch sử. Một hoá đơn mà dòng món biến mất là một hoá
 *    đơn không đối chiếu được với phiếu đã in ở quầy.
 *
 * Món đã READY có đường riêng: mặc định từ chối, và chỉ đi được khi người yêu
 * cầu xác nhận ghi hao. Luồng cũ vẫn kiểm tra `order.cancel.ready`.
 *
 * Q35 (25/12/2026): quán bật `readyNeedsApproval` thì hủy trực tiếp một món ĐÃ
 * LÀM XONG chỉ có hiệu lực ngay với người duyệt (`mayDecideReadyWaste`). Người
 * khác bấm hủy thì yêu cầu nằm lại PENDING, món vẫn tính tiền tới khi có quyết
 * định. Món chưa làm xong không đổi gì. Quán chưa bật thì mọi thứ như cũ.
 *
 * Đợt 4 (29/12/2026): quán bật "Leader duyệt đơn" thì luật ở `order-returns.ts` thay cho cả ba đoạn trên: chỉ leader của khu
 * hoặc quản lý quyết định, không sửa số lượng đơn đã gửi, và người quyết phải nói món đang ra sao.
 */

export interface AdjustLineInput {
  orderId: number
  lineNo: number
  expectedLineVersion: number
  quantity: number
  reason?: string
  idempotencyKey: string
}

export interface RequestCancellationInput extends ReturnDecision {
  direct?: boolean
  orderId: number
  lineNo: number
  expectedLineVersion: number
  quantity: number
  reason: string
  /** Bắt buộc `true` khi món đã READY/COLLECTED: xác nhận rằng đây là ghi hao. */
  acknowledgeWaste?: boolean
  idempotencyKey: string
}

export interface DecideCancellationInput extends ReturnDecision {
  cancellationId: number
  decision: 'APPROVED' | 'REJECTED'
  expectedVersion: number
  note?: string
  idempotencyKey: string
  /**
   * `true` khi lời gọi đến từ một quyết định CẢ NHÓM. Nhóm tự gửi MỘT thông
   * báo cho cả đơn; không tắt ở đây thì một lần duyệt bốn dòng sẽ đổ bốn tin
   * giống nhau vào chuông của Phục vụ.
   */
  suppressNotification?: boolean
}

export interface CancellationQueueEntry {
  cancellationId: number
  /**
   * Mã nhóm của một lần "Hủy đơn?"; `null` khi đây là yêu cầu lẻ của một món.
   * Màn duyệt gom các dòng cùng `groupId` vào MỘT thẻ.
   */
  groupId: number | null
  status: CancellationStatus
  policy: CancellationPolicy
  version: number
  visitId: number
  tableCodes: string[]
  /** 22/12/2026: tên nhóm khu Social (`tableCodes` lúc đó chỉ là SOCIAL); `null` với bàn thường. */
  socialLabel: string | null
  orderId: number
  visitSequence: number
  lineNo: number
  itemName: string
  variantDisplayName: string
  station: PreparationStation
  ticketStatusAtRequest: PreparationStatus
  quantity: number
  unitPriceVnd: number
  amountVnd: number
  reason: string
  requestedByUserId: number
  requestedByDisplayName: string
  requestedAt: string
  decidedByUserId: number | null
  decidedByDisplayName: string | null
  decidedAt: string | null
  decisionNote: string | null
  /**
   * Yêu cầu đang chờ nhưng không duyệt được nữa: món đã thu tiền, hoặc bàn đã đóng. Chỉ còn cách từ chối để đóng lại.
   */
  blockedReason: 'PAID' | 'VISIT_CLOSED' | null
  /** Món bán theo gì; "chai còn nguyên" chỉ chọn được với `BOTTLE`. */
  unitCode: MenuUnitCode
  /** Món ra sao, do người quyết định chọn; `null` khi chưa quyết hoặc quyết theo luật cũ. */
  returnKind: ReturnKind | null
  /** Chính người đang xem quyết được yêu cầu này không. */
  canDecide: boolean
  /** Được chọn "Lỗi của quán" không. */
  mayUseVenueFault: boolean
}

export interface CancellationQueueView {
  status: CancellationStatus
  pendingCount: number
  /** Số yêu cầu đang chờ mà chính người đang xem quyết định được. */
  decidableCount: number
  /** Người đang xem có được quyết định yêu cầu hủy món đã làm xong không. */
  canDecideReadyWaste: boolean
  /** Quán bật leader duyệt: người quyết phải chọn món đang ra sao. */
  returnKindRequired: boolean
  entries: CancellationQueueEntry[]
}

export interface CancellationDecisionResult {
  cancellationId: number
  status: CancellationStatus
  version: number
  order: WaiterOrderDetail
}

interface VisitRow extends RowDataPacket {
  id: number
  ended_at: Date | string | null
  paid_marked_at: Date | string | null
}

interface LockedLineRow extends RowDataPacket {
  line_id: number
  order_id: number
  visit_id: number
  line_no: number
  item_name: string
  item_code: string
  variant_display_name: string
  preparation_station: PreparationStation
  unit_code: MenuUnitCode
  unit_price_vnd: string | number
  quantity: number
  cancelled_quantity: number
  version: number
  ticket_id: number | null
  ticket_status: PreparationStatus | null
  ticket_item_count: number | null
  pending_cancellation_id: number | null
}

interface CancellationRow extends RowDataPacket {
  id: number
  visit_id: number
  order_id: number
  group_id: number | null
  line_id: number
  line_no: number
  quantity: number
  reason: string
  policy: CancellationPolicy
  return_kind: ReturnKind | null
  unit_code: MenuUnitCode
  waste_quantity: number
  status: CancellationStatus
  station: PreparationStation
  ticket_status_at_request: PreparationStatus
  requested_by_user_id: number
  requested_by_display_name: string
  requested_at: Date | string
  decided_by_user_id: number | null
  decided_by_display_name: string | null
  decided_at: Date | string | null
  decision_note: string | null
  version: number
  unit_price_vnd: string | number
  item_name: string
  variant_display_name: string
  visit_sequence: number
  table_codes: string | null
  social_label: string | null
  visit_closed?: number
  line_paid?: number
}

export const MAX_CANCELLATION_REASON_LENGTH = 200
export const MAX_DECISION_NOTE_LENGTH = 200

function isoDateTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(`${value}Z`)
  return date.toISOString()
}

function money(value: string | number, field: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new AppError(500, 'ORDER_AMOUNT_UNREADABLE', 'Không đọc được số tiền của đơn.', { field })
  }
  return parsed
}

/**
 * Khóa theo đúng một thứ tự: visits → sales_orders → sales_order_lines →
 * preparation_tickets.
 *
 * Cùng thứ tự mà `createWaiterOrder` dùng. Hai đường ghi khóa ngược thứ tự nhau
 * là cách sinh deadlock giữa một lần gửi đơn và một lần sửa số lượng của cùng
 * một bàn.
 */
async function lockVisitForOrder(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  visitId: number,
  requireOpen = true,
): Promise<VisitRow> {
  const [rows] = await connection.execute<VisitRow[]>(
    `SELECT id, ended_at, paid_marked_at FROM visits
     WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, visitId],
  )
  const visit = rows[0]
  if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy Phiên bàn trong địa điểm này.')
  if (requireOpen) assertVisitAdjustable(visit)
  return visit
}

function assertVisitAdjustable(visit: VisitRow): void {
  if (visit.ended_at !== null) throw new AppError(409, 'VISIT_CLOSED', 'Phiên bàn đã kết thúc.')
  if (visit.paid_marked_at !== null) {
    throw new AppError(
      409,
      'VISIT_NOT_ORDERABLE',
      'Phiên bàn đang chờ hoàn tất thanh toán. Liên hệ Thu ngân để điều chỉnh.',
    )
  }
}

// Bill và điều chỉnh cùng khóa lượt. Đọc khóa để thấy cả bill vừa commit
// trong lúc chờ, kể cả khi transaction đã có snapshot trước đó.
async function lockMutableOrder(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  orderId: number,
  // Từ chối một yêu cầu hủy không đổi đơn hay tiền, nên làm được cả khi bàn đã thu tiền hoặc đã đóng.
  requireOpen = true,
): Promise<VisitRow> {
  const params = [actor.organizationId, actor.venueId, orderId]
  const sql = 'SELECT visit_id FROM sales_orders WHERE organization_id = ? AND venue_id = ? AND id = ?'
  const [orders] = await connection.execute<RowDataPacket[]>(sql, params)
  if (!orders[0]) throw new AppError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn trong địa điểm này.')
  const visitId = Number(orders[0].visit_id)
  const visit = await lockVisitForOrder(connection, actor, visitId, requireOpen)
  const [current] = await connection.execute<RowDataPacket[]>(sql + ' FOR UPDATE', params)
  if (Number(current[0]?.visit_id) !== visitId) {
    throw new AppError(409, 'ORDER_MOVED', 'Đơn vừa chuyển bàn. Tải lại đơn rồi thử lại.')
  }
  return visit
}

/**
 * Chặn trả quá phần chưa thu tiền. Tách bill thì một món có thể mới thu một phần, phần chưa thu vẫn trả được. Không có `lineNo`
 * thì xét cả đơn, và một món đã thu là đủ để chặn.
 */
async function assertUnpaidQuantity(
  connection: PoolConnection, actor: AuthenticatedActor, orderId: number, paidMessage: string, lineNo?: number, quantity = 0,
): Promise<void> {
  const [sources] = await connection.execute<RowDataPacket[]>(
    `SELECT l.net_quantity, s.bill_id, ${billedQuantitySql('s')} AS quantity FROM sales_order_lines l
     JOIN bill_line_sources s ON s.venue_id = l.venue_id AND s.order_line_id = l.id
     JOIN bills b ON b.venue_id = s.venue_id AND b.id = s.bill_id
     WHERE l.venue_id = ? AND l.order_id = ?${lineNo === undefined ? '' : ' AND l.line_no = ?'} AND b.status = 'PAID'
     FOR SHARE`,
    [actor.venueId, orderId, ...(lineNo === undefined ? [] : [lineNo])],
  )
  // Phần đã hoàn tiền không còn nằm trên bill.
  const paid = sources.filter((row) => Number(row.quantity) > 0)
  if (!paid.length) return
  const billIds = [...new Set(paid.map((row) => Number(row.bill_id)))]
  if (lineNo === undefined) throw new AppError(409, 'ORDER_LINE_BILLED', paidMessage, { billIds })
  const returnableQuantity = Math.max(0,
    Number(paid[0]!.net_quantity) - paid.reduce((sum, row) => sum + Number(row.quantity), 0))
  if (quantity <= returnableQuantity) return
  throw new AppError(409, 'ORDER_LINE_BILLED',
    returnableQuantity ? `Món này đã thu tiền một phần. Chỉ còn trả được ${returnableQuantity}.` : paidMessage,
    { returnableQuantity, billIds })
}

/**
 * Trả đồ theo luật leader: nói "bill đã thu" trước khi nói bàn đã đóng, vì thu xong là bàn thường đóng luôn và người bấm cần biết
 * việc này thuộc về hoàn tiền, không phải về bàn.
 */
async function assertOrderReturnable(
  connection: PoolConnection, actor: AuthenticatedActor, orderId: number, visit: VisitRow, lineNo?: number, quantity?: number,
): Promise<void> {
  await assertUnpaidQuantity(
    connection, actor, orderId, 'Bill đã thu. Nhờ quản lý hoàn tiền món này.', lineNo, quantity)
  assertVisitAdjustable(visit)
}

/** Khoá một dòng đơn cùng đơn và phiếu của quầy. `condition` do chính module này viết. */
async function lockLine(connection: PoolConnection, condition: string, values: number[]): Promise<LockedLineRow> {
  const [rows] = await connection.execute<LockedLineRow[]>(
    `SELECT l.id AS line_id, l.order_id, o.visit_id, l.line_no, l.item_name, l.item_code, l.variant_display_name,
       l.preparation_station, l.unit_code, l.unit_price_vnd, l.quantity, l.cancelled_quantity, l.version,
       t.id AS ticket_id, t.status AS ticket_status, t.item_count AS ticket_item_count,
       (SELECT c.id FROM sales_order_cancellations c WHERE c.line_id = l.id AND c.status = 'PENDING')
         AS pending_cancellation_id
     FROM sales_order_lines l
     JOIN sales_orders o ON o.venue_id = l.venue_id AND o.id = l.order_id
     LEFT JOIN preparation_tickets t
       ON t.venue_id = l.venue_id AND t.order_id = l.order_id AND t.station = l.preparation_station
     WHERE ${condition}
     FOR UPDATE`,
    values,
  )
  if (!rows[0]) throw new AppError(404, 'ORDER_LINE_NOT_FOUND', 'Không tìm thấy dòng món trong đơn này.')
  return rows[0]
}

async function lockOrderLine(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  orderId: number,
  lineNo: number,
  // Số muốn hủy. Hủy món chỉ bị chặn ở phần bill đã thu: bill chưa thu sẽ bắt Thu ngân tính lại trước khi nhận tiền.
  // Vắng là sửa số lượng, vẫn bị chặn ngay khi món đã lên bill.
  returnQuantity?: number,
  leaderRules = false,
): Promise<LockedLineRow> {
  const visit = await lockMutableOrder(connection, actor, orderId, !leaderRules)
  if (leaderRules) await assertOrderReturnable(connection, actor, orderId, visit, lineNo, returnQuantity)
  const line = await lockLine(connection, 'l.venue_id = ? AND l.order_id = ? AND l.line_no = ?', [actor.venueId, orderId, lineNo])
  if (returnQuantity !== undefined) {
    await assertUnpaidQuantity(connection, actor, orderId, 'Món đã thu tiền. Không thể huỷ.', lineNo, returnQuantity)
    return line
  }
  const [sources] = await connection.execute<RowDataPacket[]>(
    // Không trừ phần đã hoàn: món từng lên bill thì không sửa số lượng nữa, dù đã hoàn hết.
    `SELECT s.bill_id FROM bill_line_sources s
     JOIN bills b ON b.venue_id = s.venue_id AND b.id = s.bill_id
     WHERE s.venue_id = ? AND s.order_line_id = ? AND b.status <> 'VOIDED'
     LIMIT 1 FOR UPDATE`,
    [actor.venueId, line.line_id],
  )
  if (sources.length) throw new AppError(409, 'ORDER_LINE_BILLED', 'Món đã lên bill. Không thể điều chỉnh.')
  return line
}

function assertLineVersion(line: LockedLineRow, expected: number): void {
  if (Number(line.version) !== expected) {
    throw new AppError(
      409,
      'ORDER_LINE_VERSION_CONFLICT',
      'Dòng món vừa thay đổi trên máy khác. Tải lại đơn rồi thử lại.',
      { lineNo: Number(line.line_no), currentVersion: Number(line.version) },
    )
  }
}

async function writeOperationLog(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: {
    action: string
    entityType: string
    entityId: number
    versionBefore: number | null
    versionAfter: number | null
    changes: unknown
    idempotencyKey: string
  },
): Promise<void> {
  await connection.execute(
    `INSERT INTO operation_log
       (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id, idempotency_key,
        action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
     VALUES (?, ?, 'USER', ?, ?, ?, ?, ?, ?, ?, ?, ?, CAST(? AS JSON), 'MANUAL', 0)`,
    [actor.organizationId, actor.venueId, actor.userId, actor.membershipId, actor.authSessionId ?? null,
      input.idempotencyKey, input.action, input.entityType, input.entityId,
      input.versionBefore, input.versionAfter, JSON.stringify([input.changes])],
  )
}

async function bumpVenueCursor(connection: PoolConnection, actor: AuthenticatedActor): Promise<void> {
  await connection.execute(
    `UPDATE venues SET change_seq = change_seq + 1, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND id = ?`,
    [actor.organizationId, actor.venueId],
  )
}

async function inTransaction<T>(
  transaction: PoolConnection | undefined,
  run: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  const connection = transaction ?? await databasePool.getConnection()
  const owns = transaction === undefined
  try {
    if (owns) await connection.beginTransaction()
    const result = await run(connection)
    if (owns) await connection.commit()
    return result
  } catch (error) {
    // Với transaction của middleware chống trùng, chính middleware rollback khi
    // response mang status lỗi — và nó rollback cả dòng `idempotency_keys`, nên
    // lần bấm lại sau khi sửa được xử lý như một yêu cầu mới.
    if (owns) await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    if (owns) connection.release()
  }
}

/**
 * Sửa số lượng một dòng món.
 *
 * Mở cửa sổ hẹp một cách có chủ ý: phiếu của quầy còn SUBMITTED, dòng chưa có
 * phần nào bị hủy, và không có yêu cầu hủy đang chờ. Ngoài cửa sổ đó, con đường
 * giảm số lượng là hủy món.
 */
export async function adjustOrderLineQuantity(
  actor: AuthenticatedActor,
  input: AdjustLineInput,
  transaction?: PoolConnection,
): Promise<WaiterOrderDetail> {
  return inTransaction(transaction, async (connection) => {
    const line = await lockOrderLine(connection, actor, input.orderId, input.lineNo)
    if (await readReturnAuthority(actor, connection)) {
      throw new AppError(409, 'ORDER_LINE_ADJUST_NEEDS_RETURN',
        'Đơn đã gửi không sửa số lượng được. Muốn bớt thì xin trả món, muốn thêm thì gọi đơn mới.')
    }
    assertLineVersion(line, input.expectedLineVersion)

    if (line.pending_cancellation_id !== null) {
      throw new AppError(
        409,
        'ORDER_LINE_CANCELLATION_PENDING',
        'Dòng món đang chờ phê duyệt hủy. Chờ quyết định trước khi sửa số lượng.',
        { cancellationId: Number(line.pending_cancellation_id) },
      )
    }
    if (Number(line.cancelled_quantity) > 0) {
      throw new AppError(
        409,
        'ORDER_LINE_PARTIALLY_CANCELLED',
        'Dòng món đã có phần bị hủy. Gọi thêm bằng một đơn mới thay vì sửa dòng này.',
      )
    }
    if (line.ticket_status !== 'SUBMITTED') {
      // Đây là chốt của yêu cầu "chỉ sửa khi ticket line chưa ACCEPTED". Module 4
      // nhận việc theo phiếu, nên mức chi tiết là phiếu của quầy mang dòng này.
      throw new AppError(
        409,
        'ORDER_LINE_ALREADY_ACCEPTED',
        'Quầy đã nhận phiếu cho món này. Gửi yêu cầu hủy để người có quyền phê duyệt.',
        { station: line.preparation_station, ticketStatus: line.ticket_status },
      )
    }

    const previousQuantity = Number(line.quantity)
    if (previousQuantity === input.quantity) {
      // Không có gì đổi: không tăng version, không ghi lịch sử, không đẩy con
      // trỏ realtime. Một dòng lịch sử "3 → 3" chỉ làm loãng nhật ký.
      return getWaiterOrder(actor, input.orderId)
    }
    const unitPriceVnd = money(line.unit_price_vnd, 'unit_price_vnd')
    const deltaItems = input.quantity - previousQuantity
    const deltaAmount = deltaItems * unitPriceVnd

    await connection.execute(
      `UPDATE sales_order_lines SET quantity = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND version = ?`,
      [input.quantity, Number(line.line_id), Number(line.version)],
    )
    await connection.execute(
      `UPDATE sales_orders
       SET item_count = item_count + ?, total_amount_vnd = total_amount_vnd + ?,
           version = version + 1, updated_at = UTC_TIMESTAMP(3)
       WHERE venue_id = ? AND id = ?`,
      [deltaItems, deltaAmount, actor.venueId, input.orderId],
    )
    if (line.ticket_id !== null) {
      await connection.execute(
        `UPDATE preparation_tickets
         SET item_count = item_count + ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
         WHERE venue_id = ? AND id = ? AND status = 'SUBMITTED'`,
        [deltaItems, actor.venueId, Number(line.ticket_id)],
      )
    }
    await connection.execute(
      `INSERT INTO sales_order_line_changes
         (organization_id, venue_id, order_id, line_id, line_no, change_kind, quantity_before, quantity_after,
          cancelled_before, cancelled_after, amount_delta_vnd, reason, actor_user_id, actor_membership_id)
       VALUES (?, ?, ?, ?, ?, 'QUANTITY_ADJUSTED', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [actor.organizationId, actor.venueId, input.orderId, Number(line.line_id), input.lineNo,
        previousQuantity, input.quantity, Number(line.cancelled_quantity), Number(line.cancelled_quantity),
        deltaAmount, input.reason ?? null, actor.userId, actor.membershipId],
    )
    await writeOperationLog(connection, actor, {
      action: 'SALES_ORDER_LINE_ADJUSTED',
      entityType: 'sales_order_line',
      entityId: Number(line.line_id),
      versionBefore: Number(line.version),
      versionAfter: Number(line.version) + 1,
      idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'sales_order_line_adjusted',
        orderId: input.orderId,
        lineNo: input.lineNo,
        itemCode: line.item_code,
        station: line.preparation_station,
        quantityBefore: previousQuantity,
        quantityAfter: input.quantity,
        amountDeltaVnd: deltaAmount,
        // Lý do là ô gõ tự do; chỉ ghi nó CÓ hay KHÔNG. Nội dung nằm ở
        // `sales_order_line_changes.reason`, nơi truy được mà không đổ vào cột
        // chi tiết của màn nhật ký.
        hasReason: Boolean(input.reason),
      },
    })
    await bumpVenueCursor(connection, actor)
    return getWaiterOrder(actor, input.orderId, connection)
  })
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ER_DUP_ENTRY'
}

/**
 * Ai được quyết định việc bỏ một món đã làm xong: có cả quyền duyệt hủy lẫn quyền ghi hao. Mặc định là Chủ quán và Admin có
 * quyền sửa (migration 0040); Thu ngân có `order.cancel.approve` nhưng không có `order.cancel.ready` nên không nằm trong đó.
 */
async function mayDecideReadyWaste(actor: AuthenticatedActor): Promise<boolean> {
  return await hasPermission(actor, 'order.cancel.approve') && await hasPermission(actor, 'order.cancel.ready')
}

/** Hủy trực tiếp dùng cùng nhật ký và cập nhật phiếu như quyết định duyệt. */
export async function requestOrderLineCancellation(
  actor: AuthenticatedActor,
  input: RequestCancellationInput,
  transaction?: PoolConnection,
): Promise<{ cancellationId: number; status: CancellationStatus; policy: CancellationPolicy; version: number }> {
  return inTransaction(transaction, async (connection) => {
    const authority = await readReturnAuthority(actor, connection)
    assertReturnRulesCurrent(authority, input.returnKind)
    const line = await lockOrderLine(connection, actor, input.orderId, input.lineNo, input.quantity, authority !== null)
    if (input.direct && !await hasPermission(actor, 'order.cancel.request')
      && !await hasPermission(actor, `preparation.${line.preparation_station.toLowerCase()}.transition`)) {
      throw new AppError(403, 'ORDER_CANCEL_STATION_DENIED', 'Bạn không được hủy món của trạm này.')
    }
    assertLineVersion(line, input.expectedLineVersion)
    const remaining = Number(line.quantity) - Number(line.cancelled_quantity)
    if (input.quantity > remaining) {
      throw new AppError(
        409,
        'ORDER_LINE_QUANTITY_EXCEEDED',
        'Số lượng yêu cầu hủy vượt phần còn lại của dòng món.',
        { lineNo: input.lineNo, remainingQuantity: remaining },
      )
    }
    const ticketStatus: PreparationStatus = line.ticket_status ?? 'SUBMITTED'
    const madeAlready = ticketStatus === 'READY' || ticketStatus === 'COLLECTED'
    const approvalOn = await readReadyCancelApproval(actor, connection)
    const policy: CancellationPolicy = input.direct || approvalOn || authority
      ? (await resolveCancellationWaste(connection, actor, line, input.quantity)).policy
      : madeAlready ? 'READY_WASTE' : 'STANDARD'
    // Người quyết được mà không nói món ra sao (bản web cũ, màn Bar) thì yêu cầu nằm lại hàng chờ của chính họ.
    const applyNow = input.direct === true && (authority
      ? input.returnKind !== undefined && await mayDecideReturn(connection, actor, authority, Number(line.visit_id))
      : !(approvalOn && policy === 'READY_WASTE' && !await mayDecideReadyWaste(actor)))
    // Quán bật leader: người xin chỉ xin, người quyết mới nói món ra sao, nên không hỏi ghi hao ở bước này.
    if (madeAlready && !authority) {
      // Policy riêng cho món đã làm xong. Mặc định đường thường KHÔNG hủy được:
      // bỏ một ly đã pha là một lần ghi hao, và nó cần một quyền riêng cộng một
      // lần xác nhận rõ ràng, không phải cùng một cú bấm với "khách đổi ý".
      if (!input.direct && !approvalOn && !await hasPermission(actor, 'order.cancel.ready')) {
        throw new AppError(
          403,
          'ORDER_CANCEL_READY_DENIED',
          'Món đã làm xong. Chỉ người có quyền ghi hao mới yêu cầu hủy được.',
          { station: line.preparation_station, ticketStatus },
        )
      }
      if (input.acknowledgeWaste !== true) {
        throw new AppError(
          409,
          'ORDER_LINE_ALREADY_READY',
          'Món đã làm xong. Hủy nghĩa là ghi hao một phần đã pha — cần xác nhận rõ.',
          { station: line.preparation_station, ticketStatus },
        )
      }
    }

    try {
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO sales_order_cancellations
           (organization_id, venue_id, visit_id, order_id, line_id, line_no, quantity, reason, policy, status,
            station, ticket_status_at_request, requested_by_user_id, requested_by_membership_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, Number(line.visit_id), input.orderId, Number(line.line_id),
          input.lineNo, input.quantity, input.reason, policy, line.preparation_station, ticketStatus,
          actor.userId, actor.membershipId],
      )
      const cancellationId = Number(result.insertId)
      await writeOperationLog(connection, actor, {
        action: 'SALES_ORDER_CANCELLATION_REQUESTED',
        entityType: 'sales_order_cancellation',
        entityId: cancellationId,
        versionBefore: null,
        versionAfter: 1,
        idempotencyKey: input.idempotencyKey,
        changes: {
          type: 'sales_order_cancellation_requested',
          orderId: input.orderId,
          lineNo: input.lineNo,
          itemCode: line.item_code,
          station: line.preparation_station,
          quantity: input.quantity,
          policy,
          ticketStatus,
          // Lý do hủy nằm ở `sales_order_cancellations.reason` (người duyệt đọc
          // nguyên văn ở hàng chờ). Không chép vào nhật ký: đó là ô gõ tự do.
          hasReason: true,
        },
      })
      if (applyNow) {
        const decision = await decideOrderLineCancellation(actor, {
          cancellationId, decision: 'APPROVED', expectedVersion: 1,
          ...returnDecisionOf(input),
          idempotencyKey: input.idempotencyKey, suppressNotification: true,
        }, connection)
        return { cancellationId, status: decision.status, policy, version: decision.version }
      }
      await bumpVenueCursor(connection, actor)
      return { cancellationId, status: 'PENDING' as const, policy, version: 1 }
    } catch (error) {
      if (!isDuplicateKey(error)) throw error
      // `uq_sales_order_cancellations_open` chặn yêu cầu thứ hai trên cùng dòng.
      // Không chặn thì hai yêu cầu được duyệt hai lần và hủy gấp đôi số món.
      throw new AppError(
        409,
        'ORDER_CANCELLATION_PENDING',
        'Dòng món này đã có một yêu cầu hủy đang chờ phê duyệt.',
      )
    }
  })
}

async function lockCancellation(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  cancellationId: number,
): Promise<CancellationRow> {
  const [rows] = await connection.execute<CancellationRow[]>(
    `SELECT c.*, l.unit_price_vnd, l.item_name, l.variant_display_name, l.quantity AS line_quantity,
       l.cancelled_quantity AS line_cancelled_quantity, l.version AS line_version, o.visit_sequence
     FROM sales_order_cancellations c
     JOIN sales_order_lines l ON l.id = c.line_id
     JOIN sales_orders o ON o.venue_id = c.venue_id AND o.id = c.order_id
     WHERE c.organization_id = ? AND c.venue_id = ? AND c.id = ?
     FOR UPDATE`,
    [actor.organizationId, actor.venueId, cancellationId],
  )
  const row = rows[0]
  if (!row) {
    throw new AppError(404, 'ORDER_CANCELLATION_NOT_FOUND', 'Không tìm thấy yêu cầu hủy món trong địa điểm này.')
  }
  return row
}

async function resolveCancellationWaste(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  line: Pick<LockedLineRow, 'line_id' | 'ticket_id' | 'ticket_status'>,
  cancellationQuantity: number,
): Promise<{ policy: CancellationPolicy; wasteQuantity: number }> {
  if (line.ticket_id === null) return { policy: 'STANDARD', wasteQuantity: 0 }
  if (line.ticket_status === 'READY' || line.ticket_status === 'COLLECTED') {
    return { policy: 'READY_WASTE', wasteQuantity: cancellationQuantity }
  }
  const [rows] = await connection.execute<(RowDataPacket & { done_quantity: number })[]>(
    `SELECT done_quantity FROM preparation_line_progress
      WHERE organization_id = ? AND venue_id = ? AND ticket_id = ? AND line_id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, Number(line.ticket_id), Number(line.line_id)],
  )
  const wasteQuantity = Math.min(cancellationQuantity, Math.max(0, Number(rows[0]?.done_quantity ?? 0)))
  return { policy: wasteQuantity > 0 ? 'READY_WASTE' : 'STANDARD', wasteQuantity }
}

async function consumeCancelledProgress(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  line: LockedLineRow,
  /** Số đã làm còn lại sau khi bỏ món; trả về đúng số cũ nghĩa là không đổi gì. */
  doneAfter: (done: number) => number,
  cancellationId: number,
): Promise<void> {
  if (line.ticket_id === null) return
  const [rows] = await connection.execute<(RowDataPacket & { done_quantity: number; version: number })[]>(
    `SELECT done_quantity, version FROM preparation_line_progress
      WHERE organization_id = ? AND venue_id = ? AND ticket_id = ? AND line_id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, Number(line.ticket_id), Number(line.line_id)],
  )
  const progress = rows[0]
  if (!progress) return
  const before = Math.max(0, Number(progress.done_quantity))
  const after = Math.max(0, doneAfter(before))
  if (after === before) return
  const version = Number(progress.version) + 1
  await connection.execute(
    `UPDATE preparation_line_progress
        SET done_quantity = ?, version = ?, updated_by_user_id = ?, updated_by_membership_id = ?,
            updated_at = UTC_TIMESTAMP(3)
      WHERE organization_id = ? AND venue_id = ? AND ticket_id = ? AND line_id = ?`,
    [after, version, actor.userId, actor.membershipId, actor.organizationId, actor.venueId,
      Number(line.ticket_id), Number(line.line_id)],
  )
  await connection.execute(
    `INSERT INTO preparation_line_progress_events
      (organization_id, venue_id, ticket_id, line_id, station, line_no, quantity_before, quantity_after,
       progress_version, actor_user_id, actor_membership_id, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, Number(line.ticket_id), Number(line.line_id), line.preparation_station,
      Number(line.line_no), before, after, version, actor.userId, actor.membershipId, `cancel-${cancellationId}`],
  )
}

/** Bỏ `quantity` phần khỏi dòng đơn, đơn và phiếu của quầy sau khi việc trả đã được duyệt. Dòng đơn đang được khoá. */
async function applyApprovedReturn(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  line: LockedLineRow,
  /** `madeQuantity`: trong số trả có bao nhiêu phần quầy đã làm xong. */
  input: { cancellationId: number; quantity: number; madeQuantity: number; returnKind?: ReturnKind; note: string | null },
): Promise<void> {
  const { quantity, cancellationId } = input
  const remaining = Number(line.quantity) - Number(line.cancelled_quantity)
  const amountVnd = money(line.unit_price_vnd, 'unit_price_vnd') * quantity
  await connection.execute(
    `UPDATE sales_order_lines
     SET cancelled_quantity = cancelled_quantity + ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE id = ?`,
    [quantity, Number(line.line_id)],
  )
  // "Chưa pha": bỏ phần chưa làm trước, chỉ hạ số đã làm khi nó vượt phần còn lại. Các trường hợp khác bỏ phần đã làm.
  await consumeCancelledProgress(connection, actor, line, (done) => (input.returnKind === 'NOT_MADE'
    ? Math.min(done, remaining - quantity) : done - input.madeQuantity), cancellationId)
  await connection.execute(
    `UPDATE sales_orders
     SET cancelled_item_count = cancelled_item_count + ?, cancelled_amount_vnd = cancelled_amount_vnd + ?,
         version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE venue_id = ? AND id = ?`,
    [quantity, amountVnd, actor.venueId, Number(line.order_id)],
  )
  if (line.ticket_id !== null) {
    await connection.execute(
      `UPDATE preparation_tickets
       SET cancelled_item_count = cancelled_item_count + ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
       WHERE venue_id = ? AND id = ?`,
      [quantity, actor.venueId, Number(line.ticket_id)],
    )
    await queueCancelSlip(connection, actor, Number(line.ticket_id), cancellationId)
  }
  await connection.execute(
    `INSERT INTO sales_order_line_changes
       (organization_id, venue_id, order_id, line_id, line_no, change_kind, quantity_before, quantity_after,
        cancelled_before, cancelled_after, amount_delta_vnd, reason, cancellation_id,
        actor_user_id, actor_membership_id)
     VALUES (?, ?, ?, ?, ?, 'CANCELLATION_APPROVED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, Number(line.order_id), Number(line.line_id),
      Number(line.line_no), Number(line.quantity), Number(line.quantity),
      Number(line.cancelled_quantity), Number(line.cancelled_quantity) + quantity,
      -amountVnd, input.note, cancellationId, actor.userId, actor.membershipId],
  )
}

/**
 * Phần món của một lần hoàn tiền trên bill đã thu: quản lý quyết ngay nên ghi thẳng một lần trả đã duyệt. Yêu cầu đang chờ cho phần
 * chưa thu của cùng dòng (bill đã tách) không bị đụng tới. Bàn đã đóng vẫn hoàn được. Lượt khách phải đang được khoá.
 */
export async function returnPaidLine(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: { orderLineId: number; quantity: number; returnKind: ReturnKind; confirmMismatch: boolean; reason: string },
): Promise<number> {
  const line = await lockLine(connection, 'l.venue_id = ? AND l.id = ?', [actor.venueId, input.orderLineId])
  assertReturnAllowed({ isManager: true, ledZones: [] }, input, {
    itemName: line.item_name, unitCode: line.unit_code, lineNo: Number(line.line_no), ticketStatus: line.ticket_status,
  })
  const made = await resolveCancellationWaste(connection, actor, line, input.quantity)
  const wasted = input.returnKind === 'VENUE_FAULT'
  const [created] = await connection.execute<ResultSetHeader>(
    `INSERT INTO sales_order_cancellations
       (organization_id, venue_id, visit_id, order_id, line_id, line_no, quantity, reason, policy, return_kind, waste_quantity, status,
        station, ticket_status_at_request, requested_by_user_id, requested_by_membership_id, decided_by_user_id, decided_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
    [actor.organizationId, actor.venueId, Number(line.visit_id), Number(line.order_id), Number(line.line_id), Number(line.line_no),
      input.quantity, input.reason, wasted ? 'READY_WASTE' : 'STANDARD', input.returnKind, wasted ? input.quantity : 0,
      line.preparation_station, line.ticket_status ?? 'SUBMITTED', actor.userId, actor.membershipId, actor.userId],
  )
  await applyApprovedReturn(connection, actor, line, {
    cancellationId: created.insertId, quantity: input.quantity, madeQuantity: made.wasteQuantity, returnKind: input.returnKind, note: null,
  })
  return created.insertId
}

/**
 * Phê duyệt hoặc từ chối một yêu cầu hủy.
 *
 * Khi duyệt, dòng món, đơn và phiếu được cập nhật TRONG CÙNG transaction với
 * quyết định. Tách ra thì sẽ có một quyết định "đã duyệt" mà số món chưa đổi,
 * hoặc một đơn đã bớt tiền mà không có quyết định nào đứng sau.
 */
export async function decideOrderLineCancellation(
  actor: AuthenticatedActor,
  input: DecideCancellationInput,
  transaction?: PoolConnection,
): Promise<CancellationDecisionResult> {
  return inTransaction(transaction, async (connection) => {
    // Khóa Phiên và đơn TRƯỚC yêu cầu hủy, cùng thứ tự với gửi đơn và chốt bill. Khóa yêu cầu trước (nó kéo theo cả dòng
    // món) thì một lần duyệt và một lần chốt bill cùng lúc sẽ chờ chéo nhau.
    const [found] = await connection.execute<(RowDataPacket & { order_id: number; status: CancellationStatus })[]>(
      'SELECT order_id, status FROM sales_order_cancellations WHERE organization_id = ? AND venue_id = ? AND id = ?',
      [actor.organizationId, actor.venueId, input.cancellationId],
    )
    const authority = await readReturnAuthority(actor, connection)
    assertReturnRulesCurrent(authority, input.returnKind)
    if (found[0]?.status === 'PENDING') {
      // Theo luật leader, bàn đã đóng hay chưa được xét sau khi biết bill đã thu chưa (`assertOrderReturnable`).
      await lockMutableOrder(connection, actor, Number(found[0].order_id), input.decision === 'APPROVED' && !authority)
    }
    const cancellation = await lockCancellation(connection, actor, input.cancellationId)
    if (cancellation.status !== 'PENDING') {
      throw new AppError(
        409,
        'ORDER_CANCELLATION_ALREADY_DECIDED',
        'Yêu cầu hủy đã được quyết định trước đó.',
        { status: cancellation.status },
      )
    }
    if (Number(cancellation.version) !== input.expectedVersion) {
      throw new AppError(
        409,
        'ORDER_CANCELLATION_VERSION_CONFLICT',
        'Yêu cầu hủy vừa thay đổi. Tải lại hàng chờ rồi thử lại.',
        { currentVersion: Number(cancellation.version) },
      )
    }
    if (authority && !await mayDecideReturn(connection, actor, authority, Number(cancellation.visit_id))) throw returnDenied()
    if (authority && input.decision === 'REJECTED' && input.returnKind && input.returnKind !== 'MADE') {
      throw new AppError(400, 'INVALID_RETURN_KIND', 'Từ chối trả đồ chỉ đi với món đã pha hoặc đã mở.')
    }
    if (authority && input.decision === 'APPROVED') requireReturnKind(input.returnKind)
    // Đã pha hoặc đã mở thì khách vẫn trả tiền: đó là một lời từ chối, dù người quyết bấm từ nút nào.
    const decision = input.returnKind === 'MADE' ? 'REJECTED' : input.decision
    const note = input.note ?? (input.returnKind === 'MADE' ? MADE_NOTE : undefined)
    const assertMayDecide = async (policy: CancellationPolicy) => {
      if (authority || policy !== 'READY_WASTE' || !await readReadyCancelApproval(actor, connection)) return
      if (await mayDecideReadyWaste(actor)) return
      throw new AppError(
        403,
        'ORDER_CANCEL_READY_DENIED',
        'Món đã làm xong. Chỉ người có quyền duyệt hủy món đã làm xong mới quyết định được.',
      )
    }
    if (decision === 'REJECTED') {
      await assertMayDecide(cancellation.policy)
      await connection.execute(
        `UPDATE sales_order_cancellations
         SET status = 'REJECTED', return_kind = ?, decided_by_user_id = ?, decided_at = UTC_TIMESTAMP(3), decision_note = ?,
             version = version + 1, updated_at = UTC_TIMESTAMP(3)
         WHERE id = ? AND version = ?`,
        [input.returnKind ?? null, actor.userId, note ?? null, input.cancellationId, input.expectedVersion],
      )
      await writeOperationLog(connection, actor, {
        action: 'SALES_ORDER_CANCELLATION_REJECTED',
        entityType: 'sales_order_cancellation',
        entityId: input.cancellationId,
        versionBefore: input.expectedVersion,
        versionAfter: input.expectedVersion + 1,
        idempotencyKey: input.idempotencyKey,
        changes: {
          type: 'sales_order_cancellation_rejected',
          orderId: Number(cancellation.order_id),
          lineNo: Number(cancellation.line_no),
          quantity: Number(cancellation.quantity),
          policy: cancellation.policy,
          ...(input.returnKind ? { returnKind: input.returnKind } : {}),
          requestedByUserId: Number(cancellation.requested_by_user_id),
          hasNote: Boolean(input.note),
        },
      })
      if (input.suppressNotification !== true) {
        await createCancellationNotification(connection, actor, {
          targetUserId: Number(cancellation.requested_by_user_id),
          visitId: Number(cancellation.visit_id),
          orderId: Number(cancellation.order_id),
          cancellationGroupId: null,
          cancellationId: input.cancellationId,
          decision: 'REJECTED',
          lineCount: 1,
          quantity: Number(cancellation.quantity),
          wasteQuantity: 0,
          amountVnd: money(cancellation.unit_price_vnd, 'unit_price_vnd') * Number(cancellation.quantity),
          reason: cancellation.reason,
          decisionNote: note ?? null,
          decidedByUserId: actor.userId,
        })
      }
      await bumpVenueCursor(connection, actor)
      return {
        cancellationId: input.cancellationId,
        status: 'REJECTED' as const,
        version: input.expectedVersion + 1,
        order: await getWaiterOrder(actor, Number(cancellation.order_id), connection),
      }
    }

    const quantity = Number(cancellation.quantity)
    const line = await lockOrderLine(
      connection, actor, Number(cancellation.order_id), Number(cancellation.line_no), quantity, authority !== null)
    const remaining = Number(line.quantity) - Number(line.cancelled_quantity)
    if (quantity > remaining) {
      // Số lượng dòng có thể đã bị giảm sau khi yêu cầu được gửi. Duyệt mù sẽ
      // hủy nhiều hơn số món đang có trên đơn.
      throw new AppError(
        409,
        'ORDER_LINE_QUANTITY_EXCEEDED',
        'Phần còn lại của dòng món nhỏ hơn số lượng xin hủy. Yêu cầu cần được gửi lại.',
        { remainingQuantity: remaining, requestedQuantity: quantity },
      )
    }
    const unitPriceVnd = money(line.unit_price_vnd, 'unit_price_vnd')
    const amountVnd = unitPriceVnd * quantity
    const made = await resolveCancellationWaste(connection, actor, line, quantity)
    let waste = made
    if (authority) {
      assertReturnAllowed(authority, input, {
        itemName: line.item_name, unitCode: line.unit_code, lineNo: Number(line.line_no), ticketStatus: line.ticket_status,
      })
      waste = input.returnKind === 'VENUE_FAULT'
        ? { policy: 'READY_WASTE', wasteQuantity: quantity } : { policy: 'STANDARD', wasteQuantity: 0 }
    }
    // Tính lại lúc duyệt: món có thể vừa làm xong trong lúc yêu cầu nằm chờ.
    await assertMayDecide(waste.policy)

    await connection.execute(
      `UPDATE sales_order_cancellations
       SET status = 'APPROVED', policy = ?, waste_quantity = ?, return_kind = ?, decided_by_user_id = ?, decided_at = UTC_TIMESTAMP(3), decision_note = ?,
           version = version + 1, updated_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND version = ?`,
      [waste.policy, waste.wasteQuantity, input.returnKind ?? null, actor.userId, input.note ?? null, input.cancellationId, input.expectedVersion],
    )
    await applyApprovedReturn(connection, actor, line, {
      cancellationId: input.cancellationId, quantity, madeQuantity: made.wasteQuantity,
      ...(input.returnKind ? { returnKind: input.returnKind } : {}), note: input.note ?? null,
    })
    await writeOperationLog(connection, actor, {
      action: 'SALES_ORDER_CANCELLATION_APPROVED',
      entityType: 'sales_order_cancellation',
      entityId: input.cancellationId,
      versionBefore: input.expectedVersion,
      versionAfter: input.expectedVersion + 1,
      idempotencyKey: input.idempotencyKey,
      changes: {
        type: 'sales_order_cancellation_approved',
        orderId: Number(cancellation.order_id),
        lineNo: Number(cancellation.line_no),
        itemCode: line.item_code,
        station: line.preparation_station,
        quantity,
        policy: waste.policy,
        wasteQuantity: waste.wasteQuantity,
        ticketStatus: line.ticket_status,
        ...(input.returnKind ? {
          returnKind: input.returnKind, confirmedMismatch: isReturnMismatch(input.returnKind, line.ticket_status),
        } : {}),
        amountDeltaVnd: -amountVnd,
        // Q19 cho phép người xử lý tự xác nhận hủy.
        requestedByUserId: Number(cancellation.requested_by_user_id),
        hasNote: Boolean(input.note),
      },
    })
    if (input.suppressNotification !== true) {
      await createCancellationNotification(connection, actor, {
        targetUserId: Number(cancellation.requested_by_user_id),
        visitId: Number(cancellation.visit_id),
        orderId: Number(cancellation.order_id),
        cancellationGroupId: null,
        cancellationId: input.cancellationId,
        decision: 'APPROVED',
        lineCount: 1,
        quantity,
        wasteQuantity: waste.wasteQuantity,
        amountVnd,
        reason: cancellation.reason,
        decisionNote: input.note ?? null,
        decidedByUserId: actor.userId,
      })
    }
    await bumpVenueCursor(connection, actor)
    return {
      cancellationId: input.cancellationId,
      status: 'APPROVED' as const,
      version: input.expectedVersion + 1,
      order: await getWaiterOrder(actor, Number(cancellation.order_id), connection),
    }
  })
}

const MADE_NOTE = 'Món đã pha hoặc đã mở, khách vẫn trả tiền.'

const returnDecisionOf = ({ returnKind, confirmMismatch }: ReturnDecision): ReturnDecision => ({
  ...(returnKind === undefined ? {} : { returnKind }),
  ...(confirmMismatch === undefined ? {} : { confirmMismatch }),
})

/** Được mở hàng chờ trả đồ: người có quyền duyệt hủy như trước, và khi quán bật leader thì cả leader đang giữ khu. */
export async function mayOpenCancellations(actor: AuthenticatedActor): Promise<boolean> {
  if (await hasPermission(actor, 'order.cancel.approve')) return true
  const authority = await readReturnAuthority(actor)
  return authority !== null && (authority.isManager || authority.ledZones.length > 0)
}

/** Hàng chờ phê duyệt. Người có `order.cancel.approve` thấy hết; leader chỉ thấy yêu cầu của khu mình (route canh cửa vào). */
export async function listCancellations(
  actor: AuthenticatedActor,
  query: { status: CancellationStatus; limit: number },
): Promise<CancellationQueueView> {
  const authority = await readReturnAuthority(actor)
  const canDecideReadyWaste = authority
    ? authority.isManager || authority.ledZones.length > 0
    : !await readReadyCancelApproval(actor) || await mayDecideReadyWaste(actor)
  const inLedZones = `EXISTS (SELECT 1 FROM table_allocations za
     JOIN dining_tables zt ON zt.venue_id = za.venue_id AND zt.id = za.table_id
     JOIN zones z ON z.venue_id = zt.venue_id AND z.id = zt.zone_id
     WHERE za.venue_id = c.venue_id AND za.visit_id = c.visit_id AND za.kind = 'USAGE' AND za.released_at IS NULL
       AND z.code IN (${(authority?.ledZones ?? []).map(() => '?').join(', ')}))`
  const onlyZones = authority && !authority.isManager && !await hasPermission(actor, 'order.cancel.approve')
    ? authority.ledZones : []
  const [rows] = await databasePool.execute<CancellationRow[]>(
    `SELECT c.id, c.visit_id, c.order_id, c.group_id, c.line_id, c.line_no, c.quantity, c.reason, c.policy, c.status,
       c.station, c.ticket_status_at_request, c.requested_by_user_id, c.requested_at,
       c.decided_by_user_id, c.decided_at, c.decision_note, c.version,
       ru.display_name AS requested_by_display_name, du.display_name AS decided_by_display_name,
       l.unit_price_vnd, l.unit_code, l.item_name, l.variant_display_name, o.visit_sequence, c.return_kind,
       (SELECT GROUP_CONCAT(DISTINCT dt.code ORDER BY dt.code SEPARATOR ',')
          FROM table_allocations ta
          JOIN dining_tables dt ON dt.organization_id = ta.organization_id AND dt.venue_id = ta.venue_id
           AND dt.id = ta.table_id
          WHERE ta.organization_id = c.organization_id AND ta.venue_id = c.venue_id
            AND ta.visit_id = c.visit_id AND ta.kind = 'USAGE' AND ta.released_at IS NULL) AS table_codes,
       ${socialLabelSql('c.venue_id', 'c.visit_id')} AS social_label,
       (v.ended_at IS NOT NULL) AS visit_closed,
       (v.paid_marked_at IS NOT NULL OR (
          SELECT SUM(${billedQuantitySql('s')}) + c.quantity FROM bill_line_sources s JOIN bills b ON b.venue_id = s.venue_id AND b.id = s.bill_id
           WHERE s.venue_id = c.venue_id AND s.order_line_id = c.line_id AND b.status = 'PAID') > l.net_quantity) AS line_paid
     FROM sales_order_cancellations c
     JOIN sales_order_lines l ON l.id = c.line_id
     JOIN sales_orders o ON o.venue_id = c.venue_id AND o.id = c.order_id
     JOIN visits v ON v.venue_id = o.venue_id AND v.id = o.visit_id
     JOIN users ru ON ru.id = c.requested_by_user_id
     LEFT JOIN users du ON du.id = c.decided_by_user_id
     WHERE c.organization_id = ? AND c.venue_id = ? AND c.status = ?${onlyZones.length ? ` AND ${inLedZones}` : ''}
     ORDER BY c.requested_at DESC, c.id DESC
     LIMIT ?`,
    [actor.organizationId, actor.venueId, query.status, ...onlyZones, query.limit],
  )
  const [pending] = await databasePool.execute<RowDataPacket[]>(
    `SELECT COUNT(*) AS total, COALESCE(SUM(c.policy = 'READY_WASTE'), 0) AS waste,
       ${authority?.ledZones.length ? `COALESCE(SUM(${inLedZones}), 0)` : '0'} AS led
     FROM sales_order_cancellations c
     WHERE c.organization_id = ? AND c.venue_id = ? AND c.status = 'PENDING'${onlyZones.length ? ` AND ${inLedZones}` : ''}`,
    [...(authority?.ledZones ?? []), actor.organizationId, actor.venueId, ...onlyZones],
  )
  const seats = authority ? await readSeats(actor, [...new Set(rows.map((row) => Number(row.visit_id)))], databasePool) : null
  const canDecide = (row: CancellationRow): boolean => {
    if (!authority) return canDecideReadyWaste || row.policy !== 'READY_WASTE'
    return authority.isManager
      || (seats?.get(Number(row.visit_id)) ?? []).some((seat) => authority.ledZones.includes(seat.zone_code))
  }
  const pendingCount = Number(pending[0]?.total ?? 0)
  return {
    status: query.status,
    pendingCount,
    decidableCount: !authority ? pendingCount - (canDecideReadyWaste ? 0 : Number(pending[0]?.waste ?? 0))
      : authority.isManager ? pendingCount : Number(pending[0]?.led ?? 0),
    canDecideReadyWaste,
    returnKindRequired: authority !== null,
    entries: rows.map((row): CancellationQueueEntry => {
      const unitPriceVnd = money(row.unit_price_vnd, 'unit_price_vnd')
      return {
        cancellationId: Number(row.id),
        /**
         * Mã nhóm khi yêu cầu này thuộc một lần "Hủy đơn?"; `null` khi nó là
         * yêu cầu lẻ của một món. Màn duyệt gom các dòng cùng nhóm vào MỘT
         * thẻ và quyết định một lần.
         */
        groupId: row.group_id === null ? null : Number(row.group_id),
        status: row.status,
        policy: row.policy,
        version: Number(row.version),
        visitId: Number(row.visit_id),
        tableCodes: row.table_codes ? row.table_codes.split(',') : [],
        socialLabel: row.social_label,
        orderId: Number(row.order_id),
        visitSequence: Number(row.visit_sequence),
        lineNo: Number(row.line_no),
        itemName: row.item_name,
        variantDisplayName: row.variant_display_name,
        station: row.station,
        ticketStatusAtRequest: row.ticket_status_at_request,
        quantity: Number(row.quantity),
        unitPriceVnd,
        amountVnd: unitPriceVnd * Number(row.quantity),
        reason: row.reason,
        requestedByUserId: Number(row.requested_by_user_id),
        requestedByDisplayName: row.requested_by_display_name,
        requestedAt: isoDateTime(row.requested_at),
        decidedByUserId: row.decided_by_user_id === null ? null : Number(row.decided_by_user_id),
        decidedByDisplayName: row.decided_by_display_name,
        decidedAt: row.decided_at === null ? null : isoDateTime(row.decided_at),
        decisionNote: row.decision_note,
        blockedReason: row.status !== 'PENDING' ? null
          : Number(row.line_paid) ? 'PAID' : Number(row.visit_closed) ? 'VISIT_CLOSED' : null,
        unitCode: row.unit_code,
        returnKind: row.return_kind,
        canDecide: canDecide(row),
        mayUseVenueFault: authority?.isManager ?? false,
      }
    }),
  }
}

export { MAX_LINE_QUANTITY }

/* ---------------------- Module Phục vụ (v1.1) — hủy cả đơn ---------------- */

export interface RequestOrderCancellationInput extends ReturnDecision {
  direct?: boolean
  orderId: number
  reason: string
  /**
   * Bắt buộc `true` khi đơn còn món đã READY/COLLECTED. Không có nó thì yêu
   * cầu bị từ chối kèm danh sách món sẽ phải ghi hao, để Phục vụ nhìn thấy
   * TRƯỚC khi gửi chứ không phải sau khi đã nói với khách là xong.
   */
  acknowledgeWaste?: boolean
  idempotencyKey: string
}

export interface OrderCancellationRequestResult {
  groupId: number
  orderId: number
  /** Số dòng món đã gửi yêu cầu. */
  lineCount: number
  /** Số phần phải ghi hao nếu được duyệt; 0 nghĩa là không món nào đã làm xong. */
  wasteQuantity: number
  totalQuantity: number
  amountVnd: number
  /** Số phần đã làm xong còn chờ người duyệt; phần còn lại của `totalQuantity` đã hủy xong. */
  pendingQuantity: number
}

interface OrderLineForCancellationRow extends RowDataPacket {
  line_id: number
  line_no: number
  item_name: string
  item_code: string
  variant_display_name: string
  preparation_station: PreparationStation
  unit_price_vnd: string | number
  quantity: number
  cancelled_quantity: number
  ticket_id: number | null
  ticket_status: PreparationStatus | null
  pending_cancellation_id: number | null
}

/** Mỗi dòng giữ chính sách ghi hao riêng. Cả nhóm cùng thành công hoặc cùng rollback. */
export async function requestOrderCancellation(
  actor: AuthenticatedActor,
  input: RequestOrderCancellationInput,
  transaction?: PoolConnection,
): Promise<OrderCancellationRequestResult> {
  return inTransaction(transaction, async (connection) => {
    const authority = await readReturnAuthority(actor, connection)
    assertReturnRulesCurrent(authority, input.returnKind)
    const visit = await lockMutableOrder(connection, actor, input.orderId, !authority)
    if (authority) await assertOrderReturnable(connection, actor, input.orderId, visit)
    const visitId = Number(visit.id)
    const [lines] = await connection.execute<OrderLineForCancellationRow[]>(
      `SELECT l.id AS line_id, l.line_no, l.item_name, l.item_code, l.variant_display_name,
              l.preparation_station, l.unit_price_vnd, l.quantity, l.cancelled_quantity,
              t.id AS ticket_id, t.status AS ticket_status,
              (SELECT c.id FROM sales_order_cancellations c
                WHERE c.venue_id = l.venue_id AND c.line_id = l.id AND c.status = 'PENDING'
                LIMIT 1) AS pending_cancellation_id
         FROM sales_order_lines l
         LEFT JOIN preparation_tickets t
           ON t.venue_id = l.venue_id AND t.order_id = l.order_id AND t.station = l.preparation_station
        WHERE l.venue_id = ? AND l.order_id = ?
        ORDER BY l.line_no
        FOR UPDATE`,
      [actor.venueId, input.orderId],
    )

    if (input.direct && lines.some((line) => line.pending_cancellation_id !== null)) {
      throw new AppError(409, 'ORDER_CANCELLATION_PENDING', 'Đơn có yêu cầu hủy đang chờ. Kiểm tra từng món.')
    }
    const pending = lines.filter(
      (line) => line.pending_cancellation_id === null && Number(line.quantity) - Number(line.cancelled_quantity) > 0,
    )
    if (pending.length === 0) {
      throw new AppError(
        409,
        'ORDER_NOTHING_TO_CANCEL',
        'Đơn này không còn phần nào để hủy, hoặc mọi dòng đã có yêu cầu đang chờ duyệt.',
      )
    }

    const madeAlready = pending.filter((line) => line.ticket_status === 'READY' || line.ticket_status === 'COLLECTED')
    const approvalOn = await readReadyCancelApproval(actor, connection)
    if (madeAlready.length > 0 && !authority) {
      if (!input.direct && !approvalOn && !(await hasPermission(actor, 'order.cancel.ready'))) {
        throw new AppError(
          403,
          'ORDER_CANCEL_READY_DENIED',
          'Đơn có món đã làm xong. Chỉ người có quyền ghi hao mới xin hủy cả đơn được.',
          {
            wasteLines: madeAlready.map((line) => ({
              lineNo: Number(line.line_no),
              itemName: line.item_name,
              variantDisplayName: line.variant_display_name,
            })),
          },
        )
      }
      if (input.acknowledgeWaste !== true) {
        throw new AppError(
          409,
          'ORDER_CANCEL_NEEDS_WASTE_ACK',
          'Đơn có món đã làm xong. Hủy nghĩa là ghi hao phần đã pha — cần xác nhận rõ.',
          {
            wasteLines: madeAlready.map((line) => ({
              lineNo: Number(line.line_no),
              itemName: line.item_name,
              variantDisplayName: line.variant_display_name,
              quantity: Number(line.quantity) - Number(line.cancelled_quantity),
            })),
          },
        )
      }
    }

    // Q35: phần chưa làm hủy ngay, phần đã làm xong chờ duyệt. Hai phần là hai nhóm để người duyệt chỉ thấy đúng phần của họ.
    const holdAll = authority !== null
      && !(input.direct === true && input.returnKind !== undefined
        && await mayDecideReturn(connection, actor, authority, visitId))
    const holdReady = !authority && input.direct === true && approvalOn && !await mayDecideReadyWaste(actor)
    const now: PlannedLine[] = []
    const held: PlannedLine[] = []
    for (const line of pending) {
      const quantity = Number(line.quantity) - Number(line.cancelled_quantity)
      const ticketStatus: PreparationStatus = line.ticket_status ?? 'SUBMITTED'
      const policy: CancellationPolicy = approvalOn || authority
        ? (await resolveCancellationWaste(connection, actor, line, quantity)).policy
        : ticketStatus === 'READY' || ticketStatus === 'COLLECTED' ? 'READY_WASTE' : 'STANDARD'
      const planned = { line, quantity, ticketStatus, policy }
      if (holdAll || (holdReady && policy === 'READY_WASTE')) held.push(planned)
      else now.push(planned)
    }

    let wasteQuantity = 0
    const groupIds: number[] = []
    for (const lines of [now, held]) {
      if (!lines.length) continue
      const groupId = await insertCancellationGroup(connection, actor, input, visitId, lines)
      groupIds.push(groupId)
      if (input.direct && lines === now) {
        const decision = await applyOrderCancellationGroup(actor, {
          groupId, decision: 'APPROVED', ...returnDecisionOf(input), idempotencyKey: input.idempotencyKey,
        }, connection)
        wasteQuantity += decision.wasteQuantity
      } else {
        wasteQuantity += lines.reduce((sum, item) => sum + (item.policy === 'READY_WASTE' ? item.quantity : 0), 0)
        await bumpVenueCursor(connection, actor)
      }
    }
    const all = [...now, ...held]
    return {
      groupId: groupIds[0]!,
      orderId: input.orderId,
      lineCount: all.length,
      wasteQuantity,
      totalQuantity: all.reduce((sum, item) => sum + item.quantity, 0),
      amountVnd: all.reduce((sum, item) => sum + money(item.line.unit_price_vnd, 'unit_price_vnd') * item.quantity, 0),
      pendingQuantity: held.reduce((sum, item) => sum + item.quantity, 0),
    }
  })
}

interface PlannedLine {
  line: OrderLineForCancellationRow
  quantity: number
  ticketStatus: PreparationStatus
  policy: CancellationPolicy
}

/** Ghi các yêu cầu PENDING của một nhóm cùng một dòng nhật ký, trả về mã nhóm. */
async function insertCancellationGroup(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: RequestOrderCancellationInput,
  visitId: number,
  lines: readonly PlannedLine[],
): Promise<number> {
  let groupId: number | null = null
  for (const { line, quantity, ticketStatus, policy } of lines) {
    let insertedId: number
    try {
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO sales_order_cancellations
           (organization_id, venue_id, visit_id, order_id, group_id, line_id, line_no, quantity, reason, policy,
            status, station, ticket_status_at_request, requested_by_user_id, requested_by_membership_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, visitId, input.orderId, groupId, Number(line.line_id),
          Number(line.line_no), quantity, input.reason, policy, line.preparation_station, ticketStatus,
          actor.userId, actor.membershipId],
      )
      insertedId = Number(result.insertId)
    } catch (error) {
      if (!isDuplicateKey(error)) throw error
      // Một máy khác vừa xin hủy đúng dòng này giữa lúc ta đang đọc. Khóa
      // dòng đã giữ phần lớn trường hợp; đây là lưới cuối, và câu trả lời
      // đúng là nói ra chứ không lặng lẽ bỏ qua một món.
      throw new AppError(
        409,
        'ORDER_CANCELLATION_PENDING',
        'Một món trong đơn vừa có yêu cầu hủy từ máy khác. Tải lại đơn rồi thử lại.',
      )
    }
    // Dòng đầu tiên đặt tên cho cả nhóm: nhóm luôn truy ngược được về yêu
    // cầu đã sinh ra nó, và không cần thêm một sequence nào.
    if (groupId === null) {
      groupId = insertedId
      await connection.execute('UPDATE sales_order_cancellations SET group_id = ? WHERE id = ?', [groupId, groupId])
    }
  }
  const createdGroupId = groupId as unknown as number
  await writeOperationLog(connection, actor, {
    action: 'SALES_ORDER_CANCELLATION_REQUESTED',
    entityType: 'sales_order_cancellation',
    entityId: createdGroupId,
    versionBefore: null,
    versionAfter: 1,
    idempotencyKey: input.idempotencyKey,
    changes: {
      type: 'sales_order_cancellation_requested',
      scope: 'ORDER',
      orderId: input.orderId,
      groupId: createdGroupId,
      lineCount: lines.length,
      totalQuantity: lines.reduce((sum, item) => sum + item.quantity, 0),
      wasteQuantity: lines.reduce((sum, item) => sum + (item.policy === 'READY_WASTE' ? item.quantity : 0), 0),
      amountVnd: lines.reduce(
        (sum, item) => sum + money(item.line.unit_price_vnd, 'unit_price_vnd') * item.quantity, 0,
      ),
      hasReason: true,
    },
  })
  return createdGroupId
}

export interface DecideOrderCancellationInput extends ReturnDecision {
  groupId: number
  decision: Exclude<CancellationStatus, 'PENDING'>
  note?: string
  idempotencyKey: string
}

export interface OrderCancellationDecisionResult {
  groupId: number
  status: Exclude<CancellationStatus, 'PENDING'>
  /** Số yêu cầu con đã quyết định trong lần bấm này. */
  decidedCount: number
  order: WaiterOrderDetail
}

/**
 * Duyệt (hoặc từ chối) CẢ NHÓM bằng một lần bấm.
 *
 * Thu ngân nhìn thấy một thẻ "Đơn 2 · A3 · 4 món" và quyết định một lần. Bắt
 * họ bấm bốn lần cho một quyết định là mời họ bấm nhầm ba lần đầu và bỏ sót
 * lần thứ tư.
 *
 * Mỗi dòng con vẫn đi qua `decideOrderLineCancellation`, nên mọi luật của
 * đường từng dòng — khóa dòng món, kiểm số lượng còn lại, ghi nhật ký, cập
 * nhật tổng đơn — chạy y hệt. Hàm này chỉ là một vòng lặp trong CÙNG một
 * transaction: duyệt nửa đơn rồi hỏng là trạng thái không ai giải thích được.
 *
 * Dòng con nào đã được quyết định trước đó thì bỏ qua, không làm hỏng cả
 * nhóm: người duyệt hoàn toàn có thể đã xử lý lẻ một món trước khi mở thẻ này.
 */
export async function decideOrderCancellationGroup(
  actor: AuthenticatedActor,
  input: DecideOrderCancellationInput,
  transaction?: PoolConnection,
): Promise<OrderCancellationDecisionResult> {
  const { groupId, status, decidedCount, order } = await applyOrderCancellationGroup(actor, input, transaction)
  return { groupId, status, decidedCount, order }
}

async function applyOrderCancellationGroup(
  actor: AuthenticatedActor,
  input: DecideOrderCancellationInput,
  transaction?: PoolConnection,
): Promise<OrderCancellationDecisionResult & { wasteQuantity: number }> {
  return inTransaction(transaction, async (connection) => {
    // Cùng thứ tự khóa với quyết định từng món: Phiên và đơn trước, yêu cầu sau.
    const [found] = await connection.execute<(RowDataPacket & { order_id: number })[]>(
      `SELECT order_id FROM sales_order_cancellations
       WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND status = 'PENDING' LIMIT 1`,
      [actor.organizationId, actor.venueId, input.groupId],
    )
    // Luật leader xét bàn đã đóng ở từng dòng, sau khi biết bill đã thu chưa.
    const authority = await readReturnAuthority(actor, connection)
    if (found[0]) {
      await lockMutableOrder(connection, actor, Number(found[0].order_id), input.decision === 'APPROVED' && !authority)
    }
    const decision = input.returnKind === 'MADE' ? 'REJECTED' : input.decision
    const [rows] = await connection.execute<
      (RowDataPacket & {
        id: number
        version: number
        order_id: number
        visit_id: number
        quantity: number
        policy: CancellationPolicy
        reason: string
        requested_by_user_id: number
        unit_price_vnd: string | number
      })[]
    >(
      `SELECT c.id, c.version, c.order_id, c.visit_id, c.quantity, c.policy, c.reason,
              c.requested_by_user_id, l.unit_price_vnd
         FROM sales_order_cancellations c
         JOIN sales_order_lines l ON l.id = c.line_id
        WHERE c.organization_id = ? AND c.venue_id = ? AND c.group_id = ? AND c.status = 'PENDING'
        ORDER BY c.id
        FOR UPDATE`,
      [actor.organizationId, actor.venueId, input.groupId],
    )
    if (rows.length === 0) {
      throw new AppError(
        409,
        'ORDER_CANCELLATION_ALREADY_DECIDED',
        'Yêu cầu hủy đơn này đã được quyết định trước đó.',
      )
    }
    const first = rows[0]
    if (!first) throw new AppError(409, 'ORDER_CANCELLATION_ALREADY_DECIDED', 'Yêu cầu hủy đơn đã được quyết định.')
    const orderId = Number(first.order_id)
    for (const row of rows) {
      await decideOrderLineCancellation(
        actor,
        {
          cancellationId: Number(row.id),
          decision: input.decision,
          expectedVersion: Number(row.version),
          ...(input.note === undefined ? {} : { note: input.note }),
          ...returnDecisionOf(input),
          // Mã chống trùng của từng dòng phải KHÁC nhau: cùng một mã cho bốn
          // lệnh ghi khác nhau sẽ bị lớp idempotency coi là một lần lặp lại và
          // ba dòng sau lặng lẽ không chạy.
          idempotencyKey: `${input.idempotencyKey}:${row.id}`,
          // Cả nhóm là MỘT quyết định, nên nó gửi MỘT thông báo ở dưới.
          suppressNotification: true,
        },
        connection,
      )
    }

    // Thông báo của cả nhóm: cộng lại từ chính những dòng vừa quyết định, chứ
    // không đọc lại đơn. Đọc lại đơn sẽ trả về trạng thái SAU khi hủy, và con
    // số trong tin phải là con số đã bị hủy.
    const quantity = rows.reduce((total, row) => total + Number(row.quantity), 0)
    const [wasteRows] = await connection.execute<(RowDataPacket & { total: number | string })[]>(
      `SELECT COALESCE(SUM(waste_quantity), 0) AS total
         FROM sales_order_cancellations
        WHERE organization_id = ? AND venue_id = ? AND group_id = ?`,
      [actor.organizationId, actor.venueId, input.groupId],
    )
    const wasteQuantity = decision === 'APPROVED' ? Number(wasteRows[0]?.total ?? 0) : 0
    const amountVnd = rows.reduce(
      (total, row) => total + money(row.unit_price_vnd, 'unit_price_vnd') * Number(row.quantity),
      0,
    )
    await createCancellationNotification(connection, actor, {
      targetUserId: Number(first.requested_by_user_id),
      visitId: Number(first.visit_id),
      orderId,
      cancellationGroupId: input.groupId,
      cancellationId: null,
      decision,
      lineCount: rows.length,
      quantity,
      wasteQuantity,
      amountVnd,
      reason: first.reason,
      decisionNote: input.note ?? (input.returnKind === 'MADE' ? MADE_NOTE : null),
      decidedByUserId: actor.userId,
    })

    return {
      groupId: input.groupId,
      status: decision,
      wasteQuantity,
      decidedCount: rows.length,
      order: await getWaiterOrder(actor, orderId, connection),
    }
  })
}
