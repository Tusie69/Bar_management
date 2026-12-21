import { useRef } from "react"
import { useUi } from "@/state/ui"
import { applyLayoutSweep } from "./layout-merge"
import type { FloorActionModel } from "./floor-actions"

/**
 * 16/12/2026 — chế độ Ghép bàn: handler `onTableSweep` cho `FloorCanvas` (chạm vào bàn rồi rê để
 * chọn/bỏ nhiều bàn một lượt). Trả `undefined` khi tắt, để canvas giữ cử chỉ cũ.
 * Dùng chung cho sơ đồ máy tính (`floor-page`) và điện thoại (`mobile/map`).
 */
export function useLayoutSweep(model: FloorActionModel, enabled: boolean) {
  const base = useRef<number[] | null>(null)
  if (!enabled) return undefined
  return (sweptIds: number[], phase: "move" | "end") => {
    if (phase === "end") {
      base.current = null
      return
    }
    base.current ??= useUi.getState().pickSelection
    applyLayoutSweep(model, base.current, sweptIds)
  }
}
