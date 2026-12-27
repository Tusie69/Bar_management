import type { BookingSourceCode } from "@/domain/enums"
import type { GuestMix } from "@/domain/guest-mix"
import type { BookingReferrer, SessionNo } from "@/domain/models"
import { isPlausibleVnPhone } from "@/lib/text"
import { venueParts, type BusinessDate } from "@/lib/time"
import { ApiError } from "../contracts"

const sourceCodes = ["HOTLINE", "FANPAGE", "ZALO", "SHAREHOLDER", "STAFF", "SOCIAL", "OTHER"] as const
const statuses = ["BOOKED", "CHECKED_IN", "CANCELLED", "NO_SHOW"] as const
const displayStatuses = ["UPCOMING", "WAITING", "LATE", "NO_SHOW", "CHECKED_IN", "CANCELLED"] as const
const classifications = ["RETURNING", "NEW", "UNCLASSIFIED"] as const

export type BookingStatus = (typeof statuses)[number]
export type BookingDisplayStatus = (typeof displayStatuses)[number]
export type BookingClassification = (typeof classifications)[number]

export interface BackendBookingPayload {
  id: number
  guestName: string
  hasGuestName?: boolean
  /** Hồ sơ khách đang gắn; null = chưa gắn. */
  customerId?: number | null
  phoneLast3: string | null
  partySize: number
  guestMix?: GuestMix | null
  expectedAt: Date
  businessDate: string
  classification: string
  guestType?: "REGULAR" | "NEW" | null
  isBirthday?: boolean
  status: string
  source: string
  sourceCode: string
  socialPlatform?: string | null
  iconKeys?: string[]
  honorific?: "MR" | "MS" | null
  tableCodes: string[]
  note: string | null
  version: number
  displayStatus: string
  minutesLate: number
  autoNoShowDue: boolean
  lateConfirmedAt?: Date | null
  canCall?: boolean
  sessionNo?: SessionNo
  referrers?: BookingReferrer[]
}

export interface HttpBooking {
  id: number
  guestName: string
  hasGuestName?: boolean
  /** Hồ sơ khách đang gắn; null = chưa gắn. */
  customerId?: number | null
  phoneLast3: string | null
  partySize: number
  guestMix?: GuestMix | null
  expectedAt: Date
  businessDate: BusinessDate
  classification: BookingClassification
  guestType: "REGULAR" | "NEW" | null
  isBirthday: boolean
  status: BookingStatus
  source: string
  sourceCode: BookingSourceCode
  socialPlatform?: string | null
  iconKeys?: string[]
  honorific?: "MR" | "MS" | null
  tableCodes: string[]
  note: string | null
  version: number
  displayStatus: BookingDisplayStatus
  minutesLate: number
  autoNoShowDue: boolean
  lateConfirmedAt?: Date | null
  canCall?: boolean
  /** Phiên 1/2/3 của bàn (feedback 04/12/2026). Vắng mặt ở dữ liệu cũ, đọc như phiên 1. */
  sessionNo?: SessionNo
  /** 20/12/2026: tag phụ (cổ đông / nhân viên). */
  referrers?: BookingReferrer[]
}

export interface BookingWriteFields {
  guestName?: string
  partySize: number
  /** Vắng = không gửi (khi sửa: máy chủ giữ tệp đang có nếu số khách không đổi). */
  guestMix?: GuestMix | null
  expectedAt: Date
  businessDate: BusinessDate
  sourceCode: BookingSourceCode
  /**
   * Phiên 1/2/3, chỉ dùng khi TẠO booking.
   *
   * `fullUpdateBookingPayload` dựng payload từ một danh sách trường tường minh và cố ý KHÔNG
   * mang trường này sang: máy chủ trả 400 `SESSION_READ_ONLY` nếu lệnh sửa có `sessionNo`.
   */
  sessionNo?: SessionNo
  socialPlatform?: string | null
  note?: string | null
  phoneNumber?: string | null
  /** Khách cũ vừa chạm chọn. */
  customerId?: number
  classification?: BookingClassification
  guestType?: "REGULAR" | "NEW" | null
  isBirthday?: boolean
  iconKeys?: string[]
  honorific?: "MR" | "MS" | null
  /** 20/12/2026: tag phụ. Vắng = không gửi (khi sửa: máy chủ giữ tag đang có nếu nguồn không đổi). */
  referrerIds?: number[]
}

