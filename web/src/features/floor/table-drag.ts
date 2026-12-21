/**
 * 12/12/2026 — Lễ tân nhấn giữ một bàn đã đặt / đang có khách rồi kéo thả sang bàn khác để Đổi bàn.
 *
 * 13/12/2026: thả là đổi luôn (kèm Hoàn tác), và kéo bàn trống sang bàn trống là ghép bàn.
 * Máy chủ vẫn kiểm tra mọi thứ (bàn còn trống vào giờ hẹn, sức chứa, quyền, override) khi thả.
 * Booking đang giữ từ Bàn chờ: từ 14/12/2026 kéo thả như booking (xem `bookingVersion`).
 *
 * File này chỉ quyết định thả vào đâu thì làm gì với những bàn nào.
 */
import type { ClaimView, TableView } from "@/domain/models"
import { bookingBlockedHint, earliestBooking } from "./booking-hint"
import { layoutMembers } from "./layout-merge"
import { editableLayoutGroup } from "./layout-merge"
import type { FloorModel } from "./use-floor-model"

export type TableDropPlan =
  | { kind: "none" }
  | { kind: "blocked"; message: string }
  /** Thả vào bàn trống: chọn sẵn bàn đó, hoặc cả nhóm nếu cả nhóm cùng trống. */
  | { kind: "move"; claim: ClaimView; target: number[] }
  /** Thả booking đã đặt lên bàn của booking đã đặt khác: chọn sẵn đủ bàn kia để đổi chỗ hai booking. */
  | { kind: "swap"; claim: ClaimView; partner: ClaimView; target: number[] }
  /**
   * 13/12/2026: một bên là khách đang ngồi, bên kia là booking hoặc khách đang ngồi khác: hai bên đổi
   * chỗ. Khách đã tới quán được ưu tiên; cụm bàn đứng yên, chỉ người ngồi đổi.
   */
  | { kind: "swapSeated"; claim: ClaimView; partner: ClaimView; target: number[] }
  /** 13/12/2026: kéo bàn trống sang bàn trống: ghép cả nhóm của hai bàn (sắp theo id). */
  | { kind: "merge"; tableIds: number[] }
  /** 13/12/2026: kéo bàn trống thả lên bàn có khách/đã đặt: ghép thêm bàn trống cho khách đó. */
  | { kind: "combine"; claim: ClaimView; addTableIds: number[] }

type DropModel = Pick<FloorModel, "states" | "freeIds" | "label" | "floor">

/** Bàn có booking hoặc khách đang ngồi — thứ kéo đi được. */
export function draggableClaim(model: Pick<FloorModel, "states">, tableId: number): ClaimView | null {
  const claim = model.states.get(tableId)?.claim
  if (!claim) return null
  return claim.visitId || claim.reservationId || claim.waitlistEntryId ? claim : null
}

/** Bàn kéo được không, và kéo theo kiểu gì: đổi bàn cho khách/booking, hay ghép bàn trống. */
export function canDragTable(model: Pick<FloorModel, "states" | "freeIds">, tableId: number): "claim" | "free" | null {
  if (draggableClaim(model, tableId)) return "claim"
  return model.freeIds.has(tableId) ? "free" : null
}

/**
 * Phiên bản booking của một chỗ giữ bàn. Booking thường: `version`. Giữ từ Bàn chờ (14/12/2026): chỗ giữ là
 * một booking nhưng `version` là của mục chờ, nên dùng `reservationVersion`; thiếu thì `null` (không kéo
 * thả được, thay vì gửi nhầm phiên bản). Không phải booking: `null`.
 */
export function bookingVersion(claim: ClaimView): number | null {
  if (claim.visitId || !claim.reservationId) return null
  const fromWaitlist = claim.kind === "waitlist_hold" || !!claim.waitlistEntryId
  return fromWaitlist ? (claim.reservationVersion ?? null) : claim.version
}

