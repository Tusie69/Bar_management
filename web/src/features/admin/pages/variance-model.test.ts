import { expect, it } from "vitest"
import type { StockVariance } from "@/features/inventory/inventory-data"
import { filterVariances, sortVariances, varianceTotals } from "./variance-model"

const row = (
  lineId: number,
  variance: number,
  price: number | null,
  over: Partial<StockVariance> = {},
): StockVariance => ({
  venueId: 1,
  itemId: lineId,
  lineId,
  code: `H${lineId}`,
  name: `Hàng ${lineId}`,
  category: "Rượu",
  unitName: "Chai",
  isActive: true,
  countedAt: "2026-12-25T18:00:00.000Z",
  countedBy: "Thủ kho",
  counted: 5,
  expected: 5 - variance,
  variance,
  lastUnitPriceVnd: price,
  salesCheck: "FULL",
  missingRecipes: [],
  status: "OPEN",
  ...over,
})
const rows = [
  row(1, -10, 12_000),
  row(2, 0.5, 900_000),
  row(3, -1, 900_000),
  row(4, -50, null),
  row(5, 60, null),
  row(6, -9, 1_000_000, { status: "INCONCLUSIVE", venueId: 11 }),
]

it("xếp theo tiền chứ không theo số lượng, hàng chưa có giá xuống cuối", () => {
  expect(sortVariances(rows).map((item) => item.lineId)).toEqual([6, 3, 2, 1, 5, 4])
})

it("lọc theo tình trạng và quán", () => {
  expect(filterVariances(rows, "OPEN", null)).toHaveLength(5)
  expect(filterVariances(rows, "INCONCLUSIVE", 1)).toHaveLength(0)
  expect(filterVariances(rows, "ALL", 11).map((item) => item.lineId)).toEqual([6])
})

it("thừa không bù cho thiếu; dòng chưa có giá được đếm riêng, không coi là 0 đồng", () => {
  expect(varianceTotals(filterVariances(rows, "OPEN", null))).toEqual({
    shortVnd: 1_020_000,
    overVnd: 450_000,
    shortCount: 3,
    overCount: 2,
    unpriced: 2,
  })
})
