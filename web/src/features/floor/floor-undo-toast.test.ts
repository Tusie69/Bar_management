import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("sonner", () => ({ toast: { success: vi.fn(), dismiss: vi.fn() } }))

import { toast } from "sonner"
import { deferredCheckIns } from "./deferred-check-in"
import { beginFloorAction, END_VISIT_UNDO_MS, FLOOR_UNDO_MS, FLOOR_UNDO_TOAST_ID, showFloorUndo } from "./floor-undo-toast"

afterEach(() => {
  vi.clearAllMocks()
  deferredCheckIns.flushAll()
})

describe("14/12/2026 — một thông báo Hoàn tác của sơ đồ", () => {
  it("thời gian: 6 giây, trả bàn 10 giây", () => {
    expect(FLOOR_UNDO_TOAST_ID).toBe("floor-undo")
    expect(FLOOR_UNDO_MS).toBe(6000)
    expect(END_VISIT_UNDO_MS).toBe(10000)
  })

  it("begin flushes pending check-ins and hides the previous undo toast", () => {
    const sent = vi.fn()
    deferredCheckIns.schedule("res-1", sent)
    beginFloorAction()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(deferredCheckIns.has("res-1")).toBe(false)
    expect(toast.dismiss).toHaveBeenCalledWith("floor-undo")
  })

  it("showFloorUndo dùng một id cố định, 6 giây mặc định và nút Hoàn tác", () => {
    const onUndo = vi.fn()
    showFloorUndo("Đã hủy check-in Lan", { onUndo })
    expect(toast.success).toHaveBeenCalledWith("Đã hủy check-in Lan", {
      id: "floor-undo",
      duration: 6000,
      action: { label: "Hoàn tác", onClick: expect.any(Function) },
    })
    const options = vi.mocked(toast.success).mock.calls[0]![1] as unknown as { action: { onClick: () => void } }
    options.action.onClick()
    expect(onUndo).toHaveBeenCalledTimes(1)
  })

  it("không có Hoàn tác thì không có nút; thời gian tuỳ chỉnh được", () => {
    showFloorUndo("Đã ghép A1 + A2", { durationMs: 10000 })
    expect(toast.success).toHaveBeenCalledWith("Đã ghép A1 + A2", { id: "floor-undo", duration: 10000 })
  })
})

describe("review 14/12/2026 — thông báo cùng id không mang theo nội dung cũ", () => {
  it("ghi đè description và action của thông báo trước", () => {
    showFloorUndo("Đã ghép A1 + A2")
    const options = vi.mocked(toast.success).mock.calls[0]![1] as Record<string, unknown>
    expect(Object.keys(options)).toEqual(expect.arrayContaining(["description", "action"]))
    expect(options.description).toBeUndefined()
    expect(options.action).toBeUndefined()
  })
})
