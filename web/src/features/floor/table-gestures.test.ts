import { describe, expect, it } from "vitest"
import type { ClaimView } from "@/domain/models"
import { DOUBLE_TAP_MS, isDoubleTap, planDoubleTap, resolveTableTap } from "./table-gestures"
import type { FloorModel } from "./use-floor-model"

const claim = (over: Partial<ClaimView>): ClaimView =>
  ({
    kind: "reservation",
    visitId: null,
    reservationId: null,
    waitlistEntryId: null,
    tableIds: [],
    partySize: 2,
    version: 1,
    displayName: "Nam",
    ...over,
  }) as ClaimView

const NOW = new Date("2026-12-13T20:00:00+07:00")
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000)

/** B4 booking hôm nay, B6 booking giữ từ Bàn chờ, A2 khách đến từ booking (check-in 10 phút trước), A3 walk-in, B5 trống. */
function model(businessDate = "2026-12-13", seatedAt = minutesAgo(10)) {
  const claims = new Map<number, ClaimView>([
    [4, claim({ reservationId: 1, tableIds: [4] })],
    [6, claim({ reservationId: 2, waitlistEntryId: 7, tableIds: [6] })],
    [2, claim({ kind: "visit", visitId: 9, origin: "RESERVATION", startsAt: seatedAt, tableIds: [2] })],
    [3, claim({ kind: "visit", visitId: 10, origin: "WALK_IN", startsAt: seatedAt, tableIds: [3] })],
  ])
  const ids = [2, 3, 4, 5, 6]
  return {
    states: new Map(ids.map((id) => [id, { tableId: id, claim: claims.get(id) ?? null }])),
    freeIds: new Set(ids.filter((id) => !claims.has(id))),
    floor: { businessDate, groups: [] },
  } as unknown as FloorModel
}

const TODAY = "2026-12-13" as never
const none = new Set<number>()

describe("13/12/2026 — chạm đúp trên sơ đồ", () => {
  it("hai lần chạm cùng bàn trong 250 ms là chạm đúp", () => {
    expect(DOUBLE_TAP_MS).toBe(250)
    expect(isDoubleTap(null, 3, 1000)).toBe(false)
    expect(isDoubleTap({ id: 3, at: 1000 }, 3, 1250)).toBe(true)
    expect(isDoubleTap({ id: 3, at: 1000 }, 3, 1251)).toBe(false)
    expect(isDoubleTap({ id: 3, at: 1000 }, 4, 1100)).toBe(false)
  })

  it("bàn trống: bật chế độ Ghép", () => {
    expect(planDoubleTap(model(), 5, TODAY, none, NOW)).toEqual({ kind: "merge", tableId: 5 })
  })

  it("booking hôm nay: check-in", () => {
    expect(planDoubleTap(model(), 4, TODAY, none, NOW)).toMatchObject({ kind: "checkin", claim: { reservationId: 1 } })
  })

  it("15/12/2026: booking đang chờ gửi check-in — chạm đúp lần nữa là hủy check-in", () => {
    expect(planDoubleTap(model(), 4, TODAY, new Set([4]), NOW)).toMatchObject({
      kind: "cancelPending",
      claim: { reservationId: 1 },
    })
  })

  it("booking ngày khác: báo chỉ check-in được hôm nay", () => {
    expect(planDoubleTap(model("2026-12-14"), 4, TODAY, none, NOW)).toEqual({
      kind: "blocked",
      message: "Chỉ check-in được đặt bàn của hôm nay.",
    })
  })

  it("booking giữ từ Bàn chờ, khách walk-in: không làm gì", () => {
    expect(planDoubleTap(model(), 6, TODAY, none, NOW)).toEqual({ kind: "none" })
    expect(planDoubleTap(model(), 3, TODAY, none, NOW)).toEqual({ kind: "none" })
  })
})

describe("14/12/2026 — chạm đúp bàn đang có khách: hủy check-in", () => {
  it("khách đến từ booking, hôm nay, chưa quá 15 phút: hủy check-in", () => {
    expect(planDoubleTap(model(), 2, TODAY, none, NOW)).toMatchObject({ kind: "undoCheckin", claim: { visitId: 9 } })
    expect(planDoubleTap(model(undefined, minutesAgo(15)), 2, TODAY, none, NOW).kind).toBe("undoCheckin")
  })

  it("quá 15 phút: báo không hủy được", () => {
    expect(planDoubleTap(model(undefined, new Date(minutesAgo(15).getTime() - 1000)), 2, TODAY, none, NOW)).toEqual({
      kind: "blocked",
      message: "Đã check-in quá 15 phút, không hủy được.",
    })
  })

  it("ngày khác: báo chỉ hủy được hôm nay", () => {
    expect(planDoubleTap(model("2026-12-14"), 2, TODAY, none, NOW)).toEqual({
      kind: "blocked",
      message: "Chỉ hủy check-in được đặt bàn của hôm nay.",
    })
  })
})

describe("13/12/2026 — canvas phân biệt chạm thường và chạm đúp", () => {
  it("chạm đầu là chạm thường; chạm lại cùng bàn trong 250 ms là chạm đúp và xoá mốc", () => {
    const first = resolveTableTap(null, 3, 1000, true)
    expect(first).toEqual({ action: "click", last: { id: 3, at: 1000 } })
    expect(resolveTableTap(first.last, 3, 1200, true)).toEqual({ action: "double", last: null })
  })

  it("quá 250 ms hoặc khác bàn: chạm thường", () => {
    expect(resolveTableTap({ id: 3, at: 1000 }, 3, 1400, true).action).toBe("click")
    expect(resolveTableTap({ id: 3, at: 1000 }, 4, 1100, true)).toEqual({ action: "click", last: { id: 4, at: 1100 } })
  })

  it("màn không nhận chạm đúp: luôn là chạm thường", () => {
    expect(resolveTableTap({ id: 3, at: 1000 }, 3, 1100, false).action).toBe("click")
  })
})
