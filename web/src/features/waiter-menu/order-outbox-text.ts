/** Chữ của các dòng báo đơn chờ gửi. */
import type { CartLine } from "./cart-model"
import { fmtTime } from "@/lib/time"
import { ORDER_WAIT_MS, type PendingOrder, type SentOrder } from "./order-outbox"
import { refusalReason } from "./order-refusal"

const quantity = (lines: readonly CartLine[]) => lines.reduce((total, line) => total + line.quantity, 0)

export function listLines(lines: readonly CartLine[]): string {
  return lines
    .map(
      (line) =>
        `${line.quantity}× ${line.itemName} (${[line.variantDisplayName, line.note].filter(Boolean).join(" · ")})`,
    )
    .join(", ")
}

export function waitingText(entry: PendingOrder, now: number): string {
  const seconds = Math.min(Math.ceil((entry.pressedAt + ORDER_WAIT_MS - now) / 1000), ORDER_WAIT_MS / 1000)
  const when = seconds > 0 ? `gửi sau ${seconds} giây` : "đang gửi"
  return `${entry.place} · ${quantity(entry.lines)} món, ${when}`
}

/** Dòng báo khi máy chủ đã nhận đơn. Đơn chờ leader chưa xuống quầy, nên không được nói "đã lên đơn". */
export function sentText(place: string, order: SentOrder): string {
  const what = order.orderId === null ? "Đã gửi, chờ leader duyệt" : "Đã lên đơn cho"
  return `${what}${order.orderId === null ? ":" : ""} ${place} · ${fmtTime(new Date(order.submittedAt))}`
}

/** Đơn cần nhân viên để mắt: bị từ chối, chưa rõ, để quá lâu. Đang gửi lại một đơn chưa rõ vẫn tính. */
export function needsAttention(entry: PendingOrder): boolean {
  return entry.status !== "waiting" && (entry.status !== "sending" || entry.unsure)
}

/** Bàn nào của máy này còn đơn chưa xuống quầy. */
export function unsentVisitIds(entries: readonly PendingOrder[]): Set<number> {
  return new Set(entries.filter(needsAttention).map((entry) => entry.visitId))
}

export type OutboxAction = "open" | "retry" | "send" | "drop" | "dismiss"

export interface OutboxLine {
  title: string
  detail: string
  actions: OutboxAction[]
}

export const OUTBOX_ACTION_LABEL: Record<OutboxAction, string> = {
  open: "Mở giỏ",
  retry: "Gửi lại",
  send: "Gửi",
  drop: "Bỏ",
  dismiss: "Đã biết",
}

export function outboxLine(entry: PendingOrder): OutboxLine {
  const what = `${entry.place} · ${quantity(entry.lines)} món`
  if (entry.status === "refused" && entry.refusal) {
    const reason = refusalReason(entry.refusal, entry.lines)
    return entry.refusal.orderable
      ? { title: `${what} CHƯA GỬI`, detail: reason, actions: ["open"] }
      : { title: `${what} CHƯA GỬI`, detail: `${reason} Chưa gửi: ${listLines(entry.lines)}`, actions: ["dismiss"] }
  }
  if (entry.status === "stale") {
    return entry.unsure
      ? {
          title: `${what}, chưa rõ đã gửi chưa`,
          detail: "Đã quá 2 phút. Gửi lại không thành hai đơn.",
          actions: ["drop", "send"],
        }
      : { title: `${what} CHƯA GỬI`, detail: "Đã để quá 2 phút. Khách còn gọi thì bấm Gửi.", actions: ["drop", "send"] }
  }
  return {
    title: `${what}, chưa rõ đã gửi chưa`,
    detail: entry.status === "sending" ? "Đang gửi lại…" : "Mất mạng hoặc máy chủ chậm. Có mạng lại sẽ tự gửi.",
    actions: ["retry"],
  }
}
