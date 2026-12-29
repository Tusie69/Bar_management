import { cn } from "@/lib/utils"

/** Lý do chọn sẵn. Chạm là xong, không phải gõ giữa ca. */
export function ReasonChips({
  reasons,
  value,
  label,
  onPick,
}: {
  reasons: readonly string[]
  value: string
  label: string
  onPick: (reason: string) => void
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
      {reasons.map((reason) => (
        <button
          key={reason}
          type="button"
          aria-pressed={value === reason}
          onClick={() => onPick(reason)}
          className={cn(
            "min-h-11 rounded-lg border px-3 text-sm font-medium transition-colors hover:border-border-strong focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none",
            value === reason
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-surface-1 text-foreground",
          )}
        >
          {reason}
        </button>
      ))}
    </div>
  )
}
