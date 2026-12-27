import { UserRoundCheck } from "lucide-react"
import { EmptyState } from "@/components/common"
import { LinkCustomerButton } from "@/components/entry-actions"
import { Skeleton } from "@/components/ui/skeleton"
import { guestCountText } from "@/domain/guest-mix"
import type { UnlinkedEntry } from "@/domain/models"
import { fmtDayMonth, fmtTime } from "@/lib/time"

const STATUS_LABEL: Record<UnlinkedEntry["status"], string> = {
  BOOKED: "Đã đặt",
  SEATED: "Đang ngồi",
  CLOSED: "Đã về",
}

/** Mục "Chưa gắn khách" (27/12/2026): booking và lượt khách chưa biết là ai, gắn được ngay tại dòng. */
export function UnlinkedEntries({
  entries,
  loading,
  error,
}: {
  entries: readonly UnlinkedEntry[]
  loading: boolean
  error: string | null
}) {
  if (error) return <EmptyState title="Không tải được danh sách">{error}</EmptyState>
  if (loading)
    return (
      <div className="grid gap-2 p-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-16" />
        ))}
      </div>
    )
  if (!entries.length) return <EmptyState icon={<UserRoundCheck />} title="Không còn lượt nào chưa gắn khách" />
  return (
    <ul className="divide-y divide-border/70" data-testid="unlinked-entries">
      {entries.map((entry) => (
        <li key={`${entry.kind}-${entry.id}`} className="flex min-h-[72px] items-center gap-3 px-4 py-2.5">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-medium">{entry.guestName ?? "Khách không tên"}</span>
            <span className="tnum mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              <span>{STATUS_LABEL[entry.status]}</span>
              {entry.tableCodes.length ? <span>{entry.tableCodes.join(" + ")}</span> : null}
              <span>
                {fmtTime(entry.at)} ngày {fmtDayMonth(entry.businessDate)}
              </span>
              <span>{guestCountText(entry)}</span>
            </span>
          </span>
          <LinkCustomerButton
            entry={{ kind: entry.kind, id: entry.id, version: entry.version }}
            customer={{ id: null, name: entry.guestName, phoneLast3: null }}
            className="shrink-0"
          />
        </li>
      ))}
    </ul>
  )
}
