/**
 * 26/12/2026 — đơn chờ gửi: bấm Gửi là rời giỏ, 5 giây sau mới xuống Quầy bar, Bếp.
 *
 * Ba luật:
 *
 * 1. Một món nằm ở đúng một chỗ: trong giỏ, ở đây, hoặc trong đơn đã lên.
 * 2. Mã chống trùng sinh lúc bấm Gửi và không bao giờ đổi. Không có trả lời thì đơn là "chưa rõ" và chỉ được gửi lại
 *    NGUYÊN VẸN với mã đó; máy chủ trả lại đơn cũ nếu đã có, nên không bao giờ thành đơn thứ hai.
 * 3. Kho lưu là sự thật chung của mọi tab. Tab nào cũng đọc lại kho trước khi gửi hay hoàn tác, nên một đơn đã được
 *    tab khác nhận thì tab này buông.
 *
 * File này không biết React, mạng hay giờ thật: tất cả đi qua `deps`.
 */
import { isApiError } from "@/services"
import { cartPayload, parseCart, type CartLine, type CartPayload } from "./cart-model"

/** Thời gian Hoàn tác. */
export const ORDER_WAIT_MS = 5_000
/** Quá tuổi này thì không tự gửi nữa: khách có thể đã đổi ý, phải hỏi. */
export const ORDER_AUTO_SEND_MS = 120_000
export const ORDER_RETRY_MS = 10_000
/** Tab khác im lặng quá lâu mới coi là đã đóng. Đang gửi thì đợi quá giờ chờ mạng (15 giây). */
const TAKE_OVER_WAITING_MS = 10_000
const TAKE_OVER_SENDING_MS = 25_000

export type PendingOrderStatus = "waiting" | "sending" | "unknown" | "refused" | "stale"

export interface OrderRefusal {
  code: string
  message: string
  details: Record<string, unknown>
  /** `false`: bàn không gọi món được nữa, không còn giỏ để mở. */
  orderable: boolean
}

export interface PendingOrder {
  key: string
  visitId: number
  place: string
  lines: CartLine[]
  payload: CartPayload
  status: PendingOrderStatus
  /** Đã gửi mà không có trả lời. `stale` mà không `unsure` thì chắc chắn chưa có đơn. */
  unsure: boolean
  pressedAt: number
  /** Lần cuối tab giữ đơn này động vào nó. */
  touchedAt: number
  owner: string
  refusal?: OrderRefusal
}

export interface SentOrder {
  /** `null`: máy chủ đã nhận đơn nhưng đơn còn chờ leader duyệt, chưa xuống quầy. */
  orderId: number | null
  submittedAt: string
  billRequestCleared?: boolean
}

export interface OutboxDeps {
  send(payload: CartPayload, keepalive: boolean): Promise<SentOrder>
  onSent(entry: PendingOrder, order: SentOrder): void
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">
  storageKey: string
  owner: string
  now(): number
  newKey(): string
}

export interface OrderOutbox {
  readonly owner: string
  getSnapshot(): readonly PendingOrder[]
  subscribe(listener: () => void): () => void
  add(input: { visitId: number; place: string; lines: readonly CartLine[] }): PendingOrder
  /** Món để trả về giỏ; `null` khi đơn đã đi. */
  undo(key: string): CartLine[] | null
  flush(options?: { visitId?: number; keepalive?: boolean }): Promise<void>
  retry(key: string): Promise<void>
  discard(key: string): void
  takeRefused(visitId: number): PendingOrder | null
  /** Xét tuổi mọi đơn. Gọi mỗi giây khi còn đơn. */
  tick(): void
  /** Mở app, hoặc có mạng lại: gửi lại ngay những đơn còn mới. */
  resume(): void
  /** Đọc lại kho sau khi tab khác đổi nó. */
  refresh(): void
  /** Gửi nốt đơn của bàn; `true` khi không còn đơn nào của bàn chưa xuống quầy. */
  settled(visitId: number): Promise<boolean>
}

