/**
 * NA-52: tra cứu khách hàng cho Lễ tân (`/api/v1/le-tan/khach-hang`).
 *
 * Khác với danh bạ Admin ở `customer-directory.repository.ts` theo ba điểm,
 * và ba điểm đó là toàn bộ lý do file này tồn tại thay vì thêm cờ vào file kia:
 *
 * 1. Trả SỐ ĐIỆN THOẠI ĐẦY ĐỦ. Danh bạ Admin cố ý không bao giờ trả số thật.
 *    Vì vậy mỗi lần trả số ở đây đều ghi `operation_log` TRƯỚC khi response ra
 *    khỏi hàm, trong cùng một transaction: không ghi được audit thì không trả
 *    số (fail closed), đúng tinh thần `revealBookingPhone` của TU-35.
 * 2. Không giới hạn ngày kinh doanh. Lễ tân tra MỌI ngày trước đó, nên không
 *    có tham số `businessDate` và không lọc theo ngày hiện tại. Ngày kinh doanh
 *    của một lượt luôn đọc từ cột `business_date` đã lưu, không tính lại.
 * 3. Response bị giới hạn bằng ALLOWLIST ba nhóm: tên khách, SĐT đầy đủ, lịch
 *    sử ngày giờ đặt/đến kèm bàn. Không phân hạng khách, không doanh thu,
 *    không ghi chú CRM, không số liệu phân tích. Các kiểu trả về dưới đây là
 *    bản hợp đồng đó; thêm một trường vào chúng là nới phạm vi dữ liệu.
 *
 * Lượt ĐẶT và lượt ĐẾN là hai nguồn dữ liệu riêng: `reservations` cho lượt đặt,
 * `visits` cho lượt thực sự đến. Một booking chưa check-in KHÔNG được coi là đã
 * đến, nên hàm này không suy ra lượt đến từ booking.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { env } from '../../config/env.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { normalizeSearchText } from '../../lib/search-text.js'
import { redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import { protectPhoneNumber, revealPhoneNumber, type PhoneKeyRing } from '../bookings/phone-security.js'
import { SHAREHOLDER_MANAGE_DENIED, updateReferrer } from '../referrers/referrer.repository.js'
import {
  ensureShareholderListed, findShareholderByName, hideShareholderEverywhere, insertShareholder, linkShareholder,
  renameListedShareholder, setCustomerShareholderFlag,
} from '../referrers/shareholder-list.js'

/** Số dòng mỗi trang. Lễ tân tra trên máy quầy nên trang nhỏ, cố định. */
export const LOOKUP_PAGE_SIZE = 20
/** Trần số lượt trong lịch sử một khách, để một khách quen không kéo nghìn dòng. */
const HISTORY_LIMIT = 200
/** Tổng số khách tối đa được đếm, giữ `COUNT(*)` khỏi quét vô hạn. */
const MAX_COUNTED = 500

/** Bàn của một lượt. Chỉ mã bàn — không trạng thái, không sơ đồ. */
export interface LookupTableView {
  id: number
  code: string
}

/** Một dòng lịch sử: đặt bàn hoặc đến quán, không bao giờ cả hai. */
export interface LookupHistoryEntry {
  /** `RESERVATION` = lượt đặt. `VISIT` = lượt thực sự đến quán (đã check-in). */
  kind: 'RESERVATION' | 'VISIT'
  /** Id của `reservations` hoặc `visits` tuỳ `kind`. */
  id: number
  /** Đọc từ cột `business_date` đã lưu, không tính lại từ giờ. */
  businessDate: string
  /** Giờ hẹn với lượt đặt, giờ VÀO quán (bắt đầu ngồi) với lượt đến. ISO-8601 UTC. */
  occurredAt: string
  /**
   * Yêu cầu 11/12: giờ RA quán của lượt đến (`visits.ended_at`), ISO-8601 UTC.
   * `null` khi khách còn đang ngồi, và luôn `null` với lượt đặt.
   */
  leftAt: string | null
  /**
   * Vì sao lượt đến kết thúc: `GUEST_LEFT` = Lễ tân bấm khách về,
   * `BUSINESS_DAY_END` = hệ thống tự đóng lúc hết ca (giờ ra không phải giờ
   * khách thật sự về), `MERGED` = gộp vào lượt khác. `null` khi chưa kết thúc.
   */
  leftReason: 'GUEST_LEFT' | 'BUSINESS_DAY_END' | 'MERGED' | null
  tables: LookupTableView[]
}

export interface LookupCustomerView {
  id: number
  name: string
  /** SĐT đầy đủ dạng E.164. Mỗi lần trường này có giá trị là một dòng audit. */
  phoneNumber: string | null
  /** Số lượt ĐẾN quán (không tính lượt khai là nhập sai). */
  visitCount: number
  /** Giờ hẹn của lượt ĐẶT gần nhất, `null` nếu khách chưa từng đặt. */
  lastReservationAt: string | null
  /** Giờ bắt đầu của lượt ĐẾN gần nhất, `null` nếu khách chưa từng đến. */
  lastVisitAt: string | null
  /** 12/12/2026: khách cổ đông (`customers.is_shareholder`). */
  isShareholder: boolean
  /** 12/12/2026: phiên bản hồ sơ, gửi lại khi Lễ tân sửa hồ sơ (chặn ghi đè máy khác). */
  version: number
}

export interface LookupSearchResult {
  page: number
  pageSize: number
  /** Trần `MAX_COUNTED`; `hasMore` nói còn trang sau hay không. */
  total: number
  hasMore: boolean
  items: LookupCustomerView[]
}

export interface LookupHistoryResult {
  customer: LookupCustomerView
  history: LookupHistoryEntry[]
}

