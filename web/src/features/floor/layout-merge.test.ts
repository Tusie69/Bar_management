import { describe, expect, it, vi } from "vitest"
vi.mock("@/services", () => ({ api: { mode: "http" }, clock: { now: () => new Date("2026-11-09T12:00:00Z") } }))
import { layoutSelection, togglePickGroup } from "./layout-merge"
import type { FloorModel } from "./use-floor-model"

const model = {
  byId: new Map(
    [1, 2, 3].map((id) => [id, { id, zoneId: 1, kind: "TABLE", status: "ACTIVE", isSpare: false, capacity: 4 }]),
  ),
  states: new Map([1, 2, 3].map((id) => [id, { tableId: id, state: "free", claim: null }])),
} as unknown as FloorModel

describe("P1 merge eligibility on HTTP", () => {
  // C1 shipped: an idle triple is exactly what POST /tables/groups is for, so the
  // client no longer blocks it and no longer invents a local group either.
  it("allows an idle triple now that the layout-cluster endpoints exist", () => {
    const selection = layoutSelection(model, [1, 2, 3])
    expect(selection.reason).toBe("")
    expect(selection.owner).toBeUndefined()
  })
  it("allows a triple for one existing owner even above the catalog capacity and cross-zone", () => {
    const m = { ...model, states: new Map(model.states) }
    m.states.set(1, { tableId: 1, state: "seated", claim: { visitId: 9, tableIds: [1], partySize: 20 } } as never)
    expect(layoutSelection(m, [1, 2, 3]).reason).toBe("")
    // K1 Section 5: Cross-zone and table+bar combinations are not blocked on the client in merge mode
    m.byId = new Map(model.byId)
    m.byId.set(3, { ...m.byId.get(3)!, zoneId: 2, kind: "BAR_SEAT" })
    expect(layoutSelection(m, [1, 2, 3]).reason).toBe("")
  })
  it("does not route a waitlist offer through the booking merge endpoint", () => {
    const m = { ...model, states: new Map(model.states) }
    m.states.set(1, {
      tableId: 1,
      state: "hold",
      claim: { kind: "waitlist_hold", reservationId: 9, tableIds: [1] },
    } as never)
    expect(layoutSelection(m, [1, 2]).reason).toContain("Bàn chờ")
  })
})

describe("12/12/2026 — Đổi bàn: chạm một bàn chọn cả nhóm", () => {
  const all = () => true
  const group = [16, 17]

  it("chạm một bàn trong nhóm thì chọn cả nhóm; chạm lại thì bỏ cả nhóm", () => {
    const picked = togglePickGroup({ selection: [], tappedId: 17, members: group, canAdd: all })
    expect(picked).toEqual({ selection: [16, 17], skipped: [] })
    expect(togglePickGroup({ selection: picked.selection, tappedId: 16, members: group, canAdd: all })).toEqual({
      selection: [],
      skipped: [],
    })
  })

  it("bàn lẻ vẫn chọn từng bàn và cộng thêm vào lựa chọn đang có", () => {
    expect(togglePickGroup({ selection: [16, 17], tappedId: 5, members: [5], canAdd: all }).selection).toEqual([
      16, 17, 5,
    ])
    expect(togglePickGroup({ selection: [16, 17, 5], tappedId: 5, members: [5], canAdd: all }).selection).toEqual([
      16, 17,
    ])
  })

  it("nhóm có bàn không trống: không tự chọn nửa nhóm, chỉ chọn bàn được chạm và báo bàn bị bỏ qua", () => {
    expect(togglePickGroup({ selection: [], tappedId: 16, members: [16, 17, 18], canAdd: (id) => id !== 18 })).toEqual({
      selection: [16],
      skipped: [18],
    })
  })

  it("nhóm mới chọn một phần: chạm bàn đã chọn bỏ đúng bàn đó, chạm bàn chưa chọn thêm phần còn lại", () => {
    expect(togglePickGroup({ selection: [16], tappedId: 16, members: [16, 17, 18], canAdd: all }).selection).toEqual([])
    expect(togglePickGroup({ selection: [16], tappedId: 17, members: [16, 17, 18], canAdd: all }).selection).toEqual([
      16, 17, 18,
    ])
  })

  it("chế độ chọn đúng một bàn giữ như cũ", () => {
    expect(
      togglePickGroup({ selection: [], tappedId: 16, members: group, canAdd: all, single: true }).selection,
    ).toEqual([16])
  })
})

describe("21/12/2026 — chọn ghép bàn có bàn đã đặt (sơ đồ Phục vụ)", () => {
  const booked = () => {
    const m = { ...model, states: new Map(model.states), label: (id: number) => `B${id}` }
    m.states.set(2, { tableId: 2, state: "free", claim: null, nextBookingAt: new Date("2026-12-21T14:30:00Z") } as never)
    return m
  }

  it("chọn toàn bàn trống mà có bàn đã đặt: bị chặn bằng câu chặn", () => {
    expect(layoutSelection(booked(), [2, 3]).reason).toBe("B2 có lịch đặt 21:30. Nhờ Lễ tân đổi.")
  })

  it("chọn có khách đang ngồi: không chặn", () => {
    const m = booked()
    m.states.set(1, { tableId: 1, state: "seated", claim: { visitId: 9, tableIds: [1], partySize: 2 } } as never)
    expect(layoutSelection(m, [1, 2]).reason).toBe("")
  })
})
