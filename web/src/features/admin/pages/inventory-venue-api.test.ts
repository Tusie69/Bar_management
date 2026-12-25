import { describe, expect, it } from "vitest"
import type { AuthSession } from "@/services/http/auth-api"
import {
  canWriteStockAt,
  openVenue,
  readVenueItem,
  reviewVariance,
  venueRoute,
  voidCount,
  type VenueClient,
  type VenueContext,
} from "./inventory-venue-api"

const PERMISSIONS = ["stock.read", "stock.write", "stock.variance.read"]

function session(venueId: number, over: Partial<AuthSession> = {}): AuthSession {
  return {
    user: {
      id: 7,
      username: "a",
      displayName: "A",
      organizationId: venueId,
      venueId,
      roles: ["ADMIN"],
      accessLevel: "WRITE",
    },
    permissions: PERMISSIONS,
    csrfToken: `csrf-${venueId}`,
    portal: "admin",
    ...over,
  }
}

/** Ghi lại mọi yêu cầu cùng gốc API đã gửi tới, để thấy được việc ghi nhầm quán. */
function setup(me: (venueId: number) => AuthSession = session, over: Partial<VenueContext> = {}) {
  const calls: { base: string; method: string; path: string; body?: unknown; csrf: string | null }[] = []
  const make = (base: string, csrf: string | null): VenueClient => {
    let token = csrf
    return {
      setCsrfToken: (value) => {
        token = value
      },
      request: async <T>(method: string, path: string, body?: unknown) => {
        calls.push({ base, method, path, ...(body === undefined ? {} : { body }), csrf: token })
        return (path === "/auth/me" ? me(Number(base.split("/").at(-1))) : { from: base }) as T
      },
    }
  }
  const context: VenueContext = {
    current: { venueId: 1, userId: 7, permissions: PERMISSIONS, client: make("https://hub/v/1", "csrf-1") },
    hub: { origin: "https://hub", venueIds: [1, 11, 12] },
    createClient: (base) => make(base, null),
    ...over,
  }
  return { calls, context }
}

describe("chọn API theo quán", () => {
  it("quán đang mở dùng kết nối sẵn có; quán khác trong hub có gốc riêng", () => {
    const hub = { origin: "https://hub", venueIds: [1, 11, 12] }
    expect(venueRoute(1, 1, hub)).toEqual({ kind: "CURRENT" })
    expect(venueRoute(11, 1, hub)).toEqual({ kind: "HUB", baseUrl: "https://hub/v/11" })
  })
  it("ngoài hub, hoặc quán lạ, thì từ chối chứ không rơi về quán đang mở", () => {
    expect(venueRoute(11, 1, null)).toEqual({ kind: "UNAVAILABLE" })
    expect(venueRoute(99, 1, { origin: "https://hub", venueIds: [1, 11] })).toEqual({ kind: "UNAVAILABLE" })
  })
})

describe("đọc và ghi đúng quán", () => {
  it("ghi ở MID9 khi đang mở 21GAM: đúng gốc và đúng mã bảo mật của MID9", async () => {
    const { calls, context } = setup()
    await reviewVariance(context, 11, { lineId: 30, varianceSeen: 1.25, note: "  " })
    expect(calls).toEqual([
      { base: "https://hub/v/11", method: "GET", path: "/auth/me", csrf: null },
      {
        base: "https://hub/v/11",
        method: "POST",
        path: "/inventory/count-lines/30/review",
        body: { varianceSeen: 1.25, note: null },
        csrf: "csrf-11",
      },
    ])
  })

  it("quán đang mở thì gửi thẳng", async () => {
    const { calls, context } = setup()
    await voidCount(context, 1, { countId: 4, version: 2, reason: " Đếm nhầm kệ " })
    expect(calls).toEqual([
      {
        base: "https://hub/v/1",
        method: "POST",
        path: "/inventory/counts/4/void",
        body: { version: 2, reason: "Đếm nhầm kệ" },
        csrf: "csrf-1",
      },
    ])
  })

  it("/auth/me trả về phiên của quán khác (quán cần mở đã hết phiên) thì dừng, không ghi", async () => {
    const { calls, context } = setup(() => session(1))
    await expect(reviewVariance(context, 11, { lineId: 30, varianceSeen: 1, note: "" })).rejects.toThrow(
      "đăng nhập lại",
    )
    expect(calls.map((call) => call.path)).toEqual(["/auth/me"])
  })

  it("phiên của người khác cũng bị từ chối", async () => {
    const { context } = setup((venueId) => session(venueId, { user: { ...session(venueId).user, id: 8 } }))
    await expect(openVenue(context, 11)).rejects.toThrow("đăng nhập lại")
  })

  it("quán không mở được thì không gửi yêu cầu nào", async () => {
    const { calls, context } = setup(session, { hub: null })
    await expect(readVenueItem(context, 11, 5)).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it("đọc chi tiết kèm quyền ghi tại chính quán đó", async () => {
    const { context } = setup((venueId) => session(venueId, { permissions: ["stock.read", "stock.variance.read"] }))
    expect(await readVenueItem(context, 11, 5)).toEqual({ detail: { from: "https://hub/v/11" }, canWrite: false })
    expect((await readVenueItem(context, 1, 5)).canWrite).toBe(true)
  })
})

it("Admin chỉ xem không có quyền ghi", () => {
  expect(canWriteStockAt(PERMISSIONS)).toBe(true)
  expect(canWriteStockAt(["stock.read", "stock.variance.read"])).toBe(false)
  expect(canWriteStockAt(["stock.write"])).toBe(false)
})
