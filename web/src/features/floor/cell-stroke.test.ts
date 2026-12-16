import { describe, expect, it } from "vitest"
import { cellStrokeWidth } from "./floor-visual-rules"

/**
 * 16/12/2026: ô bàn to của MID9 / Blank (`LARGE_CELLS`) viền 2–3 trông nặng và rối mắt; sơ đồ
 * cơ sở 1 ô nhỏ giữ viền cũ.
 */
describe("độ dày viền ô bàn", () => {
  it("sơ đồ ô nhỏ (cơ sở 1) giữ viền 2, bàn ghép 3", () => {
    expect(cellStrokeWidth(false, false)).toBe(2)
    expect(cellStrokeWidth(true, false)).toBe(3)
  })

  it("sơ đồ ô lớn (MID9, Blank) viền mảnh hơn, bàn ghép vẫn dày hơn bàn đơn", () => {
    expect(cellStrokeWidth(false, true)).toBe(1.25)
    expect(cellStrokeWidth(true, true)).toBe(2)
  })
})
