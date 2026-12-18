import { Trash2 } from "lucide-react"
import { cn } from "@/lib/utils"
import type { PlainRect } from "./trash-placement"
import { type Rect, stretchPlanY } from "@/domain/venue-layout/types"

/** "idle" = đang kéo, chưa vào thùng; "armed" = thả được; "blocked" = thả không làm gì hoặc bị chặn. */
export type CancelDropState = "idle" | "armed" | "blocked"

/**
 * 17/12/2026 — thùng rác hiện lúc kéo bàn, ở chỗ trống trên sơ đồ (`placeTrash`). Thả bàn vào đây để
 * huỷ booking, trả bàn hoặc tách bàn khỏi nhóm, y như khu kéo-để-huỷ cũ.
 *
 * `at` tính theo khung sơ đồ đang thấy; `scroll` là độ cuộn của khung để đặt đúng chỗ khi sơ đồ dài
 * hơn màn. Chưa có `at` (vừa bắt đầu kéo, chưa đo xong) thì ẩn mà vẫn giữ chỗ.
 */
export function CancelTrash({
  state,
  hint,
  at,
  scroll = { left: 0, top: 0 },
}: {
  state: CancelDropState
  hint: string | null
  at: PlainRect | null
  scroll?: { left: number; top: number }
}) {
  const label = state === "idle" || !hint ? "Thả vào thùng rác để huỷ" : hint
  return (
    <div
      data-testid="cancel-drop-zone"
      data-cancel-zone={state}
      role="status"
      aria-live="polite"
      aria-label={label}
      className={cn(
        "pointer-events-none absolute z-20 grid place-items-center rounded-2xl border-2 border-dashed shadow-lg transition-[background-color,border-color,color,transform] duration-150",
        state === "armed" && "scale-110 border-destructive bg-destructive text-white",
        state === "blocked" && "border-border-strong bg-muted text-muted-foreground",
        state === "idle" && "border-destructive/70 bg-background/95 text-destructive",
      )}
      style={
        at
          ? { left: `${at.x + scroll.left}px`, top: `${at.y + scroll.top}px`, width: `${at.w}px`, height: `${at.h}px` }
          : { visibility: "hidden", left: 0, top: 0 }
      }
    >
      <Trash2 className="size-7" strokeWidth={2.2} aria-hidden />
      <span className="sr-only">{label}</span>
    </div>
  )
}


/**
 * 17/12/2026: khung nét đứt "Thả vào đây để huỷ" — thiết kế chung cho khung khách quầy bar
 * (21GAM), ô huỷ cố định (MID9) và khối Bếp mở (Blank). Phủ kín khung chứa nó.
 */
export function CancelDropBox({ state, hint }: { state: CancelDropState; hint: string | null }) {
  return (
    <div
      data-testid="cancel-drop-zone"
      role="status"
      aria-live="polite"
      className={cn(
        "absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed p-2 text-center text-xs font-semibold transition-colors duration-150",
        state === "armed" && "border-destructive bg-destructive/15 text-destructive",
        state === "blocked" && "border-border-strong bg-muted/70 text-muted-foreground",
        state === "idle" && "border-destructive/50 bg-background/40 text-destructive/80",
      )}
    >
      <Trash2 className="size-5" aria-hidden />
      <span className="leading-tight">{state === "idle" || !hint ? "Thả vào đây để huỷ" : hint}</span>
    </div>
  )
}

/** Ô huỷ cố định theo toạ độ sơ đồ (`VenueLayout.cancelZoneRect`), chỉ hiện lúc đang kéo bàn. */
export function CancelZoneRectOverlay({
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
  stretchY: number
}) {
  return (
    <div
      data-cancel-zone={state}
      className="pointer-events-none absolute z-[2] overflow-hidden rounded-xl bg-background/85"
      style={{
        left: `${view.x + zone.x * view.k}px`,
        top: `${view.y + stretchPlanY(zone.y, stretchY) * view.k}px`,
        width: `${zone.width * view.k}px`,
        height: `${zone.height * stretchY * view.k}px`,
      }}
    >
      <CancelDropBox state={state} hint={hint} />
    </div>
  )
}
