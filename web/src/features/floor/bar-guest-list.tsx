/**
 * BarGuestList - Presentational guest list component sitting inside
 * the empty inner rectangle of the bar zone ("Khu pha chế" area).
 *
 * Implements M1 requirements:
 * - Title "Khách quầy bar" 12-13px, medium bold.
 * - Content 10-12px, line height 1.3-1.4, small padding, not touching the frame.
 * - Mỗi khách một dòng: ghế, giờ, số khách rồi tên khách ở cuối dòng.
 * - Tên khách dài thì cắt bớt bằng truncate (vẫn xem đủ qua title/aria-label).
 * - Internal scrolling when long, nothing overflows the frame.
 * - Scales to real screen pixels via mapScale prop counter-scaling.
 * - Accessible list semantics with full name in aria-label and status icon cues.
 * - Configurable empty state ("title-only" or "hidden").
 */

import { EVENT_GUEST_EMOJI, EVENT_GUEST_LABEL, EventStickerIcon } from "./event-sticker"
import { barGuestListPixelScale, planUiScale } from "./phone-plan-fit"
import { Maximize2, MessageCircleMore, Users } from "lucide-react"
import { CancelDropBox } from "./cancel-drop-zone"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react"
import { STATE_META } from "@/components/status-meta"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { FloorGroup, FloorTableState, TableView } from "@/domain/models"
import { cn } from "@/lib/utils"
import { useBackLayer } from "@/lib/use-back-layer"
import {
  BAR_GUEST_LIST_GAP_PX,
  barTopSeatRowBottom,
  buildBarGuestRows,
  DEFAULT_BAR_GUEST_LIST_BOUNDS,
  isPhoneLikeGuestName,
  type BarGuestRow,
} from "./bar-guest-rows"
import { hasNote } from "./floor-visual-rules"

/**
 * Chiều cao thật của từng phần, tính bằng pixel màn hình (xem markup bên dưới).
 *
 * Đây chỉ là ước lượng cho lần vẽ đầu (và cho render phía máy chủ); sau khi gắn
 * vào DOM thì chiều cao được đo thật bằng ResizeObserver, nên tên khách dài
 * xuống hai dòng cũng không bị cắt.
 */
// tiêu đề: đã bỏ khỏi màn hình (05/12/2026), chỉ còn cho trình đọc màn hình
const HEADER_PIXEL_HEIGHT = 0
/**
 * a Luân 05/12/2026: MỘT dòng cho mỗi khách — mã ghế, số khách, giờ, tên khách và ký hiệu nằm
 * cùng hàng, tên dài thì cắt bớt. Khung vì thế chỉ cao bằng số khách, chiếm ít sơ đồ nhất có thể.
 *
 * 26px là chiều cao một dòng trong hệ pixel của danh sách. Danh sách co theo sơ đồ (thấp nhất 75%),
 * nên trên máy nhỏ con số này được nhân lên để dòng trên MÀN HÌNH THẬT không bao giờ thấp hơn
 * `ROW_MIN_SCREEN_PX` — ngưỡng 24x24 của WCAG 2.5.8.
 */
const ROW_BASE_PIXEL_HEIGHT = 26
const ROW_MIN_SCREEN_PX = 24
// divide-y giữa hai dòng
const ROW_DIVIDER_PIXEL_HEIGHT = 1

