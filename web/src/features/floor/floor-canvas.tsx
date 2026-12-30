import { visibleFloorCanvas } from "./visible-floor-groups"
/**
 * FloorCanvas: the 21GAM floorplan rebuilt as SVG from venue-layout.ts.
 * Coordinate space 589 x 754 (the survey image). Pan (drag), zoom (wheel,
 * pinch), fit-to-screen, zoom-to-zone, keyboard focus per table.
 */
import { List } from "lucide-react"
import { PHONE_EDGE_PX, PLAN_BOTTOM, phonePlanFit } from "./phone-plan-fit"
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type SVGProps,
} from "react"
import type {
  AvailabilityStatus,
  FloorGroup,
  FloorTableState,
  SessionNo,
  TableAvailability,
  TableLiveState,
  TableSessionView,
  TableView,
  ZoneView,
} from "@/domain/models"
import {
  BAR_SEAT_SIZE,
  CANCEL_ON_BAR_GUEST_LIST,
  CANCEL_ZONE_RECT,
  FIXTURES,
  FLOOR_H,
  BAR_GUEST_LIST_FILL,
  BAR_SEAT_STRIP,
  isRoundBarSeat,
  FLOOR_W,
  type TableSpec,
  entrancePath,
  outerWallPath,
  stretchPlanY,
  stretchRectPath,
  tableLabel,
  LARGE_CELLS,
  HIGHLIGHT_TABLES,
  STANDING_RECT,
  WALL_BOUNDS,
  layoutFor,
  type ZoneCode,
} from "@/domain/venue-layout"
import { formatHonorificName } from "@/domain/booking-identity"
import { fmtTime } from "@/lib/time"
import { cn } from "@/lib/utils"
import { STATE_META } from "@/components/status-meta"
import { useUi } from "@/state/ui"
import {
  AVAIL_SUB_FONT_SIZE,
  AVAIL_TIME_FONT_SIZE,
  CELL_EMPTY_CODE_FONT_SIZE,
  CELL_INNER_PADDING,
  CLUSTER_CODE_SCALE,
  CLUSTER_CODE_STROKE,
  CLUSTER_OUTLINE_STROKE,
  chromeReserveBoxes,
  computeClusterDecorations,
  type PlanChromeReserves,
  computeTableHitBox,
  computeZoneBounds,
  findGroupRepresentativeId,
  findNearestTableInHitArea,
  fitSvgTextToWidth,
  formatGroupCode,
  cellPhoneDigits,
  getHighlightIconBox,
  getTableCornerGeometry,
  getTableCornerObstacleBoxes,
  hasNote,
  noteBubbleBox,
  noteBubbleHitBox,
  noteCornerBubble,
  reachCornerBubble,
  GUEST_BADGE_HEIGHT,
  GUEST_BADGE_STROKE,
  GUEST_FLAG_META,
  guestBadgeWidth,
  isPhoneLikeGuestName,
  LARGE_CELL_MIN_WIDTH,
  cellStrokeWidth,
  type RectBox,
  MIN_TABLE_HIT_PX,
  resolveBadgeTextColor,
  resolveBarSeatLabelLayout,
  resolveCellCornerIcons,
  resolveRegularCellLabelLayout,
  resolveTableCellTextColor,
  supportedFlags,
  tableCanActivate,
  otherReservedSessionView,
  type GuestFlag,
} from "./floor-visual-rules"
import { NoteBubbleGlyph, NoteBubbleHit, NoteCornerGlyph } from "./note-bubble"
import { resolveReceptionCellLayout, sharedGroupObstacles } from "./reception-cell-layout"
import { TableIcons } from "./table-icons"
import { TurnBadge } from "./turn-badge"
import { StandingTile, type StandingTileProps } from "../social/standing-tile"
import { BarGuestList } from "./bar-guest-list"
import { moveHighlightPlan, shouldDropStalePointers } from "./table-drag"
import { nextOverId, placeDragLabel, releaseTarget, DRAG_TARGET_GRACE_MS } from "./drag-overlay"
import { DROP_VOCAB, type DropPreview, type DropTone } from "./drop-preview"
import { DOUBLE_TAP_MS, resolveTableTap, type LastTap } from "./table-gestures"
import { DEFAULT_BAR_GUEST_LIST_BOUNDS, HAS_BAR_GUEST_LIST } from "./bar-guest-rows"
import { tablesAlongSegment } from "./sweep-select"
import { CancelTrash, CancelZoneRectOverlay } from "./cancel-drop-zone"
import { placeTrash, type PlainRect } from "./trash-placement"

export type CanvasMode = "live" | "availability"

/**
 * Màu của một ô bàn khi người gọi muốn tự quyết, thay cho `STATE_META`.
 *
 * Bốn trường vì đó là đúng bốn thứ một ô bàn cần: viền (và ghế, và badge số
 * khách), nền, chữ, và dòng nhãn nhỏ dưới mã bàn.
 */
export interface FloorCellTone {
  short: string
  color: string
  tint: string
  ink: string
}

const EMPTY_IDS: number[] = []

interface BaseProps {
  exportId?: string
  tables: TableView[]
  zones: ZoneView[]
  mode?: CanvasMode
  states?: Map<number, FloorTableState>
  availability?: Map<number, TableAvailability>
  groups?: FloorGroup[]
  selectedIds?: number[]
  /** Visual-only reception search overlay; never participates in selection or group derivation. */
  searchHighlightedIds?: number[]
  /**
   * 12/12/2026: đang Đổi bàn — bàn cũ (đổi đi). Khi có, sơ đồ nhấp nháy bàn cũ (cam) và các bàn mới
   * trong `selectedIds` (xanh), nối bằng mũi tên chạy từ bàn cũ sang bàn mới.
   */
  moveFromIds?: number[]
  /** When set, only these tables accept taps (pick mode). */
  pickable?: Set<number> | null
  zoneFocus?: ZoneCode | "ALL"
  now: Date
  /** Omit customer names in read-only admin views while keeping operational status and counts. */
  hideGuestNames?: boolean
  /**
   * 20/12/2026 — nút ⭐ Cổ đông (Hưng chốt): bàn có cổ đông sáng viền hoàng kim, các bàn khác mờ đi.
   * Có ở mọi sơ đồ, kể cả sơ đồ chỉ xem của Admin tổng. Rỗng/vắng = tắt.
   */
  goldIds?: number[]
  /**
   * Kích thước thật (px màn hình, tính từ góc trong của tường) của các cụm nút nổi ở góc sơ đồ. Mã cụm
   * bàn né các vùng này để không bị nút che. Vắng = không có nút nổi.
   */
  chromeReservePx?: PlanChromeReserves | null
  /**
   * Tông màu riêng cho từng ô bàn, thay cho bảng màu trạng thái mặc định.
   *
   * Khu vực Phục vụ dùng nó để tô sáu trạng thái lượt khách (mới vào, đang gọi
   * món, chờ đồ…) — một từ vựng khác hẳn `STATE_META`, vốn nói về chỗ ngồi
   * theo cách Lễ tân nhìn. Truyền tông màu vào thay vì thêm nhánh `if` trong
   * canvas: màn Điều phối không đổi một pixel nào, và không có cách nào sửa
   * màu của Phục vụ mà lỡ tay đổi màu của Lễ tân.
   *
   * Chỉ những ô có mặt trong map mới đổi; ô vắng mặt vẽ như mọi màn khác.
   */
  cellTones?: ReadonlyMap<number, FloorCellTone>
  compact?: boolean
  /** Reception/mobile shell: always lock and uniformly fit the whole floor regardless of viewport width. */
  mobileShell?: boolean
  /** Keep the whole-floor width scale when a bottom sheet shortens the canvas. */
  preserveWidthFit?: boolean
  className?: string
  ariaLabel?: string
}

type InteractiveProps = BaseProps & {
  readOnly?: false
  mode: CanvasMode
  selectedIds: number[]
  onTableClick: (tableId: number) => void
  /** Reports a tap on a dimmed table without activating it. */
  onBlockedTableClick?: (tableId: number) => void
  onBackgroundClick?: () => void
  // New optional props for P2 contract
  waitingCount?: number
  onOpenWaitlist?: () => void
  /** 27/12/2026: ô Khách đứng (MID9). Vắng hoặc null = quán đang tắt, không vẽ ô. */
  standing?: StandingTileProps | null
  /**
   * Chrome drawn on top of the plan, given the venue wall's rectangle in screen
   * pixels. Anchoring to the wall (not to the viewport) is what keeps these
   * controls inside the plan on every screen, while they stay real size so the
   * touch targets never shrink with the map.
   */
  planOverlay?: (rect: { left: number; top: number; width: number; height: number }) => ReactNode
  /**
   * 12/12/2026: nhấn giữ một bàn đang có khách/booking rồi kéo thả sang bàn khác để Đổi bàn.
   * Canvas chỉ lo cử chỉ (giữ ~0,45 giây, kéo, thả lên bàn nào); việc đổi bàn là của màn gọi.
   */
  tableDrag?: TableDragHandlers
  /** 13/12/2026: chạm đúp một bàn (chạm đầu vẫn gọi `onTableClick` như thường). */
  onTableDoubleTap?: (tableId: number) => void
  /**
   * 14/12/2026: chạm góc gấp phiên khác trên ô bàn → mở bàn ở phiên đó. Không truyền thì góc gấp chỉ
   * để nhìn, chạm vào vẫn tính là chạm bàn (bảng chi tiết bàn trên máy tính đã liệt kê phiên khác).
   */
  onTableSessionClick?: (tableId: number, sessionNo: SessionNo) => void
  /**
   * 29/12/2026: bàn có ghi chú hiện bong bóng ở phần bên phải ô; chạm vào gọi hàm này thay cho `onTableClick`.
   * Không truyền thì ô bàn y như cũ. Đang chọn bàn (`pickable`, `onTableSweep`) thì bong bóng chỉ để nhìn.
   */
  onOpenNote?: (tableId: number) => void
  /**
   * 13/12/2026: bàn mà chạm đúp có việc để làm. Chạm đầu lên bàn này chờ `DOUBLE_TAP_MS` rồi mới gọi
   * `onTableClick`, để cửa sổ bàn không bật lên che bàn trước khi kịp chạm lần hai. Bàn khác mở ngay.
   */
  tableAcceptsDoubleTap?: (tableId: number) => boolean
  /** 13/12/2026: bàn vừa đặt/mở, nhấp nháy ~2 giây. */
  flashIds?: number[]
  /** 13/12/2026: bàn đã chạm đúp check-in, đang chờ gửi. */
  pendingIds?: number[]
  /** 13/12/2026: Sửa cụm — bàn của cụm đang bị bỏ chọn, sẽ tách ra khi lưu. */
  removedIds?: number[]
  /**
   * 16/12/2026 — chế độ Ghép bàn: chạm vào bàn rồi rê ngón tay qua các bàn khác. Có prop này thì
   * chạm-rồi-di trên một bàn là rê chọn (không di sơ đồ, không kéo bàn); chạm không di vẫn là chạm.
   * `sweptIds`: bàn đã đi qua theo thứ tự, bàn đầu tiên trước. `"end"` khi nhấc tay / huỷ.
   */
  onTableSweep?: (sweptIds: number[], phase: "move" | "end") => void
  /**
   * 26/12/2026 — Thu chung: giữ một bàn đủ lâu thì gọi `onStart`, rồi ngón tay đi tiếp là quẹt chọn qua `onTableSweep`.
   * Có prop này thì chạm-rồi-di khi CHƯA giữ đủ lâu không phải là quẹt chọn. Không dùng cùng `tableDrag`.
   */
  tableHold?: { canStart: (tableId: number) => boolean; onStart: (tableId: number) => void }
}

export interface TableDragHandlers {
  /** Bàn này có kéo đi được không (đang có booking/khách và Lễ tân có quyền đổi bàn). */
  canStart: (tableId: number) => boolean
  /** Thả `fromTableId` lên `toTableId` (khác bàn đang kéo). */
  onDrop: (fromTableId: number, toTableId: number) => void
  /** 14/12/2026: nhãn + màu khi kéo — đúng việc `onDrop` sẽ làm. `overTableId` null = chưa ở trên bàn nào. */
  previewDrop: (fromTableId: number, overTableId: number | null) => DropPreview
  /** 13/12/2026: thả vào chỗ trống trên sơ đồ (không trúng bàn nào). */
  onDropOutside?: (fromTableId: number) => void
  /**
   * Kéo-để-huỷ (13/12/2026; 17/12/2026 đổi thành thùng rác hiện lúc kéo, xem `trash-placement.ts`).
   * `cancelZone` cho biết thả bàn này vào thùng có làm gì không (`armed`) và lời nhắc; `onDropCancel`
   * chạy khi thả vào thùng.
   */
  cancelZone?: (fromTableId: number) => { armed: boolean; hint: string | null }
  onDropCancel?: (fromTableId: number) => void
}

/** Giữ bao lâu thì bắt đầu kéo bàn; ngắn hơn là chạm thường, kéo sớm hơn là cuộn/di sơ đồ. */
export const TABLE_DRAG_HOLD_MS = 300

type ReadOnlyProps = BaseProps & {
  readOnly: true
  onTableClick?: never
  onTableSessionClick?: never
  onOpenNote?: never
  onBlockedTableClick?: never
  onBackgroundClick?: never
  waitingCount?: never
  onOpenWaitlist?: never
  standing?: never
  planOverlay?: never
  tableDrag?: never
  tableHold?: never
}

export type FloorCanvasProps = InteractiveProps | ReadOnlyProps

interface View {
  k: number
  x: number
  y: number
  /**
   * The fitted camera already shows the whole plan inside the viewport, so the
   * SVG must be exactly as tall as the viewport. Without this the slack
   * svgHeight adds below the plan brings back the scrollbar the fit removed.
   * Absent on a camera the user panned or zoomed themselves.
   */
  contained?: boolean
  /**
   * PO 05/12/2026: cả màn hình là sơ đồ quán. Hệ số kéo giãn RIÊNG CHIỀU DỌC của bản vẽ, neo ở
   * viền tường trên, để sơ đồ lấp kín màn hình máy cao. 1 (hoặc vắng) = bản vẽ gốc.
   * Xem `phonePlanFit`.
   */
  stretchY?: number
}

/**
 * Ring around a table the receptionist has picked - for a merge, a move, an
 * assignment. It used to be the same thin grey dashes as the cluster
 * highlight, which on a coloured table top read as nothing at all.
 *
 * Three strokes, outside the table body so none of them hide the state colour:
 * a wide halo in the floor colour to lift the ring off whatever is underneath,
 * the solid primary ring itself, and a faint outer glow so the pick is still
 * obvious when the plan is scaled down on a phone.
 */
function PickedRectRing({ w, h }: { w: number; h: number }) {
  const hw = w / 2
  const hh = h / 2
  return (
    <g data-selection-ring="1" pointerEvents="none">
      <rect
        x={-hw - 6.5}
        y={-hh - 6.5}
        width={w + 13}
        height={h + 13}
        rx={9}
        fill="none"
        stroke="var(--primary)"
        strokeOpacity={0.22}
        strokeWidth={5}
      />
      <rect
        x={-hw - 4.6}
        y={-hh - 4.6}
        width={w + 9.2}
        height={h + 9.2}
        rx={8}
        fill="none"
        stroke="var(--floor)"
        strokeWidth={3.4}
      />
      <rect
        x={-hw - 3}
        y={-hh - 3}
        width={w + 6}
        height={h + 6}
        rx={7}
        fill="none"
        stroke="var(--primary)"
        strokeWidth={2.4}
      />
    </g>
  )
}

/** Same ring for a bar seat. */
function PickedCircleRing({ r }: { r: number }) {
  return (
    <g data-selection-ring="1" pointerEvents="none">
      <circle r={r + 6} fill="none" stroke="var(--primary)" strokeOpacity={0.22} strokeWidth={4.5} />
      <circle r={r + 4.2} fill="none" stroke="var(--floor)" strokeWidth={3} />
      <circle r={r + 2.7} fill="none" stroke="var(--primary)" strokeWidth={2.2} />
    </g>
  )
}

/** Cluster members that are not picked keep the old, quieter dashes. */
function ClusterRectRing({ w, h }: { w: number; h: number }) {
  const hw = w / 2
  const hh = h / 2
  return (
    <rect
      x={-hw - 2.6}
      y={-hh - 2.6}
      width={w + 5.2}
      height={h + 5.2}
      rx={6}
      fill="none"
      stroke="#64748B"
      strokeWidth={1.5}
      strokeDasharray="5 3"
      data-selection-ring="1"
      pointerEvents="none"
    />
  )
}

function ClusterCircleRing({ r }: { r: number }) {
  return (
    <circle
      r={r + 2.8}
      fill="none"
      stroke="#64748B"
      strokeWidth={1.6}
      strokeDasharray="5 3"
      data-selection-ring="1"
      pointerEvents="none"
    />
  )
}

const PAD = 18
/**
 * Slack svgHeight leaves under the plan on desktop so the bottom shadow is not
 * clipped. The desktop fit reserves the same amount, so the two agree and a
 * fitted plan never overflows into a scrollbar.
 */
const CANVAS_BOTTOM_GAP = 28
/**
 * Narrowest the whole-floor plan may be rendered on desktop before fitting it
 * to the height does more harm than the scrollbar it avoids.
 */
const MIN_FIT_MAP_WIDTH = 240

/**
 * Ensure tables and Bar seats use the dimensions the layout declares, even if an
 * HTTP catalog still sends older DB widths. The seat floor is BAR_SEAT_SIZE, not
 * a constant: a hardcoded 24 here silently overrode the declared 18 and left the
 * seats touching, because the seat pitch is 24 as well.
 */
function normalizeTableGeometry(t: TableView, specs: ReadonlyMap<string, TableSpec>): TableView {
  // Ghế dạng dải (MID9): kích thước do sơ đồ quyết định, như ô bàn.
  if (t.kind === "BAR_SEAT" && BAR_SEAT_STRIP) {
    if (t.w === BAR_SEAT_STRIP.w && t.h === BAR_SEAT_STRIP.h) return t
    return { ...t, w: BAR_SEAT_STRIP.w, h: BAR_SEAT_STRIP.h }
  }
  if (t.kind === "BAR_SEAT") {
    if (t.w >= BAR_SEAT_SIZE && t.h >= BAR_SEAT_SIZE) return t
    return { ...t, w: Math.max(t.w, BAR_SEAT_SIZE), h: Math.max(t.h, BAR_SEAT_SIZE) }
  }
  const spec = specs.get(t.code)
  if (!spec) return t
  if (t.w >= spec.w && t.h >= spec.h) return t
  return { ...t, w: Math.max(t.w, spec.w), h: Math.max(t.h, spec.h), seating: t.seating ?? spec.seating }
}