/**
 * Bên tham gia đổi chỗ: lượt khách đang ngồi (kể cả khách đến từ booking), hoặc booking đang giữ bàn —
 * kể cả booking giữ từ Bàn chờ (14/12/2026).
 */
export function swapSide(claim: ClaimView): { kind: "VISIT" | "RESERVATION"; id: number; version: number } | null {
  if (claim.visitId) return { kind: "VISIT", id: claim.visitId, version: claim.version }
  const version = bookingVersion(claim)
  if (claim.reservationId && version !== null) return { kind: "RESERVATION", id: claim.reservationId, version }
  return null
}

const sameClaim = (a: ClaimView, b: ClaimView) =>
  a.visitId ? a.visitId === b.visitId : !b.visitId && a.reservationId === b.reservationId

/**
 * 13/12/2026 — sửa lỗi "kéo đổi chỗ liên tục thì một booking giữ cả hai cụm".
 *
 * Lúc nhấn giữ, bàn nguồn có thể vẫn hiện booking cũ vì dữ liệu chưa tải lại; trong lúc kéo dữ liệu
 * mới về và bàn nguồn đã trống. Tính lại theo dữ liệu mới thì "kéo booking" thành "kéo bàn trống thả
 * lên bàn có khách" = ghép thêm bàn — đúng thứ Lễ tân không hề định làm.
 *
 * Khoá này chốt bàn nguồn lúc bắt đầu kéo: ai đang ở đó và phiên bản nào. Lúc thả mà khoá khác thì
 * huỷ lượt kéo. `null` = bàn không có trên sơ đồ.
 */
export function dragSourceKey(model: Pick<FloorModel, "states" | "freeIds" | "floor">, tableId: number): string | null {
  const state = model.states.get(tableId)
  if (!state) return null
  const claim = state.claim
  if (!claim) {
    if (!model.freeIds.has(tableId)) return "busy"
    const group = model.floor?.groups.find((g) => g.version !== undefined && g.tableIds.includes(tableId))
    return group ? `group:${group.id}@${group.version}:${[...group.tableIds].sort((a, b) => a - b)}` : "free"
  }
  const who = claim.visitId
    ? `visit:${claim.visitId}`
    : claim.reservationId
      ? `reservation:${claim.reservationId}`
      : claim.waitlistEntryId
        ? `waitlist:${claim.waitlistEntryId}`
        : "claim"
  return `${who}@${bookingVersion(claim) ?? claim.version}`
}

const membersOf = (model: DropModel, id: number) => (model.floor ? layoutMembers(model, id) : [id])