const NOT_ORDERABLE = new Set(["VISIT_NOT_FOUND", "VISIT_CLOSED", "VISIT_NOT_ORDERABLE", "VISIT_NOT_SEATED"])
const NO_ANSWER_CODES = new Set(["IDEMPOTENCY_IN_PROGRESS", "CSRF_TOKEN_INVALID"])

/** Chỉ "bị từ chối" khi chắc chắn máy chủ đã đọc đơn này và không nhận. Còn nghi ngờ thì là "chưa rõ". */
export function sendOutcome(error: unknown): "unknown" | "refused" {
  if (!isApiError(error) || NO_ANSWER_CODES.has(error.code)) return "unknown"
  const { status } = error
  return status >= 400 && status < 500 && status !== 401 && status !== 429 ? "refused" : "unknown"
}

const STATUSES: readonly unknown[] = ["waiting", "sending", "unknown", "refused", "stale"]

function parseEntry(value: unknown): PendingOrder | null {
  if (!value || typeof value !== "object") return null
  const raw = value as Partial<PendingOrder>
  const { key, visitId, payload } = raw
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(key)) return null
  if (typeof visitId !== "number" || !Array.isArray(raw.lines) || !STATUSES.includes(raw.status)) return null
  if (typeof raw.pressedAt !== "number" || typeof raw.touchedAt !== "number" || typeof raw.owner !== "string")
    return null
  if (typeof raw.place !== "string" || typeof raw.unsure !== "boolean") return null
  if (payload?.idempotencyKey !== key || payload.visitId !== visitId || !Array.isArray(payload.lines)) return null
  // Mất dù một dòng thì món trên màn hình không còn là món sẽ gửi: bỏ cả đơn.
  const lines = parseCart({ visitId, lines: raw.lines }, visitId, key)?.lines
  if (!lines || lines.length !== raw.lines.length || payload.lines.length !== lines.length) return null
  if (raw.status === "refused" && !raw.refusal) return null
  return { ...(raw as PendingOrder), lines }
}

