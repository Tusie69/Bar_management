/** Đợt 3, Việc 6 — ghi nhận khách đã quẹt thẻ trên máy của ngân hàng. Không nhập và không lưu số thẻ. */
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { formatVnd, payByCard, type PayBill } from "@/services/payment"
import { Notice, SubmitButton, TextField } from "./parts"
import { useMoneyAction } from "./use-money-action"

/** Điều còn sai ở mã giao dịch; `null` khi dùng được. Cùng luật với máy chủ. */
export function cardReferenceIssue(value: string): string | null {
  const reference = value.trim()
  if (/\d(?:[ ./-]*\d){12,18}/.test(reference)) return "Đây có vẻ là số thẻ. Chỉ nhập mã giao dịch in trên phiếu."
  if (!/^[A-Za-z0-9][A-Za-z0-9 ./-]{3,39}$/.test(reference))
    return "Nhập mã giao dịch trên phiếu, từ 4 đến 40 chữ và số."
  return null
}

export function CardReferenceField({
  id,
  value,
  onChange,
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <TextField
      id={id}
      label="Mã giao dịch trên phiếu quẹt thẻ"
      value={value}
      onChange={onChange}
      maxLength={40}
      hint={(value.trim() && cardReferenceIssue(value)) || "Không nhập số thẻ của khách."}
    />
  )
}

export function CardDialog({
  bill,
  keepSeated,
  onClose,
  onDone,
}: {
  bill: PayBill & { billId: number }
  /** Bill tách: khách còn ngồi hay trả bàn. */
  keepSeated?: boolean
  onClose: () => void
  onDone: (text: string) => void
}) {
  const [reference, setReference] = useState("")
  const action = useMoneyAction(payByCard, () => onDone(`Đã thu ${formatVnd(bill.dueVnd)} bằng thẻ.`))
  return (
    <Dialog open onOpenChange={(open) => (open || action.busy ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{`Quẹt thẻ ${formatVnd(bill.dueVnd)}`}</DialogTitle>
          <DialogDescription>
            {`Bill ${bill.billCode}. Quẹt trên máy của ngân hàng trước, máy báo thành công rồi mới ghi ở đây.`}
          </DialogDescription>
        </DialogHeader>
        <CardReferenceField id="card-reference" value={reference} onChange={setReference} />
        {action.error ? <Notice alert>{action.error}</Notice> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" className="h-11" disabled={action.busy} onClick={onClose}>
            Quay lại
          </Button>
          <SubmitButton
            busy={action.busy}
            disabled={cardReferenceIssue(reference) !== null}
            onClick={() =>
              action.submit({
                billId: bill.billId,
                cardReference: reference.trim(),
                ...(keepSeated === undefined ? {} : { keepSeated }),
              })
            }
          >
            Đã thu bằng thẻ
          </SubmitButton>
        </div>
      </DialogContent>
    </Dialog>
  )
}
