/**
 * 12/12/2026 — mock giữ cùng luật với backend (`api/test/customer-profile-edit.mysql.test.ts`):
 * Lễ tân sửa hồ sơ khách (tên, SĐT, cổ đông) và booking chọn 💎 Cổ đông bật cờ trên hồ sơ khách.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { atBusinessTime, businessDateOf } from "@/lib/time"
import { clock } from "../clock"
import type { MockDb } from "./db"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

let api: MockGamApi
let db: MockDb

beforeEach(() => {
  clock.resetToScenario()
  api = new MockGamApi({ businessDayWorkerEnabled: false })
  vi.spyOn(api as unknown as { latency: () => Promise<void> }, "latency").mockResolvedValue()
  api.setSession(DEMO_USERS.find((user) => user.role === "RECEPTIONIST")!)
  db = (api as unknown as { db: MockDb }).db
})

const booking = (phone: string, iconKeys: string[]) => ({
  contactName: "Ong Co Dong",
  phone,
  expectedAt: atBusinessTime(businessDateOf(clock.now()), "23:00"),
  tableIds: [],
  partySize: 2,
  sourceCode: "HOTLINE" as const,
  iconKeys,
})

const customerByPhone = (e164: string) => [...db.customers.values()].find((c) => c.phoneE164 === e164)!

describe("mock: sửa hồ sơ khách và khách cổ đông", () => {
  it("booking chọn Cổ đông bật cờ hồ sơ; bỏ chọn trên booking không tắt cờ", async () => {
    const created = await api.createReservation(booking("0907777888", ["shareholder"]))
    const customer = customerByPhone("+84907777888")
    expect(customer.isShareholder).toBe(true)

    const row = (await api.listReservations({ businessDate: businessDateOf(clock.now()) })).find(
      (r) => r.id === created.reservationId,
    )!
    await api.updateReservation({ id: row.id, version: row.version, iconKeys: ["star"] })
    expect(customerByPhone("+84907777888").isShareholder).toBe(true)
  })

  it("sửa tên, SĐT, cờ cổ đông; tăng version; từ chối version cũ và số đã thuộc khách khác", async () => {
    await api.createReservation(booking("0901111222", []))
    await api.createReservation(booking("0903333444", []))
    const target = customerByPhone("+84901111222")
    const versionBefore = target.version

    const saved = await api.updateCustomerProfile(target.id, {
      version: versionBefore,
      name: "Anh Nam",
      phoneNumber: "0909 000 111",
      isShareholder: true,
    })
    expect(saved).toMatchObject({ name: "Anh Nam", phoneNumber: "+84909000111", isShareholder: true })
    expect(saved.version).toBe(versionBefore + 1)

    await expect(
      api.updateCustomerProfile(target.id, { version: versionBefore, name: "X", isShareholder: false }),
    ).rejects.toMatchObject({ code: "CUSTOMER_VERSION_CONFLICT" })
    await expect(
      api.updateCustomerProfile(target.id, {
        version: saved.version,
        name: "Anh Nam",
        phoneNumber: "0903333444",
        isShareholder: true,
      }),
    ).rejects.toMatchObject({ status: 409, code: "CUSTOMER_PHONE_TAKEN" })
    await expect(
      api.updateCustomerProfile(target.id, { version: saved.version, name: " ", phoneNumber: null, isShareholder: true }),
    ).rejects.toMatchObject({ code: "CUSTOMER_CONTACT_REQUIRED" })
  })

  it("không đổi gì thì không tăng version", async () => {
    await api.createReservation(booking("0912345111", []))
    const c = customerByPhone("+84912345111")
    const before = c.version
    const same = await api.updateCustomerProfile(c.id, {
      version: before,
      name: c.displayName,
      isShareholder: false,
    })
    expect(same.version).toBe(before)
  })
})
