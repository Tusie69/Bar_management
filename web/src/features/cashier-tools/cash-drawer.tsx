/** Đợt 3, Việc 3 — tiền đầu ca, chi từ két, đếm két và nhận bàn giao. */
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { fmtTime } from "@/lib/time"
import {
  countCashShift,
  fetchCashDrawer,
  formatVnd,
  openCashShift,
  receiveCashShift,
  recordCashExpense,
  voidCashExpense,
  type CashDrawer as CashDrawerData,
  type CashExpense,
  type CashShift,
} from "@/services/payment"
import { useCan, useSession } from "@/state/session"
import {
  Choice,
  Loaded,
  MoneyField,
  MoneyLines,
  Notice,
  Panel,
  reasonOk,
  signed,
  SubmitButton,
  TextField,
} from "./parts"
import { useMoneyAction } from "./use-money-action"

const at = (iso: string) => fmtTime(new Date(iso))

export function CashDrawer() {
  // Nhiều máy cùng thu một két: đọc lại đều để số "phải có" theo kịp.
  const query = useQuery({ queryKey: ["cash-drawer"], queryFn: fetchCashDrawer, refetchInterval: 20_000 })
  const canManage = useCan("cash_drawer.manage")
  return (
    <Loaded query={query}>
      {(data) => (
        <>
          {data.outsideDrawer.count > 0 ? (
            <p role="status" className="rounded-xl border border-border bg-card p-4 text-sm">
              {`Ca này có ${data.outsideDrawer.count} khoản tiền mặt (${formatVnd(data.outsideDrawer.amountVnd)}) thu lúc chưa mở két. Số này không nằm trong tiền phải có của két nào.`}
            </p>
          ) : null}
          {data.awaitingReceipt.map((shift) => (
            <Handover key={shift.id} shift={shift} canManage={canManage} />
          ))}
          {data.current ? (
            <OpenDrawer shift={data.current} categories={data.categories} canManage={canManage} />
          ) : canManage ? (
            <OpenForm lastCountedVnd={data.lastCountedVnd} />
          ) : (
            <Panel title="Két chưa mở">
              <Notice>Thu ngân mở két khi bắt đầu ca.</Notice>
            </Panel>
          )}
        </>
      )}
    </Loaded>
  )
}

function OpenForm({ lastCountedVnd }: { lastCountedVnd: number | null }) {
  const [openingVnd, setOpeningVnd] = useState<number | null>(lastCountedVnd)
  const action = useMoneyAction(openCashShift, () => toast.success("Đã mở két."))
  return (
    <Panel
      title="Mở két đầu ca"
      description={
        lastCountedVnd === null
          ? "Đếm tiền đang có trong két rồi nhập vào."
          : `Lần trước đếm được ${formatVnd(lastCountedVnd)}. Đếm lại rồi sửa nếu khác.`
      }
    >
      <div className="grid max-w-md gap-3">
        <MoneyField id="drawer-opening" label="Tiền đầu ca" value={openingVnd} onChange={setOpeningVnd} />
        {action.error ? <Notice alert>{action.error}</Notice> : null}
        <SubmitButton
          busy={action.busy}
          disabled={openingVnd === null}
          onClick={() => openingVnd !== null && action.submit({ openingVnd })}
        >
          Mở két
        </SubmitButton>
      </div>
    </Panel>
  )
}

