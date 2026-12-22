import { describe, expect, test } from "vitest"
import { formatDailyBookingText, type DailyBookingTextInput, type ExportLayoutTable } from "./booking-export"

const bar = (code: string, groupId: number | null = null): ExportLayoutTable => ({
  code,
  zoneCode: "BAR",
  zoneName: "Quầy Bar",
  barSeat: null,
  groupId,
})
const seat = (no: number, groupId: number | null = null): ExportLayoutTable => ({
  code: `BAR${String(no).padStart(2, "0")}`,
  zoneCode: "BAR",
  zoneName: "Quầy Bar",
  barSeat: no,
  groupId,
})

function input(layout: ExportLayoutTable[], options: Partial<DailyBookingTextInput> = {}): DailyBookingTextInput {
  return {
    businessDate: "2026-10-31",
    layout,
    walkIns: [],
    bookings: [],
    waitlistCount: 0,
    guestCount: { arrivedBefore: 0, arrivedAfter: 0, arrivedTotal: 0, bookedTables: 0, bookedGuests: 0, returningGuests: 0, newGuests: 0 },
    liveCounts: { walkInTables: 0, bookedTables: 0, inUseTables: 0 },
    ...options,
  }
}

describe("text Zalo của mock: bàn to nổi bật (giống API)", () => {
  test("bàn trống: nhãn B10 thành 🍾 B10 (BÀN TO)", () => {
    const text = formatDailyBookingText(input([bar("B10"), seat(1)], { highlightTables: ["B10"] }))
    expect(text).toContain("-🍾 B10 (BÀN TO):")
    expect(text).toContain("-1:")
  })

  test("ghép với ghế 9: chỉ đơn vị B10 mang nhãn nổi bật, thứ tự ghép như cũ", () => {
    const text = formatDailyBookingText(input([bar("B10", 5), seat(9, 5)], { highlightTables: ["B10"] }))
    expect(text).toContain("-9+🍾 B10 (BÀN TO):")
  })

  test("không có danh sách: text không đổi", () => {
    const layout = [bar("B10"), seat(9)]
    const plain = formatDailyBookingText(input(layout))
    expect(plain).toContain("-B10:")
    expect(plain).not.toContain("🍾")
    expect(formatDailyBookingText(input(layout, { highlightTables: [] }))).toBe(plain)
  })
})
