/** Chọn cách trả, số tiền khách đưa, tiền thối, và nút giữ. Dùng cho một bàn và cho Thu chung. */
import { Info, WifiOff } from "lucide-react"
import { useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"
import {
  evaluateCashInput,
  formatNumberVnd,
  formatVnd,
  parseCashInputDigits,
  quickCashAmounts,
  type PayBillQr,
  type PaymentFeatures,
  type ReceivingAccount,
} from "@/services/payment"
import { BillQrBox } from "../payment/bill-pane"
import {
  EMPTY_TRANSFER_PROOF,
  TransferProofFields,
  transferProofIssue,
  transferProofOptions,
} from "../payment/transfer-proofs"
import type { CollectInput } from "./collector"
import { HoldButton } from "./hold-button"
import { cashLock, holdLabel, type QuickMethod } from "./quick-collect-model"

/** Hóa đơn đã có, đủ để vẽ mã QR. `qr` vắng là bản mô phỏng; `null` là quán chưa khai tài khoản. */
export interface TransferTarget {
  billId: number | undefined
  note: string
  qr: PayBillQr | null | undefined
  backupQr: PayBillQr | null | undefined
}

export function MoneyPanel({
  dueVnd,
  lock,
  busy,
  offline,
  method,
  onMethod,
  transfer,
  features,
  other,
  notice,
  onCollect,
}: {
  dueVnd: number
  /** Lý do khóa không liên quan tới tiền khách đưa. */
  lock: string | null
  busy: boolean
  offline: boolean
  method: QuickMethod
  onMethod: (method: QuickMethod) => void
  /** `null` khi chưa xuất hóa đơn. */
  transfer: TransferTarget | null
  features: Pick<PaymentFeatures, "transferProof" | "cashDrawer">
  /** Nội dung của nút Khác; `null` thì không có nút đó. */
  other: ReactNode
  /** Lỗi của lần giữ vừa rồi, nằm ngay trên nút. */
  notice?: ReactNode
  onCollect: (input: CollectInput) => void
}) {
  // Số khách đưa gắn với tổng lúc chọn: tổng đổi thì phải chọn lại.
  const [tendered, setTendered] = useState<{ dueVnd: number; vnd: number | null } | null>(null)
  const [typing, setTyping] = useState(false)
  const [picked, setPicked] = useState<ReceivingAccount | null>(null)
  const [proof, setProof] = useState(EMPTY_TRANSFER_PROOF)
  const givenVnd = tendered?.dueVnd === dueVnd ? tendered.vnd : null
  const give = (vnd: number | null) => setTendered({ dueVnd, vnd })
  const result = evaluateCashInput(dueVnd, givenVnd)

  const account = picked ?? (transfer?.qr === null && transfer.backupQr ? "BACKUP" : "PRIMARY")
  const qr = account === "BACKUP" ? transfer?.backupQr : transfer?.qr
  const withProof = (features.transferProof || features.cashDrawer) && transfer?.billId !== undefined
  const transferLock = !transfer
    ? "Đang xuất hóa đơn…"
    : qr === null
      ? "Quán chưa khai tài khoản nhận tiền"
      : withProof
        ? transferProofIssue(proof, dueVnd, features.transferProof)
        : null
  const frozen = lock !== null || busy

  const methods: { value: QuickMethod; label: string; disabled?: boolean }[] = [
    { value: "CASH", label: "Tiền mặt" },
    { value: "TRANSFER", label: "Chuyển khoản", disabled: offline },
    ...(other ? [{ value: "OTHER" as const, label: "Khác", disabled: offline }] : []),
  ]

  return (
    <>
      <div className="qc-body">
        <div role="group" aria-label="Khách trả bằng" className="pay-seg qc-methods">
          {methods.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={method === option.value}
              disabled={frozen || option.disabled}
              onClick={() => onMethod(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {offline ? (
          <p className="pay-hint">
            <WifiOff className="pay-i sm" aria-hidden />
            <span>Mất mạng. Chuyển khoản cần mạng để tạo mã QR.</span>
          </p>
        ) : null}

        {method === "CASH" ? (
          <>
            <div role="group" aria-label="Khách đưa" className="qc-cash">
              {quickCashAmounts(dueVnd).map((amount) => (
                <button
                  key={amount}
                  type="button"
                  disabled={frozen}
                  aria-pressed={!typing && givenVnd === amount}
                  className="pay-chip qc-chip"
                  onClick={() => {
                    setTyping(false)
                    give(amount)
                  }}
                >
                  <b>{amount === dueVnd ? "Vừa đủ" : formatNumberVnd(amount)}</b>
                  {amount > dueVnd ? <small>{`thối ${formatNumberVnd(amount - dueVnd)}`}</small> : null}
                </button>
              ))}
              {typing ? (
                <div className="pay-money-in qc-other">
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    autoFocus
                    placeholder="0"
                    aria-label="Số tiền khách đưa"
                    disabled={frozen}
                    value={givenVnd === null ? "" : formatNumberVnd(givenVnd)}
                    onChange={(event) => give(parseCashInputDigits(event.target.value))}
                  />
                  <span aria-hidden className="pay-cur">
                    đ
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={frozen}
                  className="pay-chip qc-chip qc-other"
                  onClick={() => {
                    setTyping(true)
                    give(null)
                  }}
                >
                  <b>Số khác</b>
                </button>
              )}
            </div>
          </>
        ) : null}

        {method === "TRANSFER" && transfer ? (
          <div className="qc-transfer">
            {transfer.qr && transfer.backupQr ? (
              <div role="group" aria-label="Tài khoản nhận tiền" className="pay-seg">
                {(["PRIMARY", "BACKUP"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={account === value}
                    disabled={frozen}
                    onClick={() => setPicked(value)}
                  >
                    {value === "PRIMARY" ? "Tài khoản chính" : "Tài khoản dự phòng"}
                  </button>
                ))}
              </div>
            ) : null}
            {qr === null ? (
              <p role="alert" className="pay-hint">
                <Info className="pay-i sm" aria-hidden />
                <span>Quán chưa khai tài khoản nhận tiền. Hãy thu Tiền mặt.</span>
              </p>
            ) : (
              <>
                <BillQrBox
                  qr={qr}
                  size={220}
                  label={`Mã QR chuyển khoản ${formatVnd(dueVnd)}, nội dung ${qr?.transferNote ?? transfer.note}`}
                />
                <p className="qc-note">{`Nội dung: ${qr?.transferNote ?? transfer.note}`}</p>
                {account === "BACKUP" ? (
                  <p className="qc-note">Khách phải quét mã trên màn hình này, không quét mã in trên bill.</p>
                ) : null}
              </>
            )}
            {withProof && qr !== null ? (
              <TransferProofFields
                billId={transfer.billId!}
                dueVnd={dueVnd}
                photoRequired={features.transferProof}
                state={proof}
                onChange={setProof}
              />
            ) : null}
          </div>
        ) : null}

        {method === "OTHER" ? other : null}
      </div>

      <div className="qc-foot">
        {notice}
        {method === "CASH" ? (
          <p role="status" aria-live="polite" className={cn("qc-change", result.state === "short" && "short")}>
            <span>{result.state === "short" ? "Còn thiếu" : "Thối lại khách"}</span>
            <b className="tnum">
              {result.state === "short"
                ? formatVnd(result.shortVnd)
                : result.state === "change"
                  ? formatVnd(result.changeVnd)
                  : result.state === "exact"
                    ? "0đ"
                    : "—"}
            </b>
          </p>
        ) : null}
        {method === "OTHER" ? null : (
          <HoldButton
            label={holdLabel(method, dueVnd)}
            lock={lock ?? (method === "CASH" ? cashLock(dueVnd, givenVnd) : transferLock)}
            busy={busy}
            onHold={() => {
              if (method === "CASH") {
                if (givenVnd !== null) onCollect({ method, givenVnd })
                return
              }
              const options = {
                ...(account === "BACKUP" ? { account } : {}),
                ...(withProof ? transferProofOptions(proof) : {}),
              }
              onCollect({ method, ...(Object.keys(options).length ? { transfer: options } : {}) })
            }}
          />
        )}
      </div>
    </>
  )
}
