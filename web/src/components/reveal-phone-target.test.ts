import { describe, expect, it } from "vitest"
import { revealTarget } from "./reveal-phone-target"

describe("nút Xem số mở số theo đường nào", () => {
  it("trang Khách hàng (không có booking) mở theo mã hồ sơ khách", () => {
    expect(revealTarget("http", 7)).toEqual({ kind: "customer", id: 7 })
    expect(revealTarget("http", 7, {})).toEqual({ kind: "customer", id: 7 })
  })

  it("có booking thì vẫn đi đường booking như cũ", () => {
    expect(revealTarget("http", 7, { reservationId: 11 })).toEqual({ kind: "reservation", id: 11 })
    expect(revealTarget("http", null, { reservationId: 11 })).toEqual({ kind: "reservation", id: 11 })
  })

  it("mục chờ chưa có booking hoặc khách không có hồ sơ thì không có nút", () => {
    expect(revealTarget("http", 7, { entryId: 3 })).toBeNull()
    expect(revealTarget("http", null)).toBeNull()
  })

  it("bản mock luôn mở theo mã khách", () => {
    expect(revealTarget("mock", 7)).toEqual({ kind: "customer", id: 7 })
    expect(revealTarget("mock", 7, { reservationId: 11 })).toEqual({ kind: "reservation", id: 7 })
    expect(revealTarget("mock", null)).toBeNull()
  })
})
