/**
 * Yêu cầu 27/12/2026 (thay quy tắc 11/12/2026): mỗi lượt gắn với đúng một khách, và chỉ gắn khi biết chắc là ai.
 * Quy tắc chung cho đặt bàn, sửa booking, walk-in, danh sách chờ và khách đứng:
 *
 * 1. Lễ tân chạm chọn khách cũ (`customerId`): dùng đúng hồ sơ đó, hồ sơ đã gộp thì đi theo hồ sơ đích. Nhập kèm SĐT
 *    của người khác thì báo lỗi, không tự chọn một trong hai. Hồ sơ chưa có số mà số chưa của ai thì thêm số vào hồ sơ.
 * 2. Có SĐT: SĐT là khoá nhận dạng (HMAC, unique theo quán). Dùng lại hồ sơ sẵn có, chưa có thì tạo. Hồ sơ chưa có tên
 *    thì điền tên vừa nhập; đã có tên thì KHÔNG ghi đè: tên trên từng booking/lượt vẫn nằm ở `contact_name` và các màn
 *    hình ưu tiên cột đó (BF-02).
 * 3. Chỉ có tên: KHÔNG tạo hồ sơ và không dò theo tên (hai "Anh Nam" có thể là hai người). Trả `null`; tên nằm ở
 *    `contact_name`, lượt hiện "Chưa gắn khách" và được gắn sau bằng `customer-link.repository.ts`.
 *
 * Hồ sơ chỉ có tên đã tạo theo quy tắc cũ được giữ nguyên.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { normalizeSearchText } from '../../lib/search-text.js'
import type { ProtectedPhone } from '../bookings/phone-security.js'
import type { BookingClassification } from '../bookings/booking-metadata.js'
import { ensureShareholderListed } from '../referrers/shareholder-list.js'

/** Tên mặc định của walk-in không tên: không phải thông tin Lễ tân nhập. */
export const DEFAULT_WALK_IN_NAME = 'Khách Walk-in'
/** Tên mặc định của mục chờ không tên. */
export const DEFAULT_WAITLIST_NAME = 'Khách chờ'
/** Mọi tên do app tự đặt, kể cả "Khách Walk-in 3 người" của app bản cũ. */
const PLACEHOLDER_NAME = /^(khách|khách chờ|khách ẩn danh|khách walk-in( \d+ người)?)$/iu

/** Số bước tối đa khi đi theo chuỗi hồ sơ đã gộp, chặn vòng lặp dữ liệu hỏng. */
const MAX_MERGE_HOPS = 5

export interface CustomerRow extends RowDataPacket {
  id: number
  status: 'ACTIVE' | 'MERGED' | 'ANONYMIZED'
  merged_into_customer_id: number | null
  display_name: string | null
  phone_hmac: Buffer | null
  phone_ciphertext: Buffer | null
}

/** Tên Lễ tân thật sự nhập; rỗng hoặc tên mặc định do app đặt thì là không có. */
export function enteredGuestName(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  if (trimmed === '' || PLACEHOLDER_NAME.test(trimmed)) return null
  return trimmed.slice(0, 120)
}

