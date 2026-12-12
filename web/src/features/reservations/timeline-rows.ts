import type { TableView } from "@/domain/models"

/**
 * Hàng của lịch theo bàn: khu theo thứ tự hiển thị của sơ đồ cơ sở đang build, trong khu thì
 * ghế bar theo số ghế, bàn theo mã so sánh tự nhiên (A2 trước A10). Bàn thuộc khu không có
 * trên sơ đồ vẫn có hàng, đứng cuối — thiếu hàng là mất booking khỏi lịch.
 */
export function timelineRows(tables: TableView[], zoneOrder: readonly string[]): TableView[] {
  const extra = [...new Set(tables.map((t) => t.zoneCode))].filter((zone) => !zoneOrder.includes(zone)).sort()
  return [...zoneOrder, ...extra].flatMap((zone) =>
    tables
      .filter((t) => t.zoneCode === zone)
      .sort((a, b) => (a.seqNo ?? 0) - (b.seqNo ?? 0) || a.code.localeCompare(b.code, "vi", { numeric: true })),
  )
}
