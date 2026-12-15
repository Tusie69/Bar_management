import { describe, expect, test } from "vitest"
import { BAR_SEAT_SIZE, type VenueLayout, getVenueLayout } from "@/domain/venue-layout"
import { resolveReceptionCellLayout } from "@/features/floor/reception-cell-layout"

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
    // Ghế dạng dải (MID9) chiếm cả dải, không phải vòng tròn.
    const hw = (l.barSeatStrip?.w ?? BAR_SEAT_SIZE) / 2
    const hh = (l.barSeatStrip?.h ?? BAR_SEAT_SIZE) / 2
    boxes.push({ id: `seat${s.no}`, left: s.x - hw, top: s.y - hh, right: s.x + hw, bottom: s.y + hh })
  }
  // Tường và cửa là nét vẽ trên tường, không chiếm chỗ trên sàn.
  for (const f of l.fixtures.filter((f) => f.kind !== "wall" && f.kind !== "entrance")) {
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

/** Vùng các nút nổi của màn điện thoại đè lên sơ đồ (đo trên ảnh chụp 14/12/2026). */
const PHONE_CHROME = [
  { id: "menu + đếm khách", left: 2, top: 2, right: 50, bottom: 70 },
  { id: "ngày", left: 314, top: 2, right: 372, bottom: 70 },
  { id: "cột nút phải", left: 336, top: 2, right: 372, bottom: 245 },
  { id: "hoàn tác", left: 2, top: 672, right: 70, bottom: 704 },
]

const uniq = (xs: number[]) => [...new Set(xs)]
const steps = (xs: number[]) => xs.slice(1).map((x, i) => x - xs[i]!)

describe.each([11, 12])("cơ sở %i trên điện thoại", (id) => {
  const l = getVenueLayout(id)

  test("không bàn, ghế, nút chờ nào nằm dưới các nút nổi", () => {
    const hits: string[] = []
    for (const b of boxesOf(l)) {
      for (const c of PHONE_CHROME) {
        if (b.left < c.right && c.left < b.right && b.top < c.bottom && c.top < b.bottom) hits.push(`${b.id}~${c.id}`)
      }
    }
    expect(hits).toEqual([])
  })

  test("ô bàn đủ to để bấm (≥ 42)", () => {
    for (const t of l.tables) expect(Math.min(t.w, t.h), t.code).toBeGreaterThanOrEqual(42)
  })

  test("cửa là khe trên tường kiểu cơ sở 1, không còn khối Cửa", () => {
    expect(l.fixtures.some((f) => f.label === "Cửa")).toBe(false)
    const entrance = l.fixtures.find((f) => f.kind === "entrance")
    expect(entrance?.label).toBe("Lối vào")
    expect(l.entrancePath).not.toBeNull()
  })
})

describe("MID9", () => {
  const l = getVenueLayout(11)
  const at = (code: string) => l.tables.find((t) => t.code === code)!

  /** Ô bàn và dải ghế bar, để kiểm không chồng nhau. */
  const boxes = () => [
    ...l.tables.map((t) => ({ code: t.code, l: t.x - t.w / 2, t: t.y - t.h / 2, r: t.x + t.w / 2, b: t.y + t.h / 2 })),
    ...l.barSeats.map((s) => {
      const { w, h } = l.barSeatStrip!
      return { code: `BAR${s.no}`, l: s.x - w / 2, t: s.y - h / 2, r: s.x + w / 2, b: s.y + h / 2 }
    }),
  ]

  test("15/12/2026 hai cột: V3–V1 và D6–D1 một cột trái rộng, cách đều trong từng khu", () => {
    const left = ["V3", "V2", "V1", "D6", "D5", "D4", "D3", "D2", "D1"]
    expect(uniq(left.map((c) => at(c).x))).toHaveLength(1)
    for (const c of left) expect(at(c).w, c).toBeGreaterThanOrEqual(104)
    expect(uniq(steps(["V3", "V2", "V1"].map((c) => at(c).y)))).toHaveLength(1)
    expect(uniq(steps(["D6", "D5", "D4", "D3", "D2", "D1"].map((c) => at(c).y)))).toHaveLength(1)
  })

  test("hàng V4–V7 giữ sát tường trên, nằm giữa chip đếm khách và nút ngày", () => {
    for (const c of ["V4", "V5", "V6", "V7"]) expect(at(c).y - at(c).h / 2, c).toBeLessThan(20)
    // Chip đếm khách tới ~62 đơn vị, nút ngày từ ~297 trên máy 375 px.
    expect(at("V4").x - at("V4").w / 2).toBeGreaterThanOrEqual(72)
    expect(at("V7").x + at("V7").w / 2).toBeLessThanOrEqual(292)
    // Cột trái bắt đầu dưới chip đếm khách (chip cao tới ~95 đơn vị).
    expect(at("V3").y - at("V3").h / 2).toBeGreaterThanOrEqual(100)
  })

  test("không ô bàn / dải ghế nào chồng nhau, tất cả nằm trong tường", () => {
    const all = boxes()
    for (const a of all) {
      expect(a.l, a.code).toBeGreaterThan(2)
      expect(a.r, a.code).toBeLessThan(372)
      expect(a.b, a.code).toBeLessThan(704)
      for (const b of all) {
        if (a === b) continue
        expect(a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b, `${a.code}/${b.code}`).toBe(false)
      }
    }
  })

  test("cột phải không lấn vào cột nút nổi bên phải (từ ~326) khi còn ngang cột nút", () => {
    for (const a of boxes()) if (a.t < 300) expect(a.r, a.code).toBeLessThanOrEqual(320)
  })

  test("15/12/2026: ghế bar là dải có tên, không còn danh sách khách quầy bar", () => {
    expect(l.barSeatStrip!.w).toBeGreaterThanOrEqual(100)
    expect(l.barGuestListBounds).toBeNull()
    expect(getVenueLayout(1).barSeatStrip).toBeUndefined()
    expect(getVenueLayout(1).barGuestListBounds).not.toBeNull()
  })

  test("15/12/2026: khe nhãn nhóm bên phải cột trái và bên phải dải ghế bar, dải ghế bắt đầu dưới cột nút", () => {
    const bar = l.barObstacle!
    const leftColRight = at("D1").x + at("D1").w / 2
    const seatRight = l.barSeats[0]!.x + l.barSeatStrip!.w / 2
    const seatTop = Math.min(...l.barSeats.map((s) => s.y)) - l.barSeatStrip!.h / 2
    expect(bar.x - leftColRight).toBeGreaterThanOrEqual(38)
    // Nhãn nhóm ghế bar (rộng ~29) vừa giữa dải ghế và tường phải (372).
    expect(372 - seatRight).toBeGreaterThanOrEqual(40)
    // Nút − kết thúc ~y 255 khi màn không giãn dọc: nhãn nhóm (cao 14, ngang giữa ghế trên cùng)
    // không bị che.
    expect(seatTop + l.barSeatStrip!.h / 2 - 7).toBeGreaterThanOrEqual(255)
    expect(l.barSeatStrip!.h).toBeGreaterThanOrEqual(30)
    // Khe giữa hai dải ghế liền nhau ≥ 6, để không trông dính liền.
    const ys = l.barSeats.map((s) => s.y).sort((a, b) => a - b)
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]! - l.barSeatStrip!.h).toBeGreaterThanOrEqual(6)
  })

  test("15/12/2026: ô huỷ cố định ở góc trên phải, giữa hàng V và B10, không đè nút chờ", () => {
    const zone = l.cancelZone!
    expect(zone).toBeTruthy()
    expect(zone.guide).toBe("Kéo vào ô Huỷ")
    const b10 = at("B10")
    expect(zone.y).toBeGreaterThan(at("V4").y + at("V4").h / 2)
    expect(zone.y + zone.height).toBeLessThan(b10.y - b10.h / 2)
    expect(zone.x + zone.width).toBeLessThanOrEqual(320)
    const m = l.waitlistMarker
    expect(m.y - m.height / 2).toBeGreaterThanOrEqual(zone.y + zone.height)
    expect(m.y + m.height / 2).toBeLessThanOrEqual(b10.y - b10.h / 2)
  })

  test("15/12/2026: B10 là đầu quầy — cùng mép với dải ghế, ngay trên Bar9, dải quầy chạy dọc cả B10", () => {
    const b10 = at("B10")
    const seat9 = l.barSeats.find((s) => s.no === 9)!
    const strip = l.barSeatStrip!
    expect(b10.x - b10.w / 2).toBe(seat9.x - strip.w / 2)
    expect(b10.w).toBe(strip.w)
    expect(seat9.y - strip.h / 2 - (b10.y + b10.h / 2)).toBeLessThanOrEqual(6)
    const bar = l.barObstacle!
    expect(bar.y).toBeLessThanOrEqual(b10.y - b10.h / 2)
  })

  test("hàng E, G thẳng và cách đều", () => {
    for (const row of [["V4", "V5", "V6", "V7"], ["E1", "E2"], ["G1", "G2", "G3"]]) {
      expect(uniq(row.map((c) => at(c).y)), row.join()).toHaveLength(1)
      expect(uniq(steps(row.map((c) => at(c).x))), row.join()).toHaveLength(1)
    }
  })

  test("dải ghế 9 → 1 dọc quầy cách đều, sát bên phải dải quầy", () => {
    const line = [...l.barSeats].sort((a, b) => b.no - a.no)
    expect(uniq(line.map((s) => s.x))).toHaveLength(1)
    expect(uniq(steps(line.map((s) => s.y)))).toHaveLength(1)
    const bar = l.barObstacle!
    expect(line[0]!.x - l.barSeatStrip!.w / 2).toBeGreaterThan(bar.x + bar.width)
  })

  test("cửa ở tường trái, giữa khu E và khu G", () => {
    const wall = l.outerWallPath(1)
    expect(wall.startsWith("M2 ")).toBe(true)
    const entrance = l.fixtures.find((f) => f.kind === "entrance")!
    expect(entrance.labelAt!.y).toBeGreaterThan(at("E1").y)
    expect(entrance.labelAt!.y).toBeLessThan(at("G1").y)
  })

  test("có đúng bộ mã", () => {
    expect(l.tables.map((t) => t.code).sort()).toEqual(
      ["B10", "D1", "D2", "D3", "D4", "D5", "D6", "E1", "E2", "G1", "G2", "G3", "V1", "V2", "V3", "V4", "V5", "V6", "V7"],
    )
    expect(l.barSeats.map((s) => s.no).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  test("sức chứa theo biên bản họp anh Bằng: B10 10 người, E/G tối đa 5, khu khác 4", () => {
    const cap = Object.fromEntries(l.tables.map((t) => [t.code, t.capacity]))
    expect(cap.B10).toBe(10)
    for (const code of ["E1", "E2", "G1", "G2", "G3"]) expect(cap[code], code).toBe(5)
    for (const code of ["V1", "V7", "D1", "D6"]) expect(cap[code], code).toBe(4)
    expect(l.tables.find((t) => t.code === "B10")!.zone).toBe("BAR")
  })

  test("thứ tự khu V, D, BAR, E, G", () => {
    expect(l.zones.map((z) => z.code)).toEqual(["V", "D", "BAR", "E", "G"])
  })

  test("có quầy bar, không có khung khách quầy bar", () => {
    expect(l.barObstacle).not.toBeNull()
    expect(l.barGuestListBounds).toBeNull()
  })
})

describe("Blank", () => {
  const l = getVenueLayout(12)

  test("có đúng bộ mã và không có ghế bar", () => {
    expect(l.tables.map((t) => t.code).sort()).toEqual(
      ["A1", "B1", "B2", "DUNG1", "DUNG2", "DUNG3", "N1", "N2", "N3", "N4", "S1", "S2", "S3", "S4", "S5", "S6", "VIP"],
    )
    expect(l.barSeats).toEqual([])
    expect(l.barObstacle).toBeNull()
    expect(l.barGuestListBounds).toBeNull()
  })

  test("sức chứa theo biên bản họp anh Bằng: Bàn Đứng 10, VIP 6, không bàn nào 1 người", () => {
    const cap = Object.fromEntries(l.tables.map((t) => [t.code, t.capacity]))
    expect(cap.DUNG1! + cap.DUNG2! + cap.DUNG3!).toBe(10)
    expect(cap.VIP).toBe(6)
    expect(l.tables.every((t) => t.capacity >= 2 && t.capacity <= 10)).toBe(true)
  })

  test("hai cột thẳng hàng, khu S cách đều, VIP giữa hai cột", () => {
    const at = (code: string) => l.tables.find((t) => t.code === code)!
    const left = ["S6", "S5", "S4", "S3", "S2", "S1", "DUNG1", "DUNG2", "DUNG3", "N1", "N3"]
    const right = ["B1", "B2", "A1", "N2", "N4"]
    expect(uniq(left.map((c) => at(c).x))).toHaveLength(1)
    expect(uniq(right.map((c) => at(c).x))).toHaveLength(1)
    expect(uniq(steps(["S6", "S5", "S4", "S3", "S2", "S1"].map((c) => at(c).y)))).toHaveLength(1)
    expect(at("VIP").x).toBe((at("S1").x + at("B1").x) / 2)
  })

  test("mọi ô bàn rộng 116, khe giữa hai cột chừa nhãn nhóm, cột phải dừng trước cột nút nổi", () => {
    expect(uniq(l.tables.map((t) => t.w))).toEqual([116])
    expect(Math.min(...l.tables.map((t) => t.x - t.w / 2))).toBe(14)
    const at = (code: string) => l.tables.find((t) => t.code === code)!
    expect(at("B1").x - 58 - (at("S1").x + 58)).toBeGreaterThanOrEqual(38)
    expect(Math.max(...l.tables.map((t) => t.x + t.w / 2))).toBe(319)
  })

  test("nhãn Khu S ở mép phải cột, không bị nút đếm khách che trên máy thấp", () => {
    expect(l.zones.find((z) => z.code === "S")!.label).toEqual({ x: 130, y: 90, anchor: "end" })
  })

  test("tên khách thường gặp hiện đủ trên ô bàn", () => {
    for (const [code, name] of [["S4", "Dương Thị Mai"], ["DUNG1", "Đoàn áo trắng"]] as const) {
      const t = l.tables.find((t) => t.code === code)!
      const label = t.label ?? t.code
      const cell = resolveReceptionCellLayout({
        table: { code: label, w: t.w, h: t.h },
        strokeWidth: 2,
        claim: { displayName: name },
        subText: "20:30 •257",
        timeIcon: true,
        suppressGuestName: false,
      })
      expect(cell.primaryLine?.text).toBe(`${label} - ${name}`)
    }
  })

  test("Bếp mở thẳng cột phải, từ S4 xuống quá Đứng 1, là ô kéo để hủy; đáy A1 ngang đáy Đứng 3", () => {
    const at = (code: string) => l.tables.find((t) => t.code === code)!
    const zone = l.cancelZone!
    expect(zone).toEqual({ x: 203, y: 195, width: 116, height: 264, guide: "Kéo vào khu Bếp mở" })
    expect(zone.y).toBe(at("S4").y - at("S4").h / 2)
    // 15/12/2026: bếp kéo dài xuống ngang Đứng 1 để dễ thả vào hủy.
    expect(zone.y + zone.height).toBeGreaterThan(at("DUNG1").y)
    expect([zone.x, zone.x + zone.width]).toEqual([at("B1").x - at("B1").w / 2, at("B1").x + at("B1").w / 2])
    const kitchen = l.fixtures.find((f) => f.id === "kitchen")!
    expect(kitchen.d).toBe("M203 195 H319 V459 H203 Z")
    expect(kitchen.labelAt?.rotate).toBeUndefined()
    expect(at("A1").y + at("A1").h / 2).toBe(at("DUNG3").y + at("DUNG3").h / 2)
    // Khe cho nhãn KHU A giữa bếp và A1.
    expect(at("A1").y - at("A1").h / 2 - (zone.y + zone.height)).toBeGreaterThanOrEqual(20)
    expect(getVenueLayout(1).cancelZone).toBeUndefined()
    // MID9 (15/12/2026) bỏ khung khách quầy bar nên có ô huỷ riêng, xem khối MID9.
    expect(getVenueLayout(11).cancelZone?.guide).toBe("Kéo vào ô Huỷ")
  })

  test("Bàn Đứng là 3 bàn liền nhau cùng khu (biên bản: tách 3 bàn hoặc ghép thành 1)", () => {
    const parts = ["DUNG1", "DUNG2", "DUNG3"].map((c) => l.tables.find((t) => t.code === c)!)
    expect(parts.every((t) => t.zone === "DUNG")).toBe(true)
    expect(parts.map((t) => t.label)).toEqual(["Đứng 1", "Đứng 2", "Đứng 3"])
    for (let i = 1; i < parts.length; i++) {
      const gap = parts[i]!.y - parts[i]!.h / 2 - (parts[i - 1]!.y + parts[i - 1]!.h / 2)
      expect(gap).toBeGreaterThanOrEqual(2)
      expect(gap).toBeLessThanOrEqual(4)
    }
  })

  test("cửa ở tường phải, giữa khu A và khu N", () => {
    const at = (code: string) => l.tables.find((t) => t.code === code)!
    expect(l.outerWallPath(1).startsWith("M372 ")).toBe(true)
    const entrance = l.fixtures.find((f) => f.kind === "entrance")!
    expect(entrance.labelAt!.y).toBeGreaterThan(at("A1").y)
    expect(entrance.labelAt!.y).toBeLessThan(at("N2").y)
  })

  test("thứ tự khu VIP, B, S, A, DUNG, N", () => {
    expect(l.zones.map((z) => z.code)).toEqual(["VIP", "B", "S", "A", "DUNG", "N"])
  })
})
