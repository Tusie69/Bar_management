import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const env = vi.hoisted(() => ({ allowed: true, confirm: null as null | Record<string, unknown>, refused: false }))
const api = vi.hoisted(() => ({
  purgeBooking: vi.fn(async (_input: unknown) => ({ summary: "ok" })),
  purgeVisit: vi.fn(async (_input: unknown) => ({ summary: "ok" })),
}))
vi.mock("@/services", () => ({ api }))
vi.mock("@/hooks/use-action", () => ({
  // Như `useAction` thật: máy chủ từ chối thì hiện lý do và trả null.
  useAction: () => ({ pending: false, run: async (go: () => Promise<unknown>) => (env.refused ? null : go()) }),
}))
vi.mock("@/hooks/use-data", () => ({
  useBusinessDate: () => "2026-12-22",
}))
vi.mock("@/state/session", () => ({
  useCan: (permission: string) => permission === "booking.purge" && env.allowed,
}))
vi.mock("./dialogs", () => ({
  ConfirmAction: (props: Record<string, unknown> & { children?: ReactNode }) => {
    env.confirm = props
    return null
  },
}))

import { PurgeEntryButton } from "./purge-entry"

const onPurged = vi.fn()
const draw = (businessDate: string, kind: "booking" | "visit" = "booking") =>
  renderToStaticMarkup(
    <PurgeEntryButton target={{ kind, id: 7, version: 3 }} businessDate={businessDate} onPurged={onPurged} />,
  )
const confirm = () => (env.confirm!.onConfirm as () => Promise<void>)()

beforeEach(() => {
  env.allowed = true
  env.refused = false
  env.confirm = null
  vi.clearAllMocks()
})

describe("nút Xóa hẳn (nhập nhầm)", () => {
  it("booking hiện từ ngày đang chạy trở đi, khách đang ngồi chỉ ngày đang chạy, thiếu quyền thì ẩn", () => {
    expect(draw("2026-12-22")).toContain("Xóa hẳn (nhập nhầm)")
    expect(draw("2026-12-23")).toContain("Xóa hẳn (nhập nhầm)")
    expect(draw("2026-12-21")).toBe("")
    expect(draw("2026-12-22", "visit")).toContain("Xóa hẳn (nhập nhầm)")
    expect(draw("2026-12-23", "visit")).toBe("")
    expect(draw("2026-12-21", "visit")).toBe("")
    env.allowed = false
    expect(draw("2026-12-22")).toBe("")
  })

  it("hỏi lại đúng câu đã chốt rồi mới xóa đúng loại lượt", async () => {
    draw("2026-12-22")
    expect(env.confirm).toMatchObject({
      open: false,
      confirmLabel: "Xóa hẳn",
      description:
        "Xóa hẳn, không khôi phục được. Tên, SĐT và lượt nhập này biến mất, không tính vào Bàn Huỷ hay báo cáo.",
    })
    expect(api.purgeBooking).not.toHaveBeenCalled()
    await confirm()
    expect(api.purgeBooking).toHaveBeenCalledWith({ id: 7, version: 3 })
    draw("2026-12-22", "visit")
    await confirm()
    expect(api.purgeVisit).toHaveBeenCalledWith({ id: 7, version: 3 })
    expect(onPurged).toHaveBeenCalledTimes(2)
  })

  it("máy chủ từ chối thì chi tiết vẫn mở", async () => {
    env.refused = true
    draw("2026-12-22")
    await confirm()
    expect(onPurged).not.toHaveBeenCalled()
  })
})
