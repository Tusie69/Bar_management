import type { ClaimView, FloorGroup } from "@/domain/models"
import { useUi, type PickRequest } from "@/state/ui"
import { sweepSelection } from "./sweep-select"
import { bookingBlockedHint, earliestBooking } from "./booking-hint"
import type { FloorActionModel } from "./floor-actions"

/**
 * C1 shipped: POST /tables/groups, /members and /dissolve exist on the server, so
 * an empty cluster is a real layout entity on HTTP as well as in the mock.
 */
export const independentLayoutEnabled = true

export function layoutMembers(model: Pick<FloorActionModel, "floor">, id: number) {
  const groups = model.floor?.groups ?? []
  return groups.find((g) => g.version !== undefined && g.tableIds.includes(id))?.tableIds ?? [id]
}

export function groupForClaim(model: Pick<FloorActionModel, "floor">, tableId: number, claim: ClaimView | null) {
  return model.floor?.groups.find(
    (g) => g.tableIds.includes(tableId) && (claim ? g.id === claim.groupId : g.version !== undefined),
  )
}

export function consumeStaleSplit(opened: { current: string | null }, target: string | null, submitting: boolean) {
  if (opened.current === null || opened.current === target) return false
  opened.current = null
  return !submitting
}

export function splitTargetKey(group: FloorGroup | undefined, claim: ClaimView | null) {
  if (!group) return null
  const identity = group.version === undefined ? group.id : (group.displayCode ?? group.symbolNo)
  return JSON.stringify([
    identity,
    group.version,
    [...group.tableIds].sort((a, b) => a - b),
    claim?.visitId,
    claim?.holdId,
    claim?.reservationId,
    claim?.sessionNo,
    claim?.tableIds.slice().sort((a, b) => a - b),
  ])
}

/** Có khách thì chỉ hiện những bàn khách thực sự giữ, kể cả khi phiên khác giữ cả cụm. */
export function clusterMembersForDisplay(
  model: Pick<FloorActionModel, "floor">,
  id: number,
  claimTableIds?: readonly number[] | null,
): number[] {
  return claimTableIds?.length ? [...claimTableIds] : layoutMembers(model, id)
}

/**
 * 13/12/2026: cụm trống (cụm mặt bằng có phiên bản, không bàn nào có khách/booking) chứa bàn này.
 * Chỉ cụm như vậy mới sửa được trên sơ đồ; cụm có khách đi qua hộp Tách bàn để chọn bàn giữ lại.
 */
export function editableLayoutGroup(model: Pick<FloorActionModel, "floor" | "states">, tableId: number) {
  const group = idleLayoutGroup(model, tableId)
  // 21/12/2026: cụm trống có bàn đã đặt (sơ đồ Phục vụ) không sửa được; xem `bookedIdleCluster`.
  return group && !earliestBooking(model.states, group.tableIds) ? group : undefined
}

function idleLayoutGroup(model: Pick<FloorActionModel, "floor" | "states">, tableId: number) {
  const group = groupForClaim(model, tableId, null)
  if (!group || group.version === undefined || group.tableIds.length < 2) return undefined
  return group.tableIds.some((id) => model.states.get(id)?.claim) ? undefined : group
}

/** Cụm trống chứa bàn này mà có bàn đã đặt: lịch đặt sớm nhất, để báo vì sao không sửa/tách được. */
export function bookedIdleCluster(model: Pick<FloorActionModel, "floor" | "states">, tableId: number) {
  const group = idleLayoutGroup(model, tableId)
  return group ? earliestBooking(model.states, group.tableIds) : null
}

export const groupCode = (g: { id: number; displayCode?: string }) => g.displayCode ?? `#${g.id}`

const ownerKey = (c: ClaimView) =>
  c.visitId ? `v${c.visitId}` : c.reservationId ? `r${c.reservationId}` : `h${c.waitlistEntryId}`

/** Một ô có thể hiện khách đang ngồi trong khi cửa sổ đang mở lịch đặt của phiên sau. */
function layoutClaim(model: FloorActionModel, id: number, pick?: PickRequest | null) {
  const state = model.states.get(id)
  if (!pick?.layoutOwner || !pick.preselected?.includes(id)) return state?.claim
  if (state?.claim && ownerKey(state.claim) === pick.layoutOwner) return state.claim
  return state?.sessions?.find((s) => s.claim && ownerKey(s.claim) === pick.layoutOwner)?.claim
}

/** Bàn của lượt đang chọn có thể khác cụm mặt bằng dùng cho phiên sau. */
function mergeMembers(model: FloorActionModel, id: number, pick?: PickRequest | null) {
  const claim = layoutClaim(model, id, pick)
  if (claim) return clusterMembersForDisplay(model, id, claim.tableIds)
  const members = layoutMembers(model, id)
  return members.some((member) => model.states.get(member)?.claim) ? [id] : members
}

