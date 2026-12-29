/**
 * Module Phục vụ (v1.1) — PV-20: chuông thông báo kết quả duyệt hủy.
 *
 * Mockup P15. Thẻ nói đủ những gì Phục vụ cần để quay lại bàn trả lời khách:
 * đơn nào, bàn nào, bao nhiêu món, bao nhiêu tiền, ai duyệt, lúc mấy giờ, lý
 * do đã gửi và ghi chú của người duyệt. Bị từ chối dùng cùng mẫu, thẻ đỏ.
 *
 * Chuông gộp HAI nguồn: "món đã xong" của Module 4 và tin duyệt hủy ở đây. Hai
 * cái chuông cạnh nhau là hai cái không ai nhìn.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Bell, BellRing, Check, CircleX } from "lucide-react"
import { useNavigate } from "react-router"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { formatVnd } from "@/features/waiter-menu/menu-price"
import { readyBadgeCount, STATION_LABEL } from "@/features/waiter-menu/order-board-model"
import {
  acknowledgeStaffNotification,
  fetchReadyNotifications,
  fetchStaffNotifications,
  type ReadyNotification,
  type StaffNotification,
} from "@/features/waiter-menu/waiter-order-api"
import { cn } from "@/lib/utils"
import { useSession } from "@/state/session"
import { waiterOrdersViewPath } from "./waiter-access"
import { visitPlaceText } from "@/domain/social"

/** Giờ phút của một mốc thời gian; "—" nếu máy chủ gửi về thứ không đọc được. */
function timeLabel(value: string | null): string {
  if (!value) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return date.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })
}

