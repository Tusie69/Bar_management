import { useEffect, useMemo } from "react"
import { Button } from "@/components/ui/button"
import { useDoneBox } from "./paper-mode"
import { PaperTicketCard } from "./paper-ticket-card"
import type { PreparationTicketStatus } from "./preparation-layout"
import { PREPARATION_EMPTY_QUEUE_TEXT, preparationNextAction, preparationTableLabel } from "./preparation-presentation"
import type { PreparationStation, PreparationTicket } from "./preparation-queue-data"

/** Hàng chờ khi quầy làm theo giấy: một cột việc, cũ nhất trước, không có bước trung gian. */
export function PaperQueue({
  station,
  tickets,
  now,
  canTransition,
  canRetry,
  pendingId,
  onRetry,
  onTransition,
  onSettled,
}: {
  station: PreparationStation
  tickets: readonly PreparationTicket[]
  now: Date
  canTransition: boolean
  canRetry: boolean
  pendingId: number | null
  onRetry: (ticket: PreparationTicket) => void
  onTransition: (ticket: PreparationTicket, status: PreparationTicketStatus) => void
  /** Một phiếu vừa gửi xong hoặc gửi hỏng: tải lại hàng chờ. */
  onSettled: () => void
}) {
  const { box, states } = useDoneBox(station, onSettled)
  const { working, ready } = useMemo(
    () => ({
      working: tickets
        .filter((ticket) => ticket.status !== "READY" && ticket.status !== "COLLECTED")
        .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt) || a.ticketId - b.ticketId),
      ready: tickets.filter((ticket) => ticket.status === "READY"),
    }),
    [tickets],
  )
  useEffect(() => box.keepOnly(new Set(working.map((ticket) => ticket.ticketId))), [box, working])
  const collect = preparationNextAction(station, "READY")

  return (
    <div className="grid gap-4">
      {working.length ? (
        <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label="Phiếu đang chờ">
          {working.map((ticket) => (
            <PaperTicketCard
              key={ticket.ticketId}
              ticket={ticket}
              now={now}
              done={states.get(ticket.ticketId)}
              canTransition={canTransition}
              canRetry={canRetry}
              retrying={pendingId === ticket.ticketId}
              onDone={box.add}
              onUndo={(item) => box.undo(item.ticketId)}
              onRetry={onRetry}
            />
          ))}
        </section>
      ) : (
        <p className="rounded-2xl border border-border bg-surface-1 p-6 text-center text-sm text-muted-foreground">
          {PREPARATION_EMPTY_QUEUE_TEXT}
        </p>
      )}
      {ready.length ? (
        <details open className="rounded-2xl border border-border bg-surface-1 p-3">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold">
            {`Đã xong, chờ lấy (${ready.length})`}
          </summary>
          <ul className="grid gap-x-3 md:grid-cols-2 xl:grid-cols-3">
            {ready.map((ticket) => (
              <li
                key={ticket.ticketId}
                className="flex min-h-14 min-w-0 items-center justify-between gap-2 border-t border-border-subtle"
              >
                <span className="min-w-0 font-semibold break-words">
                  {preparationTableLabel(ticket.tableCodes, ticket.socialLabel)}
                </span>
                {collect && canTransition ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 shrink-0"
                    disabled={pendingId === ticket.ticketId}
                    onClick={() => onTransition(ticket, collect.status)}
                  >
                    {collect.label}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  )
}