function layoutKey(model: FloorActionModel, id: number, claim: ClaimView | null | undefined) {
  const group = groupForClaim(model, id, null)
  return JSON.stringify([
    model.floor?.businessDate,
    group?.id,
    group?.version,
    group?.tableIds.slice().sort((a, b) => a - b),
    claim?.visitId,
    claim?.reservationId,
    claim?.holdId,
    claim?.tableIds.slice().sort((a, b) => a - b),
  ])
}

export function layoutChanged(model: FloorActionModel, pick: PickRequest) {
  for (const [id, key] of pick.layoutKeys ?? []) {
    const claim = layoutClaim(model, id, pick)
    if (pick.layoutOwner && pick.preselected?.includes(id) && !claim) return true
    if (layoutKey(model, id, claim) !== key) return true
  }
  return false
}

function updateLayoutSelection(model: FloorActionModel, pick: PickRequest | null, selection: number[]) {
  if (pick?.intent !== "layout") return useUi.setState({ pickSelection: selection })
  // Giữ cả những bàn định nhả để không vô tình tách bàn vừa được thêm từ máy khác.
  const tracked = new Set([
    ...(pick.editGroupId === undefined && !pick.layoutOwner ? [] : (pick.preselected ?? [])),
    ...selection,
  ])
  const layoutKeys = new Map(
    [...tracked].map((id) => [id, pick.layoutKeys?.get(id) ?? layoutKey(model, id, layoutClaim(model, id, pick))]),
  )
  useUi.setState({ pickSelection: selection, pick: { ...pick, layoutKeys } })
}

export function startLayoutMerge(model: FloorActionModel, tableId?: number, focused?: ClaimView | null) {
  useUi.setState({ draft: null, bookingOpen: false, walkInOpen: false, selectedTableId: null })
  const claim = focused ?? (tableId === undefined ? null : model.states.get(tableId)?.claim)
  const edit = tableId === undefined || claim ? undefined : editableLayoutGroup(model, tableId)
  const preselected = tableId === undefined ? [] : claim ? [...claim.tableIds] : mergeMembers(model, tableId)
  useUi.getState().startPick({
    intent: "layout",
    title: edit ? `Sửa cụm ${groupCode(edit)}` : "Ghép bàn",
    hint: edit ? "Chạm bàn trong cụm để bỏ ra, chạm bàn trống để thêm." : "Chọn các vị trí muốn ghép trên sơ đồ.",
    multi: true,
    preselected,
    layoutOwner: claim ? ownerKey(claim) : undefined,
    layoutKeys: new Map(preselected.map((id) => [id, layoutKey(model, id, claim)])),
    confirmLabel: "Xác nhận ghép",
    editGroupId: edit?.id,
    onConfirm: () => false,
  })
}

/**
 * Chạm một bàn trong chế độ Ghép. Bàn thuộc cụm đang sửa: bỏ/chọn lại riêng bàn đó (để tách từng bàn).
 * Bàn khác: chọn/bỏ cả nhóm của nó như trước.
 */
export function toggleLayoutSelection({
  selection,
  tappedId,
  members,
  editMembers,
}: {
  selection: number[]
  tappedId: number
  members: number[]
  editMembers?: readonly number[]
}): number[] {
  if (editMembers?.includes(tappedId))
    return selection.includes(tappedId) ? selection.filter((i) => i !== tappedId) : [...selection, tappedId]
  return members.every((i) => selection.includes(i))
    ? selection.filter((i) => !members.includes(i))
    : [...new Set([...selection, ...members])]
}

export interface LayoutEditPlan {
  kept: number[]
  removed: number[]
  added: number[]
}

export function layoutEditPlan(groupTableIds: readonly number[], selection: readonly number[]): LayoutEditPlan {
  return {
    kept: groupTableIds.filter((id) => selection.includes(id)),
    removed: groupTableIds.filter((id) => !selection.includes(id)),
    added: selection.filter((id) => !groupTableIds.includes(id)),
  }
}

export function layoutEditLabel(plan: LayoutEditPlan, label: (id: number) => string): string {
  if (!plan.removed.length) return `Ghép ${plan.kept.length + plan.added.length} bàn`
  if (plan.added.length) return "Cập nhật cụm"
  return plan.kept.length < 2 ? "Tách cụm" : `Tách ${plan.removed.map(label).join(", ")}`
}

/**
 * 12/12/2026: chạm một bàn khi đang chọn bàn đích (Đổi bàn, xếp bàn cho booking/đơn chờ/walk-in)
 * thì chọn CẢ nhóm bàn chứa nó, giống màn đặt bàn mới. Trước đây chỉ bật/tắt đúng bàn được chạm,
 * nên Lễ tân phải chạm đủ từng bàn trong nhóm; quên một bàn là khách bị tách khỏi nhóm.
 *
 * - Cả nhóm đã được chọn: chạm bàn nào trong nhóm cũng bỏ chọn cả nhóm.
 * - Bàn được chạm đang được chọn (nhóm mới chọn một phần): chỉ bỏ bàn đó.
 * - Còn lại: thêm cả nhóm. Nếu có bàn trong nhóm không chọn được (đang bận, là bàn cũ của khách…)
 *   thì KHÔNG tự chọn nửa nhóm: chỉ thêm bàn được chạm và trả các bàn bị bỏ qua để báo Lễ tân.
 * - `single` (chọn đúng một bàn): giữ như cũ, không mở rộng theo nhóm.
 */
