/**
 * Yêu cầu 21/12/2026 — bật/tắt tự đếm từng số của cửa sổ Đếm khách (máy chủ: `venues/auto-counts.ts`).
 * Bật: hệ thống đếm, chỉ đọc. Tắt: Lễ tân tự điền trong bảng Sửa, và text xuất in đúng số đó.
 */
import type { ReceptionGuestCount } from "./models"

/** `reservedTables` là ô "Đã đặt" (khách chưa tới đang giữ bàn), khác `bookedTables` là "Tổng bàn đặt". */
export const AUTO_COUNT_KEYS = [
  "bookedTables",
  "bookedGuests",
  "returningGuests",
  "newGuests",
  "walkInTables",
  "reservedTables",
  "inUseTables",
  "outTables",
  "cancelledTables",
] as const

export type AutoCountKey = (typeof AUTO_COUNT_KEYS)[number]
export type AutoCounts = Record<AutoCountKey, boolean>
export type ManualCounts = Partial<Record<AutoCountKey, number>>

export const AUTO_COUNT_LABEL: Record<AutoCountKey, string> = {
  bookedTables: "Tổng bàn đặt",
  bookedGuests: "Tổng khách đặt",
  returningGuests: "Đã từng đặt bàn (O)",
  newGuests: "Chưa từng đặt bàn (N)",
  walkInTables: "Bàn Walk-in",
  reservedTables: "Bàn đã đặt, chưa tới",
  inUseTables: "Bàn đang sử dụng",
  outTables: "Bàn out",
  cancelledTables: "Bàn hủy",
}

export const allAutoCounts = (): AutoCounts =>
  Object.fromEntries(AUTO_COUNT_KEYS.map((key) => [key, true])) as AutoCounts

/** Máy chủ chưa nâng cấp không trả công tắc nào: coi như mọi số tự đếm. */
export const autoCountsOf = (count: Pick<Partial<ReceptionGuestCount>, "auto">): AutoCounts => ({
  ...allAutoCounts(),
  ...count.auto,
})

export function countValue(count: Partial<ReceptionGuestCount>, key: AutoCountKey): number {
  switch (key) {
    case "walkInTables":
    case "inUseTables":
      return count.live?.[key] ?? 0
    case "reservedTables":
      return count.live?.bookedTables ?? 0
    case "outTables":
    case "cancelledTables":
      return count.exits?.[key] ?? 0
    default:
      return count[key] ?? 0
  }
}
