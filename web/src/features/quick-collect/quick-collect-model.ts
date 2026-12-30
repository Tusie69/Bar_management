/** Luật của màn thu một màn: thu tờ nào, nút giữ ghi gì, và khi nào khóa. */
import {
  evaluateCashInput,
  formatVnd,
  isCollectionLocked,
  isMerged,
  type PayBill,
  type PreviewBill,
  type SessionBills,
} from "@/services/payment"

export type QuickMethod = "CASH" | "TRANSFER" | "OTHER"

export type CollectTarget =
  /** Tờ chưa thu cũ nhất, và còn bao nhiêu tờ phải thu sau nó. */
  | { kind: "bill"; bill: PayBill; later: number }
  /** Món chưa lên hóa đơn: phải xuất rồi mới thu. */
  | { kind: "unbilled"; preview: PreviewBill }
  | { kind: "empty"; reason: string }

const unpaidBills = (session: SessionBills) =>
  session.bills.filter((bill) => (bill.billStatus ?? bill.status) !== "PAID")

/** Bill đang nằm trong bill gộp thì thu ở tờ chung, nên không tính là tờ phải thu ở đây. */
const payableBills = (session: SessionBills) => unpaidBills(session).filter((bill) => !isMerged(bill))

/** Thu xong tờ này có ở lại thu tờ kế không. Tờ tách là khách về trước, phần còn lại để khách ở lại trả sau. */
export const hasNextBill = (target: CollectTarget | null): boolean =>
  target?.kind === "bill" && target.later > 0 && !target.bill.isSplit

/** Có cần tải tờ tạm tính không. */
export function needsPreview(session: SessionBills | undefined): boolean {
  return Boolean(session && session.unbilledLineCount > 0 && payableBills(session).length === 0)
}

/** Thu gì ngay bây giờ; `null` khi chưa tải xong, lúc đó không được hiện số tiền nào. */
export function collectTarget(
  session: SessionBills | undefined,
  preview: PreviewBill | undefined,
  /** Tờ người thu đang mở; vắng, hoặc tờ đó đã thu, thì lấy tờ cũ nhất. */
  billCode?: string | null,
): CollectTarget | null {
  if (!session) return null
  const payable = payableBills(session)
  const bill = payable.find((item) => item.billCode === billCode) ?? payable[0]
  if (bill) return { kind: "bill", bill, later: payable.length - 1 + (session.unbilledLineCount > 0 ? 1 : 0) }
  if (session.unbilledLineCount === 0 && unpaidBills(session).length > 0)
    return { kind: "empty", reason: "Đã gộp, thu ở bill gộp" }
  if (session.unbilledLineCount === 0)
    return { kind: "empty", reason: session.bills.length ? "Đã thu hết, chưa có món mới" : "Chưa có món" }
  if (!preview) return null
  return preview.dueVnd > 0 ? { kind: "unbilled", preview } : { kind: "empty", reason: "Chưa có món" }
}

export const targetDueVnd = (target: CollectTarget | null): number | null =>
  target?.kind === "bill" ? target.bill.dueVnd : target?.kind === "unbilled" ? target.preview.dueVnd : null

/** Lý do chưa thu được, chưa kể tiền khách đưa; `null` khi thu được. */
export function targetLock(target: CollectTarget | null): string | null {
  if (!target) return "Đang tải số tiền…"
  if (target.kind === "empty") return target.reason
  if (target.kind === "unbilled") return null
  if (target.bill.needsRecalculation) return "Tính lại bill trước"
  return isCollectionLocked(target.bill) ? "Bill này không thu được nữa" : null
}

export function holdLabel(method: Exclude<QuickMethod, "OTHER">, dueVnd: number): string {
  return method === "CASH" ? `Giữ để thu ${formatVnd(dueVnd)}` : `Giữ khi đã thấy ${formatVnd(dueVnd)} về`
}

/** Lý do khóa vì tiền khách đưa. */
export function cashLock(dueVnd: number, givenVnd: number | null): string | null {
  const result = evaluateCashInput(dueVnd, givenVnd)
  if (result.state === "idle") return "Chọn số tiền khách đưa"
  return result.state === "short" ? `Còn thiếu ${formatVnd(result.shortVnd)}` : null
}

export function collectedMessage(input: { dueVnd: number; place: string; changeVnd: number }): string {
  const change = input.changeVnd > 0 ? ` · thối ${formatVnd(input.changeVnd)}` : ""
  return `Đã thu ${formatVnd(input.dueVnd)} · ${input.place}${change}`
}

export const placeName = (place: { code: string; tables: readonly string[] }): string =>
  place.tables.length ? place.tables.join(" + ") : place.code
