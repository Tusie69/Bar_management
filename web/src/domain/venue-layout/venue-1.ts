/**
 * 21GAM spatial reference, rebuilt as data (coordinate space 374 x 732).
 *
 * Source of truth for positions: the mobile floor-plan mockup approved on
 * 12/11/2026. The coordinate space IS the mockup's own plan frame, 374 x 732,
 * and every number below is read straight off it, so a value here can be
 * checked against the mockup without arithmetic. An earlier pass mapped the
 * mockup into a 442 x 752 space with a +20 offset, widened the room by 28 and
 * pushed the bar block 14 right; that is reverted - those nudges made the
 * plan 15% wider than the approved frame and the zone spacing no longer
 * matched the mockup anywhere.
 *
 * The approved responsive rule depends on this frame being exact:
 * k = min(availableWidth / 374, availableHeight / 732), uniform on both axes,
 * then centred. The top bar (48px) and bottom bar (52px) stay real pixels.
 *
 * CAUTION: these are NOT the surveyed coordinates from the product brief any
 * more. The plan is laid out for a phone screen, so distances on it no longer
 * match the real room. Changing it back means restoring the brief's table
 * centres here and in api/database/seeds/demo.sql together.
 *
 * Edit this file only: the renderer draws whatever is declared here.
 */

import {
  type BarSeatSpec,
  type CombinationSpec,
  type FixtureSpec,
  type TableSpec,
  type VenueLayout,
  type ZoneSpec,
  stretchPlanY,
} from "./types"

export const FLOOR_W = 374
export const FLOOR_H = 732

/**
 * Inner face of the venue wall. Chrome that must read as being "inside the
 * plan" (Đếm khách, the date button, the legend) is positioned against this.
 */
export const WALL_BOUNDS = { x: 2, y: 2, w: 370, h: 702 } as const

/**
 * Waitlist marker, top right and clear of every table - not in the Khu B /
 * Khu A gap, where it covered B5. x/y here are its centre.
 * 29/12/2026: dời từ (304, 105) sang bên phải C3 và thu còn 68, vì C3 có thể hiện ở chỗ cũ.
 * `height` is the pill people see; `touchHeight` is the invisible area around it
 * that catches the tap, because mobile.css enforces a 44px minimum on buttons
 * inside a foreignObject.
 */
export const WAITLIST_MARKER = { x: 337, y: 74, width: 68, height: 34, touchHeight: 44 } as const

/** Khu A is one banquette run down the west wall; every table is the same box. */
const A = (code: string, y: number, isSpare = false): TableSpec => ({
  code,
  zone: "A",
  x: 44,
  y,
  w: 56,
  h: 34,
  capacity: 4,
  isSpare,
  seating: "none",
})

/** Khu B and Khu C share one box size per zone. */
const B = (code: string, x: number, y: number, isSpare = false): TableSpec => ({
  code,
  zone: "B",
  x,
  y,
  // 05/12/2026 (a Hưng): phóng to ~20% (46 x 34 -> 55 x 41), migration 0055.
  w: 55,
  h: 41,
  capacity: 4,
  isSpare,
  seating: "none",
})

const C = (code: string, x: number, y: number): TableSpec => ({
  code,
  zone: "C",
  x,
  y,
  // 05/12/2026 (a Hưng): phóng to ~20% (40 x 32 -> 48 x 38), migration 0055.
  // 17/12/2026 (Hưng): giãn Khu C sang chỗ trống bên trái, ô 58 x 40, vẫn hình chữ L nằm ngang.
  w: 58,
  h: 40,
  capacity: 4,
  isSpare: false,
  seating: "none",
})

