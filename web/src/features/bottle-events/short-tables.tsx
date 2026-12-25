/** Dải trên sơ đồ Phục vụ: những bàn chưa gọi đủ rượu chai trong ca có sự kiện. */
import { Wine } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { FloorTableState } from "@/domain/models"
import { useVisitBottles, type VisitBottleStatus } from "./bottle-event-api"

export interface ShortPlace {
  visitId: number
  label: string
}

/** Mỗi lượt khách một chỗ, gộp mọi bàn ghép của nó. */
export function visitPlaces(states: Iterable<FloorTableState>, label: (tableId: number) => string): ShortPlace[] {
  const seen = new Map<number, string>()
  for (const { claim } of states)
    if (claim?.visitId && !seen.has(claim.visitId)) seen.set(claim.visitId, claim.tableIds.map(label).join(" + "))
  return [...seen].map(([visitId, text]) => ({ visitId, label: text }))
}

/** Chỉ những lượt đang có trên sơ đồ, chưa đủ chai; lượt đã ghi lý do thì không nhắc nữa. */
export function shortPlaces(visits: readonly VisitBottleStatus[], places: readonly ShortPlace[]) {
  const labels = new Map(places.map((place) => [place.visitId, place.label]))
  return visits.flatMap((status) => {
    const label = labels.get(status.visitId)
    return status.short && !status.waived && label ? [{ ...status, label }] : []
  })
}

export function ShortTables({ places, onOpen }: { places: readonly ShortPlace[]; onOpen: (visitId: number) => void }) {
  const visits = useVisitBottles().data ?? []
  const short = shortPlaces(visits, places)
  if (!short.length) return null
  return (
    <section
      aria-label={`${short.length} bàn chưa gọi đủ rượu chai`}
      className="flex shrink-0 items-center gap-2 overflow-x-auto scrollbar-none px-3 py-1"
    >
      <span className="flex shrink-0 items-center gap-1 text-xs font-medium">
        <Wine className="size-4" aria-hidden /> Chưa đủ chai
      </span>
      {short.map((entry) => (
        <Button
          key={entry.visitId}
          type="button"
          variant="outline"
          className="h-11 shrink-0 px-3"
          aria-label={`${entry.label}: ${entry.orderedBottles} trên ${entry.requiredBottles} chai`}
          onClick={() => onOpen(entry.visitId)}
        >
          {entry.label}
          <span className="tnum text-muted-foreground">
            {entry.orderedBottles}/{entry.requiredBottles}
          </span>
        </Button>
      ))}
    </section>
  )
}
