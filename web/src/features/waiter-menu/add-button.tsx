/** Nút thêm món: chạm thêm một, giữ thì hiện hàng số để thêm nhiều một lúc. */
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

export const ADD_MANY = [2, 3, 4, 5, 6, 10, 12] as const
/** Bằng thời gian giữ để kéo bàn trên sơ đồ: cả app một nhịp giữ. */
const HOLD_MS = 300
/** Ngón tay trôi quá mức này là đang cuộn danh sách. */
const DRIFT_PX = 10

export function AddButton({
  label,
  onAdd,
  children,
  className,
  ...button
}: {
  label: string
  onAdd: (count: number) => void
  children: ReactNode
} & Pick<ComponentProps<typeof Button>, "className" | "size" | "variant" | "disabled">) {
  const [open, setOpen] = useState(false)
  const press = useRef<{ x: number; y: number; timer: number } | null>(null)
  const held = useRef(false)
  const release = () => {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = null
  }
  useEffect(() => release, [])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Button
          type="button"
          {...button}
          className={cn("touch-manipulation select-none [-webkit-touch-callout:none]", className)}
          aria-label={label}
          onPointerDown={(event) => {
            held.current = false
            release()
            if (event.button !== 0) return
            const timer = window.setTimeout(() => {
              held.current = true
              press.current = null
              setOpen(true)
            }, HOLD_MS)
            press.current = { x: event.clientX, y: event.clientY, timer }
          }}
          onPointerMove={(event) => {
            const from = press.current
            if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > DRIFT_PX) release()
          }}
          onPointerUp={release}
          onPointerLeave={release}
          onPointerCancel={release}
          onContextMenu={(event) => event.preventDefault()}
          onClick={() => {
            // Thả tay sau khi giữ cũng sinh ra một cú click: nó không được thêm món nào.
            if (held.current) held.current = false
            else onAdd(1)
          }}
        >
          {children}
        </Button>
      </PopoverAnchor>
      <PopoverContent
        side="top"
        collisionPadding={8}
        className="flex w-auto gap-1 p-2"
        role="group"
        aria-label={`${label}: chọn số lượng`}
      >
        {ADD_MANY.map((count) => (
          <Button
            key={count}
            type="button"
            variant="outline"
            className="tnum h-11 w-10 px-0 text-base"
            aria-label={`Thêm ${count}`}
            onClick={() => {
              setOpen(false)
              onAdd(count)
            }}
          >
            {count}
          </Button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
