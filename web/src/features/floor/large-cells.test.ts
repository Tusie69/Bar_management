import { describe, expect, it } from "vitest"
import { getVenueLayout } from "@/domain/venue-layout"
import type { FloorTableState } from "@/domain/models"
import {
  estimateSvgTextWidth,
  getTableCornerGeometry,
  getTableCornerObstacleBoxes,
  type RectBox,
  TURN_BADGE_RADIUS,
} from "./floor-visual-rules"
import { resolveReceptionCellLayout, sharedGroupObstacles } from "./reception-cell-layout"

/**
 * Vitest chạy với sơ đồ cơ sở 1, nên ô lớn truyền `large` tường minh. Hình học icon dùng
 * `getTableCornerGeometry` (hàm mà cả phần vẽ lẫn khung né dùng chung).
 */
function boxes(w: number, h: number, right: number): RectBox[] {
  const g = getTableCornerGeometry(w, h, undefined, { large: true, sessionFold: true })
  const out: RectBox[] = []
  const gw = g.guestBadge.widthFor(4)
  const gx = g.guestBadge.centerXFor(4)
  out.push({ left: gx - gw / 2, right: gx + gw / 2, top: g.guestBadge.y - g.guestBadge.height / 2, bottom: g.guestBadge.y + g.guestBadge.height / 2 })
  out.push({ left: w / 2 - g.sessionFold!.leg, right: w / 2, top: -h / 2, bottom: -h / 2 + g.sessionFold!.leg })
  const lr = g.bottomLeftIcons.radiusFor(1, right)
  out.push({ left: g.bottomLeftIcons.x - lr, right: g.bottomLeftIcons.x + lr, top: g.bottomLeftIcons.y - lr, bottom: g.bottomLeftIcons.y + lr })
  const r = g.bottomRightIcons.radiusFor(right, 1)
  const span = (right - 1) * g.bottomRightIcons.stepFor(right, 1)
  out.push({ left: g.bottomRightIcons.x - span - r, right: g.bottomRightIcons.x + r, top: g.bottomRightIcons.y - r, bottom: g.bottomRightIcons.y + r })
  return out
}

/** Bỏ qua chạm mép do làm tròn 0,01. */
const EPS = 0.02
const hit = (a: RectBox, b: RectBox) =>
  a.left < b.right - EPS && b.left < a.right - EPS && a.top < b.bottom - EPS && b.top < a.bottom - EPS

const sizes = [11, 12].flatMap((id) => {
  const l = getVenueLayout(id)
  return [...l.tables.map((t) => [t.w, t.h] as const), ...(l.barSeatStrip ? [[l.barSeatStrip.w, l.barSeatStrip.h] as const] : [])]
})
const uniqueSizes = [...new Set(sizes.map((s) => s.join("x")))].map((s) => s.split("x").map(Number) as [number, number])

