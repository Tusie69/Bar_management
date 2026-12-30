/** Thu chung: từng bàn bao nhiêu, tổng, rồi cùng bảng chọn cách trả và nút giữ như thu một bàn. */
import { ChevronLeft } from "lucide-react"
import { useState } from "react"
import { CardReferenceField, cardReferenceIssue } from "@/features/cashier-tools/card-dialog"
import { SeatedChoice } from "@/features/payment/seated-choice"
import { newIdempotencyKey } from "@/services"
import {
  collectGroup,
  fetchGroupPreview,
  formatVnd,
  type BillGroup,
  type GroupPreview,
  type PayBillSummary,
  type PaymentApi,
  type PaymentFeatures,
} from "@/services/payment"
import type { CollectInput } from "./collector"
import { createGroupCollector, groupTotal, type GroupPay, type GroupProblem } from "./group-collector"
import { HoldButton } from "./hold-button"
import { MoneyPanel } from "./money-panel"
import { placeName, type QuickMethod } from "./quick-collect-model"

export function toGroupPay(input: CollectInput): GroupPay {
  return input.method === "CASH"
    ? { method: "CASH", tenderedAmountVnd: input.givenVnd }
    : { method: "BANK_TRANSFER", account: "PRIMARY", ...input.transfer, observedTransfer: true }
}

/** Nút giữ khi khách quẹt thẻ cho nhiều bill. */
export function CardHold({
  dueVnd,
  lock,
  busy,
  onCollect,
}: {
  dueVnd: number
  lock: string | null
  busy: boolean
  onCollect: (cardReference: string) => void
}) {
  const [reference, setReference] = useState("")
  return (
    <div className="qc-transfer">
      <CardReferenceField id="qc-group-card" value={reference} onChange={setReference} />
      <HoldButton
        label={`Giữ khi thẻ đã trả ${formatVnd(dueVnd)}`}
        lock={lock ?? cardReferenceIssue(reference)}
        busy={busy}
        onHold={() => onCollect(reference.trim())}
      />
    </div>
  )
}