function phoneKeyRing(): PhoneKeyRing {
  const encryptionKeyId = env.phone.activeEncryptionKeyId
  const hmacKeyId = env.phone.activeHmacKeyId
  if (encryptionKeyId === undefined || hmacKeyId === undefined) {
    throw new AppError(503, 'PHONE_KEYS_UNAVAILABLE', 'Chức năng số điện thoại chưa được cấu hình.')
  }
  return {
    activeEncryptionKeyId: encryptionKeyId,
    encryptionKeys: env.phone.encryptionKeys,
    activeHmacKeyId: hmacKeyId,
    hmacKeys: env.phone.hmacKeys,
  }
}

function isoDateTime(value: Date | string): string {
  return (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
}

function dateOnly(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

/**
 * Tên do Lễ tân nhập tay nên có thể lẫn số điện thoại của người khác; đi qua
 * cùng bộ lọc với mọi module khác.
 */
function customerName(value: string | null): string {
  return redactPhoneNumbersInNote(value) ?? 'Khách ẩn danh'
}

/**
 * Lượt khai là nhập sai không phải một lượt đến: Lễ tân đã nói nó không tồn tại.
 */
const countableVisit = `(v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR')`

interface LookupRow extends RowDataPacket {
  id: number
  display_name: string | null
  phone_ciphertext: Buffer | null
  phone_key_id: number | null
  visit_count: number | null
  last_reservation_at: Date | string | null
  last_visit_at: Date | string | null
  is_shareholder: number
  version: number
}

/**
 * Cột của một dòng kết quả. Hai câu truy vấn (tìm kiếm và chi tiết) dùng chung
 * để danh sách và hồ sơ không bao giờ lệch nhau về cách đếm.
 *
 * Số lượt, lịch sử và hồ sơ cùng thuộc quán của phiên đăng nhập.
 */
const lookupSelect = `SELECT c.id, c.display_name, c.phone_ciphertext, c.phone_key_id, c.is_shareholder, c.version,
    (SELECT COUNT(*) FROM visits AS v
      WHERE v.organization_id = c.organization_id AND v.venue_id = c.venue_id AND v.customer_id = c.id AND ${countableVisit}) AS visit_count,
    (SELECT MAX(r.expected_at) FROM reservations AS r
      WHERE r.organization_id = c.organization_id AND r.venue_id = c.venue_id AND r.customer_id = c.id) AS last_reservation_at,
    (SELECT MAX(v.started_at) FROM visits AS v
      WHERE v.organization_id = c.organization_id AND v.venue_id = c.venue_id AND v.customer_id = c.id AND ${countableVisit}) AS last_visit_at
  FROM customers AS c`

/**
 * Hồ sơ đã gộp (`MERGED`) hoặc đã ẩn danh (`ANONYMIZED`) không nằm trong tra
 * cứu: một hồ sơ gộp trỏ sang hồ sơ khác, một hồ sơ ẩn danh đã bị xoá số theo
 * yêu cầu của khách.
 */
const activeCustomer = `c.organization_id = ? AND c.venue_id = ? AND c.status = 'ACTIVE'`

/** Ba đường tra cứu, loại trừ nhau, suy ra từ chính từ khoá. */
type LookupCriteria =
  | { kind: 'phone'; hmac: Buffer }
  | { kind: 'last3'; last3: string }
  | { kind: 'name'; pattern: string }

/** Ngày kinh doanh `YYYY-MM-DD` có thật trên lịch, hoặc lỗi 422. */
export function parseLookupDate(value: string): string {
  const trimmed = value.trim()
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? new Date(`${trimmed}T00:00:00Z`) : null
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Ngày tra cứu phải có dạng YYYY-MM-DD.')
  }
  return trimmed
}

/**
 * Yêu cầu 11/12: tra theo NGÀY — khách có lượt đến hoặc lượt đặt trong ngày
 * kinh doanh đó, đọc từ cột `business_date` đã lưu. Lượt đến chỉ lọc theo venue
 * đang đăng nhập, giống lịch sử chi tiết.
 */
function dateSql(businessDate: string | null, actor: AuthenticatedActor): { sql: string; parameters: (string | number)[] } {
  if (businessDate === null) return { sql: '', parameters: [] }
  return {
    sql: ` AND (EXISTS (SELECT 1 FROM visits AS dv
        WHERE dv.organization_id = c.organization_id AND dv.venue_id = ? AND dv.customer_id = c.id
          AND dv.business_date = ? AND (dv.end_reason IS NULL OR dv.end_reason <> 'ENTRY_ERROR'))
      OR EXISTS (SELECT 1 FROM reservations AS dr
        WHERE dr.organization_id = c.organization_id AND dr.venue_id = ? AND dr.customer_id = c.id
          AND dr.business_date = ?))`,
    parameters: [actor.venueId, businessDate, actor.venueId, businessDate],
  }
}

/**
 * Từ khoá -> đường tra cứu.
 *
 * Số đầy đủ đi qua HMAC của chính key ring đang hoạt động, đúng cách
 * `createWalkIn` tìm khách sẵn có — không bao giờ dò `phone_ciphertext`, vì
 * AES-GCM có nonce ngẫu nhiên nên hai lần mã hoá cùng một số cho hai ciphertext
 * khác nhau và mọi phép so sánh trên nó đều sai.
 */
export function parseLookupQuery(query: string): LookupCriteria {
  const trimmed = query.trim()
  if (trimmed === '') throw new AppError(422, 'VALIDATION_FAILED', 'Cần nhập tên hoặc số điện thoại để tra cứu.')
  if (trimmed.length > 120) throw new AppError(422, 'VALIDATION_FAILED', 'Từ khoá tra cứu tối đa 120 ký tự.')
  const digits = trimmed.replace(/[\s().-]/g, '')
  if (/^\d{3}$/.test(digits)) return { kind: 'last3', last3: digits }
  if (/^0\d{9}$/.test(digits)) {
    // `protectPhoneNumber` tự chuẩn hoá sang E.164; truyền số đã chuẩn hoá
    // vào nó sẽ hỏng vì dấu `+` không qua được bước kiểm đầu vào.
    return { kind: 'phone', hmac: protectPhoneNumber(digits, phoneKeyRing()).hmac }
  }
  if (/^\d+$/.test(digits)) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Số điện thoại phải là 3 số cuối hoặc đủ 10 số bắt đầu bằng 0.')
  }
  const normalized = normalizeSearchText(trimmed)
  if (normalized.length < 2) throw new AppError(422, 'VALIDATION_FAILED', 'Từ khoá tra cứu theo tên cần ít nhất 2 ký tự.')
  return { kind: 'name', pattern: `%${normalized}%` }
}

