import { useId, useState } from "react"
import { Stepper } from "@/components/common"
import { GUEST_QUICK } from "@/domain/booking-rules"
import { cn } from "@/lib/utils"
import { shownCount, typeCount, type CountDraft } from "./guest-count-draft"

/** Số nhỏ nhất phải gõ ở ô "9+". */
const OTHER_MIN = GUEST_QUICK.length + 1

/**
 * Kiểu nhập của form cũ:
 * - `picker`: 1–8 một chạm và "9+" để gõ (form đặt bàn);
 * - `quick`: chỉ hàng nút tới `max` (Walk-in ngay ở bàn);
 * - `stepper`: nút − / + (hộp thoại, bàn chờ);
 * - `stepper-quick`: cả hai (Walk-in).
 */
export type GuestCountLayout = "picker" | "quick" | "stepper" | "stepper-quick"

/** Ô số khách không chia tệp (21GAM). `value` luôn hợp lệ, từ 1 đến `max`. */
export function GuestCountInput({
  value,
  onChange,
  max,
  layout,
  disabled = false,
}: {
  value: number
  onChange: (value: number) => void
  max: number
  layout: GuestCountLayout
  disabled?: boolean
}) {
  if (layout === "picker") return <GuestPicker value={value} onChange={onChange} max={max} disabled={disabled} />
  if (layout === "quick")
    return (
      <QuickCounts
        value={value}
        onChange={onChange}
        options={GUEST_QUICK.filter((n) => n <= max)}
        disabled={disabled}
      />
    )
  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-wrap items-center gap-3">
      <Stepper value={value} onChange={onChange} label="số khách" max={max} />
      {layout === "stepper-quick" ? (
        <QuickCounts value={value} onChange={onChange} options={[1, 2, 3, 4, 6, 8]} />
      ) : null}
    </fieldset>
  )
}

const chip = (on: boolean) =>
  cn(
    "tnum h-11 min-w-0 rounded-md border px-2 text-sm whitespace-nowrap outline-none select-none",
    "transition-[transform,background-color,border-color,color,box-shadow] duration-[var(--duration-hover)] ease-[var(--ease-spring-default)]",
    "active:scale-[0.97] active:duration-[var(--duration-press)] active:ease-[var(--ease-press)]",
    "focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25",
    on
      ? "border-primary bg-primary-tint font-semibold text-primary-ink shadow-xs"
      : "border-border bg-surface-1 font-medium hover:border-border-strong hover:bg-surface-2",
  )

function GuestPicker({
  value,
  onChange,
  max,
  disabled,
}: {
  value: number
  onChange: (value: number) => void
  max: number
  disabled: boolean
}) {
  const id = useId()
  // Đang gõ thì giữ ô mở, kể cả khi mới gõ được chữ số đầu ("1" của "12").
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState<CountDraft | null>(null)
  if (draft && draft.count !== value) setDraft(null)
  const other = typing || value >= OTHER_MIN
  const type = (count: number) => {
    const next = Math.max(1, Math.min(count, max))
    onChange(next)
    return next
  }
  return (
    <div className="flex flex-col gap-2">
      <span id={`${id}-label`} className="text-xs text-tx-2">
        Số khách
      </span>
      <div role="radiogroup" aria-labelledby={`${id}-label`} className="grid grid-cols-9 gap-1 sm:gap-1.5">
        {GUEST_QUICK.map((n) => {
          const on = !other && value === n
          return (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={`${n} khách`}
              disabled={disabled}
              className={chip(on)}
              onClick={() => {
                setTyping(false)
                onChange(n)
              }}
            >
              {n}
            </button>
          )
        })}
        {/* "9+" giữ cả hàng số khách trên một dòng; ô nhập chỉ hiện khi cần. */}
        <button
          type="button"
          role="radio"
          aria-checked={other}
          aria-label={`${OTHER_MIN} khách trở lên`}
          disabled={disabled}
          className={chip(other)}
          onClick={() => {
            if (!other) onChange(OTHER_MIN)
            requestAnimationFrame(() => document.getElementById(`${id}-other`)?.focus())
          }}
        >
          {OTHER_MIN}+
        </button>
      </div>
      {other ? (
        <input
          id={`${id}-other`}
          aria-label={`Số khách (${OTHER_MIN} trở lên)`}
          className="tnum h-11 w-full rounded-md border border-input bg-surface-1 px-3 text-base shadow-xs transition-[border-color,box-shadow] outline-none focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 md:text-sm"
          inputMode="numeric"
          pattern="[0-9]*"
          enterKeyHint="done"
          autoComplete="off"
          maxLength={3}
          disabled={disabled}
          value={shownCount(draft, value)}
          onFocus={(e) => {
            setTyping(true)
            e.target.select()
          }}
          onBlur={() => {
            setTyping(false)
            setDraft(null)
          }}
          onChange={(e) => setDraft(typeCount(e.target.value, value, type))}
        />
      ) : null}
    </div>
  )
}

function QuickCounts({
  value,
  onChange,
  options,
  disabled,
}: {
  value: number
  onChange: (value: number) => void
  options: readonly number[]
  disabled?: boolean
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Số khách nhanh">
      {options.map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          disabled={disabled}
          onClick={() => onChange(n)}
          className={cn(
            "tnum h-11 min-w-11 rounded-md border px-3 text-base font-semibold transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--duration-hover)] ease-[var(--ease-spring-default)] outline-none select-none",
            "active:scale-[0.96] active:duration-[var(--duration-press)] active:ease-[var(--ease-press)]",
            "focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25",
            value === n
              ? "border-primary bg-primary text-primary-foreground shadow-xs"
              : "border-border bg-surface-1 hover:border-border-strong hover:bg-surface-2",
          )}
        >
          {n}
        </button>
      ))}
    </div>
  )
}
