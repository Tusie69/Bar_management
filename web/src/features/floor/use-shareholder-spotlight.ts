/** 20/12/2026 — trạng thái nút ⭐ Cổ đông của một sơ đồ (xem `shareholder-star.tsx`). */
import { useMemo, useState } from "react"
import type { FloorGroup, FloorTableState } from "@/domain/models"
import { shareholderSpotlight } from "@/domain/referrers"

export interface ShareholderSpotlightState {
  count: number
  active: boolean
  toggle: () => void
  /** Ô bàn cần sáng; rỗng khi tắt. Truyền thẳng vào `goldIds` của sơ đồ. */
  goldIds: number[]
}

export function useShareholderSpotlight(
  states: ReadonlyMap<number, FloorTableState> | undefined,
  groups?: readonly FloorGroup[],
): ShareholderSpotlightState {
  const [active, setActive] = useState(false)
  const spotlight = useMemo(() => shareholderSpotlight(states, groups), [states, groups])
  const goldIds = useMemo(() => (active ? spotlight.tableIds : []), [active, spotlight.tableIds])
  return {
    count: spotlight.count,
    active,
    toggle: () => setActive((on) => !on),
    goldIds,
  }
}
