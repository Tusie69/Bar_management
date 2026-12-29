/** Đợt 3, Việc 4 — ghi nợ một bill: ai đứng ra, khách là ai, còn định mức không. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  fetchDebtBook,
  formatVnd,
  payByCredit,
  requestDebtApproval,
  type DebtBook,
  type PayBill,
} from "@/services/payment"
import { Loaded, Notice, reasonOk, SelectField, SubmitButton, TextField } from "./parts"
import { moneyErrorText, useMoneyAction } from "./use-money-action"

export const debtBookKey = ["debt-book"] as const

const PHONE = /^0\d{9}$/
const digits = (value: string) => value.replace(/[\s.()-]/g, "")

/** Khoản này vượt định mức của người đứng ra bao nhiêu; 0 khi còn trong định mức. */
export function overLimitVnd(staff: { limitVnd: number | null; outstandingVnd: number }, amountVnd: number): number {
  return Math.max(0, staff.outstandingVnd + amountVnd - (staff.limitVnd ?? 0))
}

export function CreditDialog({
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
  // Chờ duyệt thì đọc lại đều để biết Chủ quán đã trả lời.
  const book = useQuery({ queryKey: debtBookKey, queryFn: fetchDebtBook, refetchInterval: 10_000 })
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{`Ghi nợ ${formatVnd(bill.dueVnd)}`}</DialogTitle>
          <DialogDescription>
            {`Bill ${bill.billCode}. Phải có một nhân viên đứng ra. ${keepSeated ? "Bill đóng, khách vẫn ngồi." : "Bill đóng và bàn được trả như bill đã thu."}`}
          </DialogDescription>
        </DialogHeader>
        <Loaded query={book}>
          {(data) => <CreditForm bill={bill} keepSeated={keepSeated} book={data} onClose={onClose} onDone={onDone} />}
        </Loaded>
      </DialogContent>
    </Dialog>
  )
}

function CreditForm({
  bill,
  keepSeated,
  book,
  onClose,
  onDone,
}: {
  bill: PayBill & { billId: number }
  keepSeated: boolean | undefined
  book: DebtBook
  onClose: () => void
  onDone: (text: string) => void
}) {
  const queryClient = useQueryClient()
  const [referrerId, setReferrerId] = useState("")
  const [customerName, setCustomerName] = useState("")
  const [phone, setPhone] = useState("")
  const [reason, setReason] = useState("")
  const options = book.staff.filter((staff) => staff.isActive && staff.limitVnd !== null)
  const staff = options.find((item) => String(item.referrerId) === referrerId)
  const over = staff ? overLimitVnd(staff, bill.dueVnd) : 0
  const request = book.requests.find((item) => item.billId === bill.billId && item.referrerId === staff?.referrerId)
  const approved = request?.status === "APPROVED"
  const needsReason = over > 0 && !approved && !request

  const pay = useMoneyAction(payByCredit, () => onDone(`Đã ghi nợ bill ${bill.billCode}, ${staff?.label} đứng ra.`))
  const ask = useMutation({
    mutationFn: requestDebtApproval,
    onSuccess: () => toast.success("Đã gửi yêu cầu duyệt."),
    onSettled: () => queryClient.invalidateQueries({ queryKey: debtBookKey }),
  })

  if (options.length === 0) {
    return <Notice>Chưa nhân viên nào có định mức nợ. Chủ quán hoặc Admin khai ở Sổ thu ngân, mục Công nợ.</Notice>
  }
  const canSubmit =
    staff !== undefined &&
    customerName.trim() !== "" &&
    PHONE.test(digits(phone)) &&
    (over === 0 || approved || (book.canApprove && reasonOk(reason)))

  return (
    <div className="grid gap-3">
      <SelectField
        id="credit-staff"
        label="Nhân viên đứng ra"
        value={referrerId}
        onChange={setReferrerId}
        options={options.map((item) => ({
          value: String(item.referrerId),
          label: `${item.label} (đang nợ ${formatVnd(item.outstandingVnd)} / ${formatVnd(item.limitVnd ?? 0)})`,
        }))}
      />
      <TextField id="credit-name" label="Tên khách" value={customerName} onChange={setCustomerName} maxLength={120} />
      <TextField
        id="credit-phone"
        label="Số điện thoại khách"
        value={phone}
        onChange={setPhone}
        inputMode="tel"
        maxLength={14}
      />
      {over > 0 ? (
        <p role="status" className="text-sm font-medium text-destructive">
          {`Vượt định mức ${formatVnd(over)}. ${
            approved
              ? "Đã được duyệt cho bill này."
              : request
                ? "Đang chờ Chủ quán hoặc Admin duyệt."
                : book.canApprove
                  ? "Ghi lý do để duyệt."
                  : "Chủ quán hoặc Admin phải duyệt."
          }`}
        </p>
      ) : null}
      {needsReason ? (
        <TextField id="credit-reason" label="Lý do vượt định mức" value={reason} onChange={setReason} />
      ) : null}
      {pay.error || ask.error ? <Notice alert>{pay.error ?? moneyErrorText(ask.error)}</Notice> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="h-11" disabled={pay.busy} onClick={onClose}>
          Quay lại
        </Button>
        {needsReason && !book.canApprove ? (
          <SubmitButton
            busy={ask.isPending}
            disabled={!staff || !reasonOk(reason)}
            onClick={() =>
              staff && ask.mutate({ billId: bill.billId, referrerId: staff.referrerId, reason: reason.trim() })
            }
          >
            Xin duyệt
          </SubmitButton>
        ) : (
          <SubmitButton
            busy={pay.busy}
            disabled={!canSubmit}
            onClick={() =>
              staff &&
              pay.submit({
                billId: bill.billId,
                referrerId: staff.referrerId,
                customerName: customerName.trim(),
                phoneNumber: digits(phone),
                ...(needsReason ? { overLimitReason: reason.trim() } : {}),
                ...(keepSeated === undefined ? {} : { keepSeated }),
              })
            }
          >
            Ghi nợ
          </SubmitButton>
        )}
      </div>
    </div>
  )
}
