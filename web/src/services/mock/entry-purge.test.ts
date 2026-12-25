import { beforeEach, describe, expect, it, vi } from "vitest"
import { addDays, atBusinessTime, businessDateOf } from "@/lib/time"
import { clock } from "../clock"
import type { MockDb } from "./db"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

const NAME = "Khách nhập nhầm"

/** Bản mô phỏng theo đúng luật của máy chủ (docs/api.md, mục Xóa hẳn lượt nhập nhầm). */
describe("xóa hẳn lượt nhập nhầm (mock)", () => {
  let api: MockGamApi
  let db: MockDb
  let bd: string
  let tableId: number

  beforeEach(async () => {
    clock.resetToScenario()
    api = new MockGamApi()
    vi.spyOn(api as unknown as { latency: () => Promise<void> }, "latency").mockResolvedValue()
    api.setSession(DEMO_USERS.find((user) => user.role === "RECEPTIONIST")!)
    db = (api as unknown as { db: MockDb }).db
    bd = businessDateOf(clock.now())
    tableId = (await api.getCatalog()).tables.find((t) => t.code === "C4")!.id
  })

  const book = async (patch: { date?: string; tableIds?: number[]; phone?: string } = {}) => {
    const { reservationId: id } = await api.createReservation({
      contactName: NAME,
      phone: patch.phone,
      partySize: 2,
      expectedAt: atBusinessTime(patch.date ?? bd, "23:00"),
      sourceCode: "HOTLINE",
      tableIds: patch.tableIds ?? [tableId],
    })
    return db.reservations.get(id)!
  }
  const walkIn = async () => {
    const { visitId } = await api.seatWalkIn({ tableIds: [tableId], guestCount: 2, contactName: NAME })
    return db.visits.get(visitId)!
  }
  const sizes = () =>
    Object.fromEntries(
      Object.entries(db).flatMap(([name, rows]) => (rows instanceof Map ? [[name, rows.size] as const] : [])),
    )
  const tableState = async () => (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!.state
  const lastOp = () => db.ops[db.ops.length - 1]

  it("booking có hồ sơ khách mới: không còn dòng nào, nhật ký còn đúng một dòng không có tên", async () => {
    const before = sizes()
    const opsBefore = db.ops.length
    const r = await book({ phone: "0912345678" })
    expect(await api.purgeBooking({ id: r.id, version: r.version })).toMatchObject({
      summary: "Đã xóa hẳn lượt nhập nhầm.",
      undoable: false,
    })
    expect(sizes()).toEqual(before)
    expect(db.ops).toHaveLength(opsBefore + 1)
    expect(lastOp()).toMatchObject({ action: "ENTRY_PURGED", isUndoable: false, undo: [] })
    expect(lastOp().summary).toContain("C4")
    expect(JSON.stringify(db.ops)).not.toContain(NAME)
    expect((await api.listOperations(50)).map((op) => op.action)).not.toContain("ENTRY_PURGED")
    expect(await tableState()).toBe("free")
  })

  it("walk-in và booking đã check-in: xóa cả lượt khách lẫn booking, bàn trống lại", async () => {
    const before = sizes()
    const v = await walkIn()
    await api.purgeVisit({ id: v.id, version: v.version })
    expect(sizes()).toEqual(before)

    const r = await book()
    await api.checkIn({ reservationId: r.id, version: r.version, guestCount: 2 })
    const seated = db.visits.get(db.reservations.get(r.id)!.visitId!)!
    await api.purgeVisit({ id: seated.id, version: seated.version })
    expect(sizes()).toEqual(before)
    expect(await tableState()).toBe("free")
  })

  it("khách cũ: chỉ mất lượt này, hồ sơ và booking khác còn nguyên", async () => {
    const first = await book({ phone: "0912345678" })
    const other = (await api.getCatalog()).tables.find((t) => t.code === "C5")!.id
    const second = await book({ phone: "0912345678", tableIds: [other] })
    expect(second.customerId).toBe(first.customerId)
    await api.purgeBooking({ id: second.id, version: second.version })
    expect(db.customers.has(first.customerId!)).toBe(true)
    expect(db.reservations.has(first.id)).toBe(true)
  })

  it("hồ sơ đã nối với một cổ đông: vẫn giữ, liên kết còn nguyên", async () => {
    const r = await book({ phone: "0912345678" })
    const links = (api as unknown as { shareholderCustomers: Map<number, number> }).shareholderCustomers
    const shareholder = (await api.listShareholders())[0]
    links.set(shareholder.id, r.customerId!)
    await api.purgeBooking({ id: r.id, version: r.version })
    expect(db.customers.has(r.customerId!)).toBe(true)
    expect((await api.listShareholders())[0]).toMatchObject({ id: shareholder.id, phoneNumber: "+84912345678" })
  })

  it("lượt không tên được gán khách mới: hồ sơ mất theo; gán khách cũ: hồ sơ còn", async () => {
    const receptionist = DEMO_USERS.find((user) => user.role === "RECEPTIONIST")!
    const assignAndPurge = async () => {
      api.setSession(receptionist)
      const { visitId } = await api.seatWalkIn({ tableIds: [tableId], guestCount: 2 })
      api.setSession(DEMO_USERS.find((user) => user.role === "OWNER")!)
      const v = db.visits.get(visitId)!
      const { customerCreated } = await api.assignAnonymousVisit({
        visitId,
        version: v.version,
        phone: "0912345678",
        displayName: NAME,
      })
      api.setSession(receptionist)
      await api.purgeVisit({ id: visitId, version: v.version })
      return customerCreated
    }
    const before = sizes()
    expect(await assignAndPurge()).toBe(true)
    expect(sizes()).toEqual(before)

    const other = await book({ phone: "0912345678" })
    await api.cancelReservation(other.id, other.version, "OTHER", "đổi ý")
    const kept = sizes()
    expect(await assignAndPurge()).toBe(false)
    expect(sizes()).toEqual(kept)
  })

  it("booking của ngày sau: xóa hẳn được", async () => {
    const before = sizes()
    const r = await book({ date: addDays(bd, 1), phone: "0912345678" })
    await api.purgeBooking({ id: r.id, version: r.version })
    expect(sizes()).toEqual(before)
  })

  it("từ chối khi đã thanh toán, đã trả bàn, khác ngày, sai phiên bản hoặc thiếu quyền", async () => {
    const v = await walkIn()
    await expect(api.purgeVisit({ id: v.id, version: v.version + 1 })).rejects.toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
    })
    v.paidMarkedAt = clock.now()
    await expect(api.purgeVisit({ id: v.id, version: v.version })).rejects.toMatchObject({
      status: 409,
      code: "ENTRY_HAS_SALES",
      message: "Khách đã gọi món hoặc có hóa đơn nên không xóa hẳn được. Hãy dùng Trả bàn.",
    })
    v.paidMarkedAt = null
    await api.endVisit(v.id, v.version)
    await expect(api.purgeVisit({ id: v.id, version: v.version })).rejects.toMatchObject({
      status: 409,
      code: "ENTRY_NOT_PURGEABLE",
    })
    const tomorrow = await book({ date: addDays(bd, 1) })
    tomorrow.businessDate = addDays(bd, -1)
    await expect(api.purgeBooking({ id: tomorrow.id, version: tomorrow.version })).rejects.toMatchObject({
      status: 409,
      code: "ENTRY_NOT_PURGEABLE",
      message: "Không xóa hẳn được lượt của ngày đã qua. Hãy dùng Hủy booking.",
    })
    api.setSession({ ...DEMO_USERS[0], role: "WAITER" })
    await expect(api.purgeBooking({ id: tomorrow.id, version: tomorrow.version })).rejects.toMatchObject({ status: 403 })
    expect(db.reservations.has(tomorrow.id)).toBe(true)
  })
})
