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

  it("vẫn qua kiểm tra không lộ khách", () => {
    expect(
      isRedactedForWaiter(
        redactFloorForWaiter(floorOf(tableOf({}), tableOf({ tableId: 12, state: "free", claim: null }))),
      ),
    ).toBe(true)
  })
})
