/** Món đã bán trong trang Báo cáo: sắp xếp, tìm, và file Excel. */
import { toSheet, totalRow, type Column } from "@/features/accounting/columns"
import type { Sheet } from "@/features/accounting/xlsx"
import { foldVietnamese } from "@/lib/text"
import type { ItemSoldView } from "@/services/contracts"

export type ItemSort = "amountVnd" | "quantity"

export const sourcesText = ({ sources }: ItemSoldView) =>
  sources.map((source) => (source === "IPOS" ? "iPOS" : "App")).join(", ")

export function visibleItems(items: readonly ItemSoldView[], sort: ItemSort, search: string): ItemSoldView[] {
  const wanted = foldVietnamese(search)
  const other = sort === "quantity" ? "amountVnd" : "quantity"
  return items
    .filter(({ name, groupName }) => !wanted || foldVietnamese(`${name} ${groupName ?? ""}`).includes(wanted))
    .sort((left, right) => right[sort] - left[sort] || right[other] - left[other])
}

const COLUMNS: readonly Column<ItemSoldView>[] = [
  { header: "Tên món", kind: "text", value: (row) => row.name },
  { header: "Nhóm", kind: "text", value: (row) => row.groupName },
  { header: "Số lượng", kind: "number", value: (row) => row.quantity },
  { header: "Tiền món", kind: "money", value: (row) => row.amountVnd },
  { header: "Nguồn", kind: "text", value: sourcesText },
]
export const itemsSheet = (items: readonly ItemSoldView[]): Sheet =>
  toSheet("Món đã bán", COLUMNS, items, totalRow(COLUMNS, items))
