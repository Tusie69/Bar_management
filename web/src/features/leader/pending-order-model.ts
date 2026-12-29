/** Đợt 4 — luật của màn Đơn chờ. Hàm thuần, không biết React hay mạng. */
import type { ApprovePendingOrderBody, PendingOrderLine, PendingOrderView } from "./pending-order-api"

export const DROP_REASONS: readonly string[] = ["Hết món", "Khách đổi ý", "Gọi nhầm", "Gọi trùng"]
export const CANCEL_REASONS: readonly string[] = ["Khách không gọi", "Khách đổi ý", "Gọi nhầm bàn", "Gọi trùng đơn"]

/** Mốc giờ của máy chủ có thể đi trước đồng hồ máy một chút, nên không để ra số âm. */
export function waitingMinutes(since: string | Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 60_000))
}

export function waitingLabel(since: string | Date, now: Date): string {
  const minutes = waitingMinutes(since, now)
  return `Chờ leader · ${minutes < 1 ? "vừa gửi" : `${minutes} phút`}`
}

export function oldestFirst<T extends Pick<PendingOrderView, "id" | "submittedAt">>(orders: readonly T[]): T[] {
  return [...orders].sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt) || a.id - b.id)
}

export const zoneNames = (codes: readonly string[]): string =>
  codes.map((code) => (code === "BAR" ? "Quầy Bar" : `Khu ${code}`)).join(", ")

/** Chỉ những dòng leader đã giảm hoặc bỏ. Dòng vắng mặt là giữ nguyên. */
export type LineDecisions = Readonly<Record<number, { quantity: number; reason: string }>>

export function decideLine(
  decisions: LineDecisions,
  line: Pick<PendingOrderLine, "lineNo" | "quantity">,
  change: { quantity?: number; reason?: string },
): LineDecisions {
  const { [line.lineNo]: current = { quantity: line.quantity, reason: "" }, ...rest } = decisions
  const next = { ...current, ...change }
  next.quantity = Math.max(0, next.quantity)
  return next.quantity >= line.quantity ? rest : { ...rest, [line.lineNo]: next }
}

export interface PendingOrderReviewResult extends ApprovePendingOrderBody {
  totalVnd: number
  itemCount: number
  changed: boolean
  /** Câu nói vì sao chưa duyệt được; `null` là duyệt được. */
  blocker: string | null
}

export function reviewPendingOrder(order: PendingOrderView, decisions: LineDecisions): PendingOrderReviewResult {
  const soldOut = new Set(order.warnings.variants.map((variant) => variant.variantId))
  const newPrices = new Map(order.warnings.changes.map((change) => [change.variantId, change]))
  const kept = order.lines.map((line) => ({
    line,
    ...(decisions[line.lineNo] ?? { quantity: line.quantity, reason: "" }),
  }))
  const staying = kept.filter((entry) => entry.quantity > 0)
  const unavailable = staying.find((entry) => soldOut.has(entry.line.variantId))
  const unexplained = kept.find((entry) => entry.quantity < entry.line.quantity && !entry.reason.trim())
  const confirmedPrices = [...new Set(staying.map((entry) => entry.line.variantId))].flatMap((variantId) => {
    const change = newPrices.get(variantId)
    return change ? [{ variantId, priceId: change.currentPriceId, priceVersion: change.currentPriceVersion }] : []
  })
  return {
    lines: kept.map(({ line, quantity, reason }) => ({
      lineNo: line.lineNo,
      quantity,
      ...(quantity < line.quantity ? { reason: reason.trim() } : {}),
    })),
    ...(confirmedPrices.length ? { confirmedPrices } : {}),
    totalVnd: staying.reduce(
      (total, { line, quantity }) =>
        total + quantity * (newPrices.get(line.variantId)?.currentAmountVnd ?? line.unitPriceVnd),
      0,
    ),
    itemCount: staying.reduce((total, entry) => total + entry.quantity, 0),
    changed: Object.keys(decisions).length > 0,
    blocker: !staying.length
      ? "Đã bỏ hết món. Bấm Huỷ đơn."
      : unavailable
        ? `${unavailable.line.itemName} vừa hết. Bỏ món này rồi duyệt.`
        : unexplained
          ? `Chọn lý do bỏ bớt ${unexplained.line.itemName}.`
          : null,
  }
}
