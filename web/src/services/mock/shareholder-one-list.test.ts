/** 22/12/2026: trang Cổ đông và form đặt bàn dùng chung một danh sách, cùng luật với máy chủ (migration 0079). */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { clock } from "../clock"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

let api: MockGamApi
beforeEach(() => {
  clock.resetToScenario()
  api = new MockGamApi({ businessDayWorkerEnabled: false })
  vi.spyOn(api as unknown as { latency: () => Promise<void> }, "latency").mockResolvedValue()
  api.setSession(DEMO_USERS.find((user) => user.role === "RECEPTIONIST")!)
})

const form = async () =>
  (await api.listReferrers()).filter((item) => item.kind === "SHAREHOLDER").map((item) => item.label)
const page = async () => (await api.listShareholders()).map((item) => item.name)

describe("một danh sách cổ đông", () => {
  it("hai chỗ luôn hiện cùng người, cùng thứ tự", async () => {
    const start = await form()
    expect(await page()).toEqual(start)

    const added = await api.addShareholder({ name: "Anh Tuấn QL", phoneNumber: "0901234678" })
    await api.createReferrer({ kind: "SHAREHOLDER", displayName: "Sếp Hoàng" })
    expect(await form()).toEqual([...start, "Anh Tuấn QL", "Sếp Hoàng"])
    expect(await page()).toEqual(await form())

    await api.removeShareholder(added.id, added.version)
    expect(await form()).toEqual([...start, "Sếp Hoàng"])
    expect(await page()).toEqual(await form())
  })

  it("thiếu quyền booking.shareholder.manage thì trang Cổ đông và nhãn 💎 không sửa được danh sách", async () => {
    const added = await api.addShareholder({ name: "Anh Tuấn QL", phoneNumber: "0901234678" })
    const customer = (await api.lookupCustomers("0901234678")).items[0]
    vi.spyOn(api as unknown as { require: (permission: string) => void }, "require").mockImplementation((permission) => {
      if (permission === "booking.shareholder.manage") throw new Error("denied")
    })
    await expect(api.addShareholder({ name: "Hưng", phoneNumber: null })).rejects.toThrow("denied")
    await expect(api.removeShareholder(added.id, added.version)).rejects.toThrow("denied")
    const edit = { version: customer.version, name: "Chị Lan" }
    await expect(api.updateCustomerProfile(customer.id, { ...edit, isShareholder: false })).rejects.toThrow("denied")
    expect(await api.updateCustomerProfile(customer.id, { ...edit, isShareholder: true })).toMatchObject({ name: "Chị Lan" })
  })

  it("thêm SĐT cho cổ đông đang chỉ có tên; trùng tên không SĐT thì báo", async () => {
    const count = (await page()).length
    await expect(api.addShareholder({ name: "Mr Bình", phoneNumber: null })).rejects.toMatchObject({
      code: "REFERRER_DUPLICATE",
    })
    expect(await api.addShareholder({ name: "Mr Bình", phoneNumber: "0901234678" })).toMatchObject({
      name: "Mr Bình",
      phoneNumber: "+84901234678",
    })
    expect(await page()).toHaveLength(count)
  })
})
