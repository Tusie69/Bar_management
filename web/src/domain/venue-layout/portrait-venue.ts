/** Dựng một `VenueLayout` dọc từ sơ đồ ngang (xem `portrait.ts`). */
import { type ImagePlan, type Padding, toPortrait } from "./portrait"
import { BAR_SEAT_SIZE, type Rect, type VenueLayout, type ZoneSpec, stretchPlanY } from "./types"

export interface PortraitVenueOptions {
  venueId: number
  source: ImagePlan
  /** Khu theo thứ tự hiển thị; `code` phải khớp `zone` của các spot. */
  zones: { code: string; name: string }[]
  /** Tâm nút "Danh sách chờ" (120 x 34), đặt vào chỗ trống. */
  waitlistAt: { x: number; y: number }
  /** id fixture là dải quầy bar (nhãn tên khách phải tránh); null = không có quầy. */
  barFixtureId: string | null
}

/**
 * Chừa chỗ cho các nút nổi của giao diện điện thoại: dải trên cùng (menu, "Đếm khách"),
 * cột phải (ngày, Chờ, tìm, tin nhắn). Toạ độ bàn chỉ nằm trong phần còn lại.
 */
const PHONE_CHROME_PADDING: Padding = { top: 96, right: 64, bottom: 24, left: 16 }

const WALL_BOUNDS = { x: 2, y: 2, w: 370, h: 702 } as const

/** Tường kín bốn phía: sơ đồ mới vẽ cửa bằng khối "Cửa" chứ không chừa khe ở tường đáy. */
const closedWallPath = (s = 1) => `M2 2 H372 V${stretchPlanY(704, s)} H2 Z`

export function portraitVenue(o: PortraitVenueOptions): VenueLayout {
  const plan = toPortrait(o.source, { padding: PHONE_CHROME_PADDING })
  const zones: ZoneSpec[] = o.zones.map(({ code, name }) => {
    const boxes = [
      ...plan.tables.filter((t) => t.zone === code).map((t) => [t.x - t.w / 2, t.y - t.h / 2, t.w, t.h] as const),
      ...(code === "BAR"
        ? plan.barSeats.map((s) => [s.x - BAR_SEAT_SIZE / 2, s.y - BAR_SEAT_SIZE / 2, BAR_SEAT_SIZE, BAR_SEAT_SIZE] as const)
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
      // Nhãn khu nằm sát mép trên khối bàn; khu BAR mang nhãn trên chính khối quầy.
      label: code === "BAR" ? null : { x: left, y: Math.max(top - 4, 10) },
      isBookable: true,
      isWaitingArea: false,
    }
  })
  const bar = o.barFixtureId ? plan.fixtures.find((f) => f.id === o.barFixtureId) : null
  let barObstacle: Rect | null = null
  if (bar) {
    const nums = [...bar.d.matchAll(/-?\d+/g)].map((m) => Number(m[0]))
    const [x1, y1, x2, y2] = [nums[0]!, nums[1]!, nums[2]!, nums[3]!]
    barObstacle = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
  }
  return {
    venueId: o.venueId,
    floorW: 374,
    floorH: 732,
    wallBounds: WALL_BOUNDS,
    waitlistMarker: { ...o.waitlistAt, width: 120, height: 34, touchHeight: 44 },
    tables: plan.tables,
    barSeats: plan.barSeats,
    zones,
    combinations: [],
    fixtures: [{ id: "outer-wall", kind: "wall", d: closedWallPath(), estimated: false }, ...plan.fixtures],
    outerWallPath: closedWallPath,
    entrancePath: null,
    barObstacle,
    // Như cơ sở 1: khung "Khách quầy bar" phủ lên dải quầy và kéo tới tường phải.
    barGuestListBounds: barObstacle
      ? { x: barObstacle.x, y: barObstacle.y, width: WALL_BOUNDS.x + WALL_BOUNDS.w - barObstacle.x, height: barObstacle.height }
      : null,
  }
}
