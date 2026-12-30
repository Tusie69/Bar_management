/**
 * Gắn đơn chờ gửi với đời thật: giờ, mạng, khóa máy, đăng xuất, và các dòng báo.
 *
 * Đứng ngoài mọi màn, vì bấm Gửi là rời màn Gọi món ngay và nhân viên có thể sang khu vực khác trong 5 giây đó.
 */
import { useQueryClient } from "@tanstack/react-query"
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { FLOOR_UNDO_MS, nextFloorUndoId, onFloorAction } from "@/features/floor/floor-undo-toast"
import { WAITER_BASE_PATH, waiterOrderPath, waiterOrdersViewPath } from "@/features/waiter/waiter-access"
import { onBeforeLogout, useSession } from "@/state/session"
import type { JustSentTarget } from "./just-sent-order"
import type { PendingOrder, SentOrder } from "./order-outbox"
import { setOrderSentListener, useOrderOutbox, useOrderOutboxBox } from "./order-outbox-store"
import { listLines, needsAttention, outboxLine, sentText, waitingText } from "./order-outbox-text"
import { restoreToDraft } from "./use-waiter-cart"

const JustSentOrder = lazy(() => import("./just-sent-order").then((module) => ({ default: module.JustSentOrder })))

function WaitingLine({ entry }: { entry: PendingOrder }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [])
  return <span className="tnum">{waitingText(entry, now)}</span>
}

const failedId = (entry: PendingOrder) => `order-failed-${entry.key}`

