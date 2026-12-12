import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/services", () => ({ clock: { now: () => new Date("2026-12-13T12:00:00Z") } }))

import { useUi } from "@/state/ui"
import { CHECK_IN_DELAY_MS, createDeferredRunner } from "./deferred-check-in"

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("13/12/2026 — check-in chờ 5 giây rồi mới gửi", () => {
  it("chạy đúng một lần khi hết 5 giây", () => {
    expect(CHECK_IN_DELAY_MS).toBe(5000)
    const r = createDeferredRunner(CHECK_IN_DELAY_MS)
    const fn = vi.fn()
    expect(r.schedule("a", fn)).toBe(true)
    vi.advanceTimersByTime(4999)
    expect(fn).not.toHaveBeenCalled()
    expect(r.has("a")).toBe(true)
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(r.has("a")).toBe(false)
  })

  it("xếp hai lần cùng key: lần hai bị từ chối, chỉ chạy một lần", () => {
    const r = createDeferredRunner(5000)
    const fn = vi.fn()
    r.schedule("a", fn)
    expect(r.schedule("a", fn)).toBe(false)
    vi.advanceTimersByTime(5000)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it("huỷ trước hạn thì không bao giờ chạy; huỷ key này không ảnh hưởng key kia", () => {
    const r = createDeferredRunner(5000)
    const a = vi.fn()
    const b = vi.fn()
    r.schedule("a", a)
    r.schedule("b", b)
    expect(r.cancel("a")).toBe(true)
    expect(r.cancel("a")).toBe(false)
    vi.advanceTimersByTime(10000)
    expect(a).not.toHaveBeenCalled()
    expect(b).toHaveBeenCalledTimes(1)
  })

  it("flushAll chạy ngay mọi việc đang chờ và không chạy lại khi hết hạn", () => {
    const r = createDeferredRunner(5000)
    const a = vi.fn()
    r.schedule("a", a)
    r.flushAll()
    expect(a).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5000)
    expect(a).toHaveBeenCalledTimes(1)
  })
})

describe("13/12/2026 — nhấp nháy bàn vừa đặt và bàn chờ check-in", () => {
  beforeEach(() => useUi.setState({ flashTableIds: [], pendingCheckInTables: [] }))

  it("nhấp nháy tự tắt sau 2 giây; gọi lại thì thay danh sách và đặt lại hẹn giờ", () => {
    useUi.getState().flashTables([3])
    expect(useUi.getState().flashTableIds).toEqual([3])
    vi.advanceTimersByTime(2000)
    expect(useUi.getState().flashTableIds).toEqual([])

    useUi.getState().flashTables([3])
    vi.advanceTimersByTime(1500)
    useUi.getState().flashTables([4])
    vi.advanceTimersByTime(1999)
    expect(useUi.getState().flashTableIds).toEqual([4])
    vi.advanceTimersByTime(1)
    expect(useUi.getState().flashTableIds).toEqual([])
  })

  it("đánh dấu và bỏ đánh dấu bàn chờ check-in, độc lập giữa các bàn", () => {
    const ui = useUi.getState()
    ui.setPendingCheckIn([4], true)
    ui.setPendingCheckIn([6, 7], true)
    expect(useUi.getState().pendingCheckInTables).toEqual([4, 6, 7])
    useUi.getState().setPendingCheckIn([4], false)
    expect(useUi.getState().pendingCheckInTables).toEqual([6, 7])
  })
})
