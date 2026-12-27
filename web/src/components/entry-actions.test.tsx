import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ClaimView } from "@/domain/models"

const env = vi.hoisted(() => ({ guestMix: true, denied: [] as string[] }))
vi.mock("@/domain/use-guest-mix-enabled", () => ({ useGuestMixEnabled: () => env.guestMix }))
vi.mock("@/state/session", () => ({ useCan: (permission: string) => !env.denied.includes(permission) }))
vi.mock("@/hooks/use-action", () => ({ useAction: () => ({ pending: false, run: async () => null }) }))
vi.mock("@/services", () => ({ api: {}, newIdempotencyKey: () => "k", isApiError: () => false }))

import { ClaimEntryActions, claimEntry } from "./entry-actions"

const claim = (patch: Partial<ClaimView> = {}) =>
  ({
    visitId: null,
    reservationId: 4,
    version: 2,
    partySize: 5,
    displayName: "Chi Lan",
    phoneLast3: null,
    customerId: null,
    ...patch,
  }) as ClaimView
const html = (patch?: Partial<ClaimView>) =>
  renderToStaticMarkup(<ClaimEntryActions claim={claim(patch)} capacity={4} />)

beforeEach(() => Object.assign(env, { guestMix: true, denied: [] }))

describe("nút sửa số khách và gắn khách trong khung bàn", () => {
  it("bàn đang ngồi sửa theo lượt khách, bàn đã đặt sửa theo booking", () => {
    expect(claimEntry(claim({ visitId: 9, version: 6 }))).toEqual({ kind: "visit", id: 9, version: 6 })
    expect(claimEntry(claim())).toEqual({ kind: "reservation", id: 4, version: 2 })
    // Chỗ giữ từ Bàn chờ: phiên bản booking khác phiên bản chỗ giữ.
    expect(claimEntry(claim({ reservationVersion: 8 }))).toEqual({ kind: "reservation", id: 4, version: 8 })
    expect(claimEntry(claim({ reservationId: null }))).toBeNull()
  })
  it("quán đếm theo quốc tịch có cả hai nút; đã gắn thì là Đổi khách", () => {
    expect(html()).toContain("Sửa số khách")
    expect(html()).toContain("Gắn khách")
    expect(html({ customerId: 3 })).toContain("Đổi khách")
  })
  it("21GAM chỉ có Gắn khách", () => {
    env.guestMix = false
    expect(html()).not.toContain("Sửa số khách")
    expect(html()).toContain("Gắn khách")
  })
  it("vai không được tra cứu khách thì không có nút Gắn khách", () => {
    env.denied = ["customer.directory.lookup"]
    expect(html()).not.toContain("Gắn khách")
    expect(html()).toContain("Sửa số khách")
  })
})
