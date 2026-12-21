import type { ClaimView } from "@/domain/models"
import type { FloorActionModel } from "./floor-actions"
import { earliestBooking } from "./booking-hint"
import { layoutMembers } from "./layout-merge"
import { swapSide } from "./table-drag"

const sameTables = (actual: number[], expected: number[]) =>
  actual.length === expected.length && expected.every((id) => actual.includes(id))

/** Chỉ đảo thao tác khi đúng lượt khách hoặc lịch đặt vẫn giữ đúng bộ bàn sau thao tác. */
export function undoClaim(model: FloorActionModel, original: ClaimView, expected: number[]) {
  const before = swapSide(original)
  const current = model.states.get(expected[0])?.claim
  if (!before || !current || !sameTables(current.tableIds, expected)) return null
  const after = swapSide(current)
  return after?.kind === before.kind && after.id === before.id ? current : null
}

/** Tách một bàn khỏi cụm đôi làm tan cụm. Cụm lớn hơn phải còn nguyên phần giữ lại. */
export function canUndoIdleSplit(model: FloorActionModel, ids: number[], detached: number) {
  const kept = ids.filter((id) => id !== detached)
  return (
    ids.every((id) => model.freeIds.has(id) && !model.states.get(id)?.claim) &&
    !earliestBooking(model.states, ids) &&
    layoutMembers(model, detached).length === 1 &&
    sameTables(layoutMembers(model, kept[0]), kept)
  )
}
