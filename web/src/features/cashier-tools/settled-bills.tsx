/** Đợt 3, Việc 2 — bill đã thu của một ca và huỷ bill đã thu. */
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { usePaymentFeatures } from "@/features/payment/use-payment-features"
import { fmtBusinessDate, fmtTime } from "@/lib/time"
import {
  fetchSettledBills,
  formatVnd,
  METHOD_TEXT,
  REFUND_TEXT,
  voidBill,
  voidBillGroup,
  fetchBillGroup,
  type RefundMethod,
  type SettledBill,
} from "@/services/payment"
import { GroupReceipt } from "./group-collect"
import { Choice, Loaded, Notice, Panel, reasonOk, SubmitButton, TextField } from "./parts"
import { RefundItemsDialog } from "./refund-items"
import { keptVnd, refundText } from "./refund-model"
import { useMoneyAction } from "./use-money-action"

/** Bill ghi nợ chưa có tiền để trả lại: chỉ xoá khoản nợ. */
export function refundOptions(method: SettledBill["method"]): { value: RefundMethod; label: string }[] {
  const allowed: RefundMethod[] =
    method === "CREDIT"
      ? ["DEBT_CANCEL"]
      : method === "CARD"
        ? ["CARD", "CASH", "BANK_TRANSFER"]
        : ["CASH", "BANK_TRANSFER"]
  return allowed.map((value) => ({ value, label: REFUND_TEXT[value] }))
}

