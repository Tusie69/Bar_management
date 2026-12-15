import { Trash2 } from "lucide-react"
import { type Rect, stretchPlanY } from "@/domain/venue-layout/types"
import { cn } from "@/lib/utils"

/** "idle" = đang kéo, chưa vào ô; "armed" = thả được; "blocked" = thả không làm gì hoặc bị chặn. */
export type CancelDropState = "idle" | "armed" | "blocked"

/** Lớp phủ "Thả vào đây để huỷ" khi đang kéo bàn, phủ kín khung chứa nó. */
export function CancelDropZone({
  state,
  hint,
  narrow = false,
}: {
  state: CancelDropState
  hint: string | null
  /**
   * Ô hẹp: nhãn bám ngón tay (`DragLabel`) che gần hết bề ngang và đã ghi cùng lời nhắc, nên khi ngón
   * tay ở trong ô chỉ hiện biểu tượng; chữ vẫn còn cho trình đọc màn hình.
   */
  narrow?: boolean
}) {
  return (
    <div
      data-testid="cancel-drop-zone"
      role="status"
      aria-live="polite"
      className={cn(
        "absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed p-2 text-center text-xs font-semibold transition-colors duration-150",
        state === "armed" && "border-destructive bg-destructive/15 text-destructive",
        state === "blocked" && "border-border-strong bg-muted/70 text-muted-foreground",
        state === "idle" && "border-destructive/50 bg-background/40 text-destructive/80",
      )}
    >
      <Trash2 className="size-5" aria-hidden />
      <span className={cn("leading-tight", narrow && state !== "idle" && "sr-only")}>
        {state === "idle" || !hint ? "Thả vào đây để huỷ" : hint}
      </span>
    </div>
  )
}

/**
 * Ô hủy của cơ sở không có khung "Khách quầy bar" (`VenueLayout.cancelZone`): chỉ gắn vào lúc kéo bàn.
 * Nền kín để nhãn của khối bên dưới ("BẾP MỞ") không lẫn vào chữ của ô.
 */
export function CancelZoneOverlay({
  state,
  hint,
  zone,
  view,
  stretchY,
}: {
  state: CancelDropState
  hint: string | null
  zone: Rect
  view: { x: number; y: number; k: number }
  /** Hệ số giãn dọc của sơ đồ trên máy cao (`phonePlanFit`). */
  stretchY: number
}) {
  return (
    <div
      data-cancel-zone={state}
      className="pointer-events-none absolute z-[1] overflow-hidden rounded-md bg-background"
      style={{
        left: `${view.x + zone.x * view.k}px`,
        top: `${view.y + stretchPlanY(zone.y, stretchY) * view.k}px`,
        width: `${zone.width * view.k}px`,
        height: `${zone.height * stretchY * view.k}px`,
      }}
    >
      <CancelDropZone state={state} hint={hint} narrow />
    </div>
  )
}
