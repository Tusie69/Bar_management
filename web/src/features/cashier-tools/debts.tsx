/** Đợt 3, Việc 4 — công nợ: khách nợ, trả từng phần, định mức nhân viên, duyệt vượt, khoản chưa thu không ai đứng ra. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { fmtBusinessDate, fmtTime } from "@/lib/time"
import {
  decideDebtRequest,
  fetchDebtBook,
  formatVnd,
  METHOD_TEXT,
  repayDebt,
  revealDebtPhone,
  setDebtLimit,
  setUnpaidNote,
  voidDebtPayment,
  type Debt,
  type DebtBook,
  type DebtPayment,
  type DebtRequest,
  type DebtStaff,
} from "@/services/payment"
import { refreshAll } from "@/services/live-refresh"
import { fetchOutstandingBills } from "@/services/payment/bills-http-client"
import { useCan } from "@/state/session"
import { usePaymentFeatures } from "@/features/payment/use-payment-features"
import { CardReferenceField, cardReferenceIssue } from "./card-dialog"
import { debtBookKey } from "./credit-dialog"
import { Choice, Loaded, MoneyField, Notice, Panel, reasonOk, SubmitButton, TextField } from "./parts"
import { moneyErrorText, useMoneyAction } from "./use-money-action"

const outstandingKey = ["payment-outstanding-notes"] as const

/** Lệnh ghi không phải tiền (định mức, duyệt, ghi chú): chỉ cần báo kết quả và tải lại. */
function useSave<Input>(run: (input: Input) => Promise<void>, done: string, onDone?: () => void) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      toast.success(done)
      onDone?.()
    },
    onSettled: () => refreshAll(queryClient),
  })
}

export interface CustomerDebts {
  key: string
  name: string
  phoneLast3: string
  remainingVnd: number
  debts: Debt[]
}

/** Gom khoản nợ theo khách (cùng số điện thoại), khách còn nợ nhiều nhất trước. */
export function groupByCustomer(debts: readonly Debt[]): CustomerDebts[] {
  const groups = new Map<string, CustomerDebts>()
  for (const debt of debts) {
    const group = groups.get(debt.customerKey) ?? {
      key: debt.customerKey,
      name: debt.customerName,
      phoneLast3: debt.phoneLast3,
      remainingVnd: 0,
      debts: [],
    }
    group.remainingVnd += debt.remainingVnd
    group.debts.push(debt)
    groups.set(debt.customerKey, group)
  }
  return [...groups.values()].sort((a, b) => b.remainingVnd - a.remainingVnd)
}

export function Debts() {
  const query = useQuery({ queryKey: debtBookKey, queryFn: fetchDebtBook, refetchInterval: 20_000 })
  const canCollect = useCan("payment.collect")
  return (
    <Loaded query={query}>
      {(book) => (
        <>
          {book.requests.length > 0 ? <Requests book={book} /> : null}
          <CustomerList book={book} canCollect={canCollect} />
          <StaffList staff={book.staff} />
          {canCollect ? <UnpaidNotes /> : null}
        </>
      )}
    </Loaded>
  )
}

function Requests({ book }: { book: DebtBook }) {
  return (
    <Panel title="Xin vượt định mức">
      <ul className="grid gap-2">
        {book.requests.map((request) => (
          <RequestRow key={request.id} request={request} canApprove={book.canApprove} />
        ))}
      </ul>
    </Panel>
  )
}

function RequestRow({ request, canApprove }: { request: DebtRequest; canApprove: boolean }) {
  const [reason, setReason] = useState("")
  const decide = useSave(decideDebtRequest, "Đã trả lời yêu cầu.")
  const send = (approve: boolean) => decide.mutate({ requestId: request.id, approve, reason: reason.trim() })
  return (
    <li className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <span className="font-medium">
        {`${request.referrerLabel} · bill ${request.billCode} · ${formatVnd(request.amountVnd)}`}
      </span>
      <span className="text-muted-foreground">{`${request.requestedBy}: ${request.reason}`}</span>
      {request.status === "APPROVED" ? (
        <Notice>Đã duyệt, chờ Thu ngân ghi nợ.</Notice>
      ) : canApprove ? (
        <>
          <TextField id={`debt-decide-${request.id}`} label="Lý do" value={reason} onChange={setReason} />
          {decide.error ? <Notice alert>{moneyErrorText(decide.error)}</Notice> : null}
          <div className="flex flex-wrap gap-2">
            <SubmitButton busy={decide.isPending} disabled={!reasonOk(reason)} onClick={() => send(true)}>
              Duyệt
            </SubmitButton>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              disabled={decide.isPending || !reasonOk(reason)}
              onClick={() => send(false)}
            >
              Từ chối
            </Button>
          </div>
        </>
      ) : (
        <Notice>Chờ Chủ quán hoặc Admin duyệt.</Notice>
      )}
    </li>
  )
}

