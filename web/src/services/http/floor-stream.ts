/**
 * §10 — push channel for the floor, so a merge or a split on one device reaches
 * every other open device in well under two seconds without an F5.
 *
 * The frame carries only the venue's change cursor. It says "your snapshot is
 * stale", never what changed, so:
 *   - no customer data travels over the stream (db09),
 *   - an out-of-order or replayed frame cannot overwrite newer state, because the
 *     client refetches the authoritative projection instead of patching,
 *   - a frame older than one already seen is dropped by the cursor check.
 *
 * On reconnect (the client reconnects itself with backoff after a drop) EventSource replays nothing, so the listener fires once with the
 * current cursor and the client re-reads the projection from the server. The
 * 15-second poll in use-data.ts stays as the fallback for a blocked stream.
 */
import type { ChangeEvent } from "@/domain/models"
import { isSessionEndCode, type SessionEndCode } from "@/domain/session-end"

export interface FloorStreamHandle {
  close: () => void
}

interface FloorFrame {
  venueId?: number
  changeSeq?: string | number | null
}

function parseFrame(data: string): FloorFrame | null {
  try {
    const parsed: unknown = JSON.parse(data)
    return parsed && typeof parsed === "object" ? (parsed as FloorFrame) : null
  } catch {
    return null
  }
}

/**
 * Opens the stream and calls `onChange` once per genuinely newer cursor.
 * `apiRoot` is the same /api/v1 root the HTTP client uses; the session cookie
 * authenticates the stream, so no token is ever put in the URL.
 */
/** REC-BUG-011: chờ trước lần nối lại thứ n (1s, 2s, 4s, … tối đa 30s). */
export const RECONNECT_BASE_MS = 1_000
export const RECONNECT_MAX_MS = 30_000

export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, attempt))
}

export function openFloorStream(
  apiRoot: string,
  onChange: (event: ChangeEvent) => void,
  onSessionEnded?: (code: SessionEndCode) => void,
): FloorStreamHandle {
  if (typeof EventSource === "undefined") return { close: () => undefined }

  // Cursor giữ qua các lần nối lại: frame hello của kết nối mới chỉ làm tải lại khi sơ đồ đã đổi.
  let latestSeq = -1
  let source: EventSource | null = null
  let stopped = false
  let attempt = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null

  const handle = (event: MessageEvent<string>): void => {
    // Có frame là kết nối đang sống: lần rớt sau lại chờ từ 1 giây.
    attempt = 0
    const frame = parseFrame(event.data)
    const seq = Number(frame?.changeSeq ?? Number.NaN)
    if (!Number.isFinite(seq)) {
      // A hello frame with no cursor yet: nothing has changed to refetch for.
      return
    }
    if (seq <= latestSeq) return
    latestSeq = seq
    onChange({
      latestSeq: seq,
      action: "FLOOR_CHANGED",
      entityType: "venue",
      actorKind: "SYSTEM",
      actorUserId: null,
      summary: "Sơ đồ bàn vừa thay đổi trên máy khác.",
    })
  }

  const detach = (): void => {
    if (!source) return
    source.removeEventListener("floor-changed", handle as EventListener)
    source.removeEventListener("hello", handle as EventListener)
    source.removeEventListener("session-ended", endSession as EventListener)
    source.removeEventListener("error", onError as EventListener)
    source.close()
    source = null
  }

  const clearRetry = (): void => {
    if (retryTimer !== null) clearTimeout(retryTimer)
    retryTimer = null
  }

  const stop = (): void => {
    stopped = true
    clearRetry()
    detach()
    if (typeof window !== "undefined") window.removeEventListener("online", reconnectNow)
  }

  function endSession(event: MessageEvent<string>): void {
    const frame = parseFrame(event.data)
    const code = frame && "code" in frame ? (frame as { code?: unknown }).code : undefined
    // Phiên đăng nhập đã hết: không nối lại nữa.
    stop()
    if (isSessionEndCode(code)) onSessionEnded?.(code)
  }

  // Native EventSource retries forever and immediately, including after an authentication 401.
  // REC-BUG-011 (15/12/2026): trước đây đóng hẳn ở đây, nên WiFi / 4G chập chờn một lần là mất realtime
  // tới khi tải lại trang. Nay đóng kết nối gốc rồi tự nối lại, chờ tăng dần để một lỗi 401 không thành
  // vòng gọi dồn dập; luồng poll 15 giây vẫn báo đúng lỗi phiên đăng nhập.
  function onError(): void {
    detach()
    if (stopped || retryTimer !== null) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      connect()
    }, reconnectDelay(attempt))
    attempt += 1
  }

  function connect(): void {
    if (stopped || source) return
    const next = new EventSource(`${apiRoot}/tables/stream`, { withCredentials: true })
    next.addEventListener("floor-changed", handle as EventListener)
    next.addEventListener("hello", handle as EventListener)
    next.addEventListener("session-ended", endSession as EventListener)
    next.addEventListener("error", onError as EventListener)
    source = next
  }

  // Mạng vừa có lại thì nối ngay, không đợi hết lượt chờ.
  function reconnectNow(): void {
    if (stopped || source) return
    clearRetry()
    attempt = 0
    connect()
  }

  if (typeof window !== "undefined") window.addEventListener("online", reconnectNow)
  connect()

  return { close: stop }
}