export function SettledBills() {
  const [date, setDate] = useState<string | null>(null)
  const [target, setTarget] = useState<SettledBill | null>(null)
  const [refunding, setRefunding] = useState<number | null>(null)
  const mayVoid = usePaymentFeatures().voidPaid
  const query = useQuery({ queryKey: ["settled-bills", date], queryFn: () => fetchSettledBills(date ?? undefined) })
  const shownDate = date ?? query.data?.businessDate ?? ""

  return (
    <Panel
      title="Bill đã thu"
      description="Huỷ bill thì trả lại tiền cho khách. Món quay về danh sách chưa thu của lượt cũ, không gắn lại vào bàn. Hoàn món thì bill vẫn là đã thu, chỉ trả tiền món đó."
      actions={
        <TextField
          id="settled-date"
          label="Ngày của ca"
          type="date"
          value={shownDate}
          onChange={(value) => setDate(value || null)}
        />
      }
    >
      <Loaded query={query}>
        {(data) => (
          <>
            {data.items.length === 0 ? <Notice>Chưa có bill nào đã thu trong ca này.</Notice> : null}
            {data.items.length > 0 && !data.canVoid && data.businessDate < data.currentBusinessDate ? (
              <Notice>Bill của ca trước chỉ Chủ quán hoặc Admin có quyền sửa mới huỷ hoặc hoàn tiền được.</Notice>
            ) : null}
            {data.items.length > 0 ? (
              <div className="min-w-0 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Bill</TableHead>
                      <TableHead>Bàn / nhóm</TableHead>
                      <TableHead>Đã thu</TableHead>
                      <TableHead className="text-right">Số tiền</TableHead>
                      <TableHead className="text-right">
                        <span className="sr-only">Thao tác</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((bill) => (
                      <TableRow key={bill.billId}>
                        <TableCell className="font-mono text-sm font-medium">{bill.billCode}</TableCell>
                        <TableCell>{bill.tableLabel}</TableCell>
                        <TableCell>
                          {`${METHOD_TEXT[bill.method]}${bill.receivingAccount === "BACKUP" ? " (tài khoản dự phòng)" : ""}${bill.cardReference ? ` ${bill.cardReference}` : ""}`}
                          <span className="block text-xs text-muted-foreground">
                            {`${fmtTime(new Date(bill.paidAt))} · ${bill.paidBy}`}
                          </span>
                          {bill.refunds?.map((refund) => (
                            <span key={refund.id} className="block text-xs whitespace-normal">
                              {refundText(refund)}
                            </span>
                          ))}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          {formatVnd(bill.totalVnd)}
                          {bill.refundedVnd && !bill.void ? (
                            <span className="block text-xs font-normal text-muted-foreground">
                              {`Còn ${formatVnd(keptVnd(bill))}`}
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right">
                          {bill.void ? (
                            <span className="grid justify-items-end gap-0.5">
                              <Badge variant="outline">Đã huỷ</Badge>
                              <span className="text-xs whitespace-normal text-muted-foreground">
                                {`${REFUND_TEXT[bill.void.refundMethod]}, ${fmtTime(new Date(bill.void.voidedAt))} · ${bill.void.voidedBy}. ${bill.void.reason}`}
                              </span>
                            </span>
                          ) : (
                            <span className="flex flex-wrap justify-end gap-2">
                              {data.canRefund && keptVnd(bill) > 0 ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="h-11"
                                  onClick={() => setRefunding(bill.billId)}
                                >
                                  Hoàn món
                                </Button>
                              ) : null}
                              {/* Bill đã hoàn hết không còn gì để huỷ; trong lần thu chung thì các bill kia vẫn còn. */}
                              {data.canVoid && mayVoid && (bill.groupId || keptVnd(bill) > 0) ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="h-11"
                                  onClick={() => setTarget(bill)}
                                >
                                  {bill.groupId ? "Huỷ cả lần thu chung" : "Huỷ bill"}
                                </Button>
                              ) : null}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : null}
          </>
        )}
      </Loaded>
      {refunding === null ? null : (
        <RefundItemsDialog key={refunding} billIds={[refunding]} onClose={() => setRefunding(null)} />
      )}
      {target?.groupId ? (
        <VoidGroupDialog key={`group-${target.groupId}`} groupId={target.groupId} onClose={() => setTarget(null)} />
      ) : target ? (
        <VoidDialog key={target.billId} bill={target} date={shownDate} onClose={() => setTarget(null)} />
      ) : null}
    </Panel>
  )
}

/** Khách đã trả một lần cho cả nhóm, nên huỷ thì mọi bill của lần đó cùng quay về chưa thu. */
function VoidGroupDialog({ groupId, onClose }: { groupId: number; onClose: () => void }) {
  const query = useQuery({ queryKey: ["bill-group", groupId], queryFn: () => fetchBillGroup(groupId) })
  const action = useMoneyAction(voidBillGroup, (group) => {
    toast.success(`Đã huỷ ${group.bills.length} bill, hoàn ${formatVnd(group.totalVnd - (group.refundedVnd ?? 0))}.`)
    onClose()
  })
  return (
    <Dialog open onOpenChange={(open) => (open || action.busy ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Huỷ cả lần thu chung</DialogTitle>
          <DialogDescription>Mọi bill dưới đây cùng quay về chưa thu. Huỷ rồi không mở lại được.</DialogDescription>
        </DialogHeader>
        <Loaded query={query}>
          {(group) => (
            <>
              <GroupReceipt group={group} />
              <VoidForm
                method={group.method}
                amountVnd={group.totalVnd - (group.refundedVnd ?? 0)}
                busy={action.busy}
                error={action.error}
                onClose={onClose}
                onSubmit={(input) => action.submit({ groupId, ...input })}
              />
            </>
          )}
        </Loaded>
      </DialogContent>
    </Dialog>
  )
}

function VoidForm({
  method,
  amountVnd,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  method: SettledBill["method"]
  amountVnd: number
  busy: boolean
  error: string | null
  onClose: () => void
  onSubmit: (input: { refundMethod: RefundMethod; reason: string }) => void
}) {
  const options = refundOptions(method)
  const [refundMethod, setRefundMethod] = useState<RefundMethod | null>(options.length === 1 ? options[0].value : null)
  const [reason, setReason] = useState("")
  return (
    <>
      <Choice label="Cách hoàn tiền" options={options} value={refundMethod} onChange={setRefundMethod} />
      <TextField id="void-reason" label="Lý do huỷ" value={reason} onChange={setReason} />
      {error ? <Notice alert>{error}</Notice> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="h-11" disabled={busy} onClick={onClose}>
          Giữ bill
        </Button>
        <SubmitButton
          destructive
          busy={busy}
          disabled={refundMethod === null || !reasonOk(reason)}
          onClick={() => refundMethod && onSubmit({ refundMethod, reason: reason.trim() })}
        >
          {refundMethod === "DEBT_CANCEL" ? "Huỷ bill, xoá nợ" : `Huỷ bill, hoàn ${formatVnd(amountVnd)}`}
        </SubmitButton>
      </div>
    </>
  )
}

function VoidDialog({ bill, date, onClose }: { bill: SettledBill; date: string; onClose: () => void }) {
  const action = useMoneyAction(
    (input: { refundMethod: RefundMethod; reason: string }, key) => voidBill(bill.billId, input, key),
    (result) => {
      toast.success(
        `Đã huỷ bill ${result.billCode}. ${REFUND_TEXT[result.refundMethod]}: ${formatVnd(result.refundAmountVnd)}.`,
      )
      onClose()
    },
  )
  return (
    <Dialog open onOpenChange={(open) => (open || action.busy ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{`Huỷ bill ${bill.billCode}`}</DialogTitle>
          <DialogDescription>
            {`${bill.tableLabel} · ${fmtBusinessDate(date)} · đã thu ${formatVnd(bill.totalVnd)} bằng ${METHOD_TEXT[bill.method].toLowerCase()}${bill.refundedVnd ? `, đã hoàn món ${formatVnd(bill.refundedVnd)}` : ""}. Huỷ rồi không mở lại được.`}
          </DialogDescription>
        </DialogHeader>
        <VoidForm
          method={bill.method}
          amountVnd={keptVnd(bill)}
          busy={action.busy}
          error={action.error}
          onClose={onClose}
          onSubmit={action.submit}
        />
      </DialogContent>
    </Dialog>
  )
}