export function FloorCanvas(props: FloorCanvasProps) {
  const isReadOnly = props.readOnly === true
  const hideGuestNames = Boolean(props.hideGuestNames)
  const {
    tables: rawTables,
    zones,
    states: rawStates,
    groups: rawGroups,
    now,
    compact,
    mobileShell,
    preserveWidthFit,
    className,
    ariaLabel,
  } = props
  const { groups, states } = useMemo(() => visibleFloorCanvas(rawGroups ?? [], rawStates), [rawGroups, rawStates])
  const mode: CanvasMode = isReadOnly ? "live" : (props.mode ?? "live")
  const availability = isReadOnly ? undefined : props.availability
  const selectedIds = isReadOnly ? EMPTY_IDS : (props.selectedIds ?? EMPTY_IDS)
  const searchHighlightedIds = isReadOnly ? EMPTY_IDS : (props.searchHighlightedIds ?? EMPTY_IDS)
  const moveFromIds = isReadOnly ? EMPTY_IDS : (props.moveFromIds ?? EMPTY_IDS)
  const pickable = isReadOnly ? null : props.pickable
  const zoneFocus: ZoneCode | "ALL" = isReadOnly ? "ALL" : (props.zoneFocus ?? "ALL")
  const onTableClick = isReadOnly ? undefined : props.onTableClick
  const onTableSessionClick = isReadOnly ? undefined : props.onTableSessionClick
  const onOpenNote = isReadOnly ? undefined : props.onOpenNote
  const onBlockedTableClick = isReadOnly ? undefined : props.onBlockedTableClick
  const onTableDoubleTap = isReadOnly ? undefined : props.onTableDoubleTap
  const tableAcceptsDoubleTap = isReadOnly ? undefined : props.tableAcceptsDoubleTap
  const flashIds = isReadOnly ? EMPTY_IDS : (props.flashIds ?? EMPTY_IDS)
  const goldIds = props.goldIds ?? EMPTY_IDS
  const goldSet = useMemo(() => (goldIds.length ? new Set(goldIds) : null), [goldIds])
  const pendingIds = isReadOnly ? EMPTY_IDS : (props.pendingIds ?? EMPTY_IDS)
  const removedIds = isReadOnly ? EMPTY_IDS : (props.removedIds ?? EMPTY_IDS)
  const onBackgroundClick = isReadOnly ? undefined : props.onBackgroundClick
  const waitingCount = isReadOnly ? undefined : props.waitingCount
  const onOpenWaitlist = isReadOnly ? undefined : props.onOpenWaitlist
  const planOverlay = isReadOnly ? undefined : props.planOverlay
  const tableDrag = isReadOnly ? undefined : props.tableDrag
  const onTableSweep = isReadOnly ? undefined : props.onTableSweep
  const tableHold = isReadOnly ? undefined : props.tableHold
  const allowWaitlist = !isReadOnly && Boolean(onOpenWaitlist)
  const allowPlanOverlay = !isReadOnly && Boolean(planOverlay)

  const selectedTableId = selectedIds[0]

  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const measuredSize = useRef({ w: 0, h: 0 })

  // A phone shows the WHOLE floor fitted to the viewport. While that is the
  // case the camera is locked: no pan, no pinch, no wheel zoom. Lễ tân never
  // has to drag the map, and the plan never jumps back to the top after an
  // action. Zone focus still allows the old free camera.
  const phoneViewport =
    !compact &&
    (Boolean(mobileShell) ||
      size.w <= 480 ||
      (typeof window !== "undefined" && window.innerWidth < 640 && size.w < 640))
  const planLocked = isReadOnly || (phoneViewport && zoneFocus === "ALL")

  /**
   * PO 05/12/2026: cả màn hình là sơ đồ quán. Trên điện thoại máy cao, bản vẽ được kéo giãn RIÊNG
   * CHIỀU DỌC (neo ở viền tường trên) để lấp kín màn hình mà không phải phóng to ngang — xem
   * `phonePlanFit`. Tính TRƯỚC `tables` vì toạ độ bàn phải giãn theo, và tính từ `size` chứ không
   * từ `fitView` để không thành vòng lặp (fitView đọc bounds của chính `tables`).
   */
  const planStretchY = useMemo(() => {
    if (!phoneViewport || zoneFocus !== "ALL" || !size.w || !size.h) return 1
    if (preserveWidthFit && selectedTableId !== undefined) return 1
    return phonePlanFit(size.w, size.h, PLAN_BOTTOM).stretchY
  }, [phoneViewport, zoneFocus, size.w, size.h, preserveWidthFit, selectedTableId])
  const sy = useCallback((y: number) => stretchPlanY(y, planStretchY), [planStretchY])

  /**
   * Bàn và ghế sau khi giãn dọc: y dời theo neo, chiều cao ô nhân theo hệ số (bề ngang giữ nguyên).
   * Chữ trong ô không bị kéo dài vì mỗi ô tự vẽ nội dung quanh tâm của nó, không scale cả nhóm.
   */
  const tables = useMemo(() => {
    const specs = new Map(layoutFor(rawTables.map((t) => t.code)).tables.map((s) => [s.code, s]))
    const normalized = rawTables.map((t) => normalizeTableGeometry(t, specs))
    if (planStretchY === 1) return normalized
    return normalized.map((t) => ({ ...t, y: stretchPlanY(t.y, planStretchY), h: t.h * planStretchY }))
  }, [rawTables, planStretchY])
  /** A manual view only applies to the zone it was made in; otherwise the view is fitted. */
  const [userView, setUserView] = useState<{ zone: string; view: View } | null>(null)
  const [isInteracting, setIsInteracting] = useState(false)
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() => {
    if (typeof window === "undefined") return false
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  })

  const pointers = useRef(
    new Map<number, { startX: number; startY: number; x: number; y: number; dragged: boolean; captured: boolean }>(),
  )
  const gesture = useRef<{
    startX: number
    startY: number
    view: View
    dragging: boolean
    pinchDist?: number
    pinchMid?: { x: number; y: number }
  } | null>(null)
  const suppressNextClick = useRef(false)
  /** 16/12/2026: rê chọn bàn ở chế độ Ghép (`onTableSweep`). `active` khi đã di quá 6px. */
  const sweep = useRef<{
    pointerId: number
    last: { x: number; y: number }
    ids: number[]
    active: boolean
    /** Số bàn đã báo qua `onTableSweep`. */
    reported: number
  } | null>(null)
  /** Nhấn giữ đang chờ đủ thời gian để thành kéo bàn. */
  const dragHold = useRef<{ pointerId: number; fromId: number; timer: number } | null>(null)
  /** Đang kéo một bàn: thả lên `overId` thì Đổi bàn. */
  const dragActive = useRef<{
    pointerId: number
    fromId: number
    overId: number | null
    overCancel?: boolean
    /** 14/12/2026: bàn đích vừa rời còn giữ `DRAG_TARGET_GRACE_MS` (xem `nextOverId`). */
    grace: { id: number | null; leftAt: number | null }
  } | null>(null)
  const graceTimer = useRef<number | null>(null)
  const dragLabelRef = useRef<HTMLDivElement>(null)
  const [dragLabelSize, setDragLabelSize] = useState({ w: 180, h: 32 })
  const lastClient = useRef<{ x: number; y: number } | null>(null)
  const [dragUi, setDragUi] = useState<{
    fromId: number
    overId: number | null
    /** 13/12/2026: ngón tay đang ở trong vùng huỷ. */
    overCancel?: boolean
    x: number
    y: number
    view: { sx: number; sy: number; w: number; h: number }
  } | null>(null)
  const cancelInfo = dragUi && tableDrag?.cancelZone ? tableDrag.cancelZone(dragUi.fromId) : null
  const cancelDropState =
    !dragUi || !tableDrag?.onDropCancel
      ? "off"
      : !dragUi.overCancel
        ? "idle"
        : cancelInfo?.armed
          ? "armed"
          : "blocked"
  // 17/12/2026: chỗ của thùng rác, đo lại mỗi lần bắt đầu kéo một bàn (sơ đồ có thể đã đổi).
  const [trashAt, setTrashAt] = useState<{ rect: PlainRect; scroll: { left: number; top: number } } | null>(null)
  const dragFromId = dragUi && tableDrag?.onDropCancel ? dragUi.fromId : null
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    if (dragFromId === null || !wrap) {
      setTrashAt(null)
      return
    }
    const box = wrap.getBoundingClientRect()
    const local = (r: DOMRect): PlainRect => ({ x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height })
    const obstacles: PlainRect[] = []
    // Bàn, khối trên sơ đồ, khung khách quầy bar…
    wrap.querySelectorAll("[data-table-id], [data-plan-obstacle]").forEach((el) => obstacles.push(local(el.getBoundingClientRect())))
    // …và mọi nút đang nổi trên sơ đồ (menu, ngày, Chờ, +/−, hoàn tác…), kể cả nút nằm ngoài canvas.
    document
      .querySelectorAll('button, a[href], [role="button"], input, textarea, select')
      .forEach((el) => {
        if (el.closest("[data-cancel-zone]")) return
        const r = el.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) return
        if (r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom) return
        obstacles.push(local(r))
      })
    setTrashAt({
      rect: placeTrash({ w: wrap.clientWidth, h: wrap.clientHeight }, obstacles),
      scroll: { left: wrap.scrollLeft, top: wrap.scrollTop },
    })
  }, [dragFromId])
  // 14/12/2026: nhãn + màu khi kéo, từ đúng quyết định lúc thả (vùng huỷ giữ lời nhắc riêng).
  const dragPreview: DropPreview | null = !dragUi
    ? null
    : dragUi.overCancel
      ? { tone: cancelInfo?.armed ? "cancel" : "blocked", text: cancelInfo?.hint ?? "Thả để huỷ", targetIds: [] }
      : (tableDrag?.previewDrop(dragUi.fromId, dragUi.overId) ?? null)
  useEffect(
    () => () => {
      if (dragHold.current) clearTimeout(dragHold.current.timer)
      // Review 14/12/2026: canvas tắt giữa lúc kéo thì bỏ luôn hẹn giờ bàn đích.
      if (graceTimer.current !== null) window.clearTimeout(graceTimer.current)
    },
    [],
  )

  // Listen to zoneRefitTick from useUi to support re-clicking active zone tab (disabled in readOnly mode)
  const zoneRefitTick = useUi((s) => (isReadOnly ? 0 : s.zoneRefitTick))
  const prevZoneRefitTick = useRef(zoneRefitTick)

  useEffect(() => {
    if (prevZoneRefitTick.current !== zoneRefitTick) {
      prevZoneRefitTick.current = zoneRefitTick
      setUserView(null)
    }
  }, [zoneRefitTick])

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)")
    const listener = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches)
    media.addEventListener("change", listener)
    return () => media.removeEventListener("change", listener)
  }, [])

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      const previous = measuredSize.current
      const changed =
        previous.w > 0 && previous.h > 0 && (Math.abs(previous.w - width) >= 1 || Math.abs(previous.h - height) >= 1)
      measuredSize.current = { w: width, h: height }
      if (changed) setUserView(null)
      setSize({ w: width, h: height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    let frame = 0
    const refitWhenVisible = () => {
      if (document.visibilityState === "hidden") return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const el = wrapRef.current
        if (!el) return
        const { width, height } = el.getBoundingClientRect()
        measuredSize.current = { w: width, h: height }
        setSize({ w: width, h: height })
        setUserView(null)
      })
    }
    const onVisibilityChange = () => refitWhenVisible()
    window.addEventListener("focus", refitWhenVisible)
    window.addEventListener("pageshow", refitWhenVisible)
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("focus", refitWhenVisible)
      window.removeEventListener("pageshow", refitWhenVisible)
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [])

  // Camera fit bounds computed from the REAL tables and bar seats coordinates
  const fitView = useMemo<View>(() => {
    if (!size.w || !size.h) return { k: 1, x: 0, y: 0 }
    const isAll = zoneFocus === "ALL"
    const b = computeZoneBounds(tables, zoneFocus, isAll ? 0 : compact ? 12 : 24) ?? {
      x: 0,
      y: 0,
      w: FLOOR_W,
      h: FLOOR_H,
    }

    const isPhone = phoneViewport

    if (preserveWidthFit && selectedTableId !== undefined) {
      // Opening the booking sheet removes more than half of the available
      // height. Fitting both axes again made the whole plan (and its tap
      // targets) collapse. Keep the exact whole-floor width fit used before
      // the sheet opened, then move only the y axis to reveal the picked table.
      const wholeFloor = computeZoneBounds(tables, "ALL", 0) ?? b
      const padH = isPhone ? PHONE_EDGE_PX : 16
      const padV = isPhone ? 6 : CANVAS_BOTTOM_GAP / 2
      const k = (size.w - padH * 2) / wholeFloor.w
      const selected = tables.find((table) => table.id === selectedTableId)
      const centeredY = size.h / 2 - (selected?.y ?? wholeFloor.y + wholeFloor.h / 2) * k
      const topLimit = padV - wholeFloor.y * k
      const bottomLimit = size.h - padV - (wholeFloor.y + wholeFloor.h) * k
      const y =
        wholeFloor.h * k <= size.h - padV * 2
          ? (size.h - wholeFloor.h * k) / 2 - wholeFloor.y * k
          : Math.min(topLimit, Math.max(bottomLimit, centeredY))

      return {
        k,
        x: (size.w - wholeFloor.w * k) / 2 - wholeFloor.x * k,
        y,
        contained: true,
      }
    }

    if (isPhone) {
      if (isAll) {
        // a Hưng chốt 05/12/2026 — sơ đồ luôn vừa trọn màn hình, không bao giờ phải vuốt, một hệ số k
        // cho cả sơ đồ (tỷ lệ và khoảng cách giữa các bàn giữ nguyên):
        // - Máy CAO (dư chiều dọc): viền trái/phải cách mép 3 mm; phần dư KHÔNG để trống nữa mà
        //   nối vào dải sàn trước lối vào, nên tường chạm cả mép trên lẫn mép dưới (PO 05/12/2026).
        // - Máy THẤP (thiếu chiều dọc): viền trên cách mép trên 3 mm, "Lối vào" cách đáy 3 mm,
        //   sơ đồ căn giữa theo chiều ngang (trái/phải được đặc cách, hở hơn 3 mm).
        const fit = phonePlanFit(size.w, size.h, PLAN_BOTTOM)
        return { k: fit.k, x: fit.x, y: fit.y, contained: true, stretchY: fit.stretchY }
      }

      // Zone zoom on phone
      const pad = 8
      const scaleX = (size.w - pad * 2) / b.w
      const scaleY = (size.h - pad * 2) / b.h
      const k = Math.min(scaleX, scaleY)
      const isWidthLimited = scaleX <= scaleY
      return {
        k,
        x: (size.w - b.w * k) / 2 - b.x * k,
        y: isWidthLimited ? pad - b.y * k : (size.h - b.h * k) / 2 - b.y * k,
      }
    }

    // Desktop or tablet mode:
    // Fit on BOTH axes, same as the phone. Fitting width only was written for
    // the older, wider floor; the plan redrawn to the phone mockup is tall and
    // narrow (about 402x732), so a 640px-wide map ran roughly 1170px tall and
    // the lower half of Khu A sat below the fold behind a scrollbar.
    // MAX_MAP_WIDTH still caps the map on a very tall window so it does not
    // stretch into a giant plan, and CANVAS_BOTTOM_GAP matches the slack
    // svgHeight adds below, so the fitted plan never brings the scrollbar back.
    if (!compact && isAll) {
      const padH = 16
      const padV = CANVAS_BOTTOM_GAP / 2
      const MAX_MAP_WIDTH = 640
      const availableWidth = Math.max(320, size.w - padH * 2)
      const targetMapWidth = Math.min(MAX_MAP_WIDTH, availableWidth)
      const fittedK = Math.min(targetMapWidth / b.w, (size.h - padV * 2) / b.h)
      const minK = Math.min(targetMapWidth, MIN_FIT_MAP_WIDTH) / b.w

      if (fittedK >= minK) {
        return {
          k: fittedK,
          x: (size.w - b.w * fittedK) / 2 - b.x * fittedK,
          y: Math.max(padV, (size.h - b.h * fittedK) / 2) - b.y * fittedK,
          contained: true,
        }
      }

      // Short, wide window: fitting the height would shrink the plan below
      // what table numbers and times can be read at. Keep it readable and let
      // the canvas scroll instead, which is what it did before.
      return {
        k: minK,
        x: (size.w - b.w * minK) / 2 - b.x * minK,
        y: padV - b.y * minK,
      }
    }

    const pad = compact ? 6 : PAD
    const k = Math.min((size.w - pad * 2) / b.w, (size.h - pad * 2) / b.h)
    return {
      k,
      x: (size.w - b.w * k) / 2 - b.x * k,
      y: (size.h - b.h * k) / 2 - b.y * k,
    }
  }, [size.w, size.h, zoneFocus, tables, compact, phoneViewport, preserveWidthFit, selectedTableId])

  const view = !planLocked && userView && userView.zone === zoneFocus ? userView.view : fitView
  /**
   * Lấy từ `fitView` chứ không phải `view`: khi người dùng tự kéo/zoom (chỉ xảy ra ngoài chế độ
   * khoá sơ đồ của điện thoại) thì tường không được nhảy về chiều dài gốc giữa chừng.
   */

  const setView = useCallback(
    (next: View | ((v: View) => View)) => {
      setUserView((prev) => {
        const current = prev && prev.zone === zoneFocus ? prev.view : fitView
        return { zone: zoneFocus, view: typeof next === "function" ? next(current) : next }
      })
    },
    [zoneFocus, fitView],
  )

  const baseK = useMemo(() => fitView.k, [fitView.k])

  const zoomBy = useCallback(
    (factor: number, cx = size.w / 2, cy = size.h / 2) => {
      setView((v) => {
        const k = Math.min(baseK * 5, Math.max(baseK * 0.6, v.k * factor))
        const f = k / v.k
        return { k, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f }
      })
    },
    [baseK, size.w, size.h, setView],
  )

  // Wheel zoom: Ctrl+wheel / trackpad pinch zooms; regular wheel allows natural vertical scrolling of the map
  useEffect(() => {
    const el = wrapRef.current
    if (!el || compact || planLocked || isReadOnly) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const rect = el.getBoundingClientRect()
        zoomBy(Math.exp(-e.deltaY * 0.0016), e.clientX - rect.left, e.clientY - rect.top)
      }
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [zoomBy, compact, planLocked, isReadOnly])

  const local = (e: React.PointerEvent) => {
    const rect = wrapRef.current!.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  const canMoveCamera = !isReadOnly && !compact && !planLocked

  const capturePointer = (pointerId: number) => {
    const entry = pointers.current.get(pointerId)
    if (!entry || entry.captured) return
    try {
      wrapRef.current?.setPointerCapture?.(pointerId)
      entry.captured = true
    } catch {
      // Ignore synthetic/inactive pointer capture errors
    }
  }

  const removePointer = (pointerId: number, suppressIfDragged: boolean, upEvent?: React.PointerEvent) => {
    const entry = pointers.current.get(pointerId)
    if (!entry) return
    pointers.current.delete(pointerId)
    let wasDragged = Boolean(gesture.current?.dragging) || entry.dragged
    if (upEvent && !wasDragged) {
      const pt = local(upEvent)
      if (Math.hypot(pt.x - entry.startX, pt.y - entry.startY) > 6) {
        wasDragged = true
      }
    }
    if (suppressIfDragged && wasDragged) {
      suppressNextClick.current = true
    }
    if (pointers.current.size === 0) {
      gesture.current = null
      setIsInteracting(false)
    } else if (pointers.current.size === 1) {
      const [p] = [...pointers.current.values()]
      gesture.current = {
        startX: wasDragged ? p.x : p.startX,
        startY: wasDragged ? p.y : p.startY,
        view,
        dragging: wasDragged || p.dragged,
      }
    }
  }

  /** Điểm nằm trên vùng sơ đồ (thả ra ngoài, lên thanh công cụ, không tính là thả vào chỗ trống). */
  const insideCanvas = (clientX: number, clientY: number): boolean => {
    const r = wrapRef.current?.getBoundingClientRect()
    return !!r && clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom
  }

  /**
   * Ngón tay đang ở trong thùng rác (17/12/2026). Nới thêm một chút quanh thùng: đầu ngón tay che
   * mất thùng nên Lễ tân hay thả sát mép.
   */
  const cancelZoneAtClient = (clientX: number, clientY: number): boolean => {
    if (!tableDrag?.onDropCancel) return false
    const zone = wrapRef.current?.querySelector("[data-cancel-zone]")
    const r = zone?.getBoundingClientRect()
    const slop = 10
    return (
      !!r &&
      r.width > 0 &&
      clientX >= r.left - slop &&
      clientX <= r.right + slop &&
      clientY >= r.top - slop &&
      clientY <= r.bottom + slop
    )
  }

  const tableAtClient = (clientX: number, clientY: number): number | null => {
    const svgEl = svgRef.current
    if (!svgEl || view.k <= 0) return null
    const rect = svgEl.getBoundingClientRect()
    const svgX = (clientX - rect.left - view.x) / view.k
    const svgY = (clientY - rect.top - view.y) / view.k
    return findNearestTableInHitArea(tables, svgX, svgY, minHitSvg, focusZone)?.id ?? null
  }

  /** Điểm trên sơ đồ (toạ độ của `tables`) dưới ngón tay. */
  const planPointAtClient = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || view.k <= 0) return null
    return { x: (clientX - rect.left - view.x) / view.k, y: (clientY - rect.top - view.y) / view.k }
  }

  const sweepableTables = () => (pickable ? tables.filter((t) => pickable.has(t.id)) : tables)

  /** Kết thúc lượt rê chọn: báo `"end"` nếu đã rê thật, nhả tay không tính là chạm. */
  const endSweep = (pointerId?: number) => {
    const sw = sweep.current
    if (!sw || (pointerId !== undefined && sw.pointerId !== pointerId)) return
    sweep.current = null
    if (!sw.active) return
    suppressNextClick.current = true
    onTableSweep?.(sw.ids, "end")
  }

  /** Toạ độ trong khung cuộn của canvas, cho nhãn kéo (absolute) bám đúng ngón tay. */
  const overlayPoint = (clientX: number, clientY: number) => {
    const el = wrapRef.current
    if (!el) return { x: 0, y: 0, view: { sx: 0, sy: 0, w: 0, h: 0 } }
    const rect = el.getBoundingClientRect()
    return {
      x: clientX - rect.left + el.scrollLeft,
      y: clientY - rect.top + el.scrollTop,
      // 14/12/2026: phần khung đang thấy, để nhãn kéo nằm trọn trong đó (`placeDragLabel`).
      view: { sx: el.scrollLeft, sy: el.scrollTop, w: el.clientWidth, h: el.clientHeight },
    }
  }

  const cancelDragHold = () => {
    if (!dragHold.current) return
    clearTimeout(dragHold.current.timer)
    dragHold.current = null
  }

  const endTableDrag = () => {
    clearGraceTimer()
    cancelDragHold()
    if (!dragActive.current) return
    dragActive.current = null
    setDragUi(null)
  }

  const armTableDrag = (pointerId: number, clientX: number, clientY: number) => {
    if (!tableDrag) return
    const fromId = tableAtClient(clientX, clientY)
    if (fromId === null || !tableDrag.canStart(fromId)) return
    lastClient.current = { x: clientX, y: clientY }
    const timer = window.setTimeout(() => {
      dragHold.current = null
      const entry = pointers.current.get(pointerId)
      if (!entry || entry.dragged || gesture.current?.dragging || pointers.current.size !== 1) return
      beginTableDrag(pointerId, fromId)
    }, TABLE_DRAG_HOLD_MS)
    dragHold.current = { pointerId, fromId, timer }
  }

  const armTableHold = (pointerId: number, clientX: number, clientY: number) => {
    const fromId = tableAtClient(clientX, clientY)
    if (!tableHold || fromId === null || !tableHold.canStart(fromId)) return
    lastClient.current = { x: clientX, y: clientY }
    const timer = window.setTimeout(() => {
      dragHold.current = null
      const entry = pointers.current.get(pointerId)
      const at = lastClient.current && planPointAtClient(lastClient.current.x, lastClient.current.y)
      if (!entry || !at || entry.dragged || gesture.current?.dragging || pointers.current.size !== 1) return
      entry.dragged = true
      sweep.current = { pointerId, last: at, ids: [fromId], active: true, reported: 1 }
      capturePointer(pointerId)
      navigator.vibrate?.(12)
      tableHold.onStart(fromId)
    }, TABLE_DRAG_HOLD_MS)
    dragHold.current = { pointerId, fromId, timer }
  }

  /** Từ đây con trỏ kéo bàn, không di sơ đồ; nhả ra cũng không tính là chạm. */
  const beginTableDrag = (pointerId: number, fromId: number) => {
    const entry = pointers.current.get(pointerId)
    if (!entry) return
    cancelDragHold()
    entry.dragged = true
    if (gesture.current) gesture.current.dragging = false
    dragActive.current = { pointerId, fromId, overId: null, grace: { id: null, leftAt: null } }
    capturePointer(pointerId)
    navigator.vibrate?.(12)
    const at = lastClient.current ?? { x: entry.x, y: entry.y }
    setDragUi({ fromId, overId: null, ...overlayPoint(at.x, at.y) })
  }

  const onPointerDownCapture = (e: React.PointerEvent) => {
    if (isReadOnly) return
    if (pointers.current.size === 0 || shouldDropStalePointers(pointers.current.size, e)) {
      suppressNextClick.current = false
    }
  }

  /** Bỏ mọi ngón canvas còn giữ (kèm kéo bàn đang chờ/đang kéo) — xem `shouldDropStalePointers`. */
  const resetPointers = () => {
    endTableDrag()
    pointers.current.clear()
    gesture.current = null
    setIsInteracting(false)
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (isReadOnly) return
    if (shouldDropStalePointers(pointers.current.size, e)) resetPointers()
    const pt = local(e)
    const multiTouch = pointers.current.size >= 1
    pointers.current.set(e.pointerId, {
      startX: pt.x,
      startY: pt.y,
      x: pt.x,
      y: pt.y,
      dragged: multiTouch,
      captured: false,
    })
    const pts = [...pointers.current.values()]
    if (pts.length === 1) {
      gesture.current = { startX: pt.x, startY: pt.y, view, dragging: false }
      const startId = onTableSweep && !tableHold ? tableAtClient(e.clientX, e.clientY) : null
      const startAt = startId === null ? null : planPointAtClient(e.clientX, e.clientY)
      if (startId !== null && startAt && (!pickable || pickable.has(startId))) {
        sweep.current = { pointerId: e.pointerId, last: startAt, ids: [startId], active: false, reported: 0 }
      } else if (tableHold) {
        armTableHold(e.pointerId, e.clientX, e.clientY)
      } else {
        armTableDrag(e.pointerId, e.clientX, e.clientY)
      }
    } else if (pts.length === 2) {
      // Ngón thứ hai: là chụm/zoom, không kéo bàn hay rê chọn nữa.
      endSweep()
      endTableDrag()
      for (const [id, entry] of pointers.current) {
        entry.dragged = true
        capturePointer(id)
      }
      const [a, b] = pts
      gesture.current = {
        startX: 0,
        startY: 0,
        view,
        dragging: true,
        pinchDist: Math.hypot(a.x - b.x, a.y - b.y),
        pinchMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      }
      if (canMoveCamera) setIsInteracting(true)
    }
  }

  const clearGraceTimer = () => {
    if (graceTimer.current === null) return
    window.clearTimeout(graceTimer.current)
    graceTimer.current = null
  }

  /**
   * 14/12/2026: bàn đích của lượt kéo. Lướt qua khe giữa hai bàn thì giữ bàn cũ `DRAG_TARGET_GRACE_MS`
   * (nhãn không giật); hết hạn mà ngón tay vẫn đứng trong khe thì tự về "chưa chọn bàn".
   */
  const trackDragTarget = (
    drag: NonNullable<typeof dragActive.current>,
    hovered: number | null,
    overCancel: boolean,
    now: number,
    pointerType: string,
  ) => {
    const target = hovered !== null && hovered !== drag.fromId ? hovered : null
    // Chuột không có khoảng giữ (xem `releaseTarget`): nhãn đổi ngay theo con trỏ, khớp lúc thả.
    drag.grace = overCancel
      ? { id: null, leftAt: null }
      : pointerType === "mouse"
        ? { id: target, leftAt: null }
        : nextOverId(drag.grace, target, now)
    drag.overId = drag.grace.id
    clearGraceTimer()
    if (drag.grace.leftAt === null) return
    graceTimer.current = window.setTimeout(() => {
      graceTimer.current = null
      const current = dragActive.current
      if (current !== drag) return
      current.grace = nextOverId(current.grace, null, now + DRAG_TARGET_GRACE_MS)
      current.overId = current.grace.id
      setDragUi((ui) => (ui ? { ...ui, overId: current.overId } : ui))
    }, DRAG_TARGET_GRACE_MS)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const entry = pointers.current.get(e.pointerId)
    if (!entry || !gesture.current) return
    lastClient.current = { x: e.clientX, y: e.clientY }
    const drag = dragActive.current
    if (drag && drag.pointerId === e.pointerId) {
      // Vùng huỷ nằm đè lên sơ đồ: trong khung thì không tính là đang trỏ vào bàn nào.
      const overCancel = cancelZoneAtClient(e.clientX, e.clientY)
      const hovered = overCancel ? null : tableAtClient(e.clientX, e.clientY)
      trackDragTarget(drag, overCancel ? null : hovered, overCancel, e.timeStamp, e.pointerType)
      drag.overCancel = overCancel
      setDragUi({ fromId: drag.fromId, overId: drag.overId, overCancel, ...overlayPoint(e.clientX, e.clientY) })
      return
    }
    const sw = sweep.current
    if (sw && sw.pointerId === e.pointerId) {
      const at = local(e)
      if (!sw.active) {
        if (Math.hypot(at.x - entry.startX, at.y - entry.startY) <= 6) return
        sw.active = true
        entry.dragged = true
        capturePointer(e.pointerId)
      }
      const to = planPointAtClient(e.clientX, e.clientY)
      if (!to) return
      for (const id of tablesAlongSegment(sweepableTables(), sw.last, to)) if (!sw.ids.includes(id)) sw.ids.push(id)
      sw.last = to
      // Báo khi vừa bắt đầu rê (bàn đầu tiên) và mỗi khi đi qua thêm bàn mới.
      if (sw.ids.length !== sw.reported) {
        sw.reported = sw.ids.length
        onTableSweep?.([...sw.ids], "move")
      }
      return
    }
    const pt = local(e)
    entry.x = pt.x
    entry.y = pt.y
    const pts = [...pointers.current.values()]
    const g = gesture.current
    if (pts.length >= 2 && g.pinchDist && g.pinchMid) {
      if (!canMoveCamera) return
      const [a, b] = pts
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const k = Math.min(baseK * 5, Math.max(baseK * 0.6, g.view.k * (dist / g.pinchDist)))
      const f = k / g.view.k
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      setView({ k, x: mid.x - (g.pinchMid.x - g.view.x) * f, y: mid.y - (g.pinchMid.y - g.view.y) * f })
      return
    }
    const dx = pt.x - g.startX
    const dy = pt.y - g.startY
    if (!g.dragging && Math.hypot(dx, dy) > 6) {
      // Feedback 12/12/2026: chuột không cần giữ chờ. Nhấn lên bàn có khách/booking rồi di chuột là kéo
      // bàn ngay (muốn di sơ đồ thì kéo chỗ trống). Cảm ứng vẫn phải giữ, vì một ngón còn dùng để cuộn.
      const hold = dragHold.current
      if (tableDrag && e.pointerType === "mouse" && hold && hold.pointerId === e.pointerId && pts.length === 1) {
        beginTableDrag(e.pointerId, hold.fromId)
        const hovered = tableAtClient(e.clientX, e.clientY)
        if (dragActive.current) trackDragTarget(dragActive.current, hovered, false, e.timeStamp, e.pointerType)
        setDragUi({ fromId: hold.fromId, overId: dragActive.current?.overId ?? null, ...overlayPoint(e.clientX, e.clientY) })
        return
      }
      // Di tay trước khi giữ đủ lâu: đây là cuộn/di sơ đồ, không phải kéo bàn.
      cancelDragHold()
      g.dragging = true
      entry.dragged = true
      if (canMoveCamera) setIsInteracting(true)
      capturePointer(e.pointerId)
    }
    if (g.dragging && canMoveCamera) {
      setView({ k: g.view.k, x: g.view.x + dx, y: g.view.y + dy })
    }
  }

  /**
   * Lưới an toàn: nhả tay ở chỗ khác (sự kiện không tới canvas) vẫn dọn ngón đó khỏi bộ đếm, để
   * canvas không tưởng còn một ngón đang chạm. Canvas tự xử lý trước (React nghe ở gốc ứng dụng,
   * trước `window`), nên ở đây chỉ còn những ngón nó bỏ sót.
   */
  const releaseElsewhere = useRef<(pointerId: number) => void>(() => {})
  useEffect(() => {
    releaseElsewhere.current = (pointerId) => {
      if (!pointers.current.has(pointerId)) return
      endSweep(pointerId)
      if (dragActive.current?.pointerId === pointerId || dragHold.current?.pointerId === pointerId) endTableDrag()
      removePointer(pointerId, false)
    }
  })
  useEffect(() => {
    if (isReadOnly) return
    const release = (event: PointerEvent) => releaseElsewhere.current(event.pointerId)
    window.addEventListener("pointerup", release)
    window.addEventListener("pointercancel", release)
    return () => {
      window.removeEventListener("pointerup", release)
      window.removeEventListener("pointercancel", release)
    }
  }, [isReadOnly])

  const onPointerUpCapture = (e: React.PointerEvent) => {
    const drag = dragActive.current
    if (drag && drag.pointerId === e.pointerId) {
      const overCancel = cancelZoneAtClient(e.clientX, e.clientY)
      const hovered = overCancel ? null : tableAtClient(e.clientX, e.clientY)
      // Thả trong khe ngay sau khi rời bàn: thả lên bàn mà nhãn vừa báo (nhãn không nói khác việc sẽ làm).
      trackDragTarget(drag, hovered, overCancel, e.timeStamp, e.pointerType)
      const overId = overCancel
        ? null
        : releaseTarget(drag.grace, hovered !== null && hovered !== drag.fromId ? hovered : null, e.pointerType)
      endTableDrag()
      suppressNextClick.current = true
      if (overCancel) tableDrag?.onDropCancel?.(drag.fromId)
      else if (overId !== null) tableDrag?.onDrop(drag.fromId, overId)
      else if (hovered === null && overId === null && insideCanvas(e.clientX, e.clientY))
        tableDrag?.onDropOutside?.(drag.fromId)
    } else if (dragHold.current?.pointerId === e.pointerId) {
      cancelDragHold()
    }
    endSweep(e.pointerId)
    removePointer(e.pointerId, true, e)
  }

  const onPointerCancelCapture = (e: React.PointerEvent) => {
    endSweep(e.pointerId)
    endTableDrag()
    removePointer(e.pointerId, false)
  }

  const onLostPointerCapture = (e: React.PointerEvent) => {
    if (e.target !== e.currentTarget) return
    endSweep(e.pointerId)
    endTableDrag()
    removePointer(e.pointerId, false)
  }

  const onPointerLeave = (e: React.PointerEvent) => {
    const entry = pointers.current.get(e.pointerId)
    if (!entry) return
    const hasCapture = wrapRef.current?.hasPointerCapture?.(e.pointerId)
    if (entry.captured && hasCapture !== false) return
    removePointer(e.pointerId, false)
  }

  const selected = useMemo(() => new Set(selectedIds), [selectedIds])
  const searchHighlighted = useMemo(() => new Set(searchHighlightedIds), [searchHighlightedIds])
  const highlighted = useMemo(() => {
    if (mode !== "live" || selectedIds.length === 0) return new Set<number>()
    const set = new Set(selectedIds)
    for (const sid of selectedIds) {
      const g = groups.find((group) => group.tableIds?.includes(sid))
      if (g) {
        for (const id of g.tableIds) set.add(id)
      }
      if (states) {
        const fs = states.get(sid)
        if (fs?.claim?.tableIds) {
          for (const id of fs.claim.tableIds) set.add(id)
        }
      }
    }
    return set
  }, [groups, mode, selectedIds, states])
  const tableGroupMap = useMemo(() => {
    const map = new Map<number, FloorGroup>()
    for (const g of groups) {
      for (const id of g.tableIds) {
        const claim = states?.get(id)?.claim
        if (claim?.groupId === g.id || !map.has(id)
          || (!claim && g.version !== undefined)) map.set(id, g)
      }
    }
    return map
  }, [groups, states])
  const tableById = useMemo(() => new Map(tables.map((t) => [t.id, t])), [tables])

  const lastTap = useRef<LastTap>(null)
  // Chạm đầu lên bàn nhận chạm đúp: hoãn `onTableClick`, chạm lần hai trong hạn thì huỷ và chạm đúp.
  const deferredClick = useRef<number | null>(null)
  const latestTableClick = useRef(onTableClick)
  useEffect(() => {
    latestTableClick.current = onTableClick
  }, [onTableClick])
  const cancelDeferredClick = () => {
    if (deferredClick.current === null) return
    window.clearTimeout(deferredClick.current)
    deferredClick.current = null
  }
  useEffect(() => cancelDeferredClick, [])
  const handleTable = (id: number) => {
    if (isReadOnly || !onTableClick) return
    if (!tableCanActivate(id, pickable, selected)) {
      onBlockedTableClick?.(id)
      return
    }
    cancelDeferredClick()
    const tap = resolveTableTap(lastTap.current, id, performance.now(), !!onTableDoubleTap)
    lastTap.current = tap.last
    if (tap.action === "double") {
      onTableDoubleTap!(id)
      return
    }
    if (onTableDoubleTap && tableAcceptsDoubleTap?.(id)) {
      deferredClick.current = window.setTimeout(() => {
        deferredClick.current = null
        latestTableClick.current?.(id)
      }, DOUBLE_TAP_MS)
      return
    }
    onTableClick(id)
  }

  const handleTableSession = (id: number, sessionNo: SessionNo) => {
    if (!onTableSessionClick) return
    cancelDeferredClick()
    lastTap.current = null
    onTableSessionClick(id, sessionNo)
  }

  const notesOpen = Boolean(onOpenNote) && !pickable && !onTableSweep
  const handleNote = (id: number) => {
    cancelDeferredClick()
    lastTap.current = null
    onOpenNote?.(id)
  }

  const zoneOf = useMemo(() => new Map(zones.map((z) => [z.code, z])), [zones])
  const focusZone = zoneFocus === "ALL" ? null : zoneFocus
  const isAllZone = zoneFocus === "ALL"

  // Waitlist marker: a fixed slot declared with the layout, not derived from the
  // tables. The plan is packed tightly now, so the only reliable way to keep the
  // marker off every table (badges and corner icons included) is to place it by
  // hand in the gap between Khu B and Khu A and check it against the layout test.
  // Nút "Chờ" neo trong không gian sơ đồ nên phải giãn theo bản vẽ, để nó giữ đúng chỗ so với khu C.
  // 29/12/2026: 21GAM chỉ còn 68 đơn vị bên phải C3, nên chữ rút còn "Chờ"; vùng chạm giữ nguyên 44.
  // 30/12/2026: MID9, Blank có bàn tuỳ chọn; lúc hiện thì nhãn khu và nút này nhường chỗ.
  const layout = useMemo(() => layoutFor(tables.map((t) => t.code)), [tables])
  const marker = layout.waitlistMarker
  const waitlistNarrow = marker.width < 100
  const waitlistPos = useMemo(() => ({ ...marker, y: sy(marker.y) }), [marker, sy])

  // Single representative member ID per multi-table booking or group (K1 Section 7: one guest badge per group)
  const groupRepresentativeMap = useMemo(() => {
    const repMap = new Map<number, boolean>()
    const processedGroups = new Set<string>()

    for (const g of groups) {
      if (g.tableIds && g.tableIds.length > 1) {
        const key = [...g.tableIds].sort((a, b) => a - b).join(",")
        if (!processedGroups.has(key)) {
          processedGroups.add(key)
          const memberTables = g.tableIds.map((id) => tableById.get(id)).filter((t): t is TableView => !!t)
          const repId = findGroupRepresentativeId(memberTables)
          for (const id of g.tableIds) {
            repMap.set(id, id === repId)
          }
        }
      }
    }

    if (states) {
      for (const fs of states.values()) {
        const claimIds = fs?.claim?.tableIds
        if (claimIds && claimIds.length > 1) {
          const key = [...claimIds].sort((a, b) => a - b).join(",")
          if (!processedGroups.has(key)) {
            processedGroups.add(key)
            const memberTables = claimIds.map((id) => tableById.get(id)).filter((t): t is TableView => !!t)
            const repId = findGroupRepresentativeId(memberTables)
            for (const id of claimIds) {
              repMap.set(id, id === repId)
            }
          }
        }
      }
    }

    return repMap
  }, [groups, states, tableById])

  /**
   * One outline around every cluster of two or more tables.
   *
   * A finished cluster used to look like ordinary tables side by side: the
   * only mark was the group code in a corner of one cell, which disappears at
   * arm's length. The receptionist could not tell from across the room that
   * B5, B6, B7 and B8 are one party's table.
   *
   * The box is the bounding box of the members plus a small margin, drawn
   * behind the tables so it never hides a status colour, a badge or an icon.
   * Clusters are adjacent by construction, so the box does not swallow
   * unrelated tables.
   */
  const chromeReserves = props.chromeReservePx ?? null
  /** Ô Khách đứng sau khi giãn dọc; null = không vẽ. */
  const hasStanding = !!props.standing
  const standingRect = useMemo(
    () =>
      hasStanding && STANDING_RECT
        ? { ...STANDING_RECT, y: sy(STANDING_RECT.y), height: STANDING_RECT.height * planStretchY }
        : null,
    [hasStanding, sy, planStretchY],
  )
  const reservedBoxes = useMemo(
    () => [
      ...(chromeReserves ? chromeReserveBoxes(chromeReserves, view.k, planStretchY) : []),
      ...(standingRect
        ? [
            {
              left: standingRect.x,
              top: standingRect.y,
              right: standingRect.x + standingRect.width,
              bottom: standingRect.y + standingRect.height,
            },
          ]
        : []),
    ],
    [chromeReserves, view.k, planStretchY, standingRect],
  )
  const clusterOutlines = useMemo(
    () =>
      computeClusterDecorations({
        tables,
        groups,
        states,
        mode,
        groupRepresentativeMap,
        tableById,
        includeWaitlistMarker: Boolean(allowWaitlist && isAllZone),
        stretchY: planStretchY,
        reservedBoxes,
      }),
    [allowWaitlist, groups, groupRepresentativeMap, isAllZone, mode, states, tableById, tables, planStretchY, reservedBoxes],
  )
  const clusterMaskId = useId()
  const tableClusterPadMap = useMemo(() => {
    const map = new Map<number, number>()
    for (const c of clusterOutlines) {
      if (c.isBar) continue
      for (const id of c.memberIds) {
        const prev = map.get(id)
        map.set(id, prev === undefined ? c.pad : Math.min(prev, c.pad))
      }
    }
    return map
  }, [clusterOutlines])

  const groupObstacleMap = useMemo(() => {
    if (!LARGE_CELLS || !states) return null
    return sharedGroupObstacles(
      tables,
      (id) => states.get(id)?.claim?.tableIds,
      (id) => {
        const t = tableById.get(id)
        const fs = states.get(id)
        if (!t) return []
        return largeCellObstacles(t, fs, {
          isAnchor: groupRepresentativeMap.get(id) ?? true,
          turnCount: fs?.seatedTurnCount ?? tableGroupMap.get(id)?.seatedTurnCount,
          clusterPad: tableClusterPadMap.get(id),
        })
      },
    )
  }, [groupRepresentativeMap, states, tableById, tableClusterPadMap, tableGroupMap, tables])

  const noteHitBoxes = useMemo(() => {
    if (!notesOpen || !states) return null
    const out = new Map<number, RectBox>()
    for (const t of tables) if (hasNote(states.get(t.id)?.claim?.note)) out.set(t.id, noteBubbleHitBox(t, tables))
    return out
  }, [notesOpen, states, tables])

  // Zone tracking chip state (Item 2b)
  const isZoomed = userView !== null && Math.abs(userView.view.k - baseK) > 0.05
  const isZoneActive = zoneFocus !== "ALL"
  // While picking a table for a booking the zone is focused on purpose, so the
  // "Đang theo dõi" chip would only cover the tables being aimed at.
  const showTrackingChip = !isReadOnly && (isZoneActive || isZoomed) && mode !== "availability"

  const zoneLabel =
    zoneFocus === "A"
      ? "Khu A"
      : zoneFocus === "B"
        ? "Khu B"
        : zoneFocus === "C"
          ? "Khu C"
          : zoneFocus === "BAR"
            ? "Bar"
            : "Sơ đồ"

  const handleResetToAll = () => {
    setUserView(null)
    if (!isReadOnly) {
      useUi.getState().setZone("ALL")
    }
  }

  const isPhone = phoneViewport
  const minHitSvg = !isReadOnly && view.k > 0 ? Math.ceil((MIN_TABLE_HIT_PX / view.k) * 100) / 100 : MIN_TABLE_HIT_PX
  // When the plan is fitted to the viewport the SVG must not grow past it:
  // any extra height brings the vertical scrollbar straight back.
  const neededHeight = isAllZone ? Math.ceil(FLOOR_H * view.k + (isPhone ? 4 : CANVAS_BOTTOM_GAP)) : size.h
  const svgHeight = planLocked || view.contained ? size.h : Math.max(size.h, neededHeight)
  /**
   * Hiệu ứng trượt khi đổi khung nhìn. 12/12/2026 (iPhone 13 Pro Max, iPhone X): danh sách khách
   * quầy bar là lớp HTML phủ NGOÀI SVG, đặt theo `view`. Trước đây chỉ nhóm SVG có hiệu ứng 320ms,
   * lớp HTML thì nhảy ngay — mỗi lần thanh địa chỉ Safari co/giãn (đổi `100dvh` → đổi `view`), hai
   * lớp lệch nhau, và Safari có lúc kẹt hiệu ứng của SVG giữa chừng nên danh sách nằm theo tỷ lệ mới
   * còn sơ đồ vẫn vẽ theo tỷ lệ cũ: danh sách to ra, tràn qua tường phải.
   * - Sơ đồ khoá (điện thoại, chế độ chỉ xem): khung nhìn chỉ đổi do màn hình đổi cỡ, không ai
   *   kéo/zoom, nên không có hiệu ứng — SVG và lớp HTML luôn cùng một khung hình.
   * - Còn lại: lớp HTML chạy CÙNG hiệu ứng (cùng thời gian, cùng đường cong) với SVG.
   */
  const cameraTransition = (properties: string): string =>
    isInteracting || prefersReducedMotion || planLocked
      ? "none"
      : properties
          .split(",")
          .map((property) => `${property.trim()} ${CAMERA_TRANSITION}`)
          .join(", ")

  return (
    <div
      ref={wrapRef}
      data-readonly={isReadOnly ? "true" : undefined}
      className={cn(
        // [-webkit-touch-callout:none]: nhấn giữ để kéo bàn trên iPhone không bật menu của Safari.
        "relative h-full w-full overflow-x-hidden bg-floor select-none [-webkit-touch-callout:none]",
        isReadOnly
          ? "touch-pan-y overflow-y-hidden"
          : cn("touch-none-pan", planLocked ? "overflow-y-hidden" : "overflow-y-auto"),
        className,
      )}
      onPointerDownCapture={isReadOnly ? undefined : onPointerDownCapture}
      onPointerDown={isReadOnly ? undefined : onPointerDown}
      onPointerMove={isReadOnly ? undefined : onPointerMove}
      onPointerUpCapture={isReadOnly ? undefined : onPointerUpCapture}
      onPointerCancelCapture={isReadOnly ? undefined : onPointerCancelCapture}
      onPointerLeave={isReadOnly ? undefined : onPointerLeave}
      onLostPointerCapture={isReadOnly ? undefined : onLostPointerCapture}
      // Nhấn giữ để kéo bàn: chặn menu ngữ cảnh của Android/chuột phải khi canvas cho kéo bàn.
      onContextMenu={tableDrag || tableHold ? (e) => e.preventDefault() : undefined}
      onClickCapture={
        isReadOnly
          ? undefined
          : (e) => {
              if (!suppressNextClick.current) return
              const native = e.nativeEvent
              if ("pointerId" in native && (native as PointerEvent).pointerId === -1) return
              suppressNextClick.current = false
              e.stopPropagation()
            }
      }
      onClick={
        isReadOnly
          ? undefined
          : (e) => {
              if (e.target === e.currentTarget || (e.target as Element).getAttribute?.("data-bg") === "1") {
                onBackgroundClick?.()
              }
            }
      }
    >
      <svg
        ref={svgRef}
        id={props.exportId}
        data-plan-bounds={props.exportId && [WALL_BOUNDS.x, WALL_BOUNDS.y, WALL_BOUNDS.w, WALL_BOUNDS.h * planStretchY].join(" ")}
        width={size.w}
        height={svgHeight}
        // Chrome Android tô khung xanh quanh ô vừa chạm, trông như bàn đang được chọn/ghép.
        className="block [-webkit-tap-highlight-color:transparent]"
        role="group"
        aria-label={ariaLabel ?? "Sơ đồ bàn 21GAM"}
        onClick={
          isReadOnly
            ? undefined
            : (e) => {
                const target = e.target as Element | null
                if (
                  target?.closest?.(
                    '[role="button"], button, [data-testid="bar-guest-list"], [data-mobile-waitlist-marker]',
                  )
                ) {
                  return
                }
                const svgEl = svgRef.current
                if (!svgEl || view.k <= 0) return
                const rect = svgEl.getBoundingClientRect()
                const svgX = (e.clientX - rect.left - view.x) / view.k
                const svgY = (e.clientY - rect.top - view.y) / view.k
                const nearest = findNearestTableInHitArea(tables, svgX, svgY, minHitSvg, focusZone)
                if (nearest) {
                  e.stopPropagation()
                  handleTable(nearest.id)
                }
              }
        }
      >
        <defs>
          <pattern id="dot-grid" width="12" height="12" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="0.7" fill="var(--floor-grid)" />
          </pattern>
          <pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="5" stroke="var(--st-oos)" strokeWidth="1.2" />
          </pattern>
          <pattern id="avail-lines" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
            <line x1="0" y1="0" x2="0" y2="7" stroke="var(--floor-grid)" strokeWidth="0.8" />
          </pattern>
          {/* Design System 17/12/2026: bóng khuếch tán rất nhẹ cho ô bàn và ghế bar. */}
          <filter id="table-elevation" x="-20%" y="-20%" width="140%" height="150%">
            <feDropShadow dx="0" dy="1.2" stdDeviation="1.2" floodColor="#2d251a" floodOpacity="0.12" />
          </filter>
        </defs>
        <g
          transform={`translate(${view.x} ${view.y}) scale(${view.k})`}
          style={{ transition: cameraTransition("transform") }}
        >
          <rect
            data-bg="1"
            x={WALL_BOUNDS.x}
            y={WALL_BOUNDS.y}
            width={WALL_BOUNDS.w}
            height={WALL_BOUNDS.h * planStretchY}
            fill={mode === "availability" ? "url(#avail-lines)" : "url(#dot-grid)"}
          />
          {layout.zones.map((z) => {
            const zone = zoneOf.get(z.code)
            const dim = focusZone && focusZone !== z.code
            return (
              <g key={z.code} opacity={dim ? 0.35 : 1} data-bg="1">
                {/* No tinted zone block: the approved mockup has none. z.rects
                    is kept as the zone extent for zoom-to-zone and dimming. */}
                {z.label ? (
                  <text
                    x={z.label.x}
                    y={sy(z.label.y)}
                    textAnchor={z.label.anchor ?? "start"}
                    fontSize={LARGE_CELLS ? 9.2 : 8.5}
                    fontWeight={600}
                    letterSpacing={1.6}
                    fill="var(--text-subtle)"
                    style={{ textTransform: "uppercase" }}
                  >
                    {z.name}
                    {zone?.isWaitingArea ? (
                      <tspan
                        x={z.label.x}
                        dy={11}
                        fontWeight={500}
                        letterSpacing={0.4}
                        style={{ textTransform: "none" }}
                      >
                        khu chờ
                      </tspan>
                    ) : null}
                  </text>
                ) : null}
              </g>
            )
          })}
          <Fixtures stretchY={planStretchY} />

          {/* Waitlist marker button anchored to floor space for Zone Tất cả */}
          {allowWaitlist && onOpenWaitlist && isAllZone ? (
            <foreignObject
              data-mobile-waitlist-marker="true"
              x={waitlistPos.x - waitlistPos.width / 2}
              y={waitlistPos.y - waitlistPos.touchHeight / 2}
              width={waitlistPos.width}
              height={waitlistPos.touchHeight}
              className="overflow-visible"
              pointerEvents="auto"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenWaitlist()
                }}
                aria-label={waitingCount !== undefined ? `Bàn chờ, ${waitingCount} khách đang chờ` : "Bàn chờ"}
                style={{ height: waitlistPos.touchHeight, width: waitlistPos.width }}
                className="group flex items-center justify-center border-0 bg-transparent p-0"
              >
                <span
                  style={{ height: waitlistPos.height, width: waitlistPos.width }}
                  className={cn(
                    "pointer-events-none flex items-center justify-center rounded-full border border-border/80 bg-background/95 text-foreground shadow-lg backdrop-blur transition-transform group-active:scale-95 dark:border-slate-700/80 dark:bg-[#1e232d]/95",
                    waitlistNarrow ? "gap-1 px-1" : "gap-2 px-3",
                  )}
                >
                  <List className={cn("shrink-0 text-foreground", waitlistNarrow ? "size-3.5" : "size-4")} />
                  <span className="text-xs font-bold whitespace-nowrap">
                    {`${waitlistNarrow ? "Chờ" : "Bàn chờ"}${waitingCount && waitingCount > 0 ? ` +${waitingCount}` : ""}`}
                  </span>
                </span>
              </button>
            </foreignObject>
          ) : null}

          {props.standing && standingRect ? (
            <StandingTile {...props.standing} rect={standingRect} dim={!isAllZone || goldSet !== null} />
          ) : null}

          {clusterOutlines.map((c, index) => (
            <g
              key={`cluster-${c.key}`}
              data-cluster-outline="1"
              data-cluster-code-value={c.code ?? undefined}
              data-cluster-kind={c.isBar ? "bar" : "table"}
              data-cluster-orientation={c.orientation ?? undefined}
              pointerEvents="none"
            >
              <rect
                x={c.x}
                y={c.y}
                width={c.w}
                height={c.h}
                rx={c.rx}
                fill="var(--primary)"
                fillOpacity={0.07}
                stroke="var(--primary)"
                strokeOpacity={0.55}
                strokeWidth={CLUSTER_OUTLINE_STROKE}
                mask={c.cornerCuts.length ? `url(#${clusterMaskId}-${index})` : undefined}
              />
              {c.cornerCuts.length ? (
                <mask id={`${clusterMaskId}-${index}`} maskContentUnits="userSpaceOnUse">
                  <rect
                    x={c.x - CLUSTER_OUTLINE_STROKE}
                    y={c.y - CLUSTER_OUTLINE_STROKE}
                    width={c.w + CLUSTER_OUTLINE_STROKE * 2}
                    height={c.h + CLUSTER_OUTLINE_STROKE * 2}
                    fill="white"
                  />
                  {c.cornerCuts.map((box, cutIndex) => (
                    <rect
                      key={cutIndex}
                      x={box.left}
                      y={box.top}
                      width={box.right - box.left}
                      height={box.bottom - box.top}
                      fill="black"
                    />
                  ))}
                </mask>
              ) : null}
            </g>
          ))}

          {tables.map((t) => {
            const group = tableGroupMap.get(t.id) ?? null
            const isRepresentative = groupRepresentativeMap.get(t.id) ?? true
            const dim =
              (focusZone && t.zoneCode !== focusZone) ||
              (pickable && !pickable.has(t.id) && !selected.has(t.id)) ||
              (goldSet !== null && !goldSet.has(t.id))
            const common = {
              table: t,
              group,
              isRepresentative,
              tableMap: tableById,
              selected: selected.has(t.id),
              groupHighlighted: highlighted.has(t.id) && !selected.has(t.id),
              searchHighlighted: searchHighlighted.has(t.id),
              dim: !!dim,
              pickHint: !!pickable && pickable.has(t.id),
              disabled: !!pickable && !pickable.has(t.id) && !selected.has(t.id),
              minHitSvg,
              onActivate: handleTable,
            }
            if (mode === "availability") {
              return <AvailabilityGlyph key={t.id} {...common} avail={availability?.get(t.id)} />
            }
            return (
              <LiveGlyph
                key={t.id}
                {...common}
                state={states?.get(t.id)}
                now={now}
                clusterPad={tableClusterPadMap.get(t.id)}
                groupObstacles={groupObstacleMap?.get(t.id)}
                readOnly={isReadOnly}
                hideGuestNames={hideGuestNames}
                tone={props.cellTones?.get(t.id)}
                onSessionActivate={onTableSessionClick && !dim ? handleTableSession : undefined}
                showNote={Boolean(onOpenNote)}
                noteHit={notesOpen && !dim ? noteHitBoxes?.get(t.id) : undefined}
                onOpenNote={handleNote}
              />
            )
          })}

          {/* Keep the outline below the cells, but render its code after every
              table/seat in collision-free space so it never hides a guest-count
              badge, table text, or neighbouring cluster frame. */}
          {clusterOutlines.map((c) => {
            if (!c.code || !c.label) return null
            return (
              <g
                key={`cluster-code-${c.key}`}
                data-cluster-code="1"
                data-cluster-label-side={c.label.side}
                data-cluster-code-value={c.code}
                pointerEvents="none"
              >
                <rect
                  x={c.label.x}
                  y={c.label.y}
                  width={c.label.width}
                  height={c.label.height}
                  rx={c.label.height / 2}
                  fill="var(--primary)"
                  stroke="var(--floor)"
                  strokeWidth={CLUSTER_CODE_STROKE}
                />
                <text
                  x={c.label.x + c.label.width / 2}
                  y={c.label.y + 9.9 * CLUSTER_CODE_SCALE}
                  textAnchor="middle"
                  className="tnum"
                  fontSize={8.5 * CLUSTER_CODE_SCALE}
                  fontWeight={700}
                  fill="var(--primary-foreground)"
                >
                  {c.code}
                </text>
              </g>
            )
          })}
          {goldIds.length ? <GoldSpotlight ids={goldIds} tableById={tableById} /> : null}
          {pendingIds.length ? <PendingCheckInOutline ids={pendingIds} tableById={tableById} /> : null}
          {removedIds.length ? <RemovedFromGroupOutline ids={removedIds} tableById={tableById} /> : null}
          {flashIds.length ? <FlashHighlight ids={flashIds} tableById={tableById} /> : null}
          {moveFromIds.length && !dragUi ? (
            <MoveHighlight fromIds={moveFromIds} toIds={selectedIds} tableById={tableById} />
          ) : null}
          {dragUi ? (
            <TableDragHighlight
              fromIds={states?.get(dragUi.fromId)?.claim?.tableIds ?? [dragUi.fromId]}
              overIds={[...(dragPreview?.targetIds ?? [])]}
              tableById={tableById}
              tone={dragPreview?.tone ?? "idle"}
            />
          ) : null}
        </g>
      </svg>

      {dragUi && dragPreview ? (
        <DragLabel
          preview={dragPreview}
          at={{ x: dragUi.x, y: dragUi.y }}
          view={dragUi.view}
          labelRef={dragLabelRef}
          size={dragLabelSize}
          onSize={setDragLabelSize}
        />
      ) : null}

      {/* Danh sách khách quầy bar: lớp HTML phủ NGOÀI SVG (Safari vẽ sai HTML trong foreignObject). */}
      {HAS_BAR_GUEST_LIST ? (
        <BarGuestList
          ariaLabel={ariaLabel ? `Khách quầy bar - ${ariaLabel}` : undefined}
          tables={tables}
          states={states}
          groups={groups}
          as="overlay"
          view={view}
          overlayTransition={cameraTransition("left, top, width, height")}
          overlayContentTransition={cameraTransition("transform")}
          mapScale={view.k}
          // Khung nằm trong không gian sơ đồ nên phải giãn dọc theo bản vẽ, nếu không nó sẽ đè
          // lên dãy ghế 15–21 vốn đã tụt xuống.
          y={sy(DEFAULT_BAR_GUEST_LIST_BOUNDS.y)}
          height={DEFAULT_BAR_GUEST_LIST_BOUNDS.height * planStretchY}
          // Điện thoại: khung mặc định che 44% x 46% bản vẽ. Chưa có khách
          // thì không vẽ gì, có khách thì cao vừa số dòng. Màn to vẫn giữ
          // nguyên khung trong khu pha chế như mockup đã duyệt.
          // MID9 (BAR_GUEST_LIST_FILL, 15/12/2026): khung có chỗ riêng bên phải quầy, nên luôn
          // hiện và cao bằng quầy, kể cả khi chưa có khách ("Chưa có khách").
          emptyState={isPhone && !BAR_GUEST_LIST_FILL ? "hidden" : "title-only"}
          dragging={Boolean(dragUi)}
          dropZone={CANCEL_ON_BAR_GUEST_LIST ? cancelDropState : "off"}
          dropZoneHint={cancelInfo?.hint ?? null}
          fitToRows={isPhone && !BAR_GUEST_LIST_FILL}
          readOnly={isReadOnly}
          hideGuestNames={hideGuestNames}
          onOpenNote={notesOpen ? handleNote : undefined}
          onRowClick={
            isReadOnly
              ? undefined
              : (row) => {
                  const table = tables.find(
                    (t) => (t.kind === "BAR_SEAT" || t.zoneCode === "BAR") && row.seatNumbers.includes(t.seqNo ?? -1),
                  )
                  if (table) handleTable(table.id)
                }
          }
        />
      ) : null}

      {cancelDropState !== "off" && CANCEL_ZONE_RECT ? (
        <CancelZoneRectOverlay
          state={cancelDropState}
          hint={cancelInfo?.hint ?? null}
          zone={CANCEL_ZONE_RECT}
          view={view}
          stretchY={planStretchY}
        />
      ) : null}
      {cancelDropState !== "off" && !CANCEL_ON_BAR_GUEST_LIST && !CANCEL_ZONE_RECT ? (
        <CancelTrash
          state={cancelDropState}
          hint={cancelInfo?.hint ?? null}
          at={trashAt?.rect ?? null}
          scroll={trashAt?.scroll}
        />
      ) : null}

      {allowPlanOverlay && planOverlay
        ? planOverlay({
            left: view.x + WALL_BOUNDS.x * view.k,
            top: view.y + WALL_BOUNDS.y * view.k,
            width: WALL_BOUNDS.w * view.k,
            height: WALL_BOUNDS.h * planStretchY * view.k,
          })
        : null}

      {/* Zone tracking chip (Item 2b) */}
      {showTrackingChip && !compact ? (
        <div className="pointer-events-auto absolute top-2.5 left-2.5 z-10 flex items-center gap-2 rounded-full border border-slate-700/40 bg-[#162238]/90 py-1 pr-1.5 pl-3 text-white shadow-md backdrop-blur dark:border-slate-600/50 dark:bg-[#1a2639]/95">
          <span className="text-[11px] font-semibold tracking-wide">{zoneLabel} · Đang theo dõi</span>
          <button
            type="button"
            onClick={handleResetToAll}
            className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-slate-900 shadow-xs transition-transform hover:bg-slate-100 active:scale-95"
          >
            Thu về toàn bộ
          </button>
        </div>
      ) : null}

      {/* Floating HTML overlay waitlist marker for Zone Khu A/B/C/Bar (outside camera transform) */}
      {allowWaitlist && onOpenWaitlist && !isAllZone ? (
        <div className="pointer-events-auto absolute right-3 bottom-3 z-10">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenWaitlist()
            }}
            onPointerDown={(e) => e.stopPropagation()}
            aria-label={waitingCount !== undefined ? `Bàn chờ, ${waitingCount} khách đang chờ` : "Bàn chờ"}
            className="group flex h-11 min-h-[44px] items-center justify-center gap-2 rounded-full border border-border bg-surface-1/95 px-3.5 py-1.5 text-foreground shadow-sm backdrop-blur-md transition-transform duration-[var(--duration-press)] hover:bg-surface-2 focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none active:scale-95"
          >
            <List className="size-4 shrink-0 text-foreground" />
            <span className="text-xs font-bold whitespace-nowrap">
              {waitingCount && waitingCount > 0 ? `Bàn chờ +${waitingCount}` : "Bàn chờ"}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  )
}

