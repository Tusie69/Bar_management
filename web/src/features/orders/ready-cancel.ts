/**
 * Q35 (25/12/2026) — hủy món đã làm xong phải có người duyệt, khi quán bật.
 *
 * Màn hình chỉ đổi câu chữ và báo tin; máy chủ mới là nơi quyết định yêu cầu có hiệu lực ngay hay nằm chờ.
 */
import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { fetchCancellationQueue, type CancellationStatus } from "@/features/waiter-menu/waiter-order-api"
import { useVenueSettings } from "@/hooks/use-data"
import { api } from "@/services"
import { useCan, useSession } from "@/state/session"

export const CANCELLATION_QUEUE_PATH = "/duyet-huy-mon"
const ADMIN_QUEUE_PATH = "/admin/cancellations"
const ALERT_ID = "ready-cancel-pending"
/** Người duyệt lỡ gạt thông báo đi mà yêu cầu vẫn còn thì nhắc lại sau chừng này. */
const REMIND_AFTER_MS = 120_000

function useIsApprover(): boolean {
  const approve = useCan("order.cancel.approve")
  const ready = useCan("order.cancel.ready")
  return approve && ready
}

/** Người đang đăng nhập hủy món đã làm xong thì phải chờ duyệt. */
export function useWasteNeedsApproval(): boolean {
  const on = useVenueSettings().data?.orderCancellation?.readyNeedsApproval ?? false
  return !useIsApprover() && on
}

export function announceCancellation(pending: boolean): void {
  if (pending) toast.info("Đã gửi yêu cầu hủy, đang chờ duyệt. Món đã làm xong vẫn tính tiền.")
  else toast.success("Đã hủy món.")
}

/** Đợt 4 — kết quả của hộp Trả đồ. */
export function announceReturn(status: CancellationStatus): void {
  if (status === "PENDING") toast.info("Đã gửi leader. Món vẫn tính tiền tới khi leader đồng ý.")
  else if (status === "REJECTED") toast.success("Đã ghi. Khách vẫn trả tiền món này.")
  else toast.success("Đã bỏ món khỏi bill.")
}

/** Báo cho người duyệt ở bất kỳ màn nào họ đang mở. Gắn một lần, sau đăng nhập. */
export function useReadyCancelAlert(open: (path: string, adminPath: string) => void): void {
  const venueId = useSession((state) => state.principal?.venueId ?? null)
  const approver = useIsApprover()
  const on = useVenueSettings().data?.orderCancellation?.readyNeedsApproval ?? false
  const enabled = on && approver && venueId !== null && api.mode !== "mock"
  const { data, dataUpdatedAt } = useQuery({
    queryKey: ["cancellation-queue", venueId, "PENDING"],
    queryFn: () => fetchCancellationQueue("PENDING"),
    enabled,
    staleTime: 5_000,
    refetchInterval: 15_000,
  })
  const shown = useRef({ newest: 0, at: 0 })
  const waiting = enabled ? (data?.entries.filter((entry) => entry.policy === "READY_WASTE") ?? []) : []
  const count = waiting.length
  const newest = Math.max(0, ...waiting.map((entry) => entry.cancellationId))

  useEffect(() => {
    if (count === 0) {
      toast.dismiss(ALERT_ID)
      shown.current = { newest: 0, at: 0 }
      return
    }
    const now = Date.now()
    if (newest <= shown.current.newest && now - shown.current.at < REMIND_AFTER_MS) return
    shown.current = { newest, at: now }
    toast.warning(`${count} yêu cầu hủy món đã làm xong đang chờ duyệt`, {
      id: ALERT_ID,
      duration: Infinity,
      action: { label: "Xem", onClick: () => open(CANCELLATION_QUEUE_PATH, ADMIN_QUEUE_PATH) },
    })
  }, [count, newest, dataUpdatedAt, open])
}
