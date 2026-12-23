/**
 * Yêu cầu 11/12/2026: Lễ tân nhập thông tin gì của khách (chỉ tên, chỉ SĐT,
 * hay cả hai) thì đều phải thành một hồ sơ khách tra cứu lại được.
 *
 * Trước đó mỗi luồng tự quyết định riêng và để sót ba trường hợp:
 *   - đặt bàn có tên + SĐT  -> không tạo hồ sơ (chỉ lưu `contact_name`);
 *   - đặt bàn chỉ có tên    -> không tạo hồ sơ;
 *   - walk-in / chờ chỉ tên -> không tạo hồ sơ.
 * Hàm này là quy tắc chung cho đặt bàn, walk-in và danh sách chờ.
 *
 * Quy tắc:
 * 1. Có SĐT: SĐT là khoá nhận dạng (HMAC, unique theo quán). Dùng lại hồ sơ
 *    sẵn có; hồ sơ đã gộp thì đi theo hồ sơ đích. Hồ sơ chưa có tên thì điền
 *    tên vừa nhập. Hồ sơ đã có tên thì KHÔNG ghi đè: tên trên từng booking/lượt
 *    vẫn nằm ở `contact_name` và các màn hình ưu tiên cột đó (BF-02).
 * 2. Chỉ có tên: không có khoá nhận dạng tin cậy (hai "Anh Nam" có thể là hai
 *    người), nên tạo một hồ sơ chỉ có tên. Trùng lặp được Quản trị gộp ở màn
 *    Khách hàng như với mọi hồ sơ khác.
 * 3. Không có gì: trả `null`.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { normalizeSearchText } from '../../lib/search-text.js'
import type { ProtectedPhone } from '../bookings/phone-security.js'
import { ensureShareholderListed } from '../referrers/shareholder-list.js'

/** Tên mặc định của walk-in không tên: không phải thông tin Lễ tân nhập. */
export const DEFAULT_WALK_IN_NAME = 'Khách Walk-in'

/** Số bước tối đa khi đi theo chuỗi hồ sơ đã gộp, chặn vòng lặp dữ liệu hỏng. */
const MAX_MERGE_HOPS = 5

interface CustomerRow extends RowDataPacket {
  id: number
  status: 'ACTIVE' | 'MERGED' | 'ANONYMIZED'
  merged_into_customer_id: number | null
  display_name: string | null
  phone_hmac: Buffer | null
  phone_ciphertext: Buffer | null
}

/** Tên Lễ tân thật sự nhập; rỗng hoặc tên mặc định của walk-in thì là không có. */
export function enteredGuestName(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  if (trimmed === '' || trimmed === DEFAULT_WALK_IN_NAME) return null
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
async function followMerges(connection: PoolConnection, actor: AuthenticatedActor, start: CustomerRow): Promise<CustomerRow> {
  let current: CustomerRow | null = start
  for (let hop = 0; current && hop <= MAX_MERGE_HOPS; hop += 1) {
    if (current.status === 'ACTIVE') return current
    if (current.status !== 'MERGED' || current.merged_into_customer_id === null) break
    current = await lockCustomer(connection, actor, Number(current.merged_into_customer_id))
  }
  throw new AppError(409, 'CUSTOMER_IDENTITY_UNAVAILABLE', 'Danh tính khách theo số điện thoại không còn hoạt động.')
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

export interface CustomerIdentityInput {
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
}

/**
 * Trả id hồ sơ khách cho thông tin vừa nhập, tạo mới khi cần. Chạy trong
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
    return { id: Number(customer.id), created, renamed }
  }
  if (!name) return null
  const [created] = await connection.execute<ResultSetHeader>(
    `INSERT INTO customers (organization_id, venue_id, display_name, name_search, created_by_user_id)
     VALUES (?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, name, normalizeSearchText(name), actor.userId],
  )
  return { id: Number(created.insertId), created: true, renamed: false }
}

/**
 * Sửa tên trên một booking đã gắn hồ sơ CHỈ CÓ TÊN: hồ sơ đó sinh ra từ chính
 * booking này, nên tên của nó đi theo. Hồ sơ có SĐT thì không đổi tên ở đây —
 * nó là hồ sơ chung của số đó.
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
       AND NOT (display_name <=> ?)`,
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
