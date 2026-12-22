import { describe, expect, test } from "vitest"
import { getVenueLayout } from "@/domain/venue-layout"
import { VENUE_META, buildVenueData } from "./venue-data"
import venue11 from "../../../../api/database/venues/venue-11.json"
import venue12 from "../../../../api/database/venues/venue-12.json"

describe("dữ liệu bàn cho DB khớp sơ đồ web", () => {
  test("MID9: file api/database/venues/venue-11.json đúng như sinh từ layout", () => {
    expect(buildVenueData(getVenueLayout(11), VENUE_META[11]!)).toEqual(venue11)
  })

  test("Blank: file api/database/venues/venue-12.json đúng như sinh từ layout", () => {
    expect(buildVenueData(getVenueLayout(12), VENUE_META[12]!)).toEqual(venue12)
  })

  test("toạ độ và kích thước là số nguyên: cột pos_x/pos_y/width/height trong DB là SMALLINT", () => {
    for (const id of [11, 12]) {
      for (const t of buildVenueData(getVenueLayout(id), VENUE_META[id]!).tables) {
        for (const n of [t.posX, t.posY, t.width, t.height]) expect(Number.isInteger(n), `${t.code} ${n}`).toBe(true)
      }
    }
  })

  test("MID9: ghế bar BAR01..BAR09 sức chứa 1, B10 là bàn lớn 10 người", () => {
    const data = buildVenueData(getVenueLayout(11), VENUE_META[11]!)
    const seats = data.tables.filter((t) => t.kind === "BAR_SEAT")
    expect(seats.map((s) => s.code)).toEqual(
      ["BAR01", "BAR02", "BAR03", "BAR04", "BAR05", "BAR06", "BAR07", "BAR08", "BAR09"],
    )
    expect(seats.every((s) => s.capacity === 1 && s.zone === "BAR")).toBe(true)
    expect(data.tables.find((t) => t.code === "B10")).toMatchObject({ kind: "TABLE", zone: "BAR", capacity: 10 })
    expect(data.organization).toEqual({ id: 11, code: "MID9", name: "MID9" })
    expect(data.exportZoneOrder).toEqual(["V", "D", "BAR", "E", "G"])
  })

  test("MID9 khai bàn nổi bật B10; Blank không có khoá này", () => {
    const mid9 = buildVenueData(getVenueLayout(11), VENUE_META[11]!)
    const blank = buildVenueData(getVenueLayout(12), VENUE_META[12]!)
    expect(mid9.highlightTables).toEqual(["B10"])
    expect(blank).not.toHaveProperty("highlightTables")
    expect(mid9.tables.map((t) => t.code)).toContain("B10")
  })

  test("khung giờ đặt bàn và giờ mở ca theo biên bản họp anh Bằng", () => {
    const mid9 = buildVenueData(getVenueLayout(11), VENUE_META[11]!)
    const blank = buildVenueData(getVenueLayout(12), VENUE_META[12]!)
    expect([mid9.bookingWindow, mid9.businessDayStartLocal]).toEqual([{ start: "19:30", end: "23:30" }, "19:30"])
    expect([blank.bookingWindow, blank.businessDayStartLocal]).toEqual([{ start: "17:00", end: "23:30" }, "17:00"])
    expect([mid9.guestCountSplit, blank.guestCountSplit]).toEqual(["22:30", "21:30"])
  })

  test("Blank: tên hiển thị Bàn Đứng và Bàn VIP", () => {
    const data = buildVenueData(getVenueLayout(12), VENUE_META[12]!)
    expect(data.tables.find((t) => t.code === "DUNG2")?.displayName).toBe("Bàn Đứng 2")
    expect(data.tables.find((t) => t.code === "VIP")?.displayName).toBe("Bàn VIP")
    expect(data.venue).toEqual({ id: 12, code: "BLANK", name: "Blank" })
  })
})