/**
 * Yêu cầu 21/12/2026: ô số điện thoại riêng, dùng cùng lúc với ô tên. Chỉ nhận 3 số cuối hoặc đủ 10 số; chữ trong ô
 * này là gõ nhầm ô, không được âm thầm chuyển thành tra theo tên.
 */
export function parseLookupPhone(phone: string): Exclude<LookupCriteria, { kind: 'name' }> {
  const criteria = /^[\d\s().-]+$/.test(phone.trim()) ? parseLookupQuery(phone) : null
  if (criteria === null || criteria.kind === 'name') {
    throw new AppError(422, 'VALIDATION_FAILED', 'Số điện thoại phải là 3 số cuối hoặc đủ 10 số bắt đầu bằng 0.')
  }
  return criteria
}

function criteriaSql(criteria: LookupCriteria | null): { sql: string; parameters: (string | Buffer)[] } {
  if (criteria === null) return { sql: '1 = 1', parameters: [] }
  if (criteria.kind === 'phone') return { sql: 'c.phone_hmac = ?', parameters: [criteria.hmac] }
  if (criteria.kind === 'last3') return { sql: 'c.phone_last3 = ?', parameters: [criteria.last3] }
  return { sql: `COALESCE(c.name_search, '') LIKE ?`, parameters: [criteria.pattern] }
}

/**
 * Ghi audit CHO MỖI KHÁCH có số thật trong response, trong transaction đang mở.
 *
 * Một dòng cho một cặp (người xem, khách được xem) của một request: `account_id`
 * là `actor_user_id`, `customer_id` là `entity_id`, `created_at` là `occurred_at`
 * — ba cột `operation_log` đã có, nên NA-52 không cần bảng mới. Hàm chạy TRƯỚC
 * khi số được giải mã và trước `commit`, nên một lỗi ghi sẽ rollback cả request
 * và endpoint trả lỗi thay vì trả số.
 */
