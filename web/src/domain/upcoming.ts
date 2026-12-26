import type { ReservationView } from "./models"

/**
 * "Sắp đến" của mọi màn: khách đã đặt, chưa tới và chưa bị cảnh báo trễ. Booking chưa xếp bàn vẫn là khách sắp đến.
 * `soon`: chỉ lấy khách hẹn trong bấy nhiêu phút tới; khách quá giờ vài phút, chưa tới mốc trễ, vẫn được tính.
 */
export function isUpcoming(
  r: Pick<ReservationView, "status" | "warning" | "expectedAt">,
  soon?: { now: Date; minutes: number },
): boolean {
  if (r.status !== "BOOKED" || r.warning) return false
  return !soon || r.expectedAt.getTime() - soon.now.getTime() <= soon.minutes * 60_000
}
