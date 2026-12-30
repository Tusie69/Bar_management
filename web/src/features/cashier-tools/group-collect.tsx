/** Đợt 3, Việc 5 — chọn nhiều bill của nhiều bàn không ghép rồi thu một lần. Bill gốc giữ nguyên. */
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { BillQrBox } from "@/features/payment/bill-pane"
import { SeatedChoice } from "@/features/payment/seated-choice"
import {
  EMPTY_TRANSFER_PROOF,
  TransferProofFields,
  transferProofIssue,
  transferProofOptions,
} from "@/features/payment/transfer-proofs"
import { usePaymentFeatures } from "@/features/payment/use-payment-features"
import { fmtBusinessDate, fmtTime } from "@/lib/time"
import {
  collectGroup,
  fetchGroupCandidates,
  fetchGroupPreview,
  formatVnd,
  METHOD_TEXT,
  type BillGroup,
  type GroupBill,
  type GroupMethod,
  type GroupPreview,
  type ReceivingAccount,
} from "@/services/payment"
import { CardReferenceField, cardReferenceIssue } from "./card-dialog"
import { Choice, Loaded, MoneyField, MoneyLines, Notice, Panel, SubmitButton } from "./parts"
import { useMoneyAction } from "./use-money-action"

const MAX_BILLS = 30

export function GroupCollect() {
  const [selected, setSelected] = useState<number[]>([])
  const [collecting, setCollecting] = useState(false)
  const [done, setDone] = useState<BillGroup | null>(null)

  if (done) {
    return (
      <Panel
        title={`Đã thu chung ${done.bills.length} bill`}
        actions={
          <Button type="button" className="h-11" onClick={() => setDone(null)}>
            Thu nhóm khác
          </Button>
        }
      >
        <GroupReceipt group={done} />
      </Panel>
    )
  }
  if (collecting) {
    return (
      <Collect
        billIds={selected}
        onBack={() => setCollecting(false)}
        onDone={(group) => {
          setCollecting(false)
          setSelected([])
          setDone(group)
        }}
      />
    )
  }
  return <PickBills selected={selected} onChange={setSelected} onNext={() => setCollecting(true)} />
}