export interface BookingCreatePayload {
  guestName?: string
  partySize: number
  guestMix?: GuestMix | null
  expectedAt: string
  businessDate: BusinessDate
  sourceCode: BookingSourceCode
  sessionNo?: SessionNo
  socialPlatform?: string | null
  note?: string
  phoneNumber?: string | null
  /** Khách cũ vừa chạm chọn. */
  customerId?: number
  classification?: BookingClassification
  guestType?: "REGULAR" | "NEW" | null
  isBirthday?: boolean
  iconKeys?: string[]
  honorific?: "MR" | "MS" | null
  referrerIds?: number[]
}

export interface DirectBookingCreatePayload extends BookingCreatePayload {
  tableIds: number[]
}

export interface BookingUpdatePayload extends BookingCreatePayload {
  version: number
}

const includes = <T extends string>(values: readonly T[], value: string): value is T => values.includes(value as T)

function contractError(code: string, message: string): never {
  throw new ApiError(502, code, message)
}

function requireDate(value: Date, id: number): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    contractError("INVALID_BOOKING_DATE", `Booking #${id} có expectedAt không hợp lệ.`)
  }
  return value
}

export function mapBooking(payload: BackendBookingPayload): HttpBooking {
  const expectedGuestType = payload.classification === "RETURNING" ? "REGULAR" : payload.classification === "NEW" ? "NEW" : null
  const guestType = payload.guestType === undefined ? expectedGuestType : payload.guestType
  if (guestType !== expectedGuestType || (payload.isBirthday !== undefined && typeof payload.isBirthday !== "boolean")) {
    contractError("INVALID_BOOKING_METADATA", `Booking #${payload.id} có metadata không hợp lệ.`)
  }
  if (
    payload.honorific !== undefined &&
    payload.honorific !== null &&
    payload.honorific !== "MR" &&
    payload.honorific !== "MS"
  ) {
    contractError("INVALID_BOOKING_METADATA", `Booking #${payload.id} có danh xưng không hợp lệ.`)
  }
  if (!includes(statuses, payload.status)) {
    contractError("UNSUPPORTED_BOOKING_STATUS", `Booking #${payload.id} có trạng thái không được hỗ trợ.`)
  }
  if (!includes(displayStatuses, payload.displayStatus)) {
    contractError("UNSUPPORTED_BOOKING_DISPLAY_STATUS", `Booking #${payload.id} có trạng thái hiển thị không hợp lệ.`)
  }
  if (!includes(sourceCodes, payload.sourceCode)) {
    contractError("UNSUPPORTED_BOOKING_SOURCE", `Booking #${payload.id} có nguồn không được hỗ trợ.`)
  }
  if (!includes(classifications, payload.classification)) {
    contractError("UNSUPPORTED_BOOKING_CLASSIFICATION", `Booking #${payload.id} có loại khách không hợp lệ.`)
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.businessDate)) {
    contractError("INVALID_BUSINESS_DATE", `Booking #${payload.id} có ngày nghiệp vụ không hợp lệ.`)
  }
  return {
    ...payload,
    id: Number(payload.id),
    hasGuestName: payload.hasGuestName ?? true,
    version: Number(payload.version),
    partySize: Number(payload.partySize),
    guestMix: payload.guestMix ?? null,
    customerId: payload.customerId ?? null,
    minutesLate: Number(payload.minutesLate),
    expectedAt: requireDate(payload.expectedAt, payload.id),
    businessDate: payload.businessDate,
    status: payload.status,
    displayStatus: payload.displayStatus,
    sourceCode: payload.sourceCode,
    socialPlatform: payload.socialPlatform ?? null,
    iconKeys: payload.iconKeys ? [...payload.iconKeys] : [],
    honorific: payload.honorific ?? null,
    classification: payload.classification,
    guestType,
    isBirthday: payload.isBirthday ?? false,
    canCall: payload.canCall ?? false,
    sessionNo: payload.sessionNo ?? 1,
    referrers: payload.referrers ? payload.referrers.map((item) => ({ ...item })) : [],
    tableCodes: [...payload.tableCodes],
  }
}

