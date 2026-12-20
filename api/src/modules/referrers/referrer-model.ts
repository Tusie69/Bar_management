/**
 * "Tag phụ" của nguồn đặt bàn (Hưng chốt 20/12/2026, migration 0068).
 *
 * - Nguồn `SHAREHOLDER` (Cổ đông): bắt buộc ít nhất một cổ đông, được chọn nhiều người. Danh sách cố định
 *   sáu người mỗi quán. Booking nguồn Cổ đông luôn là ⭐ Bàn sếp.
 * - Nguồn `STAFF` (Nhân sự): tối đa một nhân viên, nhãn "Tên - Vai" (vd. "Bằng - PV"). Danh sách nhân viên
 *   từng quán do Admin tổng và Lễ tân tự thêm/sửa.
 * - Nguồn khác: không có tag phụ; đổi sang nguồn khác thì tag phụ bị gỡ.
 */
import { AppError } from '../../errors/app-error.js'

export type ReferrerKind = 'SHAREHOLDER' | 'STAFF'
export type StaffRole = 'LT' | 'PV' | 'BAR' | 'TN' | 'KHO' | 'QL'

export const SHAREHOLDER_SOURCE_CODE = 'SHAREHOLDER'
export const STAFF_SOURCE_CODE = 'STAFF'

/** Verbatim from `ck_booking_referrers_role`. Thứ tự = thứ tự nút trên màn quản lý. */
export const STAFF_ROLES: readonly StaffRole[] = ['LT', 'PV', 'BAR', 'TN', 'KHO', 'QL']

/** Chữ viết tắt in sau tên nhân viên trong tag phụ. */
export const STAFF_ROLE_TAG: Record<StaffRole, string> = {
  LT: 'LT',
  PV: 'PV',
  BAR: 'Bar',
  TN: 'TN',
  KHO: 'Kho',
  QL: 'QL',
}

/** Sáu cổ đông cố định của mỗi quán, đúng thứ tự nhân viên gửi. */
export const DEFAULT_SHAREHOLDERS: readonly string[] = [
  'Mr Việt',
  'Mr Bình',
  'Mr Luân',
  'Mr Lee Kung',
  'Mr Quang',
  'Mr Nam',
]

export const MAX_REFERRER_NAME_LENGTH = 60
/** Một booking không cần nhiều hơn số cổ đông của quán; trần để chặn payload bất thường. */
export const MAX_REFERRERS_PER_BOOKING = 20

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === 'string' && (STAFF_ROLES as readonly string[]).includes(value)
}

export function referrerLabel(kind: ReferrerKind, displayName: string, staffRole: StaffRole | null): string {
  if (kind === 'STAFF' && staffRole) return `${displayName} - ${STAFF_ROLE_TAG[staffRole]}`
  return displayName
}

/**
 * Tên người giới thiệu: gọn khoảng trắng, không rỗng, không xuống dòng (nhãn đi thẳng vào text Zalo,
 * một dòng mỗi bàn), tối đa 60 ký tự.
 */
export function parseReferrerName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AppError(400, 'INVALID_REFERRER_NAME', 'Tên nhân viên không hợp lệ.')
  }
  const name = value.replace(/\s+/g, ' ').trim()
  if (!name || name.length > MAX_REFERRER_NAME_LENGTH) {
    throw new AppError(
      400,
      'INVALID_REFERRER_NAME',
      `Tên nhân viên phải có từ 1 đến ${MAX_REFERRER_NAME_LENGTH} ký tự.`,
    )
  }
  return name
}

export function parseStaffRole(value: unknown): StaffRole {
  if (!isStaffRole(value)) {
    throw new AppError(400, 'INVALID_STAFF_ROLE', `Vai nhân viên chỉ nhận ${STAFF_ROLES.join(', ')}.`)
  }
  return value
}

/**
 * `referrerIds` của booking: `undefined` khi client không gửi (giữ tag đang lưu nếu nguồn không đổi),
 * mảng (có thể rỗng) khi client gửi danh sách mới.
 */
export function parseReferrerIds(value: unknown): number[] | undefined {
  if (value === undefined) return undefined
  if (value === null) return []
  if (!Array.isArray(value) || value.length > MAX_REFERRERS_PER_BOOKING) {
    throw new AppError(400, 'INVALID_REFERRERS', 'Danh sách người giới thiệu không hợp lệ.')
  }
  const ids: number[] = []
  for (const entry of value) {
    const id = Number(entry)
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new AppError(400, 'INVALID_REFERRERS', 'Danh sách người giới thiệu không hợp lệ.')
    }
    if (ids.includes(id)) throw new AppError(400, 'INVALID_REFERRERS', 'Danh sách người giới thiệu bị lặp.')
    ids.push(id)
  }
  return ids
}

export interface BookingReferrerView {
  id: number
  kind: ReferrerKind
  label: string
}

/**
 * Đọc lại cột `referrers_raw` mà các câu SELECT booking dựng bằng GROUP_CONCAT:
 * mỗi dòng "id|kind|label", cách nhau bằng ký tự xuống dòng (nhãn không bao giờ chứa xuống dòng).
 */
export function referrersFromRaw(raw: unknown): BookingReferrerView[] {
  if (typeof raw !== 'string' || !raw) return []
  return raw.split('\n').flatMap((line) => {
    const first = line.indexOf('|')
    const second = first < 0 ? -1 : line.indexOf('|', first + 1)
    if (first < 0 || second < 0) return []
    const id = Number(line.slice(0, first))
    const kind = line.slice(first + 1, second)
    if (!Number.isSafeInteger(id) || (kind !== 'SHAREHOLDER' && kind !== 'STAFF')) return []
    return [{ id, kind, label: line.slice(second + 1) }]
  })
}

/** Đoạn SQL con trả `referrers_raw` cho một booking; `alias` là bí danh bảng reservations. */
export function referrersRawSql(alias: string): string {
  return `(SELECT GROUP_CONCAT(CONCAT(rr.referrer_id, '|', rr.kind, '|', rr.label)
            ORDER BY rr.position, rr.referrer_id SEPARATOR '\\n')
          FROM reservation_referrers AS rr WHERE rr.reservation_id = ${alias}.id)`
}
