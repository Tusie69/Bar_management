import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  mode: "http",
  removeTableGroupMembers: vi.fn(async () => ({ summary: "removed" })),
  addTableGroupMembers: vi.fn(async () => ({ summary: "added" })),
  createTableGroup: vi.fn(async () => ({ summary: "created" })),
}))
vi.mock("@/services", () => ({ api, clock: { now: () => new Date("2026-12-13T12:00:00Z") } }))

import { visibleFloorGroups } from "./visible-floor-groups"
import { useUi } from "@/state/ui"
import {
  clusterMembersForDisplay,
  editableLayoutGroup,
  layoutMembers,
  layoutChanged,
  layoutSelection,
  toggleLayoutTable,
  applyLayoutSweep,
  layoutEditLabel,
  layoutEditPlan,
  startLayoutMerge,
  splitTargetKey,
  consumeStaleSplit,
  groupForClaim,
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
  it("ghép đúng lịch của phiên được mở dù bàn đang có khách khác", () => {
    const m = model(1)
    const state = m.states.get(1)!
    const booking = { ...state.claim!, visitId: null, reservationId: 27, tableIds: [1], version: 2 }
    state.sessions = [{ claim: booking }] as typeof state.sessions
    startLayoutMerge(m, 1, booking)
    toggleLayoutTable(m, 4)
    const pick = useUi.getState().pick!
    expect(layoutChanged(m, pick)).toBe(false)
    const selected = useUi.getState().pickSelection
    expect(layoutSelection(m, selected, pick).owner?.reservationId).toBe(27)
    state.sessions = []
    expect(layoutChanged(m, pick)).toBe(true)
    expect(layoutSelection(m, selected, pick).owner).toBeUndefined()
  })

  it("bắt đầu từ khách chỉ chọn bàn của lượt hiện tại và dừng nếu khách đổi chỗ", () => {
    const m = model(1)
    startLayoutMerge(m, 1)
    expect(useUi.getState().pickSelection).toEqual([1])
    toggleLayoutTable(m, 4)
    const pick = useUi.getState().pick!
    expect(layoutChanged(m, pick)).toBe(false)
    m.states.get(1)!.claim = null
    expect(layoutChanged(m, pick)).toBe(true)
  })

  it("giữ dấu cụm gốc khi bỏ bàn bằng chạm hoặc rê, kể cả khi cụm biến mất", () => {
    const m = model()
    startLayoutMerge(m, 1)
    toggleLayoutTable(m, 1)
    applyLayoutSweep(m, [2, 3], [2, 3])
    expect(useUi.getState().pickSelection).toEqual([])
    const pick = useUi.getState().pick!
    expect(layoutChanged(m, pick)).toBe(false)
    m.floor!.groups = []
    expect(layoutChanged(m, pick)).toBe(true)
  })

  it("rê qua bàn trống không tự ghép bàn của khách thuộc phiên khác", () => {
    const m = model(1)
    startLayoutMerge(m)
    applyLayoutSweep(m, [], [2, 4])
    expect(useUi.getState().pickSelection).toEqual([2, 4])
    m.states.get(4)!.claim = m.states.get(1)!.claim
    expect(layoutChanged(m, useUi.getState().pick!)).toBe(true)
  })
  it("bàn giữ lại không hiện thành viên hoặc nút tách của phiên khác", () => {
    const m = model(1)
    expect(groupForClaim(m, 1, m.states.get(1)!.claim!)).toBeUndefined()
    expect(clusterMembersForDisplay(m, 1, [1])).toEqual([1])
  })

  it("chỉ thay khung mặt bằng khi nhóm khách đang hiển thị bao trọn cụm", () => {
    const m = model(1)
    const expanded = { id: 99, symbolNo: 9, tableIds: [1, 2, 3, 4] }
    const groups = [group, expanded]
    expect(visibleFloorGroups(groups, m.states)).toEqual([group])
    for (const id of expanded.tableIds) {
      m.states.get(id)!.claim = { ...m.states.get(1)!.claim!, groupId: expanded.id, tableIds: expanded.tableIds }
    }
    expect(visibleFloorGroups(groups, m.states)).toEqual([expanded])
    m.states.get(2)!.claim = null
    m.states.get(3)!.claim = null
    expect(visibleFloorGroups([group, { ...expanded, tableIds: [1, 4] }], m.states)).toHaveLength(2)
  })

  it("thao tác mặt bằng bỏ qua nhóm CLAIM của phiên khác", () => {
    const m = model()
    m.floor!.groups = [{ id: 99, symbolNo: 9, tableIds: [1, 2] }]
    expect(layoutMembers(m, 1)).toEqual([1])
    expect(groupForClaim(m, 1, null)).toBeUndefined()
  })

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

  it("lưu: chỉ bỏ thì gọi bỏ bàn; bỏ và thêm thì cập nhật nguyên tử", async () => {
    await saveLayoutEdit(model(), group, [1, 2])
    expect(api.removeTableGroupMembers).toHaveBeenCalledWith({ groupId: 7, version: 3, tableIds: [3] })
    expect(api.addTableGroupMembers).not.toHaveBeenCalled()

    vi.clearAllMocks()
    await saveLayoutEdit(model(), group, [1, 2, 4])
    expect(api.removeTableGroupMembers).not.toHaveBeenCalled()
    expect(api.addTableGroupMembers).toHaveBeenCalledWith({ groupId: 7, version: 3, tableIds: [4], removeTableIds: [3] })
  })

  it("lưu: giữ một bàn và thêm bàn mới vẫn cập nhật nguyên tử", async () => {
    await saveLayoutEdit(model(), group, [1, 4])
    expect(api.removeTableGroupMembers).not.toHaveBeenCalled()
    expect(api.createTableGroup).not.toHaveBeenCalled()
    expect(api.addTableGroupMembers).toHaveBeenCalledWith({ groupId: 7, version: 3, tableIds: [4], removeTableIds: [2, 3] })
  })

  it("cập nhật và gộp cụm khác bằng một yêu cầu nguyên tử", async () => {
    const m = model()
    m.floor!.groups.push({ ...group, id: 8, tableIds: [4, 5] })
    await saveLayoutEdit(m, group, [2, 4, 5])
    expect(api.addTableGroupMembers).toHaveBeenCalledWith({
      groupId: 7, version: 3, tableIds: [4, 5], absorbGroups: true, removeTableIds: [1, 3],
    })
    expect(api.removeTableGroupMembers).not.toHaveBeenCalled()
    expect(api.createTableGroup).not.toHaveBeenCalled()
  })

  it("bản chép cùng ký hiệu không làm hộp tách hết hạn", () => {
    expect(splitTargetKey({ ...group, id: 33 }, null)).toBe(splitTargetKey(group, null))
  })

  it("thay đổi từ máy khác chỉ báo một lần", () => {
    const target = { current: splitTargetKey(group, null) }
    const changed = splitTargetKey({ ...group, version: 4 }, null)
    expect(consumeStaleSplit(target, changed, false)).toBe(true)
    expect(consumeStaleSplit(target, changed, false)).toBe(false)
  })

  it.each(["success", "error"])("không báo thêm khi tự tách - %s", (result) => {
    const target = { current: splitTargetKey(group, null) }
    expect(consumeStaleSplit(target, result === "success" ? null : "updated", true)).toBe(false)
    expect(target.current).toBeNull()
  })

  it("hộp tách dùng mã nhóm của phiên đang mở, và phát hiện nhóm đã mất qua SSE", () => {
    const m = model()
    const claim = { groupId: 8, visitId: 25, tableIds: [1, 2, 3, 4] } as never
    m.floor!.groups.push({ ...group, id: 8, tableIds: [1, 2, 3, 4] })
    const current = groupForClaim(m, 1, claim)
    expect(current?.id).toBe(8)
    const key = splitTargetKey(current, claim)
    m.floor!.groups = [group]
    expect(groupForClaim(m, 1, claim)).toBeUndefined()
    expect(splitTargetKey(groupForClaim(m, 1, claim), claim)).not.toBe(key)
  })
})
