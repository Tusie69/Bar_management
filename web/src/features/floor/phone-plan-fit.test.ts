import { describe, expect, it } from "vitest"
import { WALL_BOUNDS } from "@/domain/venue-layout"
import { PHONE_EDGE_PX, phonePlanFit, planUiScale } from "./phone-plan-fit"

// Mép dưới chữ "Lối vào": nhãn y = 718, + 1,5 đơn vị.
const PLAN_BOTTOM = 719.5

function edges(w: number, h: number) {
  const f = phonePlanFit(w, h, PLAN_BOTTOM)
  const left = f.x + WALL_BOUNDS.x * f.k
  const right = w - (f.x + (WALL_BOUNDS.x + WALL_BOUNDS.w) * f.k)
  const top = f.y + WALL_BOUNDS.y * f.k
  const bottom = h - (f.y + PLAN_BOTTOM * f.k)
  return { ...f, left, right, top, bottom }
}

describe("phonePlanFit — a Hưng chốt 05/12/2026", () => {
  it.each([
    { w: 393, h: 852 },
    { w: 412, h: 780 },
    { w: 430, h: 932 },
    { w: 360, h: 740 },
  ])("máy cao $w×$h: trái/phải và đáy đúng 18 px, phần dư dồn lên trên", ({ w, h }) => {
    const e = edges(w, h)
    expect(e.tall).toBe(true)
    expect(e.left).toBeCloseTo(PHONE_EDGE_PX, 6)
    expect(e.right).toBeCloseTo(PHONE_EDGE_PX, 6)
    expect(e.bottom).toBeCloseTo(PHONE_EDGE_PX, 6)
    expect(e.top).toBeGreaterThanOrEqual(PHONE_EDGE_PX - 1e-6)
  })

  it.each([
    { w: 393, h: 659 },
    { w: 375, h: 553 },
    { w: 320, h: 460 },
  ])("máy thấp $w×$h: trên/dưới đúng 18 px, căn giữa ngang, không phải vuốt", ({ w, h }) => {
    const e = edges(w, h)
    expect(e.tall).toBe(false)
    expect(e.top).toBeCloseTo(PHONE_EDGE_PX, 6)
    expect(e.bottom).toBeCloseTo(PHONE_EDGE_PX, 6)
    expect(e.left).toBeCloseTo(e.right, 6)
    expect(e.left).toBeGreaterThan(PHONE_EDGE_PX)
  })

  it("nút nổi co theo k: 100% từ k = 357/370, tối thiểu 75%", () => {
    expect(planUiScale(357 / 370)).toBeCloseTo(1, 6)
    expect(planUiScale(1.1)).toBe(1)
    expect(planUiScale(0.5)).toBe(0.75)
    expect(planUiScale(0.8)).toBeCloseTo(0.8 / (357 / 370), 6)
  })
})
