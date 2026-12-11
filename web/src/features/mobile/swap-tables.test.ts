import { describe, expect, it } from "vitest"
import type { ReservationView } from "@/domain/models"
import { resolveSwap, swapCandidates } from "./swap-tables"

const booking = (over: Partial<ReservationView>): ReservationView =>
  ({
    id: 1,
    version: 1,
    status: "BOOKED",
    businessDate: "2026-12-11",
    displayName: "Khách",
    tableIds: [],
    ...over,
  }) as ReservationView

describe("Rule 11/12/2026: hai bàn đã đặt đổi chỗ cho nhau", () => {
  const me = booking({ id: 1, tableIds: [10] })
  const all = [
    me,
    booking({ id: 2, displayName: "Diễm", tableIds: [21, 22] }),
    booking({ id: 3, displayName: "Nam", tableIds: [30] }),
    booking({ id: 4, tableIds: [40], status: "CHECKED_IN" }),
    booking({ id: 5, tableIds: [50], businessDate: "2026-12-12" }),
    booking({ id: 6, tableIds: [] }),
    booking({ id: 7, tableIds: [10, 70] }),
  ]

  it("chỉ booking Đã đặt, cùng ngày, đang giữ bàn, không chung bàn mới đổi chỗ được", () => {
    expect(swapCandidates(me, all).map((c) => c.id)).toEqual([2, 3])
    expect(swapCandidates(me, all, (o) => o.id !== 3).map((c) => c.id)).toEqual([2])
  })

  it("booking chưa có bàn hoặc không còn Đã đặt thì không đổi chỗ", () => {
    expect(swapCandidates(booking({ id: 9, tableIds: [] }), all)).toEqual([])
    expect(swapCandidates(booking({ id: 9, tableIds: [99], status: "CHECKED_IN" }), all)).toEqual([])
  })

  it("chọn đúng và đủ bàn của một booking khác là đổi chỗ", () => {
    const candidates = swapCandidates(me, all)
    expect(resolveSwap([30], candidates)).toMatchObject({ kind: "swap", partner: { id: 3 } })
    expect(resolveSwap([22, 21], candidates)).toMatchObject({ kind: "swap", partner: { id: 2 } })
  })

  it("bàn trống thì là đổi bàn thường", () => {
    expect(resolveSwap([11, 12], swapCandidates(me, all))).toEqual({ kind: "none" })
  })

  it("chọn thiếu, chọn thêm bàn khác, hoặc chạm hai booking thì báo lỗi", () => {
    const candidates = swapCandidates(me, all)
    expect(resolveSwap([21], candidates).kind).toBe("invalid")
    expect(resolveSwap([30, 11], candidates).kind).toBe("invalid")
    expect(resolveSwap([30, 21, 22], candidates)).toEqual({
      kind: "invalid",
      message: "Mỗi lần chỉ đổi chỗ với một đặt bàn.",
    })
  })
})