describe("ô lớn MID9/Blank: icon góc to, chữ to, không đè nhau", () => {
  it("icon góc ô rộng ≥ 100 to vừa phải (1,3–1,5 lần); cơ sở 1 giữ nguyên", () => {
    for (const w of [108, 116, 132]) {
      const ratio = getTableCornerGeometry(w, 42, undefined, { large: true }).turnBadge.r / TURN_BADGE_RADIUS
      expect(ratio, `${w}`).toBeGreaterThan(1.3)
      expect(ratio, `${w}`).toBeLessThan(1.5)
    }
    expect(getTableCornerGeometry(116, 42).turnBadge.r).toBe(TURN_BADGE_RADIUS)
    expect(getTableCornerGeometry(50, 46, undefined, { large: true }).turnBadge.r).toBeGreaterThan(TURN_BADGE_RADIUS)
  })

  for (const [w, h0] of uniqueSizes) {
    for (const stretch of [0.85, 1, 1.18]) {
      for (const right of [1, 2, 3]) {
        it(`${w}x${h0} giãn ${stretch}, ${right} icon góc phải`, () => {
          const h = h0 * stretch
          const corners = boxes(w, h, right)
          for (let i = 0; i < corners.length; i++)
            for (let j = i + 1; j < corners.length; j++) expect(hit(corners[i]!, corners[j]!), `icon ${i}/${j}`).toBe(false)

          const cell = resolveReceptionCellLayout({
            table: { code: "D2", w, h }, strokeWidth: 2, claim: { displayName: "Mai Thịnh" }, subText: "20:55",
            phoneDigits: "230", timeIcon: true, suppressGuestName: false, obstacles: corners, large: true,
          })
          const p = cell.primaryLine
          const pw = Math.min(p.maxWidth, estimateSvgTextWidth(p.text, p.fontSize, p.letterSpacing, 700))
          const title: RectBox = { left: p.x - pw / 2, right: p.x + pw / 2, top: p.y - p.fontSize * 0.74, bottom: p.y }
          const s = cell.subLine!
          const sub: RectBox = { left: s.iconX, right: s.phone?.x ?? s.x, top: s.y - s.fontSize * 0.74, bottom: s.y }
          expect(title.bottom).toBeLessThan(sub.top)
          expect(sub.bottom).toBeLessThan(h / 2)
          corners.forEach((c, i) => expect(hit(title, c), `tên đè icon ${i}`).toBe(false))
          corners.forEach((c, i) => expect(hit(sub, c), `giờ đè icon ${i}`).toBe(false))
          expect(p.text).toContain(w >= 80 ? "Mai" : "D2 - M")
          // Ô khu G (89) có 3 icon góc phải thì hết chỗ cho biểu tượng điện thoại: đuôi số ghi "•230".
          if (w >= 100 || right < 3) expect(s.phone?.text).toBe("230")
          else expect(s.phone?.text ?? s.text).toContain("230")
        })
      }
    }
  }

  it("15/12/2026: có huy hiệu / icon bên trái, tên và giờ vẫn đứng giữa ô, tên đủ", () => {
    for (const [w, h0, code, name] of [
      [116, 42, "S1", "Bùi Khánh Linh"],
      [116, 42, "S3", "Dương Quốc Long"],
      [116, 42, "N1", "Mai Minh Thịnh"],
      [116, 60, "A1", "Lý Anh Thư"],
      [108, 46, "V2", "Châu Hoàng Huy"],
      [132, 30, "Bar8", "Mai Bảo Khoa"],
    ] as const) {
      for (const stretch of [0.85, 1, 1.18]) {
        const h = h0 * stretch
        const obstacles = boxes(w, h, 1).filter((_, i) => i !== 1)
        const cell = resolveReceptionCellLayout({
          table: { code, w, h }, strokeWidth: 2, claim: { displayName: name }, subText: "18:34",
          phoneDigits: "382", timeIcon: true, suppressGuestName: false, obstacles, large: true,
        })
        const s = cell.subLine!
        const label = `${code} x${stretch}`
        expect(cell.primaryLine.text, label).toBe(`${code} - ${name}`)
        expect(cell.primaryLine.x, label).toBe(0)
        const phoneRight = s.phone!.x + estimateSvgTextWidth("382", s.fontSize, s.letterSpacing, 600) / 2
        const clockLeft = s.iconX - 2.4 * s.iconScale!
        expect(clockLeft + phoneRight, label).toBeCloseTo(0, 1)
      }
    }
  })

  it("15/12/2026: hai ô cùng nhóm (D3 trơn, D2 có huy hiệu + số lượt + icon) có chữ cùng cỡ, cùng vị trí", () => {
    const w = 108
    for (const stretch of [0.85, 1, 1.1, 1.18]) {
      const h = 46 * stretch
      const tables = [{ id: 3, w, h }, { id: 2, w, h }, { id: 9, w: 132, h: 30 }]
      const shared = sharedGroupObstacles(
        tables,
        (id) => (id === 9 ? undefined : [3, 2]),
        (id) => (id === 2 ? boxes(w, h, 1) : []),
      )
      const cell = (code: string, id: number) =>
        resolveReceptionCellLayout({
          table: { code, w, h }, strokeWidth: 3, claim: { displayName: "Mai Minh Thịnh" }, subText: "20:55",
          phoneDigits: "230", timeIcon: true, suppressGuestName: false, obstacles: shared.get(id), large: true,
        })
      const [d3, d2] = [cell("D3", 3), cell("D2", 2)]
      for (const key of ["x", "y", "fontSize"] as const) expect(d3.primaryLine[key], key).toBe(d2.primaryLine[key])
      expect(d3.subLine).toEqual(d2.subLine)
      expect(shared.has(9)).toBe(false)
    }
  })

  it("15/12/2026: B10 cao 56, dải ghế cao 30, ô thường: cùng cỡ chữ, hai dòng cân giữa ô, có icon hay không", () => {
    for (const [w, h0, code, name] of [
      [132, 56, "B10", "Đinh Quốc Yến"],
      [132, 30, "Bar9", "Mai Bảo Khoa"],
      [108, 46, "D2", "Mai Minh Thịnh"],
      [116, 42, "S3", "Dương Quốc Long"],
      [116, 42, "Đứng 1", "Đoàn áo trắng"],
      [94, 46, "E1", "Đặng Quang Ngọc"],
    ] as const) {
      for (const stretch of [0.85, 1, 1.18]) {
        const h = h0 * stretch
        for (const obstacles of [[], boxes(w, h, 1).filter((_, i) => i !== 1)]) {
          const cell = resolveReceptionCellLayout({
            table: { code, w, h }, strokeWidth: 3, claim: { displayName: name }, subText: "22:15",
            phoneDigits: "316", timeIcon: true, suppressGuestName: false, obstacles, large: true,
          })
          const label = `${code} x${stretch} ${obstacles.length} icon`
          const p = cell.primaryLine
          const s = cell.subLine!
          expect([p.fontSize, s.fontSize], label).toEqual([10, 9])
          expect(p.text, label).toBe(`${code} - ${name}`)
          expect(p.x, label).toBe(0)
          // Khoảng trống trên dòng tên bằng khoảng trống dưới dòng giờ.
          expect(p.y - p.fontSize * 0.74 + s.y, label).toBeCloseTo(0, 1)
        }
      }
    }
  })

  it("ô trống: mã bàn 14 trên ô rộng, 12,5 trên ô hẹp", () => {
    const font = (w: number, h: number) =>
      resolveReceptionCellLayout({ table: { code: "S1", w, h }, strokeWidth: 2, claim: null, subText: "", timeIcon: false, suppressGuestName: false, large: true }).primaryLine.fontSize
    expect(font(116, 42)).toBe(14)
    expect(font(50, 46)).toBe(12.5)
  })

  it("cơ sở 1: khung né icon giữ kích thước cũ", () => {
    const claim = { partySize: 4, flags: ["NEW"] } as unknown as FloorTableState["claim"]
    const b = getTableCornerObstacleBoxes({ x: 0, y: 0, w: 46, h: 34, kind: "TABLE" }, { claim }, 0).guestBadge!
    expect(b.right - b.left).toBeCloseTo(12.9, 5)
  })
})
