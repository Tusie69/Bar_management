import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  mode: "http",
  removeTableGroupMembers: vi.fn(async () => ({ summary: "removed" })),
  addTableGroupMembers: vi.fn(async () => ({ summary: "added" })),
  createTableGroup: vi.fn(async () => ({ summary: "created" })),
}))
vi.mock("@/services", () => ({ api, clock: { now: () => new Date("2026-12-13T12:00:00Z") } }))

import { useUi } from "@/state/ui"
import {
  editableLayoutGroup,
  layoutEditLabel,
  layoutEditPlan,
  startLayoutMerge,
  toggleLayoutSelection,
} from "./layout-merge"
import { saveLayoutEdit } from "./layout-merge-run"
import type { FloorModel } from "./use-floor-model"

const ids = [1, 2, 3, 4, 5]
const group = { id: 7, version: 3, symbolNo: 1, displayCode: "G01", tableIds: [1, 2, 3] }
const model = (claimOn?: number) =>
  ({
    byId: new Map(
      ids.map((id) => [id, { id, code: `B${id}`, zoneId: 1, status: "ACTIVE", isSpare: false, capacity: 4 }]),
    ),
    states: new Map(
      ids.map((id) => [
        id,
        { tableId: id, state: "free", claim: id === claimOn ? { visitId: 9, tableIds: [id] } : null },
      ]),
    ),
    floor: { businessDate: "2026-12-13", groups: [group] },
    label: (id: number) => `B${id}`,
  }) as unknown as FloorModel

beforeEach(() => {
  vi.clearAllMocks()
  useUi.setState({ pick: null, pickSelection: [] })
})

describe("13/12/2026 — Sửa cụm: bỏ riêng bàn khỏi cụm trên sơ đồ", () => {
  it("chỉ cụm trống có phiên bản mới sửa được", () => {
    expect(editableLayoutGroup(model(), 2)?.id).toBe(7)
    expect(editableLayoutGroup(model(), 4)).toBeUndefined()
    expect(editableLayoutGroup(model(1), 2)).toBeUndefined()
  })

  it("bật Ghép bàn trên bàn của cụm trống thì thành Sửa cụm, cả cụm chọn sẵn", () => {
    startLayoutMerge(model(), 2)
    const { pick, pickSelection } = useUi.getState()
    expect(pick).toMatchObject({ intent: "layout", editGroupId: 7, title: "Sửa cụm G01" })
    expect(pickSelection).toEqual([1, 2, 3])
    startLayoutMerge(model(), 4)
    expect(useUi.getState().pick?.editGroupId).toBeUndefined()
  })

  it("chạm bàn trong cụm đang sửa chỉ bỏ/chọn lại đúng bàn đó; bàn ngoài vẫn chọn cả nhóm", () => {
    const edit = [1, 2, 3]
    expect(toggleLayoutSelection({ selection: [1, 2, 3], tappedId: 3, members: [1, 2, 3], editMembers: edit })).toEqual(
      [1, 2],
    )
    expect(toggleLayoutSelection({ selection: [1, 2], tappedId: 3, members: [1, 2, 3], editMembers: edit })).toEqual([
      1, 2, 3,
    ])
    expect(toggleLayoutSelection({ selection: [1, 2, 3], tappedId: 4, members: [4, 5], editMembers: edit })).toEqual([
      1, 2, 3, 4, 5,
    ])
    expect(toggleLayoutSelection({ selection: [1, 2, 3], tappedId: 3, members: [1, 2, 3] })).toEqual([])
  })

  it("tính bàn giữ, bỏ, thêm và nhãn nút", () => {
    expect(layoutEditPlan([1, 2, 3], [1, 2])).toEqual({ kept: [1, 2], removed: [3], added: [] })
    expect(layoutEditPlan([1, 2, 3], [1, 2, 4])).toEqual({ kept: [1, 2], removed: [3], added: [4] })
    const label = (sel: number[]) => layoutEditLabel(layoutEditPlan([1, 2, 3], sel), (id) => `B${id}`)
    expect(label([1, 2])).toBe("Tách B3")
    expect(label([1])).toBe("Tách cụm")
    expect(label([1, 2, 4])).toBe("Cập nhật cụm")
    expect(label([1, 2, 3, 4])).toBe("Ghép 4 bàn")
  })

  it("lưu: chỉ bỏ thì gọi bỏ bàn; bỏ và thêm thì bỏ rồi thêm ở phiên bản kế tiếp", async () => {
    await saveLayoutEdit(model(), group, [1, 2])
    expect(api.removeTableGroupMembers).toHaveBeenCalledWith({ groupId: 7, version: 3, tableIds: [3] })
    expect(api.addTableGroupMembers).not.toHaveBeenCalled()

    vi.clearAllMocks()
    await saveLayoutEdit(model(), group, [1, 2, 4])
    expect(api.removeTableGroupMembers).toHaveBeenCalledWith({ groupId: 7, version: 3, tableIds: [3] })
    expect(api.addTableGroupMembers).toHaveBeenCalledWith({ groupId: 7, version: 4, tableIds: [4] })
  })

  it("lưu: phần giữ lại dưới hai bàn thì cụm giải tán, bàn thêm vào tạo cụm mới cùng bàn giữ lại", async () => {
    await saveLayoutEdit(model(), group, [1, 4])
    expect(api.removeTableGroupMembers).toHaveBeenCalledWith({ groupId: 7, version: 3, tableIds: [2, 3] })
    expect(api.createTableGroup).toHaveBeenCalledWith({ tableIds: [1, 4] })
    expect(api.addTableGroupMembers).not.toHaveBeenCalled()
  })
})
