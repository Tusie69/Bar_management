import { QueryClient } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createLiveRefresh } from "./live-refresh"

const setup = () => {
  const qc = new QueryClient()
  qc.setQueryData(["floor", "x"], 1)
  qc.setQueryData(["booking-export", "x"], "text")
  return { qc, live: createLiveRefresh(), spy: vi.spyOn(qc, "invalidateQueries") }
}
const stale = (qc: QueryClient, key: string) => qc.getQueryState([key, "x"])?.isInvalidated

describe("P2-06: làm mới dữ liệu không trùng", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("làm mới mọi thứ trừ text xuất tải sẵn", async () => {
    const { qc, live } = setup()
    await live.refreshAll(qc)
    expect(stale(qc, "floor")).toBe(true)
    expect(stale(qc, "booking-export")).toBe(false)
  })

  it("bỏ qua tín hiệu của chính thao tác vừa làm mới xong", async () => {
    const { qc, live, spy } = setup()
    live.noteOwnChange(8)
    await live.refreshAll(qc)
    live.onSignal(qc, 8)
    vi.advanceTimersByTime(1000)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it("tín hiệu về trước phản hồi: lần làm mới của thao tác thay cho nó", async () => {
    const { qc, live, spy } = setup()
    live.onSignal(qc, 8)
    live.noteOwnChange(8)
    await live.refreshAll(qc)
    vi.advanceTimersByTime(1000)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it("không bỏ sót máy khác đổi ngay sau thao tác của mình", async () => {
    const { qc, live, spy } = setup()
    live.noteOwnChange(8)
    await live.refreshAll(qc)
    live.onSignal(qc, 9)
    vi.advanceTimersByTime(1000)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it("thao tác chỉ làm mới một phần thì tín hiệu vẫn làm mới phần còn lại", () => {
    const { qc, live, spy } = setup()
    live.noteOwnChange(8)
    live.onSignal(qc, 8)
    vi.advanceTimersByTime(1000)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it("nhiều tín hiệu dồn dập gộp thành một, chậm nhất 400ms", () => {
    const { qc, live, spy } = setup()
    live.onSignal(qc, 1)
    vi.advanceTimersByTime(300)
    live.onSignal(qc, 2)
    vi.advanceTimersByTime(100)
    expect(spy).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it("đóng kênh thì không còn làm mới muộn", () => {
    const { qc, live, spy } = setup()
    live.onSignal(qc, 1)
    live.cancel()
    vi.advanceTimersByTime(1000)
    expect(spy).not.toHaveBeenCalled()
  })
})