export function planTableDrop(model: DropModel, fromId: number, toId: number): TableDropPlan {
  const claim = draggableClaim(model, fromId)
  if (!claim) {
    if (fromId === toId || !model.freeIds.has(fromId)) return { kind: "none" }
    const from = membersOf(model, fromId)
    if (from.includes(toId)) return { kind: "none" }
    const busyFrom = from.find((id) => !model.freeIds.has(id))
    const owner = model.states.get(toId)?.claim
    if (owner) {
      if (busyFrom !== undefined) return { kind: "blocked", message: `${model.label(fromId)} không trống.` }
      if (!owner.visitId && bookingVersion(owner) === null)
        return { kind: "blocked", message: `${model.label(toId)} đang giữ từ Bàn chờ. Ghép bàn trong chi tiết bàn.` }
      return { kind: "combine", claim: owner, addTableIds: from.filter((id) => !owner.tableIds.includes(id)) }
    }
    const to = membersOf(model, toId)
    const busy = [...from, ...to].find((id) => !model.freeIds.has(id))
    if (busy !== undefined)
      return { kind: "blocked", message: `${model.label(to.includes(busy) ? toId : fromId)} không trống.` }
    // 21/12/2026: sơ đồ Phục vụ hiện bàn đã đặt như bàn trống; xếp bàn trống có bàn đã đặt là việc của Lễ tân.
    const booked = earliestBooking(model.states, [...from, ...to])
    if (booked) return { kind: "blocked", message: bookingBlockedHint(model.label(booked.tableId), booked.at) }
    return { kind: "merge", tableIds: [...new Set([...from, ...to])].sort((a, b) => a - b) }
  }
  if (fromId === toId || claim.tableIds.includes(toId)) return { kind: "none" }

  const targetClaim = model.states.get(toId)?.claim
  if (targetClaim) {
    const bothBooked =
      !claim.visitId && !targetClaim.visitId && bookingVersion(claim) !== null && bookingVersion(targetClaim) !== null
    if (bothBooked && targetClaim.reservationId !== claim.reservationId) {
      return { kind: "swap", claim, partner: targetClaim, target: [...targetClaim.tableIds] }
    }
    if (swapSide(claim) && swapSide(targetClaim) && (claim.visitId || targetClaim.visitId) && !sameClaim(claim, targetClaim)) {
      return { kind: "swapSeated", claim, partner: targetClaim, target: [...targetClaim.tableIds] }
    }
    return {
      kind: "blocked",
      message: `${model.label(swapSide(claim) ? toId : fromId)} đang giữ từ Bàn chờ. Đổi bàn trong chi tiết bàn.`,
    }
  }

  if (!model.freeIds.has(toId)) return { kind: "blocked", message: `${model.label(toId)} không trống.` }

  // Thả vào một bàn của nhóm: chọn cả nhóm nếu cả nhóm trống (giống chạm chọn khi Đổi bàn).
  const members = membersOf(model, toId)
  const target = members.every((id) => model.freeIds.has(id)) ? members : [toId]
  return { kind: "move", claim, target }
}

export interface DropPermissions {
  canMoveVisit: boolean
  canAssign: boolean
  canCombine: boolean
  canGroup: boolean
}

/**
 * 14/12/2026 — MỘT quyết định cho cả lúc thả và nhãn khi kéo: kế hoạch thả, cộng bàn đích đang chờ gửi
 * check-in và quyền của tài khoản, gộp thành `blocked` khi không làm được. Nhờ vậy nhãn không thể nói
 * "Đổi chỗ" rồi thả xuống lại bị chặn.
 */
export function resolveTableDrop(
  model: DropModel,
  fromId: number,
  toId: number,
  pending: readonly number[],
  perms: DropPermissions,
  /** Thao tác trước còn đang gửi: thả bây giờ sẽ bị từ chối, nên nhãn cũng phải báo chặn. */
  saving = false,
): TableDropPlan {
  if (saving && fromId !== toId) return { kind: "blocked", message: "Đang lưu thao tác trước. Đợi một chút rồi kéo lại." }
  if (fromId !== toId && dropTargetPending(model, toId, pending))
    return { kind: "blocked", message: `${model.label(toId)} đang chờ check-in.` }
  const plan = planTableDrop(model, fromId, toId)
  if (plan.kind === "move" && !(plan.claim.visitId ? perms.canMoveVisit : perms.canAssign))
    return { kind: "blocked", message: "Chưa có quyền đổi bàn." }
  if (plan.kind === "swap" && !perms.canAssign)
    return { kind: "blocked", message: "Chưa có quyền đổi chỗ lịch đặt." }
  if (plan.kind === "merge" && !perms.canGroup)
    return { kind: "blocked", message: "Chưa có quyền ghép bàn trống." }
  if (plan.kind === "swapSeated") {
    const a = swapSide(plan.claim)
    const b = swapSide(plan.partner)
    if (!perms.canMoveVisit || ((a?.kind === "RESERVATION" || b?.kind === "RESERVATION") && !perms.canAssign))
      return { kind: "blocked", message: "Chưa có quyền đổi chỗ khách đang ngồi." }
  }
  if (plan.kind === "combine" && (!perms.canCombine || (!plan.claim.visitId && !perms.canAssign)))
    return { kind: "blocked", message: "Chưa có quyền ghép bàn cho khách." }
  return plan
}

