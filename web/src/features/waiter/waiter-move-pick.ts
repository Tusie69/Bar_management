import { bookingAllowedHint, earliestBooking } from "../floor/booking-hint"
import type { FloorActionModel } from "../floor/floor-actions"

export interface WaiterMovePick {
  visitId: number
  version: number
  sourceIds: number[]
  partySize: number
}

export function movePickState(model: FloorActionModel, pick: WaiterMovePick, selection: readonly number[]) {
  const claim = model.states.get(pick.sourceIds[0])?.claim
  if (
    claim?.visitId !== pick.visitId ||
    claim.tableIds.length !== pick.sourceIds.length ||
    !pick.sourceIds.every((id) => claim.tableIds.includes(id))
  )
    return null
  const canPick = (id: number) => model.freeIds.has(id) && !claim.tableIds.includes(id) && !model.states.get(id)?.claim
  const booked = earliestBooking(model.states, selection)
  const hint = selection.some((id) => !canPick(id))
    ? "Bàn vừa thay đổi. Chọn lại bàn trống."
    : booked
      ? bookingAllowedHint(model.label(booked.tableId), booked.at)
      : `Chạm một hoặc nhiều bàn trống cho đoàn ${claim.partySize ?? pick.partySize} khách.`
  return { claim, canPick, hint }
}
