import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ClaimView } from "@/domain/models"
import type { Confirm } from "./context"

const env = vi.hoisted(() => ({
  permissions: ["visit.end", "booking.purge"],
  floorDate: "2026-12-25",
  stale: false,
  asked: [] as unknown[],
}))
const api = vi.hoisted(() => ({
  mode: "http",
  endVisit: vi.fn(async () => ({ summary: "ok" })),
  purgeVisit: vi.fn(async () => ({ summary: "ok" })),
}))
vi.mock("@/services", () => ({ api, clock: { now: () => new Date() } }))
vi.mock("@/state/session", () => ({
  useSession: Object.assign(() => undefined, { getState: () => ({ permissions: env.permissions }) }),
}))
vi.mock("@/hooks/use-action", () => ({
  useAction: () => ({ pending: false, run: async (go: () => Promise<unknown>) => go() }),
}))
vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useIsFetching: () => 0,
  useQueryClient: () => ({ getQueryState: () => undefined, getQueryData: () => undefined }),
}))
vi.mock("./context", () => ({
  useM: () => ({
    today: "2026-12-25",
    ask: (confirm: unknown) => env.asked.push(confirm),
    closeEntry: vi.fn(),
    model: {
      floor: { businessDate: env.floorDate },
      label: () => "Bàn B1",
      byId: new Map(),
      states: new Map([[4, { staleFromPreviousDay: env.stale }]]),
    },
  }),
}))

import { useMobileActions } from "./actions"

const claim = { visitId: 9, version: 2, tableIds: [4] } as ClaimView

/** Bấm Nhả bàn, trả về hộp xác nhận vừa mở. */
function pressEndVisit(): Confirm {
  let actions!: ReturnType<typeof useMobileActions>
  renderToStaticMarkup(
    createElement(() => {
      actions = useMobileActions()
      return null
    }),
  )
  actions.endVisit(claim)
  return env.asked[env.asked.length - 1] as Confirm
}

beforeEach(() => {
  env.permissions = ["visit.end", "booking.purge"]
  env.floorDate = "2026-12-25"
  env.stale = false
  env.asked = []
  vi.clearAllMocks()
})

describe("Hộp Nhả bàn kèm lựa chọn Xóa hẳn (Hưng chốt 25/12/2026)", () => {
  it("chọn Xóa hẳn thì hỏi lại rồi xóa lượt, không nhả bàn", async () => {
    const box = pressEndVisit()
    expect(box.label).toBe("Nhả bàn")
    box.purge!()
    const second = env.asked[1] as Confirm
    expect(second.label).toBe("Xóa hẳn")
    expect(api.purgeVisit).not.toHaveBeenCalled()
    await second.run()
    expect(api.purgeVisit).toHaveBeenCalledWith({ id: 9, version: 2 })
    expect(api.endVisit).not.toHaveBeenCalled()
  })

  it("ẩn khi thiếu quyền, khách ngồi từ ngày trước, hoặc đang xem sơ đồ ngày khác", () => {
    env.permissions = ["visit.end"]
    expect(pressEndVisit().purge).toBeUndefined()
    env.permissions = ["visit.end", "booking.purge"]
    env.stale = true
    expect(pressEndVisit().purge).toBeUndefined()
    env.stale = false
    env.floorDate = "2026-12-24"
    expect(pressEndVisit().purge).toBeUndefined()
  })
})
