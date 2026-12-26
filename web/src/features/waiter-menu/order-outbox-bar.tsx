/** Các dòng đỏ của đơn chưa xuống quầy, nằm trong khung Phục vụ tới khi được xử lý. Không vuốt tắt được. */
import { AlertTriangle } from "lucide-react"
import { useNavigate } from "react-router"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { waiterOrderPath } from "@/features/waiter/waiter-access"
import type { PendingOrder } from "./order-outbox"
import { orderOutbox, useOrderOutbox } from "./order-outbox-store"
import { needsAttention, OUTBOX_ACTION_LABEL, outboxLine, type OutboxAction } from "./order-outbox-text"
import { clearVisitOrdering } from "./waiter-order-api"

export function OrderOutboxLines({
  entries,
  onAction,
}: {
  entries: readonly PendingOrder[]
  onAction: (entry: PendingOrder, action: OutboxAction) => void
}) {
  const shown = entries.filter(needsAttention)
  if (!shown.length) return null
  return (
    <ul role="alert" className="max-h-[40dvh] shrink-0 overflow-y-auto border-b border-destructive/40 bg-destructive/5">
      {shown.map((entry) => {
        const { title, detail, actions } = outboxLine(entry)
        return (
          <li
            key={entry.key}
            className="flex items-center gap-2 border-t border-destructive/20 px-3 py-2 text-sm first:border-t-0"
          >
            <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-destructive">{title}</p>
              <p className="text-xs leading-snug text-foreground">{detail}</p>
            </div>
            {actions.map((action) => (
              <Button
                key={action}
                type="button"
                variant={action === "drop" ? "ghost" : "outline"}
                className="h-11 shrink-0 px-3"
                disabled={entry.status === "sending"}
                aria-label={`${OUTBOX_ACTION_LABEL[action]}: ${entry.place}`}
                onClick={() => onAction(entry, action)}
              >
                {OUTBOX_ACTION_LABEL[action]}
              </Button>
            ))}
          </li>
        )
      })}
    </ul>
  )
}

export function OrderOutboxBar() {
  const entries = useOrderOutbox()
  const navigate = useNavigate()
  return (
    <OrderOutboxLines
      entries={entries}
      onAction={(entry, action) => {
        const box = orderOutbox()
        if (action === "open") void navigate(waiterOrderPath(entry.visitId))
        else if (action === "retry" || action === "send") void box?.retry(entry.key)
        else {
          box?.discard(entry.key)
          void clearVisitOrdering(entry.visitId)
          if (action === "drop" && entry.unsure)
            toast.info(`Xem Món đã gọi của ${entry.place} trước khi gọi lại: đơn có thể đã xuống quầy.`, {
              duration: 8000,
            })
        }
      }}
    />
  )
}