export function drawerLines(shift: CashShift) {
  return [
    { label: "Tiền đầu ca", amountVnd: shift.openingVnd },
    { label: "Tiền mặt thu của ca này", amountVnd: shift.cashInVnd - shift.cashInForEarlierVnd },
    ...(shift.cashInForEarlierVnd
      ? [{ label: "Tiền mặt thu cho bill ca trước", amountVnd: shift.cashInForEarlierVnd }]
      : []),
    ...(shift.debtRepaidVnd ? [{ label: "Khách trả nợ cũ bằng tiền mặt", amountVnd: shift.debtRepaidVnd }] : []),
    ...(shift.refundVnd ? [{ label: "Hoàn tiền mặt cho khách", amountVnd: -shift.refundVnd }] : []),
    ...(shift.overpaidReturnedVnd
      ? [{ label: "Trả lại phần khách chuyển thừa", amountVnd: -shift.overpaidReturnedVnd }]
      : []),
    ...(shift.expenseVnd ? [{ label: "Chi từ két", amountVnd: -shift.expenseVnd }] : []),
    { label: "Tiền phải có", amountVnd: shift.expectedVnd, strong: true },
  ]
}

function OpenDrawer({
  shift,
  categories,
  canManage,
}: {
  shift: CashShift
  categories: CashDrawerData["categories"]
  canManage: boolean
}) {
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Panel title="Két đang mở" description={`${shift.openedBy} mở lúc ${at(shift.openedAt)}`}>
        <MoneyLines rows={drawerLines(shift)} />
        {canManage ? <CountForm shift={shift} /> : null}
      </Panel>
      <Panel title="Chi từ két" description="Mỗi lần lấy tiền trong két ra chi thì ghi một dòng.">
        {canManage ? <ExpenseForm shiftId={shift.id} categories={categories} /> : null}
        {shift.expenses.length === 0 ? <Notice>Chưa có khoản chi nào.</Notice> : null}
        <ul className="grid gap-2">
          {shift.expenses.map((expense) => (
            <ExpenseRow key={expense.id} shiftId={shift.id} expense={expense} canManage={canManage} />
          ))}
        </ul>
      </Panel>
    </div>
  )
}

function CountForm({ shift }: { shift: CashShift }) {
  const [countedVnd, setCountedVnd] = useState<number | null>(null)
  const [reason, setReason] = useState("")
  const action = useMoneyAction(countCashShift, () => toast.success("Đã chốt số đếm. Chờ người nhận ca xác nhận."))
  const difference = countedVnd === null ? 0 : countedVnd - shift.expectedVnd
  return (
    <div className="grid gap-3 border-t border-border pt-4">
      <MoneyField id="drawer-counted" label="Tiền đếm được cuối ca" value={countedVnd} onChange={setCountedVnd} />
      {countedVnd !== null ? (
        <p role="status" className="text-sm font-medium">
          {difference === 0
            ? "Khớp với tiền phải có."
            : `${difference > 0 ? "Thừa" : "Thiếu"} ${formatVnd(Math.abs(difference))} so với tiền phải có.`}
        </p>
      ) : null}
      {difference !== 0 ? (
        <TextField id="drawer-reason" label="Lý do lệch" value={reason} onChange={setReason} />
      ) : null}
      {action.error ? <Notice alert>{action.error}</Notice> : null}
      <SubmitButton
        busy={action.busy}
        disabled={countedVnd === null || (difference !== 0 && !reasonOk(reason))}
        onClick={() =>
          countedVnd !== null &&
          action.submit({ shiftId: shift.id, countedVnd, ...(difference === 0 ? {} : { reason: reason.trim() }) })
        }
      >
        Chốt số đếm
      </SubmitButton>
    </div>
  )
}