/**
 * 12/12/2026 — sửa lỗi "kéo được 2 bàn rồi không kéo được bàn nào nữa".
 *
 * Canvas đếm số ngón đang chạm bằng pointerdown/pointerup. Chỉ cần MỘT lần nhả tay không tới được
 * canvas (máy cảm ứng thật bỏ sự kiện khi giao diện đổi ngay lúc thả: mở luồng Đổi bàn, bật sheet…)
 * là canvas tưởng vẫn còn một ngón đang chạm: mọi lần chạm sau bị coi là chụm hai ngón, không bao
 * giờ kéo bàn được nữa.
 *
 * Một pointerdown là ngón chính (`isPrimary`) nghĩa là trình duyệt đang bắt đầu một lượt chạm mới —
 * mọi ngón cũ chắc chắn đã nhấc lên. Chuột chỉ có một con trỏ. Hai trường hợp đó thì bỏ hết ngón cũ
 * canvas còn giữ.
 */
export function shouldDropStalePointers(
  trackedCount: number,
  down: { isPrimary: boolean; pointerType: string },
): boolean {
  if (trackedCount === 0) return false
  return down.pointerType === "mouse" || down.isPrimary
}

/**
 * 12/12/2026: nhấp nháy bàn cũ và bàn mới trong lúc Đổi bàn. Bàn Lễ tân chạm lại để giữ (vừa là bàn
 * cũ vừa được chọn) tính là bàn mới. Mũi tên nối tâm nhóm bàn cũ sang tâm nhóm bàn mới.
 */
export function moveHighlightPlan(
  fromIds: readonly number[],
  toIds: readonly number[],
  tableById: ReadonlyMap<number, Pick<TableView, "x" | "y">>,
): { from: number[]; to: number[]; arrow: { x1: number; y1: number; x2: number; y2: number } | null } {
  const to = toIds.filter((id) => tableById.has(id))
  const kept = new Set(to)
  const from = fromIds.filter((id) => tableById.has(id) && !kept.has(id))
  const center = (ids: number[]) => {
    const pts = ids.map((id) => tableById.get(id)!)
    return { x: pts.reduce((s, t) => s + t.x, 0) / pts.length, y: pts.reduce((s, t) => s + t.y, 0) / pts.length }
  }
  if (!from.length || !to.length) return { from, to, arrow: null }
  const a = center(from)
  const b = center(to)
  return { from, to, arrow: { x1: a.x, y1: a.y, x2: b.x, y2: b.y } }
}

/**
 * 13/12/2026: bàn đích (hoặc nhóm / các bàn của khách ở bàn đích) đang chờ gửi check-in. Đổi chỗ lên
 * đó sẽ làm check-in gửi đi với phiên bản cũ của booking và bị máy chủ từ chối.
 */
export function dropTargetPending(model: DropModel, toId: number, pending: readonly number[]): boolean {
  if (!pending.length) return false
  const ids = new Set([...membersOf(model, toId), ...(model.states.get(toId)?.claim?.tableIds ?? [])])
  return [...ids].some((id) => pending.includes(id))
}

export type DropOutsidePlan =
  { kind: "none" } | { kind: "split"; groupId: number; version: number; tableId: number; tableIds: number[] }

/**
 * 13/12/2026: kéo một bàn của cụm trống rồi thả vào chỗ trống trên sơ đồ là tách riêng bàn đó khỏi cụm.
 * Bàn lẻ, bàn có khách/booking hay cụm có khách: thả ra chỗ trống không làm gì.
 */
export function planDropOutside(model: Pick<FloorModel, "floor" | "states">, fromId: number): DropOutsidePlan {
  const group = editableLayoutGroup(model, fromId)
  if (!group || group.version === undefined) return { kind: "none" }
  return { kind: "split", groupId: group.id, version: group.version, tableId: fromId, tableIds: [...group.tableIds] }
}

