/**
 * Mốc chia K sớm / K sau theo quán (biên bản họp anh Bằng 14/12/2026): MID9 22:30, Blank 21:30,
 * cơ sở 1 giữ 21:30. Nút + − trên sơ đồ cộng vào ô theo mốc của quán, nhãn đọc đúng mốc đó.
 */
import { afterEach, describe, expect, test, vi } from "vitest"

async function forVenue(venueId: number) {
  vi.stubEnv("VITE_VENUE_ID", String(venueId))
  vi.resetModules()
  return { values: await import("./guest-count-values"), count: await import("./guest-count") }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe("mốc K sớm/K sau theo quán", () => {
  test("MID9 chia ở 22:30", async () => {
    const { values, count } = await forVenue(11)
    expect(count.GUEST_COUNT_SPLIT_LABEL).toBe("22:30")
    expect(values.guestCountSlotAt("22:29")).toBe("arrivedBefore")
    expect(values.guestCountSlotAt("22:30")).toBe("arrivedAfter")
    expect(values.guestCountSlotAt("01:00")).toBe("arrivedAfter")
    expect(count.buildGuestCount([]).splitLabel).toBe("22:30")
  })

  test("Blank và cơ sở 1 chia ở 21:30", async () => {
    for (const id of [12, 1]) {
      const { values, count } = await forVenue(id)
      expect(count.GUEST_COUNT_SPLIT_LABEL).toBe("21:30")
      expect(values.guestCountSlotAt("21:29")).toBe("arrivedBefore")
      expect(values.guestCountSlotAt("21:30")).toBe("arrivedAfter")
    }
  })
})
