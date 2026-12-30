/**
 * Đợt 4 — một đơn chờ leader duyệt.
 *
 * Leader giữ khu thấy thẻ duyệt: chạm một món để giảm hoặc bỏ, rồi một nút Duyệt lớn. Người khác thấy đơn đang chờ bao lâu;
 * người gọi rút lại được. Không có nút nào gửi thẳng xuống quầy.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ChevronDown, Hourglass } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { formatVnd } from "@/features/waiter-menu/menu-price"
import { QuantityStepper } from "@/features/waiter-menu/quantity-stepper"
import { fmtTime } from "@/lib/time"
import { cn } from "@/lib/utils"
import { isApiError, newIdempotencyKey } from "@/services"
import { refreshAll } from "@/services/live-refresh"
import {
  approvePendingOrder,
  cancelPendingOrder,
  withdrawPendingOrder,
  type ApprovePendingOrderBody,
  type PendingOrderLine,
  type PendingOrderView,
} from "./pending-order-api"
import {
  CANCEL_REASONS,
  decideLine,
  DROP_REASONS,
  reviewPendingOrder,
  waitingLabel,
  waitingMinutes,
  type LineDecisions,
} from "./pending-order-model"
import { ReasonChips } from "./reason-chips"

const MAX_REASON_LENGTH = 200
const placeOf = (order: PendingOrderView) => order.tableCodes.join(" + ") || `Phiên #${order.visitId}`

function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null
  return (
    <p role="alert" className="text-sm text-destructive">
      {isApiError(error) ? error.message : "Không gửi được. Kiểm tra mạng rồi thử lại."}
    </p>
  )
}

function ReviewLine({
  order,
  line,
  decisions,
  onChange,
}: {
  order: PendingOrderView
  line: PendingOrderLine
  decisions: LineDecisions
  onChange: (next: LineDecisions) => void
}) {
  const [open, setOpen] = useState(false)
  const decision = decisions[line.lineNo]
  const quantity = decision?.quantity ?? line.quantity
  const reason = decision?.reason ?? ""
  const soldOut = order.warnings.variants.some((variant) => variant.variantId === line.variantId)
  const change = order.warnings.changes.find((entry) => entry.variantId === line.variantId)
  const set = (next: { quantity?: number; reason?: string }) => onChange(decideLine(decisions, line, next))
  return (
    <li className="border-t border-border-subtle first:border-t-0">
      <button
        type="button"
        aria-expanded={open || decision !== undefined}
        aria-label={`Sửa ${line.itemName}`}
        onClick={() => setOpen(!open)}
        className="flex min-h-12 w-full items-start gap-2 py-2 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className={cn("block font-medium", quantity === 0 && "text-muted-foreground line-through")}>
            <span className="tnum">{`${quantity === 0 ? line.quantity : quantity}× `}</span>
            {line.itemName} <span className="font-normal text-muted-foreground">({line.variantDisplayName})</span>
          </span>
          {line.note ? (
            <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 text-sm text-amber-900">{line.note}</span>
          ) : null}
          {soldOut ? <span className="block text-sm font-medium text-destructive">Món vừa hết</span> : null}
          {change ? (
            <span className="block text-sm font-medium text-destructive">
              {`Giá vừa đổi: ${formatVnd(line.unitPriceVnd)} → ${formatVnd(change.currentAmountVnd)}. Báo lại khách trước khi duyệt.`}
            </span>
          ) : null}
          {decision ? (
            <span className="block text-sm text-muted-foreground">
              {quantity === 0 ? "Bỏ món" : `Giảm từ ${line.quantity} còn ${quantity}`}
              {reason ? ` · ${reason}` : ""}
            </span>
          ) : null}
        </span>
        <span className="tnum shrink-0 text-sm text-muted-foreground">
          {formatVnd(quantity * (change?.currentAmountVnd ?? line.unitPriceVnd))}
        </span>
        <ChevronDown className={cn("mt-0.5 size-4 shrink-0 text-subtle", open && "rotate-180")} aria-hidden />
      </button>
      {open ? (
        <div className="grid gap-2 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Không cho tăng: thêm món là khách gọi thêm, phải lên đơn mới. */}
            <QuantityStepper
              min={0}
              value={quantity}
              label={line.itemName}
              onChange={(next) => set({ quantity: Math.min(next, line.quantity) })}
            />
            {quantity > 0 ? (
              <Button type="button" variant="outline" className="h-11" onClick={() => set({ quantity: 0 })}>
                Bỏ món
              </Button>
            ) : (
              <Button type="button" variant="outline" className="h-11" onClick={() => set({ quantity: line.quantity })}>
                Giữ lại
              </Button>
            )}
          </div>
          {decision ? (
            <>
              <ReasonChips
                reasons={DROP_REASONS}
                value={reason}
                label={`Lý do bỏ bớt ${line.itemName}`}
                onPick={(next) => set({ reason: next })}
              />
              <Input
                value={DROP_REASONS.includes(reason) ? "" : reason}
                maxLength={MAX_REASON_LENGTH}
                className="h-11"
                placeholder="Lý do khác"
                aria-label={`Lý do khác khi bỏ bớt ${line.itemName}`}
                onChange={(event) => set({ reason: event.target.value })}
              />
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

/** Thẻ duyệt của leader. */
export function PendingOrderReview({
  order,
  now,
  busy,
  error,
  onApprove,
  onCancel,
}: {
  order: PendingOrderView
  now: Date
  busy: boolean
  error: unknown
  onApprove: (body: ApprovePendingOrderBody) => void
  onCancel: (reason: string) => void
}) {
  const [decisions, setDecisions] = useState<LineDecisions>({})
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState("")
  const { lines, confirmedPrices, totalVnd, changed, blocker } = reviewPendingOrder(order, decisions)
  const minutes = waitingMinutes(order.submittedAt, now)
  return (
    <li className="grid gap-3 rounded-2xl border-2 border-border-strong bg-surface-1 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xl font-bold break-words">{placeOf(order)}</p>
          <p className="text-sm text-muted-foreground">
            {`${order.orderedByDisplayName} gọi lúc ${fmtTime(new Date(order.submittedAt))}`}
          </p>
        </div>
        <p className="tnum flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-sm font-semibold">
          <Hourglass className="size-3.5" aria-hidden />
          {minutes < 1 ? "vừa gửi" : `${minutes} phút`}
        </p>
      </div>

      <ul className="rounded-xl border border-border px-3">
        {order.lines.map((line) => (
          <ReviewLine key={line.lineNo} order={order} line={line} decisions={decisions} onChange={setDecisions} />
        ))}
      </ul>

      <ErrorLine error={error} />

      {cancelling ? (
        <div className="grid gap-2">
          <p className="text-sm font-medium">Lý do huỷ cả đơn</p>
          <ReasonChips reasons={CANCEL_REASONS} value={reason} label="Lý do huỷ đơn" onPick={setReason} />
          <Input
            value={CANCEL_REASONS.includes(reason) ? "" : reason}
            maxLength={MAX_REASON_LENGTH}
            className="h-11"
            placeholder="Lý do khác"
            aria-label="Lý do khác khi huỷ đơn"
            onChange={(event) => setReason(event.target.value)}
          />
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-12"
              disabled={busy}
              onClick={() => setCancelling(false)}
            >
              Quay lại
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="h-12"
              disabled={busy || !reason.trim()}
              onClick={() => onCancel(reason.trim())}
            >
              Huỷ đơn
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-2">
          {blocker ? <p className="text-sm font-medium text-destructive">{blocker}</p> : null}
          <Button
            type="button"
            className="h-14 w-full text-lg"
            disabled={busy || blocker !== null}
            onClick={() => onApprove({ lines, ...(confirmedPrices ? { confirmedPrices } : {}) })}
          >
            {`${changed ? "Duyệt phần còn lại" : "Duyệt"} · ${formatVnd(totalVnd)}`}
          </Button>
          <Button type="button" variant="ghost" className="h-11" disabled={busy} onClick={() => setCancelling(true)}>
            Huỷ đơn
          </Button>
        </div>
      )}
    </li>
  )
}

/** Đơn đang chờ, nhìn từ phía người gọi và mọi người không giữ khu này. */
export function WaitingOrderCard({
  order,
  now,
  busy,
  error,
  onWithdraw,
}: {
  order: PendingOrderView
  now: Date
  busy: boolean
  error: unknown
  onWithdraw: () => void
}) {
  return (
    <li className="grid gap-2 rounded-2xl border border-amber-400/60 bg-amber-50 p-3 text-amber-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-semibold">
          <Hourglass className="size-4 shrink-0" aria-hidden />
          <span className="tnum">{waitingLabel(order.submittedAt, now)}</span>
        </p>
        <p className="text-xs">{`${order.orderedByDisplayName} gọi lúc ${fmtTime(new Date(order.submittedAt))}`}</p>
      </div>
      <ul className="grid gap-0.5 text-sm">
        {order.lines.map((line) => (
          <li key={line.lineNo}>
            {`${line.quantity}× ${line.itemName} (${[line.variantDisplayName, line.note].filter(Boolean).join(" · ")})`}
          </li>
        ))}
      </ul>
      <p className="text-xs">Quầy bar và Bếp chưa nhận đơn này.</p>
      <ErrorLine error={error} />
      {order.canWithdraw ? (
        <Button
          type="button"
          variant="outline"
          className="h-11 bg-transparent"
          disabled={busy}
          aria-label={`Rút lại đơn của ${placeOf(order)}`}
          onClick={onWithdraw}
        >
          Rút lại
        </Button>
      ) : null}
    </li>
  )
}

function PendingOrderItem({ order, now }: { order: PendingOrderView; now: Date }) {
  const queryClient = useQueryClient()
  const decide = useMutation({
    mutationFn: async (run: { call: () => Promise<unknown>; done: string }) => {
      await run.call()
      return run.done
    },
    onSuccess: (done) => void toast.success(done),
    // Lỗi cũng tải lại: đơn có thể vừa được người khác xử lý, hoặc món vừa hết và thẻ phải nói ra.
    onSettled: () => refreshAll(queryClient),
  })
  const shared = { order, now, busy: decide.isPending, error: decide.error }
  const place = placeOf(order)
  if (!order.canDecide) {
    return (
      <WaitingOrderCard
        {...shared}
        onWithdraw={() =>
          decide.mutate({
            call: () => withdrawPendingOrder(order, newIdempotencyKey()),
            done: `Đã rút lại đơn của ${place}. Quầy chưa nhận món nào.`,
          })
        }
      />
    )
  }
  return (
    <PendingOrderReview
      {...shared}
      onApprove={(body) =>
        decide.mutate({
          call: () => approvePendingOrder(order, body, newIdempotencyKey()),
          done: `Đã duyệt đơn của ${place}.`,
        })
      }
      onCancel={(reason) =>
        decide.mutate({
          call: () => cancelPendingOrder(order, reason, newIdempotencyKey()),
          done: `Đã huỷ đơn của ${place}.`,
        })
      }
    />
  )
}

export function PendingOrderList({ orders, now }: { orders: readonly PendingOrderView[]; now: Date }) {
  if (!orders.length) return null
  return (
    <ul className="grid gap-3" aria-label="Đơn chờ leader duyệt">
      {orders.map((order) => (
        <PendingOrderItem key={`${order.id}:${order.version}`} order={order} now={now} />
      ))}
    </ul>
  )
}
