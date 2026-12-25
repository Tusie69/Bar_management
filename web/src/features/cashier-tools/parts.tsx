/** Mảnh giao diện dùng chung của Sổ thu ngân, chạy được cả ở màn Thu ngân và Trang Quản trị. */
import { LoaderCircle } from "lucide-react"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { formatNumberVnd, formatVnd, parseCashInputDigits } from "@/services/payment"

export function Panel({
  title,
  description,
  actions,
  children,
}: {
  title: string
  description?: string
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 text-card-foreground sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h2 className="text-base font-semibold">{title}</h2>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

export function Notice({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return (
    <p
      role={alert ? "alert" : undefined}
      className={alert ? "text-sm font-medium text-destructive" : "text-sm text-muted-foreground"}
    >
      {children}
    </p>
  )
}

/** Trạng thái tải của một truy vấn; trả nội dung khi đã có dữ liệu. */
export function Loaded<T>({
  query,
  children,
}: {
  query: { data: T | undefined; isError: boolean; refetch: () => unknown }
  children: (data: T) => ReactNode
}) {
  if (query.data !== undefined) return <>{children(query.data)}</>
  if (query.isError)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Notice alert>Không tải được dữ liệu.</Notice>
        <Button type="button" variant="outline" onClick={() => void query.refetch()}>
          Thử lại
        </Button>
      </div>
    )
  return <Notice>Đang tải…</Notice>
}

export function TextField({
  id,
  label,
  value,
  onChange,
  maxLength = 200,
  hint,
  inputMode,
  type = "text",
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  maxLength?: number
  hint?: string
  inputMode?: "text" | "numeric" | "tel"
  type?: "text" | "date"
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        value={value}
        maxLength={type === "date" ? undefined : maxLength}
        inputMode={inputMode}
        autoComplete="off"
        className="h-11 text-base"
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

export function SelectField({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string
  label: string
  value: string
  options: readonly { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base text-foreground"
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Chọn…</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  )
}

export function MoneyField({
  id,
  label,
  value,
  onChange,
  hint,
}: {
  id: string
  label: string
  value: number | null
  onChange: (value: number | null) => void
  hint?: string
}) {
  return (
    <TextField
      id={id}
      label={label}
      inputMode="numeric"
      maxLength={20}
      value={value === null ? "" : formatNumberVnd(value)}
      hint={hint}
      onChange={(raw) => onChange(parseCashInputDigits(raw))}
    />
  )
}

export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: readonly { value: T; label: string }[]
  value: T | null
  onChange: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="grid gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <Button
            key={option.value}
            type="button"
            variant={value === option.value ? "default" : "outline"}
            aria-pressed={value === option.value}
            className="h-11"
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </div>
  )
}

export function SubmitButton({
  busy,
  disabled,
  destructive,
  children,
  onClick,
}: {
  busy: boolean
  disabled?: boolean
  destructive?: boolean
  children: ReactNode
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      className="h-11"
      variant={destructive ? "destructive" : "default"}
      disabled={busy || disabled}
      onClick={onClick}
    >
      {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
      {children}
    </Button>
  )
}

/** Các dòng "nhãn — số tiền". */
export function MoneyLines({ rows }: { rows: readonly { label: string; amountVnd: number; strong?: boolean }[] }) {
  return (
    <dl className="grid gap-1.5 text-sm">
      {rows.map((row) => (
        <div
          key={row.label}
          className={`flex items-baseline justify-between gap-4 ${row.strong ? "border-t border-border pt-1.5 font-semibold" : ""}`}
        >
          <dt className={row.strong ? undefined : "text-muted-foreground"}>{row.label}</dt>
          <dd className="tabular-nums">{signed(row.amountVnd)}</dd>
        </div>
      ))}
    </dl>
  )
}

export const signed = (amountVnd: number) => (amountVnd < 0 ? `−${formatVnd(-amountVnd)}` : formatVnd(amountVnd))

export const REASON_MIN = 3
export const reasonOk = (reason: string) => reason.trim().length >= REASON_MIN