export interface BarGuestListProps {
  /** Floor tables to derive bar rows from */
  tables?: TableView[]
  /** Live states for tables */
  states?: Map<number, FloorTableState> | FloorTableState[] | null
  /** Floor groups */
  groups?: FloorGroup[] | null
  /** Pre-computed rows (takes precedence over tables & states if provided) */
  rows?: BarGuestRow[]
  /** Current zoom/fit scale factor (view.k in FloorCanvas) for real screen pixel rendering */
  mapScale?: number
  /** Bounds inside SVG floor space (defaults to DEFAULT_BAR_GUEST_LIST_BOUNDS) */
  x?: number
  y?: number
  width?: number
  height?: number
  /**
   * Render as SVG <foreignObject> (default), standalone HTML <div>, or "overlay": an absolutely
   * positioned HTML <div> placed OUTSIDE the SVG over the same floor-space box, using `view`.
   *
   * iPhone 11/12/2026: Safari (WebKit) ignores the parent SVG's scale for HTML inside
   * <foreignObject> that has its own layer (transform, scroll box, position) — the list rendered
   * ~1/k too large and spilled past the right wall. The floor canvas therefore uses "overlay".
   */
  as?: "svg" | "html" | "overlay"
  /** Camera of the floor SVG (translate x/y, scale k). Required for `as="overlay"`. */
  view?: { x: number; y: number; k: number }
  /**
   * `as="overlay"`: CSS transition của khung (left/top/width/height) và của lớp co giãn bên trong,
   * phải trùng hiệu ứng của nhóm SVG sơ đồ để hai lớp luôn khớp (xem `cameraTransition`).
   */
  overlayTransition?: string
  overlayContentTransition?: string
  /** Empty state behavior when no rows are active: "title-only" (default) or "hidden" */
  emptyState?: "title-only" | "hidden"
  /**
   * Co chiều cao về đúng số dòng đang có, thay vì luôn chiếm trọn `height`.
   *
   * Dùng cho điện thoại: khung mặc định rộng 166 x 334 trong hệ toạ độ sơ đồ
   * 374 x 732, tức 44% chiều ngang và 46% chiều cao bản vẽ. Trên màn hình to
   * đó là khoảng trống của khu pha chế; trên điện thoại nó là một mảng trắng
   * che gần nửa sơ đồ, và khi chưa có khách thì che chỗ mà không nói gì.
   */
  fitToRows?: boolean
  /** Title text (defaults to "Khách quầy bar") */
  title?: string
  /** Contextual accessible name when multiple floor maps are exposed. */
  ariaLabel?: string
  /** Click handler for selecting a row */
  onRowClick?: (row: BarGuestRow) => void
  /** 29/12/2026: chạm bong bóng ghi chú ở dòng khách. Vắng = không có bong bóng. */
  onOpenNote?: (tableId: number) => void
  /** Read-only mode: render static non-interactive rows (never <button>) and ignore clicks. */
  readOnly?: boolean
  /** Redact guest names from text, title, and accessible labels. */
  hideGuestNames?: boolean
  /** Additional CSS class names */
  className?: string
  /** Optional test identifier */
  "data-testid"?: string
  /**
   * 17/12/2026: đang kéo bàn trên sơ đồ. Khung không còn là chỗ thả để huỷ (thay bằng thùng rác,
   * xem `trash-placement.ts`), nhưng vẫn phải để pointermove/pointerup đi tiếp tới sơ đồ.
   */
  dragging?: boolean
  /** 17/12/2026: 21GAM thả bàn vào khung này để huỷ / trả bàn (`cancelOnBarGuestList`). */
  dropZone?: "off" | "idle" | "armed" | "blocked"
  dropZoneHint?: string | null
}

/**
 * Một dòng khách trong danh sách quầy bar.
 *
 * `variant`:
 * - "compact" (mặc định): dòng nằm trên sơ đồ, gói gọn trong một hàng, tên dài bị cắt bớt.
 * - "full": dòng trong cửa sổ "xem tất cả", rộng rãi, tên hiện đủ không cắt.
 */
