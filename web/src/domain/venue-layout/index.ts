/**
 * Sơ đồ bàn theo cơ sở. Mỗi subdomain là một bản build riêng với `VITE_VENUE_ID`
 * riêng, nên sơ đồ được chọn một lần lúc tải module. Các hằng số tên cũ
 * (`FLOOR_W`, `TABLES`, `ZONES`…) là của cơ sở đang build.
 *
 * Thêm cơ sở: tạo `venue-<id>.ts` xuất một `VenueLayout`, rồi đăng ký vào `LAYOUTS`.
 */
import { runtimeConfig } from "@/config/runtime"
import { BAR_SEAT_SIZE, barSeatCode, type VenueLayout, type ZoneCode } from "./types"
import { barCounterPath, venue1 } from "./venue-1"
import { venue11 } from "./venue-11"
import { venue12 } from "./venue-12"

export * from "./types"
export { barCounterPath }

const LAYOUTS: Record<number, VenueLayout> = {
  1: venue1,
  11: venue11,
  12: venue12,
}

export function getVenueLayout(venueId: number): VenueLayout {
  const layout = LAYOUTS[venueId]
  if (!layout) throw new Error(`Chưa có sơ đồ bàn cho cơ sở ${venueId}.`)
  return layout
}

/** Sơ đồ đúng với danh mục đang có: có bàn tuỳ chọn trong `codes` nghĩa là Lễ tân đang hiện các bàn đó. */
export function layoutFor(codes: Iterable<string>, layout: VenueLayout = venueLayout): VenueLayout {
  if (!layout.expanded) return layout
  const listed = new Set(codes)
  return layout.tables.some((t) => t.optional && listed.has(t.code)) ? layout.expanded : layout
}

export const venueLayout: VenueLayout = getVenueLayout(runtimeConfig.venueId)

export const FLOOR_W = venueLayout.floorW
export const FLOOR_H = venueLayout.floorH
export const WALL_BOUNDS = venueLayout.wallBounds
export const WAITLIST_MARKER = venueLayout.waitlistMarker
export const TABLES = venueLayout.tables
export const BAR_SEATS = venueLayout.barSeats
export const ZONES = venueLayout.zones
export const COMBINATIONS = venueLayout.combinations
export const FIXTURES = venueLayout.fixtures
export const BAR_OBSTACLE = venueLayout.barObstacle
export const BAR_GUEST_LIST_BOUNDS = venueLayout.barGuestListBounds
export const CANCEL_ON_BAR_GUEST_LIST = venueLayout.cancelOnBarGuestList === true
export const CANCEL_ZONE_RECT = venueLayout.cancelZoneRect ?? null
/** Chỗ của ô Khách đứng trên sơ đồ; null = quán không có. */
export const STANDING_RECT = venueLayout.standingRect ?? null
export const MENU_IN_DOCK = venueLayout.menuInDock === true
export const RECEPTION_TOOLS_IN_DOCK = venueLayout.receptionToolsInDock === true
export const HIGHLIGHT_TABLES: readonly string[] = venueLayout.highlightTables ?? []
export const RELOAD_IN_DOCK = venueLayout.reloadInDock === true
export const BAR_GUEST_LIST_FILL = venueLayout.barGuestListFill === true
/** Kích thước dải ghế bar khi cơ sở vẽ ghế thành dải có tên; null = ghế tròn. */
export const BAR_SEAT_STRIP = venueLayout.barSeatStrip ?? null
/** Cách khớp sơ đồ vào điện thoại của cơ sở; mặc định là yêu cầu 05/12/2026 của cơ sở 1. */
export const PHONE_FIT = venueLayout.phoneFit ?? { edgePx: 18, minStretchY: 1 }
/** Cơ sở vẽ chữ và icon góc ô bàn cỡ lớn (xem `VenueLayout.largeCells`). */
export const LARGE_CELLS = venueLayout.largeCells === true

/** Vị trí/kích thước của một bàn theo file sơ đồ; null = dùng giá trị database (xem `ownsTableGeometry`). */
export function layoutTableGeometry(
  code: string,
  layout: VenueLayout = venueLayout,
): { x: number; y: number; w: number; h: number } | null {
  if (!layout.ownsTableGeometry) return null
  const table = layout.tables.find((t) => t.code === code)
  if (table) return { x: table.x, y: table.y, w: table.w, h: table.h }
  const seat = layout.barSeats.find((s) => barSeatCode(s.no) === code)
  if (!seat) return null
  return {
    x: seat.x,
    y: seat.y,
    w: layout.barSeatStrip?.w ?? BAR_SEAT_SIZE,
    h: layout.barSeatStrip?.h ?? BAR_SEAT_SIZE,
  }
}

/** Ghế bar vẽ thành vòng tròn (cơ sở 1). Ghế dạng dải (MID9) vẽ, ghép nhóm và bấm như ô bàn. */
export function isRoundBarSeat(t: { kind: string }): boolean {
  return t.kind === "BAR_SEAT" && BAR_SEAT_STRIP === null
}
export const outerWallPath = venueLayout.outerWallPath
export const entrancePath = venueLayout.entrancePath

/**
 * Danh sách khu theo thứ tự hiển thị của cơ sở, cho tab và bộ lọc.
 * `barLabel` thay nhãn của khu `BAR` (tab sơ đồ gọi ngắn là "Bar").
 */
const TABLE_LABELS = new Map([
  ...venueLayout.tables.flatMap((table) => (table.label ? [[table.code, table.label] as const] : [])),
  // Ghế dạng dải mang nhãn như ô bàn: "Bar1 - tên khách" thay vì mã "BAR01".
  ...(venueLayout.barSeatStrip ? venueLayout.barSeats.map((s) => [barSeatCode(s.no), `Bar${s.no}`] as const) : []),
])

/** Tên hiện trên ô bàn và trong "Bàn …": tên ngắn của sơ đồ nếu có, không thì mã bàn. */
export function tableLabel(code: string): string {
  return TABLE_LABELS.get(code) ?? code
}

export function zoneOptions(
  layout: VenueLayout = venueLayout,
  barLabel?: string,
): { code: ZoneCode; label: string }[] {
  const byCode = new Map(layout.zones.map((z) => [z.code, z]))
  const order = layout.displayOrder ?? layout.zones.map((z) => z.code)
  return order.flatMap((code) => {
    const zone = byCode.get(code)
    if (!zone) return []
    return [{ code, label: code === "BAR" && barLabel ? barLabel : zone.name }]
  })
}

/** Bounding box of a zone for zoom-to-zone. */
export function zoneBounds(code: ZoneCode) {
  const z = ZONES.find((zone) => zone.code === code)
  if (!z) return { x: 0, y: 0, w: FLOOR_W, h: FLOOR_H }
  const xs = z.rects.flatMap(([x, , w]) => [x, x + w])
  const ys = z.rects.flatMap(([, y, , h]) => [y, y + h])
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

/** Số vị trí (bàn + ghế bar) của cơ sở đang build; venue 1: 24 + 21 = 45, tính cả C3 và A7. */
export const POSITION_COUNT = TABLES.length + BAR_SEATS.length
