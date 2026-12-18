import type { FloorGroup, FloorTableState } from "@/domain/models"

/** Chỉ nhóm của phiên đang hiển thị mới có thể che khung cụm mặt bằng. */
export function visibleFloorGroups(groups: FloorGroup[], states?: Map<number, FloorTableState>) {
  const claims = new Map<number, FloorGroup>()
  for (const group of groups) {
    if (group.version !== undefined) continue
    const tableIds = group.tableIds.filter((id) => states?.get(id)?.claim?.groupId === group.id)
    if (tableIds.length >= 2) {
      claims.set(group.id, tableIds.length === group.tableIds.length ? group : { ...group, tableIds })
    }
  }
  return groups.flatMap((group) => {
    if (group.version === undefined) return claims.get(group.id) ?? []
    const first = states?.get(group.tableIds[0])?.claim?.groupId
    const covered = first != null && claims.has(first) && group.tableIds.every((id) => states?.get(id)?.claim?.groupId === first)
    return covered ? [] : group
  })
}

/** Canvas còn dựng khung và chọn bàn đại diện từ claim. Chỉ thu gọn bản dùng để vẽ. */
export function visibleFloorCanvas(groups: FloorGroup[], states?: Map<number, FloorTableState>) {
  const visible = visibleFloorGroups(groups, states)
  let projected: Map<number, FloorTableState> | undefined
  if (states) {
    for (const group of groups) {
      if (group.version !== undefined) continue
      const shown = visible.find((g) => g.id === group.id)
      if (shown === group) continue
      for (const id of group.tableIds) {
        const state = states.get(id)
        if (state?.claim?.groupId !== group.id) continue
        projected ??= new Map(states)
        projected.set(id, {
          ...state,
          claim: shown
            ? { ...state.claim, tableIds: shown.tableIds }
            : { ...state.claim, tableIds: [id], groupId: null, symbolNo: null, groupDisplayCode: null },
        })
      }
    }
  }
  return { groups: visible, states: projected ?? states }
}
