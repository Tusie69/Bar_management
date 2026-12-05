import { AppError } from '../../errors/app-error.js'
import { DEFAULT_VENUE_SHIFT, getVenueShift, shiftLabel, type VenueShift } from '../venues/venue-shift.js'
import { applicationNow } from '../../time/application-clock.js'

export const bookingTimeZone = 'Asia/Ho_Chi_Minh'
export const bookingReceptionStartMinutes = 19 * 60
export const bookingReceptionEndMinutes = 1 * 60
/**
 * Bước phút của giờ khách đến (06/12/2026, a Tú nhờ a Hưng): 5 phút, khớp tài liệu nguồn
 * S2/S3/S4 và bánh xe phút của web. Trước đây máy chủ chỉ nhận mốc 15 nên 21:05, 00:50… bị từ chối
 * EXPECTED_AT_OFF_SLOT. Web (`web/src/domain/booking-rules.ts` → BOOKING_MINUTE_STEP) phải cùng số.
 */
export const bookingMinuteStep = 5

/**
 * TU-38: every rule below takes the venue's shift instead of the constants 17 and 5 it used to
 * hold. The default keeps these helpers callable without a venue row — a unit test, or a path
 * that has no actor — while every request path passes `getVenueShift(actor)`.
 */
type Shift = VenueShift
const defaultShift = DEFAULT_VENUE_SHIFT

const calendarDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/
const expectedAtPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/

