/**
 * 13/12/2026 — chạm đúp check-in: chờ 5 giây rồi mới gửi lên máy chủ.
 *
 * Máy chủ chưa hoàn tác được check-in, nên "Hoàn tác" của thao tác này là huỷ trước khi gửi.
 * Ẩn trang hay rời trang trong lúc chờ thì gửi ngay (`visibilitychange`/`pagehide`), để không mất lượt check-in.
 */

export const CHECK_IN_DELAY_MS = 5000

export function createDeferredRunner(delayMs: number) {
  const jobs = new Map<string, { timer: ReturnType<typeof setTimeout>; run: () => void }>()
  const fire = (key: string) => {
    const job = jobs.get(key)
    if (!job) return
    jobs.delete(key)
    job.run()
  }
  return {
    /** Trả `false` nếu key đã đang chờ (không xếp lượt thứ hai). */
    schedule(key: string, run: () => void): boolean {
      if (jobs.has(key)) return false
      jobs.set(key, { timer: setTimeout(() => fire(key), delayMs), run })
      return true
    },
    cancel(key: string): boolean {
      const job = jobs.get(key)
      if (!job) return false
      clearTimeout(job.timer)
      jobs.delete(key)
      return true
    },
    flushAll(): void {
      for (const [key, job] of [...jobs]) {
        clearTimeout(job.timer)
        fire(key)
      }
    },
    has: (key: string): boolean => jobs.has(key),
  }
}

export const deferredCheckIns = createDeferredRunner(CHECK_IN_DELAY_MS)

// Ẩn trang (chuyển app, khoá máy — iOS chỉ báo visibilitychange) hoặc rời trang: gửi ngay, lúc trang
// còn sống đủ lâu để yêu cầu đi được. Đợi tới lúc đóng hẳn thì yêu cầu thường bị huỷ giữa chừng.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => deferredCheckIns.flushAll())
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") deferredCheckIns.flushAll()
  })
}
