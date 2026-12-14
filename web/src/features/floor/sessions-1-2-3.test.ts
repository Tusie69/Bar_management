/**
 * Phiên 1/2/3 trên sơ đồ bàn (feedback 04/12/2026, a Hưng).
 *
 * Hai luật thuần ở đây là tất cả những gì ô bàn và form đặt bàn cần biết về phiên:
 * ô chỉ in một phiên nên phải tự báo phiên khác đã có booking, và ba nút phiên trong form
 * phải tắt đúng phiên đã kín để Lễ tân không bấm thử rồi nhận lỗi 409.
 */
import { describe, expect, it } from "vitest"
import type { SessionNo, TableLiveState, TableSessionView } from "@/domain/models"
import {
  getTableCornerGeometry,
  getTableCornerObstacleBoxes,
  sessionCheckInBlock, sessionChoices, otherReservedSession, otherReservedSessionView, visibleSessionNumbers,
} from "./floor-visual-rules"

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
  it("chưa chọn bàn thì cả 5 phiên đều chọn được (14/12/2026: tối đa 5 phiên)", () => {
    const choices = sessionChoices([])
    expect(choices.map((c) => c.sessionNo)).toEqual([1, 2, 3, 4, 5])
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

describe("otherReservedSessionView — màu góc gấp theo trạng thái phiên kia (05/12, góc gấp từ 14/12)", () => {
  it("trả cả phiên để ô bàn lấy màu trạng thái (sắp tới → vàng, tới muộn → đỏ, còn xa → xanh)", () => {
    expect(otherReservedSessionView([session(2, "upcoming", "2026-12-04T14:45:00Z")], 1)?.state).toBe("upcoming")
    expect(otherReservedSessionView([session(1, "late", "2026-12-04T14:15:00Z")], 2)?.state).toBe("late")
    expect(otherReservedSessionView([session(3, "reserved", "2026-12-04T16:00:00Z")], 1)?.state).toBe("reserved")
    expect(otherReservedSessionView([], 1)).toBeNull()
  })
})

describe("visibleSessionNumbers — 14/12/2026: cửa sổ bàn chỉ hiện phiên đã có khách và một ô trống kế tiếp", () => {
  const taken = (...numbers: SessionNo[]) => numbers.map((sessionNo) => ({ sessionNo }))
  it("bàn trống chỉ hiện ô 1", () => {
    expect(visibleSessionNumbers([], true)).toEqual([1])
  })
  it("bàn có phiên 1 hiện 1 và ô 2 để đặt", () => {
    expect(visibleSessionNumbers(taken(1), true)).toEqual([1, 2])
  })
  it("ô trống kế tiếp là số nhỏ nhất còn trống, kể cả khi nằm giữa", () => {
    expect(visibleSessionNumbers(taken(1, 3, 4), true)).toEqual([1, 2, 3, 4])
  })
  it("đủ 5 phiên thì không còn ô trống", () => {
    expect(visibleSessionNumbers(taken(1, 2, 3, 4, 5), true)).toEqual([1, 2, 3, 4, 5])
  })
  it("không được đặt bàn thì chỉ hiện phiên đã có khách", () => {
    expect(visibleSessionNumbers(taken(2), false)).toEqual([2])
  })
})

describe("góc gấp phiên khác (phương án A, 14/12/2026)", () => {
  it("không có phiên khác thì không có góc gấp, huy hiệu lượt ở chỗ cũ", () => {
    const geo = getTableCornerGeometry(48, 36)
    expect(geo.sessionFold).toBeNull()
  })

  it("có góc gấp thì huy hiệu lượt lùi sang trái, không đè lên góc gấp", () => {
    const plain = getTableCornerGeometry(48, 36)
    const folded = getTableCornerGeometry(48, 36, undefined, { sessionFold: true })
    expect(folded.sessionFold?.leg).toBe(12)
    const badgeRight = folded.turnBadge.centerXFor(2) + folded.turnBadge.widthFor(2) / 2 + folded.turnBadge.strokeWidth / 2
    expect(badgeRight).toBeLessThanOrEqual(folded.hw - folded.sessionFold!.leg)
    expect(folded.turnBadge.centerXFor(2)).toBeLessThan(plain.turnBadge.centerXFor(2))
  })

  it("ô nhỏ thì góc gấp nhỏ theo", () => {
    expect(getTableCornerGeometry(24, 22, undefined, { sessionFold: true }).sessionFold?.leg).toBe(7.9)
  })

  it("góc gấp là vật cản để nhãn cụm bàn né", () => {
    const table = { x: 100, y: 200, w: 48, h: 36, kind: "TABLE" as const }
    expect(getTableCornerObstacleBoxes(table, {}).sessionFold).toBeNull()
    expect(getTableCornerObstacleBoxes(table, { sessionFold: true }, 0).sessionFold).toEqual({
      left: 112,
      top: 182,
      right: 124,
      bottom: 194,
    })
  })
})