export function GroupCollectScreen({
  sessions,
  api,
  features,
  offline,
  onRefresh,
  onExit,
  onCollected,
}: {
  /** Các bàn đang chọn, số liệu mới nhất. */
  sessions: readonly PayBillSummary[]
  api: PaymentApi
  features: PaymentFeatures
  offline: boolean
  onRefresh: () => Promise<void>
  onExit: () => void
  onCollected: (group: BillGroup) => void
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<GroupProblem | null>(null)
  const [chosen, setChosen] = useState<QuickMethod>("CASH")
  const [ready, setReady] = useState<GroupPreview | null>(null)
  const [keepSeated, setKeepSeated] = useState(true)
  /** Đang ghi, hoặc chưa rõ đã ghi chưa: giữ nguyên các bàn lúc giữ nút, dù danh sách bên dưới đã đổi. */
  const [frozen, setFrozen] = useState<readonly PayBillSummary[] | null>(null)
  const [collector] = useState(() =>
    createGroupCollector({
      api,
      fetchPreview: fetchGroupPreview,
      collectGroup,
      newKey: newIdempotencyKey,
      setBusy,
      setProblem,
      refresh: onRefresh,
    }),
  )

  const uncertain = problem?.uncertain ?? false
  const rows = (busy || uncertain ? frozen : null) ?? sessions
  const dueVnd = groupTotal(rows)
  const covers = (preview: GroupPreview | null) =>
    preview !== null &&
    preview.totalVnd === dueVnd &&
    new Set(preview.bills.map((bill) => String(bill.visitId))).size === rows.length
  const current = covers(ready) ? ready : null
  // Tổng đổi sau khi đã có mã QR: mã cũ sai số tiền, quay về chọn lại cách trả.
  const method = chosen === "TRANSFER" && !current && !busy ? "CASH" : chosen
  const hasSplit = rows.some((row) => row.hasSplitBill)
  const lock = rows.length < 2 ? "Chọn từ 2 bàn trở lên" : null

  async function run<T>(work: () => Promise<T | null>): Promise<T | null> {
    setFrozen(rows)
    return work()
  }
  const collect = async (pay: GroupPay) => {
    const group = await run(() => collector.collect(rows, hasSplit ? { ...pay, keepSeated } : pay, current))
    if (group) onCollected(group)
    // Bị từ chối thì mã QR và các tờ đã lấy có thể không còn đúng.
    else setReady(null)
  }
  async function choose(next: QuickMethod) {
    setChosen(next)
    if (next !== "TRANSFER" || current) return
    const preview = await run(() => collector.prepare(rows))
    if (preview) setReady(preview)
    else setChosen("CASH")
  }

  const notice = problem ? (
    <div role="alert" className="pay-bn pay-bn-err">
      <span>{problem.text}</span>
    </div>
  ) : null

  return (
    <section aria-label="Thu chung" className="qc pay-card">
      <header className="qc-head">
        <button type="button" className="pay-back" disabled={busy} onClick={onExit}>
          <ChevronLeft className="pay-i" aria-hidden />
          Chọn lại
        </button>
        <h1>{`Thu chung ${rows.length} bàn`}</h1>
      </header>
      <ul className="qc-group" aria-label="Các bàn thu chung">
        {rows.map((row) => (
          <li key={row.visitId}>
            <span>{placeName(row)}</span>
            <b className="tnum">{formatVnd(row.dueVnd)}</b>
          </li>
        ))}
      </ul>
      <div className="qc-due">
        <span className="pay-due-l">Khách cần trả</span>
        <b className="pay-due">{formatVnd(dueVnd)}</b>
      </div>
      {hasSplit ? (
        <SeatedChoice
          label="Thu xong, bàn có bill tách"
          keepSeated={keepSeated}
          disabled={busy || uncertain}
          onChange={setKeepSeated}
        />
      ) : null}
      {uncertain ? (
        <div className="qc-foot">
          {notice}
          <HoldButton
            label={`Giữ để kiểm tra lại ${formatVnd(dueVnd)}`}
            lock={null}
            busy={busy}
            onHold={() =>
              void collector.retry().then((group) => {
                if (group) onCollected(group)
              })
            }
          />
        </div>
      ) : (
        <MoneyPanel
          dueVnd={dueVnd}
          lock={lock}
          busy={busy}
          offline={offline}
          method={method}
          onMethod={(next) => void choose(next)}
          transfer={
            current
              ? {
                  billId: current.bills[0]?.billId,
                  note: "",
                  qr: current.qr,
                  backupQr: current.backupQr,
                }
              : null
          }
          features={features}
          other={
            features.card ? (
              <CardHold
                dueVnd={dueVnd}
                lock={lock}
                busy={busy}
                onCollect={(cardReference) => void collect({ method: "CARD", cardReference })}
              />
            ) : null
          }
          notice={notice}
          onCollect={(input) => void collect(toGroupPay(input))}
        />
      )}
    </section>
  )
}

/** Thanh dưới cùng lúc đang chọn bàn. */
export function SelectionBar({
  sessions,
  onStop,
  onCollect,
}: {
  sessions: readonly PayBillSummary[]
  onStop: () => void
  onCollect: () => void
}) {
  return (
    <div role="region" aria-label="Đang chọn bàn để thu chung" className="qc-bar">
      <b aria-live="polite" className="tnum">
        {sessions.length ? `${sessions.length} bàn · ${formatVnd(groupTotal(sessions))}` : "Chạm các bàn cần thu chung"}
      </b>
      <span>
        <button type="button" className="pay-btn pay-btn-s" onClick={onStop}>
          Thôi
        </button>
        <button type="button" className="pay-btn pay-btn-p" disabled={sessions.length < 2} onClick={onCollect}>
          Thu chung
        </button>
      </span>
    </div>
  )
}
