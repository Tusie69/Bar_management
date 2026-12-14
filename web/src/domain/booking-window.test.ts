/**
 * Khung giờ nhận đặt bàn riêng từng quán (biên bản họp anh Bằng 14/12/2026): MID9 19:30–23:30,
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
  test("MID9: 19:30 → 23:30", async () => {
    const r = await rulesFor(11)
    expect([r.BOOKING_FIRST_SLOT, r.BOOKING_LAST_SLOT]).toEqual(["19:30", "23:30"])
    expect(r.BOOKING_SLOTS[0]).toBe("19:30")
    expect(r.BOOKING_SLOTS.at(-1)).toBe("23:30")
    expect(r.BOOKING_HOURS).toEqual(["19", "20", "21", "22", "23"])
    expect(r.isBookingTime("19:25")).toBe(false)
    expect(r.isBookingTime("23:35")).toBe(false)
    expect(r.isBookingTime("01:00")).toBe(false)
    expect(r.isBookingTime("23:30")).toBe(true)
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
