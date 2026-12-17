import { describe, expect, it } from "vitest"
import { stretchPlanY, WALL_BOUNDS } from "@/domain/venue-layout"
import { PHONE_EDGE_PX, phonePlanFit, planUiScale, rightColumnRoomPx } from "./phone-plan-fit"

// Mép dưới chữ "Lối vào": nhãn y = 718, + 1,5 đơn vị.
const PLAN_BOTTOM = 719.5

function edges(w: number, h: number) {
  const f = phonePlanFit(w, h, PLAN_BOTTOM)
  const left = f.x + WALL_BOUNDS.x * f.k
  const right = w - (f.x + (WALL_BOUNDS.x + WALL_BOUNDS.w) * f.k)
  const top = f.y + WALL_BOUNDS.y * f.k
  // Đáy sơ đồ = mép dưới chữ "Lối vào" SAU KHI bản vẽ đã giãn dọc.
  const bottom = h - (f.y + stretchPlanY(PLAN_BOTTOM, f.stretchY) * f.k)
  return { ...f, left, right, top, bottom }
}

describe("phonePlanFit — a Hưng chốt 05/12/2026", () => {
  it.each([
    { w: 393, h: 852 },
    { w: 412, h: 780 },
    { w: 430, h: 932 },
    { w: 360, h: 740 },
  ])("máy cao $w×$h: PO 05/12/2026 — kín cả bốn mép đúng 18 px, bản vẽ giãn dọc cho vừa", ({ w, h }) => {
    const e = edges(w, h)
    expect(e.tall).toBe(true)
    expect(e.left).toBeCloseTo(PHONE_EDGE_PX, 6)
    expect(e.right).toBeCloseTo(PHONE_EDGE_PX, 6)
    // Trên lẫn dưới đều đúng 18 px: không còn mảng trống ở đầu hay ở đáy màn hình.
    expect(e.top).toBeCloseTo(PHONE_EDGE_PX, 6)
    expect(e.bottom).toBeCloseTo(PHONE_EDGE_PX, 6)
    // Bề NGANG vẫn khớp đúng theo k; chỉ chiều dọc nhân thêm.
    expect(e.k).toBeCloseTo((w - PHONE_EDGE_PX * 2) / WALL_BOUNDS.w, 6)
    expect(e.stretchY).toBeGreaterThan(1)
  })

  it("máy cao 393×852: giãn đúng phần thiếu, không hơn không kém", () => {
    const e = edges(393, 852)
    const kWidth = (393 - PHONE_EDGE_PX * 2) / WALL_BOUNDS.w
    const kHeight = (852 - PHONE_EDGE_PX * 2) / (PLAN_BOTTOM - WALL_BOUNDS.y)
    expect(e.stretchY).toBeCloseTo(kHeight / kWidth, 6)
    // iPhone 16 cần giãn khoảng 17,9%: bàn cao 34 đơn vị thành ~40.
    expect(e.stretchY).toBeGreaterThan(1.17)
    expect(e.stretchY).toBeLessThan(1.19)
    // Chiều cao bản vẽ sau khi giãn, nhân k, đúng bằng màn hình trừ hai lề 18 px.
    expect((stretchPlanY(PLAN_BOTTOM, e.stretchY) - WALL_BOUNDS.y) * e.k).toBeCloseTo(852 - PHONE_EDGE_PX * 2, 6)
  })

  it("giãn dọc neo ở viền tường trên: mép trên không nhúc nhích", () => {
    expect(stretchPlanY(WALL_BOUNDS.y, 1.3)).toBe(WALL_BOUNDS.y)
    expect(stretchPlanY(704, 1)).toBe(704)
    // Khoảng cách tới neo nhân đúng hệ số.
    expect(stretchPlanY(704, 2)).toBeCloseTo(WALL_BOUNDS.y + (704 - WALL_BOUNDS.y) * 2, 6)
  })

  it.each([
    { w: 393, h: 659 },
    { w: 375, h: 553 },
    { w: 320, h: 460 },
  ])("máy thấp $w×$h: trên/dưới đúng 18 px, căn giữa ngang, không phải vuốt", ({ w, h }) => {
    const e = edges(w, h)
    expect(e.tall).toBe(false)
    // Máy thấp không dư chiều dọc: bản vẽ giữ nguyên như bản gốc.
    expect(e.stretchY).toBe(1)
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

describe("phonePlanFit của MID9, Blank — viền sát mép (15/12/2026)", () => {
  const BOTTOM = WALL_BOUNDS.y + WALL_BOUNDS.h
  const fitOf = (w: number, h: number) => phonePlanFit(w, h, BOTTOM, { edgePx: 6, minStretchY: 0.85 })

  it.each([
    { w: 428, h: 757 },
    { w: 393, h: 852 },
    { w: 360, h: 640 },
  ])("$w×$h: cả bốn viền tường cách mép đúng 6 px", ({ w, h }) => {
    const f = fitOf(w, h)
    expect(f.x + WALL_BOUNDS.x * f.k).toBeCloseTo(6, 6)
    expect(w - (f.x + (WALL_BOUNDS.x + WALL_BOUNDS.w) * f.k)).toBeCloseTo(6, 6)
    expect(f.y + WALL_BOUNDS.y * f.k).toBeCloseTo(6, 6)
    expect(h - (f.y + stretchPlanY(BOTTOM, f.stretchY) * f.k)).toBeCloseTo(6, 6)
  })

  it("máy quá thấp (375×553): nén dọc tối đa 0,85, vẫn trọn chiều dọc và căn giữa ngang", () => {
    const f = fitOf(375, 553)
    expect(f.stretchY).toBe(0.85)
    expect(h(f)).toBeCloseTo(553 - 6, 6)
    const left = f.x + WALL_BOUNDS.x * f.k
    expect(left).toBeGreaterThan(6)
    expect(375 - (left + WALL_BOUNDS.w * f.k)).toBeCloseTo(left, 6)
  })

  const h = (f: ReturnType<typeof phonePlanFit>) => f.y + stretchPlanY(BOTTOM, f.stretchY) * f.k
})

describe("rightColumnRoomPx", () => {
  const rect = { width: WALL_BOUNDS.w, height: WALL_BOUNDS.h } // k = 1, không giãn dọc
  const table = { x: 330, y: 400, w: 42, h: 42 }

  it("MID9 15/12/2026: cột nút co lại trên khung khách quầy bar, không chỉ trên bàn", () => {
    const withoutList = rightColumnRoomPx([table], rect, 36)
    const listTop = 250
    const withList = rightColumnRoomPx([table], rect, 36, 6, [{ x: 214, y: listTop, width: 158, height: 280 }])
    expect(withList).toBeLessThan(withoutList)
    expect(withList).toBeLessThanOrEqual(listTop - WALL_BOUNDS.y)
  })

  it("khung nằm ngoài bề ngang cột thì không ảnh hưởng", () => {
    const far = rightColumnRoomPx([table], rect, 36, 6, [{ x: 10, y: 100, width: 50, height: 50 }])
    expect(far).toBe(rightColumnRoomPx([table], rect, 36))
  })
})
