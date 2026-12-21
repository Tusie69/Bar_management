import { describe, expect, it, vi } from "vitest"
vi.mock("@/services", () => ({ api: { mode: "mock" }, clock: { now: () => new Date("2026-12-12T12:00:00Z") } }))
import type { ClaimView } from "@/domain/models"
import {
  bookingVersion,
  canDragTable,
  dragSourceKey,
  draggableClaim,
  dropTargetPending,
  moveHighlightPlan,
  planDropOutside,
  planTableDrop,
  resolveTableDrop,
  shouldDropStalePointers,
  swapSide,
} from "./table-drag"
import { fromVenueLocal } from "@/lib/time"
import { editableLayoutGroup } from "./layout-merge"
import { canUndoIdleSplit, undoClaim } from "./floor-undo-target"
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
    floor: { groups: [{ id: 1, symbolNo: 1, version: 1, tableIds: [19, 20] }] },
  } as unknown as FloorModel
}

describe("12/12/2026 — giữ bàn rồi kéo sang bàn khác", () => {
  it("không thả theo cụm khác nếu cụm trống thay đổi khi kéo", () => {
    const m = model()
    const key = dragSourceKey(m, 19)
    m.floor!.groups[0].tableIds.push(5)
    expect(dragSourceKey(m, 19)).not.toBe(key)
    m.floor!.groups = []
    expect(dragSourceKey(m, 19)).not.toBe(key)
  })

  it("kiểm tra lại quyền theo từng thao tác khi thả", () => {
    const perms = { canMoveVisit: false, canGroup: false, canAssign: false, canCombine: true }
    for (const [from, to] of [[2, 5], [4, 5], [4, 6], [5, 19], [5, 4]]) {
      expect(resolveTableDrop(model(), from, to, [], perms).kind).toBe("blocked")
    }
    expect(resolveTableDrop(model(), 5, 2, [], perms).kind).toBe("combine")
  })

  it("không hoàn tác đổi chỗ nếu lịch đã nhận khách hoặc đã chuyển tiếp", () => {
    const m = model()
    const original = m.states.get(4)!.claim!
    const current = claim({ reservationId: 1, version: 2, tableIds: [6] })
    m.states.get(6)!.claim = current
    expect(undoClaim(m, original, [6])).toBe(current)
    current.visitId = 15
    expect(undoClaim(m, original, [6])).toBeNull()
    m.states.get(6)!.claim = null
    expect(undoClaim(m, original, [6])).toBeNull()
  })

  it("chỉ ghép lại phần vừa tách khi chưa có người khác sửa hoặc đặt bàn", () => {
    const m = model()
    expect(canUndoIdleSplit(m, [5, 19, 20], 5)).toBe(true)
    expect(canUndoIdleSplit(m, [5, 19], 5)).toBe(false)
    m.floor!.groups = []
    expect(canUndoIdleSplit(m, [5, 19, 20], 5)).toBe(false)
    expect(canUndoIdleSplit(m, [5, 19], 5)).toBe(true)
    m.states.get(5)!.nextBookingAt = new Date()
    expect(canUndoIdleSplit(m, [5, 19], 5)).toBe(false)
  })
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

  it("13/12/2026: khách đang ngồi và booking kéo lên nhau theo chiều nào cũng là đổi chỗ", () => {
    expect(planTableDrop(model(), 2, 4)).toMatchObject({
      kind: "swapSeated",
      target: [4],
      claim: { visitId: 9 },
      partner: { reservationId: 1 },
    })
    expect(planTableDrop(model(), 4, 2)).toMatchObject({
      kind: "swapSeated",
      target: [2],
      claim: { reservationId: 1 },
      partner: { visitId: 9 },
    })
  })

  it("13/12/2026: hai khách đang ngồi đổi chỗ cho nhau", () => {
    expect(planTableDrop(model({ busyMember: true }), 2, 20)).toMatchObject({
      kind: "swapSeated",
      target: [20],
      claim: { visitId: 9 },
      partner: { visitId: 10 },
    })
  })

  it("khách đến từ booking (có cả booking lẫn lượt ngồi) đổi chỗ theo lượt ngồi", () => {
    const m = model()
    m.states.set(5, { tableId: 5, claim: claim({ kind: "visit", visitId: 11, reservationId: 7, tableIds: [5] }) } as never)
    m.freeIds.delete(5)
    expect(swapSide(m.states.get(5)!.claim!)).toEqual({ kind: "VISIT", id: 11, version: 1 })
    expect(planTableDrop(m, 5, 6)).toMatchObject({ kind: "swapSeated", partner: { reservationId: 2 } })
  })

  it("chỗ giữ từ Bàn chờ: không đổi chỗ bằng kéo thả", () => {
    const m = model()
    m.states.set(5, {
      tableId: 5,
      claim: claim({ kind: "waitlist_hold", waitlistEntryId: 3, tableIds: [5] }),
    } as never)
    m.freeIds.delete(5)
    expect(planTableDrop(m, 2, 5)).toEqual({
      kind: "blocked",
      message: "B5 đang giữ từ Bàn chờ. Đổi bàn trong chi tiết bàn.",
    })
    expect(planTableDrop(m, 5, 2)).toEqual({
      kind: "blocked",
      message: "B5 đang giữ từ Bàn chờ. Đổi bàn trong chi tiết bàn.",
    })
  })

  it("thả lại chính bàn đang kéo: bỏ qua", () => {
    expect(planTableDrop(model(), 4, 4)).toEqual({ kind: "none" })
    expect(planTableDrop(model(), 5, 5)).toEqual({ kind: "none" })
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

describe("13/12/2026 — kéo bàn trống sang bàn trống để ghép", () => {
  it("bàn lẻ thả lên một bàn của nhóm trống: ghép bàn lẻ với cả nhóm", () => {
    expect(planTableDrop(model(), 5, 19)).toEqual({ kind: "merge", tableIds: [5, 19, 20] })
  })

  it("bàn nguồn thuộc nhóm trống: ghép cả nhóm với bàn đích, sắp theo id", () => {
    expect(planTableDrop(model(), 20, 5)).toEqual({ kind: "merge", tableIds: [5, 19, 20] })
  })

  it("bàn trống thả lên bàn đã đặt hoặc đang có khách: ghép thêm bàn đó cho khách", () => {
    expect(planTableDrop(model(), 5, 4)).toMatchObject({ kind: "combine", claim: { reservationId: 1 }, addTableIds: [5] })
    expect(planTableDrop(model(), 5, 2)).toMatchObject({ kind: "combine", claim: { visitId: 9 }, addTableIds: [5] })
  })

  it("cụm trống thả lên bàn có khách: ghép cả cụm; cụm có bàn bận thì báo", () => {
    expect(planTableDrop(model(), 19, 2)).toMatchObject({ kind: "combine", addTableIds: [19, 20] })
    expect(planTableDrop(model({ busyMember: true }), 19, 2)).toEqual({ kind: "blocked", message: "Bar 19 không trống." })
  })

  it("bàn giữ từ Bàn chờ: không ghép bằng kéo thả", () => {
    const m = model()
    m.states.set(4, { tableId: 4, claim: claim({ kind: "waitlist_hold", waitlistEntryId: 7, tableIds: [4] }) } as never)
    expect(planTableDrop(m, 5, 4)).toMatchObject({ kind: "blocked" })
  })

  it("nhóm đích có bàn bận: không ghép", () => {
    expect(planTableDrop(model({ busyMember: true }), 5, 19)).toEqual({
      kind: "blocked",
      message: "Bar 19 không trống.",
    })
  })

  it("canDragTable: bàn trống, bàn có khách/booking, bàn không dùng được", () => {
    const m = model()
    expect(canDragTable(m, 5)).toBe("free")
    expect(canDragTable(m, 4)).toBe("claim")
    expect(canDragTable(m, 2)).toBe("claim")
    expect(canDragTable(m, 99)).toBeNull()
  })
})

describe("13/12/2026 — soát lại: bàn đang chờ check-in", () => {
  it("thả lên bàn đang chờ gửi check-in (hoặc nhóm của nó) bị chặn", () => {
    expect(dropTargetPending(model(), 6, [6])).toBe(true)
    expect(dropTargetPending(model(), 19, [20])).toBe(true)
    expect(dropTargetPending(model(), 5, [6])).toBe(false)
  })
})

describe("13/12/2026 — kéo bàn của cụm trống ra chỗ trống để tách khỏi cụm", () => {
  const withVersion = () => {
    const m = model()
    ;(m.floor as { groups: unknown[] }).groups = [
      { id: 1, symbolNo: 1, version: 4, displayCode: "G01", tableIds: [19, 20] },
    ]
    return m
  }

  it("bàn của cụm trống có phiên bản: tách đúng bàn đó", () => {
    expect(planDropOutside(withVersion(), 20)).toEqual({
      kind: "split",
      groupId: 1,
      version: 4,
      tableId: 20,
      tableIds: [19, 20],
    })
  })

  it("bàn lẻ, booking, cụm chưa có phiên bản hay cụm có khách: không làm gì", () => {
    expect(planDropOutside(withVersion(), 5)).toEqual({ kind: "none" })
    expect(planDropOutside(withVersion(), 4)).toEqual({ kind: "none" })
    const unversioned = model()
    unversioned.floor!.groups = [{ id: 1, symbolNo: 1, tableIds: [19, 20] }]
    expect(planDropOutside(unversioned, 20)).toEqual({ kind: "none" })
    const busy = model({ busyMember: true })
    ;(busy.floor as { groups: unknown[] }).groups = [{ id: 1, symbolNo: 1, version: 4, tableIds: [19, 20] }]
    expect(planDropOutside(busy, 19)).toEqual({ kind: "none" })
  })

})

describe("13/12/2026 — dữ liệu đổi giữa lúc nhấn giữ và lúc thả", () => {
  it("bàn nguồn được chốt theo người đang ngồi/booking và phiên bản lúc bắt đầu kéo", () => {
    expect(dragSourceKey(model(), 4)).toBe("reservation:1@1")
    expect(dragSourceKey(model(), 2)).toBe("visit:9@1")
    expect(dragSourceKey(model(), 5)).toBe("free")
    expect(dragSourceKey(model(), 99)).toBeNull()
  })

  it("booking vừa chuyển đi (bàn nguồn thành trống) hoặc vừa đổi phiên bản: khoá khác, lượt kéo bị huỷ", () => {
    const before = dragSourceKey(model(), 4)
    const moved = model()
    moved.states.set(4, { tableId: 4, claim: null } as never)
    moved.freeIds.add(4)
    expect(dragSourceKey(moved, 4)).not.toBe(before)
    const bumped = model()
    bumped.states.set(4, { tableId: 4, claim: claim({ reservationId: 1, tableIds: [4], version: 2 }) } as never)
    expect(dragSourceKey(bumped, 4)).not.toBe(before)
  })
})

/**
 * 14/12/2026 — Lễ tân muốn kéo thả cả bàn giữ từ Bàn chờ. Chỗ giữ này là một booking (xếp khách chờ chưa
 * đến): đổi bàn/ghép/đổi chỗ đi qua booking, với phiên bản BOOKING (`reservationVersion`), không phải
 * phiên bản mục chờ (`version`).
 */
describe("14/12/2026 — kéo thả bàn giữ từ Bàn chờ", () => {
  const held = () => {
    const m = model()
    m.states.set(5, {
      tableId: 5,
      claim: claim({ kind: "waitlist_hold", waitlistEntryId: 3, reservationId: 8, reservationVersion: 7, version: 2, tableIds: [5] }),
    } as never)
    m.freeIds.delete(5)
    return m
  }

  it("bên đổi chỗ là booking, với phiên bản booking", () => {
    expect(swapSide(held().states.get(5)!.claim!)).toEqual({ kind: "RESERVATION", id: 8, version: 7 })
    expect(bookingVersion(held().states.get(5)!.claim!)).toBe(7)
    expect(bookingVersion(model().states.get(6)!.claim!)).toBe(3)
  })

  it("kéo bàn giữ sang bàn trống: đổi bàn", () => {
    const m = held()
    m.states.set(6, { tableId: 6, claim: null } as never)
    m.freeIds.add(6)
    expect(planTableDrop(m, 5, 6)).toMatchObject({ kind: "move", target: [6], claim: { reservationId: 8 } })
  })

  it("kéo bàn trống lên bàn giữ: thêm bàn cho khách chờ", () => {
    const m = held()
    m.states.set(6, { tableId: 6, claim: null } as never)
    m.freeIds.add(6)
    expect(planTableDrop(m, 6, 5)).toMatchObject({ kind: "combine", addTableIds: [6], claim: { reservationId: 8 } })
  })

  it("đổi chỗ với khách đang ngồi và với booking khác", () => {
    expect(planTableDrop(held(), 2, 5)).toMatchObject({ kind: "swapSeated", partner: { reservationId: 8 } })
    expect(planTableDrop(held(), 5, 2)).toMatchObject({ kind: "swapSeated", claim: { reservationId: 8 } })
    expect(planTableDrop(held(), 5, 6)).toMatchObject({ kind: "swap", partner: { reservationId: 2 } })
  })

  it("thiếu phiên bản booking: chặn thay vì gửi nhầm phiên bản mục chờ", () => {
    const m = held()
    m.states.set(5, {
      tableId: 5,
      claim: claim({ kind: "waitlist_hold", waitlistEntryId: 3, reservationId: 8, version: 2, tableIds: [5] }),
    } as never)
    expect(planTableDrop(m, 2, 5)).toMatchObject({ kind: "blocked" })
    expect(planTableDrop(m, 5, 6)).toMatchObject({ kind: "blocked" })
  })
})

/**
 * 21/12/2026 — sơ đồ Phục vụ: bàn đã đặt hiện như bàn trống, kèm `nextBookingAt` (chỉ giờ, không khách).
 * A2 khách ngồi, A4 trống có lịch 21:30, B5 và B6 trống, cụm trống Bar 19 + Bar 20 với Bar 20 đặt 21:30.
 */
function waiterModel(booked: Record<number, Date> = { 4: fromVenueLocal("2026-12-21", "21:30"), 20: fromVenueLocal("2026-12-21", "21:30") }) {
  const seated = claim({ kind: "visit", visitId: 9, tableIds: [2] })
  const ids = [2, 4, 5, 6, 19, 20]
  return {
    states: new Map(
      ids.map((id) => [id, { tableId: id, claim: id === 2 ? seated : null, nextBookingAt: booked[id] ?? null }]),
    ),
    freeIds: new Set(ids.filter((id) => id !== 2)),
    label: (id: number) => ({ 2: "A2", 4: "A4", 5: "B5", 6: "B6", 19: "Bar 19", 20: "Bar 20" })[id] ?? String(id),
    floor: { groups: [{ id: 1, symbolNo: 1, version: 1, tableIds: [19, 20] }] },
  } as unknown as FloorModel
}

describe("21/12/2026 — luật giờ đặt trên sơ đồ Phục vụ", () => {
  const blocked = (code: string) => ({ kind: "blocked", message: `${code} có lịch đặt 21:30. Nhờ Lễ tân đổi.` })

  it("khách ngồi chuyển hoặc ghép vào bàn có lịch đặt: vẫn được", () => {
    const m = waiterModel()
    expect(planTableDrop(m, 2, 4)).toMatchObject({ kind: "move", target: [4] })
    expect(planTableDrop(m, 4, 2)).toMatchObject({ kind: "combine", addTableIds: [4] })
  })

  it("sắp xếp bàn trống có bàn đã đặt ở bên nào cũng bị chặn", () => {
    const m = waiterModel()
    expect(planTableDrop(m, 4, 5)).toEqual(blocked("A4"))
    expect(planTableDrop(m, 5, 4).kind).toBe("blocked")
    expect(planTableDrop(m, 5, 6).kind).toBe("merge")
  })

  it("cụm trống có bàn đã đặt: ghép cụm đó với bàn khác bị chặn, nêu đúng bàn đặt", () => {
    expect(planTableDrop(waiterModel(), 5, 19)).toEqual(blocked("Bar 20"))
  })

  it("nhiều bàn đã đặt: giờ sớm nhất thắng, so theo thời điểm, và nêu bàn đó", () => {
    const m = waiterModel({ 4: fromVenueLocal("2026-12-22", "00:30"), 5: fromVenueLocal("2026-12-21", "23:30") })
    expect(planTableDrop(m, 4, 5)).toEqual({ kind: "blocked", message: "B5 có lịch đặt 23:30. Nhờ Lễ tân đổi." })
  })

  it("kéo bàn trong cụm trống có bàn đã đặt ra chỗ trống: không tách, và không coi là sửa được", () => {
    const m = waiterModel()
    expect(planDropOutside(m, 19)).toEqual({ kind: "none" })
    expect(editableLayoutGroup(m, 19)).toBeUndefined()
  })

  it("cụm trống không có lịch đặt vẫn sửa được như cũ", () => {
    const m = waiterModel({})
    expect(editableLayoutGroup(m, 19)).toMatchObject({ id: 1 })
    expect(planDropOutside(m, 19)).toMatchObject({ kind: "split", tableId: 19 })
  })

  it("lượt kéo 5 → 6: sơ đồ cũ cho ghép, sơ đồ mới có lịch đặt trên B5 thì chặn lúc thả", () => {
    const perms = { canMoveVisit: true, canAssign: true, canCombine: true, canGroup: true }
    expect(resolveTableDrop(waiterModel({}), 5, 6, [], perms).kind).toBe("merge")
    const fresh = waiterModel({ 5: fromVenueLocal("2026-12-21", "21:30") })
    expect(resolveTableDrop(fresh, 5, 6, [], perms)).toEqual(blocked("B5"))
  })
})
