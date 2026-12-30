import { describe, expect, test } from "vitest"
import { BAR_SEAT_SIZE, type VenueLayout, getVenueLayout, layoutFor, layoutTableGeometry } from "@/domain/venue-layout"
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
  for (const t of l.tables) {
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

/** Sơ đồ lúc bàn tuỳ chọn đang ẩn (mặc định). */
const hidden = (id: number): VenueLayout => {
  const l = getVenueLayout(id)
  return { ...l, tables: l.tables.filter((t) => !t.optional) }
}
/** Sơ đồ lúc Lễ tân đang hiện bàn tuỳ chọn. */
const shown = (id: number): VenueLayout => layoutFor(["N5", "V8"], getVenueLayout(id))
const PLANS = [
  ["11, bàn thêm đang ẩn", hidden(11)],
  ["11, bàn thêm đang hiện", shown(11)],
  ["12, bàn thêm đang ẩn", hidden(12)],
  ["12, bàn thêm đang hiện", shown(12)],
] as const

const GAP = 2

describe.each(PLANS)("cơ sở %s", (_name, l) => {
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

/**
 * Vùng các nút nổi của màn điện thoại đè lên sơ đồ (đo trên ảnh chụp 14/12/2026; 17/12/2026: đếm khách
 * vào dọc nút phải, ☰ của MID9 cũng vào dọc nút nên góc trên trái MID9 trống).
 */
const phoneChrome = (l: ReturnType<typeof getVenueLayout>) => [
  ...(l.menuInDock ? [] : [{ id: "menu", left: 2, top: 2, right: 50, bottom: 50 }]),
  { id: "dọc nút phải", left: 336, top: 2, right: 372, bottom: l.menuInDock ? 420 : 340 },
  { id: "hoàn tác", left: 2, top: 672, right: 70, bottom: 704 },
  // 20/12/2026: nút tải lại ở góc dưới phải; MID9 dời vào dọc nút (đã tính trong "dọc nút phải").
  ...(l.reloadInDock ? [] : [{ id: "tải lại", left: 336, top: 672, right: 372, bottom: 704 }]),
]

const uniq = (xs: number[]) => [...new Set(xs)]
const steps = (xs: number[]) => xs.slice(1).map((x, i) => x - xs[i]!)

describe.each(PLANS)("cơ sở %s, trên điện thoại", (_name, l) => {
  test("không bàn, ghế, nút chờ nào nằm dưới các nút nổi", () => {
    const hits: string[] = []
    for (const b of boxesOf(l)) {
      for (const c of phoneChrome(l)) {
        if (b.left < c.right && c.left < b.right && b.top < c.bottom && c.top < b.bottom) hits.push(`${b.id}~${c.id}`)
      }
    }
    expect(hits).toEqual([])
  })

  // 17/12/2026: dải ghế bar MID9 cao 41 theo bản Hưng chốt; vùng chạm vẫn được nới tới 44,5 (MIN_TABLE_HIT_PX).
  test("ô bàn đủ to để bấm (≥ 41)", () => {
    for (const t of l.tables) expect(Math.min(t.w, t.h), t.code).toBeGreaterThanOrEqual(41)
  })

  test("cửa là khe trên tường kiểu cơ sở 1, không còn khối Cửa", () => {
    expect(l.fixtures.some((f) => f.label === "Cửa")).toBe(false)
    const entrance = l.fixtures.find((f) => f.kind === "entrance")
    expect(entrance?.label).toBe("Lối vào")
    expect(l.entrancePath).not.toBeNull()
  })
})

describe("MID9", () => {
  const l = hidden(11)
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

  test("17/12/2026: hàng V4–V7 sát tường trên, từ tường trái tới trước dọc nút phải (☰ đã vào dọc nút)", () => {
    expect(l.menuInDock).toBe(true)
    for (const c of ["V4", "V5", "V6", "V7"]) expect(at(c).y - at(c).h / 2, c).toBeLessThan(20)
    expect(at("V4").x - at("V4").w / 2).toBe(14)
    expect(at("V7").x + at("V7").w / 2).toBeLessThanOrEqual(320)
    // Cột trái (V3…) dời lên ~5 mm nhưng vẫn chừa khe cho nhãn "Khu V" dưới hàng V.
    expect(at("V3").y - at("V3").h / 2 - (at("V4").y + at("V4").h / 2)).toBeGreaterThanOrEqual(14)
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

  test("17/12/2026: khe nhãn nhóm bên phải cột trái; nhãn nhóm ghế bar vừa giữa dải ghế và dọc nút phải", () => {
    const bar = l.barObstacle!
    const leftColRight = at("D1").x + at("D1").w / 2
    const seatRight = l.barSeats[0]!.x + l.barSeatStrip!.w / 2
    expect(bar.x - leftColRight).toBeGreaterThanOrEqual(30)
    // Nhãn nhóm ghế bar (rộng ~29) vừa giữa dải ghế và dọc nút phải (từ ~336).
    expect(336 - seatRight).toBeGreaterThanOrEqual(40)
    // Dải ghế cách hàng V ≥ 22 (~4 mm) và cách khu E ≥ 22.
    const seatTop = Math.min(at("B10").y - at("B10").h / 2, ...l.barSeats.map((s) => s.y - l.barSeatStrip!.h / 2))
    const seatBottom = Math.max(...l.barSeats.map((s) => s.y + l.barSeatStrip!.h / 2))
    expect(seatTop - (at("V4").y + at("V4").h / 2)).toBeGreaterThanOrEqual(22)
    expect(at("E1").y - at("E1").h / 2 - seatBottom).toBeGreaterThanOrEqual(22)
    expect(l.barSeatStrip!.h).toBeGreaterThanOrEqual(30)
    // Khe giữa hai dải ghế liền nhau ≥ 6, để không trông dính liền.
    const ys = l.barSeats.map((s) => s.y).sort((a, b) => a - b)
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]! - l.barSeatStrip!.h).toBeGreaterThanOrEqual(6)
  })

  test("17/12/2026: ô thả huỷ cố định dưới D1, không chạm ô bàn; nút chờ nằm giữa dải ghế và khu E", () => {
    expect(l.fixtures.some((f) => f.id === "cancel")).toBe(false)
    const z = l.cancelZoneRect!
    expect(z.y).toBeGreaterThan(at("D1").y + at("D1").h / 2)
    for (const t of l.tables) {
      const hit = z.x < t.x + t.w / 2 && t.x - t.w / 2 < z.x + z.width && z.y < t.y + t.h / 2 && t.y - t.h / 2 < z.y + z.height
      expect(hit, t.code).toBe(false)
    }
    const m = l.waitlistMarker
    const seatBottom = Math.max(...l.barSeats.map((s) => s.y + l.barSeatStrip!.h / 2))
    expect(m.y - m.height / 2).toBeGreaterThan(seatBottom)
    expect(m.y + m.height / 2).toBeLessThan(at("E1").y - at("E1").h / 2)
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

  test("sức chứa theo biên bản họp anh Bằng: B10 10 người, E/G tối đa 5; V, D 5 (Hưng chốt 22/12/2026)", () => {
    const cap = Object.fromEntries(l.tables.map((t) => [t.code, t.capacity]))
    expect(cap.B10).toBe(10)
    for (const code of ["E1", "E2", "G1", "G2", "G3"]) expect(cap[code], code).toBe(5)
    for (const t of l.tables.filter((t) => t.zone === "V" || t.zone === "D")) expect(t.capacity, t.code).toBe(5)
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

describe("30/12/2026: bàn G4, V8 của MID9 và N5, N6 của Blank", () => {
  const at = (l: VenueLayout, code: string) => l.tables.find((t) => t.code === code)!
  const optional = (id: number) => getVenueLayout(id).tables.filter((t) => t.optional).map((t) => t.code)
  const box = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => ({ x, y, w, h })

  test("mỗi quán hai bàn tuỳ chọn, cùng khu và sức chứa với dãy", () => {
    expect([optional(11), optional(12)]).toEqual([["V8", "G4"], ["N5", "N6"]])
    expect([at(shown(11), "V8"), at(shown(11), "G4")]).toMatchObject([{ zone: "V", capacity: 5 }, { zone: "G", capacity: 5 }])
    for (const code of ["N5", "N6"]) expect(at(shown(12), code)).toMatchObject({ zone: "N", capacity: 6 })
  })

  test("layoutFor chỉ đổi khi danh mục có bàn tuỳ chọn", () => {
    const mid9 = getVenueLayout(11)
    expect(layoutFor(["V1", "G3"], mid9)).toBe(mid9)
    expect(layoutFor(["V1", "G4"], mid9)).toBe(mid9.expanded)
    expect(layoutFor(["C3"], getVenueLayout(1))).toBe(getVenueLayout(1))
  })

  test("MID9 đang hiện: V5–V8 một hàng trên cùng, V4 đầu cột trái, G4 cạnh G3", () => {
    const l = shown(11)
    const row = ["V5", "V6", "V7", "V8"].map((c) => at(l, c))
    expect(row.map(box)).toEqual(["V4", "V5", "V6", "V7"].map((c) => box(at(hidden(11), c))))
    const left = ["V4", "V3", "V2", "V1", "D6", "D5", "D4", "D3", "D2", "D1"].map((c) => at(l, c))
    expect(uniq(left.map((t) => t.x))).toHaveLength(1)
    expect(steps(left.map((t) => t.y)).every((d) => d > 0)).toBe(true)
    expect(at(l, "V4").y - at(l, "V4").h / 2).toBe(at(hidden(11), "V3").y - at(hidden(11), "V3").h / 2)
    const g = ["G1", "G2", "G3", "G4"].map((c) => at(l, c))
    expect(uniq(g.map((t) => t.y))).toHaveLength(1)
    expect(uniq(steps(g.map((t) => t.x)))).toHaveLength(1)
    // Ô thả huỷ dưới D1 không chạm bàn nào.
    expect(at(l, "D1").y + at(l, "D1").h / 2).toBeLessThan(l.cancelZoneRect!.y)
    // Nhãn khu nằm trong khe trên bàn đầu của khu, không đè bàn nào.
    for (const [zone, first, above] of [["V", "V4", "V5"], ["D", "D6", "V1"]] as const) {
      const label = l.zones.find((z) => z.code === zone)!.label!
      expect(label.y, zone).toBeLessThan(at(l, first).y - at(l, first).h / 2)
      expect(label.y - 9, zone).toBeGreaterThanOrEqual(at(l, above).y + at(l, above).h / 2)
    }
  })

  test("Blank đang hiện: N5, N6 ở hàng dưới cùng, không bàn nào khác phải dời", () => {
    const l = shown(12)
    expect(at(l, "N5").y).toBe(at(l, "N6").y)
    expect(at(l, "N5").x).toBeLessThan(at(l, "N6").x)
    expect(at(l, "N5").y - at(l, "N5").h / 2).toBeGreaterThan(at(l, "N3").y + at(l, "N3").h / 2)
    // Nút hoàn tác và làm lại (đo ở máy 360 px) chiếm góc dưới trái tới ~92.
    expect(at(l, "N5").x - at(l, "N5").w / 2).toBeGreaterThanOrEqual(94)
    for (const t of hidden(12).tables) expect(at(l, t.code)).toEqual(t)
  })

  test("toạ độ bàn theo trạng thái đang hiện hay ẩn; bàn thêm khớp migration 0112", () => {
    const mid9 = getVenueLayout(11)
    expect(layoutTableGeometry("V4", mid9)).toEqual(box(at(hidden(11), "V4")))
    expect(layoutTableGeometry("V4", layoutFor(["V8"], mid9))).toEqual(box(at(shown(11), "V4")))
    expect(box(at(shown(11), "G4"))).toEqual({ x: 330, y: 677, w: 66, h: 46 })
    expect(box(at(shown(11), "V8"))).toEqual({ x: 277, y: 37, w: 70, h: 46 })
    expect(box(at(shown(12), "N5"))).toEqual({ x: 150, y: 681, w: 108, h: 41 })
    expect(box(at(shown(12), "N6"))).toEqual({ x: 265, y: 681, w: 108, h: 41 })
  })
})

describe("Blank", () => {
  const l = hidden(12)

  test("có đúng bộ mã và không có ghế bar", () => {
    expect(l.tables.map((t) => t.code).sort()).toEqual(
      ["A1", "B1", "B2", "DUNG1", "DUNG2", "DUNG3", "N1", "N2", "N3", "N4", "S1", "S2", "S3", "S4", "S5", "S6", "VIP"],
    )
    expect(l.barSeats).toEqual([])
    expect(l.barObstacle).toBeNull()
    expect(l.barGuestListBounds).toBeNull()
  })

  test("sức chứa theo biên bản họp anh Bằng: Bàn Đứng 10, VIP 6; mọi bàn đôi, bàn nhóm 6 (Hưng chốt 22/12/2026)", () => {
    const cap = Object.fromEntries(l.tables.map((t) => [t.code, t.capacity]))
    expect(cap.DUNG1! + cap.DUNG2! + cap.DUNG3!).toBe(10)
    expect(cap.VIP).toBe(6)
    for (const t of l.tables.filter((t) => !t.code.startsWith("DUNG"))) expect(t.capacity, t.code).toBe(6)
  })

  test("hai cột thẳng hàng, khu S cách đều, VIP giữa hai cột", () => {
    const at = (code: string) => l.tables.find((t) => t.code === code)!
    const left = ["S6", "S5", "S4", "S3", "S2", "S1", "DUNG1", "DUNG2", "DUNG3", "N1", "N3"]
    const right = ["B1", "B2", "A1", "N2", "N4"]
    // Đầu việc 112: B2 ở trên, B1 ở dưới, đúng vị trí thật ở quán.
    expect(at("B1").y).toBeGreaterThan(at("B2").y)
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

  test("17/12/2026: nhãn Khu S canh trái, thẳng dọc với Bàn Đứng; thả huỷ vào Bếp mở", () => {
    const s = l.zones.find((z) => z.code === "S")!.label!
    const dung = l.zones.find((z) => z.code === "DUNG")!.label!
    expect(s.x).toBe(dung.x)
    expect(s.anchor).toBeUndefined()
    expect(l.cancelZoneRect).toMatchObject({ x: 203, y: 195, width: 116, height: 264 })
    expect(l.receptionToolsInDock).toBe(true)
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

  test("Bếp mở thẳng cột phải, từ S4 xuống quá Đứng 1; đáy A1 ngang đáy Đứng 3", () => {
    const at = (code: string) => l.tables.find((t) => t.code === code)!
    const zone = { x: 203, y: 195, width: 116, height: 264 }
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
