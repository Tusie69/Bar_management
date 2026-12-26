import { MessageSquareText, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useBusinessDate } from "@/hooks/use-data"
import type { useReceptionSearch } from "@/hooks/use-reception-search"
import { addDays, fmtDayMonth, type BusinessDate } from "@/lib/time"
import { cn } from "@/lib/utils"
import { useUi } from "@/state/ui"
import { DateField } from "./floor-toolbar"
import { FloorPhotoButton } from "./floor-photo-button"

type ReceptionSearch = ReturnType<typeof useReceptionSearch>

/**
 * Số ngày quá khứ lễ tân xem lại được trên sơ đồ.
 *
 * Bằng đúng khoảng mà trang Đặt bàn đã cho phép từ trước, để hai màn hình
 * không trả lời khác nhau cho cùng một câu hỏi "tối hôm kia bàn nào ngồi ai".
 * Backend phục vụ sẵn ngày quá khứ: `readProjection` giữ carry-over thật cho
 * các view hiện tại/quá khứ, nên đây thuần tuý là mở khoá ở UI.
 */
const PAST_DAYS = 60

export function ReceptionDatePicker({ onDateChange, className }: { onDateChange?: () => void; className?: string }) {
  const today = useBusinessDate()
  const ui = useUi()
  const date = ui.floorMode === "live" ? today : ui.availDate
  return (
    <span
      className={cn(
        "inline-flex shrink-0 [&>button]:h-11 [&>button]:min-h-[44px] [&>button]:min-w-[44px] [&>button]:bg-surface-1 [&>button]:px-3",
        className,
      )}
    >
      <DateField
        value={date}
        minDate={addDays(today, -PAST_DAYS)}
        compactCalendar
        label={fmtDayMonth(date)}
        onChange={(next) => {
          onDateChange?.()
          ui.selectTable(null)
          ui.setAvailability({ date: next })
          ui.setFloorMode(next === today ? "live" : "availability")
        }}
      />
    </span>
  )
}

/** The search box on its own, so a compact toolbar can place it without the date and count buttons. */
export function ReceptionSearchField({
  search,
  className,
  autoFocus,
  onSubmit,
}: {
  search: ReceptionSearch
  className?: string
  /** Bật khi ô tìm chỉ hiện sau khi bấm nút kính lúp, để khỏi phải bấm thêm một lần vào ô. */
  autoFocus?: boolean
  /** Bấm Enter / nút Tìm trên bàn phím: đóng bàn phím rồi gọi hàm này. */
  onSubmit?: () => void
}) {
  const byName = search.mode === "name"
  return (
    <div className={cn("relative min-w-0 flex-1", className)}>
      <button
        type="button"
        className="absolute inset-y-0 left-0 grid min-h-[40px] w-10 place-items-center rounded-l-md text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
        aria-label={byName ? "Chuyển sang tìm theo SĐT" : "Chuyển sang tìm theo tên"}
        title={byName ? "Tìm theo 3 số cuối" : "Tìm theo tên khách"}
        onClick={search.toggleMode}
      >
        <Search className="size-4" aria-hidden />
      </button>
      <Input
        value={search.value}
        inputMode={byName ? "text" : "numeric"}
        pattern={byName ? undefined : "[0-9]{3}"}
        maxLength={byName ? 120 : 3}
        autoComplete="off"
        aria-label={byName ? "Tìm theo tên khách" : "Tìm 3 số cuối SĐT"}
        placeholder={byName ? "Tên khách" : "3 số cuối"}
        autoFocus={autoFocus}
        enterKeyHint={onSubmit ? "search" : undefined}
        onKeyDown={(event) => {
          if (!onSubmit || event.key !== "Enter" || event.nativeEvent.isComposing) return
          event.currentTarget.blur()
          onSubmit()
        }}
        className="h-10 min-h-[40px] min-w-0 bg-surface-1 pl-10 text-sm"
        onChange={(event) =>
          search.setValue(byName ? event.target.value : event.target.value.replace(/\D/g, "").slice(0, 3))
        }
      />
    </div>
  )
}

/** Search feedback and hits; rendered under the toolbar only while a search is running. */
export function ReceptionSearchResults({
  search,
  onOpenBooking,
}: {
  search: ReceptionSearch
  onOpenBooking: (id: number, businessDate: BusinessDate) => void
}) {
  const { searching, result } = search
  const matchedWaitlist = result?.summary.waitlistCount ?? 0
  if (!search.active) return null
  return (
    <div className="flex min-w-0 flex-col gap-1.5 pb-1.5">
      <div className="flex flex-wrap gap-1.5 text-xs" aria-live="polite">
        {searching ? (
          <span>Đang tìm…</span>
        ) : search.error ? (
          <span role="alert">Không tải được kết quả. Thử lại sau.</span>
        ) : result?.summary.totalCount ? (
          <span data-testid="reception-search-summary">
            {result.summary.totalCount} khách khớp · {search.tableIds.length} bàn được đánh dấu
            {matchedWaitlist ? (
              <span data-testid="waitlist-search-badge"> · {matchedWaitlist} khớp trong Bàn chờ</span>
            ) : null}
          </span>
        ) : (
          <span>Không có khách khớp trong ngày đã chọn.</span>
        )}
      </div>
      {!searching && result?.bookings.length ? (
        <div className="flex max-h-36 flex-col gap-1 overflow-y-auto">
          {result.bookings.map((row) => (
            <button
              key={row.id}
              type="button"
              className="min-h-[44px] shrink-0 rounded-lg border border-border bg-surface-1 px-3 py-2 text-left text-xs shadow-2xs transition-colors hover:bg-surface-2 focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none active:scale-[0.99]"
              onClick={() => onOpenBooking(row.id, result.businessDate)}
            >
              <span className="font-medium text-foreground">{row.displayName}</span>
              <span className="text-tx-2">
                {" "}
                · ***{row.phoneLast3} · {row.tableIds.length ? `${row.tableIds.length} bàn` : "Chưa có bàn"}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function ReceptionControls({
  businessDate,
  search,
  onExport,
  exportLoading = false,
  photoDisabled = false,
  onOpenBooking,
  onDateChange,
}: {
  search: ReceptionSearch
  onExport: () => void
  businessDate: BusinessDate
  exportLoading?: boolean
  photoDisabled?: boolean
  onOpenBooking: (id: number, businessDate: BusinessDate) => void
  onDateChange?: () => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 sm:gap-2">
      <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
        <ReceptionSearchField
          search={search}
          className="[&_input]:h-11 [&_input]:min-h-[44px] [&_input]:pl-11 [&>button]:min-h-[44px] [&>button]:w-11"
        />
        <ReceptionDatePicker onDateChange={onDateChange} />
        <Button
          variant="outline"
          size="icon"
          className="h-11 min-h-[44px] w-11 min-w-[44px] shrink-0 bg-surface-1"
          onClick={onExport}
          disabled={exportLoading}
          aria-label="Xuất text Zalo"
          title="Sao chép danh sách bàn đặt"
        >
          <MessageSquareText className="size-5" />
        </Button>
        <FloorPhotoButton planId="desktop-floor-plan" businessDate={businessDate} disabled={photoDisabled} />
      </div>
      <ReceptionSearchResults search={search} onOpenBooking={onOpenBooking} />
    </div>
  )
}
