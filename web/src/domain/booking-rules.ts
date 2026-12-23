/**
 * Booking form rules (approved): one source for every booking form variant.
 *
 * - Guests: quick-pick 1-6, with an input for any positive whole number.
 * - Arrival: 19:00 of the selected business date to 01:00 next morning, every 5 minutes, both ends
 *   included (73 slots). Walk-in arrival is "now" and is NOT limited by these slots.
 * - The business day runs from the venue's configured start to its cutoff (lib/time.ts).
 *   00:00–01:00 slots use the next calendar date but keep the selected business date; the API
 *   derives business_date from expectedAt.
 *
 * TU-38: `validateBookingCheckInDate` takes the venue's shift, matching the API, which now
 * derives the operating day from `venues.business_day_start_local` / `business_day_cutoff_local`
 * rather than from constants. Callers inside React pass `useBusinessShift()`; the default keeps
 * the function usable without a venue in hand.
 *
 * `DAY_START` stays a constant on purpose: `businessMinute` only uses it to move the origin of
 * the ordering, so every slot shifts by the same amount and the relative order of 00:30 after
 * 23:30 cannot change with the opening hour. The 19:00–01:00 arrival window is a separate
 * business rule, not the shift, and the API holds it as its own pair of constants too.
 */
import { runtimeConfig } from "@/config/runtime"
import {
  addDays,
  atBusinessTime,
  FALLBACK_BUSINESS_SHIFT,
  fmtDayMonth,
  MS,
  shiftHour,
  venueDateString,
  venueParts,
  type BusinessDate,
  type BusinessShift,
} from "@/lib/time"
import { VENUE_META } from "./venue-layout/venue-data"

/** 13/12/2026: nút nhanh 1–8, ô nhập "9+" cho từ 9 khách (trước là 1–7 và "8+"), để chọn 8 không phải gõ. */
export const GUEST_QUICK = [1, 2, 3, 4, 5, 6, 7, 8] as const
const GUEST_QUICK_MAX = GUEST_QUICK[GUEST_QUICK.length - 1]
/** Số nhỏ nhất phải nhập tay ở ô "9+". */
export const GUEST_OTHER_MIN = GUEST_QUICK_MAX + 1
/**
 * Bước 5 phút (06/12/2026, a Tú nhờ a Hưng; khớp tài liệu nguồn S2/S3/S4 và quyết định bánh xe của a Nam).
 *
 * Lịch sử: bánh xe từng bước 5 trong khi máy chủ chỉ nhận mốc 15, nên 05/10/20/25/35/40/50/55 bị
 * EXPECTED_AT_OFF_SLOT ("đặt 0h hay trượt, sau 1h lại được"). LT-0512k (05/12) tạm hạ bánh xe về 15;
 * nay máy chủ đã nhận bước 5 (`bookingMinuteStep` trong api/src/modules/bookings/business-date.ts)
 * nên bánh xe về lại 5. Hai số này PHẢI bằng nhau — đổi một bên thì đổi cả bên kia.
 */
export const BOOKING_MINUTE_STEP = 5
export const BOOKING_SLOT_STEP_MIN = BOOKING_MINUTE_STEP
/**
 * Khung giờ khách đến được nhận đặt trước, theo quán của bản build (biên bản họp anh Bằng
 * 14/12/2026): Blank 17:00–23:30, "không giữ bàn sau 23:30"; MID9 nhận cả ca 19:30–04:55 từ
 * 24/12/2026 (Hưng chốt, khách báo đến ngay). Cơ sở 1 giữ
 * 19:00–01:00. Cùng nguồn `VENUE_META` mà `venue:provision` ghi vào `venue_settings.booking_window`
 * cho máy chủ, nên form và máy chủ không lệch nhau.
 */
