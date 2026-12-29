/** Đợt 4 — luật màn hình của tách và gộp bill: chọn phần nào, hỏi khách còn ngồi lúc nào, bàn nào gộp được. */
import { fmtTime } from "@/lib/time"
import {
  formatVnd,
  isMerged,
  type BillMerge,
  type BillMergeRef,
  type PayBill,
  type PayBillSummary,
  type SessionBills,
  type SplitItem,
  type SplitSelection,
} from "@/services/payment"

/** Số phần trả ngay của từng dòng đơn; vắng là 0. */
export type Picks = Readonly<Record<number, number>>

/** Món vừa trả bớt hoặc vừa thu ở máy khác thì phần đã chọn hạ theo. */
export function clampPicks(items: readonly SplitItem[], picks: Picks): Picks {
  return Object.fromEntries(
    items.flatMap(({ orderLineId, quantity }) => {
      const picked = Math.min(picks[orderLineId] ?? 0, quantity)
      return picked > 0 ? [[orderLineId, picked]] : []
    }),
  )
}

export function selectionOf(items: readonly SplitItem[], picks: Picks): SplitSelection[] {
  return items.flatMap(({ orderLineId }) => {
    const quantity = picks[orderLineId] ?? 0
    return quantity > 0 ? [{ orderLineId, quantity }] : []
  })
}

/** Lý do chưa tách được; `null` khi tách được. */
export function splitIssue(items: readonly SplitItem[], picks: Picks): string | null {
  if (!selectionOf(items, picks).length) return "Chọn món khách trả trước."
  return items.every((item) => picks[item.orderLineId] === item.quantity)
    ? "Đã chọn hết món. Bỏ bớt món, hoặc thu cả bill."
    : null
}

export const roundingText = (extraVnd: number): string | null =>
  extraVnd === 0 ? null : `Tách bill làm tổng tăng ${formatVnd(extraVnd)} do làm tròn`

const isPaid = (bill: Pick<PayBill, "status" | "billStatus">) => (bill.billStatus ?? bill.status) === "PAID"

/** `ask`: thu bill này là bàn hết nợ, phải chọn. `held`: bàn còn món chưa thu nên vẫn giữ. `null`: bill thường. */
export type Seating = "ask" | "held" | null

export function seatingOf(bill: PayBill, session: Pick<SessionBills, "bills" | "unbilledLineCount">): Seating {
  if (!bill.isSplit || bill.lateCollection || isPaid(bill)) return null
  const others = session.bills.some((other) => other.billCode !== bill.billCode && !isPaid(other))
  return others || session.unbilledLineCount > 0 ? "held" : "ask"
}

/**
 * Điều gửi lên máy chủ. `held` vẫn gửi "còn ngồi": nếu máy khác vừa thu nốt phần kia thì bàn không tự trả khi chưa ai được hỏi.
 */
export const keepSeatedFor = (seating: Seating, chosen: boolean | null): boolean | undefined =>
  seating === null ? undefined : seating === "held" ? true : (chosen ?? true)

/** "bàn B6"; khách đứng thì giữ nguyên "Social · Nam". */
export const tableText = (label: string): string => (label.includes("·") ? label : `bàn ${label}`)

const clockText = (iso: string) => fmtTime(new Date(iso))

export function mergedText(merge: BillMergeRef, visitId: string): string {
  const time = clockText(merge.mergedAt)
  return String(merge.payerVisitId) === visitId
    ? `Bàn này trả chung bill gộp từ ${time}`
    : `Đã gộp vào bill ${tableText(merge.payerTableLabel)} lúc ${time}`
}

/** Bill gộp đang mở mà bàn này tham gia. */
export const openMergeOf = (session: Pick<SessionBills, "bills"> | undefined): BillMergeRef | undefined =>
  session?.bills.find(isMerged)?.merge

/** Có gì để tách hoặc gộp không: bàn còn món chưa thu và chưa ở bill gộp nào. */
export const billToolsFor = (session: SessionBills | undefined): boolean =>
  Boolean(session) &&
  !openMergeOf(session) &&
  (session!.unbilledLineCount > 0 || session!.bills.some((bill) => !isPaid(bill)))

export const mergeableSessions = (sessions: readonly PayBillSummary[], payerVisitId: string): PayBillSummary[] =>
  sessions.filter((session) => session.visitId !== payerVisitId && session.dueVnd > 0 && !session.merge)

export interface MergeSeat {
  visitId: number
  tableLabel: string
  newItemCount: number
  newTotalVnd: number
}

/** Bàn giữ lại sau khi thu bill gộp. Bàn còn món mới thì không ai được hỏi, nên luôn giữ dù món đó vừa thu hay trả ở máy khác. */
export const keptVisitIds = (seats: readonly MergeSeat[], chosen: readonly number[]): number[] =>
  seats.filter((seat) => seat.newItemCount > 0 || chosen.includes(seat.visitId)).map((seat) => seat.visitId)

/** Câu báo sau khi tính lại. Tờ tách giữ nguyên nghĩa là món trả đã trừ vào phần còn lại. */
export const recalculatedText = (before: string, next: Pick<PayBill, "billCode" | "dueVnd"> | null): string =>
  next === null
    ? `Mọi món trên bill ${before} đã huỷ, không còn gì để thu.`
    : next.billCode === before
      ? `Bill tách ${before} giữ nguyên. Món vừa trả đã trừ vào phần còn lại của bàn.`
      : `Đã thay bill ${before} bằng ${next.billCode}: ${formatVnd(next.dueVnd)}.`

/** Mỗi bàn một dòng, dù bàn có hai bill trong nhóm. */
export const mergeSeats = (merge: Pick<BillMerge, "parts">): MergeSeat[] => [
  ...new Map(
    merge.parts.map(({ visitId, tableLabel, newItemCount, newTotalVnd }) => [
      visitId,
      { visitId, tableLabel, newItemCount, newTotalVnd },
    ]),
  ).values(),
]