function PickBills({
  selected,
  onChange,
  onNext,
}: {
  selected: readonly number[]
  onChange: (next: number[]) => void
  onNext: () => void
}) {
  const query = useQuery({ queryKey: ["group-candidates"], queryFn: fetchGroupCandidates, refetchInterval: 15_000 })
  return (
    <Panel
      title="Thu chung nhiều bàn"
      description="Chọn các bill khách trả một lần. Bàn chưa xuất bill thì xuất bill trước ở màn Thu tiền."
    >
      <Loaded query={query}>
        {(bills) => {
          // Bill vừa được thu ở máy khác thì rời khỏi danh sách và khỏi lựa chọn.
          const chosen = bills.filter((bill) => selected.includes(bill.billId))
          return bills.length === 0 ? (
            <Notice>Không có bill nào đang chờ thu.</Notice>
          ) : (
            <>
              <ul className="grid gap-2">
                {bills.map((bill) => (
                  <li key={bill.billId}>
                    <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 has-checked:border-primary">
                      <input
                        type="checkbox"
                        className="size-5 shrink-0"
                        checked={selected.includes(bill.billId)}
                        disabled={!selected.includes(bill.billId) && chosen.length >= MAX_BILLS}
                        onChange={(event) => {
                          const kept = chosen.map((item) => item.billId).filter((id) => id !== bill.billId)
                          onChange(event.target.checked ? [...kept, bill.billId] : kept)
                        }}
                      />
                      <BillText bill={bill} />
                    </label>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                <span aria-live="polite" className="font-semibold tabular-nums">
                  {`${chosen.length} bill · ${formatVnd(chosen.reduce((sum, bill) => sum + bill.totalVnd, 0))}`}
                </span>
                <Button
                  type="button"
                  className="h-11"
                  disabled={chosen.length < 2}
                  onClick={() => {
                    onChange(chosen.map((bill) => bill.billId))
                    onNext()
                  }}
                >
                  Thu chung
                </Button>
              </div>
            </>
          )
        }}
      </Loaded>
    </Panel>
  )
}

function BillText({ bill }: { bill: GroupBill }) {
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
      <span className="min-w-0">
        <span className="font-semibold">{bill.tableLabel}</span>
        <span className="block text-xs text-muted-foreground">
          {`${bill.billCode} · ca ${fmtBusinessDate(bill.businessDate)}`}
        </span>
      </span>
      <span className="font-semibold tabular-nums">{formatVnd(bill.totalVnd)}</span>
    </span>
  )
}

/** Bill tổng: từng bill thuộc bàn nào, rồi tổng. Dùng cả lúc vừa thu xong và lúc xem lại để huỷ. */
export function GroupReceipt({ group }: { group: BillGroup }) {
  return (
    <div className="grid gap-3">
      <ul className="grid gap-2" aria-label="Các bill trong lần thu">
        {group.bills.map((bill) => (
          <li key={bill.billId} className="flex border-b border-border pb-2 text-sm">
            <BillText bill={bill} />
          </li>
        ))}
      </ul>
      <MoneyLines
        rows={[
          { label: `Tổng ${group.bills.length} bill`, amountVnd: group.totalVnd, strong: true },
          ...(group.refundedVnd
            ? [
                { label: "Đã hoàn món", amountVnd: -group.refundedVnd },
                { label: "Khách còn trả", amountVnd: group.totalVnd - group.refundedVnd },
              ]
            : []),
          ...(group.tenderedVnd === null
            ? []
            : [
                { label: "Khách đưa", amountVnd: group.tenderedVnd },
                { label: "Tiền thối", amountVnd: group.changeVnd },
              ]),
          ...(group.overpaidVnd ? [{ label: "Trả lại tiền chuyển thừa", amountVnd: group.overpaidVnd }] : []),
        ]}
      />
      <Notice>
        {`${METHOD_TEXT[group.method]}${group.receivingAccount === "BACKUP" ? " (tài khoản dự phòng)" : ""}${group.cardReference ? ` ${group.cardReference}` : ""} · ${fmtTime(new Date(group.collectedAt))} · ${group.collectedBy}`}
      </Notice>
    </div>
  )
}

function Collect({
  billIds,
  onBack,
  onDone,
}: {
  billIds: readonly number[]
  onBack: () => void
  onDone: (group: BillGroup) => void
}) {
  const query = useQuery({
    queryKey: ["group-preview", ...billIds],
    queryFn: () => fetchGroupPreview(billIds),
    retry: false,
  })
  return (
    <Panel
      title={`Thu chung ${billIds.length} bill`}
      actions={
        <Button type="button" variant="outline" className="h-11" onClick={onBack}>
          Chọn lại
        </Button>
      }
    >
      <Loaded query={query}>{(preview) => <CollectForm preview={preview} onDone={onDone} />}</Loaded>
    </Panel>
  )
}

const METHODS: readonly GroupMethod[] = ["CASH", "BANK_TRANSFER", "CARD"]
const ACCOUNT_OPTIONS: { value: ReceivingAccount; label: string }[] = [
  { value: "PRIMARY", label: "Tài khoản chính" },
  { value: "BACKUP", label: "Tài khoản dự phòng" },
]

function CollectForm({ preview, onDone }: { preview: GroupPreview; onDone: (group: BillGroup) => void }) {
  const features = usePaymentFeatures()
  const [method, setMethod] = useState<GroupMethod>("CASH")
  const [tenderedVnd, setTenderedVnd] = useState<number | null>(null)
  const [account, setAccount] = useState<ReceivingAccount>(preview.qr || !preview.backupQr ? "PRIMARY" : "BACKUP")
  const [cardReference, setCardReference] = useState("")
  const [observed, setObserved] = useState(false)
  const [proof, setProof] = useState(EMPTY_TRANSFER_PROOF)
  const [keepSeated, setKeepSeated] = useState(true)
  const hasSplit = preview.bills.some((bill) => bill.isSplit)
  const action = useMoneyAction(collectGroup, (group) => {
    toast.success(`Đã thu ${formatVnd(group.totalVnd)} cho ${group.bills.length} bill.`)
    onDone(group)
  })
  const { totalVnd } = preview
  const qr = account === "BACKUP" ? preview.backupQr : preview.qr
  const withProof = features.transferProof || features.cashDrawer
  const changeVnd = tenderedVnd === null ? 0 : tenderedVnd - totalVnd
  const issue =
    method === "CASH"
      ? tenderedVnd === null
        ? "Nhập số tiền khách đưa."
        : changeVnd < 0
          ? `Còn thiếu ${formatVnd(-changeVnd)}.`
          : null
      : method === "CARD"
        ? cardReferenceIssue(cardReference)
        : !qr
          ? "Quán chưa khai tài khoản nhận tiền. Hãy thu tiền mặt."
          : !observed
            ? "Tích khi đã thấy tiền về tài khoản."
            : withProof
              ? transferProofIssue(proof, totalVnd, features.transferProof)
              : null

  const submit = () =>
    action.submit({
      billIds: preview.bills.map((bill) => bill.billId),
      expectedTotalVnd: totalVnd,
      method,
      ...(hasSplit ? { keepSeated } : {}),
      ...(method === "CASH"
        ? { tenderedAmountVnd: tenderedVnd ?? 0 }
        : method === "CARD"
          ? { cardReference: cardReference.trim() }
          : { account, observedTransfer: observed, ...(withProof ? transferProofOptions(proof) : {}) }),
    })

  return (
    <div className="grid gap-4">
      <ul className="grid gap-2">
        {preview.bills.map((bill) => (
          <li key={bill.billId} className="flex border-b border-border pb-2 text-sm">
            <BillText bill={bill} />
          </li>
        ))}
      </ul>
      <p className="flex flex-wrap items-baseline justify-between gap-3 font-semibold">
        Khách cần trả
        <span className="text-2xl tabular-nums">{formatVnd(totalVnd)}</span>
      </p>
      <Choice
        label="Khách trả bằng"
        options={METHODS.filter((value) => value !== "CARD" || features.card).map((value) => ({
          value,
          label: METHOD_TEXT[value],
        }))}
        value={method}
        onChange={setMethod}
      />
      {method === "CASH" ? (
        <>
          <MoneyField id="group-tendered" label="Khách đưa" value={tenderedVnd} onChange={setTenderedVnd} />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" className="h-11" onClick={() => setTenderedVnd(totalVnd)}>
              Khách đưa đủ
            </Button>
            {changeVnd > 0 ? <span className="font-semibold">{`Tiền thối ${formatVnd(changeVnd)}`}</span> : null}
          </div>
        </>
      ) : method === "CARD" ? (
        <CardReferenceField id="group-card" value={cardReference} onChange={setCardReference} />
      ) : (
        <>
          {preview.qr && preview.backupQr ? (
            <Choice label="Tài khoản nhận tiền" options={ACCOUNT_OPTIONS} value={account} onChange={setAccount} />
          ) : null}
          {qr ? (
            // `pay-root`: ô QR và ô lưu ảnh dùng chung kiểu với màn thu từng bill.
            // Bỏ nền và chiều cao của nó: ở đây chỉ là một mảng trong thẻ, không phải cả trang.
            <div
              className="pay-root grid justify-items-start gap-3"
              style={{ background: "transparent", minHeight: 0 }}
            >
              <BillQrBox
                qr={qr}
                size={250}
                label={`Mã QR chuyển khoản ${formatVnd(totalVnd)}, nội dung ${qr.transferNote}`}
              />
              <Notice>{`Nội dung: ${qr.transferNote}. Khách quét mã này, không quét mã in trên từng bill.`}</Notice>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={observed} onChange={(event) => setObserved(event.target.checked)} />
                {`Tôi đã thấy ${formatVnd(totalVnd)} về tài khoản quán.`}
              </label>
              {withProof ? (
                <TransferProofFields
                  billId={preview.bills[0].billId}
                  dueVnd={totalVnd}
                  photoRequired={features.transferProof}
                  state={proof}
                  onChange={setProof}
                />
              ) : null}
            </div>
          ) : null}
        </>
      )}
      {hasSplit ? (
        <div className="pay-root" style={{ background: "transparent", minHeight: 0 }}>
          <SeatedChoice
            label="Thu xong, bàn có bill tách"
            keepSeated={keepSeated}
            disabled={action.busy}
            onChange={setKeepSeated}
          />
        </div>
      ) : null}
      {issue ? <Notice>{issue}</Notice> : null}
      {action.error ? <Notice alert>{action.error}</Notice> : null}
      <SubmitButton busy={action.busy} disabled={issue !== null} onClick={submit}>
        {`Đã nhận ${formatVnd(totalVnd)}`}
      </SubmitButton>
    </div>
  )
}
