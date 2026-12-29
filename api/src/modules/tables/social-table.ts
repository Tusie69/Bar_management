/**
 * Yêu cầu 22/12/2026 — bàn ảo SOCIAL (migration 0076): một `dining_tables` kind SOCIAL chứa không giới hạn nhóm khách
 * đứng. Mỗi nhóm là một `visits` có `social_no`, giữ bàn bằng một allocation `shared_table = 1`.
 *
 * Thứ tự khoá: lượt khách → bàn SOCIAL → `venues`. Mọi nhóm dùng chung một dòng bàn, nên mọi lệnh thêm, đóng, chuyển
 * nhóm đều khoá dòng đó TRƯỚC khi đụng `table_allocations`; khoá sau thì hai lệnh chờ chéo nhau ở khoảng trống chỉ mục.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { billedQuantitySql } from '../bills/refund-sql.js'

interface VenueScope {
  organizationId: number
  venueId: number
}

export function socialTableNotAssignable(): AppError {
  return new AppError(409, 'SOCIAL_TABLE_NOT_ASSIGNABLE', 'Dùng nút Thêm nhóm trong mục Khách đứng.')
}

/** Bàn SOCIAL chỉ nhận khách qua `/social/groups`; đặt, walk-in, chuyển, ghép, đổi chỗ, cấu hình đều từ chối. */
export function assertNotSocialTable(tables: readonly { kind: string }[]): void {
  if (tables.some((table) => table.kind === 'SOCIAL')) throw socialTableNotAssignable()
}

/** Điều kiện SQL: lượt `visit` đang (hoặc lúc đóng còn) là nhóm Social, chưa chuyển sang bàn thật. */
export function socialVisitSql(visit: string): string {
  return `(${visit}.social_no IS NOT NULL AND NOT EXISTS (SELECT 1 FROM table_allocations AS seat
    WHERE seat.venue_id = ${visit}.venue_id AND seat.visit_id = ${visit}.id AND seat.shared_table = 0))`
}

const ANONYMOUS_LABEL = 'Khách lẻ #'

/** Tên của nhóm trên mọi màn; nhóm không tên đọc theo số thứ tự trong ngày. */
export function socialLabel(guestName: string | null, socialNo: number): string {
  return guestName ?? `${ANONYMOUS_LABEL}${socialNo}`
}

/**
 * Biểu thức SQL cho `socialLabel` của lượt khách có mã `visitId`; `NULL` với khách ngồi bàn thật. Dành cho màn Bar, Bếp,
 * Phục vụ và duyệt hủy: mã bàn ở đó chỉ là SOCIAL, không đủ để biết mang cho ai. Có tên khách nên chỉ đọc, không ghi lại.
 */
export function socialLabelSql(venueId: string, visitId: string): string {
  return `(SELECT COALESCE(sv.contact_name, sc.display_name, CONCAT('${ANONYMOUS_LABEL}', sv.social_no))
    FROM visits AS sv
    LEFT JOIN customers AS sc ON sc.organization_id = sv.organization_id AND sc.venue_id = sv.venue_id AND sc.id = sv.customer_id
    WHERE sv.venue_id = ${venueId} AND sv.id = ${visitId} AND ${socialVisitSql('sv')})`
}

export interface SocialTableRow extends RowDataPacket {
  id: number
  status: 'ACTIVE' | 'RETIRED'
}

const supportedVenue = `EXISTS (SELECT 1 FROM venues v
  WHERE v.organization_id = dining_tables.organization_id AND v.id = dining_tables.venue_id
    AND v.code = 'MID9' AND v.status = 'ACTIVE')`

export async function assertSocialSupported(connection: PoolConnection, scope: VenueScope): Promise<void> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    "SELECT 1 FROM venues WHERE organization_id = ? AND id = ? AND code = 'MID9' AND status = 'ACTIVE'",
    [scope.organizationId, scope.venueId],
  )
  if (!rows.length) throw new AppError(403, 'SOCIAL_UNSUPPORTED', 'Quán này không hỗ trợ khách đứng.')
}

