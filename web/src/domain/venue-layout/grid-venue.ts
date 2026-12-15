/**
 * Dựng `VenueLayout` dọc cho các cơ sở mới (MID9, Blank) từ toạ độ đặt tay trên lưới.
 *
 * Bản đầu (12/12/2026) xoay thẳng toạ độ đọc từ ảnh vẽ tay, nên giữ cả độ lệch của nét vẽ:
 * cột không thẳng, khoảng cách không đều. Từ 14/12/2026 toạ độ đặt tay: cùng cột cùng x, cùng
 * khu cách đều, và chừa đúng chỗ các nút nổi của màn điện thoại (Lễ tân dùng điện thoại) thay
 * vì chừa một dải lề cứng quanh cả sơ đồ. Cửa vẽ như cơ sở 1: khe trên tường + cửa đôi mở vào.
 */
import {
  BAR_SEAT_SIZE,
  type BarSeatSpec,
  type FixtureSpec,
  type Rect,
  type TableSpec,
  type VenueLayout,
  type ZoneCode,
  type ZoneSpec,
  stretchPlanY,
} from "./types"

/** Cạnh ô bàn mặc định: đủ to để bấm trên điện thoại. */
export const GRID_TABLE = 42

export interface GridTable {
  code: string
  zone: ZoneCode
  /** Tâm ô bàn. */
  x: number
  y: number
  w?: number
  h?: number
  /** Tên ngắn trên ô bàn thay mã (xem `TableSpec.label`). */
  label?: string
  /** Số khách tối đa (cảnh báo "Vượt sức chứa", gợi ý bàn). Mặc định 4. */
  capacity?: number
}

export interface GridBlock {
  id: string
  label: string
  /** Góc trái trên và kích thước. */
  x: number
  y: number
  w: number
  h: number
  /** Giữ chữ nằm ngang dù khối cao (khối đủ rộng cho nhãn). */
  horizontalLabel?: boolean
}

export interface GridVenueOptions {
  venueId: number
  /**
   * Khu theo thứ tự hiển thị. `labelSide: "right"` đặt nhãn khu ở mép phải khối bàn (mặc định mép
   * trái). `labelAt` đặt nhãn khu bằng tay (góc trái, đường chân chữ) khi chỗ mặc định — ngay trên
   * ô cao nhất — bị nút nổi che hay đè lên tường (MID9 15/12/2026).
   */
  zones: { code: string; name: string; labelSide?: "right"; labelAt?: { x: number; y: number; anchor?: "end" } }[]
  tables: GridTable[]
  barSeats: BarSeatSpec[]
  /**
   * Ghế bar vẽ thành dải có tên (rộng x cao), tâm tại (x, y) của từng ghế. Có dải thì không có
   * khung danh sách "Khách quầy bar": tên khách đã nằm trên dải.
   */
  barSeatStrip?: { w: number; h: number }
  /** Dải quầy bar (nhãn tên khách quầy bar tránh nó); null = không có quầy. */
  bar: GridBlock | null
  /** Khối cố định khác có nhãn (Bếp mở…). */
  blocks: GridBlock[]
  /** Khối trong `blocks` nhận thao tác kéo để hủy (xem `VenueLayout.cancelZone`). */
  cancelZone?: { blockId: string; guide: string }
  /** Cửa: khe trên tường trái hoặc phải, từ `y1` tới `y2` (hai cánh bằng nhau). */
  door: { wall: "left" | "right"; y1: number; y2: number }
  /** Tâm nút "Danh sách chờ" (120 x 34). */
  waitlistAt: { x: number; y: number }
}

const WALL_BOUNDS = { x: 2, y: 2, w: 370, h: 702 } as const
const LEFT = WALL_BOUNDS.x
const RIGHT = WALL_BOUNDS.x + WALL_BOUNDS.w
const BOTTOM = WALL_BOUNDS.y + WALL_BOUNDS.h
/** Khe giữa khung "Khách quầy bar" với dải quầy và với tường phải. */
const BAR_LIST_GAP = 6

const rectPath = (b: GridBlock) => `M${b.x} ${b.y} H${b.x + b.w} V${b.y + b.h} H${b.x} Z`

function blockFixture(b: GridBlock): FixtureSpec {
  return {
    id: b.id,
    kind: "block",
    d: rectPath(b),
    label: b.label,
    labelAt: { x: b.x + b.w / 2, y: b.y + b.h / 2, ...(!b.horizontalLabel && b.h > b.w * 1.5 ? { rotate: -90 } : {}) },
    estimated: false,
  }
}

