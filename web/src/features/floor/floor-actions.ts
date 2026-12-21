/**
 * 21/12/2026 — quyền và lệnh gọi máy chủ của bộ thao tác sơ đồ (kéo đổi/ghép/tách bàn).
 *
 * Màn Lễ tân dùng mặc định ở đây. Màn khác (Phục vụ) truyền quyền và lệnh riêng vào
 * `useFloorQuickActions` / `LayoutMergeControls` thay vì để bộ thao tác tự rẽ nhánh theo vai.
 */
import type { MutationResult } from "@/domain/models"
import type { ActionConfirmations } from "@/hooks/use-action"
import { api } from "@/services"
import { useCan } from "@/state/session"
import type { FloorModel } from "./use-floor-model"

/** Phần của model sơ đồ mà bộ thao tác thật sự đọc. */
export type FloorActionModel = Pick<FloorModel, "states" | "freeIds" | "label" | "floor" | "byId" | "catalog">

export interface FloorActionCapabilities {
  canMoveVisit: boolean
  canAssign: boolean
  canGroup: boolean
  canCombine: boolean
  canSplitVisit: boolean
  canCheckIn: boolean
  canCancelBooking: boolean
  canEndVisit: boolean
}

export interface VisitTablesChange extends ActionConfirmations {
  visitId: number
  version: number
  currentTableIds: number[]
  /** Bộ bàn CUỐI CÙNG của khách. */
  tableIds: number[]
  overrideReason?: string
}

export interface FloorActionOps {
  moveVisit(input: VisitTablesChange): Promise<MutationResult>
  combineVisit(input: VisitTablesChange): Promise<MutationResult>
}

/** Lễ tân: đổi bàn đi `moveClaim`; ghép chỉ gửi các bàn thêm vào, như trước đây. */
export const receptionFloorOps: FloorActionOps = {
  moveVisit: ({ visitId, version, tableIds, overrideReason, currentTableIds: _current, ...confirmations }) =>
    api.moveClaim({ claim: { visitId, version }, tableIds, overrideReason, ...confirmations }),
  combineVisit: ({ visitId, version, tableIds, currentTableIds, overrideReason, ...confirmations }) =>
    api.combineTables({
      claim: { visitId, version },
      addTableIds: tableIds.filter((id) => !currentTableIds.includes(id)),
      ...(overrideReason === undefined ? {} : { overrideReason }),
      ...confirmations,
    }),
}

export function useReceptionCapabilities(): FloorActionCapabilities {
  return {
    canMoveVisit: useCan("visit.move"),
    canAssign: useCan("table.assign"),
    canGroup: useCan("table.group.manage"),
    canCombine: useCan("visit.combine"),
    canSplitVisit: useCan("visit.split"),
    canCheckIn: useCan("visit.checkin"),
    canCancelBooking: useCan("reservation.cancel"),
    canEndVisit: useCan("visit.end"),
  }
}