async function recordPhoneDisclosure(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customerIds: readonly number[],
  surface: 'RECEPTIONIST_CUSTOMER_LOOKUP' | 'BOOKING_FORM_FILL' = 'RECEPTIONIST_CUSTOMER_LOOKUP',
): Promise<void> {
  if (!customerIds.length) return
  const values = customerIds.map(() => `(?, ?, 'USER', ?, ?, ?, 'CUSTOMER_PHONE_REVEAL', 'customer', ?, ?, 'CUSTOMER_LOOKUP', 0)`)
  const parameters = customerIds.flatMap((customerId) => [
    actor.organizationId,
    actor.venueId,
    actor.userId,
    actor.membershipId,
    actor.authSessionId ?? null,
    customerId,
    JSON.stringify([{ type: 'phone_access', surface, customerId }]),
  ])
  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
       action, entity_type, entity_id, changes, reason_code, is_undoable)
     VALUES ${values.join(', ')}`,
    parameters,
  )
}

/** Dòng kết quả -> view, với số thật đã được audit xong. */
function toCustomerView(row: LookupRow, keys: PhoneKeyRing): LookupCustomerView {
  return {
    id: Number(row.id),
    name: customerName(row.display_name),
    phoneNumber: row.phone_ciphertext && row.phone_key_id !== null
      ? revealPhoneNumber(row.phone_ciphertext, Number(row.phone_key_id), keys)
      : null,
    visitCount: Number(row.visit_count ?? 0),
    lastReservationAt: row.last_reservation_at === null ? null : isoDateTime(row.last_reservation_at),
    lastVisitAt: row.last_visit_at === null ? null : isoDateTime(row.last_visit_at),
    isShareholder: Number(row.is_shareholder ?? 0) !== 0,
    version: Number(row.version),
  }
}

/** Khách nào trong trang có số thật -> phải audit. */
function disclosedCustomerIds(rows: readonly LookupRow[]): number[] {
  return rows.filter((row) => row.phone_ciphertext && row.phone_key_id !== null).map((row) => Number(row.id))
}

/**
 * API 1: tìm khách theo tên không dấu, theo 3 số cuối, hoặc theo số đầy đủ,
 * và/hoặc theo ngày kinh doanh khách tới/đặt (yêu cầu 11/12).
 *
 * Không có ngày: kết quả gồm khách của MỌI ngày. Cần ít nhất một điều kiện
 * (từ khoá, số điện thoại hoặc ngày) — không có đường xuất toàn bộ danh bạ. Có
 * nhiều điều kiện thì khách phải khớp TẤT CẢ (yêu cầu 21/12: tên và SĐT cùng
 * lúc). Phân trang theo `page`, mỗi trang `LOOKUP_PAGE_SIZE` dòng.
 */
export async function lookupCustomers(
  actor: AuthenticatedActor,
  query: string,
  page = 1,
  date?: string,
  phone?: string,
): Promise<LookupSearchResult> {
  const businessDate = date === undefined || date.trim() === '' ? null : parseLookupDate(date)
  const phoneCriteria = phone === undefined || phone.trim() === '' ? null : parseLookupPhone(phone)
  const criteria = (businessDate !== null || phoneCriteria !== null) && query.trim() === '' ? null : parseLookupQuery(query)
  const textFilter = criteriaSql(criteria)
  const phoneFilter = criteriaSql(phoneCriteria)
  const byDate = dateSql(businessDate, actor)
  const filter = {
    sql: `${textFilter.sql} AND ${phoneFilter.sql}${byDate.sql}`,
    parameters: [...textFilter.parameters, ...phoneFilter.parameters, ...byDate.parameters],
  }
  const offset = (page - 1) * LOOKUP_PAGE_SIZE
  const keys = phoneKeyRing()
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [countRows] = await connection.execute<(RowDataPacket & { total: number })[]>(
      `SELECT COUNT(*) AS total FROM (
         SELECT c.id FROM customers AS c
         WHERE ${activeCustomer} AND ${filter.sql}
         LIMIT ${MAX_COUNTED}
       ) AS counted`,
      [actor.organizationId, actor.venueId, ...filter.parameters],
    )
    const [rows] = await connection.execute<LookupRow[]>(
      `${lookupSelect}
       WHERE ${activeCustomer} AND ${filter.sql}
       ORDER BY last_visit_at IS NULL, last_visit_at DESC, c.id DESC
       LIMIT ${LOOKUP_PAGE_SIZE} OFFSET ${offset}`,
      [actor.organizationId, actor.venueId, ...filter.parameters],
    )
    // Audit TRƯỚC khi giải mã và trước commit: nếu INSERT lỗi thì cả request
    // rollback và không một số nào ra khỏi hàm này.
    await recordPhoneDisclosure(connection, actor, disclosedCustomerIds(rows))
    await connection.commit()
    const total = Number(countRows[0]?.total ?? 0)
    return {
      page,
      pageSize: LOOKUP_PAGE_SIZE,
      total,
      hasMore: offset + rows.length < total,
      items: rows.map((row) => toCustomerView(row, keys)),
    }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/** Số gợi ý tối đa dưới ô tên/SĐT của form đặt bàn. */
export const SUGGESTION_LIMIT = 6

/** Một gợi ý khách cũ. Cố ý KHÔNG có số đầy đủ: chỉ 3 số cuối, như mọi màn khác. */
export interface CustomerSuggestionView {
  id: number
  /** `null` khi hồ sơ chỉ có số điện thoại. */
  name: string | null
  phoneLast3: string | null
  visitCount: number
  lastVisitAt: string | null
  isShareholder: boolean
}

interface SuggestionRow extends RowDataPacket {
  id: number
  display_name: string | null
  phone_last3: string | null
  visit_count: number
  last_visit_at: Date | string | null
  is_shareholder: number
}

/**
 * Đầu việc 108 (chốt 21/12/2026): gợi ý khách cũ khi gõ tên hoặc SĐT trong form đặt bàn.
 *
 * Cùng luật từ khoá với tra cứu (tên từ 2 ký tự, 3 số cuối, đủ 10 số) và chỉ trong quán đang đăng nhập. Form gọi
 * hàm này sau mỗi lần ngừng gõ, nên kết quả không có số thật và không ghi nhật ký; số thật chỉ ra ở
 * `getCustomerForBookingForm`, khi Lễ tân đã chạm chọn một khách.
 *
 * Câu trong chọn trước vài hồ sơ (tên có từ bắt đầu bằng từ khoá đứng trước), câu ngoài mới đếm lượt: gõ hai chữ
 * khớp nghìn khách thì vẫn chỉ đếm cho `SUGGESTION_LIMIT` người.
 */
export async function suggestCustomers(actor: AuthenticatedActor, query: string): Promise<CustomerSuggestionView[]> {
  const criteria = parseLookupQuery(query)
  const filter = criteriaSql(criteria)
  const wordStart = criteria.kind === 'name' ? criteria.pattern.slice(1) : null
  const [rows] = await databasePool.execute<SuggestionRow[]>(
    `SELECT c.id, c.display_name, c.phone_last3, c.is_shareholder,
       (SELECT COUNT(*) FROM visits AS v
         WHERE v.organization_id = c.organization_id AND v.venue_id = c.venue_id AND v.customer_id = c.id
           AND ${countableVisit}) AS visit_count,
       (SELECT MAX(v.started_at) FROM visits AS v
         WHERE v.organization_id = c.organization_id AND v.venue_id = c.venue_id AND v.customer_id = c.id
           AND ${countableVisit}) AS last_visit_at
     FROM (
       SELECT c.id FROM customers AS c
       WHERE ${activeCustomer} AND ${filter.sql}
       ORDER BY ${wordStart === null ? '' : '(c.name_search LIKE ? OR c.name_search LIKE ?) DESC, '}c.updated_at DESC, c.id DESC
       LIMIT ${SUGGESTION_LIMIT}
     ) AS picked
     JOIN customers AS c ON c.id = picked.id
     ORDER BY last_visit_at IS NULL, last_visit_at DESC, c.id DESC`,
    [actor.organizationId, actor.venueId, ...filter.parameters,
      ...(wordStart === null ? [] : [wordStart, `% ${wordStart}`])],
  )
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.display_name === null ? null : customerName(row.display_name),
    phoneLast3: row.phone_last3,
    visitCount: Number(row.visit_count),
    lastVisitAt: row.last_visit_at === null ? null : isoDateTime(row.last_visit_at),
    isShareholder: Number(row.is_shareholder) !== 0,
  }))
}

/**
 * Số đầy đủ của một khách vừa được chọn từ gợi ý, để điền vào form đặt bàn. Ghi nhật ký mở số trước khi trả,
 * cùng luật "không ghi được thì không trả" với tra cứu.
 */
export async function getCustomerForBookingForm(
  actor: AuthenticatedActor,
  customerId: number,
): Promise<{ id: number; name: string | null; phoneNumber: string | null }> {
  const keys = phoneKeyRing()
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<LookupRow[]>(
      `SELECT c.id, c.display_name, c.phone_ciphertext, c.phone_key_id FROM customers AS c
       WHERE ${activeCustomer} AND c.id = ?`,
      [actor.organizationId, actor.venueId, customerId],
    )
    const row = rows[0]
    if (!row) throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Không tìm thấy khách.')
    await recordPhoneDisclosure(connection, actor, disclosedCustomerIds(rows), 'BOOKING_FORM_FILL')
    await connection.commit()
    return {
      id: Number(row.id),
      name: row.display_name === null ? null : customerName(row.display_name),
      phoneNumber: row.phone_ciphertext && row.phone_key_id !== null
        ? revealPhoneNumber(row.phone_ciphertext, Number(row.phone_key_id), keys)
        : null,
    }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

interface ReservationHistoryRow extends RowDataPacket {
  id: number
  business_date: Date | string
  expected_at: Date | string
  table_codes: string | null
  table_ids: string | null
}

interface VisitHistoryRow extends RowDataPacket {
  id: number
  business_date: Date | string
  started_at: Date | string
  ended_at: Date | string | null
  end_reason: string | null
  table_codes: string | null
  table_ids: string | null
}

/**
 * `GROUP_CONCAT` hai cột song song, ghép lại theo vị trí.
 *
 * Cả hai dùng cùng `ORDER BY a.table_id` và cùng `DISTINCT` (mã bàn là duy nhất trong
 * quán), nên phần tử thứ i của hai chuỗi thuộc cùng một bàn. REC-BUG-012 (15/12/2026):
 * trước đây chỉ mã bàn thiếu `DISTINCT` — booking đã check-in có cả dòng HOLD lẫn USAGE
 * trên cùng bàn nên ra "1" với "A1,A1", lệch độ dài và hiện "Chưa ghi bàn". Dòng nào lệch độ dài thì bỏ, thà thiếu một bàn còn hơn
 * gán sai mã bàn cho một lượt.
 */
function toTables(ids: string | null, codes: string | null): LookupTableView[] {
  if (!ids || !codes) return []
  const idParts = ids.split(',')
  const codeParts = codes.split(',')
  if (idParts.length !== codeParts.length) return []
  const tables: LookupTableView[] = []
  for (const [index, rawId] of idParts.entries()) {
    const id = Number(rawId)
    const code = codeParts[index]
    if (Number.isSafeInteger(id) && id > 0 && code) tables.push({ id, code })
  }
  return tables
}

function leftReason(value: string | null): LookupHistoryEntry['leftReason'] {
  return value === 'GUEST_LEFT' || value === 'BUSINESS_DAY_END' || value === 'MERGED' ? value : null
}

/**
 * API 2: toàn bộ lịch sử đặt bàn và đến quán của một khách, mọi ngày.
 *
 * Hai truy vấn riêng vì đây là hai sự kiện nghiệp vụ khác nhau, trộn bằng SQL
 * sẽ phải dùng UNION với cột rỗng và mở đường cho đúng cái lỗi task cấm: suy ra
 * "đã đến" từ một booking chưa check-in. Bàn của lượt đặt lấy từ hold, bàn của
 * lượt đến lấy từ allocation `USAGE` — kể cả allocation đã trả lại, vì đây là
 * lịch sử chứ không phải trạng thái hiện tại.
 */
export async function getCustomerLookupHistory(
  actor: AuthenticatedActor,
  customerId: number,
): Promise<LookupHistoryResult> {
  const keys = phoneKeyRing()
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<LookupRow[]>(
      `${lookupSelect} WHERE ${activeCustomer} AND c.id = ?`,
      [actor.organizationId, actor.venueId, customerId],
    )
    const row = rows[0]
    if (!row) throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Không tìm thấy khách.')

    const [reservationRows] = await connection.execute<ReservationHistoryRow[]>(
      `SELECT r.id, r.business_date, r.expected_at,
         GROUP_CONCAT(DISTINCT a.table_id ORDER BY a.table_id) AS table_ids,
         GROUP_CONCAT(DISTINCT t.code ORDER BY a.table_id) AS table_codes
       FROM reservations AS r
       LEFT JOIN table_holds AS h ON h.venue_id = r.venue_id AND h.reservation_id = r.id
       LEFT JOIN table_allocations AS a ON a.venue_id = r.venue_id
         AND (a.hold_id = h.id OR (r.visit_id IS NOT NULL AND a.visit_id = r.visit_id))
       LEFT JOIN dining_tables AS t ON t.venue_id = a.venue_id AND t.id = a.table_id
       WHERE r.organization_id = ? AND r.venue_id = ? AND r.customer_id = ?
       GROUP BY r.id, r.business_date, r.expected_at
       ORDER BY r.expected_at DESC, r.id DESC
       LIMIT ${HISTORY_LIMIT}`,
      [actor.organizationId, actor.venueId, customerId],
    )
    const [visitRows] = await connection.execute<VisitHistoryRow[]>(
      `SELECT v.id, v.business_date, v.started_at, v.ended_at, v.end_reason,
         GROUP_CONCAT(DISTINCT a.table_id ORDER BY a.table_id) AS table_ids,
         GROUP_CONCAT(DISTINCT IF(t.kind = 'SOCIAL', 'Social', t.code) ORDER BY a.table_id) AS table_codes
       FROM visits AS v
       LEFT JOIN table_allocations AS a ON a.venue_id = v.venue_id AND a.visit_id = v.id AND a.kind = 'USAGE'
       LEFT JOIN dining_tables AS t ON t.venue_id = a.venue_id AND t.id = a.table_id
       WHERE v.organization_id = ? AND v.venue_id = ? AND v.customer_id = ? AND ${countableVisit}
       GROUP BY v.id, v.business_date, v.started_at, v.ended_at, v.end_reason
       ORDER BY v.started_at DESC, v.id DESC
       LIMIT ${HISTORY_LIMIT}`,
      [actor.organizationId, actor.venueId, customerId],
    )

    await recordPhoneDisclosure(connection, actor, disclosedCustomerIds(rows))
    await connection.commit()

    const history: LookupHistoryEntry[] = [
      ...reservationRows.map((entry) => ({
        kind: 'RESERVATION' as const,
        id: Number(entry.id),
        businessDate: dateOnly(entry.business_date),
        occurredAt: isoDateTime(entry.expected_at),
        leftAt: null,
        leftReason: null,
        tables: toTables(entry.table_ids, entry.table_codes),
      })),
      ...visitRows.map((entry) => ({
        kind: 'VISIT' as const,
        id: Number(entry.id),
        businessDate: dateOnly(entry.business_date),
        occurredAt: isoDateTime(entry.started_at),
        leftAt: entry.ended_at === null ? null : isoDateTime(entry.ended_at),
        leftReason: leftReason(entry.end_reason),
        tables: toTables(entry.table_ids, entry.table_codes),
      })),
    ].sort((left, right) => right.occurredAt.localeCompare(left.occurredAt) || right.id - left.id)

    return { customer: toCustomerView(row, keys), history }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/** Lễ tân sửa hồ sơ khách (12/12/2026). `phoneNumber: undefined` = giữ SĐT cũ, `null` = xoá. */
export interface CustomerProfileUpdate {
  version: number
  name: string | null
  phoneNumber?: string | null
  isShareholder: boolean
}

interface ProfileRow extends RowDataPacket {
  id: number
  display_name: string | null
  phone_hmac: Buffer | null
  is_shareholder: number
  version: number
}

/**
 * Yêu cầu 12/12/2026: Lễ tân sửa thông tin khách cũ ngay ở màn Tìm khách — tên, SĐT và đánh dấu
 * khách cổ đông.
 *
 * - Chỉ sửa HỒ SƠ khách. Tên/SĐT đã chép vào từng booking/lượt cũ (`contact_name`, SĐT mã hoá của
 *   booking) giữ nguyên: đó là lịch sử Lễ tân đã nhập lúc ấy.
 * - SĐT là khoá nhận dạng (unique theo quán). Số mới đã thuộc hồ sơ khác thì từ chối — gộp hai
 *   hồ sơ là việc của màn Khách hàng ở Quản trị, không phải một lần sửa tên.
 * - Phải còn ít nhất tên hoặc SĐT (`ck_customers_identifiable`).
 * - Chặn ghi đè bằng `version`; nhật ký `CUSTOMER_PROFILE_UPDATED` chỉ ghi TÊN các trường đã đổi,
 *   không ghi số điện thoại.
 * - Bật/tắt 💎 thêm hoặc ẩn người đó trong danh sách cổ đông, nên cần `booking.shareholder.manage`.
 * - Response trả lại hồ sơ kèm SĐT đầy đủ như tra cứu, nên cũng ghi audit mở số như tra cứu.
 */
export async function updateCustomerProfile(
  actor: AuthenticatedActor,
  customerId: number,
  input: CustomerProfileUpdate,
  permissions: { canManageShareholders: boolean },
): Promise<LookupCustomerView> {
  const keys = phoneKeyRing()
  const name = input.name?.trim() ? input.name.trim().slice(0, 120) : null
  const phone = typeof input.phoneNumber === 'string' ? protectPhoneNumber(input.phoneNumber, keys) : input.phoneNumber
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<ProfileRow[]>(
      `SELECT id, display_name, phone_hmac, is_shareholder, version FROM customers
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'ACTIVE' FOR UPDATE`,
      [actor.organizationId, actor.venueId, customerId],
    )
    const current = rows[0]
    if (!current) throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Không tìm thấy khách.')
    if (Number(current.version) !== input.version) {
      throw new AppError(409, 'CUSTOMER_VERSION_CONFLICT', 'Hồ sơ khách vừa được sửa trên máy khác. Vui lòng tải lại.', {
        currentVersion: Number(current.version),
      })
    }
    const nextHasPhone = phone === undefined ? current.phone_hmac !== null : phone !== null
    if (!name && !nextHasPhone) {
      throw new AppError(400, 'CUSTOMER_CONTACT_REQUIRED', 'Hồ sơ khách cần ít nhất tên hoặc số điện thoại.')
    }
    if (phone) {
      const [taken] = await connection.execute<RowDataPacket[]>(
        `SELECT id FROM customers WHERE organization_id = ? AND venue_id = ? AND phone_hmac = ? AND id <> ? LIMIT 1`,
        [actor.organizationId, actor.venueId, phone.hmac, customerId],
      )
      if (taken[0]) {
        throw new AppError(409, 'CUSTOMER_PHONE_TAKEN', 'Số điện thoại này đã thuộc hồ sơ khách khác.')
      }
    }

    const changedFields: string[] = []
    if ((current.display_name ?? null) !== name) changedFields.push('name')
    if (phone === null ? current.phone_hmac !== null : phone !== undefined && !(current.phone_hmac && phone.hmac.equals(current.phone_hmac))) {
      changedFields.push('phoneNumber')
    }
    if ((Number(current.is_shareholder) !== 0) !== input.isShareholder) changedFields.push('isShareholder')
    if (changedFields.includes('isShareholder') && !permissions.canManageShareholders) {
      throw new AppError(403, 'PERMISSION_DENIED', SHAREHOLDER_MANAGE_DENIED)
    }

    if (changedFields.length) {
      const phoneSql = phone === undefined
        ? ''
        : ', phone_ciphertext = ?, phone_key_id = ?, phone_hmac = ?, phone_hmac_key_id = ?, phone_last3 = ?'
      const phoneValues = phone === undefined
        ? []
        : phone === null
          ? [null, null, null, null, null]
          : [phone.ciphertext, phone.encryptionKeyId, phone.hmac, phone.hmacKeyId, phone.last3]
      await connection.execute(
        `UPDATE customers
         SET display_name = ?, name_search = ?, is_shareholder = ?${phoneSql},
           updated_at = UTC_TIMESTAMP(3), version = version + 1
         WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ?`,
        [
          name,
          name ? normalizeSearchText(name) : null,
          input.isShareholder ? 1 : 0,
          ...phoneValues,
          actor.organizationId, actor.venueId,
          customerId,
          input.version,
        ],
      ).catch((error: unknown) => {
        // Máy khác vừa tạo hồ sơ với đúng số này giữa lúc kiểm tra và lúc ghi: `uq_customers_venue_phone`.
        if ((error as { code?: unknown } | null)?.code === 'ER_DUP_ENTRY') {
          throw new AppError(409, 'CUSTOMER_PHONE_TAKEN', 'Số điện thoại này đã thuộc hồ sơ khách khác.')
        }
        throw error
      })
      await connection.execute(
        `INSERT INTO operation_log
          (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
           action, entity_type, entity_id, entity_version_before, entity_version_after, changes,
           reason_code, is_undoable)
         VALUES (?, ?, 'USER', ?, ?, ?, 'CUSTOMER_PROFILE_UPDATED', 'customer', ?, ?, ?, ?, 'MANUAL', 0)`,
        [
          actor.organizationId,
          actor.venueId,
          actor.userId,
          actor.membershipId,
          actor.authSessionId ?? null,
          customerId,
          input.version,
          input.version + 1,
          JSON.stringify([{ type: 'customer_profile', fields: changedFields, isShareholder: input.isShareholder }]),
        ],
      )
    }

    if (changedFields.includes('name')) {
      await renameListedShareholder(connection, actor, customerId, current.display_name, name)
    }
    if (changedFields.includes('isShareholder')) {
      if (input.isShareholder) await ensureShareholderListed(connection, actor, customerId)
      else await hideShareholderEverywhere(connection, actor, customerId)
    }

    const [savedRows] = await connection.execute<LookupRow[]>(
      `${lookupSelect} WHERE ${activeCustomer} AND c.id = ?`,
      [actor.organizationId, actor.venueId, customerId],
    )
    const saved = savedRows[0]
    if (!saved) throw new AppError(500, 'CUSTOMER_SAVE_FAILED', 'Không đọc lại được hồ sơ khách vừa lưu.')
    await recordPhoneDisclosure(connection, actor, disclosedCustomerIds(savedRows))
    await connection.commit()
    return toCustomerView(saved, keys)
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/* ---------------- 12/12/2026: màn Cổ đông; 22/12/2026: một danh sách với form đặt bàn ---------------- */

/** Trần số cổ đông trả về một lần. Danh sách cổ đông nhỏ; trần chỉ giữ truy vấn khỏi quét vô hạn. */
const SHAREHOLDER_LIMIT = 1000

/**
 * Một cổ đông của quán. `id` và `version` là của dòng danh sách (`booking_referrers`), cùng dòng với nút chọn trong
 * form đặt bàn; `customerId` là hồ sơ khách đã nối, `null` khi cổ đông chỉ có tên.
 */
export interface ShareholderView {
  id: number
  customerId: number | null
  name: string
  phoneNumber: string | null
  visitCount: number
  lastReservationAt: string | null
  lastVisitAt: string | null
  isShareholder: boolean
  version: number
}

interface ShareholderRow extends RowDataPacket {
  id: number
  display_name: string
  customer_id: number | null
  is_active: number
  version: number
}

/** Đọc danh sách kèm hồ sơ đã nối. Có SĐT đầy đủ nên ghi audit mở số trong cùng transaction, trước khi giải mã. */
async function readShareholders(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  keys: PhoneKeyRing,
  onlyId?: number,
): Promise<ShareholderView[]> {
  const [rows] = await connection.execute<ShareholderRow[]>(
    `SELECT id, display_name, customer_id, is_active, version FROM booking_referrers
     WHERE organization_id = ? AND venue_id = ? AND kind = 'SHAREHOLDER' AND ${onlyId === undefined ? 'is_active = 1' : 'id = ?'}
     ORDER BY sort_order, display_name, id LIMIT ${SHAREHOLDER_LIMIT}`,
    [actor.organizationId, actor.venueId, ...(onlyId === undefined ? [] : [onlyId])],
  )
  const customerIds = [...new Set(rows.flatMap((row) => row.customer_id === null ? [] : [Number(row.customer_id)]))]
  const [customers] = customerIds.length
    ? await connection.execute<LookupRow[]>(
      `${lookupSelect} WHERE ${activeCustomer} AND c.id IN (${customerIds.map(() => '?').join(',')})`,
      [actor.organizationId, actor.venueId, ...customerIds],
    )
    : [[] as LookupRow[]]
  await recordPhoneDisclosure(connection, actor, disclosedCustomerIds(customers))
  const byId = new Map(customers.map((row) => [Number(row.id), toCustomerView(row, keys)]))
  return rows.map((row) => {
    const customer = row.customer_id === null ? undefined : byId.get(Number(row.customer_id))
    return {
      id: Number(row.id),
      customerId: customer?.id ?? null,
      name: row.display_name,
      phoneNumber: customer?.phoneNumber ?? null,
      visitCount: customer?.visitCount ?? 0,
      lastReservationAt: customer?.lastReservationAt ?? null,
      lastVisitAt: customer?.lastVisitAt ?? null,
      isShareholder: Number(row.is_active) !== 0,
      version: Number(row.version),
    }
  })
}

async function shareholderTransaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const result = await work(connection)
    await connection.commit()
    return result
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

async function readShareholder(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  keys: PhoneKeyRing,
  id: number,
): Promise<ShareholderView> {
  const [view] = await readShareholders(connection, actor, keys, id)
  if (!view) throw new AppError(404, 'REFERRER_NOT_FOUND', 'Không tìm thấy cổ đông này trong danh sách.')
  return view
}

/** Cổ đông đang dùng của quán đang đăng nhập, cùng thứ tự với nút chọn trong form đặt bàn. */
export async function listShareholders(actor: AuthenticatedActor): Promise<ShareholderView[]> {
  const keys = phoneKeyRing()
  return shareholderTransaction((connection) => readShareholders(connection, actor, keys))
}

export interface ShareholderCreate {
  name: string
  phoneNumber: string | null
}

/**
 * Thêm cổ đông vào danh sách của quán.
 *
 * - Chỉ có tên: thêm một dòng tên; tên đang ẩn thì hiện lại, tên đang dùng thì báo trùng.
 * - Có SĐT: dùng hồ sơ khách của số đó (chưa có thì tạo), bật 💎 và nối vào danh sách. Trùng tên một cổ đông
 *   chưa có SĐT thì thêm SĐT cho chính người đó.
 */
export async function addShareholder(actor: AuthenticatedActor, input: ShareholderCreate): Promise<ShareholderView> {
  const keys = phoneKeyRing()
  const name = input.name.replace(/\s+/g, ' ').trim()
  if (!name) throw new AppError(422, 'VALIDATION_FAILED', 'Cần nhập tên cổ đông.')
  const phone = input.phoneNumber ? protectPhoneNumber(input.phoneNumber, keys) : null
  return shareholderTransaction(async (connection) => {
    if (!phone) {
      const same = await findShareholderByName(connection, actor, name)
      if (same && Number(same.is_active) !== 0) {
        throw new AppError(409, 'REFERRER_DUPLICATE', 'Quán đã có cổ đông trùng tên này.')
      }
      const linked = same?.customer_id == null ? null : Number(same.customer_id)
      const id = same
        ? await linkShareholder(connection, actor, same, linked)
        : await insertShareholder(connection, actor, name, null)
      if (linked !== null) await setCustomerShareholderFlag(connection, actor, linked, true)
      return readShareholder(connection, actor, keys, id)
    }
    const [existing] = await connection.execute<ProfileRow[]>(
      `SELECT id, display_name, phone_hmac, is_shareholder, version FROM customers
       WHERE organization_id = ? AND venue_id = ? AND phone_hmac = ? AND status = 'ACTIVE' FOR UPDATE`,
      [actor.organizationId, actor.venueId, phone.hmac],
    )
    let customerId = existing[0] ? Number(existing[0].id) : null
    if (customerId === null) {
      const [created] = await connection.execute<ResultSetHeader>(
        `INSERT INTO customers
          (organization_id, venue_id, display_name, name_search, phone_ciphertext, phone_key_id,
           phone_hmac, phone_hmac_key_id, phone_last3, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          actor.organizationId, actor.venueId,
          name,
          normalizeSearchText(name),
          phone.ciphertext,
          phone.encryptionKeyId,
          phone.hmac,
          phone.hmacKeyId,
          phone.last3,
          actor.userId,
        ],
      ).catch((error: unknown) => {
        // Máy khác vừa tạo hồ sơ với đúng số này: thử lại sẽ dùng hồ sơ đó.
        if ((error as { code?: unknown } | null)?.code === 'ER_DUP_ENTRY') {
          throw new AppError(409, 'CUSTOMER_PHONE_TAKEN', 'Số điện thoại vừa được lưu trên máy khác. Vui lòng thử lại.')
        }
        throw error
      })
      customerId = Number(created.insertId)
    } else if (!existing[0]!.display_name) {
      await connection.execute(
        `UPDATE customers SET display_name = ?, name_search = ?, updated_at = UTC_TIMESTAMP(3), version = version + 1
         WHERE organization_id = ? AND venue_id = ? AND id = ?`,
        [name, normalizeSearchText(name), actor.organizationId, actor.venueId, customerId],
      )
    }
    await setCustomerShareholderFlag(connection, actor, customerId, true)
    const id = await ensureShareholderListed(connection, actor, customerId, name)
    return readShareholder(connection, actor, keys, id)
  })
}

/** Bỏ khỏi danh sách của quán (ẩn, booking cũ giữ tên). Hồ sơ khách và lịch sử giữ nguyên. Chặn ghi đè bằng `version`. */
export async function removeShareholder(
  actor: AuthenticatedActor,
  id: number,
  version: number,
): Promise<ShareholderView> {
  const keys = phoneKeyRing()
  // Đường này chỉ sửa cổ đông: mã của một nhân viên thì coi như không có.
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT id FROM booking_referrers WHERE organization_id = ? AND venue_id = ? AND id = ? AND kind = 'SHAREHOLDER'`,
    [actor.organizationId, actor.venueId, id],
  )
  if (!rows[0]) throw new AppError(404, 'REFERRER_NOT_FOUND', 'Không tìm thấy cổ đông này trong danh sách.')
  // Route đã đòi `booking.shareholder.manage`.
  await updateReferrer(actor, id, { expectedVersion: version, isActive: false }, { canManageShareholders: true })
  return shareholderTransaction((connection) => readShareholder(connection, actor, keys, id))
}