export function togglePickGroup({
  selection,
  tappedId,
  members,
  canAdd,
  single = false,
}: {
  selection: number[]
  tappedId: number
  members: number[]
  canAdd: (id: number) => boolean
  single?: boolean
}): { selection: number[]; skipped: number[] } {
  if (single) return { selection: selection[0] === tappedId ? [] : [tappedId], skipped: [] }
  const group = members.length > 1 && members.includes(tappedId) ? members : [tappedId]
  if (group.every((id) => selection.includes(id))) {
    return { selection: selection.filter((id) => !group.includes(id)), skipped: [] }
  }
  if (selection.includes(tappedId)) return { selection: selection.filter((id) => id !== tappedId), skipped: [] }
  const skipped = group.filter((id) => id !== tappedId && !selection.includes(id) && !canAdd(id))
  const added = skipped.length ? [tappedId] : group
  return { selection: [...new Set([...selection, ...added])], skipped }
}

export function toggleLayoutTable(model: FloorActionModel, id: number) {
  const { pickSelection, pick } = useUi.getState()
  const editMembers = model.floor?.groups.find((g) => g.id === pick?.editGroupId)?.tableIds
  updateLayoutSelection(
    model,
    pick,
    toggleLayoutSelection({
      selection: pickSelection,
      tappedId: id,
      members: mergeMembers(model, id, pick),
      editMembers,
    }),
  )
}

/**
 * 16/12/2026: rê chọn trong chế độ Ghép (xem `sweepSelection`). `base` là lựa chọn lúc bắt đầu rê,
 * để mỗi lần đi qua thêm bàn tính lại từ đầu thay vì bật/tắt chồng lên nhau.
 */
export function applyLayoutSweep(model: FloorActionModel, base: readonly number[], swept: readonly number[]) {
  const { pick } = useUi.getState()
  const editMembers = model.floor?.groups.find((g) => g.id === pick?.editGroupId)?.tableIds
  updateLayoutSelection(
    model,
    pick,
    sweepSelection({ base, swept, membersOf: (id) => mergeMembers(model, id, pick), editMembers }),
  )
}

export function layoutSelection(model: FloorActionModel, ids: number[], pick?: PickRequest) {
  const claims = ids.map((id) => layoutClaim(model, id, pick)).filter((c): c is ClaimView => !!c)
  const owner = claims[0]
  let reason = ids.length < 2 ? "Chọn ít nhất hai bàn để ghép." : ""
  if (ids.some((id) => !model.byId.has(id) || !model.states.has(id)))
    reason = "Trạng thái bàn chưa sẵn sàng. Vui lòng tải lại."
  // K1 Section 5: Client zone and kind blocks removed. Server still limits on HTTP.
  else if (
    ids.some((id) => {
      const t = model.byId.get(id)!
      return t.status !== "ACTIVE" || t.isSpare
    })
  )
    reason = "Không ghép bàn ngưng phục vụ hoặc bàn sơ cua."
  else if (
    claims.some((c) => !owner || ownerKey(c) !== ownerKey(owner)) ||
    (owner && !owner.visitId && !owner.reservationId)
  )
    reason = "Chỉ ghép thêm bàn trống cho một booking hoặc một đoàn khách."
  else if (owner?.kind === "waitlist_hold")
    reason = "Lượt giữ từ Bàn chờ chưa hỗ trợ ghép ở đây. Mở Quản lý đơn để xử lý."
  else if (owner && ids.every((id) => owner.tableIds.includes(id)))
    reason = "Chọn thêm ít nhất một bàn trống ngoài nhóm hiện tại."
  else if (!claims.length) {
    // 21/12/2026: ghép bàn trống mà có bàn đã đặt (sơ đồ Phục vụ) chặn; có khách ngồi thì vẫn được.
    const booked = earliestBooking(model.states, ids)
    if (booked) reason = bookingBlockedHint(model.label(booked.tableId), booked.at)
    else if (
      ids.length >= 2 &&
      pick?.editGroupId === undefined &&
      model.floor?.groups.some(
        (group) =>
          group.version !== undefined &&
          group.tableIds.length === ids.length &&
          group.tableIds.every((id) => ids.includes(id)),
      )
    )
      reason = "Chọn thêm ít nhất một bàn ngoài cụm hiện tại."
  }
  return { reason, owner }
}

/** Bàn của cụm đang sửa mà lựa chọn hiện tại đã bỏ ra (sẽ tách khỏi cụm khi lưu). */
export function removedFromEditGroup(
  groups: readonly { id: number; tableIds: number[] }[] | undefined,
  editGroupId: number | undefined,
  selection: readonly number[],
): number[] {
  if (editGroupId === undefined) return []
  return groups?.find((g) => g.id === editGroupId)?.tableIds.filter((id) => !selection.includes(id)) ?? []
}
