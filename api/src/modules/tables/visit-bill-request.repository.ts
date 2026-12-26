/**
 * 26/12/2026 — "Báo tính tiền": Phục vụ báo cho Thu ngân biết khách của một bàn muốn trả tiền (migration 0103).
 *
 * Báo gắn với LƯỢT KHÁCH, như dấu "đang gọi món" (0042): ai gọi món được thì báo được và bỏ báo của người khác được. Nó
 * chỉ là lời nhắn, không xuất hoá đơn và không đụng tới tiền, nên không ghi `operation_log`.
 *
 * Báo tự mất khi bàn gọi thêm món (`clearBillRequest`, trong transaction tạo đơn) và khi bàn trả đủ tiền (`settleVisit`).
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { assertBottleMinimum } from '../bottle-events/bottle-event.repository.js'
import { bumpVenueChangeSequence } from './waiter-visit-phase.repository.js'

interface RequestableVisitRow extends RowDataPacket {
  ended_at: Date | string | null
  paid_marked_at: Date | string | null
  bill_requested_at: Date | string | null
}

/**
 * Báo tính tiền. Trả `true` khi báo vừa xuất hiện, tức là khi các máy khác cần tải lại.
 *
 * Đã có người báo thì giữ nguyên người và giờ đầu tiên: Thu ngân xếp bàn theo giờ báo, bấm lại không được làm khách xuống cuối hàng.
 */
export async function requestBill(actor: AuthenticatedActor, visitId: number): Promise<boolean> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<RequestableVisitRow[]>(
      `SELECT ended_at, paid_marked_at, bill_requested_at FROM visits
        WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, visitId],
    )
    const visit = rows[0]
    if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt khách.')
    if (visit.ended_at !== null) throw new AppError(409, 'VISIT_CLOSED', 'Lượt khách đã kết thúc.')
    if (visit.paid_marked_at !== null) throw new AppError(409, 'VISIT_ALREADY_PAID', 'Bàn này đã thanh toán.')
    const [items] = await connection.execute<RowDataPacket[]>(
      `SELECT 1 FROM sales_orders AS o
         JOIN sales_order_lines AS l ON l.venue_id = o.venue_id AND l.order_id = o.id
        WHERE o.venue_id = ? AND o.visit_id = ? AND l.net_quantity > 0
        LIMIT 1`,
      [actor.venueId, visitId],
    )
    if (!items[0]) {
      throw new AppError(409, 'VISIT_HAS_NO_ITEMS', 'Bàn chưa có món nào để tính tiền.')
    }
    // Đọc trên chính kết nối này: mượn thêm từ `databasePool` lúc đang giữ khoá là đường dẫn tới chờ nhau mãi.
    await assertBottleMinimum(actor, visitId, connection)
    const changed = visit.bill_requested_at === null
    if (changed) {
      await connection.execute(
        `UPDATE visits SET bill_requested_at = UTC_TIMESTAMP(3), bill_requested_by_user_id = ?
          WHERE organization_id = ? AND venue_id = ? AND id = ?`,
        [actor.userId, actor.organizationId, actor.venueId, visitId],
      )
      await bumpVenueChangeSequence(connection, actor)
    }
    await connection.commit()
    return changed
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/** Xoá báo trong transaction của người gọi. Trả `true` khi vừa có báo để xoá. */
export async function clearBillRequest(
  connection: PoolConnection, actor: AuthenticatedActor, visitId: number,
): Promise<boolean> {
  const [result] = await connection.execute<ResultSetHeader>(
    `UPDATE visits SET bill_requested_at = NULL, bill_requested_by_user_id = NULL
      WHERE organization_id = ? AND venue_id = ? AND id = ? AND bill_requested_at IS NOT NULL`,
    [actor.organizationId, actor.venueId, visitId],
  )
  return result.affectedRows > 0
}

/** Bỏ báo, của ai cũng được. Không còn báo, hoặc lượt đã đóng, thì là một no-op im lặng. */
export async function withdrawBillRequest(actor: AuthenticatedActor, visitId: number): Promise<boolean> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const cleared = await clearBillRequest(connection, actor, visitId)
    if (cleared) await bumpVenueChangeSequence(connection, actor)
    await connection.commit()
    return cleared
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}
