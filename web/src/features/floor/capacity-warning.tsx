import { AlertTriangle } from "lucide-react"
import type { TableView } from "@/domain/models"
import { cn } from "@/lib/utils"
import { capacityWarningText, selectedTablesCapacity } from "./reception-rules"

/**
 * Đầu việc 113 (chốt 22/12/2026): bàn đang chọn ít chỗ hơn số khách thì chỉ báo, không khoá nút lưu.
 * Dùng chung cho mọi form chọn bàn; đủ chỗ, chưa chọn bàn hoặc chưa rõ số khách thì không hiện gì.
 */
export function CapacityWarning({
  tableIds,
  byId,
  party,
  className,
}: {
  tableIds: readonly number[]
  byId: ReadonlyMap<number, TableView>
  party: number | null | undefined
  className?: string
}) {
  const text = capacityWarningText(tableIds.length, selectedTablesCapacity(tableIds, byId), party)
  if (!text) return null
  return (
    <p
      role="status"
      data-testid="capacity-warning"
      className={cn(
        "tnum m-0 flex items-start gap-2 rounded-xl border border-st-late/30 bg-st-late-tint px-3 py-2 text-[13px] font-medium text-st-late-ink",
        className,
      )}
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{text}</span>
    </p>
  )
}
