import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { openFloorStream, reconnectDelay } from "./floor-stream"

type Listener = (event: MessageEvent<string>) => void

class FakeEventSource {
  static last: FakeEventSource | null = null
  static created = 0
  readonly url: string
  readonly withCredentials: boolean
  closed = false
  private readonly listeners = new Map<string, Set<Listener>>()

  constructor(url: string, init?: { withCredentials?: boolean }) {
    this.url = url
    this.withCredentials = init?.withCredentials ?? false
    FakeEventSource.last = this
    FakeEventSource.created += 1
  }

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }

  close(): void {
    this.closed = true
  }

  emit(type: string, data: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data } as MessageEvent<string>)
    }
  }
}

describe("floor change stream (AC09)", () => {
  beforeEach(() => {
    FakeEventSource.last = null
    FakeEventSource.created = 0
    ;(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource
  })

  it("opens the venue stream on the session cookie, with no token in the URL", () => {
    openFloorStream("https://api.example.com/api/v1", () => {})
    const source = FakeEventSource.last!
    expect(source.url).toBe("https://api.example.com/api/v1/tables/stream")
    expect(source.withCredentials).toBe(true)
    expect(source.url).not.toMatch(/token|session|csrf/i)
  })

  it("reports each newer cursor once and never goes backwards", () => {
    const seen: number[] = []
    openFloorStream("/api/v1", (event) => seen.push(event.latestSeq))
    const source = FakeEventSource.last!

    source.emit("floor-changed", JSON.stringify({ venueId: 1, changeSeq: "7" }))
    source.emit("floor-changed", JSON.stringify({ venueId: 1, changeSeq: "8" }))
    // A replayed or late frame must not make the client re-read older state.
    source.emit("floor-changed", JSON.stringify({ venueId: 1, changeSeq: "8" }))
    source.emit("floor-changed", JSON.stringify({ venueId: 1, changeSeq: "5" }))
    source.emit("floor-changed", JSON.stringify({ venueId: 1, changeSeq: "9" }))

    expect(seen).toEqual([7, 8, 9])
  })

  it("carries no customer data: a frame only says the floor moved", () => {
    const events: Array<Record<string, unknown>> = []
    openFloorStream("/api/v1", (event) => events.push({ ...event }))
    FakeEventSource.last!.emit("floor-changed", JSON.stringify({ venueId: 1, changeSeq: "3" }))

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ action: "FLOOR_CHANGED", actorKind: "SYSTEM", actorUserId: null })
    expect(JSON.stringify(events[0])).not.toMatch(/\d{9,}/)
  })

  it("ignores a hello frame that has no cursor yet, and malformed data", () => {
    const onChange = vi.fn()
    openFloorStream("/api/v1", onChange)
    const source = FakeEventSource.last!

    source.emit("hello", JSON.stringify({ venueId: 1, changeSeq: null }))
    source.emit("floor-changed", "not json")
    source.emit("floor-changed", JSON.stringify({ venueId: 1 }))
    expect(onChange).not.toHaveBeenCalled()

    // A hello frame that does carry a cursor is a reconnect telling the client to resync.
    source.emit("hello", JSON.stringify({ venueId: 1, changeSeq: "12" }))
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it("closes the underlying stream when the subscriber unsubscribes", () => {
    const handle = openFloorStream("/api/v1", () => {})
    handle.close()
    expect(FakeEventSource.last!.closed).toBe(true)
  })

  it("closes immediately and reports the precise server session end reason", () => {
    const ended = vi.fn()
    openFloorStream("/api/v1", () => {}, ended)
    const source = FakeEventSource.last!

    source.emit("session-ended", JSON.stringify({ code: "SESSION_REPLACED" }))

    expect(source.closed).toBe(true)
    expect(ended).toHaveBeenCalledWith("SESSION_REPLACED")
  })

  it("stops native EventSource from retrying forever after an auth or transport error", () => {
    vi.useFakeTimers()
    openFloorStream("/api/v1", () => {})
    const source = FakeEventSource.last!
    source.emit("error", "")
    expect(source.closed).toBe(true)
    expect(FakeEventSource.created).toBe(1)
    vi.useRealTimers()
  })

  describe("REC-BUG-011: reconnects by itself after a network drop", () => {
    beforeEach(() => {
      vi.useFakeTimers()
      // Test chạy trên Node: `window` chỉ cần nhận sự kiện "online".
      vi.stubGlobal("window", new EventTarget())
    })
    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })

    it("opens a new stream after a backoff and resyncs on its hello frame", () => {
      const seen: number[] = []
      openFloorStream("/api/v1", (event) => seen.push(event.latestSeq))
      FakeEventSource.last!.emit("hello", JSON.stringify({ changeSeq: "4" }))
      FakeEventSource.last!.emit("error", "")

      vi.advanceTimersByTime(999)
      expect(FakeEventSource.created).toBe(1)
      vi.advanceTimersByTime(1)
      expect(FakeEventSource.created).toBe(2)
      expect(FakeEventSource.last!.closed).toBe(false)

      // Không có gì đổi trong lúc rớt: không tải lại. Có đổi: tải lại đúng một lần.
      FakeEventSource.last!.emit("hello", JSON.stringify({ changeSeq: "4" }))
      FakeEventSource.last!.emit("floor-changed", JSON.stringify({ changeSeq: "6" }))
      expect(seen).toEqual([4, 6])
    })

    it("waits longer after each failed attempt, capped, and starts over once a frame arrives", () => {
      expect([0, 1, 2, 3, 4, 5, 10].map(reconnectDelay)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000])

      openFloorStream("/api/v1", () => {})
      FakeEventSource.last!.emit("error", "")
      vi.advanceTimersByTime(1000)
      FakeEventSource.last!.emit("error", "")
      vi.advanceTimersByTime(1999)
      expect(FakeEventSource.created).toBe(2)
      vi.advanceTimersByTime(1)
      expect(FakeEventSource.created).toBe(3)

      FakeEventSource.last!.emit("hello", JSON.stringify({ changeSeq: "1" }))
      FakeEventSource.last!.emit("error", "")
      vi.advanceTimersByTime(1000)
      expect(FakeEventSource.created).toBe(4)
    })

    it("reconnects at once when the device comes back online", () => {
      openFloorStream("/api/v1", () => {})
      FakeEventSource.last!.emit("error", "")
      window.dispatchEvent(new Event("online"))
      expect(FakeEventSource.created).toBe(2)
      vi.advanceTimersByTime(60_000)
      expect(FakeEventSource.created).toBe(2)
    })

    it("does not reconnect after the session ended or the subscriber closed", () => {
      openFloorStream("/api/v1", () => {}, () => {})
      FakeEventSource.last!.emit("session-ended", JSON.stringify({ code: "SESSION_REPLACED" }))
      FakeEventSource.last!.emit("error", "")
      window.dispatchEvent(new Event("online"))
      vi.advanceTimersByTime(60_000)
      expect(FakeEventSource.created).toBe(1)

      const handle = openFloorStream("/api/v1", () => {})
      FakeEventSource.last!.emit("error", "")
      handle.close()
      vi.advanceTimersByTime(60_000)
      window.dispatchEvent(new Event("online"))
      expect(FakeEventSource.created).toBe(2)
    })
  })

  it("degrades to a no-op where EventSource does not exist, leaving the 15s poll", () => {
    delete (globalThis as { EventSource?: unknown }).EventSource
    const onChange = vi.fn()
    expect(() => openFloorStream("/api/v1", onChange).close()).not.toThrow()
    expect(onChange).not.toHaveBeenCalled()
  })
})