export const BOOKING_WINDOW = VENUE_META[runtimeConfig.venueId]?.bookingWindow ?? { start: "19:00", end: "01:00" }
export const BOOKING_FIRST_SLOT = BOOKING_WINDOW.start
export const BOOKING_LAST_SLOT = BOOKING_WINDOW.end
/** Các giờ của bánh xe, từ giờ đầu tới giờ cuối của khung, qua nửa đêm nếu khung qua. */
export const BOOKING_HOURS: readonly string[] = (() => {
  const first = Number(BOOKING_FIRST_SLOT.slice(0, 2))
  const last = Number(BOOKING_LAST_SLOT.slice(0, 2))
  const count = ((last - first + 24) % 24) + 1
  return Array.from({ length: count }, (_, i) => String((first + i) % 24).padStart(2, "0"))
})()
/** "Quán chỉ nhận đặt bàn từ 19:30 đến 23:30." — cùng câu với máy chủ. */
export const BOOKING_WINDOW_MESSAGE = `Quán chỉ nhận đặt bàn từ ${BOOKING_FIRST_SLOT} đến ${BOOKING_LAST_SLOT}.`
export const BOOKING_MINUTES = Array.from({ length: 60 / BOOKING_MINUTE_STEP }, (_, i) =>
  String(i * BOOKING_MINUTE_STEP).padStart(2, "0"),
)
export const PAST_GRACE_MIN = 0

export type BookingClassification = "UNCLASSIFIED" | "RETURNING" | "NEW"

export function toggleClassification(
  current: BookingClassification,
  selected: "RETURNING" | "NEW",
): BookingClassification {
  return current === selected ? "UNCLASSIFIED" : selected
}

const DAY_START = shiftHour(FALLBACK_BUSINESS_SHIFT.startLocal) * 60
const pad = (n: number) => String(n).padStart(2, "0")
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number)
  return h * 60 + m
}

export const isAfterMidnight = (hhmm: string) => toMin(hhmm) < 12 * 60

/** Minutes after the business-day start, so 00:30 sorts after 23:30. Never sort "HH:mm" strings. */
export const businessMinute = (hhmm: string) => (isAfterMidnight(hhmm) ? toMin(hhmm) + 1440 : toMin(hhmm)) - DAY_START

export const BOOKING_SLOTS: readonly string[] = (() => {
  const out: string[] = []
  for (let m = businessMinute(BOOKING_FIRST_SLOT); m <= businessMinute(BOOKING_LAST_SLOT); m += BOOKING_SLOT_STEP_MIN) {
    const t = (DAY_START + m) % 1440
    out.push(`${pad(Math.floor(t / 60))}:${pad(t % 60)}`)
  }
  return out
})()

export const isBookingSlot = (hhmm: string | null | undefined): hhmm is string => !!hhmm && BOOKING_SLOTS.includes(hhmm)

export const isConfiguredQuickTime = (hhmm: string | null | undefined, quickTimes: readonly string[]): hhmm is string =>
  !!hhmm && quickTimes.includes(hhmm) && isBookingSlot(hhmm)

/** Backend-style window check: accepts any minute in the venue's window, independent of the slot step. */
export function isWithinBookingReceptionWindow(hhmm: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return false
  const [hour, minute] = hhmm.split(":").map(Number)
  if (hour > 23 || minute > 59) return false
  const minutes = toMin(hhmm)
  const start = toMin(BOOKING_FIRST_SLOT)
  const end = toMin(BOOKING_LAST_SLOT)
  return end > start ? minutes >= start && minutes <= end : minutes >= start || minutes <= end
}

const shiftBoundaryPattern = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/

/** "HH:mm" or "HH:mm:ss" on a real clock. Mirrors the API's `validShiftBoundary`. */
export function isShiftBoundary(value: string): boolean {
  return shiftBoundaryPattern.test(value)
}

/** Normalises a boundary to the "HH:mm:ss" the venue column stores. */
export function normalizeShiftBoundary(value: string): string {
  return value.length === 5 ? `${value}:00` : value
}

/**
 * Whether a shift can actually serve the arrival window. Mirrors the API's
 * `shiftServesBookingWindow`, so the settings form refuses exactly what the server refuses.
 *
 * A shift may wrap past midnight, so containment is measured in minutes from the opening
 * rather than on the clock: both ends of the window must fall inside the span, and the
 * window's own start must come first within it.
 */
