/**
 * 26/12/2026 — Thu ngân biết ngay khi Phục vụ báo tính tiền: một tiếng báo và một dòng trong chuông.
 *
 * Suy từ danh sách phiên đang mở, không có endpoint thông báo riêng: bàn bỏ báo hay đã thu xong thì dòng đó tự mất.
 */
import { useMemo } from "react"
import { freshKeys, useAlert, useAlertSound } from "@/features/preparation/alert-sound"
import { fmtTime } from "@/lib/time"
import type { PayBillSummary, PaymentNotification, VisitBillRequest } from "@/services/payment"

type Asking = Pick<PayBillSummary, "visitId" | "billRequest">

/** Giờ báo nằm trong khóa: bỏ báo rồi báo lại là một báo mới. */
const requestKey = (visitId: string, request: VisitBillRequest) => `ask-${visitId}-${Date.parse(request.requestedAt)}`

export const requestedMs = (session: Pick<PayBillSummary, "billRequest">): number =>
  session.billRequest ? Date.parse(session.billRequest.requestedAt) : Number.POSITIVE_INFINITY

/** "Lan báo tính tiền 21:40 · 3 phút". */
export function billRequestLine(request: VisitBillRequest, now: Date): string {
  const at = new Date(request.requestedAt)
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000)
  return `${request.byName} báo tính tiền ${fmtTime(at)} · ${minutes < 1 ? "vừa xong" : `${minutes} phút`}`
}

const requestKeys = (sessions: readonly Asking[]) =>
  sessions.flatMap((s) => (s.billRequest ? [requestKey(s.visitId, s.billRequest)] : []))

/** `seen` là `null` ở lần tải đầu: mở màn khi đã có ba bàn báo thì không kêu dồn. */
export function freshRequests(
  seen: ReadonlySet<string> | null,
  sessions: readonly Asking[],
): { seen: Set<string>; fresh: string[] } {
  return freshKeys(seen, requestKeys(sessions))
}

export function billRequestNotifications(sessions: readonly PayBillSummary[]): PaymentNotification[] {
  return sessions
    .filter((s) => s.billRequest)
    .sort((a, b) => requestedMs(a) - requestedMs(b))
    .map((s) => ({
      id: requestKey(s.visitId, s.billRequest!),
      type: "PAYMENT_REQUEST",
      title: `${s.tables.join(" + ") || s.code} muốn tính tiền`,
      text: `${s.billRequest!.byName} báo`,
      time: fmtTime(new Date(s.billRequest!.requestedAt)),
      occurredAt: s.billRequest!.requestedAt,
      visitId: s.visitId,
    }))
}

/* ------------------------------- tiếng báo ------------------------------- */

const SOUND = "cashier-request"

export const useBillRequestSound = () => useAlertSound(SOUND)

/** `sessions` là `undefined` khi chưa tải xong. */
export function useBillRequestAlert(sessions: readonly PayBillSummary[] | undefined, enabled: boolean): void {
  const keys = useMemo(() => sessions && requestKeys(sessions), [sessions])
  useAlert(SOUND, keys, enabled)
}
