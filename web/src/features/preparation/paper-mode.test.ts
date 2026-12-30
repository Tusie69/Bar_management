import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createDoneBox, DONE_WAIT_MS, printerNotice, UNDO_GUARD_MS, type DoneTicket } from "./paper-mode"

const ticket = (ticketId: number, version = 1): DoneTicket => ({ ticketId, version })

describe("nút Xong của màn dùng kèm phiếu giấy", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const setup = (send = vi.fn(() => Promise.resolve())) => {
    const box = createDoneBox(send)
    return { box, send }
  }

  it("chờ 5 giây rồi mới gửi, gửi đúng version lúc bấm", async () => {
    const { box, send } = setup()
    box.add(ticket(7, 3))
    expect(box.getSnapshot().get(7)).toMatchObject({ status: "waiting" })
    await vi.advanceTimersByTimeAsync(DONE_WAIT_MS - 1)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledExactlyOnceWith({ ticketId: 7, version: 3 }, false)
    expect(DONE_WAIT_MS).toBe(5_000)
  })

  it("Hoàn tác trong 5 giây thì không gửi gì", async () => {
    const { box, send } = setup()
    box.add(ticket(7))
    await vi.advanceTimersByTimeAsync(2_000)
    box.undo(7)
    expect(box.getSnapshot().size).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(send).not.toHaveBeenCalled()
  })

  it("chạm đúp vào Xong không thành Xong rồi Hoàn tác", async () => {
    const { box, send } = setup()
    box.add(ticket(7))
    await vi.advanceTimersByTimeAsync(UNDO_GUARD_MS - 50)
    box.undo(7)
    expect(box.getSnapshot().has(7)).toBe(true)
    box.add(ticket(7))
    await vi.advanceTimersByTimeAsync(DONE_WAIT_MS)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("nhiều phiếu chờ độc lập với nhau", async () => {
    const { box, send } = setup()
    box.add(ticket(1))
    await vi.advanceTimersByTimeAsync(3_000)
    box.add(ticket(2))
    box.undo(1)
    await vi.advanceTimersByTimeAsync(DONE_WAIT_MS)
    expect(send.mock.calls).toEqual([[{ ticketId: 2, version: 1 }, false]])
  })

  it("rời màn, khoá máy: gửi ngay phiếu đang chờ và chỉ gửi một lần", async () => {
    const { box, send } = setup()
    box.add(ticket(1))
    box.add(ticket(2))
    await box.flush(true)
    expect(send.mock.calls).toEqual([
      [{ ticketId: 1, version: 1 }, true],
      [{ ticketId: 2, version: 1 }, true],
    ])
    await vi.advanceTimersByTimeAsync(DONE_WAIT_MS * 2)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it("gửi hỏng thì phiếu trở lại với câu báo lỗi, bấm Xong lại được", async () => {
    const send = vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new Error("Mất mạng"))
    const { box } = setup(send)
    box.add(ticket(7))
    await vi.advanceTimersByTimeAsync(DONE_WAIT_MS)
    expect(box.getSnapshot().get(7)).toEqual({ status: "failed", message: "Mất mạng" })
    box.add(ticket(7, 2))
    await vi.advanceTimersByTimeAsync(DONE_WAIT_MS)
    expect(send).toHaveBeenLastCalledWith({ ticketId: 7, version: 2 }, false)
    expect(box.getSnapshot().get(7)).toMatchObject({ status: "sent" })
  })

  it("phiếu đã rời hàng chờ thì được dọn, phiếu đang chờ gửi thì không", async () => {
    const { box } = setup()
    box.add(ticket(1))
    await vi.advanceTimersByTimeAsync(DONE_WAIT_MS)
    box.add(ticket(2))
    box.keepOnly(new Set())
    expect([...box.getSnapshot().keys()]).toEqual([2])
  })
})

describe("dòng báo máy in", () => {
  it("chỉ hiện khi quán có máy in và chương trình in đã im", () => {
    expect(printerNotice("BAR", { enabled: false, configured: true })).toBe("Máy in Bar mất kết nối, làm theo màn hình")
    expect(printerNotice("KITCHEN", { enabled: false, configured: true })).toBe(
      "Máy in Bếp mất kết nối, làm theo màn hình",
    )
    expect(printerNotice("BAR", { enabled: true, configured: true })).toBeNull()
    expect(printerNotice("BAR", { enabled: false, configured: false })).toBeNull()
    // Máy chủ bản cũ chưa trả `configured`.
    expect(printerNotice("BAR", { enabled: false })).toBeNull()
    expect(printerNotice("BAR", undefined)).toBeNull()
  })
})
