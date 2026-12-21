import { Redo2, Undo2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { useUndoRedo, useUndoRedoShortcuts } from "./use-undo-redo"

/**
 * BA-020 / US-10 on Mobile. Same hook, same endpoints and same server-owned
 * eligibility as the Desktop top bar; a button only enables when the server
 * reports a compensable operation for this device session.
 */
export function UndoRedoButtons({ glass, square, compact }: { glass?: boolean; square?: boolean; compact?: boolean }) {
  const controller = useUndoRedo()
  const { undo, redo, pending, apply } = controller
  useUndoRedoShortcuts(controller)
  if (!controller.enabled) return null
  const base = cn(
    "gm-press grid shrink-0 place-items-center text-tx-1 disabled:pointer-events-none disabled:text-[var(--text-muted)] disabled:opacity-40",
    compact ? "size-[34px]" : "size-11",
    square ? "gm-glass-chrome rounded-xl enabled:hover:bg-surface-1" : "rounded-full",
    !square &&
      (glass
        ? "border border-[var(--border-subtle)] bg-[var(--glass)] shadow-[var(--shadow-xs)] backdrop-blur-md"
        : "enabled:hover:bg-surface-2"),
  )
  return (
    <>
      <button
        type="button"
        aria-label="Hoàn tác"
        disabled={!undo || pending}
        onClick={() => void apply("undo")}
        className={base}
      >
        <Undo2 className={compact ? "size-[18px]" : "size-[20px]"} strokeWidth={1.85} />
      </button>
      <button
        type="button"
        aria-label="Làm lại"
        disabled={!redo || pending}
        onClick={() => void apply("redo")}
        className={base}
      >
        <Redo2 className={compact ? "size-[18px]" : "size-[20px]"} strokeWidth={1.85} />
      </button>
    </>
  )
}
