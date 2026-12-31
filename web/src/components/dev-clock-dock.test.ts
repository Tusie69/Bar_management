import { describe, expect, it } from "vitest"
import { DEFAULT_DOCK, moveDock, parseDock, snapDock } from "./dev-clock-dock"

const free = { width: 300, height: 800 }

describe("chỗ đậu của Đồng hồ Dev", () => {
  it("thả tay thì dính mép gần nhất theo px, giữ nguyên trục còn lại", () => {
    expect(snapDock({ x: 0.2, y: 0.5 }, free)).toEqual({ x: 0, y: 0.5 })
    expect(snapDock({ x: 0.8, y: 0.4 }, free)).toEqual({ x: 1, y: 0.4 })
    // Cách mép trên 40px, cách mép trái 90px: tỉ lệ và px cùng chọn mép trên.
    expect(snapDock({ x: 0.3, y: 0.05 }, free)).toEqual({ x: 0.3, y: 0 })
    // Tỉ lệ dưới (0,15) nhỏ hơn tỉ lệ phải (0,2) nhưng px thì mép phải gần hơn (60 so với 120).
    expect(snapDock({ x: 0.8, y: 0.85 }, free)).toEqual({ x: 1, y: 0.85 })
  })

  it("kéo theo ngón tay và không ra khỏi màn hình", () => {
    expect(moveDock({ x: 0, y: 1 }, 150, -400, free)).toEqual({ x: 0.5, y: 0.5 })
    expect(moveDock({ x: 0, y: 1 }, -50, 900, free)).toEqual({ x: 0, y: 1 })
    expect(moveDock({ x: 0, y: 1 }, 50, -50, { width: 0, height: 0 })).toEqual({ x: 0, y: 1 })
  })

  it("chỗ đã lưu bị hỏng thì về góc mặc định", () => {
    expect(parseDock('{"x":1,"y":0.25}')).toEqual({ x: 1, y: 0.25 })
    for (const raw of [null, "", "abc", "{}", '{"x":5,"y":0}', '{"x":"1","y":0}']) {
      expect(parseDock(raw)).toEqual(DEFAULT_DOCK)
    }
  })
})