/* ---------------- kéo bàn (12/12/2026) ---------------- */


/**
 * 14/12/2026 — nhãn kéo: động từ + biểu tượng + màu theo việc sẽ làm, một dòng, luôn trong khung và
 * không bị ngón tay che (`placeDragLabel`).
 */
function DragLabel({
  preview,
  at,
  view,
  labelRef,
  size,
  onSize,
}: {
  preview: DropPreview
  at: { x: number; y: number }
  view: { sx: number; sy: number; w: number; h: number }
  labelRef: React.RefObject<HTMLDivElement | null>
  size: { w: number; h: number }
  onSize: (size: { w: number; h: number }) => void
}) {
  useLayoutEffect(() => {
    const el = labelRef.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    if (w !== size.w || h !== size.h) onSize({ w, h })
  })
  const place = placeDragLabel({ x: at.x - view.sx, y: at.y - view.sy }, size, { w: view.w, h: view.h })
  const vocab = preview.tone === "idle" ? null : DROP_VOCAB[preview.tone]
  const Icon = vocab?.icon
  return (
    <div
      ref={labelRef}
      className="pointer-events-none absolute z-30 flex max-w-[calc(100%-16px)] items-center gap-1.5 overflow-hidden rounded-full px-3 py-1.5 text-sm font-semibold whitespace-nowrap shadow-lg"
      style={{
        left: place.left + view.sx,
        top: place.top + view.sy,
        background: vocab?.colorVar ?? "var(--primary)",
        color: vocab?.fgVar ?? "var(--primary-foreground)",
      }}
      role="status"
      aria-live="polite"
      data-testid="table-drag-label"
      data-drop-tone={preview.tone}
    >
      {Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null}
      <span className="truncate">{preview.text}</span>
    </div>
  )
}

