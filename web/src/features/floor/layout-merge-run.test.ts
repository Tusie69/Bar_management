import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/services", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services")>()),
  api: { addTableGroupMembers: vi.fn(async () => ({})), createTableGroup: vi.fn(async () => ({})) },
}))

import type { FloorGroup } from "@/domain/models"
import { api } from "@/services"
import { absorbedGroups, layoutUndoTarget, mergeIdleTables, mergeTargetGroup } from "./layout-merge-run"

const group = (id: number, tableIds: number[], version = 3) => ({ id, tableIds, version }) as unknown as FloorGroup
const model = (...groups: FloorGroup[]) => ({ floor: { groups } }) as never

describe("13/12/2026 — gộp hai cụm đã ghép", () => {
  beforeEach(() => vi.clearAllMocks())

  it.each([{ ids: [3, 4, 5] }, { ids: [3, 4, 6, 7] }])("undo finds the day copy using the returned identity ($ids)", ({ ids }) => {
    const copy = group(91, ids, 4)
    const snapshot = { groupId: 91, version: 4, tableIds: ids }
    expect(layoutUndoTarget(model(copy), snapshot)).toBe(copy)
    expect(layoutUndoTarget(model(group(14, ids, 4)), snapshot)).toBeUndefined()
    expect(layoutUndoTarget(model(group(91, ids, 5)), snapshot)).toBeUndefined()
    expect(layoutUndoTarget(model(group(91, [...ids, 99], 4)), snapshot)).toBeUndefined()
  })

  it("thả cụm G15 lên cụm G14: G14 nhận bàn và gửi absorbGroups", async () => {
    const g14 = group(14, [3, 4])
    const g15 = group(15, [6, 7, 8], 5)
    const m = model(g15, g14)
    const ids = [3, 4, 6, 7, 8]
    expect(mergeTargetGroup(m, ids, 3)).toBe(g14)
    expect(absorbedGroups(m, ids, g14)).toEqual([g15])
    await mergeIdleTables(m, ids, {}, 3)
    expect(api.addTableGroupMembers).toHaveBeenCalledWith({
      groupId: 14,
      version: 3,
      tableIds: [6, 7, 8],
      absorbGroups: true,
    })
  })

  it("thả theo chiều ngược lại thì cụm kia giữ ký hiệu", async () => {
    const m = model(group(14, [3, 4]), group(15, [6, 7, 8], 5))
    await mergeIdleTables(m, [3, 4, 6, 7, 8], {}, 7)
    expect(api.addTableGroupMembers).toHaveBeenCalledWith({
      groupId: 15,
      version: 5,
      tableIds: [3, 4],
      absorbGroups: true,
    })
  })

  it("thêm bàn lẻ vào cụm: không gửi absorbGroups; không có cụm nào thì tạo cụm mới", async () => {
    await mergeIdleTables(model(group(14, [3, 4])), [3, 4, 5], {}, 3)
    expect(api.addTableGroupMembers).toHaveBeenCalledWith({ groupId: 14, version: 3, tableIds: [5] })
    await mergeIdleTables(model(), [1, 2])
    expect(api.createTableGroup).toHaveBeenCalledWith({ tableIds: [1, 2] })
  })
})
