import type { ReceptionGuestCountManualValues } from "@/domain/models"

/**
 * Hai ô Lễ tân còn gõ tay. Yêu cầu 10/12/2026: Bàn đặt, Khách đặt, O, N do hệ thống tự đếm.
 * Yêu cầu 12/12/2026: "Tổng đã tới" tự cộng = Trước 21:30 + Sau 21:30, không gõ tay nữa.
 */
export const guestCountKeys = ["arrivedBefore", "arrivedAfter"] as const

export type GuestCountKey = (typeof guestCountKeys)[number]
export type GuestCountDraft = Record<GuestCountKey, string>

export const guestCountDraft = (value: Pick<ReceptionGuestCountManualValues, GuestCountKey>): GuestCountDraft =>
  Object.fromEntries(guestCountKeys.map((key) => [key, String(value[key])])) as GuestCountDraft

/** Tổng đã tới luôn bằng Trước 21:30 + Sau 21:30 (yêu cầu 12/12/2026). */
export const guestCountTotal = (value: Pick<ReceptionGuestCountManualValues, GuestCountKey>): number =>
  value.arrivedBefore + value.arrivedAfter

export function parseGuestCountDraft(draft: GuestCountDraft): ReceptionGuestCountManualValues | null {
  const values = {} as Record<GuestCountKey, number>
  for (const key of guestCountKeys) {
    if (!/^\d+$/.test(draft[key])) return null
    const value = Number(draft[key])
    if (!Number.isSafeInteger(value) || value < 0 || value > GUEST_COUNT_MAX) return null
    values[key] = value
  }
  const arrivedTotal = guestCountTotal(values)
  if (arrivedTotal > GUEST_COUNT_MAX) return null
  return { ...values, arrivedTotal }
}

/** Tổng hiện trong ô sửa khi Lễ tân đang gõ: ô trống/sai tính như 0. */
export function draftGuestCountTotal(draft: GuestCountDraft): number {
  return guestCountKeys.reduce((sum, key) => sum + (/^\d+$/.test(draft[key]) ? Number(draft[key]) : 0), 0)
}

/** Trần của một ô đếm khách: UNSIGNED INT của máy chủ. */
export const GUEST_COUNT_MAX = 4_294_967_295

/**
 * Bấm + hoặc − trên một ô đếm khách.
 *
 * Ô đang trống (hoặc đang chứa thứ không phải số) tính như 0, nên bấm + lần
 * đầu ra 1 chứ không ra chuỗi rỗng. Kẹp trong [0, trần] để nút không bao giờ
 * đẩy ô sang giá trị mà `parseGuestCountDraft` từ chối.
 */
export function stepGuestCountValue(current: string, delta: number): string {
  const base = /^\d+$/.test(current) ? Number(current) : 0
  const next = Math.min(GUEST_COUNT_MAX, Math.max(0, base + delta))
  return String(next)
}