function TableDragHighlight({
  fromIds,
  overIds,
  tableById,
  tone,
}: {
  fromIds: number[]
  overIds: number[]
  tableById: ReadonlyMap<number, TableView>
  tone: DropTone
}) {
  const overColor = tone === "idle" ? "var(--primary)" : DROP_VOCAB[tone].colorVar
  const blocked = tone === "blocked" || tone === "idle"
  const box = (id: number, part: "from" | "over") => {
    const t = tableById.get(id)
    if (!t) return null
    const pad = part === "over" ? 4 : 2.5
    const w = (t.w || 20) + pad * 2
    const h = (t.h || 20) + pad * 2
    return (
      <rect
        key={`${part}-${id}`}
        data-drag-tone={part}
        data-table-id={id}
        x={t.x - w / 2}
        y={t.y - h / 2}
        width={w}
        height={h}
        rx={isRoundBarSeat(t) ? w / 2 : 6}
        fill={part === "over" && !blocked ? overColor : "none"}
        fillOpacity={part === "over" && !blocked ? 0.18 : 0}
        stroke={part === "over" ? overColor : "var(--st-late, #d97706)"}
        strokeWidth={part === "over" ? 2.4 : 1.8}
        strokeDasharray={part === "from" || (part === "over" && blocked) ? "4 3" : undefined}
        data-drop-tone={part === "over" ? tone : undefined}
      />
    )
  }
  return (
    <g aria-hidden pointerEvents="none" data-testid="table-drag-highlight">
      {fromIds.map((id) => box(id, "from"))}
      {overIds.map((id) => box(id, "over"))}
    </g>
  )
}

