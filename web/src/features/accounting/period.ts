import { addDays } from "@/lib/time"
import type { DateRange } from "./accounting-data"

/** Khớp `MAX_RANGE_DAYS` của `/api/v1/accounting`. */
const MAX_RANGE_DAYS = 92

export type PeriodKey = "today" | "yesterday" | "month" | "last-month"
export const PERIODS: readonly { key: PeriodKey; label: string }[] = [
  { key: "today", label: "Hôm nay" },
  { key: "yesterday", label: "Hôm qua" },
  { key: "month", label: "Tháng này" },
  { key: "last-month", label: "Tháng trước" },
]

const firstOfMonth = (date: string) => `${date.slice(0, 8)}01`

export function periodRange(key: PeriodKey, today: string): DateRange {
  switch (key) {
    case "today":
      return { from: today, to: today }
    case "yesterday":
      return { from: addDays(today, -1), to: addDays(today, -1) }
    case "month":
      return { from: firstOfMonth(today), to: today }
    case "last-month": {
      const to = addDays(firstOfMonth(today), -1)
      return { from: firstOfMonth(to), to }
    }
  }
}

/** 31 đêm gần nhất. "Tháng này" thì ngày đầu tháng gần như trống. */
export const recentRange = (today: string): DateRange => ({ from: addDays(today, -30), to: today })

/** `null` = khoảng ngày dùng được. */
export function rangeProblem({ from, to }: DateRange): string | null {
  // Gõ năm bằng bàn phím thì trình duyệt đưa ra "0002-…" trước khi đủ bốn số.
  if (from < "2000" || to < "2000") return "Chọn đủ ngày bắt đầu và ngày kết thúc."
  if (from > to) return "Ngày bắt đầu phải trước hoặc bằng ngày kết thúc."
  return from < addDays(to, 1 - MAX_RANGE_DAYS) ? `Mỗi lần xem tối đa ${MAX_RANGE_DAYS} ngày.` : null
}
