import { describe, expect, it } from "vitest"
import { DRAG_TARGET_GRACE_MS, nextOverId, placeDragLabel, releaseTarget } from "./drag-overlay"

const box = { w: 400, h: 800 }
const label = { w: 200, h: 30 }

describe("14/12/2026 — nhãn kéo luôn nằm trong màn và không bị ngón tay che", () => {
  it("giữa màn: nhãn ở trên ngón tay, căn giữa theo x", () => {
    expect(placeDragLabel({ x: 200, y: 400 }, label, box)).toEqual({ left: 100, top: 352, below: false })
  })

  it("sát mép trái/phải: đẩy vào trong, cách mép 8", () => {
    expect(placeDragLabel({ x: 10, y: 400 }, label, box).left).toBe(8)
    expect(placeDragLabel({ x: 395, y: 400 }, label, box).left).toBe(192)
  })

  it("sát mép trên: chuyển xuống dưới ngón tay", () => {
    expect(placeDragLabel({ x: 200, y: 40 }, label, box)).toEqual({ left: 100, top: 58, below: true })
  })

  it("khung hẹp hơn nhãn: bám mép trái", () => {
    expect(placeDragLabel({ x: 50, y: 400 }, { w: 300, h: 30 }, { w: 200, h: 800 }).left).toBe(8)
  })
})

describe("14/12/2026 — lướt qua khe giữa hai bàn không làm nhãn giật", () => {
  it("rời bàn: giữ bàn cũ trong 100 ms rồi mới về chưa chọn", () => {
    expect(DRAG_TARGET_GRACE_MS).toBe(100)
    const on = nextOverId({ id: null, leftAt: null }, 5, 1000)
    expect(on).toEqual({ id: 5, leftAt: null })
    const gap = nextOverId(on, null, 1010)
    expect(gap).toEqual({ id: 5, leftAt: 1010 })
    expect(nextOverId(gap, null, 1109)).toEqual({ id: 5, leftAt: 1010 })
    expect(nextOverId(gap, null, 1110)).toEqual({ id: null, leftAt: null })
  })

  it("quay lại bàn cũ trong hạn: vẫn bàn đó, xoá mốc rời", () => {
    expect(nextOverId({ id: 5, leftAt: 1010 }, 5, 1050)).toEqual({ id: 5, leftAt: null })
  })

  it("sang bàn khác: đổi ngay", () => {
    expect(nextOverId({ id: 5, leftAt: null }, 6, 1000)).toEqual({ id: 6, leftAt: null })
    expect(nextOverId({ id: 5, leftAt: 990 }, 6, 1000)).toEqual({ id: 6, leftAt: null })
  })
})

describe("14/12/2026 — thả trong khe: cảm ứng thả lên bàn vừa rời, chuột thì không", () => {
  it("ngón tay: bàn còn giữ trong 100 ms vẫn là bàn đích", () => {
    expect(releaseTarget({ id: 5, leftAt: 1000 }, null, "touch")).toBe(5)
    expect(releaseTarget({ id: 5, leftAt: null }, 6, "pen")).toBe(6)
  })

  it("chuột: chỉ bàn đang nằm dưới con trỏ (lướt nhanh qua bàn rồi thả ra chỗ trống thì không làm gì với bàn đó)", () => {
    expect(releaseTarget({ id: 5, leftAt: 1000 }, null, "mouse")).toBeNull()
    expect(releaseTarget({ id: 5, leftAt: null }, 5, "mouse")).toBe(5)
  })
})