/** Ô viền quanh một bàn, cùng hình với lớp nhấp nháy Đổi bàn. */
function highlightBox(t: TableView, color: string, extra: SVGProps<SVGRectElement>) {
  const pad = 4
  const w = (t.w || 20) + pad * 2
  const h = (t.h || 20) + pad * 2
  return (
    <rect
      key={t.id}
      data-table-id={t.id}
      x={t.x - w / 2}
      y={t.y - h / 2}
      width={w}
      height={h}
      rx={isRoundBarSeat(t) ? w / 2 : 7}
      stroke={color}
      {...extra}
    />
  )
}

/** 13/12/2026: bàn vừa đặt/mở nhấp nháy để Lễ tân thấy ngay đã đặt vào đâu. */
function FlashHighlight({ ids, tableById }: { ids: number[]; tableById: ReadonlyMap<number, TableView> }) {
  return (
    <g aria-hidden pointerEvents="none" data-testid="flash-highlight">
      {ids.flatMap((id) => {
        const t = tableById.get(id)
        return t
          ? [
              highlightBox(t, "var(--primary)", {
                className: "gm-move-blink",
                fill: "var(--primary)",
                fillOpacity: 0.16,
                strokeWidth: 2.6,
              }),
            ]
          : []
      })}
    </g>
  )
}

/**
 * 20/12/2026 — lớp sáng hoàng kim của nút ⭐ Cổ đông. Mỗi bàn: quầng sáng nhịp thở, viền vàng kim có dải sáng
 * xoay quanh (gradient quay), một tia sáng chạy dọc viền, và bàn "bật" vào khi vừa bật nút. Chỉ animate
 * opacity / transform / dash nên nhẹ cho máy yếu; người bật "giảm chuyển động" thì đứng yên (CSS chung + SMIL tắt).
 */
function GoldSpotlight({ ids, tableById }: { ids: number[]; tableById: ReadonlyMap<number, TableView> }) {
  const gradientId = useId().replace(/:/g, "")
  const animate = !prefersReducedMotion()
  return (
    <g aria-hidden pointerEvents="none" data-testid="gold-spotlight">
      <defs>
        <linearGradient id={`gold-${gradientId}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--gold-light, #ffe9a8)" />
          <stop offset="0.3" stopColor="var(--gold, #e2b23c)" />
          <stop offset="0.5" stopColor="var(--gold-deep, #9a6512)" />
          <stop offset="0.7" stopColor="var(--gold, #e2b23c)" />
          <stop offset="1" stopColor="var(--gold-light, #ffe9a8)" />
          {animate ? (
            <animateTransform
              attributeName="gradientTransform"
              type="rotate"
              from="0 0.5 0.5"
              to="360 0.5 0.5"
              dur="2.6s"
              repeatCount="indefinite"
            />
          ) : null}
        </linearGradient>
      </defs>
      {ids.flatMap((id) => {
        const t = tableById.get(id)
        if (!t) return []
        const round = isRoundBarSeat(t)
        const box = (pad: number) => {
          const w = (t.w || 20) + pad * 2
          const h = (t.h || 20) + pad * 2
          return { x: t.x - w / 2, y: t.y - h / 2, width: w, height: h, rx: round ? w / 2 : 7 + pad / 2 }
        }
        return [
          <g key={t.id} data-table-id={t.id} className="gm-gold-intro">
            <rect {...box(7)} fill="none" stroke="var(--gold, #e2b23c)" strokeWidth={6} className="gm-gold-halo" />
            <rect {...box(4)} fill="var(--gold, #e2b23c)" fillOpacity={0.14} stroke={`url(#gold-${gradientId})`} strokeWidth={3.2} />
            <rect
              {...box(4)}
              fill="none"
              stroke="var(--gold-light, #ffe9a8)"
              strokeWidth={2.2}
              strokeLinecap="round"
              pathLength={100}
              className="gm-gold-glint"
            />
          </g>,
        ]
      })}
    </g>
  )
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false
}

/** 13/12/2026: bàn đã chạm đúp check-in, đang chờ 5 giây trước khi gửi: viền đứt màu "đã có khách". */
function RemovedFromGroupOutline({ ids, tableById }: { ids: number[]; tableById: ReadonlyMap<number, TableView> }) {
  return (
    <g aria-hidden pointerEvents="none" data-testid="removed-from-group">
      {ids.flatMap((id) => {
        const t = tableById.get(id)
        return t
          ? [
              highlightBox(t, "var(--destructive, #dc2626)", {
                fill: "var(--destructive, #dc2626)",
                fillOpacity: 0.1,
                strokeWidth: 2.4,
                strokeDasharray: "5 3",
              }),
            ]
          : []
      })}
    </g>
  )
}

function PendingCheckInOutline({ ids, tableById }: { ids: number[]; tableById: ReadonlyMap<number, TableView> }) {
  return (
    <g aria-hidden pointerEvents="none" data-testid="pending-checkin">
      {ids.flatMap((id) => {
        const t = tableById.get(id)
        return t
          ? [
              highlightBox(t, "var(--st-seated, #16a34a)", {
                fill: "var(--st-seated, #16a34a)",
                fillOpacity: 0.18,
                strokeWidth: 2.6,
                strokeDasharray: "5 3",
              }),
            ]
          : []
      })}
    </g>
  )
}

function MoveHighlight({
  fromIds,
  toIds,
  tableById,
}: {
  fromIds: number[]
  toIds: number[]
  tableById: ReadonlyMap<number, TableView>
}) {
  const plan = moveHighlightPlan(fromIds, toIds, tableById)
  const box = (id: number, tone: "from" | "to") => {
    const t = tableById.get(id)!
    const pad = 4
    const w = (t.w || 20) + pad * 2
    const h = (t.h || 20) + pad * 2
    const color = tone === "to" ? "var(--primary)" : "var(--st-late, #d97706)"
    return (
      <rect
        key={`${tone}-${id}`}
        className="gm-move-blink"
        data-move-tone={tone}
        data-table-id={id}
        x={t.x - w / 2}
        y={t.y - h / 2}
        width={w}
        height={h}
        rx={isRoundBarSeat(t) ? w / 2 : 7}
        fill={color}
        fillOpacity={0.16}
        stroke={color}
        strokeWidth={2.6}
        strokeDasharray={tone === "from" ? "5 3" : undefined}
      />
    )
  }
  const arrow = plan.arrow
  return (
    <g aria-hidden pointerEvents="none" data-testid="move-highlight">
      <defs>
        <marker id="gm-move-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto">
          <path d="M0 0 L10 5 L0 10 z" fill="var(--primary)" />
        </marker>
      </defs>
      {plan.from.map((id) => box(id, "from"))}
      {plan.to.map((id) => box(id, "to"))}
      {arrow ? (
        <line
          className="gm-move-flow"
          x1={arrow.x1}
          y1={arrow.y1}
          x2={arrow.x2}
          y2={arrow.y2}
          stroke="var(--primary)"
          strokeWidth={2}
          strokeLinecap="round"
          markerEnd="url(#gm-move-arrow)"
        />
      ) : null}
    </g>
  )
}

/* ---------------- architectural layer ---------------- */

/**
 * `stretchY`: hệ số kéo giãn dọc của bản vẽ (PO 05/12/2026). Tường, cửa và quầy bar dựng lại đường
 * vẽ theo hệ số; chữ trên chúng chỉ dời chỗ chứ không bị kéo dài.
 */
