/** Đợt 4 — hoàn tiền từng món trên bill đã thu: chọn món và đọc lại một lần hoàn. Luật tiền nằm ở máy chủ. */
import { needsMismatchConfirm } from "@/features/leader/return-kind"
import { fmtTime } from "@/lib/time"
import {
  formatVnd,
  REFUND_SHORT_TEXT,
  type BillRefund,
  type RefundItemInput,
  type RefundKind,
  type RefundMethod,
  type RefundOptionItem,
  type SettledBill,
} from "@/services/payment"

/** Món đang ra sao, và quán xử lý thế nào sau khi trả tiền. */
export const REFUND_KIND_TEXT: Record<RefundKind, { label: string; effect: string }> = {
  NOT_MADE: { label: "Chưa pha", effect: "Hoàn tiền, không tính hao hụt." },
  UNOPENED: { label: "Chai còn nguyên", effect: "Hoàn tiền, cất chai về kho." },
  VENUE_FAULT: { label: "Lỗi của quán", effect: "Hoàn tiền và ghi hao hụt." },
}

/** Khác `REFUND_TEXT` của huỷ bill: hoàn một món chỉ bớt nợ chứ không xoá cả khoản. */
export const itemRefundMethodText = (method: RefundMethod) =>
  method === "DEBT_CANCEL" ? "Giảm khoản nợ" : REFUND_SHORT_TEXT[method]

/** Không có "Đã pha hoặc đã mở": món đó khách vẫn trả tiền nên không hoàn. */
export const refundKindsFor = (unitCode: string): RefundKind[] =>
  unitCode === "BOTTLE" ? ["NOT_MADE", "UNOPENED", "VENUE_FAULT"] : ["NOT_MADE", "VENUE_FAULT"]

export interface RefundPick {
  quantity: number
  returnKind?: RefundKind
  confirmMismatch: boolean
}

/** Quầy đã nhận món mà đang chọn "Chưa pha". */
export const pickNeedsConfirm = (item: RefundOptionItem, pick: RefundPick) =>
  needsMismatchConfirm(pick.returnKind, [item.ticketStatus])

/** Phần gửi máy chủ; `null` khi chưa chọn món nào, hoặc còn món chưa chọn đủ. */
export function refundItemsOf(
  items: readonly RefundOptionItem[],
  picks: Readonly<Record<number, RefundPick>>,
): RefundItemInput[] | null {
  const chosen: RefundItemInput[] = []
  for (const item of items) {
    const pick = picks[item.orderLineId]
    const quantity = Math.min(pick?.quantity ?? 0, item.quantity)
    if (!pick || quantity <= 0) continue
    const mismatch = pickNeedsConfirm(item, pick)
    if (!pick.returnKind || (mismatch && !pick.confirmMismatch)) return null
    chosen.push({
      orderLineId: item.orderLineId,
      quantity,
      returnKind: pick.returnKind,
      ...(mismatch ? { confirmMismatch: true } : {}),
    })
  }
  return chosen.length ? chosen : null
}

export const refundedItemsText = (
  items: readonly Pick<BillRefund["items"][number], "itemName" | "variantDisplayName" | "quantity">[],
) => items.map((item) => `${item.quantity} ${item.itemName} (${item.variantDisplayName})`).join(", ")

/** Món gì, bao nhiêu tiền, cách nào, lúc nào, ai, vì sao. */
export const refundText = (refund: BillRefund) =>
  `Hoàn ${refundedItemsText(refund.items)}, ${formatVnd(refund.amountVnd)}, ${itemRefundMethodText(refund.method).toLowerCase()} · ${fmtTime(new Date(refund.refundedAt))} · ${refund.refundedBy}. ${refund.reason}`

/** Khách còn trả bao nhiêu trên bill này. */
export const keptVnd = (bill: Pick<SettledBill, "totalVnd" | "refundedVnd">) => bill.totalVnd - (bill.refundedVnd ?? 0)
