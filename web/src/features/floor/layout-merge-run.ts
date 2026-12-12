import type { FloorGroup, MutationResult } from "@/domain/models"
import type { ActionConfirmations } from "@/hooks/use-action"
import { api } from "@/services"
import { layoutEditPlan } from "./layout-merge"
import type { FloorModel } from "./use-floor-model"

/**
 * Ghép các bàn trống thành cụm. Chạm vào cụm sẵn có thì thêm bàn vào cụm đó (giữ một danh tính cụm),
 * không thì tạo cụm mới. Dùng chung cho nút "Ghép N bàn" và kéo bàn trống sang bàn trống (13/12/2026).
 */
const groupTouched = (model: Pick<FloorModel, "floor">, ids: number[]) =>
  model.floor?.groups.find((g) => g.version !== undefined && g.tableIds.some((id) => ids.includes(id)))

export function mergeIdleTables(
  model: Pick<FloorModel, "floor">,
  ids: number[],
  confirmations: ActionConfirmations = {},
): Promise<MutationResult> {
  const existingGroup = groupTouched(model, ids)
  return existingGroup
    ? api.addTableGroupMembers({
        groupId: existingGroup.id,
        version: existingGroup.version!,
        tableIds: ids.filter((id) => !existingGroup.tableIds.includes(id)),
        ...confirmations,
      })
    : api.createTableGroup({ tableIds: ids, ...confirmations })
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
  const removedResult = await api.removeTableGroupMembers({
    groupId: group.id,
    version: group.version,
    tableIds: removed,
  })
  if (!added.length) return removedResult
  if (kept.length >= 2)
    return api.addTableGroupMembers({
      groupId: group.id,
      version: group.version + 1,
      tableIds: added,
      ...confirmations,
    })
  const fresh = [...kept, ...added]
  return fresh.length >= 2 ? api.createTableGroup({ tableIds: fresh, ...confirmations }) : removedResult
}
