/** 29/12/2026: Lễ tân hiện hoặc ẩn bàn ít dùng (21GAM: C3, A7; MID9: G4, V8; Blank: N5, N6). Đổi là mọi máy của quán đổi theo. */
import { Eye, EyeOff, LoaderCircle } from "lucide-react"
import { toast } from "sonner"
import { useOptionalTables, useSetOptionalTablesVisible } from "@/hooks/use-data"
import { cn } from "@/lib/utils"
import { isApiError, type OptionalTableBlocker } from "@/services/contracts"
import { useCan } from "@/state/session"

const blockerText = ({ code, reason, date }: OptionalTableBlocker) => {
  if (reason === "OCCUPIED") return `${code} đang có khách`
  if (reason === "GROUPED") return `${code} đang ghép với bàn khác`
  const [, month, day] = date?.split("-") ?? []
  return month && day ? `${code} có booking ngày ${day}/${month}` : `${code} có booking`
}

export function optionalTablesError(error: unknown): string {
  if (isApiError(error)) {
    const tables = error.details.tables as OptionalTableBlocker[] | undefined
    return error.code === "OPTIONAL_TABLE_IN_USE" && Array.isArray(tables) && tables.length
      ? `Chưa ẩn được: ${tables.map(blockerText).join("; ")}.`
      : error.message
  }
  return "Không lưu được. Vui lòng thử lại."
}

/** Máy tính: cạnh khung chú giải. Điện thoại: trang ☰ (31/12/2026, trước đó ở bảng ⓘ), vì cột nút của sơ đồ thêm một nút là cả cột co dưới 30 px. */
export function OptionalTablesButton({ className }: { className?: string }) {
  const canConfigure = useCan("table.spare.configure")
  const view = useOptionalTables(canConfigure).data
  const update = useSetOptionalTablesVisible()
  if (!canConfigure || !view?.available) return null
  const Icon = update.isPending ? LoaderCircle : view.visible ? EyeOff : Eye
  return (
    <button
      type="button"
      aria-pressed={view.visible}
      disabled={update.isPending}
      data-testid="optional-tables-toggle"
      onClick={() => update.mutate(!view.visible, { onError: (error) => toast.error(optionalTablesError(error)) })}
      className={cn(
        "inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-border bg-surface-1 px-3 text-[13px] font-semibold whitespace-nowrap text-foreground hover:bg-surface-2 disabled:opacity-60",
        view.visible && "border-primary/40 bg-[var(--primary-tint)] text-primary",
        className,
      )}
    >
      <Icon className={cn("size-4 shrink-0", update.isPending && "animate-spin")} aria-hidden />
      {`${view.visible ? "Ẩn" : "Hiện"} bàn ${view.codes.join(", ")}`}
    </button>
  )
}
