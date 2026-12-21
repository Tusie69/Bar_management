/**
 * 13/12/2026 — thao tác nhanh trên sơ đồ, dùng chung cho màn Sơ đồ bàn và sơ đồ điện thoại.
 *
 * - Kéo khách/booking sang bàn trống: đổi ngay (máy chủ hoàn tác được, `useAction` hiện nút Hoàn tác).
 * - Kéo booking lên booking khác: đổi chỗ ngay; Hoàn tác = đổi chỗ lần nữa.
 * - Kéo khách đang ngồi lên booking hoặc khách khác (và ngược lại): đổi chỗ ngay, cụm bàn đứng yên;
 *   booking chỉ định / sát giờ thì hỏi xác nhận trước. Hoàn tác = đổi chỗ lần nữa.
 * - Kéo bàn trống sang bàn trống: ghép ngay; Hoàn tác = tách cụm vừa ghép.
 * - Kéo bàn trống thả lên bàn có khách/đã đặt: ghép thêm bàn cho khách; Hoàn tác = trả khách về bàn cũ.
 * - Kéo bàn vào vùng huỷ (khung danh sách khách quầy bar): tách bàn khỏi nhóm, huỷ booking hoặc trả bàn
 *   (`planDropOnCancelZone`). Huỷ booking và trả bàn hỏi xác nhận qua `DropCancelDialog`.
 * - Chạm đúp bàn trống: bật chế độ Ghép. Chạm đúp booking hôm nay: check-in sau 5 giây, Hoàn tác
 *   hoặc chạm đúp lần nữa = huỷ.
 */
import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import type { ClaimView } from "@/domain/models"
import { reportError, useAction } from "@/hooks/use-action"
import { fmtDayMonth, type BusinessDate } from "@/lib/time"
import { api, clock } from "@/services"
import type { LayoutMutationResult } from "@/services/contracts"
import { useUi } from "@/state/ui"
import { bookingBlockedHint, earliestBooking } from "./booking-hint"
import { CHECK_IN_DELAY_MS, deferredCheckIns } from "./deferred-check-in"
import { receptionFloorOps, useReceptionCapabilities, type FloorActionCapabilities, type FloorActionModel, type FloorActionOps } from "./floor-actions"
import { floorViewDay } from "./floor-view-date"
import type { DropCancelRequest } from "./drop-cancel-dialog"
import { bookedIdleCluster, groupCode, startLayoutMerge } from "./layout-merge"
import { absorbedGroups, layoutUndoTarget, mergeIdleTables, mergeTargetGroup } from "./layout-merge-run"
import {
  cancelZoneHint,
  canDragTable,
  dragSourceKey,
  dropTargetPending,
  planDropOnCancelZone,
  planDropOutside,
  bookingVersion,
  resolveTableDrop,
  type CancelZonePlan,
  swapSide,
  type TableDropPlan,
} from "./table-drag"
import { previewTableDrop, type DropPreview } from "./drop-preview"
import { beginFloorAction, END_VISIT_UNDO_MS, FLOOR_UNDO_MS, nextFloorUndoId, showFloorUndo } from "./floor-undo-toast"
import { planDoubleTap } from "./table-gestures"

export interface FloorQuickActionsOptions {
  /** Ngày làm việc hiện tại (không phải ngày đang xem): chỉ booking của ngày này check-in được. */
  today: BusinessDate
  /** Booking giữ từ Bàn chờ: đi luồng Đổi bàn cũ với bàn đích chọn sẵn. */
  fallbackMove: (plan: Extract<TableDropPlan, { kind: "move" }>) => void
  /** Đóng cửa sổ bàn mà chạm đầu tiên vừa mở. */
  closeSheet: () => void
  /** Quyền của màn đang dùng. Bỏ trống = quyền của tài khoản Lễ tân. */
  capabilities?: FloorActionCapabilities
  /** Lệnh gọi máy chủ cho đổi/ghép bàn của khách đang ngồi. Bỏ trống = lệnh của Lễ tân. */
  ops?: FloorActionOps
}

