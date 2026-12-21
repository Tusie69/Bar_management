import type { ReceptionGuestCountManualValues, ReceptionOutCancelled } from "@/domain/models"
import { GUEST_COUNT_SPLIT } from "./guest-count"

/**
 * Hai ô Lễ tân còn gõ tay. Yêu cầu 10/12/2026: Bàn đặt, Khách đặt, O, N do hệ thống tự đếm.
 * Yêu cầu 12/12/2026: "Tổng đã tới" tự cộng = Trước 21:30 + Sau 21:30, không gõ tay nữa.
 */
export const guestCountKeys = ["arrivedBefore", "arrivedAfter"] as const

/** 21/12/2026: thêm hai ô Bàn out / Bàn hủy khi quán tắt tự đếm trong Cài đặt. */
export const outCancelKeys = ["outTables", "cancelledTables"] as const

export type GuestCountKey = (typeof guestCountKeys)[number]
export type OutCancelKey = (typeof outCancelKeys)[number]
export type GuestCountEditKey = GuestCountKey | OutCancelKey
export type GuestCountDraft = Record<GuestCountKey, string> & Partial<Record<OutCancelKey, string>>

export const guestCountDraft = (
  value: Pick<ReceptionGuestCountManualValues, GuestCountKey> & { exits?: ReceptionOutCancelled },
): GuestCountDraft => ({
  arrivedBefore: String(value.arrivedBefore),
  arrivedAfter: String(value.arrivedAfter),
  ...(value.exits && !value.exits.auto
    ? { outTables: String(value.exits.outTables), cancelledTables: String(value.exits.cancelledTables) }
    : {}),
})

/** Các ô đang có trong bản nháp, theo thứ tự trên màn. */
export const guestCountDraftKeys = (draft: GuestCountDraft): GuestCountEditKey[] => [
  ...guestCountKeys,
  ...outCancelKeys.filter((key) => draft[key] !== undefined),
]

/** Tổng đã tới luôn bằng Trước 21:30 + Sau 21:30 (yêu cầu 12/12/2026). */
export const guestCountTotal = (value: Pick<ReceptionGuestCountManualValues, GuestCountKey>): number =>
  value.arrivedBefore + value.arrivedAfter

export function parseGuestCountDraft(draft: GuestCountDraft): ReceptionGuestCountManualValues | null {
  const values = {} as Record<GuestCountKey, number> & Partial<Record<OutCancelKey, number>>
  for (const key of guestCountDraftKeys(draft)) {
    const raw = draft[key] ?? ""
    if (!/^\d+$/.test(raw)) return null
    const value = Number(raw)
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

/**
 * 13/12/2026: nút + − ngoài sơ đồ cộng vào ô theo giờ thật lúc bấm. Trước 21:30 là "Trước 21:30";
 * từ 21:30, và cả sau nửa đêm (ca vẫn tính cho tối hôm trước), là "Sau 21:30".
 * `hhmm` là giờ địa phương của quán, dạng "HH:MM".
 */
export function guestCountSlotAt(hhmm: string): GuestCountKey {
  const [h, m] = hhmm.split(":").map(Number)
  if (h < 12) return "arrivedAfter"
  return h * 60 + m < GUEST_COUNT_SPLIT.hour * 60 + GUEST_COUNT_SPLIT.minute ? "arrivedBefore" : "arrivedAfter"
}

/** Cộng/trừ một ô, kẹp trong [0, trần], tổng luôn = Trước + Sau. */
export function stepGuestCount(
  value: Pick<ReceptionGuestCountManualValues, GuestCountKey>,
  key: GuestCountKey,
  delta: number,
): ReceptionGuestCountManualValues {
  const next = { arrivedBefore: value.arrivedBefore, arrivedAfter: value.arrivedAfter }
  next[key] = Math.min(GUEST_COUNT_MAX, Math.max(0, next[key] + delta))
  return { ...next, arrivedTotal: guestCountTotal(next) }
}
