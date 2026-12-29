/** Thu nhanh một màn: tổng tiền, cách trả, tiền thối và nút giữ nằm chung một chỗ. Chạy sau công tắc `quickCollect`. */
import { useQuery } from "@tanstack/react-query"
import { AlertTriangle, ChevronDown, ChevronLeft, CreditCard, Info, NotebookPen } from "lucide-react"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { billRequestLine } from "@/features/cashier/bill-request-alert"
import { CardDialog } from "@/features/cashier-tools/card-dialog"
import { CreditDialog } from "@/features/cashier-tools/credit-dialog"
import { useNow } from "@/hooks/use-data"
import { newIdempotencyKey } from "@/services"
import {
  formatVnd,
  isCollectionLocked,
  transferNoteOf,
  type PayBill,
  type PayLine,
  type PaymentApi,
  type PaymentFeatures,
  type Receipt,
} from "@/services/payment"
import { PaymentErrorBanner, type PaymentErrorState } from "../payment/pay-actions"
import { MergedTableNote } from "../payment/merge-bill"
import { RecalculateBanner } from "../payment/recalculate-banner"
import { BillSeating } from "../payment/seated-choice"
import { keepSeatedFor, openMergeOf, recalculatedText, seatingOf } from "../payment/split-merge-model"
import { BillTools } from "../payment/bill-tools"
import { createCollector, type CollectInput } from "./collector"
import { MoneyPanel } from "./money-panel"
import {
  collectedMessage,
  collectTarget,
  hasNextBill,
  needsPreview,
  placeName,
  targetDueVnd,
  targetLock,
  type QuickMethod,
} from "./quick-collect-model"

const RECEIPT_TOAST_MS = 10_000

function Lines({ lines }: { lines: readonly PayLine[] }) {
  return (
    <ul className="qc-lines" aria-label="Món trong bill">
      {lines
        .filter((line) => line.state !== "CANCELLED")
        .map((line, index) => (
          <li key={index}>
            <span className="tnum">{`${line.qty}×`}</span>
            <span>
              {`${line.name} (${line.unit})`}
              {line.note ? <small>{line.note}</small> : null}
            </span>
            <b className="tnum">{formatVnd(line.lineTotalVnd)}</b>
          </li>
        ))}
    </ul>
  )
}

