import { describe, expect, it } from "vitest"

import { PERMISSION_GROUPS, roleCan } from "./access"

describe("BA-023 calling permission matrix", () => {
  it("lets receptionists call and, from 13/12/2026 (migration 0061), reveal phones", () => {
    expect(roleCan("RECEPTIONIST", "booking.phone.call")).toBe(true)
    expect(roleCan("RECEPTIONIST", "booking.phone.reveal")).toBe(true)
    expect(roleCan("RECEPTIONIST", "customer.phone.reveal")).toBe(true)
    expect(roleCan("CUSTOMER_CARE", "customer.phone.reveal")).toBe(false)
  })

  it("keeps call access away from unrelated roles", () => {
    expect(roleCan("CASHIER", "booking.phone.call")).toBe(false)
    expect(roleCan("CUSTOMER_CARE", "booking.phone.call")).toBe(false)
    expect(roleCan("OWNER", "booking.phone.call")).toBe(true)
    expect(roleCan("ADMIN", "booking.phone.reveal")).toBe(true)
  })
})

describe("22/12/2026 shareholder list permission (migration 0072)", () => {
  it("lets only the owner and admin edit shareholders while receptionists keep editing staff", () => {
    expect(roleCan("OWNER", "booking.shareholder.manage")).toBe(true)
    expect(roleCan("ADMIN", "booking.shareholder.manage")).toBe(true)
    expect(roleCan("RECEPTIONIST", "booking.shareholder.manage")).toBe(false)
    expect(roleCan("RECEPTIONIST", "booking.referrer.manage")).toBe(true)
    expect(roleCan("CUSTOMER_CARE", "booking.shareholder.manage")).toBe(false)
  })
})

describe("HU-44 v1.1 D1 Bartender payment/order permissions", () => {
  it("grants BAR order.read to view bar bills and issue invoices without payment.collect", () => {
    expect(roleCan("BAR", "order.read")).toBe(true)
    expect(roleCan("BAR", "payment.collect")).toBe(false)
    expect(roleCan("WAITER", "order.read")).toBe(true)
    expect(roleCan("WAITER", "payment.collect")).toBe(false)
    expect(roleCan("CASHIER", "payment.collect")).toBe(true)
    expect(roleCan("RECEPTIONIST", "order.read")).toBe(false)
    expect(roleCan("KITCHEN", "order.read")).toBe(false)
  })

  it("xóa hẳn lượt nhập nhầm: Chủ quán, Admin và Lễ tân (migration 0074)", () => {
    for (const role of ["OWNER", "ADMIN", "RECEPTIONIST"] as const) expect(roleCan(role, "booking.purge")).toBe(true)
    for (const role of ["WAITER", "CASHIER", "CUSTOMER_CARE"] as const) expect(roleCan(role, "booking.purge")).toBe(false)
    expect(PERMISSION_GROUPS.some((group) => group.items.includes("booking.purge"))).toBe(true)
  })
})