export function createOrderOutbox(deps: OutboxDeps): OrderOutbox {
  const { storage, storageKey, owner, now } = deps
  let entries: readonly PendingOrder[] = []
  /** Kho không dùng được thì bộ nhớ của tab là bản duy nhất. */
  let stored = true
  const listeners = new Set<() => void>()
  const inFlight = new Map<string, Promise<void>>()

  function read(): PendingOrder[] | null {
    try {
      const raw = storage.getItem(storageKey)
      if (!raw) return []
      const list: unknown = JSON.parse(raw)
      return Array.isArray(list) ? list.map(parseEntry).filter((entry) => entry !== null) : []
    } catch {
      return null
    }
  }
  function set(next: readonly PendingOrder[]) {
    if (JSON.stringify(next) === JSON.stringify(entries)) return
    entries = next
    for (const listener of listeners) listener()
  }
  function refresh() {
    if (!stored) return
    const next = read()
    // Đang gửi mà tab này không có lượt gửi nào: app đã đóng giữa chừng.
    if (!next) return
    set(
      next.map((entry) =>
        entry.status === "sending" && entry.owner === owner && !inFlight.has(entry.key)
          ? { ...entry, status: "unknown", unsure: true }
          : entry,
      ),
    )
  }
  function write(change: (current: readonly PendingOrder[]) => readonly PendingOrder[]) {
    refresh()
    const next = change(entries)
    try {
      if (next.length) storage.setItem(storageKey, JSON.stringify(next))
      else storage.removeItem(storageKey)
      stored = true
    } catch {
      stored = false
    }
    set(next)
  }
  const find = (key: string) => entries.find((entry) => entry.key === key)
  const remove = (key: string) => write((current) => current.filter((entry) => entry.key !== key))
  const patch = (key: string, change: Partial<PendingOrder>) =>
    write((current) =>
      current.map((entry) => (entry.key === key ? { ...entry, touchedAt: now(), owner, ...change } : entry)),
    )

  function send(key: string, keepalive = false): Promise<void> {
    const running = inFlight.get(key)
    if (running) return running
    refresh()
    const entry = find(key)
    if (!entry) return Promise.resolve()
    const work = (async () => {
      try {
        // Bọc async: `send` ném lỗi ngay thì cũng đi qua đúng đường của lời gửi hỏng.
        const order = await (async () => deps.send(entry.payload, keepalive))()
        remove(key)
        deps.onSent(entry, order)
      } catch (error) {
        if (sendOutcome(error) === "unknown" || !isApiError(error)) {
          patch(key, { status: "unknown", unsure: true })
          return
        }
        const { code, message, details } = error
        patch(key, { status: "refused", refusal: { code, message, details, orderable: !NOT_ORDERABLE.has(code) } })
      } finally {
        inFlight.delete(key)
      }
    })()
    inFlight.set(key, work)
    patch(key, { status: "sending" })
    return work
  }

  const age = (entry: PendingOrder) => now() - entry.pressedAt
  const tooOld = (entry: PendingOrder) => age(entry) < 0 || age(entry) > ORDER_AUTO_SEND_MS
  /** Đơn của tab này, hoặc của một tab đã im lặng đủ lâu. */
  const mine = (entry: PendingOrder) =>
    entry.owner === owner ||
    now() - entry.touchedAt > (entry.status === "waiting" ? TAKE_OVER_WAITING_MS : TAKE_OVER_SENDING_MS)

  function review(retryNow: boolean) {
    refresh()
    for (const entry of entries) {
      if (entry.status === "refused" || entry.status === "stale" || inFlight.has(entry.key)) continue
      if (tooOld(entry)) patch(entry.key, { status: "stale" })
      else if (!mine(entry)) continue
      else if (
        entry.status === "waiting" ? age(entry) >= ORDER_WAIT_MS : retryNow || now() - entry.touchedAt >= ORDER_RETRY_MS
      )
        void send(entry.key)
    }
  }

  async function flush({ visitId, keepalive = false }: { visitId?: number; keepalive?: boolean } = {}) {
    review(false)
    await Promise.all(
      entries
        .filter((entry) => (visitId === undefined || entry.visitId === visitId) && mine(entry))
        // Trang sắp bị ẩn: chỉ gửi đơn chưa đi lần nào, đơn chưa rõ để lần mở sau.
        .filter(({ status }) => status === "waiting" || status === "sending" || (status === "unknown" && !keepalive))
        .map((entry) => send(entry.key, keepalive)),
    )
  }

  refresh()
  return {
    owner,
    getSnapshot: () => entries,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    add({ visitId, place, lines }) {
      for (const entry of entries) if (entry.status === "waiting" && entry.owner === owner) void send(entry.key)
      const key = deps.newKey()
      const entry: PendingOrder = {
        key,
        visitId,
        place,
        lines: [...lines],
        payload: cartPayload({ visitId, lines: [...lines], submitKey: key }),
        status: "waiting",
        unsure: false,
        pressedAt: now(),
        touchedAt: now(),
        owner,
      }
      write((current) => [...current, entry])
      return entry
    },
    undo(key) {
      refresh()
      const entry = find(key)
      if (entry?.status !== "waiting" || entry.owner !== owner) return null
      remove(key)
      return entry.lines
    },
    flush,
    async retry(key) {
      const entry = find(key)
      if (entry?.status === "unknown" || entry?.status === "stale") await send(key)
    },
    discard: remove,
    takeRefused(visitId) {
      refresh()
      const entry = entries.find((e) => e.visitId === visitId && e.status === "refused" && e.refusal?.orderable)
      if (!entry) return null
      remove(entry.key)
      return entry
    },
    tick: () => review(false),
    resume: () => review(true),
    refresh,
    async settled(visitId) {
      await flush({ visitId })
      return !entries.some((entry) => entry.visitId === visitId)
    },
  }
}
