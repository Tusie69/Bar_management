/**
 * Khung giờ nhận đặt bàn riêng từng quán (biên bản họp anh Bằng 14/12/2026): MID9 cả ca 19:30–04:55 (24/12/2026),
 * Blank 17:00–23:30, cơ sở 1 giữ 19:00–01:00. Bản build của mỗi quán (VITE_VENUE_ID) chỉ hiện
 * các mốc trong khung của quán đó.
 */
import { afterEach, describe, expect, test, vi } from "vitest"

async function rulesFor(venueId: number) {
  vi.stubEnv("VITE_VENUE_ID", String(venueId))
  vi.resetModules()
  return import("./booking-rules")
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe("khung giờ đặt bàn theo quán", () => {
  test("MID9: nhận đặt cả ca 19:30 → 04:55 (24/12/2026)", async () => {
    const r = await rulesFor(11)
    expect([r.BOOKING_FIRST_SLOT, r.BOOKING_LAST_SLOT]).toEqual(["19:30", "04:55"])
    expect(r.BOOKING_SLOTS[0]).toBe("19:30")
    expect(r.BOOKING_SLOTS.at(-1)).toBe("04:55")
    expect(r.BOOKING_HOURS).toEqual(["19", "20", "21", "22", "23", "00", "01", "02", "03", "04"])
    expect(r.isBookingTime("19:25")).toBe(false)
    for (const time of ["23:30", "23:35", "01:00", "04:55"]) expect(r.isBookingTime(time)).toBe(true)
    expect(r.isBookingTime("05:00")).toBe(false)
    expect(r.shiftServesBookingWindow("19:30:00", "05:00:00")).toBe(true)
  })

  test("MID9: khách báo đến ngay lúc 23:31, 00:30, 04:30 vẫn có mốc giờ và thuộc ca đang chạy", async () => {
    const r = await rulesFor(11)
    const { fromVenueLocal, businessDateOf } = await import("@/lib/time")
    for (const [date, clock, next] of [
      ["2026-12-23", "23:31", "23:45"],
      ["2026-12-24", "00:30", "00:30"],
      ["2026-12-24", "04:30", "04:30"],
    ]) {
      const now = fromVenueLocal(date, clock)
      const slot = r.stripSlots("2026-12-23", now)[0]
      expect(slot).toBe(next)
      expect(r.validateBookingTime("2026-12-23", slot, now)).toBeNull()
      expect(businessDateOf(r.bookingInstant("2026-12-23", slot))).toBe("2026-12-23")
    }
  })

  test("Blank: 17:00 → 23:30", async () => {
    const r = await rulesFor(12)
    expect([r.BOOKING_FIRST_SLOT, r.BOOKING_LAST_SLOT]).toEqual(["17:00", "23:30"])
    expect(r.BOOKING_HOURS).toEqual(["17", "18", "19", "20", "21", "22", "23"])
    expect(r.isBookingTime("17:00")).toBe(true)
    expect(r.isBookingTime("00:30")).toBe(false)
    expect(r.shiftServesBookingWindow("17:00:00", "05:00:00")).toBe(true)
  })

  test("cơ sở 1 giữ 19:00 → 01:00", async () => {
    const r = await rulesFor(1)
    expect([r.BOOKING_FIRST_SLOT, r.BOOKING_LAST_SLOT]).toEqual(["19:00", "01:00"])
    expect(r.BOOKING_HOURS).toEqual(["19", "20", "21", "22", "23", "00", "01"])
    expect(r.isBookingTime("00:45")).toBe(true)
  })
})
