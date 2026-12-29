import { beforeEach, describe, expect, it, vi } from "vitest"
import { businessDateOf } from "@/lib/time"
import { clock } from "../clock"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

describe("bàn C3, A7 (mock)", () => {
  let api: MockGamApi
  const as = (role: string) => api.setSession(DEMO_USERS.find((user) => user.role === role)!)
  const codes = async () => (await api.getCatalog()).tables.map((t) => t.code)

  beforeEach(() => {
    clock.resetToScenario()
    api = new MockGamApi()
    vi.spyOn(api as unknown as { latency: () => Promise<void> }, "latency").mockResolvedValue()
    as("RECEPTIONIST")
  })

  it("mặc định ẩn; bật thì mọi sơ đồ có hai bàn, tắt thì mất", async () => {
    expect(await api.getOptionalTables()).toEqual({ available: true, visible: false, codes: ["A7", "C3"] })
    expect(await codes()).not.toContain("C3")
    expect((await api.setOptionalTablesVisible(true)).visible).toBe(true)
    expect(await codes()).toEqual(expect.arrayContaining(["A7", "C3"]))
    const floor = await api.getFloorState(clock.now())
    expect(floor.tables.map((t) => t.tableId)).toContain(24)
    await api.setOptionalTablesVisible(false)
    expect(await codes()).not.toContain("A7")
  })

  it("bàn đang có booking thì không ẩn, báo đúng bàn và ngày", async () => {
    await api.setOptionalTablesVisible(true)
    const c3 = (await api.getCatalog()).tables.find((t) => t.code === "C3")!
    const today = businessDateOf(clock.now())
    await api.createReservation({
      contactName: "Khách thử",
      partySize: 2,
      expectedAt: new Date(Math.ceil(clock.now().getTime() / 300_000) * 300_000 + 60 * 60_000),
      sourceCode: (await api.getCatalog()).sources[0]!.code,
      tableIds: [c3.id],
      note: null,
      idempotencyKey: crypto.randomUUID(),
    } as never)
    await expect(api.setOptionalTablesVisible(false)).rejects.toMatchObject({
      status: 409,
      code: "OPTIONAL_TABLE_IN_USE",
      details: { tables: [{ code: "C3", reason: "BOOKED", date: today }] },
    })
    expect(await codes()).toContain("C3")
  })

  it("không có quyền bàn sơ cua thì không đổi được", async () => {
    as("WAITER")
    await expect(api.setOptionalTablesVisible(true)).rejects.toMatchObject({ status: 403 })
  })
})
