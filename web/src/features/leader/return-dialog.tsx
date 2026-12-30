/**
 * Đợt 4 — hộp "Trả đồ" thay cho hộp "Hủy món" ở quán bật leader duyệt đơn.
 *
 * Leader giữ khu của bàn và quản lý chọn luôn món đang ra sao, có hiệu lực ngay. Người khác chỉ gửi yêu cầu.
 */
import { useState } from "react"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import type { CancelLine } from "@/features/waiter-menu/order-board"
import { MAX_CANCEL_REASON_LENGTH } from "@/features/waiter-menu/order-just-sent-sheet"
import { QuantityStepper } from "@/features/waiter-menu/quantity-stepper"
import type { ReturnAccess, ReturnKind } from "@/features/waiter-menu/waiter-order-api"
import { isApiError } from "@/services"
import { needsMismatchConfirm, returnDraftBlocker, returnKindsFor, type ReturnChoice } from "./return-kind"
import { ReturnKindPicker } from "./return-kind-picker"

export type ReturnLine = CancelLine & { unitCode?: string }

export interface ReturnDraft {
  line: ReturnLine
  quantity: number
  reason: string
  returnKind?: ReturnKind
  confirmMismatch?: boolean
}

interface ReturnFormProps {
  line: ReturnLine
  access: ReturnAccess
  submitting: boolean
  error: unknown
  onCancel: () => void
  onSubmit: (draft: ReturnDraft) => void
  /** Quản lý mở hộp hoàn tiền của các bill đã thu có món này. Vắng khi người này không hoàn tiền được. */
  onRefund?: (billIds: number[]) => void
}

export function ReturnDialog({ line, ...props }: Omit<ReturnFormProps, "line"> & { line: ReturnLine | null }) {
  if (!line || line.netQuantity <= 0) return null
  return (
    <AlertDialog open onOpenChange={(open) => !open && props.onCancel()}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>{props.access.canDecide ? "Trả đồ" : "Xin trả đồ"}</AlertDialogTitle>
          <AlertDialogDescription>
            {`${line.itemName} (${line.variantDisplayName}) · còn ${line.netQuantity} phần.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ReturnForm key={`${line.lineNo}:${line.lineVersion}`} line={line} {...props} />
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Thân hộp, tách ra để test render được không cần DOM. */
export function ReturnForm({ line, access, submitting, error, onCancel, onSubmit, onRefund }: ReturnFormProps) {
  const [quantity, setQuantity] = useState(1)
  const [reason, setReason] = useState("")
  const [choice, setChoice] = useState<ReturnChoice>({ confirmMismatch: false })
  const { canDecide } = access
  // Quầy có thể vừa nhận phiếu sau khi màn này tải: lỗi của máy chủ cũng mở ô xác nhận.
  const mismatch =
    needsMismatchConfirm(choice.returnKind, [line.preparationStatus]) ||
    (choice.returnKind === "NOT_MADE" && isApiError(error) && error.code === "RETURN_KIND_MISMATCH")
  const paidBillIds = isApiError(error) && error.code === "ORDER_LINE_BILLED" ? error.details.billIds : undefined
  const blocked = returnDraftBlocker({ ...choice, reason }, { canDecide, mismatch }) || submitting

  return (
    <>
      <div className="grid gap-3">
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium">Số phần trả</span>
          <QuantityStepper
            value={quantity}
            label={`trả ${line.itemName}`}
            onChange={(next) => setQuantity(Math.min(next, line.netQuantity))}
          />
        </div>
        {canDecide ? (
          <ReturnKindPicker
            kinds={returnKindsFor([line.unitCode], access.mayUseVenueFault)}
            choice={choice}
            mismatch={mismatch}
            onChange={setChoice}
          />
        ) : (
          <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm">
            Leader quyết món có bỏ khỏi bill không. Trong lúc chờ, món vẫn tính tiền cho khách.
          </p>
        )}
        <div className="grid gap-1.5">
          <label className="text-sm font-medium" htmlFor="return-reason">
            Lý do (bắt buộc)
          </label>
          <Textarea
            id="return-reason"
            value={reason}
            maxLength={MAX_CANCEL_REASON_LENGTH}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Ví dụ: khách đổi ý, gọi trùng món"
            className="min-h-20"
          />
          <p className="text-xs text-muted-foreground">Không ghi tên hay số điện thoại khách vào đây.</p>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {isApiError(error) ? error.message : "Không gửi được. Thử lại sau."}
          </p>
        ) : null}
        {onRefund && Array.isArray(paidBillIds) && paidBillIds.length > 0 ? (
          <Button type="button" className="h-11" onClick={() => onRefund(paidBillIds.map(Number))}>
            Mở hoàn tiền
          </Button>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          Thôi
        </Button>
        <Button
          type="button"
          className="h-11"
          disabled={blocked}
          onClick={() =>
            onSubmit({
              line,
              quantity,
              reason: reason.trim(),
              ...(canDecide ? { returnKind: choice.returnKind } : {}),
              ...(mismatch ? { confirmMismatch: true } : {}),
            })
          }
        >
          {submitting ? "Đang gửi…" : canDecide ? "Xác nhận" : "Gửi leader"}
        </Button>
      </div>
    </>
  )
}
