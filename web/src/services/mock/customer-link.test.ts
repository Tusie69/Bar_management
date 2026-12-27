import { beforeEach, describe, expect, it, vi } from "vitest"
import { emptyGuestMix, type GuestMix } from "@/domain/guest-mix"
import { atBusinessTime, businessDateOf } from "@/lib/time"
import { clock } from "../clock"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

vi.mock("@/domain/guest-mix-venue", () => ({ guestMixEnabled: true }))

const FIVE: GuestMix = { ...emptyGuestMix(2), russian: 3 }
const SEVEN: GuestMix = { ...FIVE, asian: 2, asianDetail: { chinese: 0, indian: 0, japanese: 0, korean: 2 } }

describe("sửa số khách và gắn khách (mock)", () => {
  let api: MockGamApi
  let bd: string
  let tableId: number
  let keys = 0

  beforeEach(async () => {
    clock.resetToScenario()
    api = new MockGamApi()
    vi.spyOn(api as unknown as { latency: () => Promise<void> }, "latency").mockResolvedValue()
    api.setSession(DEMO_USERS[0])
    bd = businessDateOf(clock.now())
    tableId = (await api.getCatalog()).tables.find((t) => t.code === "C4")!.id
  })

  const customers = () => (api as unknown as { db: { customers: Map<number, unknown> } }).db.customers.size
  const book = async (
    contactName: string,
    patch: { phone?: string; customerId?: number; tableIds?: number[] } = {},
  ) => {
    const { reservationId } = await api.createReservation({
      contactName,
      partySize: 5,
      guestMix: FIVE,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
      ...patch,
    })
    return booking(reservationId)
  }
  const booking = async (id: number) => (await api.listReservations({ businessDate: bd })).find((r) => r.id === id)!
  const claim = async () => (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!.claim!
  const link = (
    id: number,
    version: number,
    choice: { customerId: number | null } | { phone: string },
    confirmTransfer?: boolean,
  ) =>
    api.linkCustomer({
      kind: "reservation",
      id,
      version,
      idempotencyKey: `gan-khach-${(keys += 1)}`,
      ...choice,
      ...(confirmTransfer ? { confirmTransfer } : {}),
    })

  it("bàn đang ngồi: sửa 5 thành 7 đổi cả lượt và booking; phiên bản cũ bị từ chối", async () => {
    const row = await book("Khách đổi số", { tableIds: [tableId] })
    await api.checkIn({ reservationId: row.id, version: row.version, guestCount: 5 })
    const seated = await claim()
    const entry = { kind: "visit" as const, id: seated.visitId!, version: seated.version }
    await api.updateGuests({ ...entry, partySize: 7, guestMix: SEVEN })
    expect(await claim()).toMatchObject({ partySize: 7, guestMix: SEVEN })
    expect(await booking(row.id)).toMatchObject({ partySize: 7, guestMix: SEVEN })
    await expect(api.updateGuests({ ...entry, partySize: 5, guestMix: FIVE })).rejects.toMatchObject({ status: 409 })
    expect((await claim()).partySize).toBe(7)
  })

  it("hai khách trùng tên, chỉ có tên: không sinh hồ sơ, cùng nằm trong danh sách chưa gắn", async () => {
    const before = customers()
    const first = await book("Trùng Tên Thử")
    const second = await book("Trùng Tên Thử")
    expect(customers()).toBe(before)
    expect([first.customerId, second.customerId]).toEqual([null, null])
    const names = (await api.listUnlinkedEntries({ date: bd, name: "trung ten" })).map((entry) => entry.id)
    expect(names.sort()).toEqual([first.id, second.id].sort())
  })

  it("gắn bằng số mới, chuyển khách phải xác nhận, gắn nhầm thì bỏ gắn được", async () => {
    const before = customers()
    const row = await book("Khách gắn sau")
    const created = await link(row.id, row.version, { phone: "0900000451" })
    expect(customers()).toBe(before + 1)
    expect(await booking(row.id)).toMatchObject({ customerId: created.customer!.id, classification: "NEW" })

    const other = await book("Khách khác", { phone: "0900000452" })
    await expect(link(row.id, created.version, { customerId: other.customerId! })).rejects.toMatchObject({
      code: "CUSTOMER_TRANSFER_CONFIRM_REQUIRED",
    })
    const moved = await link(row.id, created.version, { customerId: other.customerId! }, true)
    expect(moved.customer!.id).toBe(other.customerId)
    expect((await link(row.id, moved.version, { customerId: null })).customer).toBeNull()
    expect((await booking(row.id)).customerId).toBeNull()
  })

  it("đặt bàn bằng khách cũ đã chạm: không tạo hồ sơ mới", async () => {
    const known = await book("Khách quen", { phone: "0900000453" })
    const before = customers()
    expect((await book("Khách quen", { customerId: known.customerId! })).customerId).toBe(known.customerId)
    expect(customers()).toBe(before)
  })
})
