/** Gắn bộ ghi vào trình duyệt: chạm nút, đổi màn, lỗi không bắt được, màn bị đứng, mất mạng. */
import { incidents } from "./recorder"

const CONTROL =
  'button, a[href], summary, label, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [data-log]'
const TICK_MS = 1_000
const FREEZE_MS = 4_000

/** Tên nút nhân viên vừa bấm. Không bao giờ đọc `value` của ô nhập. */
export function tapLabel(target: EventTarget | null): string | null {
  const node = target as Element | null
  const element = node?.closest?.(CONTROL)
  if (!element) return null
  const explicit = element.getAttribute("data-log") ?? element.getAttribute("aria-label")
  const text = (explicit ?? element.textContent ?? "").replace(/\s+/g, " ").trim()
  if (!text) return element.getAttribute("title") ?? "(nút không có chữ)"
  return text
}

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

export function recordCrash(error: unknown, label: string): void {
  incidents.record({ kind: "CRASH", isError: true, label, message: errorText(error).slice(0, 400) })
}

export function captureBrowserEvents(): () => void {
  const stop = new AbortController()
  const { signal } = stop
  let lastTap = { label: "", at: 0 }
  document.addEventListener(
    "click",
    (event) => {
      const label = tapLabel(event.target)
      if (!label) return
      // Chạm vào <label> làm trình duyệt bắn thêm một click vào ô bên trong.
      if (label === lastTap.label && event.timeStamp - lastTap.at < 50) return
      lastTap = { label, at: event.timeStamp }
      incidents.record({ kind: "TAP", label })
    },
    { capture: true, passive: true, signal },
  )
  window.addEventListener(
    "error",
    (event) => {
      // Trình duyệt tự bắn lỗi này khi đo kích thước, vô hại.
      if (event.message?.startsWith("ResizeObserver loop")) return
      recordCrash(event.error ?? event.message, "Lỗi phần mềm trên máy")
    },
    { signal },
  )
  window.addEventListener(
    "unhandledrejection",
    (event) => {
      // Lỗi từ máy chủ đã được ghi ở chỗ gửi yêu cầu.
      const reason = event.reason as { name?: string; status?: unknown } | null
      if (reason?.name === "AbortError" || typeof reason?.status === "number") return
      recordCrash(event.reason, "Lỗi phần mềm trên máy")
    },
    { signal },
  )
  window.addEventListener(
    "offline",
    () => incidents.record({ kind: "NETWORK", isError: true, label: "Máy mất kết nối mạng" }),
    { signal },
  )
  window.addEventListener(
    "online",
    () => {
      incidents.record({ kind: "NETWORK", label: "Máy có mạng trở lại" })
      void incidents.flush()
    },
    { signal },
  )

  // Nhịp 1 giây tới trễ nhiều nghĩa là màn hình vừa bị đứng. Máy ngủ hoặc chuyển sang app khác thì nhịp
  // cũng ngừng, nên đặt lại mốc mỗi khi trang ẩn/hiện và bỏ qua khoảng quá dài.
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    const late = now - last - TICK_MS
    last = now
    if (document.visibilityState === "visible" && late >= FREEZE_MS && late < 60_000) {
      incidents.record({
        kind: "FREEZE",
        isError: true,
        label: `Màn hình bị đứng khoảng ${Math.round(late / 1_000)} giây`,
        durationMs: Math.round(late),
      })
    }
  }, TICK_MS)
  document.addEventListener(
    "visibilitychange",
    () => {
      last = performance.now()
      if (document.visibilityState === "hidden") void incidents.flush(true)
    },
    { signal },
  )
  return () => {
    stop.abort()
    clearInterval(timer)
  }
}
