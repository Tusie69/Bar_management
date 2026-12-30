/** Đợt 4 — một bill trong lịch sử của bàn: bill thứ mấy, tách hay gộp, ai thu, lúc nào, cách nào, đã hoàn món gì. */
import { refundText } from "@/features/cashier-tools/refund-model"
import { fmtTime } from "@/lib/time"
import { METHOD_TEXT, type PayBill } from "@/services/payment"
import { tableText } from "./split-merge-model"

export function BillFacts({
  bill,
  bills,
  onOpenMerge,
}: {
  bill: PayBill
  bills: readonly PayBill[]
  onOpenMerge?: (mergeId: number) => void
}) {
  const index = bills.findIndex((other) => other.billCode === bill.billCode)
  if (index < 0) return null
  const { merge, settledPayment } = bill
  const collected = merge?.status === "COLLECTED" ? merge : null
  const facts = [
    `Bill thứ ${index + 1} của ${tableText(bill.code)}`,
    bill.isSplit ? `Bill tách${bill.splitNote ? `: ${bill.splitNote}` : ""}` : null,
    collected
      ? `Gộp lúc ${fmtTime(new Date(collected.mergedAt))} · ${collected.mergedBy}, ${tableText(collected.payerTableLabel)} trả`
      : null,
    bill.paidAt
      ? ["Thu lúc " + bill.paidAt, bill.paidBy, settledPayment && METHOD_TEXT[settledPayment.method]]
          .filter(Boolean)
          .join(" · ")
      : null,
    ...(bill.refunds ?? []).map(refundText),
  ].filter(Boolean)
  return (
    <div className="sm-facts">
      <ul aria-label={`Thông tin bill ${bill.billCode}`}>
        {facts.map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>
      {collected && onOpenMerge ? (
        <button type="button" className="pay-btn pay-btn-s" onClick={() => onOpenMerge(collected.id)}>
          Mở bill gộp
        </button>
      ) : null}
    </div>
  )
}
