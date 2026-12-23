import { beforeEach, describe, expect, it, vi } from "vitest"
import { emptyGuestMix } from "@/domain/guest-mix"
import { businessDateOf } from "@/lib/time"
import { isRedactedForWaiter } from "@/domain/waiter-privacy"
import { clock } from "../clock"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

/** Bản mô phỏng khu Social theo đúng luật của máy chủ (docs/api.md, mục Social). */
describe("khu Social (mock)", () => {
  let api: MockGamApi
  const as = (role: string) => api.setSession(DEMO_USERS.find((user) => user.role === role)!)
  const social = async () => (await api.getFloorState(clock.now())).social!
  const add = (partySize: number, guestName?: string, phone?: string) =>
    api.createSocialGroup({
      partySize,
      guestMix: emptyGuestMix(partySize),
      guestName,
      phone,
      idempotencyKey: crypto.randomUUID(),
    })
  const order = (visitId: number) =>
    api.addPaymentOrderRound(String(visitId), [{ name: "Bia", unit: "Chai", qty: 1, unitPriceVnd: 100_000 }])

  beforeEach(async () => {
    clock.resetToScenario()
    api = new MockGamApi()
    vi.spyOn(api as unknown as { latency: () => Promise<void> }, "latency").mockResolvedValue()
    as("RECEPTIONIST")
  })

  it("mặc định tắt; tắt thì không thêm được nhóm", async () => {
    expect((await api.getVenueSettings()).socialEnabled).toBe(false)
    expect(await social()).toBeNull()
    await expect(add(1)).rejects.toMatchObject({ code: "SOCIAL_DISABLED" })
  })

  it("cộng dồn nhiều nhóm, khách không tên đọc theo số thứ tự; không đụng số đếm bàn", async () => {
    await api.setSocialEnabled(true)
    const bd = businessDateOf(clock.now())
    const before = await api.getReceptionGuestCount(bd)
    await add(4, "Anh Nam")
    await add(1)
    expect(await social()).toMatchObject({
      groupCount: 2,
      guestCount: 5,
      groups: [
        { label: "Anh Nam", payment: "NONE" },
        { label: "Khách lẻ #2", guestName: null },
      ],
    })
    expect((await api.getReceptionGuestCount(bd)).live).toEqual(before.live)
    expect(await api.exportDailyBookingText(bd)).toContain("SOCIAL (2 nhóm, 5 khách)\n\n-Anh Nam 4p ")
    expect(await api.exportDailyBookingText(bd)).toContain("-Khách lẻ: 1p (1 nhóm)")
  })

  it("sửa nhóm; khách đã lưu số điện thoại thì không bỏ trống tên được", async () => {
    await api.setSocialEnabled(true)
    await add(2, "Lan", "0912345678")
    const [group] = (await social()).groups
    const mix = { ...emptyGuestMix(1), russian: 2 }
    await api.updateSocialGroup({ visitId: group!.visitId, version: group!.version, partySize: 3, guestMix: mix })
    const [edited] = (await social()).groups
    expect(edited).toMatchObject({ label: "Lan", partySize: 3, guestMix: mix, phoneLast3: "678" })
    await expect(
      api.updateSocialGroup({ ...edited!, visitId: edited!.visitId, guestName: null, guestMix: mix }),
    ).rejects.toMatchObject({ code: "INVALID_GUEST_NAME" })
  })

  it("nhóm còn món chưa trả thì chưa về được, xóa hẳn cũng bị chặn, và khu chưa tắt được", async () => {
    await api.setSocialEnabled(true)
    const { visitId } = await add(2, "Nam")
    order(visitId)
    const [group] = (await social()).groups
    expect(group!.payment).toBe("OPEN")
    await expect(api.endVisit(visitId, group!.version)).rejects.toMatchObject({ code: "SOCIAL_GROUP_UNPAID" })
    await expect(api.purgeVisit({ id: visitId, version: group!.version })).rejects.toMatchObject({
      code: "ENTRY_HAS_SALES",
    })
    await expect(api.setSocialEnabled(false)).rejects.toMatchObject({ code: "SOCIAL_HAS_OPEN_GROUPS" })
  })

  it("nhóm về hoặc xóa hẳn thì biến khỏi danh sách; hết nhóm thì tắt được", async () => {
    await api.setSocialEnabled(true)
    await add(2, "Nam")
    await add(1)
    const [first, second] = (await social()).groups
    await api.endVisit(first!.visitId, first!.version)
    await api.purgeVisit({ id: second!.visitId, version: second!.version })
    expect(await social()).toMatchObject({ groupCount: 0, guestCount: 0 })
    expect((await api.setSocialEnabled(false)).socialEnabled).toBe(false)
  })

  it("xếp vào bàn: cùng lượt khách, bill đi theo, rời khu Social", async () => {
    await api.setSocialEnabled(true)
    const table = (await api.getCatalog()).tables.find((t) => t.code === "C4")!
    const { visitId } = await add(2, "Nam")
    order(visitId)
    const [group] = (await social()).groups
    await api.seatSocialGroup({ visitId, version: group!.version, tableIds: [table.id] })
    const floor = await api.getFloorState(clock.now())
    expect(floor.social).toMatchObject({ groupCount: 0 })
    expect(floor.tables.find((t) => t.tableId === table.id)?.claim).toMatchObject({ visitId, displayName: "Nam" })
    as("CASHIER")
    expect((await api.listPaymentOpen()).find((row) => row.visitId === String(visitId))).toMatchObject({
      code: "C4",
      tables: ["C4"],
    })
  })

  it("Thu ngân thấy tên nhóm thay mã bàn; Phục vụ không nhận SĐT hay khách theo tệp", async () => {
    await api.setSocialEnabled(true)
    const { visitId } = await add(2, "Nam", "0912345678")
    order(visitId)
    as("CASHIER")
    expect((await api.listPaymentOpen()).find((row) => row.visitId === String(visitId))).toMatchObject({
      code: "Social · Nam",
      tables: [],
      social: true,
    })
    as("WAITER")
    const { floor } = await api.getWaiterFloor(businessDateOf(clock.now()))
    expect(floor.social?.groups[0]).toMatchObject({ visitId, label: "Nam", partySize: 2 })
    expect(floor.social?.groups[0]).not.toHaveProperty("phoneLast3")
    expect(floor.social?.groups[0]).not.toHaveProperty("guestMix")
    expect(isRedactedForWaiter(floor)).toBe(true)
  })
})
