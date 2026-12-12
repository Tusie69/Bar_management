import { describe, expect, it, vi } from "vitest"
vi.mock("@/services", () => ({ api: { mode: "mock" }, clock: { now: () => new Date("2026-12-12T12:00:00Z") } }))
import type { ClaimView } from "@/domain/models"
import { tableDragLabel } from "./floor-canvas"
import { draggableClaim, moveHighlightPlan, planTableDrop, shouldDropStalePointers } from "./table-drag"
import type { FloorModel } from "./use-floor-model"

const claim = (over: Partial<ClaimView>): ClaimView =>
  ({ kind: "reservation", tableIds: [], partySize: 2, version: 1, ...over }) as ClaimView

/** B4 đã đặt (booking 1), B6 đã đặt (booking 2), A2 đang ngồi, B5 trống, nhóm G01 = Bar 19 + Bar 20 trống. */
function model(extra: { busyMember?: boolean } = {}) {
  const claims = new Map<number, ClaimView>([
    [4, claim({ reservationId: 1, tableIds: [4] })],
    [6, claim({ reservationId: 2, tableIds: [6], version: 3 })],
    [2, claim({ kind: "visit", visitId: 9, tableIds: [2] })],
  ])
  if (extra.busyMember) claims.set(20, claim({ kind: "visit", visitId: 10, tableIds: [20] }))
  const ids = [2, 4, 5, 6, 19, 20]
  return {
    states: new Map(ids.map((id) => [id, { tableId: id, claim: claims.get(id) ?? null }])),
    freeIds: new Set(ids.filter((id) => !claims.has(id))),
    label: (id: number) => ({ 2: "A2", 4: "B4", 5: "B5", 6: "B6", 19: "Bar 19", 20: "Bar 20" })[id] ?? String(id),
    floor: { groups: [{ id: 1, symbolNo: 1, tableIds: [19, 20] }] },
  } as unknown as FloorModel
}

describe("12/12/2026 — giữ bàn rồi kéo sang bàn khác", () => {
  it("chỉ bàn có booking hoặc khách đang ngồi mới kéo được", () => {
    expect(draggableClaim(model(), 4)?.reservationId).toBe(1)
    expect(draggableClaim(model(), 2)?.visitId).toBe(9)
    expect(draggableClaim(model(), 5)).toBeNull()
  })

  it("thả vào bàn trống: chọn sẵn bàn đó", () => {
    expect(planTableDrop(model(), 4, 5)).toMatchObject({ kind: "move", target: [5], claim: { reservationId: 1 } })
    expect(planTableDrop(model(), 2, 5)).toMatchObject({ kind: "move", target: [5], claim: { visitId: 9 } })
  })

  it("thả vào một bàn của nhóm trống: chọn sẵn cả nhóm; nhóm có bàn bận thì chỉ bàn được thả", () => {
    expect(planTableDrop(model(), 4, 20)).toMatchObject({ kind: "move", target: [19, 20] })
    expect(planTableDrop(model({ busyMember: true }), 4, 19)).toMatchObject({ kind: "move", target: [19] })
  })

  it("thả booking đã đặt lên bàn đã đặt của khách khác: đổi chỗ hai booking", () => {
    expect(planTableDrop(model(), 4, 6)).toMatchObject({
      kind: "swap",
      target: [6],
      claim: { reservationId: 1 },
      partner: { reservationId: 2, version: 3 },
    })
  })

  it("thả lên bàn đang có khách, hoặc kéo khách đang ngồi lên bàn đã đặt: báo, không làm gì", () => {
    expect(planTableDrop(model(), 4, 2)).toEqual({ kind: "blocked", message: "A2 đang có khách. Kéo sang bàn trống." })
    expect(planTableDrop(model(), 2, 4)).toMatchObject({ kind: "blocked" })
  })

  it("thả lại chính bàn đang kéo, hoặc kéo bàn trống: bỏ qua", () => {
    expect(planTableDrop(model(), 4, 4)).toEqual({ kind: "none" })
    expect(planTableDrop(model(), 5, 4)).toEqual({ kind: "none" })
  })

  it("nhãn nổi khi kéo cho biết đang kéo bàn nào sang đâu", () => {
    const tables = new Map([
      [4, { id: 4, code: "B4", kind: "TABLE" }],
      [19, { id: 19, code: "19", kind: "BAR_SEAT", seqNo: 19 }],
      [20, { id: 20, code: "20", kind: "BAR_SEAT", seqNo: 20 }],
    ]) as never
    const m = model()
    const groups = new Map([
      [19, { id: 1, symbolNo: 1, tableIds: [19, 20] }],
      [20, { id: 1, symbolNo: 1, tableIds: [19, 20] }],
    ]) as never
    expect(tableDragLabel({ fromId: 4, overId: null }, m.states, tables, groups)).toBe("Kéo B4 sang bàn khác")
    expect(tableDragLabel({ fromId: 4, overId: 20 }, m.states, tables, groups)).toBe("B4 → Bar 19 + Bar 20")
  })
})

describe("shouldDropStalePointers (lỗi kéo được 2 bàn rồi thôi)", () => {
  it("lượt chạm mới bỏ các ngón cũ canvas còn giữ", () => {
    expect(shouldDropStalePointers(1, { isPrimary: true, pointerType: "touch" })).toBe(true)
    expect(shouldDropStalePointers(2, { isPrimary: true, pointerType: "pen" })).toBe(true)
  })

  it("chuột chỉ có một con trỏ: luôn bỏ con trỏ cũ", () => {
    expect(shouldDropStalePointers(1, { isPrimary: false, pointerType: "mouse" })).toBe(true)
  })

  it("ngón thứ hai của thao tác chụm giữ nguyên ngón đầu", () => {
    expect(shouldDropStalePointers(1, { isPrimary: false, pointerType: "touch" })).toBe(false)
  })

  it("chưa giữ ngón nào thì không có gì để bỏ", () => {
    expect(shouldDropStalePointers(0, { isPrimary: true, pointerType: "touch" })).toBe(false)
  })
})

describe("moveHighlightPlan (nhấp nháy khi Đổi bàn)", () => {
  const byId = new Map([
    [1, { x: 0, y: 0 }],
    [2, { x: 20, y: 0 }],
    [3, { x: 100, y: 40 }],
  ])

  it("bàn cũ và bàn mới, mũi tên từ tâm bàn cũ sang tâm bàn mới", () => {
    expect(moveHighlightPlan([1, 2], [3], byId)).toEqual({
      from: [1, 2],
      to: [3],
      arrow: { x1: 10, y1: 0, x2: 100, y2: 40 },
    })
  })

  it("bàn cũ được chạm lại để giữ thì tính là bàn mới", () => {
    expect(moveHighlightPlan([1, 2], [2, 3], byId)).toMatchObject({ from: [1], to: [2, 3] })
  })

  it("chưa chọn bàn mới: chỉ nhấp nháy bàn cũ, không mũi tên", () => {
    expect(moveHighlightPlan([1], [], byId)).toEqual({ from: [1], to: [], arrow: null })
  })
})
