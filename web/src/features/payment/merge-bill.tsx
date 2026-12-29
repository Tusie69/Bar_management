/** Đợt 4 — gộp bill: một bàn trả hộ bàn khác trên một tờ, một tổng, một mã QR. Mỗi bàn vẫn giữ bill và doanh thu của mình. */
import { useQuery } from "@tanstack/react-query"
import { ChevronLeft, Link2 } from "lucide-react"
import { useState, type ReactNode } from "react"
import { GroupReceipt } from "@/features/cashier-tools/group-collect"
import { Notice } from "@/features/cashier-tools/parts"
import { moneyErrorText, useMoneyAction } from "@/features/cashier-tools/use-money-action"
import { CardHold, toGroupPay } from "@/features/quick-collect/group-collect-screen"
import type { GroupPay } from "@/features/quick-collect/group-collector"
import { MoneyPanel } from "@/features/quick-collect/money-panel"
import { placeName, type QuickMethod } from "@/features/quick-collect/quick-collect-model"
import { fmtTime } from "@/lib/time"
import {
  addToMerge,
  collectMerge,
  fetchBillGroup,
  fetchBillMerge,
  formatVnd,
  mergeBills,
  previewMerge,
  removeFromMerge,
  type BillMerge,
  type BillMergePart,
  type BillMergeRef,
  type MergeMoney,
  type MergePlace,
  type MergeTable,
  type PaymentApi,
  type PaymentFeatures,
} from "@/services/payment"
import { RecalculateBanner } from "./recalculate-banner"
import { SeatedChoice } from "./seated-choice"
import { mergeableSessions, mergeSeats, mergedText, tableText, type MergeSeat } from "./split-merge-model"

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

function Screen({
  label,
  title,
  busy,
  onBack,
  children,
}: {
  label: string
  title: string
  busy?: boolean
  onBack: () => void
  children: ReactNode
}) {
  return (
    <section aria-label={label} className="qc pay-card">
      <header className="qc-head">
        <button type="button" className="pay-back" disabled={busy} onClick={onBack}>
          <ChevronLeft className="pay-i" aria-hidden />
          Quay lại
        </button>
        <h1>{title}</h1>
      </header>
      {children}
    </section>
  )
}

const Problem = ({ text, onRetry }: { text: string; onRetry?: () => void }) => (
  <div role="alert" className="pay-bn pay-bn-err">
    <span>
      <b>{text}</b>
      {onRetry ? (
        <span className="pay-bn-act">
          <button type="button" className="pay-btn pay-btn-s" onClick={onRetry}>
            Thử lại
          </button>
        </span>
      ) : null}
    </span>
  </div>
)

/** Tờ bill gộp: cùng một mẫu lúc xem trước và lúc đã gộp. */
export function MergePaper({
  payer,
  parts,
  totals,
  actions,
}: {
  payer: MergePlace
  parts: readonly (MergeTable | BillMergePart)[]
  totals: MergeMoney
  actions?: (part: BillMergePart) => ReactNode
}) {
  return (
    <div className="sm-paper">
      <h2>{`BILL GỘP · ${payer.tableLabel} trả`}</h2>
      {parts.map((part) => {
        const merged = "billId" in part ? part : null
        const guest = part.visitId !== payer.visitId
        const heading = [
          capital(tableText(part.tableLabel)),
          merged?.isSplit ? "bill tách" : null,
          guest && merged ? `gộp vào lúc ${fmtTime(new Date(merged.mergedAt))}` : null,
          guest && merged ? merged.mergedBy : null,
        ]
          .filter(Boolean)
          .join(" · ")
        return (
          <section key={merged ? merged.billId : part.visitId} aria-label={heading}>
            <h3>
              <span>{heading}</span>
              <b className="tnum">{formatVnd(part.totalVnd)}</b>
            </h3>
            <ul>
              {part.lines.map((line, index) => (
                <li key={index}>
                  <span>{`${line.quantity} × ${line.itemName}${line.variantDisplayName ? ` (${line.variantDisplayName})` : ""}`}</span>
                  <span className="tnum">{formatVnd(line.amountVnd)}</span>
                </li>
              ))}
            </ul>
            {merged && actions ? actions(merged) : null}
          </section>
        )
      })}
      <dl>
        {[
          ["Tiền món", totals.subtotalVnd],
          ["VAT", totals.vatVnd],
          ["Làm tròn", totals.roundingAdjustmentVnd],
        ].map(([label, vnd]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="tnum">{formatVnd(Number(vnd))}</dd>
          </div>
        ))}
        <div className="total">
          <dt>Tổng cộng</dt>
          <dd className="tnum">{formatVnd(totals.totalVnd)}</dd>
        </div>
      </dl>
    </div>
  )
}

