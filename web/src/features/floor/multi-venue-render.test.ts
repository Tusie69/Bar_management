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
