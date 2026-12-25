import type { UseQueryResult } from "@tanstack/react-query"
import { ArrowLeft, RefreshCw, Search } from "lucide-react"
import { useEffect, useId, useRef, type ReactNode } from "react"
import { EmptyState } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { httpClient } from "@/services"
import { CARD } from "./keeper-format"

export function ScreenHeader({
  title,
  onBack,
  disabled,
  children,
}: {
  title: string
  onBack: () => void
  disabled?: boolean
  children?: ReactNode
}) {
  const header = useRef<HTMLElement>(null)
  // Màn con (chọn hàng, sửa hàng) mở trong cùng khung cuộn nên phải tự về đầu trang.
  useEffect(() => {
    header.current?.scrollIntoView()
  }, [])
  return (
    <header ref={header} className="mb-3 flex min-w-0 scroll-mt-3 items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="shrink-0"
        aria-label="Quay lại"
        disabled={disabled}
        onClick={onBack}
      >
        <ArrowLeft aria-hidden />
      </Button>
      <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h1>
      {children}
    </header>
  )
}

export function Notice({
  tone = "warning",
  children,
  action,
}: {
  tone?: "warning" | "error"
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-sm ${
        tone === "error" ? "bg-st-late-tint text-st-late-ink" : "bg-st-upcoming-tint text-st-upcoming-ink"
      }`}
    >
      <div className="min-w-0 flex-1 basis-48">{children}</div>
      {action}
    </div>
  )
}

/** Có dữ liệu thì luôn giữ màn hình, kể cả khi lần tải lại sau đó lỗi: người dùng có thể đang nhập dở. */
export function LoadGate<T>({
  query,
  header,
  children,
}: {
  query: UseQueryResult<T>
  /** Đầu trang khi chưa có dữ liệu, để tải lỗi vẫn quay lại được. */
  header?: ReactNode
  children: (data: T) => ReactNode
}) {
  const retry = (
    <Button type="button" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
      <RefreshCw aria-hidden /> Thử lại
    </Button>
  )
  if (query.data !== undefined) {
    return (
      <>
        {query.isError ? (
          <div className="mb-3">
            <Notice tone="error" action={retry}>
              Không tải lại được. Đang xem dữ liệu cũ.
            </Notice>
          </div>
        ) : null}
        {children(query.data)}
      </>
    )
  }
  if (httpClient === null) {
    return (
      <>
        {header}
        <EmptyState title="Kho cần kết nối máy chủ." />
      </>
    )
  }
  if (query.isError) {
    return (
      <>
        {header}
        <div role="alert" className={CARD}>
          <EmptyState title="Không tải được dữ liệu kho">
            <p className="mb-3">{query.error.message}</p>
            {retry}
          </EmptyState>
        </div>
      </>
    )
  }
  return (
    <>
      {header}
      <div className="grid gap-2.5" role="status" aria-label="Đang tải">
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-20 rounded-2xl" />
        ))}
      </div>
    </>
  )
}

export function TextField({
  label,
  error,
  hint,
  className,
  suggestions,
  ...props
}: Omit<React.ComponentProps<"input">, "id" | "list"> & {
  label: string
  error?: string
  hint?: ReactNode
  suggestions?: readonly string[]
}) {
  const id = useId()
  const described = [error ? `${id}-error` : "", hint ? `${id}-hint` : ""].filter(Boolean).join(" ")
  return (
    <Field className={`gap-1.5 ${className ?? ""}`} data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        className="h-11"
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={described || undefined}
        list={suggestions?.length ? `${id}-list` : undefined}
        {...props}
      />
      {suggestions?.length ? (
        <datalist id={`${id}-list`}>
          {suggestions.map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
      ) : null}
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      {hint ? (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {hint}
        </FieldDescription>
      ) : null}
    </Field>
  )
}

export function SearchBox({
  label = "Tìm mặt hàng",
  value,
  onChange,
  autoFocus,
}: {
  label?: string
  value: string
  onChange: (value: string) => void
  autoFocus?: boolean
}) {
  return (
    <div className="relative">
      <Search
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        type="search"
        className="h-11 pl-9"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

/** Thanh nút dính đáy, chừa vùng vuốt của iPhone. */
export function BottomBar({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-3 mt-4 grid gap-2 border-t border-border bg-background px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:-mx-4 sm:px-4">
      {children}
    </div>
  )
}
