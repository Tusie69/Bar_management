import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { afterEach, describe, expect, test, vi } from "vitest"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

async function renderFloorFor(venueId: number, extra: object = {}) {
  vi.stubEnv("VITE_VENUE_ID", String(venueId))
  vi.resetModules()
  const { MockGamApi } = await import("@/services/mock/server")
  const { FloorCanvas } = await import("./floor-canvas")
  const catalog = await new MockGamApi({ businessDayWorkerEnabled: false }).getCatalog()
  return renderToString(
    createElement(FloorCanvas, {
      tables: catalog.tables,
      zones: catalog.zones,
      mode: "live",
      selectedIds: [],
      zoneFocus: "ALL",
      now: new Date("2026-12-12T13:00:00Z"),
      onTableClick: () => {},
      waitingCount: 2,
      onOpenWaitlist: () => {},
      ...extra,
    }),
  )
}

/** Sơ đồ Lễ tân và Thu ngân sau khi đặt bàn tuỳ chọn hiện hoặc ẩn. */
async function renderOptional(venueId: number, visible: boolean) {
  vi.stubEnv("VITE_VENUE_ID", String(venueId))
  vi.resetModules()
  const { MockGamApi } = await import("@/services/mock/server")
  const { DEMO_USERS } = await import("@/services/mock/seed")
  const { FloorCanvas } = await import("./floor-canvas")
  const { PaymentFloorMap } = await import("../payment/payment-floor-map")
  const api = new MockGamApi({ businessDayWorkerEnabled: false })
  api.setSession(DEMO_USERS.find((user) => user.role === "RECEPTIONIST")!)
  if (visible) await api.setOptionalTablesVisible(true)
  const view = await api.getOptionalTables()
  const catalog = await api.getCatalog()
  const noop = () => {}
  const floor = renderToString(
    createElement(FloorCanvas, {
      tables: catalog.tables, zones: catalog.zones, mode: "live", selectedIds: [], zoneFocus: "ALL",
      now: new Date("2026-12-12T13:00:00Z"), onTableClick: noop, waitingCount: 2, onOpenWaitlist: noop,
    }),
  )
  const payment = renderToString(
    createElement(PaymentFloorMap, {
      sessions: [], selectedId: null, onSelectSession: noop, onClearSelection: noop,
      tableCodes: new Set(catalog.tables.map((t) => t.code)),
    }),
  )
  const at = (code: string) => catalog.tables.find((t) => t.code === code)
  const label = (name: string) => floor.match(new RegExp(`<text x="[\\d.]+" y="([\\d.]+)"[^>]*>${name}<`))?.[1]
  const marker = floor.match(/data-mobile-waitlist-marker="true" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)"/)?.slice(1)
  return { view, floor, payment, at, label, marker }
}

describe("30/12/2026: hiện, ẩn bàn G4, V8 của MID9 và N5, N6 của Blank", () => {
  test.each([
    [11, ["G4", "V8"]],
    [12, ["N5", "N6"]],
  ])("quán %i: mặc định ẩn, hiện thì Lễ tân và Thu ngân cùng thấy", async (venueId, codes) => {
    const off = await renderOptional(venueId, false)
    expect(off.view).toEqual({ available: true, visible: false, codes })
    const on = await renderOptional(venueId, true)
    expect(on.view).toEqual({ available: true, visible: true, codes })
    for (const code of codes) {
      expect(off.at(code)).toBeUndefined()
      expect(off.payment).not.toContain(`Bàn ${code}, trống`)
      expect(on.at(code)).toBeDefined()
      expect(on.floor).toContain(`>${code}<`)
      expect(on.payment).toContain(`Bàn ${code}, trống`)
    }
  })

  test("MID9: hiện thì V4 xuống cột trái, nhãn Khu D dời theo; ẩn thì về chỗ cũ", async () => {
    const off = await renderOptional(11, false)
    const on = await renderOptional(11, true)
    expect([off.at("V4"), off.at("V5")]).toMatchObject([{ x: 49, y: 37 }, { x: 125, y: 37 }])
    expect([on.at("V5"), on.at("V8")]).toMatchObject([{ x: 49, y: 37 }, { x: 277, y: 37 }])
    expect(on.at("V4")).toMatchObject({ x: 68, y: 96.5 })
    expect(Number(on.label("Khu D"))).toBeGreaterThan(Number(off.label("Khu D")))
    expect(on.payment).not.toBe(off.payment)
    // Ô vẽ đúng cỡ đã thu, không bị kéo về cỡ của sơ đồ gốc (89 x 46 ở khu G).
    const sizes = (html: string) => new Set([...html.matchAll(/<rect x="[-\d.]+" y="[-\d.]+" width="([\d.]+)" height="([\d.]+)" rx="8"/g)].map((m) => `${m[1]}x${m[2]}`))
    expect(sizes(off.floor)).toContain("89x46")
    expect(sizes(on.floor)).toEqual(new Set(["70x46", "108x41", "66x46", "94x46", "120x41"]))
  })

  test("Blank: nút Bàn chờ nhường chỗ cho N5, N6; ẩn thì ở chỗ cũ", async () => {
    const off = await renderOptional(12, false)
    const on = await renderOptional(12, true)
    expect(off.marker).toEqual(["106.5", "660", "120"])
    expect(on.marker).not.toEqual(off.marker)
  })
})