function CustomerList({ book, canCollect }: { book: DebtBook; canCollect: boolean }) {
  const [showClosed, setShowClosed] = useState(false)
  const [target, setTarget] = useState<Debt | null>(null)
  const customers = groupByCustomer(book.debts.filter((debt) => showClosed || debt.status === "OPEN"))
  const total = customers.reduce((sum, customer) => sum + customer.remainingVnd, 0)
  return (
    <Panel
      title="Khách nợ"
      description={`Còn phải thu ${formatVnd(total)}. Tiền khách trả vào két của ca đang thu, không cộng doanh thu lần nữa.`}
      actions={
        <Button
          type="button"
          variant="outline"
          className="h-11"
          aria-pressed={showClosed}
          onClick={() => setShowClosed((value) => !value)}
        >
          {showClosed ? "Chỉ khoản còn nợ" : "Xem cả khoản đã xong"}
        </Button>
      }
    >
      {customers.length === 0 ? <Notice>Không có khoản nợ nào.</Notice> : null}
      <ul className="grid gap-3">
        {customers.map((customer) => (
          <li key={customer.key} className="grid gap-3 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold">
                {customer.name} <DebtPhone debtId={customer.debts[0].id} last3={customer.phoneLast3} />
              </span>
              <span className="font-semibold tabular-nums">{formatVnd(customer.remainingVnd)}</span>
            </div>
            {customer.debts.map((debt) => (
              <DebtRow key={debt.id} debt={debt} canCollect={canCollect} onRepay={() => setTarget(debt)} />
            ))}
          </li>
        ))}
      </ul>
      {target ? <RepayDialog key={target.id} debt={target} onClose={() => setTarget(null)} /> : null}
    </Panel>
  )
}

function DebtPhone({ debtId, last3 }: { debtId: number; last3: string }) {
  const canReveal = useCan("customer.phone.reveal")
  const [phone, setPhone] = useState<string | null>(null)
  const reveal = useMutation({
    mutationFn: () => revealDebtPhone(debtId),
    onSuccess: setPhone,
    onError: (error) => toast.error(moneyErrorText(error)),
  })
  return (
    <span className="text-sm font-normal text-muted-foreground tabular-nums">
      {phone ?? `••• ${last3}`}
      {canReveal && phone === null ? (
        <Button type="button" variant="ghost" size="sm" disabled={reveal.isPending} onClick={() => reveal.mutate()}>
          Xem số
        </Button>
      ) : null}
    </span>
  )
}

const DEBT_STATUS: Record<Debt["status"], string> = { OPEN: "Còn nợ", PAID: "Đã trả đủ", CANCELLED: "Đã huỷ bill" }

function DebtRow({ debt, canCollect, onRepay }: { debt: Debt; canCollect: boolean; onRepay: () => void }) {
  return (
    <div className="grid gap-2 border-t border-border pt-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <span className="font-mono font-medium">{debt.billCode}</span>
          {` · ${fmtBusinessDate(debt.businessDate)} · ${debt.referrerLabel} đứng ra · nợ ${formatVnd(debt.amountVnd)}`}
          {debt.overLimitVnd ? (
            <span className="block text-xs text-muted-foreground">
              {`Vượt định mức ${formatVnd(debt.overLimitVnd)}, ${debt.approvedBy} duyệt: ${debt.approvalReason}`}
            </span>
          ) : null}
        </span>
        {debt.status === "OPEN" ? (
          <span className="flex items-center gap-2">
            <span className="font-semibold tabular-nums">{`Còn ${formatVnd(debt.remainingVnd)}`}</span>
            {canCollect ? (
              <Button type="button" className="h-11" onClick={onRepay}>
                Thu nợ
              </Button>
            ) : null}
          </span>
        ) : (
          <Badge variant="outline">{DEBT_STATUS[debt.status]}</Badge>
        )}
      </div>
      {debt.payments.map((payment) => (
        <RepaymentRow key={payment.id} debtId={debt.id} payment={payment} canCollect={canCollect} />
      ))}
    </div>
  )
}

