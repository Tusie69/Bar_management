/** Đợt 3 — ảnh chuyển khoản lưu vào bill, lý do không chụp được, và phần khách chuyển thừa. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, Camera, Info } from "lucide-react"
import { useEffect, useId, useState } from "react"
import {
  addTransferProof,
  evaluateCashInput,
  fetchTransferProofImage,
  fetchTransferProofs,
  formatNumberVnd,
  formatVnd,
  parseCashInputDigits,
  type PayBill,
  type TransferOptions,
} from "@/services/payment"
import { shrinkProofImage } from "./proof-image"

const REASON_MIN = 3
const REASON_MAX = 200

export interface TransferProofState {
  proofCount: number
  /** `null` = đang chọn cách lưu ảnh. */
  skipReason: string | null
  /** `null` = khách chuyển đúng bằng bill. */
  receivedVnd: number | null
  overpaidOpen: boolean
}

export const EMPTY_TRANSFER_PROOF: TransferProofState = {
  proofCount: 0,
  skipReason: null,
  receivedVnd: null,
  overpaidOpen: false,
}

/** Việc còn thiếu trước khi được bấm Xác nhận; `null` khi đủ. */
export function transferProofIssue(state: TransferProofState, dueVnd: number, photoRequired = true): string | null {
  if (state.overpaidOpen) {
    if (state.receivedVnd === null) return "Nhập số tiền thấy trên tài khoản."
    if (state.receivedVnd < dueVnd) return "Khách chuyển chưa đủ. Chờ khách trả đủ rồi mới xác nhận."
  }
  if (!photoRequired || state.proofCount > 0) return null
  if (state.skipReason === null) return "Lưu ảnh chuyển khoản, hoặc ghi lý do không chụp được."
  return state.skipReason.trim().length < REASON_MIN ? "Ghi rõ lý do không chụp được ảnh." : null
}

export function transferProofOptions(state: TransferProofState): TransferOptions {
  return {
    ...(state.overpaidOpen && state.receivedVnd !== null ? { receivedAmountVnd: state.receivedVnd } : {}),
    ...(state.proofCount === 0 && state.skipReason ? { proofSkipReason: state.skipReason.trim() } : {}),
  }
}

const proofsKey = (billId: number) => ["payment-proofs", billId] as const

export function TransferProofFields({
  billId,
  dueVnd,
  photoRequired = true,
  state,
  onChange,
}: {
  billId: number
  dueVnd: number
  /** Quán chỉ bật két: vẫn khai được khách chuyển thừa, ảnh thì tuỳ. */
  photoRequired?: boolean
  state: TransferProofState
  onChange: (next: TransferProofState) => void
}) {
  const id = useId()
  const queryClient = useQueryClient()
  const stored = useQuery({ queryKey: proofsKey(billId), queryFn: () => fetchTransferProofs(billId) })
  const upload = useMutation({
    mutationFn: async (file: File) => addTransferProof(billId, await shrinkProofImage(file)),
    onSuccess: (proofs) => {
      queryClient.setQueryData(proofsKey(billId), proofs)
    },
  })
  const count = stored.data?.length ?? 0
  // Ảnh đã lưu từ lần mở trước, hoặc từ máy khác.
  useEffect(() => {
    if (count !== state.proofCount) onChange({ ...state, proofCount: count })
  }, [count, state, onChange])

  const issue = transferProofIssue(state, dueVnd, photoRequired)
  const overpaid = evaluateCashInput(dueVnd, state.receivedVnd)

  return (
    <div className="pay-proof">
      {count > 0 ? <ProofThumbnails billId={billId} proofIds={stored.data!.map((proof) => proof.id)} /> : null}
      <div className="pay-bn-act">
        <label htmlFor={`${id}-file`} className="pay-btn pay-btn-s pay-proof-pick" aria-disabled={upload.isPending}>
          {upload.isPending ? <span className="pay-spin" aria-hidden /> : <Camera className="pay-i sm" aria-hidden />}
          {upload.isPending ? "Đang lưu ảnh…" : count > 0 ? "Thêm ảnh" : "Chụp hoặc chọn ảnh chuyển khoản"}
        </label>
        <input
          id={`${id}-file`}
          type="file"
          accept="image/*"
          className="sr-only"
          disabled={upload.isPending}
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ""
            if (file) upload.mutate(file)
          }}
        />
        {count === 0 && photoRequired ? (
          <button
            type="button"
            className="pay-btn pay-btn-s"
            aria-expanded={state.skipReason !== null}
            onClick={() => onChange({ ...state, skipReason: state.skipReason === null ? "" : null })}
          >
            {state.skipReason === null ? "Không chụp được" : "Quay lại lưu ảnh"}
          </button>
        ) : null}
        <button
          type="button"
          className="pay-btn pay-btn-s"
          aria-expanded={state.overpaidOpen}
          onClick={() => onChange({ ...state, overpaidOpen: !state.overpaidOpen, receivedVnd: null })}
        >
          {state.overpaidOpen ? "Khách chuyển đúng số tiền" : "Khách chuyển thừa"}
        </button>
      </div>
      {upload.isError ? (
        <p role="alert" className="pay-hint">
          <AlertTriangle className="pay-i sm" aria-hidden />
          <span>{`Chưa lưu được ảnh. ${upload.error.message}`}</span>
        </p>
      ) : null}
      {count === 0 && state.skipReason !== null ? (
        <div className="pay-fld">
          <label htmlFor={`${id}-reason`}>Lý do không chụp được ảnh</label>
          <input
            id={`${id}-reason`}
            type="text"
            className="pay-text-in"
            maxLength={REASON_MAX}
            value={state.skipReason}
            onChange={(event) => onChange({ ...state, skipReason: event.target.value })}
          />
        </div>
      ) : null}
      {state.overpaidOpen ? (
        <div className="pay-fld">
          <label htmlFor={`${id}-received`}>Số tiền thấy trên tài khoản</label>
          <input
            id={`${id}-received`}
            type="text"
            inputMode="numeric"
            className="pay-text-in"
            value={state.receivedVnd === null ? "" : formatNumberVnd(state.receivedVnd)}
            onChange={(event) => onChange({ ...state, receivedVnd: parseCashInputDigits(event.target.value) })}
          />
          {overpaid.state === "change" ? (
            <small>{`Trả lại khách ${formatVnd(overpaid.changeVnd)} bằng tiền mặt.`}</small>
          ) : null}
        </div>
      ) : null}
      {issue ? (
        <p role="status" className="pay-hint">
          <Info className="pay-i sm" aria-hidden />
          <span>{issue}</span>
        </p>
      ) : null}
    </div>
  )
}

