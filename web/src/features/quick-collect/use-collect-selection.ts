/** Các lượt khách đang được chọn để thu chung. Chọn theo LƯỢT, nên hai ô của một cụm chỉ là một. */
import { useMemo, useState } from "react"
import type { PayBillSummary } from "@/services/payment"

export interface CollectSelection {
  active: boolean
  visitIds: readonly string[]
  start(visitId?: string): void
  toggle(visitId: string): void
  add(visitIds: readonly string[]): void
  stop(): void
}

/** Bàn chưa gọi món thì không có gì để thu chung; bàn đang gộp thì thu ở bill gộp. */
export const canJoin = (session: PayBillSummary): boolean =>
  session.hasOrderLines !== false && session.dueVnd > 0 && !session.merge

export const addVisits = (current: readonly string[], more: readonly string[]): string[] => [
  ...new Set([...current, ...more]),
]

export const toggleVisit = (current: readonly string[], visitId: string): string[] =>
  current.includes(visitId) ? current.filter((id) => id !== visitId) : [...current, visitId]

export function useCollectSelection(sessions: readonly PayBillSummary[]): CollectSelection {
  /** `null`: không ở chế độ chọn. */
  const [picked, setPicked] = useState<readonly string[] | null>(null)
  return useMemo(() => {
    // Bàn vừa được thu ở máy khác thì tự rời khỏi lựa chọn.
    const joinable = new Set(sessions.filter(canJoin).map((session) => session.visitId))
    const only = (visitIds: readonly string[]) => visitIds.filter((id) => joinable.has(id))
    return {
      active: picked !== null,
      visitIds: only(picked ?? []),
      start: (visitId) => setPicked(only(visitId ? [visitId] : [])),
      toggle: (visitId) => setPicked((current) => toggleVisit(current ?? [], visitId)),
      add: (visitIds) => setPicked((current) => addVisits(current ?? [], only(visitIds))),
      stop: () => setPicked(null),
    }
  }, [picked, sessions])
}