export function shiftServesBookingWindow(startLocal: string, cutoffLocal: string): boolean {
  const startMinutes = toMin(startLocal.slice(0, 5))
  const span = (toMin(cutoffLocal.slice(0, 5)) - startMinutes + 1440) % 1440
  if (span === 0) return false
  const offset = (minutes: number) => (minutes - startMinutes + 1440) % 1440
  const windowStart = offset(toMin(BOOKING_FIRST_SLOT))
  const windowEnd = offset(toMin(BOOKING_LAST_SLOT))
  return windowStart <= span && windowEnd <= span && windowStart <= windowEnd
}

/** Any wheel value: inside 19:00–01:00 and on the 5-minute step. */
export function isBookingTime(hhmm: string | null | undefined): hhmm is string {
  return !!hhmm && isWithinBookingReceptionWindow(hhmm) && toMin(hhmm) % BOOKING_MINUTE_STEP === 0
}

/** Venue quick times (TU-16) that the wheel can represent. Never falls back to hardcoded values. */
export const usableQuickTimes = (times: readonly string[] | undefined): string[] => (times ?? []).filter(isBookingTime)

/** Booking time is always displayed in the venue's 24-hour format. */
export const slotLabel = (hhmm: string): string => hhmm

export const bookingCalendarDate = (bd: BusinessDate, hhmm: string): BusinessDate =>
  isAfterMidnight(hhmm) ? addDays(bd, 1) : bd

/** UTC instant for the API (`expectedAt`). atBusinessTime maps hours < 12 to the next calendar day in Asia/Ho_Chi_Minh. */
export const bookingInstant = (bd: BusinessDate, hhmm: string): Date => atBusinessTime(bd, hhmm)

export interface BookingSlot {
  time: string
  label: string
  nextDay: boolean
  calendarDate: BusinessDate
  disabled: boolean
  reason: "Đã qua" | null
}

export function bookingSlots(bd: BusinessDate, now: Date, graceMin = PAST_GRACE_MIN): BookingSlot[] {
  return BOOKING_SLOTS.map((time) => {
    const past = bookingInstant(bd, time).getTime() < now.getTime() - graceMin * MS.MIN
    return {
      time,
      label: slotLabel(time),
      nextDay: isAfterMidnight(time),
      calendarDate: bookingCalendarDate(bd, time),
      disabled: past,
      reason: past ? "Đã qua" : null,
    }
  })
}

export function configuredQuickSlots(
  bd: BusinessDate,
  now: Date,
  quickTimes: readonly string[],
  graceMin = PAST_GRACE_MIN,
): BookingSlot[] {
  return quickTimes.filter(isBookingSlot).map((time) => {
    const past = bookingInstant(bd, time).getTime() < now.getTime() - graceMin * MS.MIN
    return {
      time,
      label: slotLabel(time),
      nextDay: isAfterMidnight(time),
      calendarDate: bookingCalendarDate(bd, time),
      disabled: past,
      reason: past ? "Đã qua" : null,
    }
  })
}

/** Canonical mobile forms group slots across midnight while preserving venue-time ordering. */
export function bookingSlotGroups(bd: BusinessDate, now: Date) {
  const all = bookingSlots(bd, now)
  const next = fmtDayMonth(addDays(bd, 1))
  return [
    { key: "evening", title: `Tối ${fmtDayMonth(bd)}`, slots: all.filter((s) => !s.nextDay) },
    { key: "late", title: `Sáng hôm sau, ${next}`, slots: all.filter((s) => s.nextDay) },
  ] as const
}

/** Null when valid. Availability (table conflicts) is NOT decided here; the server stays the final check. */
export function validateBookingTime(
  bd: BusinessDate,
  hhmm: string | null | undefined,
  now: Date,
  graceMin = PAST_GRACE_MIN,
  quickTimes: readonly string[] = [],
) {
  if (!hhmm) return "Chọn giờ đến."
  if (!isBookingSlot(hhmm) && !isConfiguredQuickTime(hhmm, quickTimes))
    return `Giờ đặt bàn chỉ từ ${BOOKING_FIRST_SLOT} đến ${BOOKING_LAST_SLOT}, theo mốc ${BOOKING_MINUTE_STEP} phút.`
  if (bookingInstant(bd, hhmm).getTime() < now.getTime() - graceMin * MS.MIN)
    return `${slotLabel(hhmm)} đã qua ở ngày này. Chọn lại giờ đến.`
  return null
}