export interface BookingWriteOptions {
  iconKeysSupported?: boolean
  honorificSupported?: boolean
  socialPlatformSupported?: boolean
}

function commonPayload(fields: BookingWriteFields, options: BookingWriteOptions, hasRetainedPhone = false): BookingCreatePayload {
  const guestName = fields.guestName?.trim()
  if (!Number.isSafeInteger(fields.partySize) || fields.partySize <= 0) {
    throw new ApiError(400, "INVALID_PARTY_SIZE", "Số khách không hợp lệ.")
  }
  if (!(fields.expectedAt instanceof Date) || Number.isNaN(fields.expectedAt.getTime())) {
    throw new ApiError(400, "INVALID_EXPECTED_AT", "Giờ khách đến không hợp lệ.")
  }
  const note = fields.note?.trim()
  const phoneNumber = typeof fields.phoneNumber === "string" ? fields.phoneNumber.trim() : fields.phoneNumber
  if (guestName && guestName.length > 120) {
    throw new ApiError(400, "INVALID_GUEST_NAME", "Tên khách không được vượt quá 120 ký tự.")
  }
  if (typeof phoneNumber === "string" && !isPlausibleVnPhone(phoneNumber)) {
    throw new ApiError(422, "INVALID_PHONE_NUMBER", "Số điện thoại không hợp lệ.")
  }
  if (!guestName && !phoneNumber && !hasRetainedPhone && fields.customerId === undefined) {
    throw new ApiError(400, "BOOKING_CONTACT_REQUIRED", "Cần ít nhất tên khách hoặc số điện thoại.")
  }
  if (note && note.length > 500) throw new ApiError(400, "INVALID_NOTE", "Ghi chú không được vượt quá 500 ký tự.")
  return {
    ...(guestName ? { guestName } : {}),
    partySize: fields.partySize,
    ...(fields.guestMix === undefined ? {} : { guestMix: fields.guestMix }),
    expectedAt: venueRfc3339(fields.expectedAt),
    businessDate: fields.businessDate,
    sourceCode: fields.sourceCode,
    ...(options.socialPlatformSupported !== false && fields.sourceCode === "SOCIAL" && fields.socialPlatform
      ? { socialPlatform: fields.socialPlatform } : {}),
    ...(fields.classification === undefined ? {} : { classification: fields.classification }),
    ...(fields.guestType === undefined ? {} : { guestType: fields.guestType }),
    ...(fields.isBirthday === undefined ? {} : { isBirthday: fields.isBirthday }),
    ...(fields.sessionNo === undefined || fields.sessionNo === 1 ? {} : { sessionNo: fields.sessionNo }),
    ...(options.iconKeysSupported !== false && fields.iconKeys?.length ? { iconKeys: fields.iconKeys } : {}),
    ...(options.honorificSupported !== false && fields.honorific ? { honorific: fields.honorific } : {}),
    ...(note ? { note } : {}),
    ...(phoneNumber === undefined ? {} : { phoneNumber }),
    ...(fields.customerId === undefined ? {} : { customerId: fields.customerId }),
    ...(fields.referrerIds === undefined ? {} : { referrerIds: [...fields.referrerIds] }),
  }
}

