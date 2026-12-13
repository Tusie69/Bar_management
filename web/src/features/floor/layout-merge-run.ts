import type { FloorGroup, MutationResult } from "@/domain/models"
import type { ActionConfirmations } from "@/hooks/use-action"
import { api } from "@/services"
import { floorViewDay } from "./floor-view-date"
import { layoutEditPlan } from "./layout-merge"
import type { FloorModel } from "./use-floor-model"

/**
 * Ghép các bàn trống thành cụm. Chạm vào cụm sẵn có thì thêm bàn vào cụm đó (giữ một danh tính cụm),
 * không thì tạo cụm mới. Dùng chung cho nút "Ghép N bàn" và kéo bàn trống sang bàn trống (13/12/2026).
 */
const layoutGroups = (model: Pick<FloorModel, "floor">) =>
  (model.floor?.groups ?? []).filter((g) => g.version !== undefined)

/**
 * Cụm nhận bàn. Kéo thả thì là cụm của bàn được thả lên (`intoTableId`), để cụm đó giữ ký hiệu;
 * không thì cụm đầu tiên chạm vào lựa chọn.
 */
export function mergeTargetGroup(
  model: Pick<FloorModel, "floor">,
  ids: number[],
  intoTableId?: number,
): FloorGroup | undefined {
  const groups = layoutGroups(model)
  return (
    (intoTableId === undefined ? undefined : groups.find((g) => g.tableIds.includes(intoTableId))) ??
    groups.find((g) => g.tableIds.some((id) => ids.includes(id)))
  )
}

/** Các cụm khác nằm trọn trong lựa chọn: ghép vào cụm đích thì chúng giải tán (gộp hai cụm, 13/12/2026). */
export function absorbedGroups(
  model: Pick<FloorModel, "floor">,
  ids: number[],
  target: Pick<FloorGroup, "id"> | undefined,
): FloorGroup[] {
  if (!target) return []
  return layoutGroups(model).filter((g) => g.id !== target.id && g.tableIds.some((id) => ids.includes(id)))
}

export function mergeIdleTables(
  model: Pick<FloorModel, "floor">,
  ids: number[],
  confirmations: ActionConfirmations = {},
  intoTableId?: number,
): Promise<MutationResult> {
  const existingGroup = mergeTargetGroup(model, ids, intoTableId)
  // 13/12/2026: mọi thay đổi cụm chỉ áp dụng cho sơ đồ của ngày đang xem.
  if (!existingGroup) return api.createTableGroup({ tableIds: ids, ...confirmations, ...floorViewDay() })
  const absorbing = absorbedGroups(model, ids, existingGroup).length > 0
  return api.addTableGroupMembers({
    groupId: existingGroup.id,
    version: existingGroup.version!,
    tableIds: ids.filter((id) => !existingGroup.tableIds.includes(id)),
    ...(absorbing ? { absorbGroups: true } : {}),
    ...confirmations,
    ...floorViewDay(),
  })
}

/**
 * 13/12/2026 — lưu chế độ Sửa cụm. Bỏ bàn trước (máy chủ tự giải tán cụm nếu còn dưới hai bàn), rồi thêm:
 * cụm còn đứng thì thêm vào nó ở phiên bản kế tiếp; cụm đã giải tán thì tạo cụm mới từ bàn giữ lại + bàn thêm.
 */
export async function saveLayoutEdit(
  model: Pick<FloorModel, "floor">,
  group: Pick<FloorGroup, "id" | "version" | "tableIds">,
  selection: number[],
  confirmations: ActionConfirmations = {},
): Promise<MutationResult> {
  const { kept, removed, added } = layoutEditPlan(group.tableIds, selection)
  if (!removed.length) return mergeIdleTables(model, selection, confirmations)
  if (group.version === undefined) throw new Error("Cụm bàn chưa có phiên bản mặt bằng. Vui lòng tải lại sơ đồ.")
  // Sửa cụm chỉ áp dụng cho sơ đồ của ngày đang xem.
  const removedResult = await api.removeTableGroupMembers({
    groupId: group.id,
    version: group.version,
    tableIds: removed,
    ...floorViewDay(),
  })
  if (!added.length) return removedResult
  if (kept.length >= 2)
    return api.addTableGroupMembers({
      groupId: group.id,
      version: group.version + 1,
      tableIds: added,
      ...confirmations,
      ...floorViewDay(),
    })
  const fresh = [...kept, ...added]
  return fresh.length >= 2
    ? api.createTableGroup({ tableIds: fresh, ...confirmations, ...floorViewDay() })
    : removedResult
}
