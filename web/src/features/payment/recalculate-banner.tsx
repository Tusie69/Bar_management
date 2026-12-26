import { AlertTriangle } from "lucide-react"

/** Món trên bill vừa bị huỷ: số tiền cũ sai, phải xuất lại bill rồi mới thu. */
export function RecalculateBanner({
  billCode,
  busy,
  onRecalculate,
}: {
  billCode: string
  busy: boolean
  onRecalculate: () => void
}) {
  return (
    <div role="alert" className="pay-bn pay-bn-warn mb-4">
      <AlertTriangle className="pay-i" aria-hidden />
      <span>
        <b>{`Món trên bill ${billCode} vừa thay đổi`}</b>
        Có món đã huỷ sau khi xuất hóa đơn nên số tiền này không còn đúng. Tính lại rồi hãy thu.
        <span className="pay-bn-act">
          <button type="button" disabled={busy} onClick={onRecalculate} className="pay-btn pay-btn-p">
            {busy ? "Đang tính lại…" : "Tính lại bill"}
          </button>
        </span>
      </span>
    </div>
  )
}