function venueRfc3339(value: Date): string {
  const parts = venueParts(value)
  const pad = (part: number) => String(part).padStart(2, "0")
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}:00+07:00`
}

export function createBookingPayload(fields: BookingWriteFields, options: BookingWriteOptions = {}): BookingCreatePayload {
  return commonPayload(fields, options)
}

export function directBookingCreatePayload(fields: BookingWriteFields, tableIds: number[], options: BookingWriteOptions = {}): DirectBookingCreatePayload {
  const uniqueTableIds = [...new Set(tableIds)]
  if (!uniqueTableIds.length || uniqueTableIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new ApiError(400, "TABLE_REQUIRED", "Cần chọn ít nhất một bàn hợp lệ.")
  }
  return { ...commonPayload(fields, options), tableIds: uniqueTableIds }
}

export function fullUpdateBookingPayload(
  current: HttpBooking,
  fields: Partial<BookingWriteFields>,
  options: BookingWriteOptions = {},
): BookingUpdatePayload {
  // Canonical callers use null for "unchanged". A string (including "") is an intentional edit.
  const editedNote = typeof fields.note === "string" ? fields.note.trim() : undefined
  const targetSource = fields.sourceCode ?? current.sourceCode
  const targetPlatform =
    targetSource === "SOCIAL"
      ? (fields.socialPlatform !== undefined ? fields.socialPlatform : current.socialPlatform)
      : null
  const targetIconKeys = fields.iconKeys !== undefined ? fields.iconKeys : (current.iconKeys ?? [])
  const targetHonorific = fields.honorific !== undefined ? fields.honorific : (current.honorific ?? null)
  const merged: BookingWriteFields = {
    ...(fields.guestName === undefined
      ? current.hasGuestName !== false ? { guestName: current.guestName } : {}
      : { guestName: fields.guestName }),
    partySize: fields.partySize ?? current.partySize,
    ...(fields.guestMix === undefined ? {} : { guestMix: fields.guestMix }),
    expectedAt: fields.expectedAt ?? current.expectedAt,
    businessDate: fields.businessDate ?? current.businessDate,
    sourceCode: targetSource,
    socialPlatform: targetPlatform,
    // Booking chưa phân loại mà không ai chọn thì không gửi: gửi "UNCLASSIFIED" là chọn tay để trống, máy chủ sẽ không
    // tự điền O/N khi lần sửa này gắn được khách.
    ...(current.classification === "UNCLASSIFIED" && fields.classification === undefined && fields.guestType === undefined
      ? {}
      : {
          classification: fields.classification ?? current.classification,
          guestType: fields.guestType === undefined ? current.guestType : fields.guestType,
        }),
    isBirthday: fields.isBirthday ?? current.isBirthday,
    ...(Object.prototype.hasOwnProperty.call(fields, "phoneNumber") ? { phoneNumber: fields.phoneNumber } : {}),
    ...(fields.customerId === undefined ? {} : { customerId: fields.customerId }),
    ...(fields.referrerIds === undefined ? {} : { referrerIds: fields.referrerIds }),
  }
  return {
    ...commonPayload(merged, options, current.phoneLast3 !== null),
    ...(options.socialPlatformSupported !== false ? { socialPlatform: targetPlatform ?? null } : {}),
    ...(options.iconKeysSupported !== false ? { iconKeys: targetIconKeys } : {}),
    ...(options.honorificSupported !== false ? { honorific: targetHonorific } : {}),
    ...(editedNote === undefined ? {} : { note: editedNote }),
    version: current.version,
  }
}

export function cancelBookingPayload(version: number, reasonNote?: string) {
  const note = reasonNote?.trim()
  if (note && note.length > 300) {
    throw new ApiError(400, "INVALID_CANCEL_NOTE", "Lý do hủy không được vượt quá 300 ký tự.")
  }
  return { version, ...(note ? { reasonNote: note } : {}) }
}

export function assignmentPayload(version: number, tableIds: number[]) {
  if (!Number.isSafeInteger(version) || version <= 0) {
    throw new ApiError(400, "INVALID_VERSION", "Phiên bản booking không hợp lệ.")
  }
  const uniqueTableIds = [...new Set(tableIds)]
  if (!uniqueTableIds.length || uniqueTableIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new ApiError(400, "TABLE_REQUIRED", "Cần chọn ít nhất một bàn hợp lệ.")
  }
  return { version, tableIds: uniqueTableIds }
}
