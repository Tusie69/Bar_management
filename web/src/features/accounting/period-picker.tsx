/** Ô chọn kỳ dùng chung cho khu Kế toán và trang Đối chiếu iPOS của Trang Quản trị. */
import { Button } from "@/components/ui/button"
import { CARD } from "@/features/inventory/keeper-format"
import type { DateRange } from "./accounting-data"
import { DateField } from "./accounting-ui"
import { PERIODS, periodRange } from "./period"

export function PeriodPicker({
  range,
  today,
  onChange,
}: {
  range: DateRange
  today: string
  onChange: (range: DateRange) => void
}) {
  return (
    <section className={`${CARD} flex flex-wrap items-end gap-2 p-3`} aria-label="Chọn kỳ">
      <DateField label="Từ ngày" value={range.from} onChange={(from) => onChange({ ...range, from })} />
      <DateField label="Đến ngày" value={range.to} onChange={(to) => onChange({ ...range, to })} />
      {PERIODS.map(({ key, label }) => {
        const target = periodRange(key, today)
        const active = target.from === range.from && target.to === range.to
        return (
          <Button
            key={key}
            type="button"
            variant={active ? "default" : "outline"}
            aria-pressed={active}
            onClick={() => onChange(target)}
          >
            {label}
          </Button>
        )
      })}
    </section>
  )
}
