/** Đợt 4 — quản lý hoàn tiền từng món trên bill đã thu. Mở từ "Bill đã thu" và từ hộp "Trả đồ" của món đã thu tiền. */
import { useQueries, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { QuantityStepper } from "@/features/waiter-menu/quantity-stepper"
import {
  fetchRefundOptions,
  formatVnd,
  previewItemRefund,
  refundBillItems,
  type RefundItemInput,
  type RefundMethod,
  type RefundOptionItem,
  type RefundOptions,
} from "@/services/payment"
import { Choice, Loaded, MoneyLines, Notice, reasonOk, SubmitButton, TextField } from "./parts"
import {
  itemRefundMethodText,
  pickNeedsConfirm,
  REFUND_KIND_TEXT,
  refundItemsOf,
  refundKindsFor,
  type RefundPick,
} from "./refund-model"
import { moneyErrorText, useMoneyAction } from "./use-money-action"

const optionsQuery = (billId: number) => ({
  queryKey: ["refund-options", billId],
  queryFn: () => fetchRefundOptions(billId),
  // Người khác có thể vừa hoàn món này: mở hộp là đọc lại.
  staleTime: 0,
})

/** Món đã tách thì có thể nằm trên nhiều bill: `billIds` có hơn một số thì chọn bill trước. */
export function RefundItemsDialog({ billIds, onClose }: { billIds: readonly number[]; onClose: () => void }) {
  const [picked, setPicked] = useState(billIds.length === 1 ? billIds[0] : null)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Hoàn tiền từng món</DialogTitle>
          <DialogDescription>Bill vẫn là đã thu. Hoàn rồi không lấy lại được.</DialogDescription>
        </DialogHeader>
        {billIds.length > 1 ? <BillChoice billIds={billIds} value={picked} onChange={setPicked} /> : null}
        {picked === null ? null : <RefundOfBill key={picked} billId={picked} onBusy={setBusy} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

function BillChoice({
  billIds,
  value,
  onChange,
}: {
  billIds: readonly number[]
  value: number | null
  onChange: (billId: number) => void
}) {
  const bills = useQueries({ queries: billIds.map(optionsQuery) })
  return (
    <Choice
      label="Món này nằm trên nhiều bill. Hoàn ở bill nào?"
      options={billIds.map((billId, index) => {
        const bill = bills[index].data
        return {
          value: String(billId),
          label: bill ? `${bill.billCode} · ${formatVnd(bill.netTotalVnd)}` : `Bill thứ ${index + 1}`,
        }
      })}
      value={value === null ? null : String(value)}
      onChange={(next) => onChange(Number(next))}
    />
  )
}

function RefundOfBill({ billId, ...props }: { billId: number; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const query = useQuery(optionsQuery(billId))
  if (query.isError && query.data === undefined) return <Notice alert>{moneyErrorText(query.error)}</Notice>
  return <Loaded query={query}>{(options) => <RefundForm options={options} {...props} />}</Loaded>
}

export function RefundForm({
  options,
  onBusy,
  onClose,
}: {
  options: RefundOptions
  onBusy?: (busy: boolean) => void
  onClose: () => void
}) {
  const [picks, setPicks] = useState<Record<number, RefundPick>>({})
  const [method, setMethod] = useState<RefundMethod | null>(options.methods.length === 1 ? options.methods[0] : null)
  const [reason, setReason] = useState("")
  const items = refundItemsOf(options.items, picks)
  const preview = useQuery({
    queryKey: ["refund-preview", options.billId, items],
    queryFn: () => previewItemRefund(options.billId, items!),
    enabled: items !== null,
    staleTime: 0,
    retry: false,
  })
  const action = useMoneyAction(
    (
      input: { items: RefundItemInput[]; method: RefundMethod; reason: string; expectedAmountVnd: number },
      key: string,
    ) => refundBillItems(options.billId, input, key).finally(() => onBusy?.(false)),
    (refund) => {
      toast.success(`Đã hoàn ${formatVnd(refund.amountVnd)} trên bill ${refund.billCode}.`)
      onClose()
    },
  )
  if (!options.items.length) return <Notice>{`Bill ${options.billCode} không còn món nào để hoàn.`}</Notice>
  const amount = items && !preview.isError ? preview.data : undefined
  // Đang tính lại thì chưa cho bấm: số trên nút phải là số máy chủ sẽ trả.
  const ready = amount !== undefined && !preview.isFetching && method !== null && reasonOk(reason)
  const debt = method === "DEBT_CANCEL"

  return (
    <div className="grid gap-4">
      <Notice>
        {`Bill ${options.billCode}, khách đang trả ${formatVnd(options.netTotalVnd)}. Đã pha hoặc đã mở thì khách vẫn trả, không hoàn.`}
      </Notice>
      <ul className="grid gap-3" aria-label="Món còn hoàn được">
        {options.items.map((item) => (
          <RefundLine
            key={item.orderLineId}
            item={item}
            pick={picks[item.orderLineId] ?? { quantity: 0, confirmMismatch: false }}
            onChange={(pick) => setPicks((current) => ({ ...current, [item.orderLineId]: pick }))}
          />
        ))}
      </ul>
      <Choice
        label="Cách hoàn tiền"
        options={options.methods.map((value) => ({ value, label: itemRefundMethodText(value) }))}
        value={method}
        onChange={setMethod}
      />
      <TextField
        id="refund-reason"
        label="Lý do hoàn"
        value={reason}
        onChange={setReason}
        hint="Không ghi tên hay số điện thoại khách vào đây."
      />
      {amount ? (
        <MoneyLines
          rows={[
            { label: debt ? "Giảm nợ, gồm VAT" : "Hoàn cho khách, gồm VAT", amountVnd: amount.amountVnd, strong: true },
            { label: "Bill còn lại", amountVnd: amount.keptTotalVnd },
          ]}
        />
      ) : null}
      {items && preview.isError ? <Notice alert>{moneyErrorText(preview.error)}</Notice> : null}
      {action.error ? <Notice alert>{action.error}</Notice> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="h-11" disabled={action.busy} onClick={onClose}>
          Thôi
        </Button>
        <SubmitButton
          destructive
          busy={action.busy}
          disabled={!ready}
          onClick={() => {
            if (!items || !amount || !method) return
            onBusy?.(true)
            action.submit({ items, method, reason: reason.trim(), expectedAmountVnd: amount.amountVnd })
          }}
        >
          {`${debt ? "Giảm nợ" : "Hoàn tiền"}${amount ? ` ${formatVnd(amount.amountVnd)}` : ""}`}
        </SubmitButton>
      </div>
    </div>
  )
}

function RefundLine({
  item,
  pick,
  onChange,
}: {
  item: RefundOptionItem
  pick: RefundPick
  onChange: (pick: RefundPick) => void
}) {
  const quantity = Math.min(pick.quantity, item.quantity)
  return (
    <li className="grid gap-2 border-b border-border pb-3">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 text-sm">
          <span className="block font-medium">{`${item.itemName} (${item.variantDisplayName})`}</span>
          <span className="block text-xs text-muted-foreground">
            {`còn ${item.quantity} · ${formatVnd(item.unitPriceVnd)} · lần gọi ${item.orderRound}${item.note ? ` · ${item.note}` : ""}`}
          </span>
        </span>
        <QuantityStepper
          min={0}
          value={quantity}
          label={`hoàn ${item.itemName}`}
          onChange={(next) => onChange({ ...pick, quantity: Math.min(next, item.quantity) })}
        />
      </div>
      {quantity > 0 ? (
        <>
          <Choice
            label={`${item.itemName} đang ra sao?`}
            options={refundKindsFor(item.unitCode).map((value) => ({ value, label: REFUND_KIND_TEXT[value].label }))}
            value={pick.returnKind ?? null}
            onChange={(returnKind) => onChange({ ...pick, returnKind, confirmMismatch: false })}
          />
          {pick.returnKind ? <Notice>{REFUND_KIND_TEXT[pick.returnKind].effect}</Notice> : null}
          {pickNeedsConfirm(item, pick) ? (
            <label className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={pick.confirmMismatch}
                onChange={(event) => onChange({ ...pick, confirmMismatch: event.target.checked })}
              />
              <span>Quầy đã nhận làm món này. Tôi đã hỏi quầy, món chưa pha.</span>
            </label>
          ) : null}
        </>
      ) : null}
    </li>
  )
}