export const TABLES: TableSpec[] = [
  // Khu A: banquette run along the west wall, mockup pitch 44, + A10 (spare)
  // 08/12/2026 (a Hưng): bỏ bàn A7 khỏi sơ đồ (migration 0056). 29/12/2026: Lễ tân hiện lại được khi cần (0106).
  { ...A("A7", 319), optional: true },
  A("A6", 363),
  A("A5", 407),
  A("A4", 451),
  A("A3", 495),
  A("A2", 539),
  A("A1", 583),
  A("A0", 627, true),
  { code: "A10", zone: "A", x: 111, y: 627, w: 54, h: 34, capacity: 4, isSpare: true, seating: "none" },

  // 17/12/2026 (Design System): cột B3/B4 +18, cột B21–B12 +10 để chia đều khoảng trống Khu B.
  // Khu B: left cluster (B7, B8, B6, B5) and right cluster (B3, B4, B21, B22, B11, B12)
  B("B7", 66, 144),
  B("B8", 37, 191, true),
  B("B6", 96, 191),
  B("B5", 66, 238),
  B("B3", 181, 144),
  B("B4", 181, 200),
  B("B21", 267, 127),
  B("B22", 267, 174),
  B("B11", 267, 223),
  B("B12", 267, 270),

  // Khu C (C4, C5 normal per HU-32)
  C("C4", 131, 28),
  C("C5", 131, 74),
  C("C1", 201, 28),
  C("C2", 271, 28),
  // 29/12/2026: bàn thêm, mặc định ẩn. Đứng cuối để id các bàn khác trong dữ liệu mock không xê dịch.
  { ...C("C3", 271, 74), optional: true },
]

/**
 * Bar seats 1..21. Seats 1-14 run down the LEFT edge of the bar block
 * (14 at the top, 1 at the bottom) and 15-21 along its TOP edge,
 * left to right, so together they wrap the counter.
 */
export const BAR_SEATS: BarSeatSpec[] = [
  { no: 1, x: 156, y: 662 },
  { no: 2, x: 156, y: 638 },
  { no: 3, x: 156, y: 614 },
  { no: 4, x: 156, y: 590 },
  { no: 5, x: 156, y: 566 },
  { no: 6, x: 156, y: 542 },
  { no: 7, x: 156, y: 518 },
  { no: 8, x: 156, y: 494 },
  { no: 9, x: 156, y: 470 },
  { no: 10, x: 156, y: 446 },
  { no: 11, x: 156, y: 422 },
  { no: 12, x: 156, y: 398 },
  { no: 13, x: 156, y: 374 },
  { no: 14, x: 156, y: 350 },
  { no: 15, x: 180, y: 326 },
  { no: 16, x: 209, y: 326 },
  { no: 17, x: 239, y: 326 },
  { no: 18, x: 268, y: 326 },
  { no: 19, x: 297, y: 326 },
  { no: 20, x: 327, y: 326 },
  { no: 21, x: 356, y: 326 },
]

/**
 * Zones. `rects` is the zone's extent, used for zoom-to-zone and for dimming
 * the other zones; it is NO LONGER painted as a tinted block, because the
 * approved mockup has no zone blocks - a zone reads from its label and from
 * the way its tables are grouped. Each rect is the bounding box of that zone's
 * own tables, so zoom-to-zone frames exactly the tables it names.
 */
export const ZONES: ZoneSpec[] = [
  {
    code: "C",
    name: "Khu C",
    rects: [[102, 8, 198, 86]],
    // 17/12/2026: nhãn nhích lên ~15 (2–3 mm), nằm dưới C1 bên phải C5.
    label: { x: 178, y: 80 },
    // Khu C nhận đặt bàn từ migration 0019; HTTP vẫn dùng cờ do server trả về.
    isBookable: true,
    isWaitingArea: false,
  },
  {
    code: "B",
    name: "Khu B",
    rects: [[9, 106, 276, 185]],
    label: { x: 196, y: 263 },
    isBookable: true,
    isWaitingArea: false,
  },
  {
    code: "A",
    name: "Khu A",
    rects: [[16, 302, 122, 342]],
    label: { x: 16, y: 656 }, // 05/12/2026: nhích lên để không sát cặp nút hoàn tác nổi ở góc dưới trái
    isBookable: true,
    isWaitingArea: false,
  },
  { code: "BAR", name: "Quầy Bar", rects: [[146, 316, 220, 358]], label: null, isBookable: true, isWaitingArea: false },
]

