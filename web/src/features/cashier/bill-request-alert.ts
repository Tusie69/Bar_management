/**
 * 26/12/2026 — Thu ngân biết ngay khi Phục vụ báo tính tiền: một tiếng báo và một dòng trong chuông.
 *
 * Suy từ danh sách phiên đang mở, không có endpoint thông báo riêng: bàn bỏ báo hay đã thu xong thì dòng đó tự mất.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react"
import { beep } from "@/features/preparation/preparation-audio"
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

/** `seen` là `null` ở lần tải đầu: mở màn khi đã có ba bàn báo thì không kêu dồn. */
export function freshRequests(
  seen: ReadonlySet<string> | null,
  sessions: readonly Asking[],
): { seen: Set<string>; fresh: string[] } {
  const keys = sessions.flatMap((s) => (s.billRequest ? [requestKey(s.visitId, s.billRequest)] : []))
  return { seen: new Set([...(seen ?? []), ...keys]), fresh: seen ? keys.filter((key) => !seen.has(key)) : [] }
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

const SOUND_KEY = "21gam.cashier-request-sound"
const SOUND_EVENT = "cashier-request-sound"
const PLAYED_KEY = "21gam.cashier-request-played"

/** Bật sẵn; tắt thì nhớ theo máy. */
export function useBillRequestSound(): { enabled: boolean; setEnabled(next: boolean): void } {
  const enabled = useSyncExternalStore(
    (changed) => {
      window.addEventListener("storage", changed)
      window.addEventListener(SOUND_EVENT, changed)
      return () => {
        window.removeEventListener("storage", changed)
        window.removeEventListener(SOUND_EVENT, changed)
      }
    },
    () => localStorage.getItem(SOUND_KEY) !== "off",
    () => true,
  )
  const setEnabled = useCallback((next: boolean) => {
    localStorage.setItem(SOUND_KEY, next ? "on" : "off")
    window.dispatchEvent(new Event(SOUND_EVENT))
  }, [])
  return { enabled, setEnabled }
}

let context: AudioContext | null = null

/** Trình duyệt (nhất là iPad) chỉ cho phát tiếng từ bộ phát đã được mở trong một lần chạm. */
function unlockSound(): void {
  if (typeof window.AudioContext !== "function") return
  context ??= new AudioContext()
  if (context.state !== "running") void context.resume().catch(() => undefined)
}

/** Mở Thu ngân ở hai tab thì một báo vẫn chỉ kêu một tiếng. */
async function playOnce(keys: readonly string[]): Promise<void> {
  const run = () => {
    if (context?.state !== "running") return
    const played = (localStorage.getItem(PLAYED_KEY) ?? "").split(",")
    const rest = keys.filter((key) => !played.includes(key))
    if (!rest.length) return
    localStorage.setItem(PLAYED_KEY, [...played, ...rest].slice(-50).join(","))
    beep(context)
  }
  if (navigator.locks) await navigator.locks.request(SOUND_EVENT, run)
  else run()
}

/** Kêu một tiếng khi có báo mới. `sessions` là `undefined` khi chưa tải xong. */
export function useBillRequestAlert(sessions: readonly PayBillSummary[] | undefined, enabled: boolean): void {
  const seen = useRef<Set<string> | null>(null)

  useEffect(() => {
    document.addEventListener("pointerdown", unlockSound)
    return () => document.removeEventListener("pointerdown", unlockSound)
  }, [])

  useEffect(() => {
    if (!sessions) return
    const next = freshRequests(seen.current, sessions)
    seen.current = next.seen
    if (enabled && next.fresh.length) void playOnce(next.fresh)
  }, [enabled, sessions])
}
