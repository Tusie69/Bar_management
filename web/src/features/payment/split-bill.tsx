/** Đợt 4 — tách bill: chọn từng phần món cho khách về trước. Số tiền hai bên do máy chủ tính. */
import { useQuery } from "@tanstack/react-query"
import { ChevronLeft, Info, Minus, Plus } from "lucide-react"
import { useState } from "react"
import { Notice, TextField } from "@/features/cashier-tools/parts"
import { moneyErrorText, useMoneyAction } from "@/features/cashier-tools/use-money-action"
import {
  fetchSplitDraft,
  formatVnd,
  previewSplit,
  splitBill,
  undoSplit,
  type SplitItem,
  type SplitResult,
  type UnpaidSplit,
} from "@/services/payment"
import { clampPicks, roundingText, selectionOf, splitIssue, type Picks } from "./split-merge-model"

const nameOf = (item: SplitItem) => `${item.itemName} (${item.variantDisplayName})`
/** `null`: chưa tính xong; không hiện số cũ như thể là số mới. */
const moneyText = (vnd: number | null) => (vnd === null ? "—" : formatVnd(vnd))

export function SplitColumns({
  items,
  picks,
  nowVnd,
  restVnd,
  busy,
  onPick,
}: {
  items: readonly SplitItem[]
  picks: Picks
  nowVnd: number | null
  restVnd: number | null
  busy: boolean
  onPick: (orderLineId: number, quantity: number) => void
}) {
  const left = items.flatMap((item) => {
    const quantity = item.quantity - (picks[item.orderLineId] ?? 0)
    return quantity > 0 ? [{ item, quantity }] : []
  })
  return (
    <div className="sm-cols">
      <section aria-label="Trả bây giờ" className="sm-col">
        <h2>
          Trả bây giờ <b className="tnum">{moneyText(nowVnd)}</b>
        </h2>
        <ul>
          {items.map((item) => {
            const picked = picks[item.orderLineId] ?? 0
            return (
              <li key={item.orderLineId}>
                <span className="sm-name">
                  {nameOf(item)}
                  <small>
                    {formatVnd(item.unitPriceVnd)}
                    {item.note ? ` · ${item.note}` : ""}
                  </small>
                </span>
                <span className="sm-step">
                  <button
                    type="button"
                    disabled={busy || picked === 0}
                    aria-label={`Bớt ${item.itemName}`}
                    onClick={() => onPick(item.orderLineId, picked - 1)}
                  >
                    <Minus className="pay-i" aria-hidden />
                  </button>
                  <output aria-label={`${item.itemName}: trả ${picked} trong ${item.quantity} phần`} className="tnum">
                    {`${picked}/${item.quantity}`}
                  </output>
                  <button
                    type="button"
                    disabled={busy || picked === item.quantity}
                    aria-label={`Thêm ${item.itemName}`}
                    onClick={() => onPick(item.orderLineId, picked + 1)}
                  >
                    <Plus className="pay-i" aria-hidden />
                  </button>
                </span>
              </li>
            )
          })}
        </ul>
      </section>
      <section aria-label="Còn lại" className="sm-col">
        <h2>
          Còn lại <b className="tnum">{moneyText(restVnd)}</b>
        </h2>
        <ul>
          {left.map(({ item, quantity }) => (
            <li key={item.orderLineId}>
              <span className="sm-name">{`${quantity} × ${nameOf(item)}`}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

/** Các tờ tách đang chờ khách trả. Tách tiếp thì giữ nguyên; tách nhầm thì bỏ tách rồi tách lại. */
export function UnpaidSplits({
  bills,
  busy,
  onUndo,
}: {
  bills: readonly UnpaidSplit[]
  busy: boolean
  onUndo: (billId: number) => void
}) {
  if (!bills.length) return null
  return (
    <section aria-label="Bill tách chưa thu" className="sm-col">
      <h2>Bill tách chưa thu</h2>
      <ul>
        {bills.map((bill) => (
          <li key={bill.billId}>
            <span className="sm-name">
              {formatVnd(bill.totalVnd)}
              <small>{[bill.billCode, bill.note].filter(Boolean).join(" · ")}</small>
            </span>
            <button
              type="button"
              className="pay-btn pay-btn-s"
              disabled={busy}
              aria-label={`Bỏ tách bill ${bill.billCode}`}
              onClick={() => onUndo(bill.billId)}
            >
              Bỏ tách
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function SplitBillScreen({
  visitId,
  place,
  onBack,
  onSplit,
}: {
  visitId: string
  place: string
  onBack: () => void
  onSplit: (result: SplitResult) => void
}) {
  const draft = useQuery({ queryKey: ["split-draft", visitId], queryFn: () => fetchSplitDraft(Number(visitId)) })
  const [picked, setPicked] = useState<Picks>({})
  const [note, setNote] = useState("")
  const items = draft.data?.items ?? []
  const picks = clampPicks(items, picked)
  const selection = selectionOf(items, picks)
  const issue = splitIssue(items, picks)
  const preview = useQuery({
    queryKey: ["split-preview", visitId, selection],
    queryFn: () => previewSplit(Number(visitId), selection),
    enabled: draft.data !== undefined && issue === null,
    retry: false,
  })
  const action = useMoneyAction(splitBill, onSplit)
  const undo = useMoneyAction(undoSplit)
  const busy = action.busy || undo.busy
  const totals = issue === null && !preview.isFetching ? preview.data : undefined
  const error = undo.error ?? action.error ?? (issue === null && preview.error ? moneyErrorText(preview.error) : null)

  return (
    <section aria-label="Tách bill" className="qc sm-wide pay-card">
      <header className="qc-head">
        <button type="button" className="pay-back" disabled={busy} onClick={onBack}>
          <ChevronLeft className="pay-i" aria-hidden />
          Quay lại
        </button>
        <h1>{`Tách bill · ${place}`}</h1>
      </header>
      <UnpaidSplits bills={draft.data?.splitBills ?? []} busy={busy} onUndo={(billId) => undo.submit({ billId })} />
      {draft.isError ? (
        <div role="alert" className="pay-bn pay-bn-err">
          <span>
            <b>{moneyErrorText(draft.error)}</b>
            <span className="pay-bn-act">
              <button type="button" className="pay-btn pay-btn-s" onClick={() => void draft.refetch()}>
                Thử lại
              </button>
            </span>
          </span>
        </div>
      ) : !draft.data ? (
        <span className="pay-sk" style={{ height: 160 }} aria-label="Đang tải món" />
      ) : items.length === 0 ? (
        <Notice>
          {draft.data.splitBills.length
            ? "Món còn lại đã nằm hết trên bill tách."
            : "Bàn này không còn món nào chưa thu."}
        </Notice>
      ) : (
        <>
          <SplitColumns
            items={items}
            picks={picks}
            nowVnd={totals?.now.totals.totalVnd ?? null}
            restVnd={totals?.rest.totals.totalVnd ?? null}
            busy={busy}
            onPick={(orderLineId, quantity) => setPicked({ ...picks, [orderLineId]: quantity })}
          />
          <TextField
            id="split-note"
            label="Ghi chú trên bill tách (không bắt buộc)"
            value={note}
            onChange={setNote}
            maxLength={100}
          />
          <div className="qc-foot">
            {error ? <Notice alert>{error}</Notice> : null}
            {totals && roundingText(totals.extraRoundingVnd) ? (
              <p className="pay-hint">
                <Info className="pay-i sm" aria-hidden />
                <span>{roundingText(totals.extraRoundingVnd)}</span>
              </p>
            ) : null}
            <button
              type="button"
              className="pay-btn pay-btn-p pay-btn-xl pay-btn-w"
              disabled={busy || !totals}
              onClick={() =>
                totals &&
                action.submit({
                  visitId: Number(visitId),
                  selection,
                  openBillIds: draft.data.openBillIds,
                  expectedNowTotalVnd: totals.now.totals.totalVnd,
                  ...(note.trim() ? { note: note.trim() } : {}),
                })
              }
            >
              {issue ??
                (totals
                  ? `Tách bill, thu ${formatVnd(totals.now.totals.totalVnd)}`
                  : error
                    ? "Tách bill"
                    : "Đang tính…")}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