/** Bàn SOCIAL đang bật; `null` khi tắt. */
export async function findActiveSocialTable(
  scope: VenueScope, executor: { execute: typeof databasePool.execute } = databasePool,
): Promise<number | null> {
  const [rows] = await executor.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM dining_tables
     WHERE organization_id = ? AND venue_id = ? AND code = 'SOCIAL' AND kind = 'SOCIAL' AND status = 'ACTIVE' AND ${supportedVenue}`,
    [scope.organizationId, scope.venueId],
  )
  return rows[0] ? Number(rows[0].id) : null
}

/** Khoá bàn SOCIAL của quán; `null` khi quán chưa bật lần nào. */
export async function lockSocialTable(connection: PoolConnection, scope: VenueScope): Promise<SocialTableRow | null> {
  const [rows] = await connection.execute<SocialTableRow[]>(
    `SELECT id, status FROM dining_tables
     WHERE organization_id = ? AND venue_id = ? AND code = 'SOCIAL' AND kind = 'SOCIAL' AND ${supportedVenue} FOR UPDATE`,
    [scope.organizationId, scope.venueId],
  )
  return rows[0] ?? null
}

/** Nơi duy nhất ghi `shared_table = 1`; `kind = 'SOCIAL'` trong câu lệnh nên bàn thường không bao giờ nhận cờ này. */
export async function insertSocialAllocation(
  connection: PoolConnection,
  scope: VenueScope,
  input: { visitId: number; businessDate: string; createdByUserId: number; startsAt?: Date | string },
): Promise<number> {
  const [result] = await connection.execute<ResultSetHeader>(
    `INSERT INTO table_allocations
      (organization_id, venue_id, table_id, kind, shared_table, visit_id, starts_at, business_date, created_by_user_id)
     SELECT organization_id, venue_id, id, 'USAGE', 1, ?, COALESCE(?, UTC_TIMESTAMP(3)), ?, ?
     FROM dining_tables WHERE organization_id = ? AND venue_id = ? AND code = 'SOCIAL' AND kind = 'SOCIAL' AND status = 'ACTIVE' AND ${supportedVenue}`,
    [input.visitId, input.startsAt ?? null, input.businessDate, input.createdByUserId, scope.organizationId, scope.venueId],
  )
  return Number(result.insertId)
}

/** Còn món chưa lên bill (trừ món đã hủy) hoặc còn bill chưa thu. Cùng cách tính với `readBillableOrderLines` của bill. */
export function unpaidVisitSql(visit: string): string {
  return `(EXISTS (SELECT 1 FROM bills AS b
      WHERE b.venue_id = ${visit}.venue_id AND b.visit_id = ${visit}.id AND b.status = 'AWAITING_PAYMENT')
    OR EXISTS (SELECT 1 FROM sales_orders AS o
      JOIN sales_order_lines AS l ON l.venue_id = o.venue_id AND l.order_id = o.id
      WHERE o.venue_id = ${visit}.venue_id AND o.visit_id = ${visit}.id
        AND l.net_quantity > (SELECT IFNULL(SUM(${billedQuantitySql('s')}), 0) FROM bill_line_sources AS s
          JOIN bills AS sb ON sb.venue_id = s.venue_id AND sb.id = s.bill_id AND sb.status <> 'VOIDED'
          WHERE s.venue_id = l.venue_id AND s.order_line_id = l.id)))`
}

/**
 * Kiểm tra khoản chưa thu trước khi đóng lượt. Gọi khi đang giữ khoá lượt khách: đơn và bill đều khoá lượt khách khi ghi. Đọc bằng kết
 * nối riêng vì ảnh chụp dữ liệu của transaction này có từ trước lúc chờ khoá, không thấy đơn vừa lưu xong.
 */
export async function hasUnpaidItems(scope: VenueScope, visitId: number): Promise<boolean> {
  const [rows] = await committedReadPool.execute<RowDataPacket[]>(
    `SELECT 1 FROM visits AS v WHERE v.organization_id = ? AND v.venue_id = ? AND v.id = ? AND ${unpaidVisitSql('v')}`,
    [scope.organizationId, scope.venueId, visitId],
  )
  return rows.length > 0
}
