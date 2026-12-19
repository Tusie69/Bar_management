/**
 * Nhật ký sự cố — ghi lại thao tác trên máy này để quản lý xem lại khi nhân viên không mô tả được lỗi.
 *
 * Nguyên tắc: không bao giờ làm hỏng hay làm chậm việc bán hàng. Mọi hàm ở đây nuốt lỗi của chính nó, việc
 * gửi chạy nền, và hàng đợi có trần.
 *
 * Riêng tư: không ghi nội dung gõ vào ô nhập, không ghi query string, che số điện thoại và tên khách (tên
 * lấy từ dữ liệu đang hiện trên máy, xem `customer-names.ts`).
 */

export type IncidentKind = "SCREEN" | "TAP" | "REQUEST" | "NOTICE" | "CRASH" | "FREEZE" | "NETWORK"

export interface IncidentEvent {
  ref: string
  at: number
  kind: IncidentKind
  isError?: boolean
  screen: string
  label?: string
  method?: string
  path?: string
  status?: number
  code?: string
  message?: string
  durationMs?: number
  /** Người đang dùng máy lúc xảy ra; so lại lúc gửi, không gửi lên máy chủ. */
  user: number | null
}

type SendResult = "sent" | "rejected" | "retry"

export interface IncidentTransport {
  ready(): boolean
  send(body: { sentAt: number; events: unknown[] }, keepalive: boolean): Promise<SendResult>
}

const STORAGE_KEY = "21gam.incidents.v1"
const MAX_QUEUE = 300
const BATCH = 50
const REPEAT_WINDOW_MS = 60_000
/** Chậm hơn mức này thì một yêu cầu đọc thành công cũng đáng ghi. */
export const SLOW_REQUEST_MS = 3_000

const PHONE = /\+?\d(?:[ .-]?\d){7,}/g

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char)
}

/** Thay tên khách bằng "[khách]". Chỉ thay nguyên từ: khách tên "An" không được biến "Bàn" thành "B[khách]". */
export function redact(text: string, names: readonly string[]): string {
  let result = text.replace(/\s+/g, " ").trim().replace(PHONE, "•••")
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    let from = 0
    for (;;) {
      const index = result.toLocaleLowerCase("vi").indexOf(name.toLocaleLowerCase("vi"), from)
      if (index < 0) break
      const end = index + name.length
      if (isWordChar(result[index - 1]) || isWordChar(result[end])) {
        from = index + 1
        continue
      }
      result = `${result.slice(0, index)}[khách]${result.slice(end)}`
      from = index + "[khách]".length
    }
  }
  return result
}

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

class IncidentRecorder {
  private queue: IncidentEvent[] = []
  private transport: IncidentTransport | null = null
  private names: () => readonly string[] | null = () => []
  private currentUser: () => number | null = () => null
  private sending = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private sequence = 0
  private readonly tab = Math.random().toString(36).slice(2, 12).padEnd(10, "0")
  private readonly recent = new Map<string, number>()

  start(options: {
    transport: IncidentTransport
    /** `null` = không chắc đã gom đủ tên để che; khi đó bỏ hẳn phần chữ. */
    names: () => readonly string[] | null
    currentUser: () => number | null
  }): void {
    this.transport = options.transport
    this.names = options.names
    this.currentUser = options.currentUser
    try {
      const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "[]") as unknown
      if (Array.isArray(stored)) this.queue = [...(stored as IncidentEvent[]), ...this.queue].slice(-MAX_QUEUE)
    } catch {
      /* không đọc được phần còn lại của lần trước: bỏ qua */
    }
    if (this.queue.length) this.schedule(1_000)
  }

  stop(): void {
    this.transport = null
    this.queue = []
    this.recent.clear()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  record(event: Omit<IncidentEvent, "ref" | "at" | "screen" | "user">): void {
    if (!this.transport) return
    try {
      const screen = typeof window === "undefined" ? "" : window.location.pathname
      // Xem nhật ký thì không sinh thêm nhật ký.
      if (screen.endsWith("/admin/incidents")) return
      const names = this.names()
      // Che trước rồi mới cắt: cắt trước có thể để lại nửa cái tên mà bước che không nhận ra.
      const clean = (text: string | undefined, max: number) =>
        text === undefined ? undefined : names === null ? "(đã ẩn)" : shorten(redact(text.slice(0, 2_000), names), max)
      this.queue.push({
        ...event,
        label: clean(event.label, 60),
        message: clean(event.message, 400),
        path: event.path?.split(/[?#]/)[0],
        screen,
        ref: `${this.tab}-${Date.now().toString(36)}-${(this.sequence += 1)}`,
        at: Date.now(),
        user: this.currentUser(),
      })
      if (this.queue.length > MAX_QUEUE) this.queue = this.queue.slice(-MAX_QUEUE)
      this.persist()
      this.schedule(event.isError ? 1_000 : 10_000)
    } catch {
      /* ghi nhật ký không bao giờ được làm hỏng thao tác */
    }
  }

  request(event: {
    method: string
    path: string
    status: number
    code?: string
    message?: string
    durationMs: number
  }): void {
    const failed = event.status === 0 || event.status >= 400
    const read = event.method === "GET"
    if (read && !failed && event.durationMs < SLOW_REQUEST_MS) return
    const path = event.path.split(/[?#]/)[0]
    // Mở trang khi chưa đăng nhập luôn nhận 401 ở đây; đó không phải lỗi.
    if (path === "/auth/me" && event.status === 401) return
    // Màn nào cũng tự hỏi lại nhiều đường dẫn mỗi vài giây: mất mạng thì một dòng mỗi phút cho cả máy là đủ.
    if (read && this.repeated(event.status === 0 ? (event.code ?? "") : `${path} ${event.status} ${event.code ?? ""}`))
      return
    this.record({ ...event, path, kind: "REQUEST", isError: failed })
  }

  /** true nếu đúng việc này vừa được ghi trong một phút qua. */
  private repeated(key: string): boolean {
    const now = Date.now()
    for (const [old, at] of this.recent) if (now - at >= REPEAT_WINDOW_MS) this.recent.delete(old)
    if (this.recent.has(key)) return true
    this.recent.set(key, now)
    return false
  }

  private persist(): void {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(this.queue))
    } catch {
      /* hết chỗ hoặc bị chặn: vẫn còn bản trong bộ nhớ */
    }
  }

  private due = 0
  private schedule(delay: number): void {
    const due = Date.now() + delay
    if (this.timer) {
      if (this.due <= due) return
      clearTimeout(this.timer)
    }
    this.due = due
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, delay)
  }

  async flush(keepalive = false): Promise<void> {
    const transport = this.transport
    if (!transport || this.sending || this.queue.length === 0 || !transport.ready()) return
    this.sending = true
    const batch = this.queue.slice(0, BATCH)
    const me = this.currentUser()
    let result: SendResult = "retry"
    try {
      result = await transport.send(
        {
          sentAt: Date.now(),
          // Chưa ai đăng nhập (màn đăng nhập, lúc vừa tải trang) thì là của người đăng nhập ngay sau đó.
          events: batch.map(({ user, ...event }) => ({ ...event, own: user === null || user === me })),
        },
        keepalive,
      )
    } catch {
      result = "retry"
    } finally {
      this.sending = false
    }
    if (this.transport !== transport) return
    if (result !== "retry") {
      const done = new Set(batch.map((event) => event.ref))
      this.queue = this.queue.filter((event) => !done.has(event.ref))
      this.persist()
    }
    if (this.queue.length) this.schedule(result === "retry" ? 15_000 : 1_000)
  }
}

export const incidents = new IncidentRecorder()
