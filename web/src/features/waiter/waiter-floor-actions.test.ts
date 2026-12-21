import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { toast } from "sonner"
import { startLayoutMerge } from "../floor/layout-merge"
import { LayoutMergeControls } from "../floor/layout-merge-controls"
import { useFloorQuickActions } from "../floor/use-floor-quick-actions"
vi.mock("@/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/session")>()),
  useCan: (p: string) => p === "table.group.service" || p === "reservation.create",
}))
vi.mock("@/state/ui", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/ui")>()
  const store = original.useUi
  return {
    ...original,
    useUi: Object.assign(
      (select: (s: ReturnType<typeof store.getState>) => unknown) => select(store.getState()),
      store,
    ),
  }
})
import { expect, it, vi } from "vitest"
import { roleCan } from "@/domain/access"
import { api } from "@/services"
import { useUi } from "@/state/ui"
import { floorViewDay } from "../floor/floor-view-date"
import { resolveTableDrop } from "../floor/table-drag"
import { WAITER_PHASE_HINT } from "./waiter-phase"
import { waiterCapabilities, waiterActionModel, waiterFloorOps, initWaiterFloor } from "./waiter-floor-actions"
import type { WaiterFloorModel } from "./use-waiter-floor"

function exampleFloor() {
  const tables = [1, 2, 3, 4, 5, 6, 7].map((id) => ({
    id,
    code: "A" + id,
    kind: id === 5 ? "BAR_SEAT" : "TABLE",
    seqNo: id,
    zoneId: id === 7 ? 2 : 1,
    status: id === 6 ? "OUT_OF_SERVICE" : "ACTIVE",
  }))
  const states = tables.map(({ id }) => ({
    tableId: id,
    state: id <= 2 ? "occupied" : id === 6 ? "out_of_service" : "free",
    nextBookingAt: id === 4 ? new Date("2026-12-21T14:30:00Z") : null,
    claim: id <= 2 ? { kind: "visit", visitId: id, version: 2, tableIds: [id], partySize: 4 } : null,
  }))
  return waiterActionModel({
    tables,
    zones: [
      { id: 1, isBookable: true },
      { id: 2, isBookable: false },
    ],
    byId: new Map(tables.map((t) => [t.id, t])),
    states: new Map(states.map((t) => [t.tableId, t])),
    floor: { groups: [] },
  } as unknown as WaiterFloorModel)
}
it("chỉ cho chọn khu phục vụ và giữ giờ đặt", () => {
  const model = exampleFloor()
  expect([...model.freeIds]).toEqual([3, 4, 5])
  expect(model.label(5)).toBe("Bar 5")
  const perms = waiterCapabilities((p) => roleCan("WAITER", p))
  expect(perms).toEqual({
    canGroup: true,
    canMoveVisit: true,
    canCombine: true,
    canSplitVisit: true,
    canAssign: false,
    canCheckIn: false,
    canCancelBooking: false,
    canEndVisit: false,
  })
  expect(waiterCapabilities(() => true)).toEqual(perms)
  expect(Object.values(waiterCapabilities((p) => roleCan("BAR", p))).some(Boolean)).toBe(false)
  for (const [from, to, kind] of [
    [1, 3, "move"],
    [1, 4, "move"],
    [1, 2, "swapSeated"],
    [3, 4, "blocked"],
    [3, 5, "merge"],
    [4, 1, "combine"],
    [1, 6, "blocked"],
  ] as const)
    expect(resolveTableDrop(model, from, to, [], perms).kind).toBe(kind)
})
it("gửi bộ bàn cuối qua đường riêng", async () => {
  const send = vi
    .spyOn(api, "updateWaiterVisitTables")
    .mockResolvedValue({ summary: "ok", operationId: null, changeSeq: null, undoable: false })
  try {
    const change = { visitId: 1, version: 2, currentTableIds: [1], tableIds: [3] }
    await waiterFloorOps.moveVisit(change)
    await waiterFloorOps.combineVisit({ ...change, tableIds: [1, 3] })
    expect(send.mock.calls).toEqual([
      [{ visitId: 1, version: 2, tableIds: [3], mode: "MOVE" }],
      [{ visitId: 1, version: 2, tableIds: [1, 3], mode: "MERGE" }],
    ])
  } finally {
    send.mockRestore()
  }
})
it("luôn về ca hiện tại", () => {
  useUi.setState({ floorMode: "availability", availDate: "2026-12-22", pickSelection: [1] })
  initWaiterFloor()
  expect(floorViewDay()).toEqual({})
  expect(useUi.getState().pickSelection).toEqual([])
  expect(WAITER_PHASE_HINT.AWAITING_PAYMENT).toBe("Đã chốt bill, chưa nhận tiền. Vẫn gọi thêm được.")
})

