/** Kiểu và hằng số dùng chung cho sơ đồ bàn của mọi cơ sở. */

export type ZoneCode = string

/** How chairs are drawn around a table top. "none" = no chairs, as the mockup shows. */
export type SeatingStyle = "none" | "banquette" | "pairs-tb" | "pairs-lr" | "four-sides"

/** x/y are the CENTRE of the box, as the renderer and the database expect. */
export interface TableSpec {
  code: string
  zone: ZoneCode
  x: number
  y: number
  w: number
  h: number
  capacity: number
  isSpare: boolean
  seating: SeatingStyle
  /**
   * 29/12/2026: bàn Lễ tân hiện hoặc ẩn khi cần (21GAM: C3, A7; MID9: G4, V8; Blank: N5, N6), mặc định ẩn (máy chủ: `status = 'RETIRED'`).
   * Chỉ vẽ khi máy chủ trả về bàn này; đừng vẽ thẳng từ danh sách ở đây.
   */
  optional?: boolean
  /**
   * Tên ngắn hiện trên ô bàn và trong "Bàn …" thay cho mã, khi mã chỉ là chữ không dấu
   * (Blank: mã `DUNG1` hiện là "Đứng 1"). Mã vẫn dùng ở ô chọn bàn và text Zalo.
   */
  label?: string
}

export interface BarSeatSpec {
  no: number
  x: number
  y: number
}

/** Seat diameter as drawn in the mockup. Vertical pitch is 24, so a 4-unit gap. */
export const BAR_SEAT_SIZE = 20

export interface ZoneSpec {
  code: ZoneCode
  name: string
  /** One or more rectangles [x, y, w, h]. */
  rects: [number, number, number, number][]
  /** Null = no floating label (the bar counter carries its own). */
  label: { x: number; y: number; anchor?: "start" | "end" } | null
  isBookable: boolean
  isWaitingArea: boolean
}

export interface CombinationSpec {
  code: string
  displayName: string
  members: string[]
  /** Pending confirmation of the physical catalogue (BL-04 / BQ3). */
  pendingConfirmation: boolean
}

export type FixtureKind = "wall" | "bar-counter" | "back-bar" | "block" | "entrance" | "sofa"

export interface FixtureSpec {
  id: string
  kind: FixtureKind
  d: string // SVG path in floor units
  label?: string
  labelAt?: { x: number; y: number; rotate?: number }
  /**
   * Cửa (`entrance`) của cơ sở mới: đoạn tường bị khe cửa cắt, để màn Thanh toán (vẽ bằng khung
   * CSS chứ không bằng path) che đúng đoạn đó và ghi "Lối vào". Cơ sở 1 không có, dùng vị trí cũ.
   */
  gap?: Rect
  estimated: boolean
}

export const barSeatCode = (no: number) => `BAR${String(no).padStart(2, "0")}`

/**
 * Neo của phép kéo giãn chiều dọc: viền tường TRÊN. Giãn quanh nó nên mép trên không bao giờ
 * nhúc nhích, chỉ phần dưới dài ra.
 */
export const PLAN_STRETCH_ANCHOR_Y = 2 // = WALL_BOUNDS.y, chung cho mọi cơ sở

/**
 * Dịch một toạ độ y của bản vẽ theo hệ số kéo giãn dọc `s` (1 = bản vẽ gốc).
 * Xem `phonePlanFit`: trên máy cao sơ đồ giãn dọc để lấp kín màn hình mà không phải phóng to ngang.
 */
export function stretchPlanY(y: number, s = 1): number {
  return s === 1 ? y : PLAN_STRETCH_ANCHOR_Y + (y - PLAN_STRETCH_ANCHOR_Y) * s
}


