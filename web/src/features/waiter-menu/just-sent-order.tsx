/** "Đơn vừa đặt", mở từ nút Xem đơn trên dòng báo đã lên đơn. Chỗ duy nhất hủy cả đơn một lần. */
import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { announceCancellation, useWasteNeedsApproval } from "@/features/orders/ready-cancel"
import { useLeaderOrdersOn } from "@/features/leader/use-leader"
import { isApiError, newIdempotencyKey } from "@/services"
import { useCan, useSession } from "@/state/session"
import { CancelOrderDialog, OrderJustSentSheet } from "./order-just-sent-sheet"
import {
  readWasteLines,
  requestOrderCancellation,
  type OrderCancellationWasteLine,
  type WaiterOrderDetail,
} from "./waiter-order-api"

export interface JustSentTarget {
  orderId: number
  visitId: number
  place: string
}

/** Dựng lại theo `key={orderId}`: trạng thái hủy của đơn này không dính sang đơn khác. */
export function JustSentOrder({ target, onClose }: { target: JustSentTarget; onClose: () => void }) {
  const { orderId, visitId, place } = target
  const queryClient = useQueryClient()
  const venueId = useSession((state) => state.principal?.venueId ?? null)
  // Quán bật leader duyệt đơn thì trả từng món ở Đơn của bàn, vì mỗi món phải nói đang ra sao.
  const leaderOrders = useLeaderOrdersOn()
  const canRequestCancel = useCan("order.cancel.request") && !leaderOrders
  const wasteNeedsApproval = useWasteNeedsApproval()
  const [order, setOrder] = useState<WaiterOrderDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [wasteLines, setWasteLines] = useState<OrderCancellationWasteLine[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const [pendingQuantity, setPendingQuantity] = useState(0)

  const reset = (next: WaiterOrderDetail | null) => {
    setError(null)
    setWasteLines([])
    setOrder(next)
  }

  async function cancel(input: { reason: string; acknowledgeWaste: boolean }) {
    setSubmitting(true)
    setError(null)
    try {
      const result = await requestOrderCancellation(orderId, {
        reason: input.reason,
        ...(input.acknowledgeWaste ? { acknowledgeWaste: true } : {}),
        idempotencyKey: newIdempotencyKey(),
      })
      const waiting = result.pendingQuantity ?? 0
      setCancelled(true)
      setPendingQuantity(waiting)
      announceCancellation(waiting > 0)
      void queryClient.invalidateQueries({ queryKey: ["waiter-order", venueId, orderId] })
      for (const key of ["waiter-orders", "waiter-visit-items", "waiter-visit-bill"])
        void queryClient.invalidateQueries({ queryKey: [key, venueId, visitId] })
      reset(null)
    } catch (cause) {
      if (!isApiError(cause)) return setError("Không hủy được đơn. Thử lại sau.")
      // Máy chủ trả danh sách món đã làm xong kèm lỗi: hiện chúng ra rồi buộc một lần tick riêng.
      const waste = readWasteLines(cause.details)
      if (waste.length > 0) setWasteLines(waste)
      setError(cause.message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <OrderJustSentSheet
        orderId={orderId}
        tableLabel={place}
        open
        onClose={onClose}
        canRequestCancel={canRequestCancel}
        orderCancelled={cancelled}
        pendingQuantity={pendingQuantity}
        onRequestCancel={reset}
      />
      <CancelOrderDialog
        open={order !== null}
        order={order}
        submitting={submitting}
        wasteNeedsApproval={wasteNeedsApproval}
        errorMessage={error}
        wasteLines={wasteLines}
        onCancel={() => reset(null)}
        onSubmit={(input) => void cancel(input)}
      />
    </>
  )
}
