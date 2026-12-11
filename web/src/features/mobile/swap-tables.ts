/**
 * Rule 11/12/2026: hai bàn đang ĐÃ ĐẶT có thể đổi vị trí cho nhau.
 *
 * Khi Lễ tân đổi bàn cho một booking đã có bàn, các bàn đang giữ cho booking KHÁC cùng ngày cũng
 * chạm được. Chạm đúng (và đủ) các bàn của một booking khác = đổi chỗ hai booking cho nhau.
 */
import type { ReservationView } from "@/domain/models"

export interface SwapCandidate {
  id: number
  version: number
  displayName: string
  tableIds: number[]
}

/** Các booking có thể đổi chỗ với `r`: cùng ngày, cùng đang Đã đặt, đều đang giữ bàn, không chung bàn. */
export function swapCandidates(
  r: ReservationView,
  reservations: readonly ReservationView[] | undefined,
  eligible: (other: ReservationView) => boolean = () => true,
): SwapCandidate[] {
  if (r.status !== "BOOKED" || !r.tableIds.length) return []
  const own = new Set(r.tableIds)
  return (reservations ?? [])
    .filter(
      (other) =>
        other.id !== r.id &&
        other.status === "BOOKED" &&
        other.businessDate === r.businessDate &&
        other.tableIds.length > 0 &&
        !other.tableIds.some((id) => own.has(id)) &&
        eligible(other),
    )
    .map((other) => ({
      id: other.id,
      version: other.version,
      displayName: other.displayName,
      tableIds: [...other.tableIds],
    }))
}

export type SwapDecision =
  | { kind: "none" }
  | { kind: "swap"; partner: SwapCandidate }
  | { kind: "invalid"; message: string }

/** Lựa chọn `ids` là đổi bàn thường, đổi chỗ với một booking, hay một tổ hợp không hợp lệ. */
export function resolveSwap(
  ids: readonly number[],
  candidates: readonly SwapCandidate[],
  codes: (tableIds: number[]) => string = (tableIds) => tableIds.join(" + "),
): SwapDecision {
  const picked = new Set(ids)
  const touched = candidates.filter((c) => c.tableIds.some((id) => picked.has(id)))
  if (!touched.length) return { kind: "none" }
  if (touched.length > 1) return { kind: "invalid", message: "Mỗi lần chỉ đổi chỗ với một đặt bàn." }
  const partner = touched[0]!
  const exact = picked.size === partner.tableIds.length && partner.tableIds.every((id) => picked.has(id))
  if (!exact)
    return {
      kind: "invalid",
      message: `Muốn đổi chỗ với ${partner.displayName} thì chọn đúng ${codes(partner.tableIds)}, không chọn thêm bàn khác.`,
    }
  return { kind: "swap", partner }
}
