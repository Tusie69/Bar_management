/**
 * Danh bạ khách hàng cho Trang Quản trị (`/admin/customers`).
 *
 * Màn này trước đây chỉ chạy ở mock mode vì backend chưa có hai endpoint
 * `searchCustomers` / `getCustomer`. File này cung cấp chúng.
 *
 * Nguyên tắc riêng của module khách hàng:
 * - KHÔNG BAO GIỜ trả số điện thoại đầy đủ. Chỉ `phone_last3` và một chuỗi đã
 *   che sẵn ở server. Xem số thật là một hành động riêng, có audit (TU-35).
 * - `display_name` do lễ tân nhập tay nên có thể lẫn số điện thoại; đi qua
 *   `redactPhoneNumbersInNote` giống các module khác.
 * - Hồ sơ đã `MERGED` hoặc `ANONYMIZED` không nằm trong danh sách tìm kiếm.
 */
import type { RowDataPacket } from 'mysql2/promise'
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { env } from '../../config/env.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { normalizeSearchText } from '../../lib/search-text.js'
import { redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import { netCapturedSql } from '../bills/refund-sql.js'
import { listBookingsByCustomer, type BookingView } from '../bookings/booking.repository.js'
import { socialVisitSql } from '../tables/social-table.js'
import { revealPhoneNumber } from '../bookings/phone-security.js'
import type { GuestMix } from './guest-mix.js'

/** Số dòng tối đa của danh sách tìm kiếm, khớp mock (60). */
const SEARCH_LIMIT = 60
/** Khi lọc theo nhóm khách, danh sách là kết quả cần dùng chứ không chỉ để tìm một người. Khớp `customers-page.tsx`. */
const GROUP_SEARCH_LIMIT = 500
/** Số lượt ghé / booking gần nhất trả về trong hồ sơ, khớp mock (25). */
const HISTORY_LIMIT = 25

export interface CustomerSummaryView {
  id: number
  displayName: string
  phoneLast3: string | null
  phoneMasked: string | null
  visitCount: number
  lastVisitAt: string | null
  /** Tiền đã thu, gồm VAT và làm tròn; `null` khi chưa có bill nào đã thu. Vắng khi người xem không có `report.read`. */
  totalSpentVnd?: number | null
}

/** Bốn nhóm lọc được. Khách NNN chưa rõ nhóm không thuộc nhóm nào. */
export type CustomerGuestGroup = Exclude<keyof GuestMix, 'foreignUnknown' | 'asianDetail'>

const GROUP_COLUMN: Record<CustomerGuestGroup, string> = {
  local: 'guests_local', russian: 'guests_russian', european: 'guests_european', asian: 'guests_asian',
}

export function isCustomerGuestGroup(value: unknown): value is CustomerGuestGroup {
  return typeof value === 'string' && Object.hasOwn(GROUP_COLUMN, value)
}

/** Một món khách đã gọi trong lượt, đã trừ phần huỷ. Tên lấy từ đơn lúc gửi, không phải menu hiện tại. */
export interface OrderedItemView {
  name: string
  variantName: string
  quantity: number
}

export interface CustomerVisitView {
  id: number
  version: number
  origin: string
  customerId: number | null
  displayName: string
  phoneLast3: string | null
  guestCount: number
  startedAt: string
  endedAt: string | null
  endReason: string | null
  paidMarkedAt: string | null
  tableIds: number[]
  /** Lượt ở khu Social: `tableIds` là bàn ảo, không có trong danh mục bàn. */
  social: boolean
  groupId: number | null
  symbolNo: number | null
  reservationId: number | null
  businessDate: string
  note: string | null
  orderedItems: OrderedItemView[]
}

export interface CustomerProfileView extends CustomerSummaryView {
  version: number
  /**
   * Ghi chú hồ sơ khách chưa có cột trong schema (xem bảng `customers` ở
   * migration 0001). Trả `null` thay vì bịa dữ liệu; UI đã có nhánh "chưa có
   * ghi chú" và nút sửa bị vô hiệu hoá ở chế độ HTTP.
   */
  notes: string | null
  createdAt: string
  visits30d: number
  visits90d: number
  averageParty: number | null
  /** Số lượt có tiền đã thu: mẫu số của `averageSpentVnd`. Vắng cùng `totalSpentVnd`. */
  paidVisitCount?: number
  averageSpentVnd?: number | null
  visitsByMonth: { month: string; count: number }[]
  visits: CustomerVisitView[]
  bookings: BookingView[]
}

function isoDateTime(value: Date | string): string {
  return (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
}

function dateOnly(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

function maskPhone(last3: string | null): string | null {
  return last3 ? `*******${last3}` : null
}

function customerName(value: string | null): string {
  return redactPhoneNumbersInNote(value) ?? 'Khách ẩn danh'
}

interface SummaryRow extends RowDataPacket {
  id: number
  display_name: string | null
  phone_last3: string | null
  version: number
  created_at: Date | string
  visit_count: number
  last_visit_at: Date | string | null
}

/**
 * Lượt ghé nhập sai (`ENTRY_ERROR`) không được tính vào số liệu khách: lễ tân
 * đã khai báo đó là một lượt không tồn tại.
 */
const countableVisit = `(v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR')`

const summarySelect = `SELECT c.id, c.display_name, c.phone_last3, c.version, c.created_at,
     COUNT(v.id) AS visit_count, MAX(v.started_at) AS last_visit_at
   FROM customers AS c
   LEFT JOIN visits AS v ON v.organization_id = c.organization_id AND v.venue_id = c.venue_id AND v.customer_id = c.id
     AND ${countableVisit}`

function toSummary(row: SummaryRow): CustomerSummaryView {
  return {
    id: Number(row.id),
    displayName: customerName(row.display_name),
    phoneLast3: row.phone_last3,
    phoneMasked: maskPhone(row.phone_last3),
    visitCount: Number(row.visit_count ?? 0),
    lastVisitAt: row.last_visit_at === null ? null : isoDateTime(row.last_visit_at),
  }
}

const summaryGroupBy = `GROUP BY c.id, c.display_name, c.phone_last3, c.version, c.created_at`

/**
 * Tiền đã thu theo khách, đã trừ tiền hoàn từng món. Cộng từ `bill_payments` CAPTURED: mỗi bill có đúng một lần thu và mỗi bill thuộc đúng một lượt,
 * nên không nối bàn hay cụm bàn vào đây (bàn ghép có nhiều dòng `table_allocations` cho một lượt và sẽ nhân tiền lên).
 */
async function spendByCustomer(
  actor: AuthenticatedActor, customerIds: number[],
): Promise<Map<number, { totalVnd: number; paidVisits: number }>> {
  if (customerIds.length === 0) return new Map()
  const [rows] = await databasePool.execute<(RowDataPacket & { customer_id: number; total_vnd: string; paid_visits: number })[]>(
    `SELECT v.customer_id, SUM(${netCapturedSql('p')}) AS total_vnd, COUNT(DISTINCT v.id) AS paid_visits
     FROM visits AS v
     JOIN bills AS b ON b.venue_id = v.venue_id AND b.visit_id = v.id
     JOIN bill_payments AS p ON p.venue_id = b.venue_id AND p.bill_id = b.id AND p.status = 'CAPTURED'
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.customer_id IN (${customerIds.map(() => '?').join(', ')})
       AND ${countableVisit}
     GROUP BY v.customer_id`,
    [actor.organizationId, actor.venueId, ...customerIds],
  )
  return new Map(rows.map((row) => [
    Number(row.customer_id), { totalVnd: Number(row.total_vnd), paidVisits: Number(row.paid_visits) },
  ]))
}

/** Món đã gọi của từng lượt, gộp các lần gọi lại cùng một món, bỏ phần đã huỷ. */
async function orderedItemsByVisit(actor: AuthenticatedActor, visitIds: number[]): Promise<Map<number, OrderedItemView[]>> {
  const items = new Map<number, OrderedItemView[]>(visitIds.map((id) => [id, []]))
  if (visitIds.length === 0) return items
  const [rows] = await databasePool.execute<
    (RowDataPacket & { visit_id: number; item_name: string; variant_display_name: string; quantity: string })[]
  >(
    `SELECT o.visit_id, l.item_name, l.variant_display_name, SUM(l.net_quantity) AS quantity
     FROM sales_orders AS o
     JOIN sales_order_lines AS l ON l.venue_id = o.venue_id AND l.order_id = o.id AND l.net_quantity > 0
     WHERE o.organization_id = ? AND o.venue_id = ? AND o.visit_id IN (${visitIds.map(() => '?').join(', ')})
     GROUP BY o.visit_id, l.menu_item_variant_id, l.item_name, l.variant_display_name
     ORDER BY o.visit_id, MIN(l.id)`,
    [actor.organizationId, actor.venueId, ...visitIds],
  )
  for (const row of rows) {
    items.get(Number(row.visit_id))?.push({
      name: row.item_name, variantName: row.variant_display_name, quantity: Number(row.quantity),
    })
  }
  return items
}

/**
 * Tìm khách theo tên (không dấu, không phân biệt hoa thường) hoặc ba số cuối
 * điện thoại. Query rỗng trả về những khách tới gần nhất.
 *
 * `guestGroup` giữ khách có ít nhất một lượt ghé có người của nhóm đó; lượt chưa phân loại (`NULL`) không khớp nhóm nào.
 */
export async function searchCustomers(
  actor: AuthenticatedActor,
  query: string,
  options: { guestGroup?: CustomerGuestGroup | null; includeSpend?: boolean } = {},
): Promise<CustomerSummaryView[]> {
  const trimmed = query.trim()
  const last3 = /^\d{3}$/.test(trimmed) ? trimmed : null
  const name = last3 === null && trimmed !== '' ? normalizeSearchText(trimmed) : null
  const inGroup = options.guestGroup
    ? `AND EXISTS (SELECT 1 FROM visits AS gv
         WHERE gv.organization_id = c.organization_id AND gv.venue_id = c.venue_id AND gv.customer_id = c.id
           AND gv.${GROUP_COLUMN[options.guestGroup]} > 0 AND (gv.end_reason IS NULL OR gv.end_reason <> 'ENTRY_ERROR'))`
    : ''
  const [rows] = await databasePool.execute<SummaryRow[]>(
    `${summarySelect}
     WHERE c.organization_id = ? AND c.venue_id = ? AND c.status = 'ACTIVE'
       AND (? IS NULL OR LOCATE(?, COALESCE(c.name_search, '')) > 0)
       AND (? IS NULL OR c.phone_last3 = ?)
       ${inGroup}
     ${summaryGroupBy}
     ORDER BY last_visit_at IS NULL, last_visit_at DESC, c.id DESC
     LIMIT ${options.guestGroup ? GROUP_SEARCH_LIMIT : SEARCH_LIMIT}`,
    [actor.organizationId, actor.venueId, name, name, last3, last3],
  )
  const customers = rows.map(toSummary)
  if (!options.includeSpend) return customers
  const spend = await spendByCustomer(actor, customers.map((customer) => customer.id))
  return customers.map((customer) => ({ ...customer, totalSpentVnd: spend.get(customer.id)?.totalVnd ?? null }))
}

interface VisitRow extends RowDataPacket {
  id: number
  version: number
  origin: string
  customer_id: number | null
  display_name: string | null
  phone_last3: string | null
  guest_count: number
  started_at: Date | string
  ended_at: Date | string | null
  end_reason: string | null
  paid_marked_at: Date | string | null
  business_date: Date | string
  note: string | null
  table_ids: string | null
  social: number
  group_id: number | null
  symbol_no: number | null
  reservation_id: number | null
}

function tableIds(value: string | null): number[] {
  if (!value) return []
  const ids = [...new Set(value.split(',').map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))]
  return ids.sort((left, right) => left - right)
}

function toVisit(row: VisitRow, orderedItems: OrderedItemView[]): CustomerVisitView {
  return {
    id: Number(row.id),
    version: Number(row.version),
    origin: row.origin,
    customerId: row.customer_id === null ? null : Number(row.customer_id),
    displayName: customerName(row.display_name),
    phoneLast3: row.phone_last3,
    guestCount: Number(row.guest_count),
    startedAt: isoDateTime(row.started_at),
    endedAt: row.ended_at === null ? null : isoDateTime(row.ended_at),
    endReason: row.end_reason,
    paidMarkedAt: row.paid_marked_at === null ? null : isoDateTime(row.paid_marked_at),
    tableIds: tableIds(row.table_ids),
    social: Number(row.social) === 1,
    groupId: row.group_id === null ? null : Number(row.group_id),
    symbolNo: row.symbol_no === null ? null : Number(row.symbol_no),
    reservationId: row.reservation_id === null ? null : Number(row.reservation_id),
    businessDate: dateOnly(row.business_date),
    note: redactPhoneNumbersInNote(row.note),
    orderedItems,
  }
}

/**
 * Hồ sơ một khách: số liệu tổng hợp, biểu đồ sáu tháng và lịch sử gần nhất.
 *
 * Thống kê và lịch sử chỉ tính trong quán của phiên đăng nhập.
 */
export async function getCustomerProfile(
  actor: AuthenticatedActor, id: number, options: { includeSpend?: boolean } = {},
): Promise<CustomerProfileView> {
  const [summaryRows] = await databasePool.execute<SummaryRow[]>(
    `${summarySelect}
     WHERE c.organization_id = ? AND c.venue_id = ? AND c.id = ?
     ${summaryGroupBy}`,
    [actor.organizationId, actor.venueId, id],
  )
  const summaryRow = summaryRows[0]
  if (!summaryRow) throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Không tìm thấy khách.')

  const [visitRows] = await databasePool.execute<VisitRow[]>(
    `SELECT v.id, v.version, v.origin, v.customer_id,
       COALESCE(v.contact_name, c.display_name) AS display_name, c.phone_last3,
       v.guest_count, v.started_at, v.ended_at, v.end_reason, v.paid_marked_at, v.business_date, v.note,
       GROUP_CONCAT(DISTINCT a.table_id) AS table_ids, ${socialVisitSql('v')} AS social,
       CASE WHEN COUNT(DISTINCT a.group_id) = 1 THEN MAX(a.group_id) END AS group_id,
       CASE WHEN COUNT(DISTINCT a.group_id) = 1 THEN MAX(g.symbol_no) END AS symbol_no,
       MIN(r.id) AS reservation_id
     FROM visits AS v
     LEFT JOIN customers AS c ON c.organization_id = v.organization_id AND c.venue_id = v.venue_id AND c.id = v.customer_id
     LEFT JOIN table_allocations AS a ON a.venue_id = v.venue_id AND a.visit_id = v.id AND a.kind = 'USAGE'
     LEFT JOIN table_groups AS g ON g.venue_id = v.venue_id AND g.id = a.group_id
     LEFT JOIN reservations AS r ON r.venue_id = v.venue_id AND r.visit_id = v.id
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.customer_id = ?
     GROUP BY v.id, v.version, v.origin, v.customer_id, v.contact_name, c.display_name, c.phone_last3,
       v.guest_count, v.started_at, v.ended_at, v.end_reason, v.paid_marked_at, v.business_date, v.note
     ORDER BY v.started_at DESC, v.id DESC
     LIMIT ${HISTORY_LIMIT}`,
    [actor.organizationId, actor.venueId, id],
  )

  const [statsRows] = await databasePool.execute<
    (RowDataPacket & { visits_30d: number | null; visits_90d: number | null; guest_sum: number | null; visit_total: number })[]
  >(
    `SELECT
       SUM(v.business_date > DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY)) AS visits_30d,
       SUM(v.business_date > DATE_SUB(CURRENT_DATE(), INTERVAL 90 DAY)) AS visits_90d,
       SUM(v.guest_count) AS guest_sum, COUNT(v.id) AS visit_total
     FROM visits AS v
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.customer_id = ? AND ${countableVisit}`,
    [actor.organizationId, actor.venueId, id],
  )
  const stats = statsRows[0]

  const [monthRows] = await databasePool.execute<(RowDataPacket & { month: string; visits: number })[]>(
    `SELECT DATE_FORMAT(v.business_date, '%Y-%m') AS month, COUNT(v.id) AS visits
     FROM visits AS v
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.customer_id = ? AND ${countableVisit}
       AND v.business_date >= DATE_SUB(DATE_FORMAT(CURRENT_DATE(), '%Y-%m-01'), INTERVAL 5 MONTH)
     GROUP BY month`,
    [actor.organizationId, actor.venueId, id],
  )
  const counted = new Map(monthRows.map((row) => [String(row.month), Number(row.visits)]))
  const now = new Date()
  const visitsByMonth: { month: string; count: number }[] = []
  for (let back = 5; back >= 0; back -= 1) {
    const point = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))
    const month = `${point.getUTCFullYear()}-${String(point.getUTCMonth() + 1).padStart(2, '0')}`
    visitsByMonth.push({ month, count: counted.get(month) ?? 0 })
  }

  const visitTotal = Number(stats?.visit_total ?? 0)
  const guestSum = Number(stats?.guest_sum ?? 0)
  const items = await orderedItemsByVisit(actor, visitRows.map((row) => Number(row.id)))
  const spend = options.includeSpend ? (await spendByCustomer(actor, [id])).get(id) : undefined
  return {
    ...toSummary(summaryRow),
    version: Number(summaryRow.version),
    notes: null,
    createdAt: isoDateTime(summaryRow.created_at),
    visits30d: Number(stats?.visits_30d ?? 0),
    visits90d: Number(stats?.visits_90d ?? 0),
    averageParty: visitTotal > 0 ? Math.round((guestSum / visitTotal) * 10) / 10 : null,
    visitsByMonth,
    ...(options.includeSpend ? {
      totalSpentVnd: spend?.totalVnd ?? null,
      paidVisitCount: spend?.paidVisits ?? 0,
      averageSpentVnd: spend ? Math.round(spend.totalVnd / spend.paidVisits) : null,
    } : {}),
    visits: visitRows.map((row) => toVisit(row, items.get(Number(row.id)) ?? [])),
    bookings: await listBookingsByCustomer(actor, id, HISTORY_LIMIT),
  }
}