function BarGuestRowItem({
  row,
  readOnly,
  hideGuestNames,
  onRowClick,
  onOpenNote,
  minHeight,
  paddingRight,
  variant = "compact",
}: {
  row: BarGuestRow
  readOnly: boolean
  hideGuestNames: boolean
  onRowClick?: (row: BarGuestRow) => void
  onOpenNote?: (tableId: number) => void
  minHeight: number
  paddingRight?: number
  variant?: "compact" | "full"
}): ReactElement {
  const meta = STATE_META[row.state] ?? STATE_META.free
  const statusColor = meta.color
  const statusLabel = meta.label
  const statusShort = meta.short
  const full = variant === "full"

  // Collect active metadata icons in standard priority order
  const activeIcons: { key: string; emoji: string; label: string }[] = []
  if (row.icons.cake) activeIcons.push({ key: "cake", emoji: "🎂", label: "Sinh nhật" })
  if (row.icons.vip) activeIcons.push({ key: "vip", emoji: "⭐", label: "Sếp đặt" })
  if (row.icons.shareholder) activeIcons.push({ key: "shareholder", emoji: "💎", label: "Khách cổ đông" })
  if (row.icons.returning) activeIcons.push({ key: "returning", emoji: "O", label: "Đã từng đặt bàn" })
  if (row.icons.newGuest) activeIcons.push({ key: "newGuest", emoji: "N", label: "Chưa từng đặt bàn" })
  if (row.icons.pin) activeIcons.push({ key: "pin", emoji: "📌", label: "Chỉ định" })
  if (row.icons.event) activeIcons.push({ key: "event", emoji: EVENT_GUEST_EMOJI, label: EVENT_GUEST_LABEL })

  // Cửa sổ "xem tất cả" rộng rãi nên hiện đủ ký hiệu; dòng trên sơ đồ chỉ hiện 2 + (+N).
  const maxVisibleIcons = full ? activeIcons.length : 2
  const visibleIcons = activeIcons.slice(0, maxVisibleIcons)
  const overflowIcons = activeIcons.slice(maxVisibleIcons)
  const overflowCount = overflowIcons.length
  const overflowLabels = overflowIcons.map((i) => i.label).join(", ")
  const allIconLabels = activeIcons.map((i) => i.label).join(", ")

  const displayGuestName = hideGuestNames || (readOnly && isPhoneLikeGuestName(row.guestName)) ? "" : row.guestName
  const displayPhoneLast3 = displayGuestName ? row.phoneLast3 : null
  const rowAriaLabel = [
    row.seatsLabel,
    row.time ? `lúc ${row.time}` : row.seatedTime ? `vào lúc ${row.seatedTime}` : "",
    `${row.partySize} khách`,
    displayGuestName,
    displayPhoneLast3 ? `đuôi số ${displayPhoneLast3}` : "",
    allIconLabels,
    `Trạng thái: ${statusLabel}`,
  ]
    .filter(Boolean)
    .join(", ")

  const rowBody = (
    <>
      {/* a Luân 05/12/2026: TẤT CẢ trên một hàng — chấm trạng thái, mã ghế, số khách, giờ, tên khách
          rồi ký hiệu. Chỉ tên khách được co và cắt bớt, phần còn lại luôn đọc được đủ. */}
      <div className="flex w-full min-w-0 flex-nowrap items-center gap-x-1">
        <span
          data-guest-status=""
          className="inline-block size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: statusColor }}
          aria-hidden="true"
        />
        <span className="shrink-0 text-xs leading-[1.25] font-semibold tracking-tight whitespace-nowrap text-foreground">
          {row.seatsLabel}
        </span>
        <span className="tnum inline-flex shrink-0 items-center gap-0.5 text-xs leading-[1.25] text-muted-foreground">
          <Users className="size-3 opacity-70" aria-hidden="true" />
          {row.partySize}
        </span>
        {row.time || row.seatedTime ? (
          <span className="tnum shrink-0 text-xs leading-[1.25] whitespace-nowrap text-muted-foreground">
            {/* a Luân 05/12/2026: bỏ chữ "vào" cho gọn — giờ đứng một mình đã đủ hiểu, và dòng
                ngắn lại thì tên khách được nhiều chỗ hơn. Nhãn đọc màn hình vẫn giữ "vào lúc"
                để phân biệt giờ đã tới với giờ đặt. */}
            {row.time ?? row.seatedTime}
          </span>
        ) : null}
        {displayGuestName ? (
          <span
            className={cn(
              "min-w-0 flex-1 text-xs leading-[1.25] font-medium text-foreground",
              full ? "[overflow-wrap:anywhere] break-words" : "truncate",
            )}
            title={displayGuestName}
          >
            {displayGuestName}
            {displayPhoneLast3 ? (
              <span className="tnum ml-1 font-normal text-muted-foreground">{`••• ${displayPhoneLast3}`}</span>
            ) : null}
          </span>
        ) : null}
        {activeIcons.length > 0 ? (
          <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 pl-1 text-xs leading-none">
            {visibleIcons.map((icon) =>
              icon.key === "returning" || icon.key === "newGuest" ? (
                // a Luân 05/12/2026: chữ O / N đơn giản, không làm thành icon.
                <span
                  key={icon.key}
                  title={icon.label}
                  aria-label={icon.label}
                  data-icon={icon.key}
                  className="text-xs leading-none font-extrabold text-foreground"
                >
                  {icon.key === "returning" ? "O" : "N"}
                </span>
              ) : (
                <span key={icon.key} title={icon.label} aria-label={icon.label} data-icon={icon.key}>
                  {icon.key === "event" ? <EventStickerIcon /> : icon.emoji}
                </span>
              ),
            )}
            {overflowCount > 0 ? (
              <span
                title={overflowLabels}
                aria-label={`và ${overflowCount} mục khác: ${overflowLabels}`}
                className="text-xs font-semibold text-muted-foreground/80 select-none"
              >
                {`+${overflowCount}`}
              </span>
            ) : null}
            {overflowIcons.length > 0 ? (
              <span className="sr-only">
                {overflowIcons.map((icon) => (
                  <span key={icon.key} title={icon.label} aria-label={icon.label}>
                    {icon.emoji}
                  </span>
                ))}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      <span className="sr-only">{` (${statusShort})`}</span>
    </>
  )

  const noteTableId = onOpenNote && hasNote(row.note) ? row.tableId : undefined
  const boxStyle: CSSProperties = {
    minHeight: `${minHeight}px`,
    paddingRight: paddingRight && noteTableId === undefined ? `${paddingRight}px` : undefined,
  }

  return (
    <li
      role="listitem"
      className={cn(
        "min-w-0 overflow-hidden rounded-none text-xs leading-[1.25]",
        noteTableId !== undefined && "flex items-stretch",
      )}
      style={noteTableId !== undefined && paddingRight ? { paddingRight: `${paddingRight}px` } : undefined}
    >
      {readOnly ? (
        <div
          aria-label={rowAriaLabel}
          data-bar-guest-row=""
          style={boxStyle}
          className="flex w-full min-w-0 cursor-default flex-col items-stretch justify-center overflow-hidden rounded-none px-1 py-0.5 text-left"
        >
          {rowBody}
        </div>
      ) : (
        <button
          type="button"
          data-bar-guest-row=""
          onClick={() => onRowClick?.(row)}
          aria-label={rowAriaLabel}
          style={boxStyle}
          className={cn(
            "flex w-full min-w-0 flex-col items-stretch justify-center overflow-hidden rounded-none px-1 py-0.5 text-left transition-colors focus-visible:bg-surface-2 focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none focus-visible:ring-inset",
            onRowClick ? "cursor-pointer hover:bg-surface-2/80" : "cursor-default hover:bg-surface-2/40",
          )}
        >
          {rowBody}
        </button>
      )}
      {noteTableId !== undefined ? (
        // 29/12/2026: nút ghi chú đứng cạnh nút của dòng, không lồng vào trong.
        <button
          type="button"
          data-bar-guest-note=""
          onClick={() => onOpenNote?.(noteTableId)}
          aria-label={`Ghi chú ${row.seatsLabel}`}
          style={{ minWidth: `${full ? 44 : Math.max(32, minHeight)}px` }}
          className="grid shrink-0 place-items-center border-l border-border-subtle/80 text-foreground hover:bg-surface-2/80 focus-visible:bg-surface-2 focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none focus-visible:ring-inset"
        >
          <MessageCircleMore className={full ? "size-5" : "size-4"} aria-hidden />
        </button>
      ) : null}
    </li>
  )
}

export function BarGuestList({
  tables,
  states,
  groups,
  rows: directRows,
  mapScale = 1,
  x = DEFAULT_BAR_GUEST_LIST_BOUNDS.x,
  y = DEFAULT_BAR_GUEST_LIST_BOUNDS.y,
  width = DEFAULT_BAR_GUEST_LIST_BOUNDS.width,
  height = DEFAULT_BAR_GUEST_LIST_BOUNDS.height,
  as = "svg",
  view,
  overlayTransition,
  overlayContentTransition,
  emptyState = "title-only",
  fitToRows = false,
  title = "Khách quầy bar",
  ariaLabel = title,
  onRowClick,
  onOpenNote,
  readOnly = false,
  hideGuestNames = false,
  className,
  "data-testid": testId = "bar-guest-list",
  dragging = false,
  dropZone = "off",
  dropZoneHint = null,
}: BarGuestListProps): ReactElement | null {
  const rows = useMemo(() => {
    if (directRows) {
      // Feedback 04/12/2026: đuôi ba số biến mất cùng tên khách, không bao giờ ở lại một mình trên
      // dòng đã che tên.
      if (hideGuestNames) return directRows.map((row) => ({ ...row, guestName: "", phoneLast3: null }))
      if (readOnly) {
        return directRows.map((row) =>
          isPhoneLikeGuestName(row.guestName) ? { ...row, guestName: "", phoneLast3: null } : row,
        )
      }
      return directRows
    }
    if (tables) return buildBarGuestRows({ tables, states, groups, hideGuestNames, maskPhoneNames: readOnly })
    return []
  }, [directRows, tables, states, groups, hideGuestNames, readOnly])

  const containerRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLUListElement>(null)
  /** Chiều cao thật của nội dung (pixel màn hình), đo sau khi đã vẽ. */
  const [measuredPixelHeight, setMeasuredPixelHeight] = useState<number | null>(null)
  /** a Luân 05/12/2026: nút phóng to mở cửa sổ xem TOÀN BỘ danh sách, không phải cuộn trong khung nhỏ. */
  const [expanded, setExpanded] = useState(false)
  useBackLayer({
    open: expanded,
    onBack: () => {
      setExpanded(false)
      return "close"
    },
  })

  /** svg và overlay cùng tính trong hệ toạ độ sơ đồ, nội dung vẽ ở pixel màn hình thật. */
  const isScaled = as === "svg" || as === "overlay"
  const shouldMeasure = fitToRows && isScaled && rows.length > 0

  useLayoutEffect(() => {
    if (!shouldMeasure) {
      setMeasuredPixelHeight(null)
      return
    }
    const header = headerRef.current
    const body = bodyRef.current
    if (!header || !body) return

    const measure = () => {
      const next = header.offsetHeight + body.offsetHeight
      if (next > 0) setMeasuredPixelHeight((prev) => (prev !== null && Math.abs(prev - next) < 0.5 ? prev : next))
    }
    measure()

    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    observer.observe(body)
    return () => {
      observer.disconnect()
    }
  }, [shouldMeasure, rows])

  // Đang kéo bàn: để pointermove/pointerup đi tiếp tới sơ đồ, không chặn như lúc cuộn danh sách.
  const dropZoneActive = useRef(false)
  useEffect(() => {
    dropZoneActive.current = dragging
  }, [dragging])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const stopNative = (e: Event) => {
      if (dropZoneActive.current) return
      e.stopPropagation()
    }
    el.addEventListener("wheel", stopNative, { passive: true })
    el.addEventListener("pointerdown", stopNative, { passive: true })
    el.addEventListener("pointermove", stopNative, { passive: true })
    el.addEventListener("pointerup", stopNative, { passive: true })
    el.addEventListener("touchstart", stopNative, { passive: true })
    el.addEventListener("touchmove", stopNative, { passive: true })
    el.addEventListener("touchend", stopNative, { passive: true })
    return () => {
      el.removeEventListener("wheel", stopNative)
      el.removeEventListener("pointerdown", stopNative)
      el.removeEventListener("pointermove", stopNative)
      el.removeEventListener("pointerup", stopNative)
      el.removeEventListener("touchstart", stopNative)
      el.removeEventListener("touchmove", stopNative)
      el.removeEventListener("touchend", stopNative)
    }
  }, [])

  if (rows.length === 0 && emptyState === "hidden" && (dropZone === "off" || as !== "overlay")) {
    return null
  }

  // Counter-scaling: inside an SVG <foreignObject>, an element scaled by (1 / mapScale)
  // renders at 1:1 screen pixels because the outer SVG scales it by mapScale.
  // a Hưng 05/12/2026: máy thấp thì sơ đồ nhỏ lại (khớp theo chiều dọc); danh sách co theo cùng tỷ lệ
  // như các nút nổi (tối đa 100%, tối thiểu 75%) thay vì giữ nguyên cỡ chữ rồi bẻ dòng, tràn khung.
  // Mốc 100%: k = 357 / 370 (sơ đồ rộng 357px trên iPhone 393px).
  const scale = barGuestListPixelScale(mapScale)
  const isSvg = isScaled

  /**
   * Danh sách co theo sơ đồ: 1 pixel ở đây hiện ra `uiScale` pixel thật trên màn hình. Nên muốn một
   * dòng (hay nút phóng to) không nhỏ hơn 24px THẬT thì ở đây phải đặt 24 / uiScale.
   */
  const uiScale = planUiScale(mapScale)
  const rowMinPixelHeight = Math.max(ROW_BASE_PIXEL_HEIGHT, Math.ceil(ROW_MIN_SCREEN_PX / uiScale))
  const expandSizePx = Math.ceil(ROW_MIN_SCREEN_PX / uiScale)
  /**
   * Bản đồ readOnly (Admin) theo hợp đồng là một bức ảnh tĩnh: không một nút bấm nào. Nên ở đó
   * không có nút phóng to — xem `ReadOnlyFloorMap` trong floor-canvas.test.ts.
   */
  const canExpand = rows.length > 0 && !readOnly

  // Chiều cao vừa đủ số dòng, tính bằng pixel màn hình thật rồi mới đổi về đơn
  // vị sơ đồ. Mỗi hàng tương tác cao tối thiểu 45px (>= 44 CSS px sau scale); sau khi gắn vào DOM,
  // ResizeObserver đo chiều cao thực tế nếu tên khách wrap nhiều dòng.
  /**
   * Feedback 05/12/2026 (a Hưng): khung bám ngay dưới dãy ghế 15–21, cách ~2 mm (thay cho cách
   * căn giữa vùng trống ngày 04/12 làm khung trôi xuống giữa quầy). Đáy vùng trống giữ nguyên.
   */
  const seatRowBottom = fitToRows && isSvg ? barTopSeatRowBottom(tables, y) : null
  const anchoredTop = seatRowBottom == null ? y : Math.max(y, seatRowBottom + BAR_GUEST_LIST_GAP_PX / scale)
  const availableHeight = Math.max(0, height - (anchoredTop - y))
  const estimatedPixelHeight =
    HEADER_PIXEL_HEIGHT + rows.length * rowMinPixelHeight + Math.max(0, rows.length - 1) * ROW_DIVIDER_PIXEL_HEIGHT
  const contentPixelHeight = measuredPixelHeight ?? estimatedPixelHeight
  const effectiveHeight =
    fitToRows && rows.length > 0 && isSvg ? Math.min(availableHeight, Math.ceil(contentPixelHeight / scale)) : height
  const effectiveY = anchoredTop

  // In SVG mode, the inner content dimensions are in real screen pixels:
  const innerPixelWidth = isSvg ? Math.round(width * scale) : width
  const innerPixelHeight = isSvg ? Math.round(effectiveHeight * scale) : effectiveHeight

  const containerStyle: CSSProperties = isSvg
    ? {
        width: `${innerPixelWidth}px`,
        height: `${innerPixelHeight}px`,
        transform: `scale(${1 / scale})`,
        transformOrigin: "top left",
      }
    : {
        width: `${width}px`,
        height: `${effectiveHeight}px`,
      }

  const content = (
    <div
      ref={containerRef}
      data-testid={testId}
      style={containerStyle}
      className={cn(
        "pointer-events-auto relative flex flex-col overflow-hidden rounded-xl border border-border/80 bg-surface-1 text-card-foreground shadow-[var(--shadow-sm)] select-none",
        className,
      )}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerCancel={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* a Luân 05/12/2026: bỏ dòng tiêu đề "Khách quầy bar" — khung nằm cạnh quầy bar nên ai cũng
          hiểu là khách quầy bar. Tiêu đề vẫn còn cho trình đọc màn hình. */}
      <div ref={headerRef} className="sr-only">
        {title}
      </div>

      {/* a Luân 05/12/2026: nút phóng to nằm ĐÈ lên góc trên phải khung, không thêm một dòng tiêu đề
          nào, nên khung vẫn chỉ cao bằng số khách. Dòng đầu được chừa lề phải đúng bằng nút. */}
      {canExpand ? (
        <button
          type="button"
          data-testid={`${testId}-expand`}
          data-bar-guest-expand=""
          onClick={() => setExpanded(true)}
          aria-label={`Phóng to: xem toàn bộ ${rows.length} khách quầy bar`}
          title="Xem toàn bộ danh sách"
          style={{ width: `${expandSizePx}px`, height: `${expandSizePx}px` }}
          className="absolute top-0 right-0 z-10 grid place-items-center rounded-bl-md border-b border-l border-border/70 bg-surface-1 text-muted-foreground shadow-xs hover:bg-surface-2 hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
        >
          <Maximize2 className="size-3" aria-hidden />
        </button>
      ) : null}

      {/* Guest list with internal scroll */}
      <div
        role="region"
        tabIndex={0}
        aria-label={ariaLabel}
        className="flex-1 touch-pan-y [scrollbar-width:thin] overflow-x-hidden overflow-y-auto overscroll-contain focus-visible:ring-2 focus-visible:ring-primary/30 focus-visible:outline-none [&::-webkit-scrollbar]:w-1 [&::-webkit-scrollbar-thumb]:rounded [&::-webkit-scrollbar-thumb]:bg-border-strong"
      >
        {rows.length === 0 ? (
          <div
            data-testid="bar-guest-list-empty"
            className="flex h-full items-center justify-center p-2 text-center text-xs leading-[1.35] text-muted-foreground/80 italic"
          >
            Chưa có khách
          </div>
        ) : (
          <ul
            ref={bodyRef}
            role="list"
            aria-label="Danh sách khách quầy bar"
            className="divide-y divide-border-subtle/80"
          >
            {rows.map((row, index) => (
              <BarGuestRowItem
                key={row.bookingKey}
                row={row}
                readOnly={readOnly}
                hideGuestNames={hideGuestNames}
                onRowClick={onRowClick}
                onOpenNote={onOpenNote}
                minHeight={rowMinPixelHeight}
                // Dòng đầu chừa chỗ cho nút phóng to ở góc trên phải, nên nút không đè lên ký hiệu.
                paddingRight={index === 0 && canExpand ? expandSizePx : undefined}
              />
            ))}
          </ul>
        )}
      </div>

      {/* Cửa sổ "xem toàn bộ": cùng một dòng cho mỗi khách nhưng rộng rãi, tên hiện đủ không cắt,
          đủ chỗ cho mọi ký hiệu. Radix đưa cửa sổ ra ngoài <foreignObject> nên nó KHÔNG bị co
          theo sơ đồ — chữ luôn ở cỡ thật. */}
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="max-h-[85vh] gap-2 sm:max-w-[520px]" data-testid={`${testId}-dialog`}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {rows.length > 0 ? `${rows.length} khách đang ở quầy bar` : "Chưa có khách"}
            </DialogDescription>
          </DialogHeader>
          <ul
            role="list"
            aria-label={`Toàn bộ ${ariaLabel}`}
            className="-mx-1 max-h-[65vh] divide-y divide-border-subtle/80 overflow-y-auto overscroll-contain"
          >
            {rows.map((row) => (
              <BarGuestRowItem
                key={row.bookingKey}
                row={row}
                readOnly={readOnly}
                hideGuestNames={hideGuestNames}
                onRowClick={
                  onRowClick
                    ? (picked) => {
                        setExpanded(false)
                        onRowClick(picked)
                      }
                    : undefined
                }
                onOpenNote={
                  onOpenNote
                    ? (tableId) => {
                        setExpanded(false)
                        onOpenNote(tableId)
                      }
                    : undefined
                }
                minHeight={44}
                variant="full"
              />
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  )

  if (as === "overlay") {
    const cam = view ?? { x: 0, y: 0, k: mapScale }
    return (
      <div
        data-testid={`${testId}-overlay`}
        // Thùng rác lúc kéo bàn né khung này (`trash-placement.ts`).
        data-plan-obstacle=""
        data-cancel-zone={dropZone === "off" ? undefined : dropZone}
        className={cn("pointer-events-none absolute z-[1] overflow-hidden", dropZone !== "off" && "rounded-xl")}
        style={{
          left: `${cam.x + x * cam.k}px`,
          top: `${cam.y + effectiveY * cam.k}px`,
          width: `${width * cam.k}px`,
          // 17/12/2026: đang kéo bàn thì khung giãn hết chiều cao vùng quầy (xuống ngang ghế 1).
          height: `${(dropZone !== "off" ? Math.max(effectiveHeight, height) : effectiveHeight) * cam.k}px`,
          transition: overlayTransition,
        }}
      >
        {/* Ngoài SVG nên phải tự nhân thêm k của sơ đồ (việc SVG cha làm ở chế độ "svg"). Cộng với
            scale(1 / scale) của khung bên trong, danh sách hiện đúng cỡ uiScale như trước. */}
        <div
          className={cn("transition-opacity duration-150", dropZone !== "off" && "opacity-25")}
          style={{ transform: `scale(${cam.k})`, transformOrigin: "top left", transition: overlayContentTransition }}
          aria-hidden={dropZone !== "off" ? true : undefined}
        >
          {content}
        </div>
        {dropZone !== "off" ? <CancelDropBox state={dropZone} hint={dropZoneHint} /> : null}
      </div>
    )
  }

  if (isSvg) {
    return (
      <foreignObject
        x={x}
        y={effectiveY}
        width={width}
        height={effectiveHeight}
        className="pointer-events-auto overflow-hidden"
        data-testid={`${testId}-foreign-object`}
      >
        {content}
      </foreignObject>
    )
  }

  return content
}
