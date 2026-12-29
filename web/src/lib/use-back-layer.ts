/**
 * 29/12/2026: nút Back của điện thoại lùi từng lớp (form, cửa sổ bàn, hộp thoại) thay vì
 * rời trang. Mọi lớp dùng chung một chồng và một chỗ nghe `popstate`; mỗi lớp đang mở ứng
 * với một dấu trong lịch sử trình duyệt.
 *
 * Số dấu được bù trừ một lần sau mỗi lượt vẽ, không phải ở từng lớp: đóng cửa sổ này mở
 * cửa sổ kia thì lịch sử không đổi, và gỡ lớp bằng cách nào cũng không để lại dấu thừa.
 */
import { useEffect, useLayoutEffect, useRef } from "react"

/** `close`: lớp đã tự đóng. `stay`: lớp giữ nguyên (đang lưu, hoặc vừa hiện hộp hỏi). */
export type BackResult = "close" | "stay"

/** Phần lịch sử trình duyệt mà chồng lớp cần; test đưa bản giả vào. */
export interface BackHistory {
  /** Số dấu ghi trên mục hiện tại, 0 nếu là mục của router. */
  depth: () => number
  /** Trang của mục hiện tại, để nhận ra router vừa chuyển trang. */
  page: () => string
  push: (depth: number) => void
  go: (delta: number) => void
  subscribe: (onPop: () => void) => void
  /** Chạy sau khi lượt vẽ hiện tại xong. */
  defer: (run: () => void, ms?: number) => void
}

export interface BackStack {
  /** Mở một lớp trên cùng; hàm trả về gỡ lớp đó, gọi nhiều lần cũng được. */
  open: (onBack: () => BackResult) => () => void
}

/** Trình duyệt không báo lại lượt nhảy sau chừng này thì thôi chờ. */
const JUMP_TIMEOUT_MS = 1000

export function createBackStack(history: BackHistory): BackStack {
  let layers: Array<{ onBack: () => BackResult }> = []
  let scheduled = false
  /** Lượt nhảy do chính chồng lớp gọi, đang chờ `popstate`. */
  let jump: { to: number } | null = null
  /** Mục vừa lùi khỏi còn nằm phía trước: tiến lại nó thay vì đẩy mục mới. */
  let ahead: { depth: number; page: string } | null = null
  let settledDepth = history.depth()

  const schedule = () => {
    if (scheduled) return
    scheduled = true
    history.defer(() => {
      scheduled = false
      reconcile()
    })
  }

  const jumpTo = (to: number, from: number) => {
    const current = { to }
    jump = current
    history.go(to - from)
    history.defer(() => {
      if (jump !== current) return
      jump = null
      ahead = null
      reconcile()
    }, JUMP_TIMEOUT_MS)
  }

  const reconcile = () => {
    if (jump) return
    const depth = history.depth()
    const wanted = layers.length
    if (ahead?.page !== history.page()) ahead = null
    if (depth > wanted) {
      jumpTo(wanted, depth)
      return
    }
    // Chrome Android bỏ qua mục được đẩy khi người dùng chưa chạm màn hình, nên sau một lần
    // Back phải tiến lại mục cũ chứ không đẩy mục khác.
    if (depth < wanted && ahead && ahead.depth > depth) {
      jumpTo(Math.min(wanted, ahead.depth), depth)
      return
    }
    for (let next = depth + 1; next <= wanted; next += 1) history.push(next)
    if (depth < wanted) ahead = null
    settledDepth = wanted
  }

  history.subscribe(() => {
    const depth = history.depth()
    const expected = jump
    jump = null
    if (expected?.to === depth) {
      settledDepth = depth
      schedule()
      return
    }
    if (depth < settledDepth) ahead = { depth: settledDepth, page: history.page() }
    settledDepth = depth
    const top = layers.at(-1)
    // Một lần Back đóng một lớp, kể cả khi trình duyệt nhảy qua nhiều mục.
    if (top && depth < layers.length && top.onBack() === "close") layers = layers.filter((layer) => layer !== top)
    schedule()
  })

  if (settledDepth > 0) schedule()

  return {
    open: (onBack) => {
      const layer = { onBack }
      layers = [...layers, layer]
      schedule()
      return () => {
        if (!layers.includes(layer)) return
        layers = layers.filter((item) => item !== layer)
        schedule()
      }
    },
  }
}

const MARK = "__gmBackDepth"

const historyState = () => (window.history.state ?? {}) as Record<string, unknown>

const browserHistory: BackHistory = {
  depth: () => {
    const depth = historyState()[MARK]
    return typeof depth === "number" ? depth : 0
  },
  page: () => `${window.location.pathname}|${String(historyState().key ?? "")}`,
  // Giữ nguyên phần của router trong `state` để router không tưởng đã đổi trang.
  push: (depth) => window.history.pushState({ ...historyState(), [MARK]: depth }, ""),
  go: (delta) => window.history.go(delta),
  subscribe: (onPop) => window.addEventListener("popstate", onPop),
  defer: (run, ms = 0) => void window.setTimeout(run, ms),
}

let sharedStack: BackStack | null = null

const useSafeLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

/** Khi `open`, nút Back gọi `onBack` của lớp mở sau cùng thay vì rời trang. */
export function useBackLayer({ open, onBack }: { open: boolean; onBack: () => BackResult }): void {
  const latest = useRef(onBack)
  useSafeLayoutEffect(() => {
    latest.current = onBack
  })
  useSafeLayoutEffect(() => {
    // Dựng ngay cả khi chưa mở lớp nào, để dấu còn sót sau khi tải lại trang được dọn trước.
    sharedStack ??= createBackStack(browserHistory)
    if (!open) return
    return sharedStack.open(() => latest.current())
  }, [open])
}
