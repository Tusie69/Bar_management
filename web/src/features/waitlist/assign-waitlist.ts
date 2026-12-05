import type { WaitlistEntryView } from "@/domain/models"
import { api } from "@/services"

/**
 * Feedback 04/12/2026 (a Hưng): khách xếp vào từ bàn chờ thì Lễ tân được chọn **Mở Walk-in**
 * hay **Đặt bàn**.
 *
 * Có trường hợp khách gọi đến trước ca, chưa xếp được lịch nên xếp tạm bàn chờ; khi xếp lịch
 * cho khách đó thì phải tính là đặt trước, không phải walk-in.
 *
 * - `"walk-in"`: mở lượt khách ngay (`arrived: true`) — khách đang đứng ở quán.
 * - `"booking"`: API tạo booking từ mục chờ, đổi mục chờ sang `ADVANCE_RESERVATION` và giữ bàn.
 *   Khách đếm là đặt trước ở mọi báo cáo và ở text Zalo.
 *
 * Mục chờ `ADVANCE_RESERVATION` vốn đã là đặt trước nên chỉ đi nhánh `"booking"`.
 */
export type WaitlistSeatMode = "walk-in" | "booking"

/** Mặc định của một mục chờ: Walk-in mở lượt ngay, khách đặt trước thì giữ bàn. */
export function defaultSeatMode(entry: WaitlistEntryView): WaitlistSeatMode {
  return entry.kind === "WALK_IN" ? "walk-in" : "booking"
}

/** Present Walk-ins open a Visit; advance reservations hold tables until check-in. */
export function assignWaitlistTables(
  entry: WaitlistEntryView,
  tableIds: number[],
  overrideReason?: string,
  mode: WaitlistSeatMode = defaultSeatMode(entry),
) {
  const guestCount = entry.partySize || 1
  // Chỉ mục chờ Walk-in mới mở được lượt khách ngay; khách đặt trước check-in từ booking.
  const arrived = mode === "walk-in" && entry.kind === "WALK_IN"
  if (api.mode === "http")
    return api.seatWaitlist({ entryId: entry.id, version: entry.version, guestCount, tableIds, ...(arrived ? { arrived: true } : {}), overrideReason })
  return (async () => {
    if (!overrideReason) await api.claimWaitlist(entry.id, entry.version)
    const fresh = (await api.listWaitlist(entry.businessDate)).find((x) => x.id === entry.id) ?? entry
    return api.recordContact({
      entryId: entry.id,
      version: fresh.version,
      channel: "IN_PERSON",
      outcome: "ACCEPTED",
      offeredTableIds: tableIds,
      overrideReason,
    })
  })()
}