export function QuickCollectScreen({
  visitId,
  api,
  features,
  offline,
  onRefresh,
  onBusy,
  onExit,
  onPreview,
  onReceipt,
  billCode,
  onSelectBill,
  onTool,
}: {
  visitId: string
  api: PaymentApi
  features: PaymentFeatures
  offline: boolean
  onRefresh: () => Promise<void>
  onBusy: (busy: boolean) => void
  /** Về sơ đồ hoặc danh sách. */
  onExit: () => void
  /** Xem tờ tạm tính, hoặc tờ hóa đơn đã xuất. */
  onPreview: (billCode: string | null) => void
  onReceipt: (receipt: Receipt) => void
  /** Tờ đang mở khi bàn có nhiều tờ chưa thu. */
  billCode: string | null
  /** `null`: để màn tự chọn tờ kế tiếp. */
  onSelectBill: (billCode: string | null) => void
  onTool: (tool: "split" | "merge" | "merged") => void
}) {
  const now = useNow(30_000)
  const session = useQuery({
    queryKey: ["payment-session-bills", visitId],
    queryFn: () => api.getSessionBills(visitId),
  })
  const preview = useQuery({
    queryKey: ["payment-preview", visitId],
    queryFn: () => api.previewBill(visitId),
    enabled: needsPreview(session.data),
  })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<PaymentErrorState | null>(null)
  const [method, setMethod] = useState<QuickMethod>("CASH")
  const [linesOpen, setLinesOpen] = useState(false)
  const [extra, setExtra] = useState<{ kind: "card" | "credit"; bill: PayBill & { billId: number } } | null>(null)
  /** Tăng sau mỗi tờ đã thu, để tiền khách đưa và ảnh của tờ trước không dính sang tờ sau. */
  const [round, setRound] = useState(0)
  const [collector] = useState(() =>
    createCollector({
      api,
      newKey: newIdempotencyKey,
      setBusy: (value) => {
        setBusy(value)
        onBusy(value)
      },
      setProblem,
      refresh: onRefresh,
    }),
  )

  const target = useMemo(
    () => collectTarget(session.data, preview.data, billCode),
    [session.data, preview.data, billCode],
  )
  const dueVnd = targetDueVnd(target)
  const payable = target && target.kind !== "empty" ? target : null
  const bill = target?.kind === "bill" ? target.bill : null
  const lines = bill?.lines ?? (target?.kind === "unbilled" ? target.preview.lines : [])
  const live = lines.filter((line) => line.state !== "CANCELLED")
  const count = (list: readonly PayLine[]) => list.reduce((total, line) => total + line.qty, 0)
  const making = count(live.filter((line) => line.state === "MAKING"))
  const [stay, setStay] = useState<{ billCode: string; keep: boolean } | null>(null)
  const seating = bill && session.data ? seatingOf(bill, session.data) : null
  const chosenStay = stay && stay.billCode === bill?.billCode ? stay.keep : null
  const keepSeated = keepSeatedFor(seating, chosenStay)
  const merge = openMergeOf(session.data)
  const settled = features.splitMerge ? (session.data?.bills.filter((item) => item.billStatus === "PAID") ?? []) : []
  const unpaid = features.splitMerge ? (session.data?.bills.filter((item) => !isCollectionLocked(item)) ?? []) : []
  const failed = session.error ?? (dueVnd === null ? preview.error : null)

  function finish(message: string, receipt: Receipt | null) {
    toast.success(message, {
      duration: RECEIPT_TOAST_MS,
      action: receipt ? { label: "Xem biên nhận", onClick: () => onReceipt(receipt) } : undefined,
    })
    if (target?.kind !== "bill" || !hasNextBill(target)) return onExit()
    toast.info(`Bàn này còn ${target.later} tờ chưa thu.`)
    // Địa chỉ còn trỏ tờ vừa thu thì màn sẽ đổi sang lịch sử của tờ đó.
    if (billCode) onSelectBill(null)
    setRound((value) => value + 1)
    setMethod("CASH")
  }

  async function chooseMethod(next: QuickMethod) {
    if (next !== "TRANSFER" || !payable) return setMethod(next)
    // Mã QR phải đúng số tiền và mã bill, nên chọn Chuyển khoản là xuất hóa đơn luôn.
    setMethod(next)
    if (!(await collector.issue(payable))) setMethod("CASH")
  }

  async function openExtra(kind: "card" | "credit") {
    const issued = payable && (await collector.issue(payable))
    if (issued?.billId !== undefined) setExtra({ kind, bill: { ...issued, billId: issued.billId } })
  }

  const recalculate = async (stale: PayBill) => {
    const result = await collector.recalculate(stale)
    if (result) toast.info(recalculatedText(stale.billCode, result.bill))
  }

  const collect = (input: CollectInput) => {
    if (!payable) return
    void collector.collect(payable, { ...input, ...(keepSeated === undefined ? {} : { keepSeated }) }, (receipt) =>
      finish(
        collectedMessage({
          dueVnd: receipt.dueVnd,
          place: placeName(receipt),
          changeVnd: receipt.changeVnd || (receipt.overpaidVnd ?? 0),
        }),
        receipt,
      ),
    )
  }

  const extras = [
    ...(features.card ? [{ kind: "card" as const, label: "Quẹt thẻ", icon: CreditCard }] : []),
    ...(features.credit ? [{ kind: "credit" as const, label: "Ghi nợ", icon: NotebookPen }] : []),
  ]
  const ExtraDialog = extra?.kind === "card" ? CardDialog : CreditDialog

  return (
    <section aria-label="Thu tiền" className="qc pay-card">
      <header className="qc-head">
        <button type="button" className="pay-back" disabled={busy} onClick={onExit}>
          <ChevronLeft className="pay-i" aria-hidden />
          Quay lại
        </button>
        <h1>{session.data ? placeName(session.data) : "Thu tiền"}</h1>
      </header>
      {session.data?.billRequest ? (
        <p className="pay-sess-ask">{billRequestLine(session.data.billRequest, now)}</p>
      ) : null}

      {merge ? (
        <MergedTableNote
          merge={merge}
          visitId={visitId}
          billIds={session.data!.bills.flatMap((item) => (item.merge?.id === merge.id ? [item.billId!] : []))}
          onOpen={() => onTool("merged")}
        />
      ) : null}
      {features.splitMerge ? <BillTools session={session.data} busy={busy} onTool={onTool} /> : null}
      {unpaid.length > 1 ? (
        <div role="group" aria-label="Các bill chưa thu của bàn" className="sm-bills">
          {unpaid.map((item) => (
            <button
              key={item.billCode}
              type="button"
              className="pay-btn pay-btn-s"
              aria-pressed={item.billCode === bill?.billCode}
              disabled={busy}
              onClick={() => onSelectBill(item.billCode)}
            >
              {`${item.isSplit ? "Bill tách" : unpaid.some((other) => other.isSplit) ? "Còn lại" : item.billCode} ${formatVnd(item.dueVnd)}`}
            </button>
          ))}
        </div>
      ) : null}

      {failed ? (
        <div role="alert" className="pay-bn pay-bn-err">
          <span>
            <b>{failed instanceof Error ? failed.message : "Không tải được dữ liệu bill."}</b>
            <span className="pay-bn-act">
              <button
                type="button"
                className="pay-btn pay-btn-s"
                onClick={() => void (session.isError ? session.refetch() : preview.refetch())}
              >
                Thử lại
              </button>
            </span>
          </span>
        </div>
      ) : null}

      <div className="qc-due">
        <span className="pay-due-l">Khách cần trả</span>
        <span className="qc-due-row">
          {dueVnd === null ? (
            target ? (
              <b className="qc-empty">{target.kind === "empty" ? target.reason : ""}</b>
            ) : (
              <span className="pay-sk" style={{ height: 40, width: "55%" }} aria-label="Đang tải số tiền" />
            )
          ) : (
            <b className="pay-due">{formatVnd(dueVnd)}</b>
          )}
          {payable ? (
            <button
              type="button"
              className="pay-btn pay-btn-g"
              aria-expanded={linesOpen}
              onClick={() => setLinesOpen((open) => !open)}
            >
              {`${count(live)} món`}
              <ChevronDown className={linesOpen ? "pay-i sm rotate-180" : "pay-i sm"} aria-hidden />
            </button>
          ) : null}
        </span>
        {target?.kind === "bill" && target.later > 0 ? (
          <span className="pay-due-s">{`Bill ${target.bill.billCode} · còn ${target.later} tờ sau tờ này`}</span>
        ) : null}
        {making > 0 ? (
          <p className="pay-hint">
            <Info className="pay-i sm" aria-hidden />
            <span>{`${making} món đang làm, vẫn tính vào bill`}</span>
          </p>
        ) : null}
        {session.data?.orderingBy ? (
          <p role="status" className="qc-warn">
            <AlertTriangle className="pay-i sm" aria-hidden />
            <span>{`Đang có người gọi thêm món cho bàn này (${session.data.orderingBy})`}</span>
          </p>
        ) : null}
      </div>

      {payable && linesOpen ? (
        <div className="qc-detail">
          <Lines lines={lines} />
          <div className="pay-bn-act">
            <button
              type="button"
              className="pay-btn pay-btn-s"
              disabled={busy}
              onClick={() => onPreview(bill?.billCode ?? null)}
            >
              {bill ? "Xem hóa đơn" : "Xem tạm tính"}
            </button>
            {bill ? null : (
              <button
                type="button"
                className="pay-btn pay-btn-s"
                disabled={busy}
                onClick={() => void collector.issue(payable)}
              >
                Xuất hóa đơn
              </button>
            )}
          </div>
        </div>
      ) : null}

      {bill?.needsRecalculation ? (
        <RecalculateBanner billCode={bill.billCode} busy={busy} onRecalculate={() => void recalculate(bill)} />
      ) : null}

      <BillSeating
        seating={seating}
        chosen={chosenStay}
        busy={busy}
        onChange={(keep) => bill && setStay({ billCode: bill.billCode, keep })}
      />

      {payable && dueVnd !== null ? (
        <MoneyPanel
          key={round}
          dueVnd={dueVnd}
          lock={targetLock(target)}
          busy={busy}
          offline={offline}
          method={method}
          onMethod={(next) => void chooseMethod(next)}
          transfer={
            bill ? { billId: bill.billId, note: transferNoteOf(bill), qr: bill.qr, backupQr: bill.backupQr } : null
          }
          features={features}
          other={
            extras.length ? (
              <div className="qc-extras">
                {extras.map(({ kind, label, icon: Icon }) => (
                  <button
                    key={kind}
                    type="button"
                    className="pay-btn pay-btn-s pay-btn-xl"
                    disabled={busy || bill?.needsRecalculation}
                    onClick={() => void openExtra(kind)}
                  >
                    <Icon className="pay-i" aria-hidden />
                    {label}
                  </button>
                ))}
              </div>
            ) : null
          }
          notice={
            <PaymentErrorBanner error={problem} context={method === "TRANSFER" ? "qr" : "cash"} onToList={onExit} />
          }
          onCollect={collect}
        />
      ) : (
        <div className="qc-foot">
          <button type="button" disabled className="pay-btn pay-btn-ok pay-btn-xl pay-btn-w">
            {targetLock(target)}
          </button>
        </div>
      )}

      {settled.length ? (
        <div className="sm-bills" role="group" aria-label="Bill đã thu của bàn">
          {settled.map((item) => (
            <button
              key={item.billCode}
              type="button"
              className="pay-btn pay-btn-g"
              disabled={busy}
              onClick={() => onSelectBill(item.billCode)}
            >
              {`Đã thu ${formatVnd(item.dueVnd)} · ${item.paidAt ?? item.billCode}`}
            </button>
          ))}
        </div>
      ) : null}

      {extra ? (
        <ExtraDialog
          bill={extra.bill}
          keepSeated={keepSeated}
          onClose={() => setExtra(null)}
          onDone={(text) => {
            setExtra(null)
            finish(`${text} ${placeName(extra.bill)}`, null)
            void onRefresh()
          }}
        />
      ) : null}
    </section>
  )
}