export const defaultBookingSlot = (bd: BusinessDate, now: Date): string | null =>
  bookingSlots(bd, now).find((s) => !s.disabled)?.time ?? null

/**
 * Dải giờ vuốt ngang của form đặt bàn trên sơ đồ (13/12/2026): mốc 15 phút từ 19:00 tới 01:00,
 * bỏ các mốc đã qua. Máy chủ vẫn nhận bước 5 phút; dải chỉ thưa hơn cho dễ vuốt.
 */
export const STRIP_STEP_MIN = 15

export const stripSlots = (bd: BusinessDate, now: Date): string[] =>
  bookingSlots(bd, now)
    .filter((s) => !s.disabled && toMin(s.time) % STRIP_STEP_MIN === 0)
    .map((s) => s.time)

/** Mốc đầu tiên không sớm hơn `value`; giờ trống hoặc đã qua thì về mốc đầu. `null` khi dải rỗng. */
export function snapToStrip(value: string, slots: readonly string[]): string | null {
  if (!slots.length) return null
  if (!isWithinBookingReceptionWindow(value)) return slots[0]
  const target = businessMinute(value)
  return slots.find((slot) => businessMinute(slot) >= target) ?? slots[slots.length - 1]
}

/**
 * Null only when the booking belongs to the venue's active shift.
 *
 * Mirrors `assertCheckInBusinessDate` on the API, including the hours it names, so the form
 * refuses exactly what the server would and for the same stated reason.
 */
export function validateBookingCheckInDate(
  bd: BusinessDate,
  now: Date,
  shift: BusinessShift = FALLBACK_BUSINESS_SHIFT,
): string | null {
  const startHour = shiftHour(shift.startLocal)
  const cutoffHour = shiftHour(shift.cutoffLocal)
  const parts = venueParts(now)
  if (parts.hour >= cutoffHour && parts.hour < startHour) {
    return `Không có ca check-in đang hoạt động trong khoảng ${shift.cutoffLocal.slice(0, 5)}–${shift.startLocal.slice(0, 5)}.`
  }
  const calendarDate = venueDateString(now)
  const currentBusinessDate = parts.hour < cutoffHour ? addDays(calendarDate, -1) : calendarDate
  return bd === currentBusinessDate ? null : "Chỉ được check-in booking thuộc ngày nghiệp vụ hiện tại."
}

export type GuestParse = { ok: true; value: number; error: null } | { ok: false; value: number | null; error: string }

/** "Số khác": whole numbers above the last quick button only (9 and up). */
export function parseOtherGuests(text: string): GuestParse {
  const t = text.trim()
  if (!t) return { ok: false, value: null, error: "Nhập số khách." }
  if (/^-/.test(t)) return { ok: false, value: null, error: "Số khách phải lớn hơn 0." }
  if (/[.,]/.test(t)) return { ok: false, value: null, error: "Chỉ nhập số nguyên, không có phần lẻ." }
  if (!/^\d+$/.test(t)) return { ok: false, value: null, error: "Chỉ nhập chữ số." }
  const v = Number(t)
  if (v === 0) return { ok: false, value: 0, error: "Số khách phải lớn hơn 0." }
  if (v <= GUEST_QUICK_MAX) return { ok: false, value: v, error: `${v} khách: chạm nút ${v} ở trên.` }
  return { ok: true, value: v, error: null }
}

export interface GuestValue {
  mode: "quick" | "other"
  /** Last valid count (quick pick or a valid "số khác..."). */
  party: number
  /** Raw other text, kept when switching back to 1–6. */
  otherText: string
}

export const guestValueFrom = (party: number): GuestValue =>
  party > GUEST_QUICK_MAX ? { mode: "other", party, otherText: String(party) } : { mode: "quick", party, otherText: "" }

/** Effective guest count, or null while "số khác..." is invalid. */
export function guestCount(v: GuestValue): number | null {
  if (v.mode === "quick") return v.party
  const p = parseOtherGuests(v.otherText)
  return p.ok ? p.value : null
}

export const guestError = (v: GuestValue): string | null =>
  v.mode === "other" ? parseOtherGuests(v.otherText).error : null
