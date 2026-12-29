/**
 * Module Phục vụ 5 — các khối của màn "Đơn của bàn".
 *
 * Tách khỏi trang để test render được: `Sheet`/`AlertDialog` của Radix vẽ vào
 * portal, nên `renderToStaticMarkup` không thấy gì bên trong chúng.
 */
import { AlertCircle, BellRing, CircleX, Hourglass, Trash2 } from "lucide-react"
import { useState } from "react"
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
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { formatVnd } from "./menu-price"
import { PREPARATION_LABEL, STATION_LABEL, lineCapability, lineNetLabel } from "./order-board-model"
import { QuantityStepper } from "./quantity-stepper"
import type { WaiterOrderLine } from "./waiter-order-api"

export const MAX_CANCEL_REASON_LENGTH = 200

/** Badge trạng thái món. Màu theo mức độ "đã làm tới đâu", không theo cảm tính. */
export function PreparationBadge({ line }: { line: WaiterOrderLine }) {
  const status = line.preparationStatus
  if (status === null) return null
  return (
    <Badge
      variant={status === "READY" || status === "COLLECTED" ? "default" : "secondary"}
      className={cn(status === "READY" && "bg-primary text-primary-foreground")}
    >
      {PREPARATION_LABEL[status]}
    </Badge>
  )
}

export function OrderLineRow({
  line,
  canAdjust,
  canRequestCancel,
  canRequestWaste,
  wasteNeedsApproval = false,
  returnLabel,
  onAdjust,
  onRequestCancel,
  busy = false,
}: {
  line: WaiterOrderLine
  /** Quyền `order.line.adjust` của người đang đăng nhập. */
  canAdjust: boolean
  /** Quyền `order.cancel.request`. */
  canRequestCancel: boolean
  /** Cho phép xác nhận ghi hao khi hủy trực tiếp. */
  canRequestWaste: boolean
  /** Q35: người này bấm hủy món đã làm xong thì chỉ gửi được yêu cầu. */
  wasteNeedsApproval?: boolean
  /** Đợt 4: chữ trên nút khi quán bật leader duyệt đơn, "Trả đồ" hoặc "Xin trả đồ". Vắng = luật cũ. */
  returnLabel?: string
  onAdjust: (line: WaiterOrderLine, quantity: number) => void
  onRequestCancel: (line: WaiterOrderLine) => void
  busy?: boolean
}) {
  const capability = lineCapability(line)
  const cancelled = line.cancelledQuantity > 0
  const partiallyCancelled = cancelled && line.netQuantity > 0
  const fullyCancelled = cancelled && line.netQuantity === 0
  const rejected = line.pendingCancellation === null ? line.lastRejection : null
  const canOpenCancellation = canRequestCancel && (!capability.needsWasteAcknowledgement || canRequestWaste)
  const notice =
    capability.needsWasteAcknowledgement && !canRequestWaste && line.pendingCancellation === null
      ? "Món đã làm xong. Bạn không có quyền ghi hao; hãy báo Thu ngân hoặc quản lý."
      : returnLabel && line.pendingCancellation === null && line.netQuantity > 0
        ? null
        : capability.notice
  return (
    <li className="grid gap-2 border-t border-border px-4 py-3 first:border-t-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={cn("font-medium", line.netQuantity === 0 && "text-muted-foreground line-through")}>
            <span className="tnum">{lineNetLabel(line)}×</span> {line.itemName}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <PreparationBadge line={line} />
            {partiallyCancelled ? <Badge variant="outline">Đã hủy {line.cancelledQuantity}</Badge> : null}
            {fullyCancelled ? <Badge variant="destructive">Đã hủy toàn bộ</Badge> : null}
            <span>{line.variantDisplayName}</span>
            <span>{STATION_LABEL[line.preparationStation]}</span>
            <span className="tnum">{formatVnd(line.unitPriceVnd)}/phần</span>
          </div>
          {line.note ? <p className="mt-1 text-xs text-muted-foreground italic">Ghi chú: {line.note}</p> : null}
        </div>
        <div className="shrink-0 text-right">
          <strong className="tnum block">{formatVnd(line.netTotalVnd)}</strong>
          {cancelled ? <s className="tnum text-xs text-muted-foreground">{formatVnd(line.lineTotalVnd)}</s> : null}
        </div>
      </div>

      {rejected ? <RejectionAlert rejection={rejected} /> : null}

      {partiallyCancelled ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          Dòng này đã hủy một phần. Muốn thêm thì gọi đơn mới; muốn bớt thì hủy món.
        </p>
      ) : null}

      {notice ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          {line.pendingCancellation ? (
            <Hourglass className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          ) : (
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          )}
          <span>{notice}</span>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {canAdjust && capability.canAdjust ? (
          <QuantityStepper
            value={line.quantity}
            label={`${line.itemName} ${line.variantDisplayName}`}
            onChange={(next) => onAdjust(line, next)}
          />
        ) : null}
        {canOpenCancellation && capability.canRequestCancel ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={busy}
            onClick={() => onRequestCancel(line)}
          >
            <Trash2 className="size-4" aria-hidden />
            {returnLabel ??
              (!capability.needsWasteAcknowledgement
                ? "Hủy món"
                : wasteNeedsApproval
                  ? "Xin hủy món"
                  : "Hủy và ghi hao")}
          </Button>
        ) : null}
      </div>
    </li>
  )
}

function rejectionTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })
}

function RejectionAlert({ rejection }: { rejection: NonNullable<WaiterOrderLine["lastRejection"]> }) {
  return (
    <div
      role="alert"
      className="grid gap-1 rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
    >
      <p className="flex items-start gap-2 font-semibold">
        <CircleX className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>Yêu cầu hủy {rejection.quantity} phần đã bị từ chối.</span>
      </p>
      <p className="pl-6 text-xs leading-relaxed">
        Người từ chối: <strong>{rejection.rejectedByDisplayName}</strong> · {rejectionTime(rejection.rejectedAt)}
      </p>
      <p className="pl-6 text-xs leading-relaxed">
        Ghi chú quyết định: {rejection.decisionNote?.trim() || "Không có ghi chú."}
      </p>
      <p className="pl-6 text-xs leading-relaxed font-medium">Hãy báo lại khách rằng yêu cầu hủy không được duyệt.</p>
    </div>
  )
}

export type CancelLine = Pick<
  WaiterOrderLine,
  "lineNo" | "lineVersion" | "netQuantity" | "itemName" | "variantDisplayName" | "preparationStatus"
>

export interface CancelRequestDraft {
  line: CancelLine
  quantity: number
  reason: string
  acknowledgeWaste: boolean
}

interface CancelDialogProps {
  submitting: boolean
  /** Q35: hủy món đã làm xong phải chờ duyệt đối với người đang đăng nhập. */
  wasteNeedsApproval?: boolean
  errorMessage: string | null
  onCancel: () => void
  onSubmit: (draft: CancelRequestDraft) => void
}

export function CancelRequestDialog({ line, ...props }: CancelDialogProps & { line: CancelLine | null }) {
  if (!line || line.netQuantity <= 0) return null
  return <CancelForm key={`${line.lineNo}:${line.lineVersion}`} line={line} {...props} />
}

function CancelForm({
  line,
  submitting,
  wasteNeedsApproval = false,
  errorMessage,
  onCancel,
  onSubmit,
}: CancelDialogProps & { line: CancelLine }) {
  const [quantity, setQuantity] = useState(1)
  const [reason, setReason] = useState("")
  const [acknowledgeWaste, setAcknowledgeWaste] = useState(false)

  const needsWaste = line.preparationStatus === "READY" || line.preparationStatus === "COLLECTED"
  const asksApproval = needsWaste && wasteNeedsApproval
  const ready = reason.trim().length > 0 && (!needsWaste || acknowledgeWaste)

  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {asksApproval ? "Xin hủy món đã làm xong" : needsWaste ? "Hủy và ghi hao món đã làm" : "Hủy món"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {line.itemName} ({line.variantDisplayName}) · còn {line.netQuantity} phần.{" "}
            {asksApproval
              ? "Món đã làm xong nên phải có người duyệt. Trong lúc chờ, món vẫn tính tiền cho khách."
              : needsWaste
                ? "Món đã làm xong. Phần hủy sẽ được ghi hao."
                : "Xác nhận sẽ trừ ngay số phần hủy khỏi phiếu và tạm tính."}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="grid gap-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-medium">Số phần hủy</span>
            <QuantityStepper
              value={quantity}
              label={`hủy ${line.itemName}`}
              onChange={(next) => setQuantity(Math.min(next, line.netQuantity))}
            />
          </div>
          <div className="grid gap-1.5">
            <label className="text-sm font-medium" htmlFor="cancel-reason">
              Lý do (bắt buộc)
            </label>
            <Textarea
              id="cancel-reason"
              value={reason}
              maxLength={MAX_CANCEL_REASON_LENGTH}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Ví dụ: khách đổi ý, gọi trùng món"
              className="min-h-20"
            />
            <p className="text-xs text-muted-foreground">Không ghi tên hay số điện thoại khách vào đây.</p>
          </div>
          {needsWaste ? (
            <label className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={acknowledgeWaste}
                onChange={(event) => setAcknowledgeWaste(event.target.checked)}
                aria-label="Xác nhận ghi hao món đã làm xong"
              />
              <span>
                Tôi xác nhận món đã làm xong và phần này sẽ được ghi hao{asksApproval ? " khi được duyệt" : ""}.
              </span>
            </label>
          ) : null}
          {errorMessage ? (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage}
            </p>
          ) : null}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>Thôi</AlertDialogCancel>
          <AlertDialogAction
            disabled={!ready || submitting}
            onClick={(event) => {
              event.preventDefault()
              if (!ready || submitting) return
              onSubmit({ line, quantity, reason: reason.trim(), acknowledgeWaste })
            }}
          >
            {submitting ? "Đang gửi…" : asksApproval ? "Gửi yêu cầu" : "Xác nhận hủy"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Dải thông báo "món đã xong" của chính người đang đăng nhập, cho một Phiên. */
export function ReadyBanner({ count, onOpen }: { count: number; onOpen?: () => void }) {
  if (count === 0) return null
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/40 bg-primary/5 px-4 py-3 text-sm"
    >
      <BellRing className="size-4 text-primary-ink" aria-hidden />
      <span>
        <strong className="tnum">{count}</strong> phiếu món đã xong cho bàn này.
      </span>
      {onOpen ? (
        <Button type="button" variant="ghost" className="ml-auto min-h-11" onClick={onOpen}>
          Đã nhận
        </Button>
      ) : null}
    </div>
  )
}
