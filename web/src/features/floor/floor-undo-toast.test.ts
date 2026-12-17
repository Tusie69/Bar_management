import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("sonner", () => ({ toast: { success: vi.fn(), dismiss: vi.fn() } }))

import { toast } from "sonner"
import { deferredCheckIns } from "./deferred-check-in"
import { beginFloorAction, END_VISIT_UNDO_MS, FLOOR_UNDO_MS, showFloorUndo } from "./floor-undo-toast"

const lastId = () => (vi.mocked(toast.success).mock.lastCall![1] as { id: string }).id

afterEach(() => {
  vi.clearAllMocks()
  deferredCheckIns.flushAll()
})

describe("14/12/2026 — một thông báo Hoàn tác của sơ đồ", () => {
  it("thời gian: 6 giây, trả bàn 10 giây", () => {
    expect(FLOOR_UNDO_MS).toBe(6000)
    expect(END_VISIT_UNDO_MS).toBe(10000)
  })

  it("begin flushes pending check-ins and hides the previous undo toast", () => {
    const sent = vi.fn()
    showFloorUndo("Đã ghép A1 + A2")
    const shown = lastId()
    deferredCheckIns.schedule("res-1", sent)
    beginFloorAction()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(deferredCheckIns.has("res-1")).toBe(false)
    expect(toast.dismiss).toHaveBeenCalledWith(shown)
  })

  it("showFloorUndo 6 giây mặc định và nút Hoàn tác", () => {
    const onUndo = vi.fn()
    showFloorUndo("Đã hủy check-in Lan", { onUndo })
    expect(toast.success).toHaveBeenCalledWith("Đã hủy check-in Lan", {
      id: expect.stringMatching(/^floor-undo-\d+$/),
      duration: 6000,
      action: { label: "Hoàn tác", onClick: expect.any(Function) },
    })
    const options = vi.mocked(toast.success).mock.calls[0]![1] as unknown as { action: { onClick: () => void } }
    options.action.onClick()
    expect(onUndo).toHaveBeenCalledTimes(1)
  })

  it("không có Hoàn tác thì không có nút; thời gian tuỳ chỉnh được", () => {
    showFloorUndo("Đã ghép A1 + A2", { durationMs: 10000 })
    expect(toast.success).toHaveBeenCalledWith("Đã ghép A1 + A2", { id: expect.stringMatching(/^floor-undo-\d+$/), duration: 10000 })
  })
})

describe("15/12/2026 — mỗi thông báo một id", () => {
  it("thông báo mới ẩn cái cũ và không dùng lại id, kể cả ngay sau khi vừa ẩn", () => {
    showFloorUndo("Đã check-in Lan")
    const first = lastId()
    beginFloorAction()
    showFloorUndo("Đã hủy check-in Lan")
    const second = lastId()
    expect(second).not.toBe(first)
    expect(toast.dismiss).toHaveBeenCalledWith(first)
    expect(toast.dismiss).not.toHaveBeenCalledWith(second)
    showFloorUndo("Đã ghép A1 + A2")
    expect(toast.dismiss).toHaveBeenCalledWith(second)
  })
})
