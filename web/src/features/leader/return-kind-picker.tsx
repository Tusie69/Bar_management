import type { ReturnKind } from "@/features/waiter-menu/waiter-order-api"
import { cn } from "@/lib/utils"
import { RETURN_KIND_TEXT, type ReturnChoice } from "./return-kind"

/** Món đang ra sao. Mỗi lựa chọn nói luôn khách có trả tiền không. */
export function ReturnKindPicker({
  kinds,
  choice,
  mismatch,
  onChange,
}: {
  kinds: readonly ReturnKind[]
  choice: ReturnChoice
  /** Quầy đã nhận làm món này mà đang chọn "Chưa pha". */
  mismatch: boolean
  onChange: (choice: ReturnChoice) => void
}) {
  return (
    <fieldset className="grid gap-1.5">
      <legend className="mb-1.5 text-sm font-medium">Món đang ra sao?</legend>
      {kinds.map((kind) => {
        const picked = choice.returnKind === kind
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={picked}
            onClick={() => onChange({ returnKind: kind, confirmMismatch: false })}
            className={cn(
              "min-h-12 rounded-xl border px-3 py-2 text-left transition-colors hover:border-border-strong focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none",
              picked ? "border-primary bg-primary/10" : "border-border bg-surface-1",
            )}
          >
            <span className="block text-sm font-semibold">{RETURN_KIND_TEXT[kind].label}</span>
            <span className="block text-xs text-muted-foreground">{RETURN_KIND_TEXT[kind].effect}</span>
          </button>
        )
      })}
      {mismatch ? (
        <label className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={choice.confirmMismatch}
            onChange={(event) => onChange({ ...choice, confirmMismatch: event.target.checked })}
          />
          <span>Quầy đã nhận làm món này. Tôi đã hỏi quầy, món chưa pha.</span>
        </label>
      ) : null}
    </fieldset>
  )
}