function ExpenseForm({ shiftId, categories }: { shiftId: number; categories: CashDrawerData["categories"] }) {
  const [categoryCode, setCategoryCode] = useState<string | null>(null)
  const [amountVnd, setAmountVnd] = useState<number | null>(null)
  const [reason, setReason] = useState("")
  const action = useMoneyAction(recordCashExpense, () => {
    toast.success("Đã ghi khoản chi.")
    setCategoryCode(null)
    setAmountVnd(null)
    setReason("")
  })
  return (
    <div className="grid gap-3">
      <Choice
        label="Nhóm chi"
        options={categories.map(({ code, label }) => ({ value: code, label }))}
        value={categoryCode}
        onChange={setCategoryCode}
      />
      <MoneyField id="expense-amount" label="Số tiền chi" value={amountVnd} onChange={setAmountVnd} />
      <TextField id="expense-reason" label="Chi cho việc gì" value={reason} onChange={setReason} />
      {action.error ? <Notice alert>{action.error}</Notice> : null}
      <SubmitButton
        busy={action.busy}
        disabled={categoryCode === null || !amountVnd || !reasonOk(reason)}
        onClick={() =>
          categoryCode !== null &&
          amountVnd &&
          action.submit({ shiftId, categoryCode, amountVnd, reason: reason.trim() })
        }
      >
        Ghi khoản chi
      </SubmitButton>
    </div>
  )
}

function ExpenseRow({ shiftId, expense, canManage }: { shiftId: number; expense: CashExpense; canManage: boolean }) {
  const [reason, setReason] = useState<string | null>(null)
  const action = useMoneyAction(voidCashExpense, () => {
    toast.success("Đã bỏ khoản chi.")
    setReason(null)
  })
  return (
    <li className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className={expense.voided ? "text-muted-foreground line-through" : "font-medium"}>
          {`${expense.categoryLabel}: ${expense.reason}`}
        </span>
        <span className={`tabular-nums ${expense.voided ? "text-muted-foreground line-through" : "font-semibold"}`}>
          {formatVnd(expense.amountVnd)}
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {expense.voided
            ? `Đã bỏ: ${expense.voided.reason} (${expense.voided.by}, ${at(expense.voided.at)})`
            : `${expense.recordedBy}, ${at(expense.recordedAt)}`}
        </span>
        {canManage && !expense.voided && reason === null ? (
          <Button type="button" variant="outline" className="h-11" onClick={() => setReason("")}>
            Ghi nhầm
          </Button>
        ) : null}
      </div>
      {reason !== null ? (
        <div className="grid gap-2">
          <TextField id={`expense-void-${expense.id}`} label="Lý do bỏ khoản này" value={reason} onChange={setReason} />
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
              onClick={() => action.submit({ shiftId, expenseId: expense.id, reason: reason.trim() })}
            >
              Bỏ khoản chi
            </SubmitButton>
          </div>
        </div>
      ) : null}
    </li>
  )
}

function Handover({ shift, canManage }: { shift: CashShift; canManage: boolean }) {
  const userId = useSession((state) => state.user.id)
  const countedByMe = shift.countedByUserId === Number(userId)
  const action = useMoneyAction(receiveCashShift, () => toast.success("Đã nhận bàn giao két."))
  const difference = shift.differenceVnd ?? 0
  return (
    <Panel
      title="Chờ nhận bàn giao"
      description={`${shift.countedBy} đếm lúc ${shift.countedAt ? at(shift.countedAt) : "—"}`}
    >
      <MoneyLines
        rows={[
          { label: "Tiền phải có", amountVnd: shift.expectedVnd },
          { label: "Đếm được", amountVnd: shift.countedVnd ?? 0 },
          {
            label: difference === 0 ? "Khớp" : difference > 0 ? "Thừa" : "Thiếu",
            amountVnd: Math.abs(difference),
            strong: true,
          },
        ]}
      />
      {shift.differenceReason ? <p className="text-sm">{`Lý do lệch: ${shift.differenceReason}`}</p> : null}
      {countedByMe ? (
        <Notice>Bạn là người đếm két này. Người nhận ca bấm xác nhận bằng tài khoản của họ.</Notice>
      ) : canManage ? (
        <>
          {action.error ? <Notice alert>{action.error}</Notice> : null}
          <SubmitButton busy={action.busy} onClick={() => action.submit({ shiftId: shift.id })}>
            {`Đã nhận đủ ${signed(shift.countedVnd ?? 0)}`}
          </SubmitButton>
        </>
      ) : null}
    </Panel>
  )
}
