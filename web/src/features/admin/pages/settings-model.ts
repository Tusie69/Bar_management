/**
 * Admin · Cấu hình vận hành — phần logic thuần, không React.
 *
 * Tách ra để test được không cần DOM, và vì đây là chỗ dễ lệch nhất của màn
 * này: mọi luật dưới đây phải khớp ĐÚNG `parseSettingsUpdate` và
 * `updateVenueSettings` của backend (`api/src/modules/venues/`). Kiểm ở client
 * không thay thế kiểm ở server; nó chỉ để lý do hiện ngay cạnh ô nhập thay vì
 * sau một vòng gọi mạng.
 *
 * Giá trị số giữ ở dạng chuỗi vì ô nhập có lúc rỗng khi người dùng đang xoá;
 * ép sang `number` quá sớm biến ô rỗng thành `0` và nuốt mất lỗi.
 */
import {
  BOOKING_FIRST_SLOT,
  BOOKING_LAST_SLOT,
  isShiftBoundary,
  isWithinBookingReceptionWindow,
  normalizeShiftBoundary,
  shiftServesBookingWindow,
} from "@/domain/booking-rules"
import type { VenueSettingsView } from "@/domain/models"
import type { VenueSettingsUpdate } from "@/services/contracts"

/** Khớp `validQuickTimes`: 1–24 mốc, không trùng, trong cửa sổ nhận booking. */
export const QUICK_TIMES_MAX = 24
export const UPCOMING_MINUTES_MIN = 1
export const UPCOMING_MINUTES_MAX = 240
export const NO_SHOW_MINUTES_MIN = 0
export const NO_SHOW_MINUTES_MAX = 65_535

export interface SettingsFormValues {
  /** Văn bản thô của ô giờ nhanh, phân tách bằng dấu phẩy hoặc khoảng trắng. */
  quickTimes: string
  upcomingMinutes: string
  noShowMinutes: string
  /** "HH:mm" trên giao diện; cột trong database là "HH:mm:ss". */
  startLocal: string
  cutoffLocal: string
  /** Bàn out / Bàn hủy: bật = tự đếm, tắt = Lễ tân tự điền. */
  autoOutCancelCount: boolean
}

export interface SettingsIssues {
  quickTimes?: string
  upcomingMinutes?: string
  noShowMinutes?: string
  shift?: string
}

/** Giá trị đang lưu, đưa về dạng của biểu mẫu. */
export function formValuesOf(view: VenueSettingsView): SettingsFormValues {
  return {
    quickTimes: view.quickTimes.join(", "),
    upcomingMinutes: String(view.upcomingMinutes),
    noShowMinutes: String(view.noShowMinutes),
    startLocal: view.businessDayStartLocal.slice(0, 5),
    cutoffLocal: view.businessDayCutoffLocal.slice(0, 5),
    autoOutCancelCount: view.autoOutCancelCount ?? true,
  }
}

/** Tách ô giờ nhanh. Dấu phẩy và khoảng trắng đều là dấu phân tách. */
export function parseQuickTimes(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((time) => time.trim())
    .filter((time) => time.length > 0)
}

