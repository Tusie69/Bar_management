/** Việc 505, đợt 2 — xếp và cộng số lệch kho. Thuần, không gọi máy chủ. */
import type { StockVariance } from "@/features/inventory/inventory-data"
import { varianceAmountVnd } from "./inventory-model"

export type VarianceFocus = "OPEN" | "INCONCLUSIVE" | "REVIEWED" | "ALL"

export const amountOf = (row: StockVariance): number | null => varianceAmountVnd(row.variance, row.lastUnitPriceVnd)

/** Tiền lệch lớn nhất đứng đầu, không kể thừa hay thiếu. Hàng chưa có giá nhập xếp cuối, theo số lượng. */
export function sortVariances(rows: readonly StockVariance[]): StockVariance[] {
  const size = (row: StockVariance) => Math.abs(amountOf(row) ?? -1)
  return [...rows].sort(
    (a, b) =>
      Number(amountOf(a) === null) - Number(amountOf(b) === null) ||
      (amountOf(a) === null ? 0 : size(b) - size(a)) ||
      Math.abs(b.variance) - Math.abs(a.variance) ||
      Date.parse(b.countedAt) - Date.parse(a.countedAt),
  )
}

export function filterVariances(
  rows: readonly StockVariance[],
  focus: VarianceFocus,
  venueId: number | null,
): StockVariance[] {
  return sortVariances(
    rows.filter((row) => (focus === "ALL" || row.status === focus) && (venueId === null || row.venueId === venueId)),
  )
}

export interface VarianceTotals {
  shortVnd: number
  overVnd: number
  shortCount: number
  overCount: number
  /** Dòng không có giá nhập nên không nằm trong hai số tiền trên. */
  unpriced: number
}

/** Thừa và thiếu cộng riêng: bù trừ cho nhau thì hai chỗ sai lớn trông như không sai. */
export function varianceTotals(rows: readonly StockVariance[]): VarianceTotals {
  const totals: VarianceTotals = { shortVnd: 0, overVnd: 0, shortCount: 0, overCount: 0, unpriced: 0 }
  for (const row of rows) {
    const amount = amountOf(row)
    if (amount === null) totals.unpriced += 1
    if (row.variance < 0) {
      totals.shortCount += 1
      totals.shortVnd += Math.abs(amount ?? 0)
    } else {
      totals.overCount += 1
      totals.overVnd += amount ?? 0
    }
  }
  return totals
}
