import { describe, expect, it } from "vitest"
import type { ClaimView, FloorState, FloorTableState, TableSessionView } from "./models"
import { isRedactedForWaiter, redactFloorForWaiter } from "./waiter-privacy"

const NAME = "Chị Hồng Nhung"

function claim(overrides: Partial<ClaimView>): ClaimView {
  return {
    kind: "reservation",
    visitId: null,
    reservationId: 5,
    waitlistEntryId: null,
    holdId: null,
    displayName: NAME,
    phoneLast3: "789",
    partySize: 4,
    startsAt: new Date("2026-11-20T14:30:00.000Z"),
    deadlineAt: null,
    paid: false,
    origin: null,
    tableIds: [11],
    groupId: null,
    warning: null,
    minutesLate: 0,
    sourceCode: "HOTLINE",
    note: "ghi chú",
    version: 1,
    ...overrides,
  }
}

function session(sessionNo: 1 | 2 | 3, kind: ClaimView["kind"], at: string): TableSessionView {
  const startsAt = new Date(at)
  return {
    sessionNo,
    kind,
    state: kind === "visit" ? "seated" : "reserved",
    displayName: NAME,
    partySize: 4,
    arrivalAt: startsAt,
    reservationId: null,
    visitId: null,
    version: 1,
    claim: claim({ kind, startsAt }),
  }
}

const tableOf = (overrides: Partial<FloorTableState>): FloorTableState => ({
  tableId: 11,
  state: "reserved",
  claim: claim({}),
  staleFromPreviousDay: false,
  ...overrides,
})

const floorOf = (...tables: FloorTableState[]): FloorState => ({
  at: new Date("2026-11-20T14:00:00.000Z"),
  businessDate: "2026-11-20",
  changeSeq: 1,
  tables,
  groups: [],
})

describe("redactFloorForWaiter — nextBookingAt", () => {
  it("bàn đã đặt hiện như bàn trống nhưng mang giờ đặt, không kèm khách", () => {
    const [table] = redactFloorForWaiter(floorOf(tableOf({}))).tables
    expect(table).toMatchObject({ state: "free", claim: null, nextBookingAt: new Date("2026-11-20T14:30:00.000Z") })
    expect(JSON.stringify(table)).not.toContain(NAME)
  })

  it("nhiều phiên: lấy giờ sớm nhất theo thời điểm", () => {
    const [table] = redactFloorForWaiter(
      floorOf(
        tableOf({
          sessions: [
            session(1, "reservation", "2026-11-20T17:30:00.000Z"),
            session(2, "reservation", "2026-11-20T16:30:00.000Z"),
          ],
        }),
      ),
    ).tables
    expect(table!.nextBookingAt).toEqual(new Date("2026-11-20T16:30:00.000Z"))
  })

  it("lịch đã quá giờ mà khách chưa tới (late) vẫn có giờ đặt", () => {
    const [table] = redactFloorForWaiter(floorOf(tableOf({ state: "late" }))).tables
    expect(table!.nextBookingAt).toEqual(new Date("2026-11-20T14:30:00.000Z"))
  })

  it("bàn có khách ngồi là null dù phiên sau đã được đặt", () => {
    const [table] = redactFloorForWaiter(
      floorOf(
        tableOf({
          state: "seated",
          claim: claim({ kind: "visit", visitId: 9 }),
          sessions: [
            session(1, "visit", "2026-11-20T13:05:00.000Z"),
            session(2, "reservation", "2026-11-20T16:30:00.000Z"),
          ],
        }),
      ),
    ).tables
    expect(table!.nextBookingAt).toBeNull()
  })

  it("bàn trống không lịch là null", () => {
    const [table] = redactFloorForWaiter(floorOf(tableOf({ state: "free", claim: null }))).tables
    expect(table!.nextBookingAt).toBeNull()
  })

  it("không đưa khách theo tệp tới màn Phục vụ, kể cả trong danh sách phiên", () => {
    const guestMix = { local: 1, russian: 3, european: 0, asian: 0, foreignUnknown: 0 }
    const seated = session(1, "visit", "2026-11-20T13:05:00.000Z")
    const floor = redactFloorForWaiter(
      floorOf(
        tableOf({
          state: "seated",
          claim: claim({ kind: "visit", visitId: 9, guestMix }),
          sessions: [{ ...seated, guestMix, claim: claim({ guestMix }) }],
        }),
      ),
    )
    expect(floor.tables[0]!.claim).toMatchObject({ partySize: 4, guestMix: null })
    expect(floor.tables[0]!.sessions).toEqual([])
    expect(JSON.stringify(floor)).not.toContain("russian")
    expect(isRedactedForWaiter(floorOf(tableOf({ claim: claim({ ...floor.tables[0]!.claim!, guestMix }) })))).toBe(
      false,
    )
  })

  it("29/12/2026: giữ ghi chú của bàn đang ngồi; bàn chỉ mới đặt hoặc cụm chưa tới thì không", () => {
    const seated = redactFloorForWaiter(
      floorOf(tableOf({ state: "seated", claim: claim({ kind: "visit", visitId: 9 }) })),
    )
    expect(seated.tables[0]!.claim).toMatchObject({ note: "ghi chú", displayName: "", phoneLast3: null })
    expect(isRedactedForWaiter(seated)).toBe(true)
    const booked = redactFloorForWaiter({
      ...floorOf(tableOf({}), tableOf({ tableId: 12, state: "spare" })),
      groups: [{ id: 1, symbolNo: 1, tableIds: [11, 12], claim: claim({}) } as never],
    })
    expect(JSON.stringify(booked)).not.toContain("ghi chú")
  })

  it("vẫn qua kiểm tra không lộ khách", () => {
    expect(
      isRedactedForWaiter(
        redactFloorForWaiter(floorOf(tableOf({}), tableOf({ tableId: 12, state: "free", claim: null }))),
      ),
    ).toBe(true)
  })
})