export async function lockCustomer(connection: PoolConnection, actor: AuthenticatedActor, id: number): Promise<CustomerRow | null> {
  const [rows] = await connection.execute<CustomerRow[]>(
    `SELECT id, status, merged_into_customer_id, display_name, phone_hmac, phone_ciphertext FROM customers
     WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, id],
  )
  return rows[0] ?? null
}

/** Đi theo `merged_into_customer_id` tới hồ sơ ACTIVE; không tới được thì lỗi rõ ràng. */
export async function followMerges(connection: PoolConnection, actor: AuthenticatedActor, start: CustomerRow): Promise<CustomerRow> {
  let current: CustomerRow | null = start
  for (let hop = 0; current && hop <= MAX_MERGE_HOPS; hop += 1) {
    if (current.status === 'ACTIVE') return current
    if (current.status !== 'MERGED' || current.merged_into_customer_id === null) break
    current = await lockCustomer(connection, actor, Number(current.merged_into_customer_id))
  }
  throw new AppError(409, 'CUSTOMER_IDENTITY_UNAVAILABLE', 'Hồ sơ khách này không còn hoạt động. Hãy chọn lại khách.')
}

/** Hồ sơ chưa có tên thì điền tên vừa nhập. Trả `true` khi đã điền (tăng một phiên bản). */
export async function fillMissingName(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customer: CustomerRow,
  name: string | null,
): Promise<boolean> {
  if (!name || customer.display_name !== null) return false
  const [result] = await connection.execute<ResultSetHeader>(
    `UPDATE customers SET display_name = ?, name_search = ?, updated_at = UTC_TIMESTAMP(3), version = version + 1
     WHERE organization_id = ? AND venue_id = ? AND id = ? AND display_name IS NULL`,
    [name, normalizeSearchText(name), actor.organizationId, actor.venueId, customer.id],
  )
  return result.affectedRows === 1
}

/** Hồ sơ ACTIVE đang giữ số này, hoặc `null`. Đọc thường: lúc ghi vẫn còn `uq_customers_venue_phone` chặn trùng. */
export async function findPhoneOwner(
  connection: PoolConnection, actor: AuthenticatedActor, phone: ProtectedPhone,
): Promise<CustomerRow | null> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number })[]>(
    'SELECT id FROM customers WHERE organization_id = ? AND venue_id = ? AND phone_hmac = ?',
    [actor.organizationId, actor.venueId, phone.hmac],
  )
  const row = rows[0] ? await lockCustomer(connection, actor, Number(rows[0].id)) : null
  return row && followMerges(connection, actor, row)
}

/**
 * Số vừa nhập phải là của đúng hồ sơ này. Hồ sơ chưa có số và số chưa của ai thì thêm số vào hồ sơ, trả `true` (tăng một
 * phiên bản). Số của người khác, hoặc hồ sơ đã có số khác, thì báo lỗi.
 */
async function confirmPhone(
  connection: PoolConnection, actor: AuthenticatedActor, customer: CustomerRow, phone: ProtectedPhone,
): Promise<boolean> {
  if (customer.phone_hmac?.equals(phone.hmac)) return false
  const owner = await findPhoneOwner(connection, actor, phone)
  if (owner && Number(owner.id) === Number(customer.id)) return false
  const mismatch = () => new AppError(
    409, 'CUSTOMER_PHONE_MISMATCH', 'Khách vừa chọn và số điện thoại vừa nhập là hai người khác nhau. Hãy bỏ gắn khách hoặc sửa lại số.')
  if (owner || customer.phone_hmac !== null) throw mismatch()
  try {
    await connection.execute(
      `UPDATE customers SET phone_ciphertext = ?, phone_key_id = ?, phone_hmac = ?, phone_hmac_key_id = ?, phone_last3 = ?,
         updated_at = UTC_TIMESTAMP(3), version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND phone_hmac IS NULL`,
      [phone.ciphertext, phone.encryptionKeyId, phone.hmac, phone.hmacKeyId, phone.last3,
        actor.organizationId, actor.venueId, customer.id],
    )
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ER_DUP_ENTRY') throw mismatch()
    throw error
  }
  // Như sửa hồ sơ ở màn Tìm khách: chỉ ghi tên trường, không ghi số.
  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
       action, entity_type, entity_id, changes, reason_code, is_undoable)
     VALUES (?, ?, 'USER', ?, ?, ?, 'CUSTOMER_PROFILE_UPDATED', 'customer', ?, ?, 'MANUAL', 0)`,
    [actor.organizationId, actor.venueId, actor.userId, actor.membershipId, actor.authSessionId ?? null, customer.id,
      JSON.stringify([{ type: 'customer_profile', fields: ['phoneNumber'] }])],
  )
  return true
}

