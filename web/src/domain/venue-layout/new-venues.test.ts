import { describe, expect, test } from "vitest"
import { BAR_SEAT_SIZE, type VenueLayout, getVenueLayout } from "@/domain/venue-layout"
import { toPortrait } from "./portrait"

interface Box {
  id: string
  left: number
  top: number
  right: number
  bottom: number
}

function boxesOf(l: VenueLayout): Box[] {
  const boxes: Box[] = []
  for (const t of l.tables.filter((t) => !t.retired)) {
    boxes.push({ id: t.code, left: t.x - t.w / 2, top: t.y - t.h / 2, right: t.x + t.w / 2, bottom: t.y + t.h / 2 })
  }
  for (const s of l.barSeats) {
    const r = BAR_SEAT_SIZE / 2
    boxes.push({ id: `seat${s.no}`, left: s.x - r, top: s.y - r, right: s.x + r, bottom: s.y + r })
  }
  for (const f of l.fixtures.filter((f) => f.kind !== "wall")) {
    const nums = [...f.d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]))
    const xs = nums.filter((_, i) => i % 2 === 0)
    const ys = nums.filter((_, i) => i % 2 === 1)
    boxes.push({ id: f.id, left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) })
  }
  const m = l.waitlistMarker
  boxes.push({ id: "waitlist", left: m.x - m.width / 2, top: m.y - m.height / 2, right: m.x + m.width / 2, bottom: m.y + m.height / 2 })
  return boxes
}

const GAP = 2

describe.each([11, 12])("cơ sở %i", (id) => {
  const l = getVenueLayout(id)

  test("mọi bàn, ghế, fixture nằm trong tường", () => {
    const w = l.wallBounds
    for (const b of boxesOf(l)) {
      expect(b.left, b.id).toBeGreaterThanOrEqual(w.x)
      expect(b.top, b.id).toBeGreaterThanOrEqual(w.y)
      expect(b.right, b.id).toBeLessThanOrEqual(w.x + w.w)
      expect(b.bottom, b.id).toBeLessThanOrEqual(w.y + w.h)
    }
  })

  test("không bàn/ghế/fixture/nút chờ nào chồng nhau (khe ≥ 2)", () => {
    const boxes = boxesOf(l)
    const overlaps: string[] = []
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!
        const b = boxes[j]!
        if (a.left < b.right + GAP && b.left < a.right + GAP && a.top < b.bottom + GAP && b.top < a.bottom + GAP) {
          overlaps.push(`${a.id}~${b.id}`)
        }
      }
    }
    expect(overlaps).toEqual([])
  })

  test("mỗi bàn thuộc một khu đã khai báo", () => {
    const zones = new Set(l.zones.map((z) => z.code))
    for (const t of l.tables) expect(zones.has(t.zone), t.code).toBe(true)
  })

  test("khung dọc giống cơ sở 1", () => {
    expect([l.floorW, l.floorH]).toEqual([374, 732])
    expect(l.wallBounds).toEqual({ x: 2, y: 2, w: 370, h: 702 })
  })
})

describe("MID9", () => {
  const l = getVenueLayout(11)

  test("có đúng bộ mã", () => {
    expect(l.tables.map((t) => t.code).sort()).toEqual(
      ["D1", "D2", "D3", "D4", "D5", "D6", "E1", "E2", "G1", "G2", "G3", "V1", "V2", "V3", "V4", "V5", "V6", "V7"],
    )
    expect(l.barSeats.map((s) => s.no).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(l.tables.every((t) => t.capacity === 4)).toBe(true)
  })

  test("thứ tự khu V, D, BAR, E, G", () => {
    expect(l.zones.map((z) => z.code)).toEqual(["V", "D", "BAR", "E", "G"])
  })

  test("xoay dọc: V7 ở trên G1, cửa ở nửa dưới", () => {
    const at = (code: string) => l.tables.find((t) => t.code === code)!
    expect(at("V7").y).toBeLessThan(at("G1").y)
    const door = l.fixtures.find((f) => f.label === "Cửa")!
    expect(door.labelAt!.y).toBeGreaterThan(l.floorH / 2)
  })

  test("có quầy bar và khung khách quầy bar", () => {
    expect(l.barObstacle).not.toBeNull()
    expect(l.barGuestListBounds).not.toBeNull()
  })
})

describe("Blank", () => {
  const l = getVenueLayout(12)

  test("có đúng bộ mã và không có ghế bar", () => {
    expect(l.tables.map((t) => t.code).sort()).toEqual(
      ["A1", "B1", "B2", "DUNG", "N1", "N2", "N3", "N4", "S1", "S2", "S3", "S4", "S5", "S6", "VIP"],
    )
    expect(l.barSeats).toEqual([])
    expect(l.barObstacle).toBeNull()
    expect(l.barGuestListBounds).toBeNull()
    expect(l.tables.every((t) => t.capacity === 4)).toBe(true)
  })

  test("thứ tự khu VIP, B, S, A, DUNG, N", () => {
    expect(l.zones.map((z) => z.code)).toEqual(["VIP", "B", "S", "A", "DUNG", "N"])
  })
})

describe("toPortrait", () => {
  test("xoay theo chiều kim đồng hồ: góc trái trên ảnh thành góc phải trên", () => {
    const r = toPortrait({
      imageW: 100,
      imageH: 50,
      spots: [
        { code: "TL", displayName: "TL", zone: "Z", kind: "TABLE", cx: 10, cy: 10, w: 10, h: 10 },
        { code: "BR", displayName: "BR", zone: "Z", kind: "TABLE", cx: 90, cy: 40, w: 10, h: 10 },
      ],
      fixtures: [],
    })
    const tl = r.tables.find((t) => t.code === "TL")!
    const br = r.tables.find((t) => t.code === "BR")!
    expect(tl.x).toBeGreaterThan(br.x)
    expect(tl.y).toBeLessThan(br.y)
  })

  test("bàn nhỏ hơn minTable được nâng lên quanh tâm", () => {
    const r = toPortrait(
      {
        imageW: 1000,
        imageH: 50,
        spots: [
          { code: "A", displayName: "A", zone: "Z", kind: "TABLE", cx: 10, cy: 25, w: 4, h: 4 },
          { code: "B", displayName: "B", zone: "Z", kind: "TABLE", cx: 990, cy: 25, w: 4, h: 4 },
        ],
        fixtures: [],
      },
      { minTable: 32 },
    )
    expect(r.tables.every((t) => t.w >= 32 && t.h >= 32)).toBe(true)
  })
})
