/**
 * 20/12/2026 — tag phụ của nguồn đặt bàn: mock giữ cùng luật với backend
 * (`api/test/booking-referrers.mysql.test.ts`) và nút ⭐ đếm đúng bàn có cổ đông.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ClaimView, FloorTableState } from "@/domain/models"
import { iconKeysForSourceChange, shareholderSpotlight, validateReferrerSelection } from "@/domain/referrers"
import { atBusinessTime, businessDateOf } from "@/lib/time"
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

const base = () => ({
  contactName: "Khach co dong",
  expectedAt: atBusinessTime(businessDateOf(clock.now()), "23:00"),
  tableIds: [],
  partySize: 3,
  sourceCode: "SHAREHOLDER" as const,
})

async function shareholderId(name: string): Promise<number> {
  return (await api.listReferrers()).find((item) => item.label === name)!.id
}

describe("mock: tag phụ cổ đông / nhân viên", () => {
  it("lists the venue's shareholders then active staff", async () => {
    const list = await api.listReferrers()
    expect(list.filter((item) => item.kind === "SHAREHOLDER").map((item) => item.label)).toEqual([
      "Mr Việt",
      "Mr Bình",
      "Mr Luân",
      "Mr Lee Kung",
      "Mr Quang",
      "Mr Nam",
    ])
    expect(list.find((item) => item.kind === "STAFF")?.label).toBe("Bằng - PV")
  })

  it("requires a shareholder, keeps several in order and forces ⭐", async () => {
    await expect(api.createReservation(base())).rejects.toMatchObject({ code: "SHAREHOLDER_REQUIRED" })
    const created = await api.createReservation({
      ...base(),
      referrerIds: [await shareholderId("Mr Bình"), await shareholderId("Mr Việt")],
    })
    const row = (await api.listReservations({ businessDate: businessDateOf(clock.now()) })).find(
      (r) => r.id === created.reservationId,
    )!
    expect(row.referrers?.map((item) => item.label)).toEqual(["Mr Bình", "Mr Việt"])
    expect(row.iconKeys).toContain("star")

    // Đổi nguồn: tag cũ gỡ đi.
    await api.updateReservation({ id: row.id, version: row.version, sourceCode: "HOTLINE", referrerIds: [] })
    const moved = (await api.listReservations({ businessDate: row.businessDate })).find((r) => r.id === row.id)!
    expect(moved.referrers).toEqual([])
  })

  it("prints shareholder names in capitals in the Zalo text", async () => {
    const at = base().expectedAt
    const free = (await api.getAvailability(at, 3)).tables.find((t) => t.status === "available")!
    await api.createReservation({ ...base(), tableIds: [free.tableId], referrerIds: [await shareholderId("Mr Lee Kung")] })
    const text = await api.exportDailyBookingText(businessDateOf(clock.now()))
    expect(text).toContain("(CĐ: MR LEE KUNG)")
  })

  it("adds, renames and hides staff; refuses duplicates", async () => {
    const created = await api.createReferrer({ kind: "STAFF", displayName: "  Hà ", staffRole: "TN" })
    expect(created.label).toBe("Hà - TN")
    await expect(api.createReferrer({ kind: "STAFF", displayName: "Hà", staffRole: "TN" })).rejects.toMatchObject({
      code: "REFERRER_DUPLICATE",
    })
    const hidden = await api.updateReferrer({ id: created.id, version: created.version, isActive: false })
    expect(hidden.isActive).toBe(false)
    expect((await api.listReferrers()).some((item) => item.id === created.id)).toBe(false)
    expect((await api.listReferrers({ includeInactive: true })).some((item) => item.id === created.id)).toBe(true)
  })

  it("21/12/2026: thêm, đổi tên và ẩn cổ đông của quán (Admin)", async () => {
    api.setSession(DEMO_USERS.find((user) => user.role === "ADMIN")!)
    const created = await api.createReferrer({ kind: "SHAREHOLDER", displayName: " Mr  Tú " })
    expect(created).toMatchObject({ kind: "SHAREHOLDER", label: "Mr Tú", staffRole: null })
    await expect(api.createReferrer({ kind: "SHAREHOLDER", displayName: "Mr Tú" })).rejects.toMatchObject({
      code: "REFERRER_DUPLICATE",
    })
    const id = await shareholderId("Mr Việt")
    expect((await api.updateReferrer({ id, version: 1, displayName: "Mr X" })).label).toBe("Mr X")
    await expect(api.updateReferrer({ id, version: 2, staffRole: "PV" })).rejects.toMatchObject({ status: 400 })
    await api.updateReferrer({ id, version: 2, isActive: false })
    await expect(api.createReservation({ ...base(), referrerIds: [id] })).rejects.toMatchObject({
      code: "REFERRER_INACTIVE",
    })
  })

  it("22/12/2026: Lễ tân không sửa được cổ đông, vẫn sửa nhân viên; Admin sửa cả hai", async () => {
    const id = await shareholderId("Mr Việt")
    const before = await api.listReferrers()
    await expect(api.createReferrer({ kind: "SHAREHOLDER", displayName: "Mr Lén" })).rejects.toMatchObject({
      status: 403,
      code: "PERMISSION_DENIED",
    })
    await expect(api.updateReferrer({ id, version: 1, displayName: "Mr Lén" })).rejects.toMatchObject({ status: 403 })
    await expect(api.updateReferrer({ id, version: 1, isActive: false })).rejects.toMatchObject({ status: 403 })
    expect(await api.listReferrers()).toEqual(before)

    const staff = await api.createReferrer({ kind: "STAFF", displayName: "Hà", staffRole: "PV" })
    expect((await api.updateReferrer({ id: staff.id, version: staff.version, staffRole: "BAR" })).label).toBe("Hà - Bar")

    api.setSession(DEMO_USERS.find((user) => user.role === "ADMIN")!)
    await expect(api.createReferrer({ kind: "SHAREHOLDER", displayName: "Mr Tú" })).resolves.toMatchObject({
      label: "Mr Tú",
    })
    expect((await api.updateReferrer({ id, version: 1, displayName: "Mr X" })).label).toBe("Mr X")
  })
})

function claim(partial: Partial<ClaimView>): ClaimView {
  return {
    kind: "reservation",
    visitId: null,
    reservationId: 1,
    waitlistEntryId: null,
    holdId: 1,
    displayName: "Khách",
    phoneLast3: null,
    partySize: 2,
    startsAt: new Date(),
    deadlineAt: null,
    paid: false,
    origin: null,
    tableIds: [1],
    groupId: null,
    warning: null,
    minutesLate: 0,
    sourceCode: "SHAREHOLDER",
    note: null,
    version: 1,
    ...partial,
  } as ClaimView
}

function state(tableId: number, c: ClaimView | null): FloorTableState {
  return { tableId, state: c ? "booked" : "free", claim: c, staleFromPreviousDay: false } as FloorTableState
}

describe("nút ⭐: đếm bàn có cổ đông", () => {
  it("counts a merged cluster once, lights every table of it, skips paid tables and other sources", () => {
    const states = new Map<number, FloorTableState>([
      // Cụm A5 + A6 cho một booking cổ đông.
      [5, state(5, claim({ reservationId: 10, tableIds: [5, 6] }))],
      [6, state(6, claim({ reservationId: 10, tableIds: [5, 6] }))],
      // Khách cổ đông đã thanh toán: không đếm.
      [7, state(7, claim({ reservationId: null, visitId: 3, kind: "visit", paid: true, tableIds: [7] }))],
      // Nguồn Hotline: không đếm.
      [8, state(8, claim({ reservationId: 11, sourceCode: "HOTLINE", tableIds: [8] }))],
      // Booking cũ nguồn Cổ đông chưa có tên vẫn đếm.
      [9, state(9, claim({ reservationId: 12, tableIds: [9] }))],
      [10, state(10, null)],
    ])
    expect(shareholderSpotlight(states)).toEqual({ count: 2, tableIds: [5, 6, 9] })
    expect(shareholderSpotlight(new Map())).toEqual({ count: 0, tableIds: [] })
  })

  it("auto-selects ⭐ for Cổ đông and validates the selection", () => {
    expect(iconKeysForSourceChange("HOTLINE", "SHAREHOLDER", ["pin"])).toEqual(["pin", "star"])
    expect(iconKeysForSourceChange("SHAREHOLDER", "HOTLINE", ["star", "pin"])).toEqual(["pin"])
    expect(validateReferrerSelection("SHAREHOLDER", [])).toBe("Chọn ít nhất một cổ đông.")
    expect(validateReferrerSelection("STAFF", [])).toBeNull()
    expect(validateReferrerSelection("STAFF", [1, 2])).toBe("Chỉ chọn một nhân viên.")
  })
})
