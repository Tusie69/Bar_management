import { describe, expect, it } from "vitest"
import type { ReservationView } from "./models"
import { isUpcoming } from "./upcoming"
import { splitShift } from "@/features/mobile/model"

const now = new Date("2026-12-26T14:30:00Z")
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000)
const booking = (patch: Partial<ReservationView>) =>
  ({ id: 1, status: "BOOKED", warning: null, tableIds: [1], expectedAt: at(30), ...patch }) as ReservationView

describe("P2-08: một định nghĩa Sắp đến cho mọi màn", () => {
  it("tính cả booking chưa có bàn", () => {
    expect(isUpcoming(booking({ tableIds: [] }))).toBe(true)
  })

  it("không tính khách đã tới, đã huỷ hay đang bị cảnh báo trễ", () => {
    expect(isUpcoming(booking({ status: "CHECKED_IN" }))).toBe(false)
    expect(isUpcoming(booking({ status: "CANCELLED" }))).toBe(false)
    expect(isUpcoming(booking({ warning: "late" }))).toBe(false)
    expect(isUpcoming(booking({ warning: "noshow" }))).toBe(false)
  })

  it("trong 60 phút: vẫn tính khách quá giờ vài phút chưa tới mốc trễ", () => {
    const soon = { now, minutes: 60 }
    expect(isUpcoming(booking({ expectedAt: at(60) }), soon)).toBe(true)
    expect(isUpcoming(booking({ expectedAt: at(61) }), soon)).toBe(false)
    expect(isUpcoming(booking({ expectedAt: at(-3) }), soon)).toBe(true)
  })

  it("Tiếp đón đếm đủ, còn danh sách thẻ không lặp booking đã nằm ở Cần xử lý", () => {
    const split = splitShift([
      booking({ id: 1 }),
      booking({ id: 2, tableIds: [] }),
      booking({ id: 3, warning: "late" }),
    ])
    expect(split.upcoming.map((r) => r.id)).toEqual([1, 2])
    expect(split.upcomingWithTable.map((r) => r.id)).toEqual([1])
    expect(split.attention.map((r) => r.id)).toEqual([3, 2])
  })
})
