import { describe, expect, test } from "vitest"
import { placeTrash, TRASH_MARGIN, TRASH_SIZE } from "./trash-placement"

const area = { w: 375, h: 700 }
const bottomY = area.h - TRASH_MARGIN - TRASH_SIZE

describe("17/12/2026 — thùng rác khi kéo bàn nằm ở chỗ trống", () => {
  test("không vướng gì: góc dưới trái", () => {
    expect(placeTrash(area, [])).toEqual({ x: TRASH_MARGIN, y: bottomY, w: TRASH_SIZE, h: TRASH_SIZE })
  })

  test("góc dưới trái có nút hoàn tác: sang góc dưới phải", () => {
    const undo = { x: 0, y: 620, w: 120, h: 80 }
    expect(placeTrash(area, [undo])).toMatchObject({ x: area.w - TRASH_MARGIN - TRASH_SIZE, y: bottomY })
  })

  test("cả mép dưới kín: nhích lên trong dải dưới trước khi lên trên", () => {
    const row = { x: 0, y: 650, w: 375, h: 50 }
    const placed = placeTrash(area, [row])
    expect(placed.y + placed.h).toBeLessThanOrEqual(650 - TRASH_MARGIN)
    expect(placed.y).toBeGreaterThan(area.h / 2)
  })

  test("dải dưới không còn chỗ: lên trên", () => {
    const bottom = { x: 0, y: 400, w: 375, h: 300 }
    const placed = placeTrash(area, [bottom])
    expect(placed.y).toBe(TRASH_MARGIN)
  })

  test("đủ to cho ngón tay và nằm trọn trong khung", () => {
    const placed = placeTrash({ w: 320, h: 480 }, [{ x: 0, y: 0, w: 320, h: 480 }])
    expect(placed.w).toBeGreaterThanOrEqual(56)
    expect(placed.x).toBeGreaterThanOrEqual(0)
    expect(placed.x + placed.w).toBeLessThanOrEqual(320)
    // Kín hết: vẫn hiện, ở trên.
    expect(placed.y).toBe(TRASH_MARGIN)
  })

  test("không đè bàn hay khung nào", () => {
    const tables = [
      { x: 10, y: 600, w: 80, h: 60 },
      { x: 290, y: 600, w: 80, h: 60 },
      { x: 120, y: 610, w: 100, h: 90 },
    ]
    const placed = placeTrash(area, tables)
    for (const t of tables) {
      const apart =
        placed.x >= t.x + t.w || placed.x + placed.w <= t.x || placed.y >= t.y + t.h || placed.y + placed.h <= t.y
      expect(apart).toBe(true)
    }
  })
})
