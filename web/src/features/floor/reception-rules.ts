import type { FloorTableState, ReservationView, TableView, WaitlistEntryView, ZoneView } from "@/domain/models"

/** Counted on the Bàn chờ marker. An entry holding a real table (HOLD_ACTIVE) no longer waits for one. */
export const isWaitingForTable = (e: WaitlistEntryView) => ["WAITING", "CONTACTING", "OFFERED"].includes(e.status)

export function isReceptionBookableTable(table: TableView | undefined, zones: ZoneView[]) {
  return (
    !!table &&
    table.status === "ACTIVE" &&
    !table.isSpare &&
    zones.some((zone) => zone.id === table.zoneId && zone.isBookable && !zone.isWaitingArea)
  )
}

export function canStartTableBooking(
  table: TableView | undefined,
  state: FloorTableState | undefined,
  zones: ZoneView[],
) {
  return state?.state === "free" && isReceptionBookableTable(table, zones)
}

/**
 * Chốt 19/12/2026: cụm có hai phiên, khách phiên này đã tách thì bàn vừa nhả nhận walk-in ngay, dù phiên sau
 * vẫn giữ cả cụm. Nhận ra bằng: bàn chỉ còn booking chưa tới, và một bàn khác của booking đó đang có khách
 * hoặc đang giữ cho một phiên sớm hơn không gồm bàn này (khách đã tách nhưng chưa đến). Phiên muộn hơn tách
 * thì không mở: khách phiên sớm vẫn sắp đến bàn này.
 * Máy chủ tự xếp walk-in vào phiên còn trống. Booking đã trễ thì không mở: khách đó cần được xử lý trước.
 */
export function isFreedBySplit(tableId: number, states: ReadonlyMap<number, FloorTableState>): boolean {
  const own = states.get(tableId)
  if (own?.claim?.kind !== "reservation" || (own.state !== "reserved" && own.state !== "upcoming")) return false
  const { sessionNo, tableIds } = own.claim
  return tableIds.some((id) => {
    const other = id === tableId ? undefined : states.get(id)
    if (other?.claim?.kind === "visit") return true
    return (other?.sessions ?? []).some(
      (s) => sessionNo !== undefined && s.sessionNo < sessionNo && !!s.claim && !s.claim.tableIds.includes(tableId),
    )
  })
}

export function isOpenForWalkIn(tableId: number, states: ReadonlyMap<number, FloorTableState>): boolean {
  return states.get(tableId)?.state === "free" || isFreedBySplit(tableId, states)
}

export function phoneMatches(rows: ReservationView[] | undefined, businessDate: string, suffix: string) {
  return /^\d{3}$/.test(suffix)
    ? (rows ?? []).filter((row) => row.businessDate === businessDate && row.phoneLast3 === suffix)
    : []
}

/** Sum nominal seats of selected tables/Bar seats (each Bar seat counts as at least 1 guest). */
export function selectedTablesCapacity(ids: readonly number[], byId: ReadonlyMap<number, TableView>): number {
  let total = 0
  for (const id of ids) {
    const t = byId.get(id)
    if (!t) continue
    total += t.kind === "BAR_SEAT" ? Math.max(1, t.capacity || 1) : Math.max(0, t.capacity)
  }
  return total
}

/**
 * Non-blocking capacity guideline warning (R4): shown whenever at least one table/seat
 * is selected and combined capacity < partySize. Returns null when sufficient or unknown.
 */
export function capacityWarningText(
  tableCount: number,
  capacity: number,
  partySize: number | null | undefined,
): string | null {
  if (tableCount <= 0 || !partySize || partySize <= 0) return null
  if (capacity >= partySize) return null
  return `Vượt sức chứa: ${capacity} chỗ cho ${partySize} khách`
}
