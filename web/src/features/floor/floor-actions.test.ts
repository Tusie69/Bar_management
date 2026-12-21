import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "@/services"
import { receptionFloorOps } from "./floor-actions"

describe("receptionFloorOps", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(api, "moveClaim").mockResolvedValue({} as never)
    vi.spyOn(api, "combineTables").mockResolvedValue({} as never)
  })

  it("đổi bàn khách gọi moveClaim với bộ bàn cuối", async () => {
    await receptionFloorOps.moveVisit({ visitId: 9, version: 3, currentTableIds: [2], tableIds: [5] })
    expect(api.moveClaim).toHaveBeenCalledWith({
      claim: { visitId: 9, version: 3 },
      tableIds: [5],
      overrideReason: undefined,
    })
  })

  it("đổi bàn chuyển tiếp lý do ghi đè và cờ xác nhận", async () => {
    await receptionFloorOps.moveVisit({
      visitId: 9,
      version: 3,
      currentTableIds: [2],
      tableIds: [5],
      overrideReason: "khách quen",
      capacityOverrideConfirmed: true,
    })
    expect(api.moveClaim).toHaveBeenCalledWith({
      claim: { visitId: 9, version: 3 },
      tableIds: [5],
      overrideReason: "khách quen",
      capacityOverrideConfirmed: true,
    })
  })

  it("ghép bàn khách chỉ gửi bàn thêm", async () => {
    await receptionFloorOps.combineVisit({ visitId: 9, version: 3, currentTableIds: [2], tableIds: [2, 5] })
    expect(api.combineTables).toHaveBeenCalledWith({ claim: { visitId: 9, version: 3 }, addTableIds: [5] })
  })

  it("ghép bàn chuyển tiếp cờ xác nhận", async () => {
    await receptionFloorOps.combineVisit({
      visitId: 9,
      version: 3,
      currentTableIds: [2],
      tableIds: [2, 5],
      spareOverrideConfirmed: true,
    })
    expect(api.combineTables).toHaveBeenCalledWith({
      claim: { visitId: 9, version: 3 },
      addTableIds: [5],
      spareOverrideConfirmed: true,
    })
  })
})