/** Dòng trên màn của một bàn đang ở trong bill gộp. */
export function MergedNote({
  merge,
  visitId,
  busy = false,
  error,
  onOpen,
  onRemove,
}: {
  merge: BillMergeRef
  visitId: string
  busy?: boolean
  error?: string | null
  onOpen?: () => void
  onRemove?: () => void
}) {
  return (
    <div role="note" className="pay-bn pay-bn-warn mb-4">
      <Link2 className="pay-i" aria-hidden />
      <span>
        <b>{mergedText(merge, visitId)}</b>
        {error ? <span role="alert">{error}</span> : null}
        {onOpen || onRemove ? (
          <span className="pay-bn-act">
            {onOpen ? (
              <button type="button" className="pay-btn pay-btn-p" onClick={onOpen}>
                Mở bill gộp
              </button>
            ) : null}
            {onRemove ? (
              <button type="button" className="pay-btn pay-btn-s" disabled={busy} onClick={onRemove}>
                Bỏ gộp
              </button>
            ) : null}
          </span>
        ) : null}
      </span>
    </div>
  )
}

/** Như `MergedNote`, kèm việc bỏ gộp bill của bàn này. */
export function MergedTableNote({
  merge,
  visitId,
  billIds,
  onOpen,
}: {
  merge: BillMergeRef
  visitId: string
  /** Bill của bàn này đang nằm trong nhóm. Bàn có hai bill thì bỏ gộp ở màn bill gộp, từng bill một. */
  billIds: readonly number[]
  onOpen: () => void
}) {
  const remove = useMoneyAction(removeFromMerge)
  const [only] = billIds
  const guest = String(merge.payerVisitId) !== visitId
  return (
    <MergedNote
      merge={merge}
      visitId={visitId}
      busy={remove.busy}
      error={remove.error}
      onOpen={onOpen}
      onRemove={
        guest && billIds.length === 1 && only !== undefined
          ? () => remove.submit({ mergeId: merge.id, billId: only })
          : undefined
      }
    />
  )
}

export function NewItemsPrompt({
  seat,
  busy,
  onAdd,
  onDismiss,
}: {
  seat: MergeSeat
  busy: boolean
  onAdd: () => void
  onDismiss: () => void
}) {
  return (
    <div role="status" className="pay-bn pay-bn-warn">
      <span>
        <b>{`${seat.tableLabel} có ${seat.newItemCount} món mới`}</b>
        Gọi sau khi gộp nên chưa nằm trong bill này.
        <span className="pay-bn-act">
          <button type="button" className="pay-btn pay-btn-p" disabled={busy} onClick={onAdd}>
            {`Gộp thêm ${formatVnd(seat.newTotalVnd)}`}
          </button>
          <button type="button" className="pay-btn pay-btn-s" disabled={busy} onClick={onDismiss}>
            {`Để ${seat.tableLabel} tự trả`}
          </button>
        </span>
      </span>
    </div>
  )
}

