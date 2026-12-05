/**
 * Phiên 1/2/3 qua mock (feedback 04/12/2026).
 *
 * Mock là thứ Lễ tân và người kiểm thử nhìn thấy khi chạy dev, nên nó phải trả lời
 * giống máy chủ thật: hai phiên cùng tồn tại trên một bàn, availability đi theo phiên,
 * và text xuất ra có ` / ` cùng ký hiệu phiên.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { atBusinessTime, businessDateOf } from "@/lib/time"
import { clock } from "../clock"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

describe("phiên 1/2/3 (mock)", () => {
  let api: MockGamApi
  let bd: string
  let tableId: number

  beforeEach(async () => {
    clock.resetToScenario()
    api = new MockGamApi()
    api.setSession(DEMO_USERS[0])
    bd = businessDateOf(clock.now())
    tableId = (await api.getCatalog()).tables.find((t) => t.code === "C4")!.id
  })

  const book = (sessionNo: 1 | 2 | 3, contactName: string, time: string) =>
    api.createReservation({
      contactName,
      partySize: 2,
      expectedAt: atBusinessTime(bd, time),
      sourceCode: "HOTLINE",
      tableIds: [tableId],
      sessionNo,
    })

  it("hai phiên cùng tồn tại trên một bàn và đều hiện ra ở sơ đồ", async () => {
    await book(1, "Khách A", "22:00")
    await book(2, "Khách B", "23:00")
    const table = (await api.getFloorState(clock.now(), bd)).tables.find((t) => t.tableId === tableId)!
    expect(table.sessions?.map((s) => [s.sessionNo, s.displayName])).toEqual([
      [1, "Khách A"],
      [2, "Khách B"],
    ])
  })

  it("hai booking cùng số phiên trên một bàn vẫn bị chặn", async () => {
    await book(1, "Khách A", "22:00")
    await expect(book(1, "Khách trùng phiên", "23:00")).rejects.toMatchObject({ code: "TABLE_CONFLICT" })
  })

  it("hai phiên của một bàn không được trùng giờ hẹn", async () => {
    await book(1, "Khách A", "22:00")
    await expect(book(2, "Khách trùng giờ", "22:00")).rejects.toMatchObject({ code: "SESSION_TIME_TAKEN" })
    await expect(book(2, "Khách khác giờ", "22:30")).resolves.toBeTruthy()
  })

  it("availability trả lời theo phiên đang hỏi", async () => {
    await book(1, "Khách A", "22:00")
    const at = atBusinessTime(bd, "23:00")
    const rowOf = async (sessionNo: 1 | 2 | 3) =>
      (await api.getAvailability(at, 2, sessionNo)).tables.find((t) => t.tableId === tableId)!
    expect((await rowOf(1)).status).toBe("reserved")
    expect((await rowOf(2)).status).toBe("available")
  })

  it("walk-in tự nhận phiên còn trống khi phiên 1 đã có khách đặt", async () => {
    await book(1, "Khách đặt trước", "22:00")
    await api.seatWalkIn({ tableIds: [tableId], guestCount: 2, contactName: "Khách walk-in" })
    const table = (await api.getFloorState(clock.now(), bd)).tables.find((t) => t.tableId === tableId)!
    const seated = table.sessions?.find((s) => s.kind === "visit")
    expect(seated?.sessionNo).toBe(2)
    expect(table.sessions?.map((s) => s.sessionNo)).toEqual([1, 2])
  })

  it("chỉ báo bận khi cả ba phiên đã có khách đặt", async () => {
    await book(1, "Khách A", "22:00")
    await book(2, "Khách B", "22:30")
    await book(3, "Khách C", "23:00")
    await expect(
      api.seatWalkIn({ tableIds: [tableId], guestCount: 2, contactName: "Khách walk-in" }),
    ).rejects.toMatchObject({ code: "TABLE_CONFLICT" })
  })

  describe("đổi phiên của booking đã tạo (mục 6.3)", () => {
    /** Booking vừa tạo, đọc lại từ sổ để có version hiện hành. */
    const reload = async (reservationId: number) =>
      (await api.listReservations({ businessDate: bd })).find((r) => r.id === reservationId)!

    it("chuyển booking sang phiên trống và dời luôn chỗ giữ bàn", async () => {
      const created = await reload((await book(1, "Khách đặt nhầm phiên", "22:00")).reservationId)
      await api.changeBookingSession(created.id, created.version, 3)
      const table = (await api.getFloorState(clock.now(), bd)).tables.find((t) => t.tableId === tableId)!
      expect(table.sessions?.map((s) => [s.sessionNo, s.displayName])).toEqual([[3, "Khách đặt nhầm phiên"]])
    })

    it("không cho đổi sang phiên đã có khách khác", async () => {
      const created = await book(1, "Khách A", "22:00")
      await book(2, "Khách B", "23:00")
      const first = await reload(created.reservationId)
      await expect(api.changeBookingSession(first.id, first.version, 2)).rejects.toMatchObject({
        code: "TABLE_CONFLICT",
      })
    })

    it("không cho đổi phiên khi khách đã vào bàn", async () => {
      const created = await reload((await book(1, "Khách đã tới", "22:00")).reservationId)
      await api.checkIn({ reservationId: created.id, version: created.version, guestCount: 2 })
      const booking = await reload(created.id)
      await expect(api.changeBookingSession(booking.id, booking.version, 2)).rejects.toMatchObject({
        code: "INVALID_STATE",
      })
    })
  })

  it("text xuất ra nối hai phiên bằng ' / ' và gắn ký hiệu phiên 2", async () => {
    await book(1, "Khách A", "22:00")
    await book(2, "Khách B", "23:00")
    const line = (await api.exportDailyBookingText(bd)).split("\n").find((l) => l.startsWith("-C4:"))!
    expect(line).toContain(" / ")
    expect(line).toContain("2️⃣")
    expect(line).not.toContain("1️⃣")
  })
})
