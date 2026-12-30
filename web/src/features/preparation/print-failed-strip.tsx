import { Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { PreparationTicket } from "./preparation-queue-data"

/** Dải đỏ trên phiếu mà giấy chưa ra. Đơn vẫn nằm trên màn, nên đây là lời nhắc, không chặn việc pha chế. */
export function PrintFailedStrip({
  ticket,
  canRetry,
  retrying,
  onRetry,
}: {
  ticket: PreparationTicket
  canRetry: boolean
  retrying: boolean
  onRetry: (ticket: PreparationTicket) => void
}) {
  if (ticket.printStatus !== "FAILED") return null
  return (
    <div
      role="status"
      data-print-failed
      className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 py-1 pr-1 pl-3 text-sm font-semibold text-destructive"
    >
      <span>Chưa in được</span>
      {canRetry ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 shrink-0"
          disabled={retrying}
          onClick={() => onRetry(ticket)}
        >
          <Printer className="size-4" aria-hidden="true" />
          In lại
        </Button>
      ) : null}
    </div>
  )
}