/** Chọn bàn để gộp vào bàn đang mở. `mergeId` có sẵn thì thêm từng bàn vào tờ đang mở. */
export function MergeBillScreen({
  payerVisitId,
  payerPlace,
  mergeId,
  api,
  onBack,
  onMerged,
}: {
  payerVisitId: string
  payerPlace: string
  mergeId?: number
  api: PaymentApi
  onBack: () => void
  onMerged: (merge: BillMerge) => void
}) {
  const open = useQuery({ queryKey: ["payment-open"], queryFn: () => api.listOpen() })
  const [picked, setPicked] = useState<readonly string[]>([])
  const [previewing, setPreviewing] = useState(false)
  const rows = mergeableSessions(open.data ?? [], payerVisitId)
  const chosen = rows.filter((row) => picked.includes(row.visitId))
  const visitIds = chosen.map((row) => Number(row.visitId))
  const showPreview = previewing && visitIds.length > 0
  const preview = useQuery({
    queryKey: ["merge-preview", payerVisitId, visitIds],
    queryFn: () => previewMerge({ payerVisitId: Number(payerVisitId), visitIds }),
    enabled: showPreview,
    retry: false,
  })
  const merge = useMoneyAction(mergeBills, onMerged)
  const add = useMoneyAction(addToMerge, onMerged)
  const busy = merge.busy || add.busy
  const error = merge.error ?? add.error

  if (showPreview) {
    const ready = preview.isFetching ? undefined : preview.data
    return (
      <Screen label="Xem trước bill gộp" title="Xem trước" busy={busy} onBack={() => setPreviewing(false)}>
        {ready ? (
          <MergePaper payer={ready.payer} parts={ready.tables} totals={ready} />
        ) : preview.isError && !preview.isFetching ? (
          <Problem text={moneyErrorText(preview.error)} onRetry={() => void preview.refetch()} />
        ) : (
          <span className="pay-sk" style={{ height: 160 }} aria-label="Đang tính bill gộp" />
        )}
        <div className="qc-foot">
          {error ? <Notice alert>{error}</Notice> : null}
          <button
            type="button"
            className="pay-btn pay-btn-p pay-btn-xl pay-btn-w"
            disabled={busy || !ready}
            onClick={() =>
              ready && merge.submit({ payerVisitId: Number(payerVisitId), visitIds, expectedTotalVnd: ready.totalVnd })
            }
          >
            {ready ? `Gộp thành một bill ${formatVnd(ready.totalVnd)}` : "Gộp bill"}
          </button>
        </div>
      </Screen>
    )
  }

  const [first] = chosen
  return (
    <Screen
      label="Gộp bill"
      title={mergeId === undefined ? `Gộp bill · ${payerPlace} trả` : "Gộp thêm bàn"}
      busy={busy}
      onBack={onBack}
    >
      <p className="pay-hint">
        {mergeId === undefined
          ? `Chọn các bàn mà ${payerPlace} trả hộ.`
          : `Chọn một bàn để gộp thêm vào bill ${payerPlace} trả.`}
      </p>
      {open.isError ? (
        <Problem text="Không tải được danh sách bàn." onRetry={() => void open.refetch()} />
      ) : !open.data ? (
        <span className="pay-sk" style={{ height: 160 }} aria-label="Đang tải danh sách bàn" />
      ) : rows.length === 0 ? (
        <Notice>Không có bàn nào khác còn món chưa thu.</Notice>
      ) : (
        <ul className="sm-pick" aria-label="Các bàn gộp được">
          {rows.map((row) => (
            <li key={row.visitId}>
              <label>
                <input
                  type={mergeId === undefined ? "checkbox" : "radio"}
                  name="merge-table"
                  checked={picked.includes(row.visitId)}
                  disabled={busy}
                  onChange={(event) =>
                    setPicked(
                      mergeId !== undefined
                        ? [row.visitId]
                        : event.target.checked
                          ? [...picked, row.visitId]
                          : picked.filter((id) => id !== row.visitId),
                    )
                  }
                />
                <span>{placeName(row)}</span>
                <b className="tnum">{formatVnd(row.dueVnd)}</b>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="qc-foot">
        {error ? <Notice alert>{error}</Notice> : null}
        <button
          type="button"
          className="pay-btn pay-btn-p pay-btn-xl pay-btn-w"
          disabled={busy || !first}
          onClick={() => {
            if (mergeId === undefined) return setPreviewing(true)
            if (first) add.submit({ mergeId, visitId: Number(first.visitId), expectedAddedVnd: first.dueVnd })
          }}
        >
          {!first
            ? "Chọn bàn để gộp"
            : mergeId === undefined
              ? "Xem trước"
              : `Gộp thêm ${placeName(first)} ${formatVnd(first.dueVnd)}`}
        </button>
      </div>
    </Screen>
  )
}

/** Bill gộp đang mở: xem, gộp thêm, bỏ gộp và thu một lần. Đã thu thì là tờ xem lại. */
export function MergedBillScreen({
  mergeId,
  api,
  features,
  offline,
  onBack,
  onAddTable,
}: {
  mergeId: number
  api: PaymentApi
  features: PaymentFeatures
  offline: boolean
  onBack: () => void
  onAddTable: (merge: BillMerge) => void
}) {
  const query = useQuery({ queryKey: ["bill-merge", mergeId], queryFn: () => fetchBillMerge(mergeId) })
  const [method, setMethod] = useState<QuickMethod>("CASH")
  const [keepSeated, setKeepSeated] = useState<readonly number[]>([])
  /** Bàn đã chọn tự trả, kèm số món lúc đó: gọi thêm nữa thì nhắc lại. */
  const [dismissed, setDismissed] = useState<Readonly<Record<number, number>>>({})
  const remove = useMoneyAction(removeFromMerge)
  const add = useMoneyAction(addToMerge)
  const recalculate = useMoneyAction(async (billId: number, key: string) => api.recalculateBill?.(billId, key))
  const collect = useMoneyAction(collectMerge)
  const merge = query.data
  const receipt = useQuery({
    queryKey: ["bill-group", merge?.collectionGroupId],
    queryFn: () => fetchBillGroup(merge!.collectionGroupId!),
    enabled: merge?.status === "COLLECTED" && merge.collectionGroupId !== null,
  })
  const busy = remove.busy || add.busy || recalculate.busy || collect.busy

  if (!merge)
    return (
      <Screen label="Bill gộp" title="Bill gộp" onBack={onBack}>
        {query.isError ? (
          <Problem text={moneyErrorText(query.error)} onRetry={() => void query.refetch()} />
        ) : (
          <span className="pay-sk" style={{ height: 200 }} aria-label="Đang tải bill gộp" />
        )}
      </Screen>
    )

  if (merge.status === "DISSOLVED")
    return (
      <Screen label="Bill gộp" title="Đã bỏ gộp" onBack={onBack}>
        <Notice>Bill gộp này đã được bỏ. Mỗi bàn thu riêng như trước.</Notice>
      </Screen>
    )

  if (merge.status === "COLLECTED")
    return (
      <Screen label="Bill gộp" title="Bill gộp đã thu" onBack={onBack}>
        <MergePaper payer={merge.payer} parts={merge.parts} totals={merge} />
        {collect.result ? (
          <p role="status" className="pay-hint">
            {collect.result.releasedTables.length
              ? `Đã trả bàn: ${collect.result.releasedTables.join(", ")}.`
              : "Khách còn ngồi, chưa trả bàn nào."}
          </p>
        ) : null}
        {receipt.data ? <GroupReceipt group={receipt.data} /> : null}
      </Screen>
    )

  const stale = merge.parts.find((part) => part.needsRecalculation)
  const seats = mergeSeats(merge)
  const waiting = seats.filter((seat) => seat.newItemCount > 0 && dismissed[seat.visitId] !== seat.newItemCount)
  const lock = stale ? "Tính lại bill trước" : null
  const pay = (input: GroupPay) =>
    collect.submit({
      ...input,
      mergeId,
      expectedTotalVnd: merge.totalVnd,
      keepSeatedVisitIds: seats.map((seat) => seat.visitId).filter((id) => keepSeated.includes(id)),
    })
  const error = remove.error ?? add.error ?? recalculate.error ?? collect.error

  return (
    <Screen label="Bill gộp" title="Bill gộp" busy={busy} onBack={onBack}>
      {waiting.map((seat) => (
        <NewItemsPrompt
          key={seat.visitId}
          seat={seat}
          busy={busy}
          onAdd={() => add.submit({ mergeId, visitId: seat.visitId, expectedAddedVnd: seat.newTotalVnd })}
          onDismiss={() => setDismissed({ ...dismissed, [seat.visitId]: seat.newItemCount })}
        />
      ))}
      {stale ? (
        <RecalculateBanner
          billCode={stale.billCode}
          busy={busy}
          onRecalculate={() => recalculate.submit(stale.billId)}
        />
      ) : null}
      <MergePaper
        payer={merge.payer}
        parts={merge.parts}
        totals={merge}
        actions={(part) =>
          part.visitId === merge.payer.visitId ? null : (
            <button
              type="button"
              className="pay-btn pay-btn-s"
              disabled={busy}
              aria-label={`Bỏ gộp ${part.tableLabel}, bill ${part.billCode}`}
              onClick={() => remove.submit({ mergeId, billId: part.billId })}
            >
              Bỏ gộp
            </button>
          )
        }
      />
      <button type="button" className="pay-btn pay-btn-s" disabled={busy} onClick={() => onAddTable(merge)}>
        Gộp thêm bàn khác
      </button>
      <div className="sm-seats">
        {seats.map((seat) =>
          seat.newItemCount > 0 ? (
            <p key={seat.visitId} className="pay-hint">
              {`${seat.tableLabel} còn món chưa thu nên vẫn giữ bàn.`}
            </p>
          ) : (
            <SeatedChoice
              key={seat.visitId}
              label={`Thu xong, ${tableText(seat.tableLabel)}`}
              keepSeated={keepSeated.includes(seat.visitId)}
              disabled={busy}
              onChange={(keep) =>
                setKeepSeated(
                  keep ? [...keepSeated, seat.visitId] : keepSeated.filter((visitId) => visitId !== seat.visitId),
                )
              }
            />
          ),
        )}
      </div>
      <div className="qc-due">
        <span className="pay-due-l">Khách cần trả</span>
        <b className="pay-due">{formatVnd(merge.totalVnd)}</b>
      </div>
      <MoneyPanel
        dueVnd={merge.totalVnd}
        lock={lock}
        busy={busy}
        offline={offline}
        method={method}
        onMethod={setMethod}
        transfer={{ billId: merge.parts[0]?.billId, note: "", qr: merge.qr, backupQr: merge.backupQr }}
        features={features}
        other={
          features.card ? (
            <CardHold
              dueVnd={merge.totalVnd}
              lock={lock}
              busy={busy}
              onCollect={(cardReference) => pay({ method: "CARD", cardReference })}
            />
          ) : null
        }
        notice={error ? <Problem text={error} /> : null}
        onCollect={(input) => pay(toGroupPay(input))}
      />
    </Screen>
  )
}