/**
 * Special configurations. A combination is not a bookable resource: booking
 * "B1" creates allocations on B11 and B12 sharing one group (db04 §3.4).
 * The A6 long configuration is coded A6L so it never collides with the
 * physical A6 (TABLE-06, db10 seed plan).
 */
export const COMBINATIONS: CombinationSpec[] = [
  { code: "B1", displayName: "B1 (B11 + B12)", members: ["B11", "B12"], pendingConfirmation: true },
  { code: "B2", displayName: "B2 (B21 + B22)", members: ["B21", "B22"], pendingConfirmation: true },
  // 08/12/2026: A7 không phải bàn cố định nên cấu hình này tắt (isActive = false trong dữ liệu).
  { code: "A6L", displayName: "A6 dài (A6 + A7)", members: ["A6", "A7"], pendingConfirmation: true },
]

/** Viền tường ngoài, với cửa vào chừa ở đáy. `s` = hệ số kéo giãn dọc. */
export function outerWallPath(s = 1): string {
  const bottom = stretchPlanY(704, s)
  return `M80 ${bottom} H2 V2 H372 V${bottom} H152`
}

/**
 * Cửa đôi mở vào trong, cộng nét ngưỡng cửa. Khi giãn dọc, bán kính đứng của cung cửa nhân theo `s`
 * để cung vẫn khép đúng vào hai mép tường.
 */
export function entrancePath(s = 1): string {
  const b = stretchPlanY(704, s)
  const t = stretchPlanY(676, s)
  const ry = 28 * s
  return (
    `M88 ${b} V${t} A28 ${ry} 0 0 1 116 ${b} ` +
    `M144 ${b} V${t} A28 ${ry} 0 0 0 116 ${b} ` +
    `M116 ${stretchPlanY(706, s)} V${stretchPlanY(710, s)}`
  )
}

/** Dải quầy bar (bản vẽ gốc: 170, 340, 26 x 334). */
export function barCounterPath(s = 1): string {
  return `M170 ${stretchPlanY(340, s)} H196 V${stretchPlanY(674, s)} H170 Z`
}

export const FIXTURES: FixtureSpec[] = [
  {
    id: "outer-wall",
    kind: "wall",
    // Mockup frame (2, 2, 370 x 702) with the entrance gap on the bottom wall
    // (x 80..152), matching the notch the mockup draws there.
    d: outerWallPath(),
    estimated: true,
  },
  {
    id: "entrance",
    kind: "entrance",
    // Double door swinging into the room, plus the threshold tick.
    d: entrancePath(),
    label: "Lối vào",
    labelAt: { x: 116, y: 718 },
    estimated: true,
  },
  {
    id: "bar-counter",
    kind: "bar-counter",
    // Mockup strip (170, 340, 26 x 334); seats 1-14 to its left, 15-21 above.
    d: barCounterPath(),
    label: "Quầy Bar",
    labelAt: { x: 183, y: 507, rotate: -90 },
    estimated: true,
  },
]

/** Khung "Khách quầy bar": bên phải dãy ghế 1–14, cao đúng dải quầy. */
export const BAR_GUEST_LIST_BOUNDS = { x: 170, y: 340, width: 196, height: 334 } as const

export const venue1: VenueLayout = {
  venueId: 1,
  floorW: FLOOR_W,
  floorH: FLOOR_H,
  wallBounds: WALL_BOUNDS,
  waitlistMarker: WAITLIST_MARKER,
  tables: TABLES,
  barSeats: BAR_SEATS,
  zones: ZONES,
  displayOrder: ["A", "B", "C", "BAR"],
  combinations: COMBINATIONS,
  fixtures: FIXTURES,
  outerWallPath,
  entrancePath,
  // Dải quầy bar (170, 340, 26 x 334) — vật cản cho nhãn tên khách.
  barObstacle: { x: 170, y: 340, width: 26, height: 334 },
  barGuestListBounds: BAR_GUEST_LIST_BOUNDS,
  cancelOnBarGuestList: true,
}
