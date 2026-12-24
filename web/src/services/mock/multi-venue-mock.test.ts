import { afterEach, describe, expect, test, vi } from "vitest"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

async function mockApiFor(venueId: number) {
  vi.stubEnv("VITE_VENUE_ID", String(venueId))
  vi.resetModules()
  const { MockGamApi } = await import("@/services/mock/server")
  return new MockGamApi({ businessDayWorkerEnabled: false })
}

describe("mock theo cơ sở", () => {
  test("MID9: catalog có bàn V1 và ghế BAR01, không có A1", async () => {
    const api = await mockApiFor(11)
    const catalog = await api.getCatalog()
    const codes = catalog.tables.map((t) => t.code)
    expect(codes).toContain("V1")
    expect(codes).toContain("BAR01")
    expect(codes).not.toContain("A1")
    await expect(api.getFloorState(new Date())).resolves.toBeTruthy()
  })

  test("Blank: catalog có 3 bàn Đứng và không có ghế bar", async () => {
    const api = await mockApiFor(12)
    const { DEMO_USERS } = await import("./seed")
    api.setSession(DEMO_USERS.find((user) => user.role === "RECEPTIONIST")!)
    const count = await api.getReceptionGuestCount("2030-01-01")
    expect(count.floorTables).toEqual({ current: 0, total: 17 })
    const text = await api.exportDailyBookingText("2030-01-01")
    expect(text).toContain("Tổng số bàn hiện tại: 0/17")
    for (const label of ["👑 VIP", "🅑 KHU B", "🅢 KHU S", "🅐 KHU A", "🅓 BÀN ĐỨNG", "🅝 KHU N"]) {
      expect(text).toContain(label)
    }
    const catalog = await api.getCatalog()
    expect(catalog.tables.map((t) => t.code)).toEqual(expect.arrayContaining(["DUNG1", "DUNG2", "DUNG3"]))
    expect(catalog.tables.some((t) => t.kind === "BAR_SEAT")).toBe(false)
    await expect(api.getFloorState(new Date())).resolves.toBeTruthy()
  })
})
