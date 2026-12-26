/** Ô bàn trên sơ đồ Thu ngân: số tiền gọn, và màu nói bàn đang ở bước nào. */
import type { FloorTableState } from "@/domain/models"
import type { FloorCellTone } from "@/features/floor/floor-canvas"
import { BILL_REQUEST_TONE, WAITER_PHASE_TONE } from "@/features/waiter/waiter-phase"
import { formatCompactVnd, type PayBillSummary } from "@/services/payment"

/** Bàn vừa báo trong khoảng này thì nhấp nháy, sau đó chỉ còn màu. */
const FRESH_REQUEST_MS = 10_000

type States = ReadonlyMap<number, FloorTableState>

/** Lượt khách của ô bàn; `null` khi bàn trống. */
export function visitOf(states: States, tableId: number): string | null {
  const visitId = states.get(tableId)?.claim?.visitId
  return visitId == null ? null : String(visitId)
}

export function cashierTones(states: States, sessions: readonly PayBillSummary[]): Map<number, FloorCellTone> {
  const byVisit = new Map(sessions.map((session) => [session.visitId, session]))
  const tones = new Map<number, FloorCellTone>()
  for (const tableId of states.keys()) {
    const visitId = visitOf(states, tableId)
    if (visitId === null) continue
    const session = byVisit.get(visitId)
    // Còn trên sơ đồ mà không còn trong danh sách cần thu: đã trả xong, bàn sắp về trống.
    if (!session) {
      tones.set(tableId, WAITER_PHASE_TONE.PAYMENT)
      continue
    }
    const tone = session.billRequest
      ? BILL_REQUEST_TONE
      : session.status === "AWAITING_PAYMENT" || (session.unpaidBillCount ?? 0) > 0
        ? WAITER_PHASE_TONE.AWAITING_PAYMENT
        : WAITER_PHASE_TONE.DINING
    tones.set(tableId, { ...tone, short: session.hasOrderLines ? formatCompactVnd(session.dueVnd) : "chưa gọi" })
  }
  return tones
}

/** Bàn chạm được: có khách và chưa trả xong. */
export function openableTables(states: States, sessions: readonly PayBillSummary[]): Set<number> {
  const open = new Set(sessions.map((session) => session.visitId))
  return new Set([...states.keys()].filter((tableId) => open.has(visitOf(states, tableId) ?? "")))
}

export const tablesOfVisits = (states: States, visitIds: readonly string[]): number[] =>
  [...states.keys()].filter((tableId) => visitIds.includes(visitOf(states, tableId) ?? ""))

export function freshlyAsking(states: States, sessions: readonly PayBillSummary[], at: Date | null): number[] {
  if (!at) return []
  const fresh = sessions.filter(
    ({ billRequest }) => billRequest && at.getTime() - Date.parse(billRequest.requestedAt) < FRESH_REQUEST_MS,
  )
  return tablesOfVisits(
    states,
    fresh.map((session) => session.visitId),
  )
}
