import type { Permission } from "@/domain/access"
import { api } from "@/services"
import { useUi } from "@/state/ui"
import type { FloorActionCapabilities, FloorActionModel, FloorActionOps } from "../floor/floor-actions"
import type { WaiterFloorModel } from "./use-waiter-floor"

export function initWaiterFloor() {
  useUi.setState({
    floorMode: "live",
    pick: null,
    pickSelection: [],
    draft: null,
    bookingOpen: false,
    walkInOpen: false,
    selectedTableId: null,
  })
}

export function waiterActionModel({ states, byId, tables, zones, floor, catalog }: WaiterFloorModel): FloorActionModel {
  const bookable = new Set(zones.filter((z) => z.isBookable).map((z) => z.id))
  const freeIds = new Set(
    tables
      .filter((t) => {
        const state = states.get(t.id)?.state
        return (state === "free" || state === "spare") && bookable.has(t.zoneId)
      })
      .map((t) => t.id),
  )
  return {
    states,
    byId,
    floor,
    catalog,
    freeIds,
    label(id) {
      const table = byId.get(id)
      return table?.kind === "BAR_SEAT" ? `Bar ${table.seqNo}` : (table?.code ?? `#${id}`)
    },
  }
}
export function waiterCapabilities(can: (permission: Permission) => boolean): FloorActionCapabilities {
  return {
    canMoveVisit: can("visit.move"),
    canCombine: can("visit.combine"),
    canGroup: can("table.group.service"),
    canSplitVisit: can("visit.split"),
    canAssign: false,
    canCheckIn: false,
    canCancelBooking: false,
    canEndVisit: false,
  }
}
export const waiterFloorOps: FloorActionOps = {
  moveVisit: ({ visitId, version, tableIds, capacityOverrideConfirmed }) =>
    api.updateWaiterVisitTables({ visitId, version, tableIds, mode: "MOVE", capacityOverrideConfirmed }),
  combineVisit: ({ visitId, version, tableIds, capacityOverrideConfirmed }) =>
    api.updateWaiterVisitTables({ visitId, version, tableIds, mode: "MERGE", capacityOverrideConfirmed }),
}