export interface CustomerIdentityInput {
  /** Hồ sơ Lễ tân chạm chọn trong gợi ý. */
  customerId?: number | null | undefined
  /** Tên Lễ tân nhập (chưa lọc). */
  name?: string | null | undefined
  /** SĐT đã mã hoá; `null` khi không có. */
  phone?: ProtectedPhone | null | undefined
}

export interface ResolvedCustomer {
  id: number
  /** Hồ sơ vừa được tạo trong lần gọi này. */
  created: boolean
  /** Hồ sơ có sẵn vừa được điền tên (tăng một phiên bản). */
  renamed: boolean
  /** Hồ sơ có sẵn vừa được thêm SĐT (tăng một phiên bản). */
  phoneAdded: boolean
}

/**
 * Trả id hồ sơ khách cho thông tin vừa nhập, tạo mới khi có SĐT lạ. Chạy trong
 * transaction của luồng gọi và khoá dòng `customers` liên quan.
 */
export async function resolveCustomerIdentity(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: CustomerIdentityInput,
): Promise<number | null> {
  return (await resolveCustomer(connection, actor, input))?.id ?? null
}

/** Như `resolveCustomerIdentity`, kèm việc hồ sơ có phải vừa tạo hay vừa được điền tên không. */
export async function resolveCustomer(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: CustomerIdentityInput,
): Promise<ResolvedCustomer | null> {
  const name = enteredGuestName(input.name)
  const phone = input.phone ?? null
  if (input.customerId) {
    const row = await lockCustomer(connection, actor, input.customerId)
    if (!row) throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Không tìm thấy hồ sơ khách này. Hãy chọn lại khách.')
    const customer = await followMerges(connection, actor, row)
    const phoneAdded = phone !== null && await confirmPhone(connection, actor, customer, phone)
    const renamed = await fillMissingName(connection, actor, customer, name)
    return { id: Number(customer.id), created: false, renamed, phoneAdded }
  }
  if (phone) {
    // Upsert theo `uq_customers_venue_phone`: hai máy lễ tân nhập cùng số một lúc
    // vẫn chỉ ra một hồ sơ.
    const [upsert] = await connection.execute<ResultSetHeader>(
      `INSERT INTO customers
        (organization_id, venue_id, display_name, name_search, phone_ciphertext, phone_key_id,
         phone_hmac, phone_hmac_key_id, phone_last3, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
      [
        actor.organizationId, actor.venueId,
        name,
        name ? normalizeSearchText(name) : null,
        phone.ciphertext,
        phone.encryptionKeyId,
        phone.hmac,
        phone.hmacKeyId,
        phone.last3,
        actor.userId,
      ],
    )
    const row = await lockCustomer(connection, actor, Number(upsert.insertId))
    if (!row) throw new AppError(409, 'CUSTOMER_IDENTITY_UNAVAILABLE', 'Danh tính khách theo số điện thoại không còn hoạt động.')
    const customer = await followMerges(connection, actor, row)
    const renamed = await fillMissingName(connection, actor, customer, name)
    // `affectedRows` không phân biệt được chèn với trùng. Bản mã có nonce ngẫu nhiên nên trùng khít là chính dòng vừa
    // chèn. Gửi lại bản mã đang lưu của booking thì phải tự kiểm trước bằng `hasCustomerWithPhone`.
    const created = customer.id === row.id && (row.phone_ciphertext?.equals(phone.ciphertext) ?? false)
    return { id: Number(customer.id), created, renamed, phoneAdded: false }
  }
  return null
}

/**
 * O/N tự điền khi gắn khách: O khi hồ sơ từng có lượt đến hợp lệ, N khi chưa. Gắn muộn thì truyền `before` là lúc
 * lượt đang gắn bắt đầu, để không tính chính lượt đó hay các lượt sau nó.
 */
export async function customerClassification(
  connection: PoolConnection, actor: AuthenticatedActor, customerId: number, before: Date | null = null,
): Promise<Exclude<BookingClassification, 'UNCLASSIFIED'>> {
  const startedBefore = before && before.toISOString().slice(0, 23).replace('T', ' ')
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT 1 FROM visits AS v WHERE v.organization_id = ? AND v.venue_id = ? AND v.customer_id = ? AND (? IS NULL OR v.started_at < ?)
       AND (v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR') LIMIT 1`,
    [actor.organizationId, actor.venueId, customerId, startedBefore, startedBefore],
  )
  return rows.length ? 'RETURNING' : 'NEW'
}

/**
 * Sửa tên trên một booking hay nhóm khách đứng đã gắn hồ sơ CHỈ CÓ TÊN: tên hồ sơ đi theo, miễn là hồ sơ chỉ dính đúng
 * lượt này. Hồ sơ còn lượt khác, hoặc có SĐT, thì giữ tên của nó: đó là khách cũ được gắn vào.
 * Trả `true` khi tên thật sự đổi (tăng một phiên bản).
 */
export async function renameNameOnlyCustomer(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customerId: number,
  name: string | null | undefined,
): Promise<boolean> {
  const entered = enteredGuestName(name)
  if (!entered) return false
  const [result] = await connection.execute<ResultSetHeader>(
    `UPDATE customers SET display_name = ?, name_search = ?, updated_at = UTC_TIMESTAMP(3), version = version + 1
     WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'ACTIVE' AND phone_hmac IS NULL
       AND NOT (display_name <=> ?)
       AND (SELECT COUNT(*) FROM reservations AS r WHERE r.organization_id = customers.organization_id AND r.customer_id = customers.id)
         + (SELECT COUNT(*) FROM visits AS v WHERE v.organization_id = customers.organization_id AND v.customer_id = customers.id
              AND NOT EXISTS (SELECT 1 FROM reservations AS vr WHERE vr.visit_id = v.id AND vr.customer_id = v.customer_id))
         + (SELECT COUNT(*) FROM waitlist_entries AS w WHERE w.organization_id = customers.organization_id
              AND w.customer_id = customers.id AND w.visit_id IS NULL) <= 1`,
    [entered, normalizeSearchText(entered), actor.organizationId, actor.venueId, customerId, entered],
  )
  return result.affectedRows === 1
}

/** Đã có hồ sơ mang số này chưa. Đọc thường, nên chỉ gọi khi transaction đã đọc dữ liệu trước đó. */
export async function hasCustomerWithPhone(
  connection: PoolConnection, actor: AuthenticatedActor, phone: ProtectedPhone,
): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    'SELECT 1 FROM customers WHERE organization_id = ? AND venue_id = ? AND phone_hmac = ?', [actor.organizationId, actor.venueId, phone.hmac],
  )
  return rows.length > 0
}