function ProofThumbnails({ billId, proofIds }: { billId: number; proofIds: readonly number[] }) {
  return (
    <div className="pay-proof-list">
      {proofIds.map((proofId, index) => (
        <ProofImage key={proofId} billId={billId} proofId={proofId} label={`Ảnh chuyển khoản ${index + 1}`} />
      ))}
    </div>
  )
}

/** Chạm để phóng to ngay tại chỗ; không mở trang riêng nên không có địa chỉ ảnh nào để gửi đi. */
function ProofImage({ billId, proofId, label }: { billId: number; proofId: number; label: string }) {
  const [large, setLarge] = useState(false)
  const image = useQuery({
    queryKey: ["payment-proof-image", billId, proofId],
    queryFn: () => fetchTransferProofImage(billId, proofId),
    staleTime: Infinity,
    gcTime: 60_000,
  })
  if (image.isError) return <span className="pay-hint">Không mở được ảnh.</span>
  if (!image.data) return <span className="pay-sk" style={{ width: 72, height: 96 }} aria-label="Đang tải ảnh" />
  return (
    <button
      type="button"
      className={large ? "pay-proof-img large" : "pay-proof-img"}
      aria-label={large ? `Thu nhỏ ${label}` : `Phóng to ${label}`}
      onClick={() => setLarge((value) => !value)}
    >
      <img src={image.data} alt={label} />
    </button>
  )
}

export function TransferProofGallery({ billId }: { billId: number }) {
  const proofs = useQuery({ queryKey: proofsKey(billId), queryFn: () => fetchTransferProofs(billId) })
  if (proofs.isError) return <p className="pay-hint">Không tải được ảnh chuyển khoản.</p>
  if (!proofs.data) return <p className="pay-hint">Đang tải ảnh chuyển khoản…</p>
  if (!proofs.data.length) return <p className="pay-hint">Bill này không có ảnh chuyển khoản.</p>
  return <ProofThumbnails billId={billId} proofIds={proofs.data.map((proof) => proof.id)} />
}

/** Bill đã thu bằng cách nào: tài khoản nhận và ảnh chuyển khoản, mã giao dịch thẻ, hoặc ghi nợ. */
export function SettledPaymentNote({ bill }: { bill: PayBill }) {
  const [open, setOpen] = useState(false)
  const payment = bill.settledPayment
  if (payment?.method === "CARD" || payment?.method === "CREDIT") {
    return (
      <p className="pay-bn pay-bn-closed mb-4">
        <Info className="pay-i" aria-hidden />
        <span>
          <b>{`Bill ${bill.billCode} ${payment.method === "CARD" ? "đã thu bằng thẻ" : "đã ghi nợ"}`}</b>
          {payment.cardReference ? `Mã giao dịch ${payment.cardReference}` : null}
        </span>
      </p>
    )
  }
  if (!payment || payment.method !== "BANK_TRANSFER" || payment.receivingAccount === null) return null
  const facts = [
    payment.receivingAccount === "BACKUP" ? "Tài khoản dự phòng" : "Tài khoản chính",
    payment.accountNumberMasked,
    payment.overpaidVnd ? `trả lại ${formatVnd(payment.overpaidVnd)} tiền mặt vì khách chuyển thừa` : null,
    payment.proofSkipReason ? `không có ảnh: ${payment.proofSkipReason}` : null,
  ].filter(Boolean)
  return (
    <div className="pay-bn pay-bn-closed mb-4">
      <Info className="pay-i" aria-hidden />
      <span>
        <b>{`Bill ${bill.billCode} đã thu chuyển khoản`}</b>
        {facts.join(" · ")}
        {payment.proofCount > 0 && bill.billId !== undefined ? (
          <span className="pay-bn-act">
            <button type="button" className="pay-btn pay-btn-s" onClick={() => setOpen((value) => !value)}>
              {open ? "Ẩn ảnh" : `Xem ảnh chuyển khoản (${payment.proofCount})`}
            </button>
          </span>
        ) : null}
        {open ? <TransferProofGallery billId={bill.billId!} /> : null}
      </span>
    </div>
  )
}