export function CancellationDecisionCard({
  notification,
  onOpen,
  onAcknowledge,
  busy,
}: {
  notification: StaffNotification
  onOpen: () => void
  onAcknowledge: () => void
  busy: boolean
}) {
  const approved = notification.decision === "APPROVED"
  const scope = notification.cancellationGroupId === null ? "món" : "cả đơn"
  const table = visitPlaceText(notification) || "—"
  const order = notification.visitSequence === null ? "" : `Đơn ${notification.visitSequence} · `
  return (
    <li
      className={cn(
        "grid gap-1.5 rounded-xl border px-3 py-2.5 text-sm",
        approved ? "border-border bg-surface-1" : "border-destructive/40 bg-destructive/5",
      )}
    >
      <p className="flex items-start gap-2 font-semibold">
        {approved ? (
          <Check className="mt-0.5 size-4 shrink-0" aria-hidden />
        ) : (
          <CircleX className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        )}
        <span className={approved ? undefined : "text-destructive"}>
          {`${approved ? "Đã duyệt hủy" : "Từ chối hủy"} ${scope} · ${order}${table}`}
        </span>
      </p>
      <p className="text-xs text-muted-foreground">
        {`${notification.quantity} phần · ${formatVnd(notification.amountVnd)}`}
        {notification.wasteQuantity > 0 ? ` · ghi hao ${notification.wasteQuantity} phần` : ""}
      </p>
      <p className="text-xs text-muted-foreground">
        {`${notification.decidedByDisplayName ?? "—"} · ${timeLabel(notification.decidedAt)}`}
      </p>
      {notification.reason ? (
        <p className="text-xs text-muted-foreground">{`Lý do đã gửi: ${notification.reason}`}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {`Ghi chú duyệt: ${notification.decisionNote?.trim() || "Không có ghi chú."}`}
      </p>
      {!approved ? (
        <p className="text-xs font-medium text-destructive">Hãy báo lại khách rằng yêu cầu hủy không được duyệt.</p>
      ) : null}
      <div className="flex gap-2">
        {notification.visitId !== null ? (
          <Button type="button" variant="outline" className="min-h-11 flex-1" onClick={onOpen}>
            Mở bàn
          </Button>
        ) : null}
        <Button type="button" className="min-h-11 flex-1" disabled={busy} onClick={onAcknowledge}>
          Đã đọc
        </Button>
      </div>
    </li>
  )
}

const PENDING_DECISION_TITLE: Partial<Record<NonNullable<StaffNotification["decision"]>, string>> = {
  APPROVED: "Leader đã duyệt đơn",
  APPROVED_PARTIAL: "Leader duyệt bớt món",
  CANCELLED: "Leader huỷ đơn",
  EXPIRED: "Đơn tự huỷ, chưa ai duyệt",
}

/** Đợt 4 — leader đã xử lý đơn chờ của mình: món nào bị bớt và vì sao, để quay lại nói với khách. */
export function PendingDecisionCard({
  notification,
  onOpen,
  onAcknowledge,
  busy,
}: {
  notification: StaffNotification
  onOpen: () => void
  onAcknowledge: () => void
  busy: boolean
}) {
  const { decision } = notification
  const lost = decision === "CANCELLED" || decision === "EXPIRED"
  const changed = decision === "APPROVED" ? [] : (notification.items ?? [])
  return (
    <li
      className={cn(
        "grid gap-1.5 rounded-xl border px-3 py-2.5 text-sm",
        decision === "APPROVED" ? "border-border bg-surface-1" : "border-destructive/40 bg-destructive/5",
      )}
    >
      <p className="flex items-start gap-2 font-semibold">
        {lost ? (
          <CircleX className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        ) : (
          <Check className="mt-0.5 size-4 shrink-0" aria-hidden />
        )}
        <span className={lost ? "text-destructive" : undefined}>
          {`${(decision && PENDING_DECISION_TITLE[decision]) ?? "Đơn chờ đã được xử lý"} · ${visitPlaceText(notification) || "—"}`}
        </span>
      </p>
      {changed.length ? (
        <ul className="grid gap-0.5 text-xs">
          {changed
            .filter((item) => lost || (item.approvedQuantity ?? item.quantity) < item.quantity)
            .map((item, index) => (
              <li key={index}>
                {lost
                  ? `${item.quantity}× ${item.itemName} (${item.variantDisplayName})`
                  : `${item.itemName} (${item.variantDisplayName}): ${item.quantity} còn ${item.approvedQuantity}. ${item.dropReason ?? ""}`}
              </li>
            ))}
        </ul>
      ) : null}
      {notification.reason ? <p className="text-xs">{`Lý do: ${notification.reason}`}</p> : null}
      <p className="text-xs text-muted-foreground">
        {[notification.decidedByDisplayName, timeLabel(notification.decidedAt ?? notification.createdAt)]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {decision === "APPROVED" ? null : (
        <p className="text-xs font-medium text-destructive">
          {lost ? "Quầy bar và Bếp không nhận món nào của đơn này." : "Báo lại khách món đã bớt."}
        </p>
      )}
      <div className="flex gap-2">
        {notification.visitId !== null ? (
          <Button type="button" variant="outline" className="min-h-11 flex-1" onClick={onOpen}>
            Mở bàn
          </Button>
        ) : null}
        <Button type="button" className="min-h-11 flex-1" disabled={busy} onClick={onAcknowledge}>
          Đã đọc
        </Button>
      </div>
    </li>
  )
}

/**
 * Một phiếu món vừa làm xong.
 *
 * Bản cũ gộp tất cả thành một dòng "N phiếu món đã xong" với nút "Mở bàn mới
 * nhất": Phục vụ không biết bàn nào, đơn nào, quầy nào vừa xong, nên phải mở
 * từng bàn ra dò. Mỗi phiếu một thẻ, và thẻ nói đủ bàn, đơn, quầy, số món và
 * giờ xong.
 */
export function ReadyTicketCard({ notification, onOpen }: { notification: ReadyNotification; onOpen: () => void }) {
  const station = STATION_LABEL[notification.station] ?? "Quầy"
  const place = visitPlaceText(notification)
  const order = notification.visitSequence == null ? null : `Đơn ${notification.visitSequence}`
  const items = notification.itemCount && notification.itemCount > 0 ? `${notification.itemCount} món` : null
  const detail = [order, items, timeLabel(notification.createdAt)].filter(Boolean).join(" · ")
  return (
    <li className="grid gap-1.5 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2.5 text-sm">
      <p className="flex items-start gap-2 font-semibold">
        <BellRing className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden />
        <span>
          {place
            ? `${station} đã xong món cho ${notification.socialLabel ? place : `bàn ${place}`}`
            : `${station} đã xong món`}
        </span>
      </p>
      <p className="text-xs text-muted-foreground">{detail}</p>
      <p className="text-xs text-muted-foreground">Ra lấy món và mang lên cho khách.</p>
      <Button type="button" variant="outline" className="min-h-11" onClick={onOpen}>
        Mở bàn
      </Button>
    </li>
  )
}

export function WaiterNotificationsButton({
  className,
  align = "end",
}: {
  className?: string
  align?: "start" | "end"
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const venueId = useSession((state) => state.principal?.venueId ?? null)

  const ready = useQuery({
    queryKey: ["ready-notifications", venueId],
    queryFn: fetchReadyNotifications,
    enabled: venueId !== null,
    staleTime: 10_000,
    refetchInterval: 20_000,
  })
  const decisions = useQuery({
    queryKey: ["staff-notifications", venueId],
    queryFn: fetchStaffNotifications,
    enabled: venueId !== null,
    staleTime: 10_000,
    refetchInterval: 20_000,
  })

  const acknowledge = useMutation({
    mutationFn: (notificationId: number) => acknowledgeStaffNotification(notificationId),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["staff-notifications", venueId] }),
  })

  const readyPending = (ready.data ?? []).filter((entry) => entry.acknowledgedAt === null)
  const decisionList = decisions.data ?? []
  const count = readyBadgeCount(ready.data) + decisionList.length

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn("relative", className)}
          aria-label={count === 0 ? "Thông báo: chưa có gì mới" : `Thông báo: ${count} tin chưa đọc`}
        >
          <Bell className="size-5" aria-hidden="true" />
          {count > 0 ? (
            <span className="tnum absolute -top-0.5 -right-0.5 grid min-w-5 place-items-center rounded-full bg-primary px-1 text-[11px] leading-5 font-semibold text-primary-foreground">
              {count}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} className="max-h-[70dvh] w-80 overflow-y-auto">
        {count === 0 ? (
          <p className="py-2 text-center text-sm text-muted-foreground">Chưa có thông báo nào.</p>
        ) : (
          <ul className="grid gap-2">
            {readyPending.map((entry) => (
              <ReadyTicketCard
                key={`${entry.eventId}:${entry.audience}`}
                notification={entry}
                onOpen={() => navigate(waiterOrdersViewPath(entry.visitId))}
              />
            ))}
            {decisionList.map((notification) => {
              const Card =
                notification.kind === "PENDING_ORDER_DECIDED" ? PendingDecisionCard : CancellationDecisionCard
              return (
                <Card
                  key={notification.notificationId}
                  notification={notification}
                  busy={acknowledge.isPending}
                  onOpen={() => notification.visitId !== null && navigate(waiterOrdersViewPath(notification.visitId))}
                  onAcknowledge={() => acknowledge.mutate(notification.notificationId)}
                />
              )
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  )
}