/** Lý do mở số, khớp danh sách trong `web/src/components/reveal-phone.tsx`. */
export const CUSTOMER_PHONE_REVEAL_REASONS: ReadonlySet<string> = new Set(['CALLBACK', 'CONFIRM_BOOKING', 'SERVICE_ISSUE'])

/**
 * Số điện thoại đầy đủ của một hồ sơ khách, cho nút "Xem số" ở trang Khách
 * hàng. Số chỉ có ở dạng mã hoá (`phone_ciphertext`); mỗi lần mở ghi một dòng
 * CUSTOMER_PHONE_REVEAL vào nhật ký cùng lý do, giống đường mở số qua booking.
 * Quyền và hạn mức số lần do route kiểm.
 */
export async function revealCustomerPhone(actor: AuthenticatedActor, id: number, reason: string): Promise<string> {
  if (!CUSTOMER_PHONE_REVEAL_REASONS.has(reason)) {
    throw new AppError(422, 'INVALID_REVEAL_REASON', 'Lý do xem số điện thoại không hợp lệ.')
  }
  const [rows] = await databasePool.execute<(RowDataPacket & {
    phone_ciphertext: Buffer | null
    phone_key_id: number | null
  })[]>(
    `SELECT phone_ciphertext, phone_key_id FROM customers WHERE organization_id = ? AND venue_id = ? AND id = ?`,
    [actor.organizationId, actor.venueId, id],
  )
  const row = rows[0]
  if (!row) throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Không tìm thấy khách.')
  if (!row.phone_ciphertext || row.phone_key_id === null) {
    throw new AppError(422, 'CUSTOMER_PHONE_UNAVAILABLE', 'Khách này không có số điện thoại.')
  }
  const encryptionKeyId = env.phone.activeEncryptionKeyId
  const hmacKeyId = env.phone.activeHmacKeyId
  if (encryptionKeyId === undefined || hmacKeyId === undefined) {
    throw new AppError(503, 'PHONE_KEYS_UNAVAILABLE', 'Chức năng số điện thoại chưa được cấu hình.')
  }
  const phoneNumber = revealPhoneNumber(row.phone_ciphertext, Number(row.phone_key_id), {
    activeEncryptionKeyId: encryptionKeyId,
    encryptionKeys: env.phone.encryptionKeys,
    activeHmacKeyId: hmacKeyId,
    hmacKeys: env.phone.hmacKeys,
  })
  // Ghi nhật ký trước khi trả số: ghi hỏng thì không lộ số.
  await databasePool.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
       action, entity_type, entity_id, changes, reason_code, is_undoable)
     VALUES (?, ?, 'USER', ?, ?, ?, 'CUSTOMER_PHONE_REVEAL', 'customer', ?, ?, ?, 0)`,
    [
      actor.organizationId, actor.venueId, actor.userId, actor.membershipId, actor.authSessionId ?? null,
      id, JSON.stringify([{ type: 'phone_access', customerId: id }]), reason,
    ],
  )
  return phoneNumber
}
