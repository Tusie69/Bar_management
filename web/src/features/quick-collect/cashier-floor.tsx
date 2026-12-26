/**
 * Sơ đồ Thu ngân khi bật Thu nhanh một màn: cùng sơ đồ với Lễ tân và Phục vụ, đúng mặt bằng của từng quán.
 *
 * Dữ liệu lấy từ endpoint của Phục vụ, vốn không mang tên khách, số điện thoại hay mã booking.
 */
import { useMemo } from "react"
import { FloorCanvas } from "@/features/floor/floor-canvas"
import { useWaiterFloor } from "@/features/waiter/use-waiter-floor"
import { useNow } from "@/hooks/use-data"
import type { PayBillSummary } from "@/services/payment"
import { cashierTones, freshlyAsking, openableTables, tablesOfVisits, visitOf } from "./cashier-tones"
import { CashierLegend } from "./cashier-legend"
import type { CollectSelection } from "./use-collect-selection"

export function CashierFloor({
  sessions,
  onOpen,
  selection,
}: {
  sessions: PayBillSummary[]
  onOpen: (visitId: string) => void
  /** Vắng khi quán chưa bật Thu chung nhiều bàn. */
  selection?: CollectSelection
}) {
  const floor = useWaiterFloor()
  const { states, serverNow } = floor
  const localNow = useNow(30_000)
  const tones = useMemo(() => cashierTones(states, sessions), [states, sessions])
  const openable = useMemo(() => openableTables(states, sessions), [states, sessions])
  const flashing = useMemo(() => freshlyAsking(states, sessions, serverNow), [states, sessions, serverNow])
  const visits = (tableIds: readonly number[]) => tableIds.flatMap((id) => visitOf(states, id) ?? [])

  return (
    <section aria-label="Sơ đồ bàn" className="pay-card pay-floor-card qc-floor">
      <div className="pay-card-h">
        <h2>Sơ đồ bàn</h2>
        <div className="qc-floor-tools">
          {selection && !selection.active ? (
            <button type="button" className="pay-btn pay-btn-s" onClick={() => selection.start()}>
              Thu chung
            </button>
          ) : null}
          <CashierLegend canGroup={Boolean(selection)} />
        </div>
      </div>
      {floor.error ? (
        <div role="alert" className="pay-bn pay-bn-err">
          <span>
            <b>Không tải được sơ đồ bàn. Vẫn thu được từ danh sách.</b>
            <span className="pay-bn-act">
              <button type="button" className="pay-btn pay-btn-s" onClick={floor.refetch}>
                Thử lại
              </button>
            </span>
          </span>
        </div>
      ) : null}
      <div className="qc-floor-map">
        {floor.tables.length ? (
          <FloorCanvas
            mode="live"
            tables={floor.tables}
            zones={floor.zones}
            states={states}
            groups={floor.groups}
            now={serverNow ?? localNow}
            cellTones={tones}
            pickable={openable}
            selectedIds={selection?.active ? tablesOfVisits(states, selection.visitIds) : []}
            flashIds={flashing}
            hideGuestNames
            // Không dùng `preserveWidthFit`: nó trượt sơ đồ tới bàn vừa chọn, ngay dưới ngón tay đang quẹt.
            mobileShell
            ariaLabel="Sơ đồ bàn cần thu"
            onTableClick={(tableId) => {
              const visitId = visitOf(states, tableId)
              if (visitId === null || !openable.has(tableId)) return
              if (selection?.active) selection.toggle(visitId)
              else onOpen(visitId)
            }}
            tableHold={
              selection && !selection.active
                ? {
                    canStart: (tableId) => openable.has(tableId),
                    onStart: (tableId) => selection.start(visitOf(states, tableId) ?? undefined),
                  }
                : undefined
            }
            onTableSweep={selection ? (tableIds) => selection.add(visits(tableIds)) : undefined}
          />
        ) : floor.loading ? (
          <div className="pay-sk" style={{ height: "100%" }} aria-label="Đang tải sơ đồ" />
        ) : null}
      </div>
    </section>
  )
}