export function gridVenue(o: GridVenueOptions): VenueLayout {
  const tables: TableSpec[] = o.tables.map((t) => ({
    code: t.code,
    zone: t.zone,
    x: t.x,
    y: t.y,
    w: t.w ?? GRID_TABLE,
    h: t.h ?? GRID_TABLE,
    capacity: t.capacity ?? 4,
    isSpare: false,
    seating: "none",
    ...(t.label ? { label: t.label } : {}),
  }))

  const zones: ZoneSpec[] = o.zones.map(({ code, name, labelSide, labelAt }) => {
    const boxes = [
      ...tables.filter((t) => t.zone === code).map((t) => [t.x - t.w / 2, t.y - t.h / 2, t.w, t.h] as const),
      ...(code === "BAR"
        ? o.barSeats.map((s) => {
            const w = o.barSeatStrip?.w ?? BAR_SEAT_SIZE
            const h = o.barSeatStrip?.h ?? BAR_SEAT_SIZE
            return [s.x - w / 2, s.y - h / 2, w, h] as const
          })
        : []),
    ]
    if (!boxes.length) throw new Error(`Khu ${code} không có bàn nào.`)
    const left = Math.min(...boxes.map((b) => b[0]))
    const top = Math.min(...boxes.map((b) => b[1]))
    const right = Math.max(...boxes.map((b) => b[0] + b[2]))
    const bottom = Math.max(...boxes.map((b) => b[1] + b[3]))
    return {
      code,
      name,
      rects: [[left, top, right - left, bottom - top]],
      // Nhãn khu sát mép trên khối bàn, trong khe giữa hai khu; khu BAR mang nhãn trên dải quầy.
      label:
        code === "BAR"
          ? null
          : (labelAt ??
            (labelSide === "right" ? { x: right, y: top - 5, anchor: "end" as const } : { x: left, y: top - 5 })),
      isBookable: true,
      isWaitingArea: false,
    }
  })

  const { wall, y1, y2 } = o.door
  const mid = (y1 + y2) / 2
  const leaf = (y2 - y1) / 2
  const wallX = wall === "left" ? LEFT : RIGHT
  const inward = wall === "left" ? leaf : -leaf

  /** Tường kín, chừa khe cửa. Bắt đầu ở mép khe để nét không đi qua cửa. */
  const outerWallPath = (s = 1): string => {
    const b = stretchPlanY(BOTTOM, s)
    const top = stretchPlanY(y1, s)
    const bottom = stretchPlanY(y2, s)
    return wall === "left"
      ? `M${LEFT} ${top} V${WALL_BOUNDS.y} H${RIGHT} V${b} H${LEFT} V${bottom}`
      : `M${RIGHT} ${top} V${WALL_BOUNDS.y} H${LEFT} V${b} H${RIGHT} V${bottom}`
  }

  /** Cửa đôi mở vào trong như cơ sở 1: mỗi cánh một nét thẳng + cung khép về giữa khe. */
  const entrancePath = (s = 1): string => {
    const top = stretchPlanY(y1, s)
    const bottom = stretchPlanY(y2, s)
    const center = stretchPlanY(mid, s)
    const ry = leaf * s
    const x = wallX + inward
    const [first, second] = wall === "left" ? [1, 0] : [0, 1]
    return (
      `M${wallX} ${top} H${x} A${leaf} ${ry} 0 0 ${first} ${wallX} ${center} ` +
      `M${wallX} ${bottom} H${x} A${leaf} ${ry} 0 0 ${second} ${wallX} ${center}`
    )
  }

  const entrance: FixtureSpec = {
    id: "entrance",
    kind: "entrance",
    d: entrancePath(),
    label: "Lối vào",
    // Chữ dọc theo tường, ngay trong phòng, cạnh hai cánh cửa.
    labelAt: { x: wallX + inward + (wall === "left" ? 12 : -12), y: mid, rotate: wall === "left" ? -90 : 90 },
    gap: { x: wall === "left" ? 0 : RIGHT - 12, y: y1, width: 14, height: y2 - y1 },
    estimated: false,
  }

  const cancelBlock = o.cancelZone && o.blocks.find((b) => b.id === o.cancelZone!.blockId)
  if (o.cancelZone && !cancelBlock) throw new Error(`Không có khối ${o.cancelZone.blockId} để làm ô hủy.`)

  const barObstacle: Rect | null = o.bar ? { x: o.bar.x, y: o.bar.y, width: o.bar.w, height: o.bar.h } : null

  return {
    venueId: o.venueId,
    floorW: 374,
    floorH: 732,
    wallBounds: WALL_BOUNDS,
    waitlistMarker: { ...o.waitlistAt, width: 120, height: 34, touchHeight: 44 },
    tables,
    barSeats: o.barSeats,
    zones,
    combinations: [],
    fixtures: [
      { id: "outer-wall", kind: "wall", d: outerWallPath(), estimated: false },
      entrance,
      ...(o.bar ? [blockFixture(o.bar)] : []),
      ...o.blocks.map(blockFixture),
    ],
    outerWallPath,
    entrancePath,
    barObstacle,
    // Khung "Khách quầy bar" nằm bên phải dải quầy, kéo tới sát tường phải. Khác cơ sở 1 (khung
    // phủ lên dải quầy đã ẩn): ở đây dải quầy vẫn vẽ, phủ lên thì nửa dưới dải thừa ra (15/12/2026).
    barGuestListBounds: barObstacle && !o.barSeatStrip
      ? {
          x: barObstacle.x + barObstacle.width + BAR_LIST_GAP,
          y: barObstacle.y,
          width: RIGHT - BAR_LIST_GAP - (barObstacle.x + barObstacle.width + BAR_LIST_GAP),
          height: barObstacle.height,
        }
      : null,
    ...(o.cancelZone && cancelBlock
      ? {
          cancelZone: {
            x: cancelBlock.x,
            y: cancelBlock.y,
            width: cancelBlock.w,
            height: cancelBlock.h,
            guide: o.cancelZone.guide,
          },
        }
      : {}),
    barGuestListFill: true,
    // 15/12/2026: viền tường sát mép màn hình, chữ và icon góc ô to hơn.
    phoneFit: { edgePx: 6, minStretchY: 0.85 },
    largeCells: true,
    ownsTableGeometry: true,
    ...(o.barSeatStrip ? { barSeatStrip: o.barSeatStrip } : {}),
  }
}
