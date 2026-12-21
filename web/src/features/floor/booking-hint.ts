/**
 * 21/12/2026 — giờ đặt của bàn trên sơ đồ Phục vụ.
 *
 * Sơ đồ Phục vụ hiện bàn đã đặt như bàn trống, kèm `nextBookingAt` (chỉ giờ, không biết khách là ai).
 * Màn Lễ tân không mang trường này nên mọi hàm ở đây trả "không có lịch" và hành vi của họ không đổi.
 */
import { fmtTime } from "@/lib/time"
import type { FloorActionModel } from "./floor-actions"

/** Bàn có lịch đặt sớm nhất trong các bàn này; so theo thời điểm, không theo chữ. `null` = không bàn nào có lịch. */
export function earliestBooking(
  states: FloorActionModel["states"],
  tableIds: readonly number[],
): { tableId: number; at: Date } | null {
  let found: { tableId: number; at: Date } | null = null
  for (const tableId of tableIds) {
    const at = states.get(tableId)?.nextBookingAt
    if (at && (!found || at.getTime() < found.at.getTime())) found = { tableId, at }
  }
  return found
}

/** Chuyển/ghép khách đang ngồi vào bàn có lịch: được, chỉ nhắc giờ. */
export const bookingAllowedHint = (code: string, at: Date) => `${code} có lịch đặt ${fmtTime(at)}. Vẫn chuyển được.`

/** Sắp xếp bàn trống có bàn đã đặt: Phục vụ không được làm. */
export const bookingBlockedHint = (code: string, at: Date) => `${code} có lịch đặt ${fmtTime(at)}. Nhờ Lễ tân đổi.`