const Fixtures = memo(function Fixtures({ stretchY = 1 }: { stretchY?: number }) {
  return (
    <g aria-hidden pointerEvents="none">
      {FIXTURES.map((f) => {
        switch (f.kind) {
          case "wall":
            return (
              <path
                key={f.id}
                d={f.id === "outer-wall" ? outerWallPath(stretchY) : f.d}
                fill="none"
                stroke="var(--floor-wall)"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )
          case "entrance":
            return (
              <g key={f.id}>
                <path
                  d={entrancePath ? entrancePath(stretchY) : f.d}
                  fill="none"
                  stroke="var(--floor-wall)"
                  strokeWidth={0.9}
                  strokeDasharray="2.5 2"
                />
                <text
                  x={f.labelAt!.x}
                  y={stretchPlanY(f.labelAt!.y, stretchY)}
                  textAnchor="middle"
                  dominantBaseline={f.labelAt!.rotate ? "central" : undefined}
                  // Cửa trên tường bên (cơ sở mới): chữ chạy dọc theo tường.
                  transform={
                    f.labelAt!.rotate
                      ? `rotate(${f.labelAt!.rotate} ${f.labelAt!.x} ${stretchPlanY(f.labelAt!.y, stretchY)})`
                      : undefined
                  }
                  fontSize={LARGE_CELLS ? 8 : 7.5}
                  fontWeight={600}
                  letterSpacing={1.2}
                  fill="var(--text-subtle)"
                >
                  LỐI VÀO
                </text>
              </g>
            )
          case "sofa":
            return (
              <path
                key={f.id}
                data-plan-obstacle=""
                d={f.d}
                fill="var(--floor-fixture)"
                stroke="var(--border-strong)"
                strokeWidth={0.8}
              />
            )
          case "bar-counter":
            // a Luân 05/12/2026: bỏ hẳn dải "QUẦY BAR" khỏi sơ đồ, nhường toàn bộ chỗ đó cho danh
            // sách tên khách bên phải (xem DEFAULT_BAR_GUEST_LIST_BOUNDS, khung đã nới sang 170).
            // Dữ liệu fixture vẫn còn vì sơ đồ màn Thanh toán tự vẽ lấy và ở đó không có danh sách.
            return null
          case "back-bar":
            return (
              <g key={f.id} data-plan-obstacle="">
                <path d={f.d} fill="var(--floor-fixture)" stroke="var(--border-strong)" strokeWidth={0.8} />
                <text
                  x={f.labelAt!.x}
                  y={f.labelAt!.y}
                  textAnchor="middle"
                  fontSize={7.5}
                  letterSpacing={1}
                  fill="var(--text-subtle)"
                >
                  KHU PHA CHẾ
                </text>
              </g>
            )
          case "block": {
            // Khối có nhãn của sơ đồ cơ sở mới (BAR, Bếp mở, Cửa). Cơ sở 1 không có khối nào.
            if (!f.label || !f.labelAt) return null
            // Giãn dọc cùng bàn ghế trên điện thoại cao, nếu không khối lệch khỏi chỗ của nó.
            const { x, rotate } = f.labelAt
            const y = stretchPlanY(f.labelAt.y, stretchY)
            return (
              <g key={f.id} data-plan-obstacle="">
                <path
                  d={stretchRectPath(f.d, stretchY)}
                  fill="var(--floor-fixture)"
                  stroke="var(--border-strong)"
                  strokeWidth={0.8}
                />
                <text
                  x={x}
                  y={y}
                  transform={rotate ? `rotate(${rotate} ${x} ${y})` : undefined}
                  textAnchor="middle"
                  dominantBaseline="central"
                  // Chữ xoay dọc (dải quầy) giữ cỡ cũ vì dải hẹp.
                  fontSize={LARGE_CELLS && !rotate ? 9.2 : 8}
                  fontWeight={700}
                  letterSpacing={1}
                  fill="var(--text-subtle)"
                >
                  {f.label}
                </text>
              </g>
            )
          }
          default:
            return null
        }
      })}
    </g>
  )
})

/* ---------------- glyphs ---------------- */

interface GlyphBase {
  table: TableView
  group?: FloorGroup | null
  isRepresentative?: boolean
  tableMap?: Map<number, TableView>
  selected: boolean
  groupHighlighted: boolean
  searchHighlighted: boolean
  dim: boolean
  pickHint: boolean
  disabled: boolean
  minHitSvg?: number
  onActivate: (id: number) => void
}

function onKey(e: KeyboardEvent, id: number, cb: (id: number) => void) {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault()
    cb(id)
  }
}

function Chairs({ t, color }: { t: TableView; color: string }) {
  const hw = t.w / 2
  const hh = t.h / 2
  const chairs: [number, number, number, number][] = []
  const H = (x: number, y: number) => chairs.push([x - 4.5, y - 2, 9, 4])
  const V = (x: number, y: number) => chairs.push([x - 2, y - 4.5, 4, 9])
  switch (t.seating) {
    case "banquette":
      V(hw + 4.5, -hh / 2)
      V(hw + 4.5, hh / 2)
      break
    case "pairs-tb":
      H(-hw / 2, -hh - 4.5)
      H(hw / 2, -hh - 4.5)
      H(-hw / 2, hh + 4.5)
      H(hw / 2, hh + 4.5)
      break
    case "pairs-lr":
      V(-hw - 4.5, -hh / 2)
      V(-hw - 4.5, hh / 2)
      V(hw + 4.5, -hh / 2)
      V(hw + 4.5, hh / 2)
      break
    case "four-sides":
      H(0, -hh - 4.5)
      H(0, hh + 4.5)
      V(-hw - 4.5, 0)
      V(hw + 4.5, 0)
      break
    default:
      break
  }
  return (
    <g aria-hidden pointerEvents="none">
      {chairs.map(([x, y, w, h], i) => (
        <rect key={i} x={x} y={y} width={w} height={h} rx={1.6} fill="var(--floor)" stroke={color} strokeWidth={0.9} />
      ))}
    </g>
  )
}

function describe(
  t: TableView,
  state: TableLiveState,
  fs?: FloorTableState,
  options?: { hideGuestNames?: boolean; maskPhoneNames?: boolean; highlighted?: boolean },
) {
  const lateConfirmed = state === "late_confirmed" || !!fs?.claim?.lateConfirmedAt
  const statusLabel = `${STATE_META[state].label}${lateConfirmed ? " (đã báo tới muộn)" : ""}`
  const base = `${t.kind === "BAR_SEAT" ? `Ghế Bar ${t.seqNo}` : `Bàn ${tableLabel(t.code)}`}${options?.highlighted ? ", bàn to" : ""}, ${statusLabel}`
  const c = fs?.claim
  const spare = t.isSpare ? ", bàn sơ cua" : ""
  if (!c) return `${base}${spare}`
  const flags = supportedFlags(c.flags ?? [])
  const flagLabels = flags.map((flag: GuestFlag) => GUEST_FLAG_META[flag]?.label ?? flag)
  const code = formatGroupCode(c.groupDisplayCode ?? c.symbolNo)
  const suppressName = options?.hideGuestNames || (options?.maskPhoneNames && isPhoneLikeGuestName(c.displayName))
  if (suppressName) {
    return `${base}${spare}, ${c.partySize} khách${flagLabels.length ? `, ${flagLabels.join(", ")}` : ""}${code ? `, nhóm ${code}, ${c.tableIds.length} bàn` : ""}`
  }
  const guestName = formatHonorificName(c.displayName, c.honorific)
  return `${base}${spare}, ${guestName}, ${c.partySize} khách${flagLabels.length ? `, ${flagLabels.join(", ")}` : ""}${code ? `, nhóm ${code}, ${c.tableIds.length} bàn` : ""}`
}

/**
 * Single total guest badge for a booking or group (K1 Section 7):
 * - Number only (e.g. `7`), centered inside status-colored pill, thin white border
 * - No people icon, no "7 khach", never multiplied by tables
 */
/** Thời gian + đường cong trượt khung nhìn, dùng chung cho SVG và các lớp HTML phủ theo sơ đồ. */
const CAMERA_TRANSITION = "320ms cubic-bezier(0.16, 1, 0.3, 1)"

const GUEST_BADGE_TEXT_HALO = "rgba(7, 20, 38, 0.45)"

function GuestCountBadge({
  count,
  x,
  y,
  color,
  textColor = "#ffffff",
  width,
  height = GUEST_BADGE_HEIGHT,
}: {
  count?: number | null
  x: number
  y: number
  color: string
  textColor?: string
  width?: number
  height?: number
}) {
  if (!count || count <= 0) return null
  const h = height
  const w = width ?? guestBadgeWidth(count, h / 2)
  const scale = h / GUEST_BADGE_HEIGHT
  return (
    <g
      transform={`translate(${x} ${y})`}
      role="img"
      data-testid="guest-count-badge"
      aria-label={`${count} khách`}
      pointerEvents="none"
    >
      <rect
        x={-w / 2}
        y={-h / 2}
        width={w}
        height={h}
        rx={h / 2}
        fill={color}
        stroke="#ffffff"
        strokeWidth={GUEST_BADGE_STROKE}
      />
      <text
        x={0}
        y={Number((2.8 * scale).toFixed(2))}
        textAnchor="middle"
        fontSize={Number((7.6 * scale).toFixed(2))}
        fontWeight={800}
        fill={textColor}
        // Số trắng: viền tối mảnh phía sau chữ để vẫn đọc rõ trên nền sáng (vàng "Sắp tới").
        stroke={GUEST_BADGE_TEXT_HALO}
        strokeWidth={Number((1.1 * scale).toFixed(2))}
        strokeLinejoin="round"
        paintOrder="stroke"
        fontFamily="var(--font-sans)"
        letterSpacing={-0.3}
        className="tabular-nums select-none"
      >
        {count}
      </text>
    </g>
  )
}

/** Icon cái bàn của bàn nổi bật, giữa mép trên ô (xem `getHighlightIconBox`). Đặc ruột để còn rõ ở cỡ nhỏ. */
function HighlightTableIcon({ w, h, strokeWidth, color }: { w: number; h: number; strokeWidth: number; color: string }) {
  const box = getHighlightIconBox({ w, h }, strokeWidth)
  const width = box.right - box.left
  const height = box.bottom - box.top
  const slab = Number((height * 0.4).toFixed(2))
  const leg = Number((width * 0.14).toFixed(2))
  const legInset = Number((width * 0.12).toFixed(2))
  return (
    <g data-highlight-table="1" aria-hidden pointerEvents="none" fill={color}>
      <rect x={box.left} y={box.top} width={width} height={slab} rx={slab / 2} />
      <rect x={box.left + legInset} y={box.top + slab} width={leg} height={height - slab} />
      <rect x={box.right - legInset - leg} y={box.top + slab} width={leg} height={height - slab} />
    </g>
  )
}

/** Khung các icon góc của một ô lớn (toạ độ quanh tâm ô) mà chữ phải né. */
function largeCellObstacles(
  t: TableView,
  fs: FloorTableState | undefined,
  opts: { isAnchor: boolean; turnCount?: number | null; clusterPad?: number; noteStrip?: number },
): RectBox[] {
  const claim = fs?.claim
  const boxes = getTableCornerObstacleBoxes(
    { x: 0, y: 0, w: t.w, h: t.h, kind: t.kind },
    {
      claim,
      turnCount: opts.isAnchor ? opts.turnCount : null,
      isAnchor: opts.isAnchor,
      hasActiveClaim: !!claim && fs.state !== "free" && fs.state !== "spare" && fs.state !== "oos",
      staleFromPreviousDay: Boolean(fs?.staleFromPreviousDay),
      clusterPad: opts.clusterPad,
      sessionFold: Boolean(otherReservedSessionView(fs?.sessions, claim?.sessionNo)),
      noteStrip: opts.noteStrip,
    },
    1,
  )
  return Object.values(boxes).filter((box) => box !== null)
}