/** Giãn dọc một path chữ nhật "Mx1 y1 Hx2 Vy2 Hx1 Z" (khối có nhãn của sơ đồ mới) theo `s`. */
export function stretchRectPath(d: string, s = 1): string {
  if (s === 1) return d
  return d.replace(/^M(-?[\d.]+) (-?[\d.]+) H(-?[\d.]+) V(-?[\d.]+) H(-?[\d.]+) Z$/, (_m, x1, y1, x2, y2, x3) =>
    `M${x1} ${stretchPlanY(Number(y1), s)} H${x2} V${stretchPlanY(Number(y2), s)} H${x3} Z`,
  )
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Toàn bộ sơ đồ của một cơ sở. Renderer chỉ vẽ những gì khai báo ở đây. */
export interface VenueLayout {
  venueId: number
  floorW: number
  floorH: number
  wallBounds: { x: number; y: number; w: number; h: number }
  waitlistMarker: { x: number; y: number; width: number; height: number; touchHeight: number }
  tables: TableSpec[]
  /**
   * 30/12/2026: sơ đồ lúc các bàn tuỳ chọn đang hiện, khi có bàn phải nhường chỗ (MID9, Blank); chọn bằng `layoutFor`.
   * Chỉ được khác ở bàn, nhãn khu và nút Bàn chờ: tường, cửa, quầy, ô thả huỷ luôn vẽ theo sơ đồ gốc.
   */
  expanded?: VenueLayout
  barSeats: BarSeatSpec[]
  /** Thứ tự mảng = thứ tự khai báo; xem `displayOrder` cho thứ tự hiện trên màn hình. */
  zones: ZoneSpec[]
  /** Thứ tự khu trên tab/bộ lọc/báo cáo; bỏ trống = thứ tự `zones`. */
  displayOrder?: ZoneCode[]
  combinations: CombinationSpec[]
  fixtures: FixtureSpec[]
  outerWallPath: (s?: number) => string
  /** Null = cơ sở không vẽ cửa đôi kiểu cơ sở 1. */
  entrancePath: ((s?: number) => string) | null
  /** Vùng dải quầy bar mà nhãn tên khách phải tránh; null = không có quầy. */
  barObstacle: Rect | null
  /** Khung danh sách "Khách quầy bar"; null = cơ sở không có danh sách này. */
  barGuestListBounds: Rect | null
  /**
   * 17/12/2026 (Hưng chốt): kéo bàn thả vào khung "Khách quầy bar" để huỷ / trả bàn (21GAM). Khung
   * giãn xuống hết vùng quầy lúc đang kéo.
   */
  cancelOnBarGuestList?: boolean
  /**
   * 17/12/2026 (Hưng chốt): ô thả để huỷ cố định theo toạ độ sơ đồ — MID9: chỗ trống dưới D1 (được đè
   * lên lối vào); Blank: khối Bếp mở. Cơ sở không có ô này và không dùng khung quầy bar thì dùng thùng rác.
   */
  cancelZoneRect?: Rect
  /**
   * 27/12/2026: chỗ trống trên sơ đồ dành cho ô Khách đứng (MID9). Ô chỉ hiện khi quán bật Khách đứng, và không phải
   * bàn trong database. Bỏ trống = quán không có ô này.
   */
  standingRect?: Rect
  /**
   * 17/12/2026: nút ☰ nằm đầu dọc nút bên phải thay vì góc trên trái (MID9, để hàng V4–V7 rộng ra).
   */
  menuInDock?: boolean
  /**
   * 22/12/2026: mã bàn nổi bật (MID9: B10, bàn to). Sơ đồ vẽ icon cái bàn cạnh mã; text Zalo ghi
   * `🍾 B10 (BÀN TO)`. Cùng giá trị với `venue_settings.highlight_tables`. Bỏ trống = không có.
   */
  highlightTables?: readonly string[]
  /**
   * 17/12/2026: Bàn chờ và Tìm khách nằm trong dọc nút bên phải thay vì dưới ☰ ở góc trên trái (góc
   * trái của MID9 / Blank sát bàn).
   */
  receptionToolsInDock?: boolean
  /**
   * 20/12/2026: nút tải lại (chỉ hiện khi mở từ "Thêm vào Màn hình chính") nằm cuối dọc nút bên phải
   * thay vì góc dưới bên phải sơ đồ. MID9: góc đó là bàn G3.
   */
  reloadInDock?: boolean
  /**
   * Khung "Khách quầy bar" giữ nguyên chiều cao `barGuestListBounds` trên điện thoại thay vì co theo
   * số khách. MID9 (15/12/2026): khung co lại để trống cả mảng bên phải quầy. Cơ sở 1 giữ cách co.
   */
  barGuestListFill?: boolean
  /**
   * Ghế bar vẽ thành dải chữ nhật có tên khách (như ô bàn) thay vì vòng tròn 20. Kích thước dải.
   * MID9 (15/12/2026): bỏ danh sách "Khách quầy bar", tên khách nằm ngay trên dải ghế.
   */
  barSeatStrip?: { w: number; h: number }
  /**
   * Cách khớp sơ đồ vào điện thoại (`phonePlanFit`). Bỏ trống = cơ sở 1: cách mép 18 px, không nén dọc.
   * - `edgePx`: khoảng từ viền tường tới mép màn hình.
   * - `minStretchY` (< 1): máy thấp được nén dọc tới mức này để viền vẫn sát cả hai mép bên.
   */
  phoneFit?: { edgePx: number; minStretchY: number }
  /**
   * 15/12/2026: ô bàn đủ lớn để chữ và huy hiệu/icon ở bốn góc vẽ to hơn (MID9, Blank). Cơ sở 1 ô
   * nhỏ (~46–56) nên giữ cỡ cũ.
   */
  largeCells?: boolean
  /**
   * Vị trí và kích thước bàn lấy từ file sơ đồ này, không lấy từ database. Các khối cố định (Bếp mở,
   * cửa, quầy) luôn vẽ theo file, nên database chưa nạp lại toạ độ là bàn lệch khỏi khối
   * (Blank 15/12/2026). Cơ sở 1 không bật: toạ độ của nó do migration quản lý.
   */
  ownsTableGeometry?: boolean
}