function RepaymentRow({ debtId, payment, canCollect }: { debtId: number; payment: DebtPayment; canCollect: boolean }) {
  const [reason, setReason] = useState<string | null>(null)
  const action = useMoneyAction(voidDebtPayment, () => {
    toast.success("Đã bỏ lần trả nợ.")
    setReason(null)
  })
  return (
    <div className="grid gap-2 pl-3 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={payment.voided ? "line-through" : undefined}>
          {`Trả ${formatVnd(payment.amountVnd)} bằng ${METHOD_TEXT[payment.method].toLowerCase()}${payment.cardReference ? ` ${payment.cardReference}` : ""}, ${fmtBusinessDate(payment.businessDate)} ${fmtTime(new Date(payment.collectedAt))}, ${payment.collectedBy} thu`}
        </span>
        {payment.voided ? <span>{`Đã bỏ: ${payment.voided.reason} (${payment.voided.by})`}</span> : null}
        {canCollect && !payment.voided && reason === null ? (
          <Button type="button" variant="outline" className="h-11" onClick={() => setReason("")}>
            Ghi nhầm
          </Button>
        ) : null}
      </div>
      {reason !== null ? (
        <div className="grid gap-2">
          <TextField id={`repay-void-${payment.id}`} label="Lý do bỏ lần trả này" value={reason} onChange={setReason} />
          {action.error ? <Notice alert>{action.error}</Notice> : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-11"
              disabled={action.busy}
              onClick={() => setReason(null)}
            >
              Giữ lại
            </Button>
            <SubmitButton
              destructive
              busy={action.busy}
              disabled={!reasonOk(reason)}
              onClick={() => action.submit({ debtId, paymentId: payment.id, reason: reason.trim() })}
            >
              Bỏ lần trả
            </SubmitButton>
          </div>
        </div>
      ) : null}
    </div>
  )
}

const REPAY_METHODS = ["CASH", "BANK_TRANSFER", "CARD"] as const

function RepayDialog({ debt, onClose }: { debt: Debt; onClose: () => void }) {
  const [amountVnd, setAmountVnd] = useState<number | null>(debt.remainingVnd)
  const [method, setMethod] = useState<(typeof REPAY_METHODS)[number]>("CASH")
  const [cardReference, setCardReference] = useState("")
  const features = usePaymentFeatures()
  const [observed, setObserved] = useState(false)
  const action = useMoneyAction(repayDebt, (result) => {
    toast.success(result.status === "PAID" ? "Đã trả đủ." : `Đã thu. Còn nợ ${formatVnd(result.remainingVnd)}.`)
    onClose()
  })
  const tooMuch = amountVnd !== null && amountVnd > debt.remainingVnd
  return (
    <Dialog open onOpenChange={(open) => (open || action.busy ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{`Thu nợ ${debt.customerName}`}</DialogTitle>
          <DialogDescription>{`Bill ${debt.billCode}, còn nợ ${formatVnd(debt.remainingVnd)}.`}</DialogDescription>
        </DialogHeader>
        <MoneyField
          id="repay-amount"
          label="Số tiền khách trả"
          value={amountVnd}
          onChange={setAmountVnd}
          hint={tooMuch ? "Nhiều hơn số còn nợ." : "Trả một phần cũng được."}
        />
        <Choice
          label="Khách trả bằng"
          options={REPAY_METHODS.filter((value) => value !== "CARD" || features.card).map((value) => ({
            value,
            label: METHOD_TEXT[value],
          }))}
          value={method}
          onChange={setMethod}
        />
        {method === "BANK_TRANSFER" ? (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={observed} onChange={(event) => setObserved(event.target.checked)} />
            Tôi đã thấy tiền về tài khoản quán.
          </label>
        ) : null}
        {method === "CARD" ? (
          <CardReferenceField id="repay-card" value={cardReference} onChange={setCardReference} />
        ) : null}
        {action.error ? <Notice alert>{action.error}</Notice> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" className="h-11" disabled={action.busy} onClick={onClose}>
            Quay lại
          </Button>
          <SubmitButton
            busy={action.busy}
            disabled={
              !amountVnd ||
              tooMuch ||
              (method === "BANK_TRANSFER" && !observed) ||
              (method === "CARD" && cardReferenceIssue(cardReference) !== null)
            }
            onClick={() =>
              amountVnd &&
              action.submit({
                debtId: debt.id,
                method,
                amountVnd,
                ...(method === "BANK_TRANSFER" ? { observedTransfer: observed } : {}),
                ...(method === "CARD" ? { cardReference: cardReference.trim() } : {}),
              })
            }
          >
            Ghi nhận trả nợ
          </SubmitButton>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function StaffList({ staff }: { staff: readonly DebtStaff[] }) {
  const canEdit = useCan("debt.limit.manage")
  return (
    <Panel
      title="Nhân viên đứng ra"
      description="Chưa khai định mức thì chưa đứng ra được. Hệ thống chỉ hiện ai vượt, không tự trừ lương."
    >
      {staff.length === 0 ? <Notice>Quán chưa có danh sách nhân viên. Lễ tân thêm ở phần nguồn đặt bàn.</Notice> : null}
      <ul className="grid gap-2">
        {staff.map((person) => (
          <StaffRow key={person.referrerId} person={person} canEdit={canEdit} />
        ))}
      </ul>
    </Panel>
  )
}

function StaffRow({ person, canEdit }: { person: DebtStaff; canEdit: boolean }) {
  const [editing, setEditing] = useState(false)
  const [limitVnd, setLimitVnd] = useState<number | null>(person.limitVnd)
  const save = useSave(setDebtLimit, "Đã lưu định mức.", () => setEditing(false))
  return (
    <li className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          {person.label}
          {person.isActive ? "" : " (đã nghỉ)"}
        </span>
        <span className="flex flex-wrap items-center gap-2 tabular-nums">
          {person.overLimit ? <Badge variant="destructive">Vượt định mức</Badge> : null}
          {`Đang nợ ${formatVnd(person.outstandingVnd)} / ${person.limitVnd === null ? "chưa khai" : formatVnd(person.limitVnd)}`}
          {canEdit && !editing ? (
            <Button type="button" variant="outline" className="h-11" onClick={() => setEditing(true)}>
              Sửa định mức
            </Button>
          ) : null}
        </span>
      </div>
      {editing ? (
        <div className="grid max-w-sm gap-2">
          <MoneyField
            id={`debt-limit-${person.referrerId}`}
            label="Định mức"
            value={limitVnd}
            onChange={setLimitVnd}
            hint="Để trống là không cho đứng ra nữa."
          />
          {save.error ? <Notice alert>{moneyErrorText(save.error)}</Notice> : null}
          <div className="flex flex-wrap gap-2">
            <SubmitButton
              busy={save.isPending}
              onClick={() => save.mutate({ referrerId: person.referrerId, limitVnd })}
            >
              Lưu
            </SubmitButton>
            <Button type="button" variant="outline" className="h-11" onClick={() => setEditing(false)}>
              Thôi
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  )
}

function UnpaidNotes() {
  const query = useQuery({ queryKey: outstandingKey, queryFn: fetchOutstandingBills })
  return (
    <Panel
      title="Chưa thu, chưa ai đứng ra"
      description="Khách bỏ đi mà không có nhân viên đứng ra thì khoản nằm ở đây. Ghi chú để ca sau biết chuyện."
    >
      <Loaded query={query}>
        {(list) =>
          list.items.length === 0 ? (
            <Notice>Không có khoản nào.</Notice>
          ) : (
            <ul className="grid gap-2">
              {list.items.map((item) => (
                <UnpaidRow key={item.visitId} item={item} />
              ))}
            </ul>
          )
        }
      </Loaded>
    </Panel>
  )
}

function UnpaidRow({ item }: { item: Awaited<ReturnType<typeof fetchOutstandingBills>>["items"][number] }) {
  const [note, setNote] = useState<string | null>(null)
  const save = useSave(setUnpaidNote, "Đã lưu ghi chú.", () => setNote(null))
  return (
    <li className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <span className="font-medium">{item.label ?? item.code}</span>
          {` · ${item.sessionCode} · ca ${fmtBusinessDate(item.businessDate)}`}
          {item.note ? <span className="block text-muted-foreground">{item.note}</span> : null}
        </span>
        <span className="flex items-center gap-2">
          <span className="font-semibold tabular-nums">{formatVnd(item.dueTotalVnd)}</span>
          {note === null ? (
            <Button type="button" variant="outline" className="h-11" onClick={() => setNote(item.note ?? "")}>
              {item.note ? "Sửa ghi chú" : "Ghi chú"}
            </Button>
          ) : null}
        </span>
      </div>
      {note !== null ? (
        <div className="grid gap-2">
          <TextField id={`unpaid-note-${item.visitId}`} label="Ghi chú" value={note} onChange={setNote} />
          {save.error ? <Notice alert>{moneyErrorText(save.error)}</Notice> : null}
          <div className="flex flex-wrap gap-2">
            <SubmitButton
              busy={save.isPending}
              disabled={note.trim() !== "" && !reasonOk(note)}
              onClick={() => save.mutate({ visitId: item.visitId, note: note.trim() || null })}
            >
              Lưu
            </SubmitButton>
            <Button type="button" variant="outline" className="h-11" onClick={() => setNote(null)}>
              Thôi
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  )
}