export function useFloorQuickActions(model: FloorActionModel, opts: FloorQuickActionsOptions) {
  // 14/12/2026: mọi thông báo thành công của sơ đồ đi qua `nextFloorUndoId` — thao tác mới thay thông báo cũ.
  const { run, pending } = useAction({ toast: { nextId: nextFloorUndoId, durationMs: FLOOR_UNDO_MS } })
  const qc = useQueryClient()
  // Gọi hook vô điều kiện (quy tắc hook), rồi mới chọn quyền truyền từ ngoài hay quyền Lễ tân.
  const receptionCapabilities = useReceptionCapabilities()
  const { canMoveVisit, canAssign, canGroup, canCheckIn, canCombine, canCancelBooking, canEndVisit, canSplitVisit } =
    opts.capabilities ?? receptionCapabilities
  const ops = opts.ops ?? receptionFloorOps
  const [cancelRequest, setCancelRequest] = useState<DropCancelRequest>(null)
  // Hoàn tác bấm sau vài giây: phải đọc phiên bản mới nhất của sơ đồ lúc bấm, không phải lúc thả.
  const latest = useRef(model)
  useEffect(() => {
    latest.current = model
  }, [model])
  // Canvas có thể giữ hàm thả của lần vẽ trước: đọc trạng thái "đang lưu" qua ref, không qua closure.
  const saving = useRef(pending)
  useEffect(() => {
    saving.current = pending
  }, [pending])

  const codes = (ids: readonly number[]) => ids.map((id) => model.label(id)).join(" + ")
  const perms = { canMoveVisit, canAssign, canCombine, canGroup }

  /** 14/12/2026: nhãn/màu khi kéo — đúng quyết định `onDrop` sẽ làm. `overId` null = chưa ở trên bàn nào. */
  const previewDrop = (fromId: number, overId: number | null): DropPreview => {
    const m = latest.current
    const plan =
      overId === null
        ? null
        : resolveTableDrop(m, fromId, overId, useUi.getState().pendingCheckInTables, perms, saving.current)
    const group = m.floor?.groups.find((g) => g.version !== undefined && g.tableIds.includes(fromId))
    return previewTableDrop(plan, {
      fromIds: m.states.get(fromId)?.claim?.tableIds ?? [fromId],
      overId,
      label: m.label,
      groupOf: (id) => m.floor?.groups.find((g) => g.version !== undefined && g.tableIds.includes(id))?.tableIds ?? [id],
      idleGroup:
        !m.states.get(fromId)?.claim &&
        group?.version !== undefined &&
        group.tableIds.length > 1 &&
        !group.tableIds.some((id) => m.states.get(id)?.claim) &&
        !earliestBooking(m.states, group.tableIds),
      bookingAt: (ids) => earliestBooking(m.states, ids)?.at ?? null,
    })
  }

  const claimOfReservation = (reservationId: number): ClaimView | null => {
    for (const state of latest.current.states.values()) {
      if (state.claim?.reservationId === reservationId) return state.claim
    }
    return null
  }

  const swapBack = (firstId: number, secondId: number) => {
    const first = claimOfReservation(firstId)
    const second = claimOfReservation(secondId)
    if (!first || !second) {
      toast.error("Không hoàn tác được: một trong hai đặt bàn đã thay đổi.")
      return
    }
    void run(() =>
      api.swapReservationTables(
        { id: first.reservationId!, version: bookingVersion(first) ?? first.version },
        { id: second.reservationId!, version: bookingVersion(second) ?? second.version },
      ),
    )
  }

  /** Phiên bản mới nhất của một bên đổi chỗ (lượt khách hoặc booking), đọc lúc bấm Hoàn tác. */
  const currentSide = (side: { kind: "VISIT" | "RESERVATION"; id: number }) => {
    for (const state of latest.current.states.values()) {
      const c = state.claim
      if (!c) continue
      const s = swapSide(c)
      if (s && s.kind === side.kind && s.id === side.id) return s
    }
    return null
  }

  const swapSeatedBack = (
    first: { kind: "VISIT" | "RESERVATION"; id: number },
    second: { kind: "VISIT" | "RESERVATION"; id: number },
  ) => {
    const a = currentSide(first)
    const b = currentSide(second)
    if (!a || !b) {
      toast.error("Không hoàn tác được: một trong hai bàn đã thay đổi.")
      return
    }
    void run((_o, c) =>
      api.swapSeatedTables(a, b, c?.swapWarningsConfirmed ? { swapWarningsConfirmed: true } : undefined),
    )
  }

  /** Hoàn tác ghép bàn cho khách: trả khách/booking về đúng các bàn trước khi ghép (phiên bản mới nhất). */
  const uncombine = (claim: ClaimView, tableIds: number[]) => {
    let current: ClaimView | null = null
    for (const state of latest.current.states.values()) {
      const c = state.claim
      if (!c) continue
      if ((claim.visitId && c.visitId === claim.visitId) || (!claim.visitId && c.reservationId === claim.reservationId)) {
        current = c
        break
      }
    }
    if (!current) {
      toast.error("Không hoàn tác được: bàn của khách đã thay đổi.")
      return
    }
    const now = current
    void run((o) =>
      now.visitId
        ? ops.moveVisit({ visitId: now.visitId, version: now.version, currentTableIds: now.tableIds, tableIds, overrideReason: o })
        : api.assignTables(now.reservationId!, bookingVersion(now) ?? now.version, tableIds, o),
    )
  }

  const undoGroup = (snapshot: LayoutMutationResult["group"], day: BusinessDate | undefined) => {
    const current = latest.current
    const group = current.floor?.businessDate === day ? layoutUndoTarget(current, snapshot) : undefined
    if (!group || group.version === undefined || group.tableIds.some((id) => current.states.get(id)?.claim)) {
      toast.error("Không hoàn tác được: cụm bàn đã thay đổi.")
      return undefined
    }
    return group
  }

  const dissolve = (snapshot: LayoutMutationResult["group"], day: BusinessDate | undefined) => {
    const group = undoGroup(snapshot, day)
    if (!group) return
    void run(() => api.dissolveTableGroup({ groupId: group.id, version: group.version!, ...(day ? { businessDate: day } : {}) }))
  }

  // Bàn nguồn lúc bắt đầu kéo (xem `dragSourceKey`).
  const dragStart = useRef<{ tableId: number; key: string | null } | null>(null)

  /**
   * Thả được không: thao tác trước đã lưu xong và sơ đồ đã tải lại, và bàn nguồn còn đúng như lúc
   * bắt đầu kéo. Không thì báo và huỷ lượt kéo, không gửi gì lên máy chủ.
   */
  const sourceUnchanged = (fromId: number): boolean => {
    const start = dragStart.current
    dragStart.current = null
    if (saving.current) {
      toast.info("Đang lưu thao tác trước. Đợi một chút rồi kéo lại.")
      return false
    }
    if (!start || start.tableId !== fromId) return true
    if (dragSourceKey(latest.current, fromId) === start.key) return true
    toast.info(`${model.label(fromId)} vừa thay đổi trong lúc kéo. Kiểm tra lại sơ đồ rồi kéo lại.`)
    return false
  }

  const canStart = (tableId: number): boolean => {
    if (useUi.getState().pendingCheckInTables.includes(tableId)) return false
    const kind = canDragTable(model, tableId)
    const claim = model.states.get(tableId)?.claim
    const allowed = kind === "free" ? canGroup : kind === "claim" ? (claim?.visitId ? canMoveVisit : canAssign) : false
    dragStart.current = allowed ? { tableId, key: dragSourceKey(model, tableId) } : null
    return allowed
  }

  const onDrop = (fromId: number, toId: number) => {
    if (!sourceUnchanged(fromId)) return
    const model = latest.current
    const plan = resolveTableDrop(model, fromId, toId, useUi.getState().pendingCheckInTables, perms, saving.current)
    if (plan.kind !== "none" && plan.kind !== "blocked") beginFloorAction()
    switch (plan.kind) {
      case "none":
        return
      case "blocked":
        toast.info(plan.message)
        return
      case "move": {
        const { claim, target } = plan
        if (claim.visitId) {
          void run((o) =>
            ops.moveVisit({
              visitId: claim.visitId!,
              version: claim.version,
              currentTableIds: claim.tableIds,
              tableIds: target,
              overrideReason: o,
            }),
          )
          return
        }
        const version = bookingVersion(claim)
        if (claim.reservationId && version !== null) {
          void run((o) => api.assignTables(claim.reservationId!, version, target, o))
          return
        }
        opts.fallbackMove(plan)
        return
      }
      case "swap": {
        const { claim, partner } = plan
        const label = `${codes(claim.tableIds)} ↔ ${codes(plan.target)}`
        void run(
          () =>
            api.swapReservationTables(
              { id: claim.reservationId!, version: bookingVersion(claim)! },
              { id: partner.reservationId!, version: bookingVersion(partner)! },
            ),
          { silent: true },
        ).then((r) => {
          if (!r) return
          showFloorUndo(`Đã đổi chỗ ${label}`, { onUndo: () => swapBack(claim.reservationId!, partner.reservationId!) })
        })
        return
      }
      case "swapSeated": {
        const a = swapSide(plan.claim)
        const b = swapSide(plan.partner)
        if (!a || !b) return
        const label = `${codes(plan.claim.tableIds)} ↔ ${codes(plan.target)}`
        void run(
          (_o, c) =>
            api.swapSeatedTables(a, b, c?.swapWarningsConfirmed ? { swapWarningsConfirmed: true } : undefined),
          { silent: true },
        ).then((r) => {
          if (!r) return
          showFloorUndo(`Đã đổi chỗ ${label}`, { onUndo: () => swapSeatedBack(a, b) })
        })
        return
      }
      case "combine": {
        const { claim, addTableIds } = plan
        const before = [...claim.tableIds]
        const label = `${codes(addTableIds)} vào ${codes(before)}`
        void run(
          (_o, c) =>
            claim.visitId
              ? ops.combineVisit({
                  visitId: claim.visitId,
                  version: claim.version,
                  currentTableIds: before,
                  tableIds: [...before, ...addTableIds],
                  ...c,
                })
              : api.combineTables({
                  claim: { reservationId: claim.reservationId!, version: bookingVersion(claim)! },
                  addTableIds,
                  ...c,
                }),
          { silent: true },
        ).then((r) => {
          if (!r) return
          showFloorUndo(`Đã ghép ${label}`, { onUndo: () => uncombine(claim, before) })
        })
        return
      }
      case "merge": {
        const { tableIds } = plan
        // Thêm bàn vào cụm của bàn được thả lên: Hoàn tác chỉ bỏ các bàn vừa thêm, cụm cũ giữ nguyên.
        // Gộp hai cụm: Hoàn tác bỏ bàn ra rồi ghép lại cụm kia (cụm kia nhận ký hiệu mới).
        const existing = mergeTargetGroup(model, tableIds, toId)
        const absorbed = absorbedGroups(model, tableIds, existing)
        const day = model.floor?.businessDate
        void run((_o, c) => mergeIdleTables(model, tableIds, c, toId, day ? { businessDate: day } : {}), { silent: true }).then((r) => {
          if (!r) return
          if (existing && absorbed.length) {
            showFloorUndo(`Đã gộp ${codes(tableIds)} thành một cụm`, { onUndo: () => unmerge(r.group, day, absorbed.map((g) => g.tableIds)) })
            return
          }
          if (existing) {
            const added = tableIds.filter((id) => !existing.tableIds.includes(id))
            showFloorUndo(`Đã ghép ${codes(tableIds)}`, { onUndo: () => removeFromGroup(r.group, day, added) })
            return
          }
          showFloorUndo(`Đã ghép ${codes(tableIds)}`, { onUndo: () => dissolve(r.group, day) })
        })
        return
      }
    }
  }

  /**
   * Gửi check-in khi hết 5 giây. Không đi qua `run`: `run` từ chối khi đang có thao tác khác chạy,
   * mà check-in đến hạn lúc nào không biết trước — bị từ chối là mất lượt check-in.
   */
  const sendCheckIn = async (claim: ClaimView) => {
    try {
      await api.checkIn({ reservationId: claim.reservationId!, version: claim.version, guestCount: claim.partySize })
    } catch (e) {
      reportError(e)
    } finally {
      // Giữ cờ "đang chờ" tới khi sơ đồ có dữ liệu mới: bỏ sớm thì chạm đúp trong khe đó lại gửi
      // thêm một lượt check-in cho booking cũ.
      try {
        await qc.invalidateQueries()
      } finally {
        useUi.getState().setPendingCheckIn(claim.tableIds, false)
      }
    }
  }

  /** Chạm đúp lên bàn này có làm gì không (để canvas hoãn mở cửa sổ bàn ở chạm đầu). */
  const acceptsDoubleTap = (tableId: number): boolean => {
    const plan = planDoubleTap(model, tableId, opts.today, new Set(useUi.getState().pendingCheckInTables), clock.now())
    if (plan.kind === "merge") return canGroup
    if (plan.kind === "checkin" || plan.kind === "undoCheckin" || plan.kind === "cancelPending") return canCheckIn
    return plan.kind === "blocked"
  }

  const onDoubleTap = (tableId: number) => {
    const ui = useUi.getState()
    const plan = planDoubleTap(model, tableId, opts.today, new Set(ui.pendingCheckInTables), clock.now())
    if (plan.kind === "none") return
    opts.closeSheet()
    if (plan.kind === "blocked") {
      toast.info(plan.message)
      return
    }
    if (plan.kind === "merge") {
      if (canGroup) startLayoutMerge(model, plan.tableId)
      return
    }
    if (!canCheckIn) return
    if (plan.kind === "cancelPending") {
      // Không gọi `beginFloorAction`: nó gửi luôn check-in đang chờ.
      if (deferredCheckIns.cancel(`res-${plan.claim.reservationId}`)) {
        ui.setPendingCheckIn(plan.claim.tableIds, false)
        showFloorUndo(`Đã hủy check-in ${plan.claim.displayName}`)
      } else {
        toast.info("Đang gửi check-in. Đợi một chút rồi chạm đúp lại để hủy.")
      }
      return
    }
    if (plan.kind === "undoCheckin") {
      // Review 14/12/2026: thao tác trước còn đang gửi thì `run` bỏ qua lặng lẽ — báo cho Lễ tân, và giữ
      // nguyên thông báo Hoàn tác cũ. (Check-in không qua `run` nên không cần chặn.)
      if (saving.current) {
        toast.info("Đang lưu thao tác trước. Đợi một chút rồi chạm lại.")
        return
      }
      undoCheckIn(plan.claim)
      return
    }
    const { claim } = plan
    const key = `res-${claim.reservationId}`
    beginFloorAction()
    if (!deferredCheckIns.schedule(key, () => void sendCheckIn(claim))) return
    ui.setPendingCheckIn(claim.tableIds, true)
    showFloorUndo(`Đã check-in ${claim.displayName}`, {
      durationMs: CHECK_IN_DELAY_MS,
      onUndo: () => {
        if (deferredCheckIns.cancel(key)) useUi.getState().setPendingCheckIn(claim.tableIds, false)
        else toast.error("Đã gửi check-in, không hoàn tác được nữa.")
      },
    })
  }

  /**
   * 14/12/2026: hủy check-in nhầm, chạy ngay. Hoàn tác = check-in lại với phiên bản mới của booking
   * (máy chủ không hoàn tác được thao tác này bằng nút ↶).
   */
  const undoCheckIn = (claim: ClaimView) => {
    beginFloorAction()
    void run(() => api.undoCheckIn(claim.visitId!, claim.version), { silent: true }).then((r) => {
      if (!r) return
      showFloorUndo(`Đã hủy check-in ${claim.displayName}`, {
        onUndo: () =>
          void run(() =>
            api.checkIn({ reservationId: r.reservationId, version: r.reservationVersion, guestCount: r.partySize }),
          ),
      })
    })
  }

  /** Bỏ các bàn này khỏi cụm (phiên bản mới nhất của cụm). Dùng cho Hoàn tác ghép thêm. */
  const removeFromGroup = (snapshot: LayoutMutationResult["group"], day: BusinessDate | undefined, tableIds: number[]) => {
    const group = undoGroup(snapshot, day)
    if (!group) return
    void run(() => api.removeTableGroupMembers({ groupId: group.id, version: group.version!, tableIds, ...(day ? { businessDate: day } : {}) }))
  }

  /** Hoàn tác gộp hai cụm: bỏ bàn của cụm kia ra khỏi cụm đích, rồi ghép chúng lại thành cụm riêng. */
  const unmerge = (snapshot: LayoutMutationResult["group"], day: BusinessDate | undefined, parts: number[][]) => {
    const group = undoGroup(snapshot, day)
    if (!group) return
    const ids = parts.flat()
    void run(async () => {
      let result = await api.removeTableGroupMembers({
        groupId: group.id,
        version: group.version!,
        tableIds: ids,
        ...(day ? { businessDate: day } : {}),
      })
      for (const part of parts)
        if (part.length >= 2) result = await api.createTableGroup({ tableIds: part, ...(day ? { businessDate: day } : {}) })
      return result
    })
  }

  /** 13/12/2026: kéo bàn của cụm trống ra chỗ trống là tách riêng bàn đó khỏi cụm. Hoàn tác ghép lại. */
  const onDropOutside = (fromId: number) => {
    if (!sourceUnchanged(fromId)) return
    const plan = planDropOutside(latest.current, fromId)
    if (plan.kind === "none") {
      // 21/12/2026: cụm trống có bàn đã đặt (sơ đồ Phục vụ) không tách được: nói rõ thay vì im lặng.
      const booked = bookedIdleCluster(latest.current, fromId)
      if (booked) toast.info(bookingBlockedHint(latest.current.label(booked.tableId), booked.at))
      return
    }
    beginFloorAction()
    splitIdleTable(fromId, plan)
  }

  const splitIdleTable = (fromId: number, plan: { groupId: number; version: number; tableIds: number[] }) => {
    const model = latest.current
    const group = model.floor?.groups.find((g) => g.id === plan.groupId)
    const code = group ? groupCode(group) : ""
    // Mỗi ngày một sơ đồ cụm: tách trên sơ đồ ngày đang xem chỉ áp dụng cho ngày đó.
    const day = floorViewDay()
    void run(
      () => api.removeTableGroupMembers({ groupId: plan.groupId, version: plan.version, tableIds: [fromId], ...day }),
      { silent: true },
    ).then((r) => {
      if (!r) return
      const forDay = day.businessDate ? ` cho ngày ${fmtDayMonth(day.businessDate)}` : ""
      showFloorUndo(`Đã tách ${model.label(fromId)} khỏi cụm ${code}${forDay}`, {
        onUndo: () => void run((_o, c) => mergeIdleTables(latest.current, plan.tableIds, c)),
      })
    })
  }

  /** Quyền của tài khoản cho từng kiểu thả vào vùng huỷ; `null` = được làm. */
  const cancelZoneDenied = (plan: CancelZonePlan): string | null => {
    switch (plan.kind) {
      case "splitLayout":
        return canGroup ? null : "Tài khoản này chưa có quyền sửa cụm bàn."
      case "splitClaim":
        return canSplitVisit ? null : "Tài khoản này chưa có quyền tách bàn."
      case "cancelBooking":
        return canCancelBooking ? null : "Tài khoản này chưa có quyền hủy booking."
      case "endVisit":
        return canEndVisit ? null : "Tài khoản này chưa có quyền trả bàn."
      default:
        return null
    }
  }

  /** 13/12/2026 — vùng kéo-để-huỷ: thả vào đây thì làm gì (để khung sáng đỏ hay xám, và nhãn kéo). */
  const cancelZone = (fromId: number) => {
    const model = latest.current
    const plan = planDropOnCancelZone(model, fromId)
    const denied = cancelZoneDenied(plan)
    if (denied) return { armed: false, hint: denied }
    return {
      armed: plan.kind !== "none" && plan.kind !== "blocked",
      hint: cancelZoneHint(plan, model.label) ?? `${model.label(fromId)} không có gì để huỷ`,
    }
  }

  const onDropCancel = (fromId: number) => {
    if (!sourceUnchanged(fromId)) return
    const model = latest.current
    if (dropTargetPending(model, fromId, useUi.getState().pendingCheckInTables)) {
      toast.info(`${model.label(fromId)} đang chờ check-in. Đợi vài giây rồi kéo lại.`)
      return
    }
    const plan = planDropOnCancelZone(model, fromId)
    const denied = cancelZoneDenied(plan)
    if (denied) {
      toast.info(denied)
      return
    }
    switch (plan.kind) {
      case "none":
        return
      case "blocked":
        toast.info(plan.message)
        return
      case "splitLayout":
        beginFloorAction()
        splitIdleTable(fromId, plan)
        return
      case "splitClaim": {
        beginFloorAction()
        const { claim, groupId, keepTableIds } = plan
        const before = [...claim.tableIds]
        const owner = claim.visitId ? { kind: "VISIT" as const, id: claim.visitId } : claim.holdId ? { kind: "HOLD" as const, id: claim.holdId } : undefined
        void run(() => api.splitGroup({ groupId, keepTableIds, ...(owner ? { owner } : {}) }), { silent: true }).then((r) => {
          if (!r) return
          showFloorUndo(`Đã tách ${model.label(fromId)} khỏi nhóm của ${claim.displayName}`, { onUndo: () => uncombine(claim, before) })
        })
        return
      }
      case "cancelBooking":
        setCancelRequest({ kind: "cancelBooking", claim: plan.claim })
        return
      case "endVisit": {
        // Q3 (13/12/2026): coi là Trả bàn, chạy ngay; toast có Hoàn tác mở lại lượt khách.
        const { claim } = plan
        beginFloorAction()
        void run(() => api.endVisit(claim.visitId!, claim.version), {
          toast: { nextId: nextFloorUndoId, durationMs: END_VISIT_UNDO_MS },
        })
        return
      }
    }
  }

  return {
    canStart,
    onDrop,
    previewDrop,
    onDropOutside,
    cancelZone,
    onDropCancel,
    cancelRequest,
    closeCancelRequest: () => setCancelRequest(null),
    onDoubleTap,
    acceptsDoubleTap,
  }
}
