import { describe, expect, it, vi } from "vitest"
vi.mock("@/services", () => ({ api: { mode: "mock" }, clock: { now: () => new Date("2026-12-13T12:00:00Z") } }))
import type { ClaimView } from "@/domain/models"
import { cancelZoneHint, planDropOnCancelZone } from "./table-drag"
import type { FloorModel } from "./use-floor-model"

const claim = (over: Partial<ClaimView>): ClaimView =>
  ({ kind: "reservation", tableIds: [], partySize: 2, version: 1, groupId: null, displayName: "Kang", ...over }) as ClaimView

const LABEL: Record<number, string> = { 1: "C1", 2: "C2", 4: "C4", 5: "C5", 7: "A7", 15: "Bar 15", 16: "Bar 16", 30: "B3", 31: "B4", 40: "A1" }

/**
 * C1+C2 cụm trống (G01, version 4). C4+C5 nhóm của booking Kang (cụm CLAIM 77). Bar 15+16 khách đang ngồi (cụm 88).
 * A7 booking một bàn. B3 khách đang ngồi một bàn. B4 giữ từ Bàn chờ. A1 bàn lẻ trống.
 */
function model() {
  const claims = new Map<number, ClaimView>([
    [4, claim({ reservationId: 1, tableIds: [4, 5], groupId: 77 })],
    [5, claim({ reservationId: 1, tableIds: [4, 5], groupId: 77 })],
    [15, claim({ kind: "visit", visitId: 9, tableIds: [15, 16], groupId: 88, displayName: "Vũ" })],
    [16, claim({ kind: "visit", visitId: 9, tableIds: [15, 16], groupId: 88, displayName: "Vũ" })],
    [7, claim({ reservationId: 2, tableIds: [7], displayName: "Alex" })],
    [30, claim({ kind: "visit", visitId: 10, tableIds: [30], displayName: "Minh" })],
    [31, claim({ kind: "waitlist_hold", waitlistEntryId: 5, tableIds: [31] })],
  ])
  const ids = [1, 2, 4, 5, 7, 15, 16, 30, 31, 40]
  return {
    states: new Map(ids.map((id) => [id, { tableId: id, claim: claims.get(id) ?? null }])),
    freeIds: new Set(ids.filter((id) => !claims.has(id))),
    label: (id: number) => LABEL[id] ?? String(id),
    floor: {
      groups: [
        { id: 1, symbolNo: 1, version: 4, tableIds: [1, 2] },
        { id: 77, symbolNo: 7, tableIds: [4, 5] },
        { id: 88, symbolNo: 8, tableIds: [15, 16] },
      ],
    },
  } as unknown as FloorModel
}

describe("13/12/2026 — thả bàn vào vùng huỷ", () => {
  it("bàn của cụm trống: tách riêng bàn đó khỏi cụm", () => {
    expect(planDropOnCancelZone(model(), 2)).toEqual({ kind: "splitLayout", groupId: 1, version: 4, tableId: 2, tableIds: [1, 2] })
  })

  it("một bàn trong nhóm của booking: tách bàn đó, booking giữ các bàn còn lại", () => {
    const plan = planDropOnCancelZone(model(), 4)
    expect(plan).toMatchObject({ kind: "splitClaim", groupId: 77, tableId: 4, keepTableIds: [5] })
  })

  it("ghế quầy trong nhóm của khách đang ngồi: tách ghế đó, khách giữ ghế còn lại", () => {
    expect(planDropOnCancelZone(model(), 16)).toMatchObject({ kind: "splitClaim", groupId: 88, keepTableIds: [15] })
  })

  it("booking chỉ một bàn: huỷ booking", () => {
    expect(planDropOnCancelZone(model(), 7)).toMatchObject({ kind: "cancelBooking", claim: { reservationId: 2 } })
  })

  it("khách giữ một bàn trên cụm của phiên khác: trả bàn", () => {
    const m = model()
    m.floor!.groups.push({ id: 99, version: 1, symbolNo: 3, tableIds: [30, 40] })
    expect(planDropOnCancelZone(m, 30)).toMatchObject({ kind: "endVisit" })
  })

  it("khách đang ngồi một bàn: trả bàn", () => {
    expect(planDropOnCancelZone(model(), 30)).toMatchObject({ kind: "endVisit", claim: { visitId: 10 } })
  })

  it("bàn giữ từ Bàn chờ: chặn", () => {
    expect(planDropOnCancelZone(model(), 31)).toEqual({
      kind: "blocked",
      message: "B4 đang giữ từ Bàn chờ. Xử lý trong chi tiết bàn.",
    })
  })

  it("bàn lẻ trống: không làm gì", () => {
    expect(planDropOnCancelZone(model(), 40)).toEqual({ kind: "none" })
  })

  it("nhãn kéo nói rõ thả vào thì làm gì", () => {
    const m = model()
    expect(cancelZoneHint(planDropOnCancelZone(m, 7), m.label)).toBe("Thả để huỷ booking Alex")
    expect(cancelZoneHint(planDropOnCancelZone(m, 30), m.label)).toBe("Thả để trả bàn Minh")
    expect(cancelZoneHint(planDropOnCancelZone(m, 4), m.label)).toBe("Thả để tách C4 khỏi nhóm")
    expect(cancelZoneHint(planDropOnCancelZone(m, 40), m.label)).toBeNull()
  })
})
