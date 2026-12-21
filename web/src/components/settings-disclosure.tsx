import { ChevronDown } from "lucide-react"
import { useId, useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"

/** Một mục đóng mở trong phần Cài đặt. Mặc định thu gọn; `summary` vẫn hiện khi đang đóng. */
export function SettingsDisclosure({
  title,
  summary,
  defaultOpen = false,
  testId,
  children,
}: {
  title: string
  summary?: string
  defaultOpen?: boolean
  testId?: string
  children: ReactNode
}) {
  const id = useId()
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div
      className="shrink-0 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-background"
      data-testid={testId}
    >
      <button
        type="button"
        className="flex min-h-12 w-full items-center gap-3 px-3.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="min-w-0 flex-1 text-[14px] font-medium text-tx-1">{title}</span>
        {summary ? <span className="text-xs text-tx-2">{summary}</span> : null}
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-tx-2 transition-transform motion-reduce:transition-none",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>
      {open ? <div id={id}>{children}</div> : null}
    </div>
  )
}
