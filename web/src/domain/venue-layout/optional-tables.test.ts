import { describe, expect, test } from "vitest"
import { BAR_SEAT_SIZE, getVenueLayout, stretchPlanY } from "@/domain/venue-layout"

interface Box {
  id: string
  left: number
  top: number
  right: number
  bottom: number
}

const layout = getVenueLayout(1)
const at = (code: string) => layout.tables.find((t) => t.code === code)!

/** Hệ số giãn dọc: 1 = bản vẽ gốc, 1.25 hơn mức giãn của điện thoại cao. */
function boxesAt(stretch: number): Box[] {
  const box = (id: string, x: number, y: number, w: number, h: number) => {
    const cy = stretchPlanY(y, stretch)
    const ch = h * stretch
    return { id, left: x - w / 2, top: cy - ch / 2, right: x + w / 2, bottom: cy + ch / 2 }
  }
  return [
    ...layout.tables.map((t) => box(t.code, t.x, t.y, t.w, t.h)),
    ...layout.barSeats.map((s) => box(`BAR${s.no}`, s.x, s.y, BAR_SEAT_SIZE, BAR_SEAT_SIZE)),
  ]
}

const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe("29/12/2026: bàn C3 và A7 của 21GAM", () => {
  test("chỉ hai bàn này là tuỳ chọn; quán khác không có", () => {
    expect(layout.tables.filter((t) => t.optional).map((t) => t.code)).toEqual(["A7", "C3"])
    for (const id of [11, 12]) expect(getVenueLayout(id).tables.filter((t) => t.optional)).toEqual([])
  })

  test("C3 dưới C2, ngang hàng C5; A7 ngay trên A6; mỗi bàn 4 chỗ", () => {
    expect(at("C3")).toMatchObject({ zone: "C", x: at("C2").x, y: at("C5").y, capacity: 4, isSpare: false })
    expect(at("A7")).toMatchObject({ zone: "A", x: at("A6").x, y: 319, capacity: 4, isSpare: false })
  })

  test.each([1, 1.1, 1.25])("giãn dọc %f: C3, A7 không đè bàn hay ghế nào", (stretch) => {
    const boxes = boxesAt(stretch)
    for (const code of ["C3", "A7"]) {
      const own = boxes.find((b) => b.id === code)!
      expect(boxes.filter((b) => b !== own && overlap(own, b)).map((b) => b.id)).toEqual([])
    }
  })

  test.each([1, 1.1, 1.25])(
    "giãn dọc %f: nút Bàn chờ, tính cả vùng chạm, không đè bàn nào và nằm trong tường",
    (stretch) => {
      const m = layout.waitlistMarker
      const y = stretchPlanY(m.y, stretch)
      const touch = {
        id: "waitlist",
        left: m.x - m.width / 2,
        top: y - m.touchHeight / 2,
        right: m.x + m.width / 2,
        bottom: y + m.touchHeight / 2,
      }
      expect(
        boxesAt(stretch)
          .filter((b) => overlap(touch, b))
          .map((b) => b.id),
      ).toEqual([])
      const wall = layout.wallBounds
      expect(touch.left).toBeGreaterThanOrEqual(wall.x)
      expect(touch.right).toBeLessThanOrEqual(wall.x + wall.w)
      expect(touch.top).toBeGreaterThanOrEqual(wall.y)
      expect(m.touchHeight).toBeGreaterThanOrEqual(44)
    },
  )
})
