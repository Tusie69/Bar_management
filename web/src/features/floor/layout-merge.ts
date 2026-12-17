import type { ClaimView } from "@/domain/models"
import { useUi } from "@/state/ui"
import { sweepSelection } from "./sweep-select"
import type { FloorModel } from "./use-floor-model"

/**
 * C1 shipped: POST /tables/groups, /members and /dissolve exist on the server, so
 * an empty cluster is a real layout entity on HTTP as well as in the mock.
 */
export const independentLayoutEnabled = true

export function layoutMembers(model: FloorModel, id: number) {
  return model.floor?.groups.find((g) => g.tableIds.includes(id))?.tableIds ?? [id]
}

/**
 * Những bàn mà màn chi tiết coi là MỘT cụm.
 *
 * `layoutMembers` chỉ đọc thành viên cụm (`table_group_members`). Khi lễ tân
 * ghép thêm một bàn cho khách đang ngồi trên cụm, máy chủ dùng lại `group_id`
 * nhưng không thêm thành viên, nên sheet hiện "8 chỗ" cho một tốp đang chiếm
 * ba bàn — con số lễ tân nhìn để quyết có nhận thêm khách được không.
 *
 * Hợp hai danh sách, không bao giờ cắt bớt: có khách thì cụm to ra theo đúng
 * số bàn khách chiếm; khách trả bàn thì claim biến mất và cụm tự về nguyên
 * vẹn như lễ tân đã dựng. Dữ liệu không bị đụng tới, nên không cần cơ chế nào
 * kéo cụm co lại — nó chưa từng to ra trong database.
 *
 * CHỈ dùng cho hiển thị. Chọn bàn để ghép cụm, đặt bàn hay mở Walk-in vẫn
 * phải đi qua `layoutMembers`: đó là thao tác trên layout, không phải trên
 * tốp khách đang ngồi.
 */
export function clusterMembersForDisplay(
  model: FloorModel,
  id: number,
  claimTableIds?: readonly number[] | null,
): number[] {
  const members = layoutMembers(model, id)
  if (!claimTableIds || claimTableIds.length === 0) return members
  const extra = claimTableIds.filter((tableId) => !members.includes(tableId))
  return extra.length === 0 ? members : [...members, ...extra]
}

/**
 * 13/12/2026: cụm trống (cụm mặt bằng có phiên bản, không bàn nào có khách/booking) chứa bàn này.
 * Chỉ cụm như vậy mới sửa được trên sơ đồ; cụm có khách đi qua hộp Tách bàn để chọn bàn giữ lại.
 */
export function editableLayoutGroup(model: Pick<FloorModel, "floor" | "states">, tableId: number) {
  const group = model.floor?.groups.find((g) => g.tableIds.includes(tableId))
  if (!group || group.version === undefined || group.tableIds.length < 2) return undefined
  return group.tableIds.some((id) => model.states.get(id)?.claim) ? undefined : group
}

export const groupCode = (g: { id: number; displayCode?: string }) => g.displayCode ?? `#${g.id}`

export function startLayoutMerge(model: FloorModel, tableId?: number) {
  useUi.setState({ draft: null, bookingOpen: false, walkInOpen: false, selectedTableId: null })
  const edit = tableId === undefined ? undefined : editableLayoutGroup(model, tableId)
  useUi.getState().startPick({
    intent: "layout",
    title: edit ? `Sửa cụm ${groupCode(edit)}` : "Ghép bàn",
    hint: edit ? "Chạm bàn trong cụm để bỏ ra, chạm bàn trống để thêm." : "Chọn các vị trí muốn ghép trên sơ đồ.",
    multi: true,
    preselected: tableId ? layoutMembers(model, tableId) : [],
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

export function toggleLayoutTable(model: FloorModel, id: number) {
  const { pickSelection, pick } = useUi.getState()
  const editMembers = model.floor?.groups.find((g) => g.id === pick?.editGroupId)?.tableIds
  useUi.setState({
    pickSelection: toggleLayoutSelection({
      selection: pickSelection,
      tappedId: id,
      members: layoutMembers(model, id),
      editMembers,
    }),
  })
}

/**
 * 16/12/2026: rê chọn trong chế độ Ghép (xem `sweepSelection`). `base` là lựa chọn lúc bắt đầu rê,
 * để mỗi lần đi qua thêm bàn tính lại từ đầu thay vì bật/tắt chồng lên nhau.
 */
export function applyLayoutSweep(model: FloorModel, base: readonly number[], swept: readonly number[]) {
  const { pick } = useUi.getState()
  const editMembers = model.floor?.groups.find((g) => g.id === pick?.editGroupId)?.tableIds
  useUi.setState({
    pickSelection: sweepSelection({ base, swept, membersOf: (id) => layoutMembers(model, id), editMembers }),
  })
}

export function layoutSelection(model: FloorModel, ids: number[]) {
  const claims = ids.map((id) => model.states.get(id)?.claim).filter((c): c is ClaimView => !!c)
  const owner = claims[0]
  const ownerKey = (c: ClaimView) =>
    c.visitId ? `v${c.visitId}` : c.reservationId ? `r${c.reservationId}` : `h${c.waitlistEntryId}`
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