describe("sơ đồ lễ tân của cơ sở mới", () => {
  test.each([
    [11, true, true],
    [11, false, false],
    [12, true, false],
    [1, true, false],
  ])("ô Khách đứng: quán %i, bật %s thì vẽ %s", async (venueId, enabled, drawn) => {
    const standing = { social: { tableId: 99, groupCount: 0, guestCount: 0, groups: [] }, onOpen: () => {} }
    const html = await renderFloorFor(venueId, { standing: enabled ? standing : null })
    expect(html.includes("data-standing-tile")).toBe(drawn)
  })

  test("ô Khách đứng không đè ô bàn, ghế bar, nút Bàn chờ hay ô thả huỷ", async () => {
    const { venue11 } = await import("@/domain/venue-layout/venue-11")
    const tile = venue11.standingRect!
    const strip = venue11.barSeatStrip!
    const marker = venue11.waitlistMarker
    const trash = venue11.cancelZoneRect!
    const boxes = [
      ...venue11.tables,
      ...venue11.barSeats.map((seat) => ({ ...seat, ...strip })),
      { x: marker.x, y: marker.y, w: marker.width, h: marker.height },
      { x: trash.x + trash.width / 2, y: trash.y + trash.height / 2, w: trash.width, h: trash.height },
    ]
    for (const box of boxes) {
      const apart =
        Math.abs(box.x - (tile.x + tile.width / 2)) >= (box.w + tile.width) / 2 ||
        Math.abs(box.y - (tile.y + tile.height / 2)) >= (box.h + tile.height) / 2
      expect(apart, JSON.stringify(box)).toBe(true)
    }
  })
  test("MID9 vẽ bàn V1, dải QUẦY BAR và lối vào trên tường", async () => {
    const html = await renderFloorFor(11)
    expect(html).toContain("Bàn V1")
    expect(html).toContain(">QUẦY BAR<")
    expect(html).toContain("LỐI VÀO")
  })

  test("Blank vẽ bàn S1, khối Bếp mở và lối vào thay khối Cửa", async () => {
    const html = await renderFloorFor(12)
    expect(html).toContain("Bàn S1")
    expect(html).toContain(">BẾP MỞ<")
    expect(html).toContain("LỐI VÀO")
    expect(html).not.toContain(">Cửa<")
  })

  test("Blank ghi tên ngắn Đứng 1–3 trên ô bàn đứng, không hiện mã DUNG", async () => {
    const html = await renderFloorFor(12)
    for (const n of [1, 2, 3]) {
      expect(html).toContain(`>Đứng ${n}<`)
      expect(html).toContain(`Bàn Đứng ${n}`)
    }
    expect(html).not.toMatch(/>DUNG\d?</)
    expect(html).not.toContain("Bàn DUNG")
  })
})

describe("kéo để hủy: thùng rác chung cho mọi cơ sở (17/12/2026)", () => {
  async function guideFor(venueId: number) {
    vi.stubEnv("VITE_VENUE_ID", String(venueId))
    vi.resetModules()
    const { GestureGuide } = await import("./status-legend")
    return renderToString(createElement(GestureGuide))
  }

  test("không kéo bàn thì không hiện thùng rác", async () => {
    expect(await renderFloorFor(12)).not.toContain("data-cancel-zone")
  })

  test("chú giải của cả ba cơ sở chỉ chỗ thả là thùng rác", async () => {
    for (const venueId of [1, 11, 12]) {
      const guide = await guideFor(venueId)
      expect(guide).toContain("Kéo vào thùng rác")
      expect(guide).not.toContain("khung khách quầy bar")
      expect(guide).not.toContain("Bếp mở")
    }
  })
})

describe("sơ đồ màn Thanh toán của cơ sở mới", () => {
  test("Blank vẽ khối Bếp mở, không vẽ quầy bar kiểu cơ sở 1", async () => {
    vi.stubEnv("VITE_VENUE_ID", "12")
    vi.resetModules()
    const { PaymentFloorMap } = await import("@/features/payment/payment-floor-map")
    const html = renderToString(
      createElement(PaymentFloorMap, { sessions: [], selectedId: null, onSelectSession: () => {}, onClearSelection: () => {} }),
    )
    expect(html).toContain("BẾP MỞ")
    expect(html).not.toContain("QUẦY BAR")
  })
})

describe("zoom theo khu ở cơ sở mới", () => {
  test("khung khu Bar của MID9 bọc ghế bar MID9, không kéo theo toạ độ quầy cơ sở 1", async () => {
    vi.stubEnv("VITE_VENUE_ID", "11")
    vi.resetModules()
    const { MockGamApi } = await import("@/services/mock/server")
    const { computeZoneBounds } = await import("./floor-visual-rules")
    const { FLOOR_W, FLOOR_H } = await import("@/domain/venue-layout")
    const catalog = await new MockGamApi({ businessDayWorkerEnabled: false }).getCatalog()
    const seats = catalog.tables.filter((t) => t.zoneCode === "BAR")
    expect(seats).toHaveLength(10)
    const bar = computeZoneBounds(catalog.tables, "BAR", 12)!
    expect(bar.x + bar.w).toBeLessThanOrEqual(FLOOR_W + 12)
    expect(bar.y + bar.h).toBeLessThanOrEqual(FLOOR_H + 12)
    const seatTop = Math.min(...seats.map((s) => s.y - s.h / 2))
    expect(bar.y).toBeGreaterThanOrEqual(seatTop - 12 - 60)
  })
})
