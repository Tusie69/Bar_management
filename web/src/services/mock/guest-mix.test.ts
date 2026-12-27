import { beforeEach, describe, expect, it, vi } from "vitest"
import { emptyGuestMix, type GuestMix } from "@/domain/guest-mix"
import { addDays, atBusinessTime, businessDateOf } from "@/lib/time"
import { clock } from "../clock"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

// Quán có chia khách theo tệp (MID9, Blank); mặc định của bộ test là 21GAM, không chia.
vi.mock("@/domain/guest-mix-venue", () => ({ guestMixEnabled: true }))

const MIX: GuestMix = { local: 2, russian: 3, european: 0, asian: 0, foreignUnknown: 0 }

/** Mock phải cư xử như máy chủ (docs/api.md, mục guestMix), nên test đi theo từng luật ở đó. */
describe("đếm khách theo tệp (mock)", () => {
  let api: MockGamApi
  let bd: string
  let tableId: number

  beforeEach(async () => {
    clock.resetToScenario()
    api = new MockGamApi()
    vi.spyOn(api as unknown as { latency: () => Promise<void> }, "latency").mockResolvedValue()
    api.setSession(DEMO_USERS[0])
    bd = businessDateOf(clock.now())
    tableId = (await api.getCatalog()).tables.find((t) => t.code === "C4")!.id
  })

  const create = (patch: { guestMix?: GuestMix; tableIds?: number[]; date?: string } = {}) =>
    api.createReservation({
      contactName: "Khách tệp",
      partySize: 5,
      expectedAt: atBusinessTime(patch.date ?? bd, "23:00"),
      sourceCode: "HOTLINE",
      tableIds: patch.tableIds,
      guestMix: "guestMix" in patch ? patch.guestMix : MIX,
    })
  /** Booking đặt trước ngày có ô quốc tịch. */
  const unclassify = (id: number) => {
    const { db } = api as unknown as { db: { reservations: Map<number, { guestMix?: GuestMix | null }> } }
    db.reservations.get(id)!.guestMix = null
  }
  const booking = async (id: number, date = bd) =>
    (await api.listReservations({ businessDate: date })).find((r) => r.id === id)!
  const claim = async () => (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!.claim!
  const entryOf = async (id: number) => (await api.listWaitlist(bd)).find((e) => e.id === id)!

  it("tạo booking lưu quốc tịch; không gửi hoặc còn Chưa rõ thì từ chối", async () => {
    expect((await booking((await create({ guestMix: MIX })).reservationId)).guestMix).toEqual(MIX)
    await expect(create({ guestMix: undefined })).rejects.toMatchObject({ status: 400, code: "GUEST_MIX_REQUIRED" })
    await expect(create({ guestMix: { ...MIX, russian: 2, foreignUnknown: 1 } })).rejects.toMatchObject({
      code: "GUEST_MIX_REQUIRED",
    })
  })

  it.each([
    [{ ...MIX, russian: 2 }, "Tổng khách theo quốc tịch phải bằng số khách."],
    [{ ...MIX, local: 6, russian: -1 }, "Số khách theo quốc tịch phải là số nguyên từ 0 trở lên."],
  ])("từ chối tệp sai như máy chủ: %j", async (guestMix, message) => {
    const refused = { status: 400, code: "INVALID_GUEST_MIX", message }
    await expect(create({ guestMix })).rejects.toMatchObject(refused)
    await expect(api.seatWalkIn({ tableIds: [tableId], guestCount: 5, guestMix })).rejects.toMatchObject(refused)
    await expect(
      api.addWaitlist({
        kind: "WALK_IN",
        contactName: "Nhóm tệp",
        partySize: 5,
        guestMix,
        channel: "IN_PERSON",
        preferenceMode: "ANY",
        preferences: [],
      }),
    ).rejects.toMatchObject(refused)
    const row = await booking((await create({ tableIds: [tableId] })).reservationId)
    await expect(api.updateReservation({ id: row.id, version: row.version, guestMix })).rejects.toMatchObject(refused)
    await expect(
      api.checkIn({ reservationId: row.id, version: row.version, guestCount: 5, guestMix }),
    ).rejects.toMatchObject(refused)
  })

  it("sửa booking: giữ quốc tịch khi số khách không đổi, đổi số thì phải gửi kèm quốc tịch", async () => {
    const { reservationId: id } = await create({ guestMix: MIX })
    const edit = async (patch: { partySize?: number; note?: string; guestMix?: GuestMix | null }) => {
      await api.updateReservation({ id, version: (await booking(id)).version, ...patch })
      return (await booking(id)).guestMix
    }
    expect(await edit({ note: "ghi chú" })).toEqual(MIX)
    expect(await edit({ partySize: 5 })).toEqual(MIX)
    await expect(edit({ partySize: 6 })).rejects.toMatchObject({ code: "GUEST_MIX_REQUIRED" })
    expect(await edit({ partySize: 6, guestMix: { ...MIX, asian: 1 } })).toEqual({ ...MIX, asian: 1 })
    await expect(edit({ guestMix: null })).rejects.toMatchObject({ code: "GUEST_MIX_REQUIRED" })
  })

  it("check-in chép tệp sang lượt khách, hủy check-in trả lại đúng tệp", async () => {
    const row = await booking((await create({ guestMix: MIX, tableIds: [tableId] })).reservationId)
    expect(await claim()).toMatchObject({ kind: "reservation", partySize: 5, guestMix: MIX })
    await api.checkIn({ reservationId: row.id, version: row.version, guestCount: 5 })
    const seated = await claim()
    expect(seated).toMatchObject({ kind: "visit", partySize: 5, guestMix: MIX })
    const undone = await api.undoCheckIn(seated.visitId!, seated.version)
    expect(undone).toMatchObject({ partySize: 5, guestMix: MIX })
    expect((await booking(row.id)).guestMix).toEqual(MIX)
  })

  it("sửa số khách ở hộp check-in ghi vào cả booking lẫn lượt khách", async () => {
    const row = await booking((await create({ guestMix: MIX, tableIds: [tableId] })).reservationId)
    const arrived = { ...MIX, asian: 2 }
    await api.checkIn({ reservationId: row.id, version: row.version, guestCount: 7, guestMix: arrived })
    expect(await claim()).toMatchObject({ partySize: 7, guestMix: arrived })
    expect(await booking(row.id)).toMatchObject({ partySize: 7, guestMix: arrived })
    expect((await api.listVisits(bd)).find((v) => v.reservationId === row.id)).toMatchObject({
      guestCount: 7,
      guestMix: arrived,
    })
  })

  it("check-in đổi số mà không gửi tệp, hoặc gửi null, thì về chưa phân loại", async () => {
    const first = await booking((await create({ guestMix: MIX, tableIds: [tableId] })).reservationId)
    await api.checkIn({ reservationId: first.id, version: first.version, guestCount: 6 })
    expect(await claim()).toMatchObject({ partySize: 6, guestMix: null })
    const seated = await claim()
    const undone = await api.undoCheckIn(seated.visitId!, seated.version)
    const again = await booking(first.id)
    expect(undone).toMatchObject({ partySize: 6, guestMix: null })
    await api.updateReservation({ id: first.id, version: again.version, partySize: 5, guestMix: MIX })
    const reclassified = await booking(first.id)
    await api.checkIn({ reservationId: first.id, version: reclassified.version, guestCount: 5, guestMix: null })
    expect(await claim()).toMatchObject({ partySize: 5, guestMix: null })
  })

  it("walk-in và phiên của bàn mang tệp", async () => {
    await api.seatWalkIn({ tableIds: [tableId], guestCount: 5, guestMix: MIX })
    const table = (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!
    expect(table.claim).toMatchObject({ partySize: 5, guestMix: MIX })
    expect(table.sessions![0]).toMatchObject({ partySize: 5, guestMix: MIX })
  })

  it("khách chờ mang tệp sang booking khi được gán bàn", async () => {
    const { entryId } = await api.addWaitlist({
      kind: "WALK_IN",
      contactName: "Nhóm tệp",
      partySize: 5,
      guestMix: MIX,
      channel: "IN_PERSON",
      preferenceMode: "ANY",
      preferences: [],
    })
    const entry = await entryOf(entryId)
    expect(entry.guestMix).toEqual(MIX)
    const seated = await api.seatWaitlist({ entryId, version: entry.version, guestCount: 5, tableIds: [tableId] })
    expect((await booking(seated.reservationId!)).guestMix).toEqual(MIX)
    expect(await entryOf(entryId)).toMatchObject({ partySize: 5, guestMix: MIX })
    expect(await claim()).toMatchObject({ partySize: 5, guestMix: MIX })
  })

  it("khách chờ từ booking chưa phân loại không tự có tệp", async () => {
    const { reservationId } = await create()
    unclassify(reservationId)
    const { entryId } = await api.addWaitlist({
      kind: "ADVANCE_RESERVATION",
      reservationId,
      channel: "IN_PERSON",
      preferenceMode: "ANY",
      preferences: [],
    })
    expect((await entryOf(entryId)).guestMix).toBeNull()
  })

  it("text Zalo ghi tệp trên dòng bàn và dòng tổng của ca", async () => {
    const day = addDays(bd, 3)
    expect(await api.exportDailyBookingText(day)).toContain("Tổng khách Local: 0\n")
    await create({ guestMix: MIX, tableIds: [tableId], date: day })
    await create({ guestMix: emptyGuestMix(5), date: day })
    const text = await api.exportDailyBookingText(day)
    expect(text).toContain("Khách tệp 5p (Local 2, NNN Nga 3) 23h00")
    expect(text).toMatch(
      /Tổng bàn\/ Tổng khách: 2\/10\nTổng khách Local: 7\nTổng khách NNN: 3 \(NNN Âu 0, NNN Nga 3, NNN Á 0\)\nTổng bàn Walk-in/,
    )
    unclassify((await create({ date: day })).reservationId)
    expect(await api.exportDailyBookingText(day)).toContain("NNN Á 0)\nKhách chưa phân loại: 5\n")
  })

  it("dòng tổng của ca tính cả walk-in, không tính lượt nhập sai", async () => {
    const totals = async () =>
      /Tổng khách Local: (\d+)\nTổng khách NNN: (\d+)/
        .exec(await api.exportDailyBookingText(bd))
        ?.slice(1)
        .map(Number) ?? [0, 0]
    const before = await totals()
    const row = await booking((await create({ guestMix: MIX, tableIds: [tableId] })).reservationId)
    await api.checkIn({ reservationId: row.id, version: row.version, guestCount: 5 })
    const seated = await claim()
    await api.undoCheckIn(seated.visitId!, seated.version)
    expect(await totals()).toEqual([before[0] + 2, before[1] + 3])
    const other = (await api.getCatalog()).tables.find((t) => t.code === "C5")!.id
    await api.seatWalkIn({ tableIds: [other], guestCount: 5, guestMix: MIX })
    expect(await totals()).toEqual([before[0] + 4, before[1] + 6])
  })
})
