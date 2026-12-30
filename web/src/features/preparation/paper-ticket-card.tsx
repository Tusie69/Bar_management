import { Clock3, Printer, Undo2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { DoneState } from "./paper-mode"
import { preparationLineDisplay, preparationWaitSeconds } from "./preparation-layout"
import {
  PREPARATION_CALLOUT_CLASS,
  PREPARATION_WAIT_TONE_CLASS,
  preparationGuestFlagBadges,
  preparationMetaLine,
  preparationPendingCancellationLabel,
  preparationTableLabel,
  preparationWaitAccessibleLabel,
  preparationWaitLabel,
  preparationWaitTone,
} from "./preparation-presentation"
import type { PreparationTicket } from "./preparation-queue-data"
import { PrintFailedStrip } from "./print-failed-strip"

/** 64 px, hết chiều rộng thẻ: tay ướt hoặc phục vụ tới lấy đồ vẫn chạm trúng. */
const BIG_BUTTON_CLASS = "min-h-16 w-full text-lg font-bold"

/** Một phiếu khi quầy làm theo giấy: đủ món để đối chiếu, và đúng một việc để bấm. */
export function PaperTicketCard({
  ticket,
  now,
  done,
  canTransition,
  canRetry,
  retrying,
  onDone,
  onUndo,
  onRetry,
}: {
  ticket: PreparationTicket
  now: Date
  done?: DoneState | undefined
  canTransition: boolean
  canRetry: boolean
  retrying: boolean
  onDone: (ticket: PreparationTicket) => void
  onUndo: (ticket: PreparationTicket) => void
  onRetry: (ticket: PreparationTicket) => void
}) {
  const waitSeconds = preparationWaitSeconds(ticket.submittedAt, ticket.waitSeconds, now)
  const tone = PREPARATION_WAIT_TONE_CLASS[preparationWaitTone(waitSeconds)]
  const flags = preparationGuestFlagBadges(ticket.guestFlags)
  const finishing = done !== undefined && done.status !== "failed"
  return (
    <article
      className={cn("flex min-w-0 flex-col gap-3 rounded-xl border bg-surface-1 p-3 shadow-xs", tone.card)}
      data-ticket-id={ticket.ticketId}
      data-paper-ticket
    >
      <div className={cn("grid min-w-0 gap-3", finishing && "opacity-50")}>
        <header className="grid min-w-0 gap-1">
          <div className="flex min-w-0 items-start gap-2">
            <h2 className="min-w-0 flex-1 text-2xl leading-tight font-bold break-words">
              {preparationTableLabel(ticket.tableCodes, ticket.socialLabel)}
            </h2>
            <span
              className={cn(
                "tnum flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs font-medium",
                tone.chip,
              )}
            >
              <Clock3 className="size-3.5" aria-hidden="true" />
              <span aria-hidden="true">{preparationWaitLabel(waitSeconds)}</span>
              <span className="sr-only">{preparationWaitAccessibleLabel(waitSeconds)}</span>
            </span>
            {/* Máy in cũ không báo hết giấy, nên phiếu "đã in" vẫn có thể chưa ai cầm. */}
            {canRetry && !finishing && ticket.printStatus !== "FAILED" ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="-mt-1 -mr-1 size-11 shrink-0"
                aria-label={`In lại phiếu ${preparationTableLabel(ticket.tableCodes, ticket.socialLabel)}`}
                disabled={retrying}
                onClick={() => onRetry(ticket)}
              >
                <Printer className="size-4" aria-hidden="true" />
              </Button>
            ) : null}
          </div>
          <p className="text-xs break-words text-muted-foreground">{preparationMetaLine(ticket)}</p>
          {flags.length ? (
            <ul className="flex flex-wrap gap-1" aria-label="Cờ vận hành">
              {flags.map((flag) => (
                <li key={flag.key}>
                  <Badge variant="outline">
                    <span aria-hidden="true">{flag.glyph}</span>
                    {flag.label}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
        </header>
        <PrintFailedStrip ticket={ticket} canRetry={canRetry && !finishing} retrying={retrying} onRetry={onRetry} />
        <ul className="grid min-w-0 gap-2" aria-label="Món trên phiếu">
          {ticket.lines.map((line) => {
            const display = preparationLineDisplay(line)
            const pending = preparationPendingCancellationLabel(line)
            return (
              <li key={line.lineNo} className={cn("min-w-0", display.fullyCancelled && "opacity-60")}>
                <p
                  className={cn("flex min-w-0 gap-2 text-base", display.fullyCancelled && "line-through decoration-2")}
                >
                  <strong className="tnum min-w-7 text-primary-ink">{display.quantity}×</strong>
                  <span className="min-w-0 break-words">
                    {line.itemName}
                    {line.variantDisplayName ? (
                      <span className="text-sm text-muted-foreground"> {line.variantDisplayName}</span>
                    ) : null}
                  </span>
                </p>
                {display.cancelledLabel || pending ? (
                  <p className="mt-1 rounded-md bg-destructive/10 px-2 py-1 text-xs font-semibold text-destructive">
                    {[display.cancelledLabel, pending].filter(Boolean).join(". ")}
                  </p>
                ) : null}
                {line.note ? (
                  <p className={cn("mt-1 rounded-md px-2 py-1 text-sm break-words", PREPARATION_CALLOUT_CLASS.note)}>
                    {line.note}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ul>
      </div>
      {done?.status === "failed" ? (
        <p role="alert" className="rounded-lg bg-destructive/10 p-2 text-sm text-destructive">
          {done.message}
        </p>
      ) : null}
      {!canTransition ? null : (
        <div className="mt-auto">
          {done?.status === "waiting" ? (
            <Button type="button" variant="outline" className={BIG_BUTTON_CLASS} onClick={() => onUndo(ticket)}>
              <Undo2 className="size-5" aria-hidden="true" />
              Hoàn tác
            </Button>
          ) : (
            <Button type="button" className={BIG_BUTTON_CLASS} disabled={finishing} onClick={() => onDone(ticket)}>
              {finishing ? "Đang báo xong…" : "Xong"}
            </Button>
          )}
        </div>
      )}
    </article>
  )
}