const LiveGlyph = memo(function LiveGlyph({
  table: t,
  group,
  isRepresentative,
  tableMap,
  selected,
  groupHighlighted,
  searchHighlighted,
  dim,
  pickHint,
  disabled,
  minHitSvg = MIN_TABLE_HIT_PX,
  onActivate,
  state: fs,
  clusterPad,
  groupObstacles,
  readOnly = false,
  hideGuestNames = false,
  tone,
  onSessionActivate,
  showNote = false,
  noteHit,
  onOpenNote,
}: GlyphBase & {
  state?: FloorTableState
  now: Date
  clusterPad?: number
  /** Icon của mọi ô cùng nhóm, để chữ trong nhóm cùng cỡ (`sharedGroupObstacles`). */
  groupObstacles?: readonly RectBox[]
  readOnly?: boolean
  hideGuestNames?: boolean
  /** Tông màu do người gọi quyết (khu vực Phục vụ); thắng `STATE_META`. */
  tone?: FloorCellTone
  /** 14/12/2026: chạm góc gấp phiên khác. Không có thì góc gấp chỉ để nhìn. */
  onSessionActivate?: (tableId: number, sessionNo: SessionNo) => void
  /** 29/12/2026: màn này có bong bóng ghi chú. */
  showNote?: boolean
  /** Vùng chạm bong bóng (quanh tâm ô); vắng = bong bóng chỉ để nhìn. */
  noteHit?: RectBox
  onOpenNote?: (tableId: number) => void
}) {
  const rawState: TableLiveState = fs?.state ?? "free"
  const state = rawState === "late_confirmed" ? "late" : rawState
  const meta = STATE_META[state]
  const seated = state === "seated"
  const isSpare = state === "spare" || (t.isSpare && state === "free")
  const dashed = isSpare || t.isSpare
  // Tông riêng chỉ áp cho ô CÓ KHÁCH. Một bàn trống được truyền nhầm tông màu
  // vẫn phải trắng: "trống" là thứ Phục vụ đọc nhanh nhất trên sơ đồ, và tô
  // màu nó là làm hỏng chính thông tin đó.
  const cellTone = tone && seated ? tone : undefined
  const fill = cellTone
    ? cellTone.tint
    : seated
      ? "var(--st-seated-fill)"
      : state === "oos"
        ? "url(#hatch)"
        : isSpare
          ? STATE_META.spare.tint
          : state === "free"
            ? "var(--surface-1)"
            : meta.tint
  const textColor = resolveTableCellTextColor(state, { cellTone })
  const badgeTextColor = resolveBadgeTextColor(state, { cellTone })
  const claim = fs?.claim
  // Ô chỉ in phiên đại diện; phiên khác có booking được báo bằng góc gấp (phương án A, 14/12/2026)
  // mang màu trạng thái của phiên kia (Đã đặt / Sắp tới / Tới muộn) và số phiên. Trước đây là nửa nền.
  const otherSession = otherReservedSessionView(fs?.sessions, claim?.sessionNo)
  const otherSessionNo = otherSession?.sessionNo ?? null
  const sessionFoldInteractive = Boolean(onSessionActivate) && !readOnly && !disabled
  const activateOtherSession = () => {
    if (otherSessionNo && onSessionActivate) onSessionActivate(t.id, otherSessionNo)
  }
  const isGroup =
    !!group ||
    (!!claim && ((claim.tableIds && claim.tableIds.length > 1) || !!claim.symbolNo || !!claim.groupDisplayCode))
  const groupId = group?.id ?? claim?.groupId

  const isAnchor =
    isRepresentative ??
    (!isGroup || (group ? group.tableIds?.[0] === t.id : claim?.tableIds ? claim.tableIds[0] === t.id : true))
  const isTurnAnchor = isAnchor

  // Corner icons per J1 Section 3
  const cornerIcons = resolveCellCornerIcons(claim)
  const turnCount = fs?.seatedTurnCount ?? group?.seatedTurnCount

  // Booked time for booked (not checked-in) states
  const bookedTime = claim
    ? claim.reservedExpectedAt
      ? fmtTime(claim.reservedExpectedAt)
      : claim.startsAt
        ? fmtTime(claim.startsAt)
        : null
    : null

  const isBookedState =
    state === "reserved" ||
    state === "upcoming" ||
    state === "late" ||
    state === "noshow" ||
    state === "hold" ||
    state === "hold_overdue"

  const maskPhoneNames = readOnly
  const suppressGuestName = hideGuestNames || (maskPhoneNames && isPhoneLikeGuestName(claim?.displayName))

  let cellSubText = ""
  let preferTimeIcon = false

  if (cellTone) {
    // Ô bàn của Phục vụ nói trạng thái lượt khách, không nói giờ vào. Giờ vào
    // đọc được ở bảng thao tác khi chạm vào bàn; thứ cần thấy từ xa là bàn
    // nào đang chờ đồ.
    cellSubText = cellTone.short
  } else if (seated) {
    // 05/12/2026 (a Hưng): ô đang có khách cũng ghi giờ vào + 3 số cuối SĐT, như ô đã đặt.
    cellSubText = claim?.startsAt ? fmtTime(claim.startsAt) : ""
    preferTimeIcon = Boolean(claim?.startsAt)
  } else if (isBookedState) {
    // J1 Section 2: ô đã đặt ghi giờ hẹn (vd 22:30). Feedback 05/12/2026 (a Hưng): tuyệt đối
    // không ghi tên trạng thái ("giữ", "quá hạn", "sắp tới"...) — màu ô đã nói điều đó.
    if (bookedTime) {
      cellSubText = bookedTime
      preferTimeIcon = true
    }
  }
  // Bàn trống / sơ cua / ngưng phục vụ: chỉ mã bàn. Sơ cua và ngưng phục vụ đọc từ viền đứt và
  // nền gạch chéo, không ghi chữ trạng thái (feedback 05/12/2026).

  /**
   * Feedback 04/12/2026 (a Hưng): ô bàn hiện thêm ba số cuối SĐT ở dòng phụ, cạnh giờ đến — Lễ tân
   * nhìn vào đó để phân biệt hai khách trùng tên. Dòng tên không đủ chỗ cho nó (xem
   * `formatCellPhoneLast3`).
   *
   * Ba trường hợp cố ý không hiện:
   * - `cellTone`: ô bàn của Phục vụ, dòng phụ ở đó nói pha lượt khách và họ không cần số khách;
   * - `readOnly`: sơ đồ read-only của Admin, đã chốt chỉ xem tên (ADM-02/ADM-05);
   * - `suppressGuestName`: không có quyền xem tên khách thì cũng không thấy đuôi số.
   */
  // 15/12/2026: đuôi số vẽ riêng sau giờ, có biểu tượng điện thoại trước (`resolveReceptionCellLayout`).
  const phoneDigits =
    cellTone ||
    readOnly ||
    suppressGuestName ||
    !claim ||
    isRoundBarSeat(t) ||
    state === "free" ||
    state === "spare" ||
    state === "oos"
      ? ""
      : cellPhoneDigits(claim.phoneLast3)

  const stroke = cellTone ? cellTone.color : state === "free" || isSpare ? "var(--table-line)" : meta.color
  const strokeWidth = cellStrokeWidth(isGroup)
  const hasActiveClaim = !!claim && state !== "free" && state !== "spare" && state !== "oos"
  const showCountBadgeOnCell = hasActiveClaim && isAnchor

  const combinedCodes = isGroup
    ? group?.tableIds
      ? group.tableIds
          .map((id) => tableMap?.get(id)?.code)
          .filter(Boolean)
          .join(" ")
      : claim?.tableIds
        ? claim.tableIds
            .map((id) => tableMap?.get(id)?.code)
            .filter(Boolean)
            .join(" ")
        : undefined
    : undefined

  const highlighted = HIGHLIGHT_TABLES.includes(t.code)
  const ariaText = describe(t, rawState, fs, { hideGuestNames, maskPhoneNames, highlighted })

  const hitBox = readOnly ? null : computeTableHitBox(t, minHitSvg)

  if (isRoundBarSeat(t)) {
    const r = Math.max(9, (t.w || 20) / 2)
    const hasRoom = r >= 10
    const BAR_PHASE_SHORT: Record<string, string> = {
      "mới vào": "mới",
      "đang gọi": "gọi",
      "chờ đồ": "chờ",
      "đang dùng": "dùng",
      "thanh toán": "bill",
      "đã về": "về",
    }
    const barRawSubText = hasRoom
      ? cellTone
        ? (BAR_PHASE_SHORT[cellTone.short] ?? cellTone.short)
        : seated
          ? suppressGuestName
            ? claim?.startsAt
              ? fmtTime(claim.startsAt)
              : ""
            : (claim?.displayName ?? "")
          : isBookedState
            ? (bookedTime ?? cellSubText)
            : ""
      : ""
    const barLayout = resolveBarSeatLabelLayout({
      seatCode: String(t.seqNo ?? t.code ?? ""),
      rawSubText: barRawSubText,
      isBooked: isBookedState && !cellTone && !seated,
      isSeated: seated,
      suppressGuestName,
      hasToneLabel: Boolean(cellTone),
      hasPaidDot: Boolean(claim?.paid),
      r,
      strokeWidth,
    })
    return (
      <>
      <g
        transform={`translate(${t.x} ${t.y})`}
        role={readOnly ? "img" : "button"}
        tabIndex={dim ? -1 : 0}
        aria-label={ariaText}
        aria-pressed={readOnly ? undefined : selected}
        aria-disabled={readOnly ? undefined : disabled}
        data-group-id={groupId ?? undefined}
        data-group-highlighted={groupHighlighted || undefined}
        data-combined-codes={combinedCodes || undefined}
        data-is-group={isGroup ? "true" : undefined}
        data-is-anchor={isGroup ? (isAnchor ? "true" : "false") : undefined}
        data-search-highlighted={searchHighlighted || undefined}
        className={`${readOnly ? "cursor-default" : disabled ? "cursor-not-allowed" : "cursor-pointer"} outline-none [&:focus-visible_.focus-ring]:opacity-100`}
        opacity={dim ? 0.3 : 1}
        onClick={
          readOnly
            ? undefined
            : (e) => {
                e.stopPropagation()
                onActivate(t.id)
              }
        }
        onKeyDown={readOnly ? undefined : (e) => onKey(e, t.id, onActivate)}
      >
        {readOnly ? <title>{ariaText}</title> : null}
        {hitBox ? (
          <rect
            data-hit-area="1"
            x={-hitBox.w / 2}
            y={-hitBox.h / 2}
            width={hitBox.w}
            height={hitBox.h}
            fill="transparent"
            pointerEvents="none"
          />
        ) : null}
        <circle r={r + 2} fill="transparent" pointerEvents="none" />
        <circle
          className="focus-ring opacity-0"
          r={r + 4}
          fill="none"
          stroke="var(--ring)"
          strokeWidth={1.5}
          strokeDasharray="2 2"
          pointerEvents="none"
        />
        {searchHighlighted ? (
          <circle r={r + 5} fill="none" stroke="var(--primary)" strokeWidth={3} pointerEvents="none" />
        ) : null}
        {selected ? (
          <PickedCircleRing r={r} />
        ) : groupHighlighted ? (
          <ClusterCircleRing r={r} />
        ) : pickHint ? (
          <circle
            r={r + 2.8}
            fill="none"
            stroke="var(--foreground)"
            strokeOpacity={0.35}
            strokeWidth={1}
            strokeDasharray="2 2"
            pointerEvents="none"
          />
        ) : null}
        <circle
          r={r}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeDasharray={dashed ? "2.5 2" : undefined}
          filter={!dim && !dashed ? "url(#table-elevation)" : undefined}
        />
        {otherSession ? (
          // Ghế tròn quá nhỏ để gấp góc: chấm màu phiên khác trên vành, phía trên phải.
          <SessionFoldDot
            x={r * 0.72}
            y={-r * 0.72}
            session={otherSession}
            tableLabel={tableLabel(t.code)}
            interactive={false}
            onActivate={activateOtherSession}
          />
        ) : null}
        <text
          data-cell-label="primary"
          x={barLayout.codeX || undefined}
          y={barLayout.codeY}
          textAnchor="middle"
          fontSize={barLayout.codeFontSize}
          fontWeight={700}
          fontFamily="var(--font-sans)"
          letterSpacing={barLayout.subText ? (String(t.seqNo ?? "").length >= 2 ? -0.45 : -0.3) : undefined}
          fill={textColor}
          stroke={state === "oos" ? "var(--floor)" : undefined}
          strokeWidth={state === "oos" ? 2.2 : undefined}
          strokeLinejoin={state === "oos" ? "round" : undefined}
          paintOrder={state === "oos" ? "stroke" : undefined}
          {...barLayout.codeFit}
        >
          {t.seqNo}
        </text>
        {barLayout.subText ? (
          <text
            data-cell-label="sub"
            x={barLayout.subX || undefined}
            y={barLayout.subY}
            textAnchor="middle"
            fontSize={barLayout.subFontSize}
            fontWeight={barLayout.subFontWeight}
            fontFamily="var(--font-sans)"
            letterSpacing={barLayout.subLetterSpacing}
            style={isBookedState && !cellTone && !seated ? { fontVariantNumeric: "proportional-nums" } : undefined}
            fill={textColor}
            opacity={1}
            {...barLayout.subFit}
          >
            {barLayout.subText}
          </text>
        ) : null}
        {/* No count / turn badge and no corner icons on a bar seat. A seat is a 20-unit
            circle, so a badge hung on its rim lands on the neighbouring seat; the guest
            details for the bar live in the "Khách quầy bar" panel beside the counter. */}
        {claim?.paid ? <PaidDot x={r * 0.72} y={r * 0.72} radius={4.3} /> : null}
      </g>
      {otherSession && sessionFoldInteractive ? (
        <SessionFoldHit
          x={t.x + r * 0.72}
          y={t.y - r * 0.72}
          session={otherSession}
          tableLabel={tableLabel(t.code)}
          onActivate={activateOtherSession}
        >
          <circle r={3.6 + SESSION_FOLD_HIT_PAD} fill="transparent" />
        </SessionFoldHit>
      ) : null}
      </>
    )
  }

  const hw = t.w / 2
  const hh = t.h / 2
  // Bàn ghép chỉ có một bong bóng, ở ô mang số khách.
  const noteShown = showNote && isAnchor && hasActiveClaim && hasNote(claim?.note)
  const noteBox = noteShown && LARGE_CELLS ? noteBubbleBox(t) : null
  const noteStrip = noteBox ? noteBox.right - noteBox.left : 0
  const cornerGeo = getTableCornerGeometry(t.w, t.h, clusterPad, { sessionFold: Boolean(otherSession), noteStrip })
  const hasStaleMark = Boolean(fs?.staleFromPreviousDay)
  const noteCorner = noteShown && !LARGE_CELLS ? noteCornerBubble(cornerGeo, isTurnAnchor ? turnCount : null) : null
  const cellObstacles = LARGE_CELLS
    ? ((noteBox ? undefined : groupObstacles) ??
      largeCellObstacles(t, fs, { isAnchor, turnCount, clusterPad, noteStrip }))
    : []
  const cellLayout = cellTone && !LARGE_CELLS
    ? resolveRegularCellLabelLayout({
        table: { code: tableLabel(t.code), w: t.w, h: t.h },
        strokeWidth,
        clusterPad,
        claim: !cellTone && hasActiveClaim ? claim : null,
        subText: cellSubText,
        preferTimeIcon,
        suppressGuestName,
        showCountBadge: showCountBadgeOnCell,
        turnCount,
        isTurnAnchor,
        hasStaleMark,
        isAnchor,
        hasActiveClaim,
        cornerIcons,
        hasSessionFold: Boolean(otherSession),
      })
    : resolveReceptionCellLayout({
        table: { code: tableLabel(t.code), w: t.w, h: t.h },
        strokeWidth,
        highlight: highlighted,
        claim: hasActiveClaim && !cellTone ? claim : null,
        subText: cellSubText,
        phoneDigits,
        obstacles: cellObstacles,
        timeIcon: preferTimeIcon,
        suppressGuestName,
        noteStrip,
      })
  const oosHaloProps =
    state === "oos"
      ? {
          stroke: "var(--floor)",
          strokeWidth: 2.2,
          strokeLinejoin: "round" as const,
          paintOrder: "stroke" as const,
        }
      : {}
  return (
    <>
    <g
      transform={`translate(${t.x} ${t.y})`}
      role={readOnly ? "img" : "button"}
      tabIndex={dim ? -1 : 0}
      aria-label={ariaText}
      aria-pressed={readOnly ? undefined : selected}
      aria-disabled={readOnly ? undefined : disabled}
      data-group-id={groupId ?? undefined}
      data-group-highlighted={groupHighlighted || undefined}
      data-combined-codes={combinedCodes || undefined}
      data-is-group={isGroup ? "true" : undefined}
      data-is-anchor={isGroup ? (isAnchor ? "true" : "false") : undefined}
      data-search-highlighted={searchHighlighted || undefined}
      className={`${readOnly ? "cursor-default" : disabled ? "cursor-not-allowed" : "cursor-pointer"} outline-none [&:focus-visible_.focus-ring]:opacity-100`}
      opacity={dim ? 0.3 : 1}
      onClick={
        readOnly
          ? undefined
          : (e) => {
              e.stopPropagation()
              onActivate(t.id)
            }
      }
      onKeyDown={readOnly ? undefined : (e) => onKey(e, t.id, onActivate)}
    >
      {readOnly ? <title>{ariaText}</title> : null}
      {hitBox ? (
        <rect
          data-hit-area="1"
          x={-hitBox.w / 2}
          y={-hitBox.h / 2}
          width={hitBox.w}
          height={hitBox.h}
          fill="transparent"
          pointerEvents="none"
        />
      ) : null}
      <rect x={-hw - 2} y={-hh - 2} width={t.w + 4} height={t.h + 4} fill="transparent" pointerEvents="none" />
      <rect
        className="focus-ring opacity-0"
        x={-hw - 6}
        y={-hh - 6}
        width={t.w + 12}
        height={t.h + 12}
        rx={7}
        fill="none"
        stroke="var(--ring)"
        strokeWidth={1.5}
        strokeDasharray="3 2"
        pointerEvents="none"
      />
      {searchHighlighted ? (
        <rect
          x={-hw - 9}
          y={-hh - 9}
          width={t.w + 18}
          height={t.h + 18}
          rx={9}
          fill="none"
          stroke="var(--primary)"
          strokeWidth={3}
          pointerEvents="none"
        />
      ) : null}
      {selected ? (
        <PickedRectRing w={t.w} h={t.h} />
      ) : groupHighlighted ? (
        <ClusterRectRing w={t.w} h={t.h} />
      ) : pickHint ? (
        <rect
          x={-hw - 2.6}
          y={-hh - 2.6}
          width={t.w + 5.2}
          height={t.h + 5.2}
          rx={6}
          fill="none"
          stroke="var(--foreground)"
          strokeOpacity={0.35}
          strokeWidth={1}
          strokeDasharray="3 3"
          pointerEvents="none"
        />
      ) : null}
      <Chairs
        t={t}
        color={cellTone ? cellTone.color : state === "free" || state === "spare" ? "var(--table-line)" : meta.color}
      />
      <rect
        x={-hw}
        y={-hh}
        width={t.w}
        height={t.h}
        rx={8}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeDasharray={dashed ? "3.5 2.5" : undefined}
        filter={!dim && !dashed ? "url(#table-elevation)" : undefined}
      />
      {otherSession && cornerGeo.sessionFold ? (
        <SessionFold
          hw={hw}
          hh={hh}
          leg={cornerGeo.sessionFold.leg}
          session={otherSession}
          tableLabel={tableLabel(t.code)}
          interactive={false}
          onActivate={activateOtherSession}
        />
      ) : null}
      {noteBox ? (
        <NoteBubbleGlyph
          box={noteBox}
          foldLeg={otherSession ? cornerGeo.sessionFold?.leg : 0}
          strokeWidth={strokeWidth}
          color={textColor}
          background={fill}
        />
      ) : null}
      {highlighted ? <HighlightTableIcon w={t.w} h={t.h} strokeWidth={strokeWidth} color={textColor} /> : null}
      {cellLayout.codeLine ? (
        <text
          data-cell-label="code"
          x={cellLayout.codeLine.x || undefined}
          y={cellLayout.codeLine.y}
          textAnchor="middle"
          fontSize={cellLayout.codeLine.fontSize}
          fontWeight={cellLayout.codeLine.fontWeight}
          fontFamily="var(--font-sans)"
          letterSpacing={cellLayout.codeLine.letterSpacing}
          fill={textColor}
          {...oosHaloProps}
          {...cellLayout.codeLine.fit}
        >
          {cellLayout.codeLine.text}
        </text>
      ) : null}
      <text
        data-cell-label="primary"
        x={cellLayout.primaryLine.x || undefined}
        y={cellLayout.primaryLine.y}
        textAnchor="middle"
        fontSize={cellLayout.primaryLine.fontSize}
        fontWeight={cellLayout.primaryLine.fontWeight}
        fontFamily="var(--font-sans)"
        letterSpacing={cellLayout.primaryLine.letterSpacing}
        fill={textColor}
        {...oosHaloProps}
        {...cellLayout.primaryLine.fit}
      >
        {highlighted && cellLayout.primaryLine.text.startsWith(tableLabel(t.code)) ? (
          <>
            <tspan fontWeight={900}>{tableLabel(t.code)}</tspan>
            {cellLayout.primaryLine.text.slice(tableLabel(t.code).length)}
          </>
        ) : (
          cellLayout.primaryLine.text
        )}
      </text>
      {cellLayout.subLine ? (
        <g>
          {cellLayout.subLine.showTimeIcon ? (
            <g
              transform={`translate(${cellLayout.subLine.iconX} ${cellLayout.subLine.iconY})${
                cellLayout.subLine.iconScale ? ` scale(${cellLayout.subLine.iconScale})` : ""
              }`}
              aria-hidden
              pointerEvents="none"
            >
              <rect
                x={-2.4}
                y={-2.2}
                width={4.8}
                height={4.4}
                rx={0.9}
                fill="none"
                stroke={textColor}
                strokeWidth={0.85}
                opacity={1}
              />
              <line x1={-2.4} y1={-0.7} x2={2.4} y2={-0.7} stroke={textColor} strokeWidth={0.8} opacity={1} />
            </g>
          ) : null}
          <text
            data-cell-label="sub"
            x={cellLayout.subLine.x || undefined}
            y={cellLayout.subLine.y}
            textAnchor="middle"
            fontSize={cellLayout.subLine.fontSize}
            fontWeight={cellLayout.subLine.fontWeight}
            fontFamily="var(--font-sans)"
            letterSpacing={cellLayout.subLine.letterSpacing}
            fill={textColor}
            opacity={1}
            {...oosHaloProps}
            {...cellLayout.subLine.fit}
          >
            {cellLayout.subLine.text}
          </text>
          {cellLayout.subLine.phone ? (
            <>
              <CellPhoneIcon
                x={cellLayout.subLine.phone.iconX}
                y={cellLayout.subLine.phone.iconY}
                scale={cellLayout.subLine.iconScale}
                color={textColor}
              />
              <text
                data-cell-label="phone"
                x={cellLayout.subLine.phone.x || undefined}
                y={cellLayout.subLine.y}
                textAnchor="middle"
                fontSize={cellLayout.subLine.fontSize}
                fontWeight={cellLayout.subLine.fontWeight}
                fontFamily="var(--font-sans)"
                letterSpacing={cellLayout.subLine.letterSpacing}
                fill={textColor}
                {...oosHaloProps}
              >
                {cellLayout.subLine.phone.text}
              </text>
            </>
          ) : null}
        </g>
      ) : null}

      {/* Top-left: guest count badge (number only, once per booking on first member) */}
      {showCountBadgeOnCell && claim?.partySize ? (
        <GuestCountBadge
          count={claim.partySize}
          x={cornerGeo.guestBadge.centerXFor(claim.partySize)}
          y={cornerGeo.guestBadge.y}
          color={cellTone ? cellTone.color : meta.color}
          textColor={badgeTextColor}
          width={cornerGeo.guestBadge.widthFor(claim.partySize)}
          height={cornerGeo.guestBadge.height}
        />
      ) : null}

      {noteCorner ? (
        <NoteCornerGlyph
          x={noteCorner.x}
          y={noteCorner.y}
          h={noteCorner.h}
          tail={noteCorner.tail}
          color={textColor}
          background={fill}
        />
      ) : null}
      {/* Top-right: TurnBadge showing checked-in turn count from 2 upwards */}
      <TurnBadge
        count={isTurnAnchor ? turnCount : null}
        x={cornerGeo.turnBadge.centerXFor(turnCount ?? 2)}
        y={cornerGeo.turnBadge.y}
        size={cornerGeo.turnBadge.r}
      />

      {/* Bottom-left: new/regular guest icon */}
      {hasActiveClaim && isAnchor && cornerIcons.bottomLeft.length > 0 ? (
        <TableIcons
          iconKeys={cornerIcons.bottomLeft}
          x={cornerGeo.bottomLeftIcons.x}
          y={cornerGeo.bottomLeftIcons.y}
          direction="right"
          radius={cornerGeo.bottomLeftIcons.radiusFor(cornerIcons.bottomLeft.length, cornerIcons.bottomRight.length)}
          step={cornerGeo.bottomLeftIcons.stepFor(cornerIcons.bottomLeft.length, cornerIcons.bottomRight.length)}
          data-testid="table-icons-bottom-left"
        />
      ) : null}

      {/* Bottom-right: Bàn sếp (star), Chỉ định (pin), Sinh nhật (cake) */}
      {hasActiveClaim && isAnchor && cornerIcons.bottomRight.length > 0 ? (
        <TableIcons
          iconKeys={cornerIcons.bottomRight}
          x={cornerGeo.bottomRightIcons.x}
          y={cornerGeo.bottomRightIcons.y}
          direction="left"
          radius={cornerGeo.bottomRightIcons.radiusFor(cornerIcons.bottomRight.length, cornerIcons.bottomLeft.length)}
          step={cornerGeo.bottomRightIcons.stepFor(cornerIcons.bottomRight.length, cornerIcons.bottomLeft.length)}
          data-testid="table-icons-bottom-right"
        />
      ) : null}

      {claim?.paid && cornerIcons.bottomRight.length === 0 ? (
        <PaidDot
          x={cornerGeo.bottomRightIcons.x}
          y={cornerGeo.bottomRightIcons.y}
          radius={cornerGeo.bottomRightIcons.radius}
        />
      ) : null}
      {fs?.staleFromPreviousDay ? (
        <StaleMark
          x={cornerGeo.staleMark.xFor(showCountBadgeOnCell ? claim?.partySize : null)}
          y={cornerGeo.staleMark.y}
          r={cornerGeo.staleMark.r}
        />
      ) : null}
    </g>
    {noteShown && noteHit && onOpenNote ? (
      <NoteBubbleHit
        x={t.x}
        y={t.y}
        box={noteCorner ? reachCornerBubble(noteHit, noteCorner) : noteHit}
        label={`bàn ${tableLabel(t.code)}`}
        onOpen={() => onOpenNote(t.id)}
      />
    ) : null}
    {otherSession && cornerGeo.sessionFold && sessionFoldInteractive ? (
      <SessionFoldHit
        x={t.x}
        y={t.y}
        session={otherSession}
        tableLabel={tableLabel(t.code)}
        onActivate={activateOtherSession}
      >
        <rect
          x={hw - cornerGeo.sessionFold.leg - SESSION_FOLD_HIT_PAD}
          y={-hh - SESSION_FOLD_HIT_PAD}
          width={cornerGeo.sessionFold.leg + 2 * SESSION_FOLD_HIT_PAD}
          height={cornerGeo.sessionFold.leg + 2 * SESSION_FOLD_HIT_PAD}
          fill="transparent"
        />
      </SessionFoldHit>
    ) : null}
    </>
  )
})