/** Hồ sơ hiện gắn có SĐT hay không — để biết có được đổi sang hồ sơ khác. */
export async function customerHasPhone(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customerId: number,
): Promise<boolean> {
  const row = await lockCustomer(connection, actor, customerId)
  return Boolean(row?.phone_hmac)
}

/**
 * Yêu cầu 12/12/2026: booking chọn "Cổ đông" thì hồ sơ khách của booking đó cũng là cổ đông, để
 * lần sau tra cứu thấy ngay. Chỉ BẬT, không bao giờ tắt: bỏ chọn trên một booking không có nghĩa
 * khách thôi là cổ đông — tắt cờ hồ sơ là việc của màn sửa hồ sơ khách.
 * 22/12/2026: khách đó cũng vào danh sách cổ đông của quán đang đăng nhập.
 */
export async function markCustomerShareholder(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  customerId: number | null,
  isShareholder: boolean | undefined,
): Promise<void> {
  if (!isShareholder || customerId === null) return
  await connection.execute(
    `UPDATE customers SET is_shareholder = 1, updated_at = UTC_TIMESTAMP(3), version = version + 1
     WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'ACTIVE' AND is_shareholder = 0`,
    [actor.organizationId, actor.venueId, customerId],
  )
  await ensureShareholderListed(connection, actor, customerId)
}
