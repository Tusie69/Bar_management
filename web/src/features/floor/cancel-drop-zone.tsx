import { Trash2 } from "lucide-react"
import { cn } from "@/lib/utils"
import type { PlainRect } from "./trash-placement"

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