function wholeNumber(raw: string): number | null {
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

export interface SettingsLimits {
  /**
   * `late_warning_minutes` của quán. Backend bắt `noShowMinutes` phải LỚN HƠN
   * mốc này, nên nó là giới hạn dưới thật và phải hiện trên màn. `null` khi
   * chưa tải được danh mục: lúc đó bỏ qua luật này và để server từ chối.
   */
  lateWarningMinutes: number | null
}

export function validateSettings(values: SettingsFormValues, limits: SettingsLimits): SettingsIssues {
  const issues: SettingsIssues = {}

  const quickTimes = parseQuickTimes(values.quickTimes)
  if (quickTimes.length === 0) issues.quickTimes = "Cần ít nhất một mốc giờ nhanh."
  else if (quickTimes.length > QUICK_TIMES_MAX) issues.quickTimes = `Tối đa ${QUICK_TIMES_MAX} mốc giờ.`
  else {
    const malformed = quickTimes.find((time) => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
    const outside = quickTimes.find((time) => !isWithinBookingReceptionWindow(time))
    const duplicate = quickTimes.find((time, index) => quickTimes.indexOf(time) !== index)
    if (malformed) issues.quickTimes = `"${malformed}" không phải giờ dạng HH:mm.`
    else if (outside) issues.quickTimes = `${outside} nằm ngoài cửa sổ nhận booking ${BOOKING_FIRST_SLOT}–${BOOKING_LAST_SLOT}.`
    else if (duplicate) issues.quickTimes = `${duplicate} bị nhập hai lần.`
  }

  const upcoming = wholeNumber(values.upcomingMinutes)
  if (upcoming === null || upcoming < UPCOMING_MINUTES_MIN || upcoming > UPCOMING_MINUTES_MAX) {
    issues.upcomingMinutes = `Phải là số nguyên từ ${UPCOMING_MINUTES_MIN} đến ${UPCOMING_MINUTES_MAX} phút.`
  }

  const noShow = wholeNumber(values.noShowMinutes)
  if (noShow === null || noShow < NO_SHOW_MINUTES_MIN || noShow > NO_SHOW_MINUTES_MAX) {
    issues.noShowMinutes = `Phải là số nguyên từ ${NO_SHOW_MINUTES_MIN} đến ${NO_SHOW_MINUTES_MAX} phút.`
  } else if (limits.lateWarningMinutes !== null && noShow <= limits.lateWarningMinutes) {
    issues.noShowMinutes = `Phải lớn hơn mốc đến muộn hiện tại (${limits.lateWarningMinutes} phút).`
  }

  if (!isShiftBoundary(values.startLocal) || !isShiftBoundary(values.cutoffLocal)) {
    issues.shift = "Giờ mở ca và mốc cắt ca phải có dạng HH:mm."
  } else if (!shiftServesBookingWindow(values.startLocal, values.cutoffLocal)) {
    issues.shift = `Ca vận hành phải bao trọn cửa sổ nhận booking ${BOOKING_FIRST_SLOT}–${BOOKING_LAST_SLOT}.`
  }

  return issues
}

export function hasIssues(issues: SettingsIssues): boolean {
  return Object.keys(issues).length > 0
}

/** Ca vận hành có bị sửa hay không. Quyết định việc có gửi cặp giờ đi hay không. */
export function shiftMoved(values: SettingsFormValues, view: VenueSettingsView): boolean {
  return (
    normalizeShiftBoundary(values.startLocal) !== view.businessDayStartLocal ||
    normalizeShiftBoundary(values.cutoffLocal) !== view.businessDayCutoffLocal
  )
}

export function isDirty(values: SettingsFormValues, view: VenueSettingsView): boolean {
  const stored = formValuesOf(view)
  return (
    parseQuickTimes(values.quickTimes).join(",") !== parseQuickTimes(stored.quickTimes).join(",") ||
    values.upcomingMinutes.trim() !== stored.upcomingMinutes ||
    values.noShowMinutes.trim() !== stored.noShowMinutes ||
    values.autoOutCancelCount !== stored.autoOutCancelCount ||
    shiftMoved(values, view)
  )
}

/**
 * Payload gửi lên `PUT /settings`.
 *
 * Cặp giờ ca CHỈ gửi khi nó thật sự đổi. Gửi kèm một ca không đổi sẽ chạm vào
 * guard "còn lượt khách đang ngồi" của backend và chặn luôn một thao tác chỉ
 * sửa mốc cảnh báo — xem `updateVenueSettings`.
 *
 * Gọi sau khi `validateSettings` đã sạch.
 */
export function buildUpdate(values: SettingsFormValues, view: VenueSettingsView): VenueSettingsUpdate {
  return {
    quickTimes: parseQuickTimes(values.quickTimes),
    upcomingMinutes: Number(values.upcomingMinutes.trim()),
    noShowMinutes: Number(values.noShowMinutes.trim()),
    ...(values.autoOutCancelCount !== (view.autoOutCancelCount ?? true)
      ? { autoOutCancelCount: values.autoOutCancelCount }
      : {}),
    ...(shiftMoved(values, view)
      ? {
          businessDayStartLocal: normalizeShiftBoundary(values.startLocal),
          businessDayCutoffLocal: normalizeShiftBoundary(values.cutoffLocal),
        }
      : {}),
  }
}
