/**
 * 13/12/2026 — chạm đúp trên ô bàn.
 *
 * Bàn trống: bật chế độ Ghép bàn với bàn này chọn sẵn. Bàn đã đặt của hôm nay: check-in (gửi sau
 * 5 giây, có Hoàn tác); chạm đúp lần nữa trong lúc chờ là hủy. 14/12/2026: bàn đang có khách đến từ booking, check-in chưa quá 15 phút: hủy
 * check-in (booking về Đã đặt, máy chủ còn chặn nếu đã gọi món/có hoá đơn). Walk-in: không làm gì.
 *
 * File này chỉ quyết định; màn gọi lo API và thông báo.
 */
import type { BusinessDate } from "@/lib/time"
import type { ClaimView } from "@/domain/models"
import type { FloorModel } from "./use-floor-model"

/** Hai lần chạm cùng bàn cách nhau không quá chừng này thì tính là chạm đúp. */
export const DOUBLE_TAP_MS = 250

/** Hủy check-in chỉ để sửa check-in nhầm: trong 15 phút (máy chủ kiểm lại). */
export const UNDO_CHECKIN_WINDOW_MS = 15 * 60_000

export function isDoubleTap(prev: { id: number; at: number } | null, id: number, at: number): boolean {
  return !!prev && prev.id === id && at - prev.at <= DOUBLE_TAP_MS
}

export type DoubleTapPlan =
  | { kind: "none" }
  | { kind: "merge"; tableId: number }
  | { kind: "checkin"; claim: ClaimView }
  /** Check-in vừa chạm đúp còn đang chờ 5 giây (hoặc đang gửi). */
  | { kind: "cancelPending"; claim: ClaimView }
  | { kind: "undoCheckin"; claim: ClaimView }
  | { kind: "blocked"; message: string }

export function planDoubleTap(
  model: Pick<FloorModel, "states" | "freeIds" | "floor">,
  tableId: number,
  today: BusinessDate,
  pending: ReadonlySet<number>,
  now: Date,
): DoubleTapPlan {
  const claim = model.states.get(tableId)?.claim
  // 15/12/2026: trước đây trả "none" nên chạm đúp lần hai mở cửa sổ bàn thay vì hủy check-in.
  if (pending.has(tableId)) return claim?.reservationId ? { kind: "cancelPending", claim } : { kind: "none" }
  if (!claim) return model.freeIds.has(tableId) ? { kind: "merge", tableId } : { kind: "none" }
  if (claim.visitId) {
    // Chỉ khách đến từ booking; walk-in chạm nhầm không được đuổi khách đang ngồi.
    if (claim.origin !== "RESERVATION") return { kind: "none" }
    if (model.floor?.businessDate !== today)
      return { kind: "blocked", message: "Chỉ hủy check-in được đặt bàn của hôm nay." }
    if (now.getTime() - new Date(claim.startsAt).getTime() > UNDO_CHECKIN_WINDOW_MS)
      return { kind: "blocked", message: "Đã check-in quá 15 phút, không hủy được." }
    return { kind: "undoCheckin", claim }
  }
  // Booking đặt thẳng; booking giữ từ Bàn chờ check-in trong chi tiết bàn.
  if (!claim.reservationId || claim.waitlistEntryId) return { kind: "none" }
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