const undo = vi.hoisted(() => vi.fn())
vi.mock("../floor/floor-undo-toast", () => ({
  nextFloorUndoId: vi.fn(),
  FLOOR_UNDO_MS: 5000,
  beginFloorAction: vi.fn(),
  showFloorUndo: undo,
}))
vi.mock("@/hooks/use-action", () => ({
  reportError: vi.fn(),
  useAction: () => ({ pending: false, run: async (fn: () => unknown) => fn() }),
}))
it("đổi, ghép và hoàn tác ghép dùng lệnh truyền vào, lịch đặt dùng lệnh xếp bàn", async () => {
  const model = exampleFloor()
  const ok = { operationId: null, changeSeq: null, undoable: false, summary: "ok" }
  const ops = { moveVisit: vi.fn().mockResolvedValue(ok), combineVisit: vi.fn().mockResolvedValue(ok) }
  const assign = vi.spyOn(api, "assignTables").mockResolvedValue(ok)
  const info = vi.spyOn(toast, "info").mockReturnValue(1)
  let quick!: ReturnType<typeof useFloorQuickActions>
  function Probe() {
    quick = useFloorQuickActions(model, {
      today: "2026-12-21",
      ops,
      capabilities: { ...waiterCapabilities(() => true), canAssign: true },
      fallbackMove: vi.fn(),
      closeSheet: vi.fn(),
    })
    return null
  }
  try {
    renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)))
    model.states.get(2)!.nextBookingAt = new Date()
    expect(quick.previewDrop(1, 2).text).not.toContain("đặt")
    expect(quick.canStart(1)).toBe(true)
    quick.onDrop(1, 3)
    expect(ops.moveVisit).toHaveBeenCalledWith(expect.objectContaining({ visitId: 1, tableIds: [3] }))
    quick.canStart(3)
    quick.onDrop(3, 1)
    await vi.waitFor(() => expect(undo).toHaveBeenCalled())
    expect(ops.combineVisit).toHaveBeenCalledWith(expect.objectContaining({ tableIds: [1, 3] }))
    const claim = model.states.get(1)!.claim!
    Object.assign(claim, { tableIds: [3, 1], version: 3 })
    undo.mock.calls[0][1].onUndo()
    expect(ops.moveVisit).toHaveBeenLastCalledWith(expect.objectContaining({ tableIds: [1], version: 3 }))
    const error = vi.spyOn(toast, "error").mockReturnValue(2)
    Object.assign(claim, { tableIds: [1, 3, 5], version: 4 })
    undo.mock.calls[0][1].onUndo()
    expect(error).toHaveBeenCalledWith(expect.stringContaining("đã thay đổi"))
    expect(ops.moveVisit).toHaveBeenCalledTimes(2)
    Object.assign(claim, { tableIds: [1], version: 2 })
    Object.assign(claim, { visitId: null, reservationId: 12, kind: "reservation" })
    quick.canStart(1)
    quick.onDrop(1, 3)
    expect(assign).toHaveBeenCalledWith(12, 2, [3], undefined)
    Object.assign(model.floor!, { groups: [{ id: 8, tableIds: [3, 4], version: 1 }] })
    quick.canStart(3)
    quick.onDropOutside(3)
    expect(info).toHaveBeenCalledWith("A4 có lịch đặt 21:30. Nhờ Lễ tân đổi.")
  } finally {
    vi.restoreAllMocks()
  }
})
it("chỉ dùng quyền ghép hôm nay, ẩn đặt bàn và chặn bỏ bàn vừa có lịch", () => {
  const model = exampleFloor()
  model.catalog = { zones: [{ id: 1, isBookable: true }] } as typeof model.catalog
  const render = () =>
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(LayoutMergeControls, {
          model,
          overlay: true,
          allowBooking: false,
          groupPermission: "table.group.service",
        }),
      ),
    )
  try {
    initWaiterFloor()
    expect(render()).not.toContain("disabled=")
    startLayoutMerge(model)
    useUi.setState({ pickSelection: [3, 5] })
    expect(render()).not.toContain("Nhập thông tin đặt")
    Object.assign(model.floor!, { groups: [{ id: 8, tableIds: [3, 4], version: 1 }] })
    model.states.get(4)!.nextBookingAt = null
    startLayoutMerge(model, 3)
    useUi.setState({ pickSelection: [3] })
    model.states.get(4)!.nextBookingAt = new Date("2026-12-21T14:30:00Z")
    expect(render()).toContain("A4 có lịch đặt 21:30. Nhờ Lễ tân đổi.")
    model.floor!.groups[0].tableIds.push(5)
    expect(render()).toContain("Bàn vừa thay đổi")
    expect(render()).toContain("disabled=")
  } finally {
    initWaiterFloor()

    vi.restoreAllMocks()
  }
})
