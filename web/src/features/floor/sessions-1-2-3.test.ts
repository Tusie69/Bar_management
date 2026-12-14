/**
 * Phiên 1/2/3 trên sơ đồ bàn (feedback 04/12/2026, a Hưng).
 *
 * Hai luật thuần ở đây là tất cả những gì ô bàn và form đặt bàn cần biết về phiên:
 * ô chỉ in một phiên nên phải tự báo phiên khác đã có booking, và ba nút phiên trong form
 * phải tắt đúng phiên đã kín để Lễ tân không bấm thử rồi nhận lỗi 409.
 */
import { describe, expect, it } from "vitest"
import type { SessionNo, TableLiveState, TableSessionView } from "@/domain/models"
import { sessionCheckInBlock, sessionChoices, otherReservedSession, otherReservedSessionView } from "./floor-visual-rules"

function session(sessionNo: SessionNo, state: TableLiveState, arrival: string): TableSessionView {
  return {
    sessionNo,
    kind: state === "seated" ? "visit" : "reservation",
    state,
    displayName: `Khách ${sessionNo}`,
    partySize: 4,
    arrivalAt: new Date(arrival),
    reservationId: sessionNo,
    visitId: null,
    version: 1,
  }
}

describe("otherReservedSession", () => {
  it("không có phiên nào thì ô bàn không đổi nền", () => {
    expect(otherReservedSession(undefined, 1)).toBeNull()
    expect(otherReservedSession([], 1)).toBeNull()
  })

  it("bỏ qua chính phiên đang hiện trên ô", () => {
    expect(otherReservedSession([session(2, "upcoming", "2026-12-04T13:00:00Z")], 2)).toBeNull()
  })

  it("báo phiên khác đang sắp tới", () => {
    const sessions = [session(1, "seated", "2026-12-04T12:00:00Z"), session(2, "upcoming", "2026-12-04T14:00:00Z")]
    expect(otherReservedSession(sessions, 1)).toBe(2)
  })

  it("booking phiên khác vẫn được đánh dấu trên ô khi còn xa giờ đến", () => {
    const sessions = [session(1, "seated", "2026-12-04T12:00:00Z"), session(2, "reserved", "2026-12-04T18:00:00Z")]
    expect(otherReservedSession(sessions, 1)).toBe(2)
  })

  it("nhiều phiên đã đặt thì lấy phiên đến sớm nhất", () => {
    const sessions = [
      session(1, "seated", "2026-12-04T12:00:00Z"),
      session(3, "upcoming", "2026-12-04T13:30:00Z"),
      session(2, "upcoming", "2026-12-04T14:00:00Z"),
    ]
    expect(otherReservedSession(sessions, 1)).toBe(3)
  })
})

describe("sessionChoices", () => {
  it("chưa chọn bàn thì cả ba phiên đều chọn được", () => {
    const choices = sessionChoices([])
    expect(choices.map((c) => c.sessionNo)).toEqual([1, 2, 3])
    expect(choices.every((c) => !c.disabled && c.label === "Trống")).toBe(true)
  })

  it("tắt đúng phiên đã có khách và nói ra trạng thái của họ", () => {
    const choices = sessionChoices([[session(1, "reserved", "2026-12-04T13:00:00Z")]])
    expect(choices[0]).toMatchObject({ sessionNo: 1, disabled: true, label: "Đã đặt" })
    expect(choices[1]).toMatchObject({ sessionNo: 2, disabled: false, label: "Trống" })
    expect(choices[2].disabled).toBe(false)
  })

  it("ghép bàn: một bàn kín phiên là cả cụm không đặt được phiên đó", () => {
    const choices = sessionChoices([[], [session(2, "seated", "2026-12-04T12:00:00Z")]])
    expect(choices[1]).toMatchObject({ disabled: true, label: "Đã tới" })
    expect(choices[0].disabled).toBe(false)
  })
})

describe("sessionCheckInBlock", () => {
  it("phiên booking chưa tới thì check-in được ngay ở ô bàn", () => {
    const sessions = [session(1, "reserved", "2026-12-04T13:00:00Z")]
    expect(sessionCheckInBlock(sessions[0], sessions)).toBeNull()
  })

  it("bàn đã có một phiên đang sử dụng thì phiên khác chưa check-in được", () => {
    const sessions = [session(1, "seated", "2026-12-04T12:00:00Z"), session(2, "upcoming", "2026-12-04T14:00:00Z")]
    expect(sessionCheckInBlock(sessions[1], sessions)).toContain("phiên 1")
  })

  it("phiên đang ngồi là lượt ghé, không còn gì để check-in", () => {
    const sessions = [session(1, "seated", "2026-12-04T12:00:00Z")]
    expect(sessionCheckInBlock(sessions[0], sessions)).toContain("booking")
  })

  it("chỗ giữ của khách chờ không phải booking nên không check-in ở đây", () => {
    const hold: TableSessionView = { ...session(2, "upcoming", "2026-12-04T14:00:00Z"), kind: "waitlist_hold" }
    expect(sessionCheckInBlock(hold, [hold])).toContain("booking")
  })
})

describe("otherReservedSessionView — a Hưng chốt 05/12: nửa nền theo trạng thái phiên kia", () => {
  it("trả cả phiên để ô bàn lấy màu trạng thái (sắp tới → vàng, tới muộn → đỏ, còn xa → xanh)", () => {
    expect(otherReservedSessionView([session(2, "upcoming", "2026-12-04T14:45:00Z")], 1)?.state).toBe("upcoming")
    expect(otherReservedSessionView([session(1, "late", "2026-12-04T14:15:00Z")], 2)?.state).toBe("late")
    expect(otherReservedSessionView([session(3, "reserved", "2026-12-04T16:00:00Z")], 1)?.state).toBe("reserved")
    expect(otherReservedSessionView([], 1)).toBeNull()
  })
})
