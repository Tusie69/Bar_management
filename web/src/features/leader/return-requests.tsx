/**
 * Đợt 4 — yêu cầu trả đồ đang chờ quyết định, ở quán bật leader duyệt đơn.
 *
 * Dùng ở màn Đơn chờ của leader và ở hàng chờ duyệt của quản lý. Quyết định xong ghi luôn món đang ra sao, vì bill và hao
 * hụt phụ thuộc vào đó. Một yêu cầu nhiều món (từ máy còn chạy bản cũ) nhận chung một câu trả lời.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { visitPlaceName } from "@/domain/social"
import { groupCancellationEntries, type CancellationQueueItem } from "@/features/orders/cancellation-grouping"
import { CANCELLATION_BLOCKED_LABEL } from "@/features/orders/ready-cancel-text"
import { formatVnd } from "@/features/waiter-menu/menu-price"
import { PREPARATION_LABEL } from "@/features/waiter-menu/order-board-model"
import {
  decideCancellation,
  decideCancellationGroup,
  type CancellationQueueEntry,
  type ReturnKind,
} from "@/features/waiter-menu/waiter-order-api"
import { fmtTime } from "@/lib/time"
import { isApiError, newIdempotencyKey } from "@/services"
import { refreshAll } from "@/services/live-refresh"
import { needsMismatchConfirm, returnKindsFor, type ReturnChoice } from "./return-kind"
import { ReturnKindPicker } from "./return-kind-picker"

interface ReturnAnswer {
  decision: "approve" | "reject"
  note: string
  returnKind?: ReturnKind
  confirmMismatch?: boolean
}

const entriesOf = (item: CancellationQueueItem): CancellationQueueEntry[] =>
  item.kind === "order" ? item.entries : [item.entry]

export function ReturnRequestCard({
  item,
  busy,
  error,
  onDecide,
}: {
  item: CancellationQueueItem
  busy: boolean
  error: unknown
  onDecide: (answer: ReturnAnswer) => void
}) {
  const [choice, setChoice] = useState<ReturnChoice>({ confirmMismatch: false })
  const [note, setNote] = useState("")
  const entries = entriesOf(item)
  const first = entries[0]!
  const blocked = entries.find((entry) => entry.blockedReason)?.blockedReason
  const mayDecide = entries.every((entry) => entry.canDecide !== false)
  const mismatch =
    needsMismatchConfirm(
      choice.returnKind,
      entries.map((entry) => entry.ticketStatusAtRequest),
    ) ||
    (choice.returnKind === "NOT_MADE" && isApiError(error) && error.code === "RETURN_KIND_MISMATCH")
  return (
    <li className="grid gap-3 rounded-2xl border-2 border-border-strong bg-surface-1 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xl font-bold break-words">{visitPlaceName(first) || `Phiên #${first.visitId}`}</p>
          <p className="text-sm text-muted-foreground">
            {`${first.requestedByDisplayName} xin trả lúc ${fmtTime(new Date(first.requestedAt))} · đơn ${first.visitSequence}`}
          </p>
        </div>
        <strong className="tnum shrink-0">
          {formatVnd(entries.reduce((total, entry) => total + entry.amountVnd, 0))}
        </strong>
      </div>
      <ul className="grid gap-1 rounded-xl border border-border px-3 py-2 text-sm">
        {entries.map((entry) => (
          <li key={entry.cancellationId}>
            <span className="font-medium">{`${entry.quantity}× ${entry.itemName}`}</span>
            <span className="text-muted-foreground">
              {` (${entry.variantDisplayName}) · ${PREPARATION_LABEL[entry.ticketStatusAtRequest]} lúc xin trả`}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-sm">
        <span className="text-muted-foreground">Lý do: </span>
        {first.reason}
      </p>
      {blocked ? <p className="text-sm text-destructive">{CANCELLATION_BLOCKED_LABEL[blocked]}</p> : null}
      {!mayDecide ? (
        <p className="text-sm text-muted-foreground">Chờ leader của khu này hoặc quản lý quyết định.</p>
      ) : (
        <>
          {blocked ? null : (
            <ReturnKindPicker
              kinds={returnKindsFor(
                entries.map((entry) => entry.unitCode),
                first.mayUseVenueFault === true,
              )}
              choice={choice}
              mismatch={mismatch}
              onChange={setChoice}
            />
          )}
          <Input
            value={note}
            maxLength={200}
            className="h-11"
            placeholder="Ghi chú (không bắt buộc)"
            aria-label="Ghi chú cho người xin trả"
            onChange={(event) => setNote(event.target.value)}
          />
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {isApiError(error) ? error.message : "Không ghi được quyết định. Thử lại."}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-12"
              disabled={busy}
              onClick={() => onDecide({ decision: "reject", note: note.trim() })}
            >
              Không nhận trả
            </Button>
            {blocked ? null : (
              <Button
                type="button"
                className="h-12"
                disabled={busy || !choice.returnKind || (mismatch && !choice.confirmMismatch)}
                onClick={() =>
                  onDecide({
                    decision: "approve",
                    note: note.trim(),
                    returnKind: choice.returnKind,
                    ...(mismatch ? { confirmMismatch: true } : {}),
                  })
                }
              >
                Xác nhận
              </Button>
            )}
          </div>
        </>
      )}
    </li>
  )
}

function ReturnRequestItem({ item }: { item: CancellationQueueItem }) {
  const queryClient = useQueryClient()
  const decide = useMutation({
    mutationFn: async ({ decision, note, ...kind }: ReturnAnswer): Promise<unknown> => {
      const body = { ...kind, ...(note ? { note } : {}), idempotencyKey: newIdempotencyKey() }
      return item.kind === "order"
        ? decideCancellationGroup(item.groupId, decision, body)
        : decideCancellation(item.entry.cancellationId, decision, { ...body, expectedVersion: item.entry.version })
    },
    onSuccess: (_result, { decision, returnKind }) =>
      void toast.success(
        decision === "reject" || returnKind === "MADE" ? "Đã trả lời. Khách vẫn trả tiền món." : "Đã bỏ món khỏi bill.",
      ),
    onSettled: () => refreshAll(queryClient),
  })
  return (
    <ReturnRequestCard
      item={item}
      busy={decide.isPending}
      error={decide.error}
      onDecide={(answer) => decide.mutate(answer)}
    />
  )
}

export function ReturnRequestList({ entries }: { entries: readonly CancellationQueueEntry[] }) {
  if (!entries.length) return null
  return (
    <ul className="grid gap-3" aria-label="Yêu cầu trả đồ">
      {groupCancellationEntries(entries).map((item) => (
        <ReturnRequestItem key={item.key} item={item} />
      ))}
    </ul>
  )
}