interface LocalDateTime {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

export interface BookingSchedule {
  expectedAtUtc: Date
  mysqlExpectedAt: string
  businessDate: string
  localDateTime: LocalDateTime
}

export interface CheckInBusinessDate {
  businessDate: string
  currentBusinessDate: string
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

function formatCalendarDate(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`
}

function previousCalendarDate(year: number, month: number, day: number): string {
  const value = new Date(Date.UTC(year, month - 1, day))
  value.setUTCDate(value.getUTCDate() - 1)
  return formatCalendarDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate())
}

export function validateCalendarDate(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AppError(400, 'INVALID_BUSINESS_DATE', 'Ngày làm việc phải có dạng YYYY-MM-DD.')
  }
  const match = calendarDatePattern.exec(value)
  if (!match) throw new AppError(400, 'INVALID_BUSINESS_DATE', 'Ngày làm việc phải có dạng YYYY-MM-DD.')
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() + 1 !== month
    || date.getUTCDate() !== day
  ) {
    throw new AppError(400, 'INVALID_BUSINESS_DATE', 'Ngày làm việc không tồn tại trên lịch.')
  }
  return value
}

/**
 * TU-50 — HÀM NGÀY KINH DOANH DÙNG CHUNG. Mọi nơi cần biết "hôm nay là ngày kinh doanh nào"
 * phải gọi đúng hàm này, không được tự tính lại.
 *
 * Quy ước: ca chạy từ `shift.startHour` ngày X đến `shift.cutoffHour` ngày X+1 (mặc định
 * 17:00 → 05:00). Giờ địa phương `Asia/Ho_Chi_Minh` nhỏ hơn mốc cắt thuộc ngày kinh doanh hôm
 * trước; từ mốc cắt trở đi thuộc ngày lịch hiện tại (kể cả khoảng chờ giữa mốc cắt và giờ mở
 * ca). Không ném lỗi khi ngoài ca — nơi nào cần chặn thì dùng `currentBusinessDate`.
 *
 * Giờ địa phương luôn được lấy qua `Intl` với timeZone tường minh, nên kết quả không phụ thuộc
 * timezone của máy chủ và không lệch ngày do quy đổi UTC.
 *
 * @param now thời điểm cần quy đổi; mặc định là đồng hồ nghiệp vụ của ứng dụng. Truyền tay để test.
 * @returns ngày kinh doanh dạng `YYYY-MM-DD`.
 */
export function getBusinessDate(now = applicationNow(), shift: Shift = defaultShift): string {
  const local = localPartsAt(now)
  return local.hour < shift.cutoffHour
    ? previousCalendarDate(local.year, local.month, local.day)
    : formatCalendarDate(local.year, local.month, local.day)
}

/** Tên cũ của {@link getBusinessDate}; giữ lại để các module đã gọi không phải sửa. */
export const businessDateAt = getBusinessDate

/**
 * TU-50 — ngày kinh doanh cho một request đọc theo ngày.
 *
 * Thiếu `date` (hoặc `date` rỗng) nghĩa là "ca đang chạy": server tự lấy giờ của mình và quy
 * đổi qua `getBusinessDate` theo mốc cắt của chính địa điểm, nên tiêu đề và dữ liệu luôn cùng
 * một ngày và không phụ thuộc đồng hồ hay trạng thái màn hình của thiết bị. Có `date` thì giữ
 * đúng nghĩa cũ: đọc đúng ngày được truyền lên.
 */
export async function resolveRequestBusinessDate(
  value: unknown,
  actor: { organizationId: number; venueId: number },
): Promise<string> {
  if (value === undefined || value === '') {
    return getBusinessDate(applicationNow(), await getVenueShift(actor))
  }
  return validateCalendarDate(value)
}

export function currentBusinessDate(now = applicationNow(), shift: Shift = defaultShift): string {
  const local = localPartsAt(now)
  if (local.hour >= shift.cutoffHour && local.hour < shift.startHour) {
    throw new AppError(
      409,
      'WALK_IN_OUTSIDE_BUSINESS_HOURS',
      `Walk-in chỉ được nhận trong ca ${shiftLabel(shift)}.`,
    )
  }
  return getBusinessDate(now, shift)
}

/**
 * FX-18: chặn thêm/gán Bàn chờ cho ngày nghiệp vụ đã qua (theo mốc cắt ca). Booking đã được chặn
 * chặt hơn bởi EXPECTED_AT_IN_PAST trong validateBookingSchedule; Bàn chờ không có giờ đến nên
 * kiểm theo ngày.
 */
export function assertBusinessDateNotPast(value: string, now = applicationNow(), shift: Shift = defaultShift): string {
  const supplied = validateCalendarDate(value)
  if (supplied < getBusinessDate(now, shift)) {
    throw new AppError(409, 'BUSINESS_DATE_IN_PAST', 'Không thể đặt bàn cho ngày đã qua.')
  }
  return supplied
}

export function assertCurrentBusinessDate(value: unknown, now = applicationNow(), shift: Shift = defaultShift): string {
  const supplied = validateCalendarDate(value)
  const current = currentBusinessDate(now, shift)
  if (supplied !== current) {
    throw new AppError(409, 'BUSINESS_DATE_NOT_CURRENT', 'Walk-in phải thuộc ngày nghiệp vụ của ca hiện tại.')
  }
  return supplied
}

function localPartsAt(date: Date): LocalDateTime {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: bookingTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  }
}

export function validateBookingSchedule(
  expectedAt: unknown,
  suppliedBusinessDate: unknown,
  now = applicationNow(),
  shift: Shift = defaultShift,
): BookingSchedule {
  const businessDate = validateCalendarDate(suppliedBusinessDate)
  if (typeof expectedAt !== 'string') {
    throw new AppError(400, 'INVALID_EXPECTED_AT', 'Giờ khách đến phải là thời gian RFC3339 có offset.')
  }
  const match = expectedAtPattern.exec(expectedAt)
  if (!match) {
    throw new AppError(400, 'INVALID_EXPECTED_AT', 'Giờ khách đến phải là thời gian RFC3339 có offset.')
  }
  const expectedAtUtc = new Date(expectedAt)
  if (Number.isNaN(expectedAtUtc.getTime())) {
    throw new AppError(400, 'INVALID_EXPECTED_AT', 'Giờ khách đến không tồn tại trên lịch.')
  }

  const supplied = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6] ?? 0),
  }
  try {
    validateCalendarDate(formatCalendarDate(supplied.year, supplied.month, supplied.day))
  } catch {
    throw new AppError(400, 'INVALID_EXPECTED_AT', 'Giờ khách đến không tồn tại trên lịch.')
  }
  if (supplied.hour > 23 || supplied.minute > 59 || supplied.second > 59) {
    throw new AppError(400, 'INVALID_EXPECTED_AT', 'Giờ khách đến không tồn tại trên lịch.')
  }
  const local = localPartsAt(expectedAtUtc)
  if (Object.keys(supplied).some((key) => supplied[key as keyof typeof supplied] !== local[key as keyof LocalDateTime])) {
    throw new AppError(
      400,
      'EXPECTED_AT_TIMEZONE_MISMATCH',
      `Giờ khách đến phải biểu diễn đúng giờ địa phương ${bookingTimeZone}.`,
    )
  }
  const localMinutes = local.hour * 60 + local.minute
  if (localMinutes > bookingReceptionEndMinutes && localMinutes < bookingReceptionStartMinutes) {
    throw new AppError(
      400,
      'EXPECTED_AT_OUTSIDE_BOOKING_WINDOW',
      'Giờ nhận booking chỉ từ 19:00 đến 01:00 sáng hôm sau.',
    )
  }
  if (local.minute % bookingMinuteStep !== 0 || local.second !== 0 || expectedAtUtc.getUTCMilliseconds() !== 0) {
    throw new AppError(400, 'EXPECTED_AT_OFF_SLOT', `Giờ đặt bàn phải theo mốc ${bookingMinuteStep} phút.`)
  }
  const derivedBusinessDate = local.hour < shift.cutoffHour
    ? previousCalendarDate(local.year, local.month, local.day)
    : formatCalendarDate(local.year, local.month, local.day)
  if (derivedBusinessDate !== businessDate) {
    throw new AppError(
      400,
      'BUSINESS_DATE_MISMATCH',
      `Ngày làm việc không khớp với giờ khách đến theo ca ${shiftLabel(shift)}.`,
    )
  }
  if (expectedAtUtc.getTime() < now.getTime()) {
    throw new AppError(409, 'EXPECTED_AT_IN_PAST', 'Không thể đặt booking vào thời điểm đã qua.')
  }
  return {
    expectedAtUtc,
    mysqlExpectedAt: expectedAtUtc.toISOString().slice(0, 23).replace('T', ' '),
    businessDate,
    localDateTime: local,
  }
}

export function assertCheckInBusinessDate(
  value: unknown,
  now = applicationNow(),
  shift: Shift = defaultShift,
): CheckInBusinessDate {
  const businessDate = validateCalendarDate(value)
  let current: string
  try {
    current = currentBusinessDate(now, shift)
  } catch (error) {
    if (error instanceof AppError && error.code === 'WALK_IN_OUTSIDE_BUSINESS_HOURS') {
      throw new AppError(
        409,
        'CHECK_IN_OUTSIDE_BUSINESS_HOURS',
        `Không có ca check-in đang hoạt động trong khoảng `
          + `${shift.cutoffLocal.slice(0, 5)}–${shift.startLocal.slice(0, 5)}.`,
      )
    }
    throw error
  }
  if (businessDate !== current) {
    throw new AppError(
      409,
      'BOOKING_BUSINESS_DATE_NOT_CURRENT',
      'Chỉ được check-in booking thuộc ngày nghiệp vụ hiện tại.',
    )
  }
  return { businessDate, currentBusinessDate: current }
}
