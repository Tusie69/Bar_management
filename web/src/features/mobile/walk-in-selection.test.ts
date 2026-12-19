import { describe, expect, it } from "vitest"
import type { FloorTableState, TableView } from "@/domain/models"
import type { FloorModel } from "../floor/use-floor-model"
import { draftPickable } from "../floor/quick-form"
import { isFreedBySplit } from "../floor/reception-rules"
import { selectedCapacity, walkInBlockReason, walkInPickableIds, walkInSelectionIssues } from "./walk-in-selection"

const table = (patch: Partial<TableView> & Pick<TableView, "id" | "code">): TableView =>
  ({
    version: 1,
    displayName: patch.code,
    zoneId: 1,
    zoneCode: "A",
    kind: "TABLE",
    capacity: 2,
    seqNo: null,
    isSpare: false,
    status: "ACTIVE",
    x: 0,
    y: 0,
    w: 40,
    h: 30,
    seating: "four-sides",
    ...patch,
  }) as TableView

const state = (value: FloorTableState["state"]): FloorTableState =>
  ({ tableId: 1, state: value, claim: null, staleFromPreviousDay: false }) as FloorTableState

/** Cụm 1 + 2 có hai phiên: khách phiên 1 đã tách, còn ngồi bàn 1; phiên 2 vẫn giữ cả hai bàn. */
const splitStates = (freed: FloorTableState["state"] = "reserved") => {
  const row = (tableId: number, value: FloorTableState["state"], kind: string, tableIds: number[]) =>
    [tableId, { tableId, state: value, claim: { kind, tableIds }, staleFromPreviousDay: false }] as const
  return new Map<number, FloorTableState>([
    row(1, "seated", "visit", [1]),
    row(2, freed, "reservation", [1, 2]),
    row(3, "reserved", "reservation", [3]),
  ] as unknown as [number, FloorTableState][])
}

describe("walk-in trên bàn vừa nhả khỏi cụm 2 phiên", () => {
  const tables = [table({ id: 1, code: "B3" }), table({ id: 2, code: "B4" }), table({ id: 3, code: "B5" })]

  it("chọn được bàn vừa nhả; bàn đang ngồi và bàn chỉ có booking vẫn khoá", () => {
    const states = splitStates()
    expect([...walkInPickableIds(tables, states, new Set([1]), [])]).toEqual([2])
    expect(walkInSelectionIssues([2], new Map(tables.map((t) => [t.id, t])), states, new Set([1]))).toEqual([])
    const model = { byId: new Map(tables.map((t) => [t.id, t])), states } as unknown as FloorModel
    expect(tables.map((t) => draftPickable("walkin", t.id, model, undefined))).toEqual([false, true, false])
  })

  it.each(["late", "noshow", "hold"] as const)("không mở khi khách phiên sau đang cần xử lý (%s)", (value) => {
    expect(isFreedBySplit(2, splitStates(value))).toBe(false)
  })

  it("không mở khi chưa có khách nào ngồi trong cụm", () => {
    const states = splitStates()
    states.delete(1)
    expect(isFreedBySplit(2, states)).toBe(false)
  })
})

/** Cụm 1 + 2 chưa có ai đến: booking phiên `split` đã tách, chỉ giữ bàn 1; booking phiên `rest` vẫn giữ cả hai. */
const unseatedSplitStates = (split: number, rest: number) => {
  const claim = (sessionNo: number, tableIds: number[]) => ({ kind: "reservation", sessionNo, tableIds })
  const session = (sessionNo: number, tableIds: number[]) => ({ sessionNo, claim: claim(sessionNo, tableIds) })
  const row = (tableId: number, sessions: ReturnType<typeof session>[]) => {
    const sorted = sessions.sort((a, b) => a.sessionNo - b.sessionNo)
    return [
      tableId,
      { tableId, state: "reserved", claim: sorted[0].claim, sessions: sorted, staleFromPreviousDay: false },
    ]
  }
  return new Map([row(1, [session(split, [1]), session(rest, [1, 2])]), row(2, [session(rest, [1, 2])])] as unknown as [
    number,
    FloorTableState,
  ][])
}

describe("walk-in trên bàn vừa nhả khi phiên đã tách chưa đến", () => {
  it("phiên sớm tách: chỉ bàn vừa nhả mở cho walk-in", () => {
    const states = unseatedSplitStates(1, 2)
    expect([1, 2].map((id) => isFreedBySplit(id, states))).toEqual([false, true])
  })

  it("phiên muộn tách: không mở, khách phiên sớm vẫn sắp đến bàn đó", () => {
    const states = unseatedSplitStates(2, 1)
    expect([1, 2].map((id) => isFreedBySplit(id, states))).toEqual([false, false])
  })
})

describe("mobile walk-in map selection", () => {
  it("allows only active, non-spare, free tables in a bookable zone", () => {
    const free = table({ id: 1, code: "A1" })
    const spare = table({ id: 2, code: "A2", isSpare: true })
    const occupied = table({ id: 3, code: "A3" })
    const waitingArea = table({ id: 4, code: "W1", zoneId: 9 })
    const pickable = walkInPickableIds(
      [free, spare, occupied, waitingArea],
      new Map([
        [1, state("free")],
        [2, state("spare")],
        [3, state("seated")],
        [4, state("free")],
      ]),
      new Set([1]),
      [],
    )
    expect([...pickable]).toEqual([1])
  })

  it("allows multi-seat selection across zones but keeps the table kind (19/12/2026)", () => {
    const first = table({ id: 1, code: "BAR11", kind: "BAR_SEAT", seqNo: 11, capacity: 1, zoneId: 4 })
    const same = table({ id: 2, code: "BAR12", kind: "BAR_SEAT", seqNo: 12, capacity: 1, zoneId: 4 })
    const otherZone = table({ id: 3, code: "BAR13", kind: "BAR_SEAT", seqNo: 13, capacity: 1, zoneId: 5 })
    const normalTable = table({ id: 4, code: "B1", zoneId: 4 })
    const states = new Map([first, same, otherZone, normalTable].map((item) => [item.id, state("free")]))
    const pickable = walkInPickableIds([first, same, otherZone, normalTable], states, new Set([4, 5]), [first.id])
    expect([...pickable]).toEqual([1, 2, 3])
    expect(walkInBlockReason(normalTable, states, new Set([4, 5]), first)).toMatch(/ghế Bar/)
  })

  it("reports stale selections and sums capacity for the footer", () => {
    const a = table({ id: 1, code: "A1", capacity: 2 })
    const b = table({ id: 2, code: "A2", capacity: 4 })
    const byId = new Map([
      [a.id, a],
      [b.id, b],
    ])
    const states = new Map([
      [a.id, state("free")],
      [b.id, state("hold")],
    ])
    expect(selectedCapacity([1, 2], byId)).toBe(6)
    expect(walkInSelectionIssues([1, 2], byId, states, new Set([1]))).toEqual(["Bàn A2 đang được giữ."])
  })
})
