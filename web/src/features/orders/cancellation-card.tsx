/**
 * Module Phục vụ 5 — một thẻ yêu cầu hủy trên hàng chờ phê duyệt.
 *
 * Tách khỏi trang để test render được: trang import `@/state/session`, và
 * module đó chạm `document` ngay khi được nạp, nên một test render không có DOM
 * sẽ chết trước khi vẽ được gì.
 */
import { Check, X } from "lucide-react"
import { useRef, useState, type RefObject } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { formatVnd } from "@/features/waiter-menu/menu-price"
import { PREPARATION_LABEL, POLICY_LABEL, STATION_LABEL } from "@/features/waiter-menu/order-board-model"
import type { CancellationQueueEntry } from "@/features/waiter-menu/waiter-order-api"
import { RETURN_KIND_TEXT } from "@/features/leader/return-kind"
import { CancellationApproveDialog } from "./cancellation-approve-dialog"
import { useFocusFallbackOnUnmount } from "./cancellation-focus"
import { visitPlaceName } from "@/domain/social"
import { CANCELLATION_BLOCKED_LABEL, WASTE_DECISION_DENIED } from "./ready-cancel-text"

function timeLabel(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return date.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })
}

export function CancellationCard({
  entry,
  note,
  busy,
  canDecideWaste = true,
  fallbackFocusRef,
  onNoteChange,
  onDecide,
}: {
  entry: CancellationQueueEntry
  note: string
  busy: boolean
  /** Q35: người xem có được quyết định món đã làm xong không. */
  canDecideWaste?: boolean
  fallbackFocusRef?: RefObject<HTMLElement | null>
  onNoteChange: (value: string) => void
  onDecide: (decision: "approve" | "reject") => void | Promise<unknown>
}) {
  const waste = entry.policy === "READY_WASTE"
  const [confirmOpen, setConfirmOpen] = useState(false)
  const cardRef = useRef<HTMLLIElement>(null)
  const approveButtonRef = useRef<HTMLButtonElement>(null)
  const tableOrderLabel = `${visitPlaceName(entry) || `Bàn #${entry.visitId}`} · đơn ${entry.visitSequence}`

  useFocusFallbackOnUnmount(cardRef, fallbackFocusRef)

  return (
    <li ref={cardRef} className="grid gap-3 rounded-2xl border border-border bg-surface-1 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">
            <span className="tnum">{entry.quantity}×</span> {entry.itemName}{" "}
            <span className="text-muted-foreground">({entry.variantDisplayName})</span>
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant={waste ? "destructive" : "secondary"}>{POLICY_LABEL[entry.policy]}</Badge>
            <span>
              {tableOrderLabel} · dòng {entry.lineNo}
            </span>
            <span>{STATION_LABEL[entry.station]}</span>
            <span>{PREPARATION_LABEL[entry.ticketStatusAtRequest]} khi xin hủy</span>
          </div>
        </div>
        <strong className="tnum shrink-0">{formatVnd(entry.amountVnd)}</strong>
      </div>

      <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm">
        <span className="text-muted-foreground">Lý do: </span>
        {entry.reason}
      </p>
      <p className="text-xs text-muted-foreground">
        {entry.requestedByDisplayName} xin lúc {timeLabel(entry.requestedAt)}
        {entry.decidedAt ? ` · ${entry.decidedByDisplayName ?? "—"} quyết định lúc ${timeLabel(entry.decidedAt)}` : ""}
      </p>
      {entry.returnKind ? (
        <p className="text-xs text-muted-foreground">Món lúc trả: {RETURN_KIND_TEXT[entry.returnKind].label}</p>
      ) : null}
      {entry.decisionNote ? (
        <p className="text-xs text-muted-foreground">Ghi chú quyết định: {entry.decisionNote}</p>
      ) : null}

      {entry.status === "PENDING" && waste && !canDecideWaste ? (
        <p className="text-sm text-muted-foreground">{WASTE_DECISION_DENIED}</p>
      ) : entry.status === "PENDING" ? (
        <div className="grid gap-2">
          {entry.blockedReason ? (
            <p role="alert" className="text-sm text-destructive">
              {CANCELLATION_BLOCKED_LABEL[entry.blockedReason]}
            </p>
          ) : null}
          <Input
            value={note}
            maxLength={200}
            onChange={(event) => onNoteChange(event.target.value)}
            placeholder="Ghi chú (không bắt buộc)"
            aria-label={`Ghi chú quyết định cho yêu cầu ${entry.cancellationId}`}
            className="h-11"
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void Promise.resolve(onDecide("reject")).catch(() => undefined)}
            >
              <X className="size-4" aria-hidden /> Từ chối
            </Button>
            <Button
              ref={approveButtonRef}
              type="button"
              variant={waste ? "destructive" : "default"}
              disabled={busy || Boolean(entry.blockedReason)}
              onClick={() => setConfirmOpen(true)}
            >
              <Check className="size-4" aria-hidden /> {waste ? "Duyệt ghi hao" : "Duyệt hủy"}
            </Button>
          </div>
          <CancellationApproveDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            triggerRef={approveButtonRef}
            fallbackFocusRef={fallbackFocusRef}
            title={waste ? "Xác nhận duyệt ghi hao" : "Xác nhận duyệt hủy món"}
            description={
              waste
                ? "Thao tác này chấp nhận hủy món đã làm và ghi nhận vào hao hụt."
                : "Thao tác này chấp nhận hủy món và trừ khỏi đơn hiện tại."
            }
            waste={waste}
            tableOrderLabel={tableOrderLabel}
            quantityLabel={`${entry.quantity} phần`}
            amountVnd={entry.amountVnd}
            items={[
              {
                key: entry.cancellationId,
                quantity: entry.quantity,
                itemName: entry.itemName,
                variantDisplayName: entry.variantDisplayName,
              },
            ]}
            busy={busy}
            onConfirm={() => onDecide("approve")}
          />
        </div>
      ) : (
        <Badge variant="outline" className="w-fit">
          {entry.status === "APPROVED" ? "Đã duyệt" : "Đã từ chối"}
        </Badge>
      )}
    </li>
  )
}
