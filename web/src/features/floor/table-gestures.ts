/**
 * 13/12/2026 — chạm đúp trên ô bàn.
 *
 * Bàn trống: bật chế độ Ghép bàn với bàn này chọn sẵn. Bàn đã đặt của hôm nay: check-in (gửi sau
 * 5 giây, có Hoàn tác). Bàn đang có khách: không gán gì, chạm nhầm không được đuổi khách đang ngồi.
 *
 * File này chỉ quyết định; màn gọi lo API và thông báo.
 */
import type { BusinessDate } from "@/lib/time"
import type { ClaimView } from "@/domain/models"
import type { FloorModel } from "./use-floor-model"

/** Hai lần chạm cùng bàn cách nhau không quá chừng này thì tính là chạm đúp. */
export const DOUBLE_TAP_MS = 300

export function isDoubleTap(prev: { id: number; at: number } | null, id: number, at: number): boolean {
  return !!prev && prev.id === id && at - prev.at <= DOUBLE_TAP_MS
}

export type DoubleTapPlan =
  | { kind: "none" }
  | { kind: "merge"; tableId: number }
  | { kind: "checkin"; claim: ClaimView }
  | { kind: "blocked"; message: string }

export function planDoubleTap(
  model: Pick<FloorModel, "states" | "freeIds" | "floor">,
  tableId: number,
  today: BusinessDate,
  pending: ReadonlySet<number>,
): DoubleTapPlan {
  if (pending.has(tableId)) return { kind: "none" }
  const claim = model.states.get(tableId)?.claim
  if (!claim) return model.freeIds.has(tableId) ? { kind: "merge", tableId } : { kind: "none" }
  // Chỉ booking đặt thẳng: khách đang ngồi không gán gì, booking giữ từ Bàn chờ check-in trong chi tiết bàn.
  if (claim.visitId || !claim.reservationId || claim.waitlistEntryId) return { kind: "none" }
  if (model.floor?.businessDate !== today) return { kind: "blocked", message: "Chỉ check-in được đặt bàn của hôm nay." }
  return { kind: "checkin", claim }
}

export type LastTap = { id: number; at: number } | null

/**
 * Canvas gọi mỗi lần chạm một bàn. Chạm đầu luôn là chạm thường (mở cửa sổ bàn ngay, không chờ);
 * chạm lại cùng bàn trong `DOUBLE_TAP_MS` là chạm đúp và xoá mốc, để chạm thứ ba không thành đúp nữa.
 */
export function resolveTableTap(
  last: LastTap,
  id: number,
  at: number,
  acceptsDoubleTap: boolean,
): { action: "click" | "double"; last: LastTap } {
  if (acceptsDoubleTap && isDoubleTap(last, id, at)) return { action: "double", last: null }
  return { action: "click", last: { id, at } }
}