/**
 * 13/12/2026 — vùng kéo-để-huỷ (docs/plans/2026-12-13-vung-keo-de-huy.md).
 *
 * Trong lúc kéo, khung danh sách khách quầy bar thành vùng huỷ. Thả bàn vào đó:
 * 1. bàn của cụm trống → tách riêng bàn đó khỏi cụm;
 * 2. một bàn trong nhóm ≥ 2 bàn của khách/booking → tách bàn đó, khách giữ các bàn còn lại;
 * 3. booking chỉ một bàn → huỷ booking (hỏi xác nhận + lý do);
 * 4. khách đang ngồi chỉ một bàn → Trả bàn;
 * 5. bàn giữ từ Bàn chờ → chặn.
 * Bàn lẻ trống: không làm gì.
 */
export type CancelZonePlan =
  | { kind: "none" }
  | { kind: "blocked"; message: string }
  | { kind: "splitLayout"; groupId: number; version: number; tableId: number; tableIds: number[] }
  | { kind: "splitClaim"; claim: ClaimView; groupId: number; tableId: number; keepTableIds: number[] }
  | { kind: "cancelBooking"; claim: ClaimView }
  | { kind: "endVisit"; claim: ClaimView }

const isWaitlistHold = (claim: ClaimView) =>
  claim.kind === "waitlist_hold" || !!claim.waitlistEntryId || (!claim.visitId && !claim.reservationId)

export function planDropOnCancelZone(model: Pick<FloorModel, "floor" | "states" | "label">, fromId: number): CancelZonePlan {
  const claim = model.states.get(fromId)?.claim ?? null
  if (!claim) {
    const outside = planDropOutside(model, fromId)
    return outside.kind === "split" ? { ...outside, kind: "splitLayout" } : { kind: "none" }
  }
  if (isWaitlistHold(claim)) {
    return { kind: "blocked", message: `${model.label(fromId)} đang giữ từ Bàn chờ. Xử lý trong chi tiết bàn.` }
  }
  if (claim.tableIds.length >= 2) {
    // Nhóm bàn của khách: máy chủ tách theo cụm mà các bàn đang giữ thuộc về (cụm CLAIM hoặc cụm mặt bằng).
    const floorGroup = model.floor?.groups.find((g) => g.tableIds.includes(fromId))
    const groupId = claim.groupId ?? floorGroup?.id ?? null
    if (groupId === null) {
      return { kind: "blocked", message: `${model.label(fromId)} chưa thuộc nhóm bàn nào. Tách bàn trong chi tiết bàn.` }
    }
    const groupTables = model.floor?.groups.find((g) => g.id === groupId)?.tableIds ?? claim.tableIds
    const keepTableIds = groupTables.filter((id) => id !== fromId && claim.tableIds.includes(id))
    if (!keepTableIds.length) return { kind: "none" }
    return { kind: "splitClaim", claim, groupId, tableId: fromId, keepTableIds }
  }
  if (claim.visitId) return { kind: "endVisit", claim }
  if (claim.reservationId) return { kind: "cancelBooking", claim }
  return { kind: "none" }
}

/** Lời nhắc trên nhãn kéo khi ngón tay đang ở trong vùng huỷ. */
export function cancelZoneHint(plan: CancelZonePlan, label: (id: number) => string): string | null {
  switch (plan.kind) {
    case "splitLayout":
    case "splitClaim":
      return `Thả để tách ${label(plan.tableId)} khỏi nhóm`
    case "cancelBooking":
      return `Thả để huỷ booking ${plan.claim.displayName}`
    case "endVisit":
      return `Thả để trả bàn ${plan.claim.displayName}`
    case "blocked":
      return plan.message
    default:
      return null
  }
}