/** Vùng chạm của góc gấp rộng hơn hình vẽ (đơn vị sơ đồ), để ngón tay trúng được trên điện thoại. */
const SESSION_FOLD_HIT_PAD = 4

function sessionFoldAria(session: TableSessionView, tableLabelText: string): string {
  return `${tableLabelText}: xem phiên ${session.sessionNo} (${STATE_META[session.state].label}, ${fmtTime(session.arrivalAt)})`
}

function sessionFoldEvents(interactive: boolean, onActivate: () => void) {
  if (!interactive) return { pointerEvents: "none" as const }
  return {
    role: "button" as const,
    tabIndex: 0,
    style: { cursor: "pointer" },
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation()
      onActivate()
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return
      e.preventDefault()
      e.stopPropagation()
      onActivate()
    },
  }
}

/**
 * 14/12/2026 (phương án A): góc trên phải ô bàn gấp lại, tô màu trạng thái của phiên khác và ghi số
 * phiên. Chạm vào (khi `interactive`) mở bàn ở phiên đó.
 */
function SessionFold({
  hw,
  hh,
  leg,
  session,
  tableLabel: label,
  interactive,
  onActivate,
}: {
  hw: number
  hh: number
  leg: number
  session: TableSessionView
  tableLabel: string
  interactive: boolean
  onActivate: () => void
}) {
  const corner = Math.min(4.5, leg / 2)
  const fontSize = Number((leg * 0.5).toFixed(2))
  return (
    <g
      data-session-fold={session.sessionNo}
      data-session-state={session.state}
      aria-label={interactive ? sessionFoldAria(session, label) : undefined}
      {...sessionFoldEvents(interactive, onActivate)}
    >
      {interactive ? (
        <rect
          x={hw - leg - SESSION_FOLD_HIT_PAD}
          y={-hh - SESSION_FOLD_HIT_PAD}
          width={leg + 2 * SESSION_FOLD_HIT_PAD}
          height={leg + 2 * SESSION_FOLD_HIT_PAD}
          fill="transparent"
        />
      ) : null}
      <path
        d={`M ${hw - leg} ${-hh} H ${hw - corner} A ${corner} ${corner} 0 0 1 ${hw} ${-hh + corner} V ${-hh + leg} Z`}
        fill={STATE_META[session.state].color}
      />
      <line x1={hw - leg} y1={-hh} x2={hw} y2={-hh + leg} stroke="#ffffff" strokeWidth={0.9} />
      <text
        x={hw - leg * 0.3}
        y={-hh + leg * 0.3 + fontSize * 0.36}
        textAnchor="middle"
        fontSize={fontSize}
        fontWeight={800}
        fontFamily="var(--font-sans)"
        fill="#ffffff"
        className="tabular-nums select-none"
        pointerEvents="none"
      >
        {session.sessionNo}
      </text>
    </g>
  )
}

/**
 * REC-BUG-016 (15/12/2026): vùng chạm của góc gấp phiên khác. Nó nằm NGANG HÀNG với ô bàn chứ không lồng bên
 * trong — ô bàn đã là một nút (`role="button"`), nút lồng trong nút làm trình đọc màn hình và axe báo lỗi
 * nested-interactive. Hình vẽ góc gấp vẫn nằm trong ô (không nhận chạm), nên thứ tự vẽ giữ nguyên.
 */
function SessionFoldHit({
  x,
  y,
  session,
  tableLabel: label,
  onActivate,
  children,
}: {
  x: number
  y: number
  session: TableSessionView
  tableLabel: string
  onActivate: () => void
  children: ReactNode
}) {
  return (
    <g
      transform={`translate(${x} ${y})`}
      data-session-fold-hit={session.sessionNo}
      aria-label={sessionFoldAria(session, label)}
      {...sessionFoldEvents(true, onActivate)}
    >
      {children}
    </g>
  )
}

/** Bản cho ghế/bàn tròn: chấm màu phiên khác trên vành. */
function SessionFoldDot({
  x,
  y,
  session,
  tableLabel: label,
  interactive,
  onActivate,
}: {
  x: number
  y: number
  session: TableSessionView
  tableLabel: string
  interactive: boolean
  onActivate: () => void
}) {
  return (
    <g
      transform={`translate(${x} ${y})`}
      data-session-fold={session.sessionNo}
      data-session-state={session.state}
      aria-label={interactive ? sessionFoldAria(session, label) : undefined}
      {...sessionFoldEvents(interactive, onActivate)}
    >
      {interactive ? <circle r={3.6 + SESSION_FOLD_HIT_PAD} fill="transparent" /> : null}
      <circle r={3.6} fill={STATE_META[session.state].color} stroke="#ffffff" strokeWidth={0.8} />
    </g>
  )
}

function PaidDot({ x, y, radius = 5.2 }: { x: number; y: number; radius?: number }) {
  return (
    <g transform={`translate(${x} ${y})`} aria-hidden pointerEvents="none">
      <circle r={radius} fill="var(--background)" stroke="var(--st-seated)" strokeWidth={0.9} />
      <path
        transform={radius > 5.5 ? `scale(${Number((radius / 5.5).toFixed(2))})` : undefined}
        d={radius < 5 ? "M-1.9 0.1 L-0.4 1.5 L2.0 -1.2" : "M-2.2 0.1 L-0.5 1.7 L2.3 -1.4"}
        fill="none"
        stroke="var(--st-seated)"
        strokeWidth={1.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
  )
}

function StaleMark({ x, y, r = 5 }: { x: number; y: number; r?: number }) {
  const scale = r / 5
  return (
    <g transform={`translate(${x} ${y})`} aria-hidden pointerEvents="none">
      <circle r={r} fill="var(--st-late)" />
      <text
        y={Number((2.4 * scale).toFixed(2))}
        textAnchor="middle"
        fontSize={Number((7 * scale).toFixed(2))}
        fontWeight={700}
        fill="var(--destructive-foreground)"
      >
        !
      </text>
    </g>
  )
}

const AVAIL_LABEL: Record<AvailabilityStatus, string> = {
  available: "trống",
  too_small: "",
  reserved: "đã đặt",
  occupied_unknown_end: "có khách",
  spare: "sơ cua",
  oos: "ngưng",
  not_bookable: "khu chờ",
  past: "",
}

const AvailabilityGlyph = memo(function AvailabilityGlyph({
  table: t,
  group,
  tableMap,
  selected,
  groupHighlighted,
  dim,
  pickHint,
  disabled,
  minHitSvg = MIN_TABLE_HIT_PX,
  onActivate,
  avail,
}: GlyphBase & { avail?: TableAvailability }) {
  const status = avail?.status ?? "available"
  const ok = status === "available"
  const blocked = status === "reserved" || status === "occupied_unknown_end"
  const faded = !ok && !blocked && status !== "spare"
  const isGroup = !!group
  const groupId = group?.id
  const stroke = selected
    ? "var(--st-reserved)"
    : ok
      ? "var(--foreground)"
      : blocked
        ? "var(--st-reserved)"
        : "var(--table-line)"
  const strokeWidth = cellStrokeWidth(isGroup)
  const fill = selected
    ? "var(--st-reserved-tint)"
    : ok
      ? "var(--surface-2)"
      : blocked
        ? "var(--st-reserved-tint)"
        : status === "oos"
          ? "url(#hatch)"
          : status === "spare"
            ? STATE_META.spare.tint
            : "var(--surface-1)"
  const textColor = selected || blocked ? "var(--st-reserved-ink)" : "var(--foreground)"
  const sub =
    status === "reserved" && avail?.claimStartsAt
      ? fmtTime(avail.claimStartsAt)
      : status === "too_small"
        ? `${t.capacity} chỗ`
        : AVAIL_LABEL[status]
  const desc = `${t.kind === "BAR_SEAT" ? `Ghế Bar ${t.seqNo}` : `Bàn ${tableLabel(t.code)}`}: ${avail?.reason || AVAIL_LABEL[status] || ""}`
  const opacity = dim ? 0.3 : faded ? 0.45 : 1
  const combinedCodes =
    isGroup && group?.tableIds
      ? group.tableIds
          .map((id) => tableMap?.get(id)?.code)
          .filter(Boolean)
          .join(" ")
      : undefined

  const hitBox = computeTableHitBox(t, minHitSvg)

  if (isRoundBarSeat(t)) {
    const r = Math.max(9, (t.w || 20) / 2)
    return (
      <g
        transform={`translate(${t.x} ${t.y})`}
        role="button"
        tabIndex={dim ? -1 : 0}
        aria-label={desc}
        aria-pressed={selected}
        aria-disabled={disabled}
        data-group-id={groupId ?? undefined}
        data-group-highlighted={groupHighlighted || undefined}
        data-combined-codes={combinedCodes || undefined}
        data-is-group={isGroup ? "true" : undefined}
        className={`${disabled ? "cursor-not-allowed" : "cursor-pointer"} outline-none [&:focus-visible_.focus-ring]:opacity-100`}
        opacity={opacity}
        onClick={(e) => {
          e.stopPropagation()
          onActivate(t.id)
        }}
        onKeyDown={(e) => onKey(e, t.id, onActivate)}
      >
        <rect
          data-hit-area="1"
          x={-hitBox.w / 2}
          y={-hitBox.h / 2}
          width={hitBox.w}
          height={hitBox.h}
          fill="transparent"
          pointerEvents="none"
        />
        <circle r={r + 2} fill="transparent" pointerEvents="none" />
        <circle
          className="focus-ring opacity-0"
          r={r + 3.5}
          fill="none"
          stroke="var(--ring)"
          strokeWidth={1.5}
          strokeDasharray="2 2"
          pointerEvents="none"
        />
        {selected ? (
          <PickedCircleRing r={r} />
        ) : groupHighlighted ? (
          <ClusterCircleRing r={r} />
        ) : pickHint ? (
          <circle
            r={r + 2.8}
            fill="none"
            stroke="var(--foreground)"
            strokeOpacity={0.3}
            strokeDasharray="2 2"
            pointerEvents="none"
          />
        ) : null}
        <circle
          r={r}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeDasharray={status === "spare" ? "2.5 2" : undefined}
        />
        <text
          data-cell-label="primary"
          y={3.4}
          textAnchor="middle"
          fontSize={9.5}
          fontWeight={700}
          fontFamily="var(--font-sans)"
          fill={textColor}
          stroke={status === "oos" ? "var(--floor)" : undefined}
          strokeWidth={status === "oos" ? 2.2 : undefined}
          strokeLinejoin={status === "oos" ? "round" : undefined}
          paintOrder={status === "oos" ? "stroke" : undefined}
        >
          {t.seqNo}
        </text>
      </g>
    )
  }
  const hw = t.w / 2
  const hh = t.h / 2
  const isReservedTime = status === "reserved" && Boolean(avail?.claimStartsAt)
  const availSafeWidth = Math.max(12, t.w - strokeWidth - CELL_INNER_PADDING * 2 - 3.6)
  // Ô lớn (MID9, Blank): phóng cả cỡ chữ lẫn vị trí dòng quanh tâm ô, vừa chiều cao ô.
  const availScale = LARGE_CELLS
    ? Math.max(1, Math.min(t.w >= LARGE_CELL_MIN_WIDTH ? 1.15 : 1.05, t.h / 32))
    : 1
  const availCodeFontSize = availScale * (isReservedTime ? (hh <= 16 ? 9.8 : 10.5) : CELL_EMPTY_CODE_FONT_SIZE)
  const availCodeY = availScale * (sub ? (isReservedTime ? (hh <= 16 ? -2.2 : -2.6) : -2.6) : 4)
  const availSubFontSize =
    availScale *
    (isReservedTime ? AVAIL_TIME_FONT_SIZE : t.w <= 48 && sub.length >= 7 ? 9.6 : AVAIL_SUB_FONT_SIZE)
  const availSubLetterSpacing = isReservedTime ? -0.35 : -0.35
  const availSubY = availScale * (isReservedTime ? (hh <= 16 ? 9.8 : 10.2) : hh <= 16 ? 8.3 : 8.8)
  return (
    <g
      transform={`translate(${t.x} ${t.y})`}
      role="button"
      tabIndex={dim ? -1 : 0}
      aria-label={desc}
      aria-pressed={selected}
      aria-disabled={disabled}
      data-group-id={groupId ?? undefined}
      data-group-highlighted={groupHighlighted || undefined}
      data-combined-codes={combinedCodes || undefined}
      data-is-group={isGroup ? "true" : undefined}
      className={`${disabled ? "cursor-not-allowed" : "cursor-pointer"} outline-none [&:focus-visible_.focus-ring]:opacity-100`}
      opacity={opacity}
      onClick={(e) => {
        e.stopPropagation()
        onActivate(t.id)
      }}
      onKeyDown={(e) => onKey(e, t.id, onActivate)}
    >
      <rect
        data-hit-area="1"
        x={-hitBox.w / 2}
        y={-hitBox.h / 2}
        width={hitBox.w}
        height={hitBox.h}
        fill="transparent"
        pointerEvents="none"
      />
      <rect x={-hw - 2} y={-hh - 2} width={t.w + 4} height={t.h + 4} fill="transparent" pointerEvents="none" />
      <rect
        className="focus-ring opacity-0"
        x={-hw - 6}
        y={-hh - 6}
        width={t.w + 12}
        height={t.h + 12}
        rx={7}
        fill="none"
        stroke="var(--ring)"
        strokeWidth={1.5}
        strokeDasharray="3 2"
        pointerEvents="none"
      />
      {selected || groupHighlighted ? (
        <rect
          x={-hw - 2.6}
          y={-hh - 2.6}
          width={t.w + 5.2}
          height={t.h + 5.2}
          rx={6}
          fill="none"
          stroke="#64748B"
          strokeWidth={1.5}
          strokeDasharray="5 3"
          data-selection-ring="1"
          pointerEvents="none"
        />
      ) : pickHint && !selected ? (
        <rect
          x={-hw - 2.6}
          y={-hh - 2.6}
          width={t.w + 5.2}
          height={t.h + 5.2}
          rx={6}
          fill="none"
          stroke="var(--foreground)"
          strokeOpacity={0.3}
          strokeDasharray="3 3"
          pointerEvents="none"
        />
      ) : null}
      <Chairs t={t} color={ok || selected ? "var(--foreground)" : "var(--table-line)"} />
      <rect
        x={-hw}
        y={-hh}
        width={t.w}
        height={t.h}
        rx={8}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeDasharray={status === "spare" ? "3.5 2.5" : undefined}
        filter={!dim && status !== "spare" ? "url(#table-elevation)" : undefined}
      />
      <text
        data-cell-label="primary"
        y={availCodeY}
        textAnchor="middle"
        fontSize={availCodeFontSize}
        fontWeight={700}
        fontFamily="var(--font-sans)"
        letterSpacing={-0.4}
        fill={textColor}
        stroke={status === "oos" ? "var(--floor)" : undefined}
        strokeWidth={status === "oos" ? 2.2 : undefined}
        strokeLinejoin={status === "oos" ? "round" : undefined}
        paintOrder={status === "oos" ? "stroke" : undefined}
        {...fitSvgTextToWidth(tableLabel(t.code), availCodeFontSize, availSafeWidth, -0.4, 700)}
      >
        {tableLabel(t.code)}
      </text>
      {sub ? (
        <text
          data-cell-label="sub"
          y={availSubY}
          textAnchor="middle"
          fontSize={availSubFontSize}
          fontWeight={700}
          fontFamily="var(--font-sans)"
          letterSpacing={availSubLetterSpacing}
          fill={textColor}
          opacity={1}
          stroke={status === "oos" ? "var(--floor)" : undefined}
          strokeWidth={status === "oos" ? 2.2 : undefined}
          strokeLinejoin={status === "oos" ? "round" : undefined}
          paintOrder={status === "oos" ? "stroke" : undefined}
          {...fitSvgTextToWidth(sub, availSubFontSize, availSafeWidth, availSubLetterSpacing, 700)}
        >
          {sub}
        </text>
      ) : null}
    </g>
  )
})

export interface ReadOnlyFloorMapProps {
  tables: TableView[]
  /** 20/12/2026: bàn có cổ đông đang sáng (nút ⭐). */
  goldIds?: number[]
  zones?: ZoneView[]
  states?: Map<number, FloorTableState>
  groups?: FloorGroup[]
  now: Date
  /**
   * Role/permission gate for guest names (e.g. `customer.view_masked`).
   * Fail-closed (`false`) by default: omits guest names from tiles, BarGuestList, and ARIA when false.
   */
  canViewGuestNames?: boolean
  className?: string
  ariaLabel?: string
}

/**
 * Thin read-only adapter over FloorCanvas for non-interactive observation views (e.g. Admin Shift Overview).
 * Disables every selection, booking, move, merge, split, waitlist, overlay, and UI-store mutation path,
 * and enforces the single-place guest-name visibility gate (`canViewGuestNames`).
 */
export function ReadOnlyFloorMap({
  tables,
  zones = [],
  states,
  groups,
  now,
  canViewGuestNames = false,
  className,
  ariaLabel = "Sơ đồ bàn chỉ xem",
  goldIds,
}: ReadOnlyFloorMapProps) {
  return (
    <FloorCanvas
      readOnly
      goldIds={goldIds}
      hideGuestNames={!canViewGuestNames}
      tables={tables}
      zones={zones}
      states={states}
      groups={groups}
      now={now}
      className={className}
      ariaLabel={ariaLabel}
    />
  )
}

/**
 * Ống nghe điện thoại nhỏ (~5,4 đơn vị, cao bằng chữ hoa) trước 3 số cuối SĐT trên ô bàn, cùng cỡ với đồng hồ trước
 * giờ. Đặc ruột để còn rõ ở cỡ này. Hình theo biểu tượng `phone` của lucide (ISC).
 */
function CellPhoneIcon({ x, y, color, scale = 1 }: { x: number; y: number; color: string; scale?: number }) {
  return (
    <path
      transform={`translate(${x - 2.7 * scale} ${y - 2.7 * scale}) scale(${0.225 * scale})`}
      d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"
      fill={color}
      aria-hidden
      pointerEvents="none"
    />
  )
}
