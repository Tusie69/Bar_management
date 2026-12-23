/**
 * Khung giờ khách đến mà một quán nhận đặt bàn trước (biên bản họp anh Bằng 14/12/2026).
 *
 * Cơ sở 1 (21GAM) giữ 19:00–01:00 như từ trước. Blank 17:00–23:30: "không giữ bàn sau 23:30".
 * MID9 nhận cả ca 19:30–04:55 từ 24/12/2026 (migration 0080). Mỗi quán lưu khung của mình ở `venue_settings` khoá `booking_window`
 * (`{"start":"19:30","end":"23:30"}`), do `venue:provision` ghi từ file sơ đồ; quán không có khoá
 * dùng khung mặc định. Walk-in không bị khung này giới hạn.
 */
import { AppError } from '../../errors/app-error.js'

export interface BookingWindow {
  /** "HH:MM", giờ địa phương. `end` nhỏ hơn `start` nghĩa là khung qua nửa đêm. */
  start: string
  end: string
}

export const DEFAULT_BOOKING_WINDOW: BookingWindow = { start: '19:00', end: '01:00' }

const timePattern = /^([01]\d|2[0-3]):([0-5]\d)$/

function toMinutes(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
}

/**
 * Đọc giá trị JSON của khoá `booking_window`. Không có khoá thì dùng khung mặc định; có mà sai
 * dạng là lỗi cấu hình, báo to chứ không lặng lẽ nhận booking sai giờ.
 */
export function parseBookingWindow(value: unknown): BookingWindow {
  if (value === null || value === undefined) return DEFAULT_BOOKING_WINDOW
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value
  const candidate = parsed as Partial<BookingWindow> | null
  if (
    !candidate || typeof candidate.start !== 'string' || typeof candidate.end !== 'string'
    || !timePattern.test(candidate.start) || !timePattern.test(candidate.end) || candidate.start === candidate.end
  ) {
    throw new AppError(500, 'BOOKING_WINDOW_INVALID', 'Cấu hình khung giờ nhận đặt bàn của quán không hợp lệ.')
  }
  return { start: candidate.start, end: candidate.end }
}

/** Phút trong ngày (0–1439) có nằm trong khung không, tính cả hai đầu. */
export function bookingWindowAccepts(window: BookingWindow, minutesOfDay: number): boolean {
  const start = toMinutes(window.start)
  const end = toMinutes(window.end)
  return end > start
    ? minutesOfDay >= start && minutesOfDay <= end
    : minutesOfDay >= start || minutesOfDay <= end
}

export function bookingWindowStartMinutes(window: BookingWindow): number {
  return toMinutes(window.start)
}

export function bookingWindowEndMinutes(window: BookingWindow): number {
  return toMinutes(window.end)
}

export function bookingWindowMessage(window: BookingWindow): string {
  return `Quán chỉ nhận đặt bàn từ ${window.start} đến ${window.end}.`
}