export default function OrderOutboxHost({ path, navigate }: { path: string; navigate: (path: string) => void }) {
  const box = useOrderOutboxBox()
  const entries = useOrderOutbox()
  const userId = useSession((state) => state.principal?.id ?? null)
  const venueId = useSession((state) => state.principal?.venueId ?? null)
  const queryClient = useQueryClient()
  const [justSent, setJustSent] = useState<JustSentTarget | null>(null)
  const [leaving, setLeaving] = useState<{ entries: readonly PendingOrder[]; answer(leave: boolean): void } | null>(
    null,
  )

  const reportSent = useEffectEvent((entry: PendingOrder, order: SentOrder) => {
    const { visitId, place } = entry
    const { orderId } = order
    // Mã riêng, không dùng chỗ của dòng Hoàn tác: đơn trước vừa đi xong không được che mất Hoàn tác của đơn sau.
    toast.success(sentText(place, order), {
      id: `order-sent-${entry.key}`,
      duration: FLOOR_UNDO_MS,
      description: order.billRequestCleared ? "Đã bỏ báo tính tiền vì bàn gọi thêm món." : undefined,
      action: {
        label: "Xem đơn",
        onClick: () =>
          orderId === null ? navigate(waiterOrdersViewPath(visitId)) : setJustSent({ orderId, visitId, place }),
      },
    })
    for (const key of ["waiter-visit-items", "waiter-orders", "waiter-visit-bill", "waiter-menu"])
      void queryClient.invalidateQueries({ queryKey: [key, venueId, visitId] })
    for (const queryKey of [
      ["waiter-floor"],
      ["visit-bottles"],
      ["pending-orders"],
      ["payment-session-bills", String(visitId)],
    ])
      void queryClient.invalidateQueries({ queryKey })
  })

  useEffect(() => {
    if (!box) return
    setOrderSentListener((entry, order) => reportSent(entry, order))
    const stops = [
      onFloorAction(() => void box.flush()),
      onBeforeLogout(async () => {
        if (!box.getSnapshot().length) return true
        const sending = toast.loading("Đang gửi nốt đơn…")
        await box.flush()
        toast.dismiss(sending)
        const left = box.getSnapshot()
        if (!left.length) return true
        const leave = await new Promise<boolean>((answer) => setLeaving({ entries: left, answer }))
        setLeaving(null)
        if (leave) for (const entry of left) box.discard(entry.key)
        return leave
      }),
    ]
    const listen = (target: EventTarget, type: string, handler: (event: Event) => void) => {
      target.addEventListener(type, handler)
      stops.push(() => target.removeEventListener(type, handler))
    }
    // Khóa máy hay chuyển app: iOS chỉ báo visibilitychange. Gửi lúc trang còn sống, bằng yêu cầu sống được sau khi ẩn.
    const leave = () => void box.flush({ keepalive: true })
    listen(document, "visibilitychange", () => (document.visibilityState === "hidden" ? leave() : box.resume()))
    listen(window, "pagehide", leave)
    listen(window, "pageshow", () => box.resume())
    listen(window, "online", () => box.resume())
    listen(window, "storage", () => box.refresh())
    box.resume()
    return () => {
      setOrderSentListener(null)
      for (const stop of stops) stop()
    }
  }, [box])

  const busy = entries.length > 0
  useEffect(() => {
    if (!box || !busy) return
    const timer = window.setInterval(() => box.tick(), 250)
    return () => window.clearInterval(timer)
  }, [box, busy])

  /* ---- dòng "gửi sau 5 giây" ---- */
  const waiting = entries.findLast((entry) => entry.status === "waiting" && entry.owner === box?.owner)
  const waitingKey = waiting?.key
  const undo = useEffectEvent((key: string, visitId: number) => {
    const lines = box?.undo(key)
    if (!lines) return void toast.info("Đơn đã xuống quầy, không hoàn tác được nữa. Hủy món ở Đơn của bàn.")
    if (userId === null || venueId === null) return
    restoreToDraft({ userId, venueId, visitId, lines })
    navigate(waiterOrderPath(visitId))
  })
  const showWaiting = useEffectEvent((key: string) => {
    const entry = entries.find((candidate) => candidate.key === key)
    if (!entry) return null
    return toast(<WaitingLine entry={entry} />, {
      id: nextFloorUndoId(),
      duration: Infinity,
      dismissible: false,
      closeButton: false,
      action: { label: "Hoàn tác", onClick: () => undo(key, entry.visitId) },
    })
  })
  useEffect(() => {
    if (!waitingKey) return
    const id = showWaiting(waitingKey)
    return () => void (id !== null && toast.dismiss(id))
  }, [waitingKey])

  /* ---- đơn hỏng: rung một lần; ngoài khu Phục vụ thì không có dải đỏ, nên báo bằng thông báo không tắt được ---- */
  const inWaiterArea = path === WAITER_BASE_PATH || path.startsWith(`${WAITER_BASE_PATH}/`)
  const failed = entries.filter(needsAttention)
  const failedKeys = failed.map((entry) => `${entry.key}:${entry.status}`).join()
  const alerted = useRef(new Set<string>())
  const shown = useRef(new Set<string>())
  const reportFailed = useEffectEvent(() => {
    for (const entry of failed) {
      if (alerted.current.has(entry.key)) continue
      alerted.current.add(entry.key)
      navigator.vibrate?.(200)
    }
    const wanted = inWaiterArea ? [] : failed
    for (const id of shown.current) {
      if (wanted.some((entry) => failedId(entry) === id)) continue
      toast.dismiss(id)
      shown.current.delete(id)
    }
    for (const entry of wanted) {
      const { title, detail } = outboxLine(entry)
      shown.current.add(failedId(entry))
      toast.error(title, {
        id: failedId(entry),
        description: detail,
        duration: Infinity,
        dismissible: false,
        closeButton: false,
        action: { label: "Xem", onClick: () => navigate(WAITER_BASE_PATH) },
      })
    }
  })
  useEffect(() => reportFailed(), [failedKeys, inWaiterArea])

  return (
    <>
      {justSent ? (
        <Suspense fallback={null}>
          <JustSentOrder key={justSent.orderId} target={justSent} onClose={() => setJustSent(null)} />
        </Suspense>
      ) : null}
      <AlertDialog open={leaving !== null} onOpenChange={(open) => (open ? undefined : leaving?.answer(false))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Còn đơn chưa xuống quầy</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <ul className="grid gap-1">
                {leaving?.entries.map((entry) => (
                  <li key={entry.key}>{`${outboxLine(entry).title}: ${listLines(entry.lines)}`}</li>
                ))}
              </ul>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Ở lại</AlertDialogCancel>
            <AlertDialogAction onClick={() => leaving?.answer(true)}>Đăng xuất và bỏ đơn</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
