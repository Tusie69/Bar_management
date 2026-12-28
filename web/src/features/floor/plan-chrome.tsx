/**
 * Nút nổi gắn vào góc trong của viền tường sơ đồ. Dùng chung cho Lễ tân và Phục vụ, để hai màn co nút
 * và chừa chỗ cho mã cụm bàn theo cùng một cách.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import type { TableView } from "@/domain/models"
import { BAR_GUEST_LIST_BOUNDS } from "@/domain/venue-layout"
import { cn } from "@/lib/utils"
import type { PlanChromeCorner, PlanChromeReserves } from "./floor-visual-rules"
import { PLAN_UI_MIN_FIT_SCALE, rightColumnRoomPx } from "./phone-plan-fit"

export type ReportChrome = (corner: PlanChromeCorner, size: { width: number; height: number }) => void

/** Khoảng cách từ viền tường tới cụm nút nổi (`top-1.5`, `left-1.5`…), px. */
const PLAN_CHROME_INSET = 6

/** Kích thước trước khi co: `offsetWidth/Height` không bị `transform: scale` ảnh hưởng. */
function useNaturalSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const measure = () =>
      setSize((prev) =>
        prev.width === node.offsetWidth && prev.height === node.offsetHeight
          ? prev
          : { width: node.offsetWidth, height: node.offsetHeight },
      )
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [ref])
  return size
}

/**
 * Báo vùng nút THẬT SỰ chiếm: lề tới tường + kích thước sau khi co. 23/12/2026: trước đây cộng dư thêm
 * một lề ở phía trong, ăn mất đúng khe cột nút đã chừa cho nhãn cụm (G11 của ghế 20+21, G08–G10 MID9).
 */
function useReportChrome(corner: PlanChromeCorner, width: number, height: number, scale: number, report: ReportChrome) {
  const w = width > 0 ? Math.ceil(width * scale + PLAN_CHROME_INSET) : 0
  const h = height > 0 ? Math.ceil(height * scale + PLAN_CHROME_INSET) : 0
  useEffect(() => report(corner, { width: w, height: h }), [corner, w, h, report])
}

/** Cụm nút nổi ở một góc sơ đồ, tự báo kích thước để mã cụm bàn né. */
export function PlanCorner({
  corner,
  scale,
  onFootprint,
  className,
  children,
}: {
  corner: PlanChromeCorner
  scale: number
  onFootprint: ReportChrome
  className: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const { width, height } = useNaturalSize(ref)
  useReportChrome(corner, width, height, scale, onFootprint)
  return (
    <div ref={ref} className={cn("pointer-events-auto absolute z-10 flex scale-[var(--plan-ui-scale)]", className)}>
      {children}
    </div>
  )
}

/**
 * Cột nút nổi bên phải sơ đồ. Co theo bề ngang như các nút khác (`baseScale`), và co THÊM nếu chiều
 * cao thật của cột không vừa khoảng trống phía trên dải ghế bên dưới (13/12/2026: nút − đè G13 trên
 * Android mở trong Chrome). Đo `offsetHeight` vì nó không bị `transform: scale` ảnh hưởng.
 */
const RIGHT_COLUMN_OBSTACLES = [
  ...(BAR_GUEST_LIST_BOUNDS ? [BAR_GUEST_LIST_BOUNDS] : []),
  // 17/12/2026: bỏ vật cản "nhãn nhóm ghế bar" của MID9 — dải ghế đã hẹp lại, nhãn G0x nằm giữa dải
  // ghế và dọc nút nên không còn chặn chiều cao cột nút.
]

export function RightPlanColumn({
  tables,
  rect,
  baseScale,
  children,
  onFootprint,
}: {
  tables: readonly TableView[]
  rect: { width: number; height: number }
  baseScale: number
  children: ReactNode
  /** Báo kích thước thật (sau khi co) để mã cụm bàn né cột nút. */
  onFootprint: ReportChrome
}) {
  const ref = useRef<HTMLDivElement>(null)
  const { width: naturalWidth, height: naturalHeight } = useNaturalSize(ref)
  const inset = PLAN_CHROME_INSET
  // Khung "Khách quầy bar" cũng nằm dưới cột (MID9: kéo từ đầu quầy tới tường phải).
  const room = rightColumnRoomPx(tables, rect, 36 * baseScale, inset, RIGHT_COLUMN_OBSTACLES) - inset
  const fitScale = naturalHeight > 0 && Number.isFinite(room) ? room / naturalHeight : Infinity
  const scale = Math.max(PLAN_UI_MIN_FIT_SCALE, Math.min(baseScale, fitScale))
  useReportChrome("top-right", naturalWidth, naturalHeight, scale, onFootprint)
  return (
    <div
      ref={ref}
      data-testid="plan-right-column"
      className="pointer-events-auto absolute top-1.5 right-1.5 flex origin-top-right flex-col items-end gap-1.5"
      style={{ transform: `scale(${scale})` }}
    >
      {children}
    </div>
  )
}

/** Kích thước các cụm nút nổi ở góc sơ đồ, để mã cụm bàn (G02…) không nằm dưới nút. */
export function usePlanChromeReserves(): [PlanChromeReserves, ReportChrome] {
  const [reserves, setReserves] = useState<PlanChromeReserves>({})
  const report = useCallback<ReportChrome>((corner, size) => {
    setReserves((prev) => {
      const old = prev[corner]
      const same = old && Math.abs(old.width - size.width) < 2 && Math.abs(old.height - size.height) < 2
      return same ? prev : { ...prev, [corner]: size }
    })
  }, [])
  return [reserves, report]
}
