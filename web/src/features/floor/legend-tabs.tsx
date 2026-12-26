/** Chú giải hai trang "Ký hiệu" và "Thao tác", dùng chung cho sơ đồ Phục vụ và Thu ngân. */
import { useId, useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"
import { nextLegendPage, type LegendPage } from "./legend-pages"

const PAGES: readonly { value: LegendPage; label: string }[] = [
  { value: "symbols", label: "Ký hiệu" },
  { value: "gestures", label: "Thao tác" },
]

export function LegendTabs({ symbols, gestures }: { symbols: ReactNode; gestures: ReactNode }) {
  const [page, setPage] = useState<LegendPage>("symbols")
  const id = useId()
  return (
    <div className="space-y-3 text-xs">
      <div role="tablist" aria-label="Trang chú giải" className="flex gap-1 rounded-lg bg-muted p-1">
        {PAGES.map(({ value, label }) => (
          <button
            key={value}
            id={`${id}-tab-${value}`}
            type="button"
            role="tab"
            aria-selected={page === value}
            aria-controls={`${id}-page`}
            tabIndex={page === value ? 0 : -1}
            className={cn(
              "min-h-11 flex-1 rounded-md px-3 font-semibold text-muted-foreground",
              page === value && "bg-background text-foreground shadow-sm",
            )}
            onClick={() => setPage(value)}
            onKeyDown={(event) => {
              const next = nextLegendPage(page, event.key)
              if (!next) return
              event.preventDefault()
              setPage(next)
              document.getElementById(`${id}-tab-${next}`)?.focus()
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div id={`${id}-page`} role="tabpanel" aria-labelledby={`${id}-tab-${page}`}>
        {page === "symbols" ? symbols : gestures}
      </div>
    </div>
  )
}
