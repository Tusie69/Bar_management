import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WaitlistEntryView } from "@/domain/models"
import { api } from "@/services"
import { assignWaitlistTables, defaultSeatMode } from "./assign-waitlist"

vi.mock("@/services", () => ({ api: { mode: "http", seatWaitlist: vi.fn() } }))

describe("waitlist table transfer", () => {
  beforeEach(() => vi.clearAllMocks())

  it.each(["WALK_IN", "ADVANCE_RESERVATION"] as const)("preserves %s arrival semantics", async (kind) => {
    const entry = { id: 7, version: 2, partySize: 4, kind } as WaitlistEntryView
    await assignWaitlistTables(entry, [3], "approved")
    expect(api.seatWaitlist).toHaveBeenCalledExactlyOnceWith({
      entryId: 7, version: 2, guestCount: 4, tableIds: [3], overrideReason: "approved",
      ...(kind === "WALK_IN" ? { arrived: true } : {}),
    })
  })

  /**
   * Feedback 04/12/2026: khách gọi trước ca, xếp tạm bàn chờ, sau đó Lễ tân xếp lịch cho họ —
   * phải tính là đặt trước, nên không được gửi `arrived`.
   */
  it("Feedback 04/12/2026: mục chờ Walk-in đi nhánh Đặt bàn thì không mở lượt khách", async () => {
    const entry = { id: 7, version: 2, partySize: 4, kind: "WALK_IN" } as WaitlistEntryView
    await assignWaitlistTables(entry, [3], undefined, "booking")
    expect(api.seatWaitlist).toHaveBeenCalledExactlyOnceWith({
      entryId: 7, version: 2, guestCount: 4, tableIds: [3], overrideReason: undefined,
    })
  })

  it("Feedback 04/12/2026: khách đặt trước không bao giờ mở được lượt khách từ bàn chờ", async () => {
    const entry = { id: 8, version: 1, partySize: 2, kind: "ADVANCE_RESERVATION" } as WaitlistEntryView
    await assignWaitlistTables(entry, [5], undefined, "walk-in")
    expect(api.seatWaitlist).toHaveBeenCalledExactlyOnceWith({
      entryId: 8, version: 1, guestCount: 2, tableIds: [5], overrideReason: undefined,
    })
  })

  it("mặc định giữ nguyên hành vi cũ của từng loại mục chờ", () => {
    expect(defaultSeatMode({ kind: "WALK_IN" } as WaitlistEntryView)).toBe("walk-in")
    expect(defaultSeatMode({ kind: "ADVANCE_RESERVATION" } as WaitlistEntryView)).toBe("booking")
  })
})
