import { afterEach, describe, expect, it, vi } from "vitest"

// Mỗi quán là một bản web riêng, nên nạp lại module với venueId của quán đó.
async function load(venueId: number) {
  vi.resetModules()
  vi.doMock("@/config/runtime", () => ({ runtimeConfig: { venueId } }))
  const venue = await import("./guest-mix-venue")
  const { applyVenueFeatures } = await import("./venue-features")
  return { enabled: () => venue.guestMixEnabled, applyVenueFeatures }
}

afterEach(() => vi.doUnmock("@/config/runtime"))

describe("001 — cờ form nhóm khách", () => {
  it.each([
    [1, false],
    [11, true],
    [12, true],
  ])("quán %i: chưa đọc được cấu hình thì theo mặc định (%s)", async (venueId, on) => {
    const { enabled, applyVenueFeatures } = await load(venueId)
    expect(enabled()).toBe(on)
    applyVenueFeatures(undefined)
    expect(enabled()).toBe(on)
  })

  it("theo giá trị máy chủ khi đã đọc được, mất cấu hình thì về mặc định", async () => {
    const { enabled, applyVenueFeatures } = await load(1)
    applyVenueFeatures({ guestMix: true })
    expect(enabled()).toBe(true)
    applyVenueFeatures(undefined)
    expect(enabled()).toBe(false)
  })

  it("màn hình đang nghe được báo sau khi cờ đã đổi, giá trị lặp lại thì không báo", async () => {
    const { enabled, applyVenueFeatures } = await load(11)
    const { subscribeVenueFeatures } = await import("./venue-features")
    const seen: boolean[] = []
    subscribeVenueFeatures(() => seen.push(enabled()))
    applyVenueFeatures({ guestMix: false })
    applyVenueFeatures({ guestMix: false })
    applyVenueFeatures({ guestMix: true })
    expect(seen).toEqual([false, true])
  })
})
