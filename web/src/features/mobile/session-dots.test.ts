import { describe, expect, it } from "vitest"
import type { SessionNo, TableLiveState, TableSessionView } from "@/domain/models"
import { sessionDotAction } from "./session-dots"

function session(sessionNo: SessionNo, state: TableLiveState, reservationId: number | null): TableSessionView {
  return {
    sessionNo,
    kind: reservationId ? "reservation" : "visit",
    state,
    displayName: "Khách",
    partySize: 2,
    arrivalAt: new Date("2026-12-05T14:00:00Z"),
    reservationId,
    visitId: reservationId ? null : 9,
    version: 1,
  } as TableSessionView
}

describe("Đề xuất Lễ tân 05/12: bấm số phiên cạnh dấu X", () => {
  it("phiên trống thì mở form Đặt bàn của phiên đó", () => {
    expect(sessionDotAction(undefined, 1, true)).toBe("book")
  })
  it("bàn ngưng phục vụ / sơ cua / không có quyền thì ô phiên trống không bấm được", () => {
    expect(sessionDotAction(undefined, 1, false)).toBeNull()
  })
  it("a Hưng sửa 05/12: phiên khác có chỗ giữ thì cửa sổ bàn chuyển sang phiên đó (cả khách walk-in đang ngồi)", () => {
    const withClaim = (s: TableSessionView) => ({ ...s, claim: { reservationId: s.reservationId } as TableSessionView["claim"] })
    expect(sessionDotAction(withClaim(session(2, "reserved", 41)), 1, true)).toBe("focus")
    expect(sessionDotAction(withClaim(session(3, "seated", null)), 1, true)).toBe("focus")
  })
  it("dữ liệu cũ chưa có chỗ giữ của phiên: phiên có booking chỉ mở được booking", () => {
    expect(sessionDotAction(session(2, "reserved", 41), 1, true)).toBe("open")
    expect(sessionDotAction(session(3, "seated", null), 1, true)).toBeNull()
  })
  it("bấm lại phiên đang hiện thì không làm gì", () => {
    expect(sessionDotAction(session(1, "reserved", 41), 1, true)).toBeNull()
  })
})
