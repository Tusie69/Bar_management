import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, isNotSupported, type GamApi } from "../contracts"
import { clock } from "../clock"
import { createHttpApi } from "./http-api"
import { HttpClient } from "./http-client"

const at = new Date("2026-10-30T01:30:00+07:00")
const date = "2026-10-29"
const booking = {
  id: 11,
  version: 3,
  guestName: "An",
  phoneLast3: "123",
  partySize: 4,
  expectedAt: at.toISOString(),
  businessDate: date,
  classification: "UNCLASSIFIED",
  status: "BOOKED",
  source: "Hotline",
  sourceCode: "HOTLINE",
  tableCodes: ["A1"],
  note: "Old note",
  displayStatus: "LATE",
  minutesLate: 20,
  autoNoShowDue: false,
}
const entry = {
  id: 21,
  version: 2,
  kind: "WALK_IN",
  guestName: "Binh",
  partySize: 4,
  businessDate: date,
  queuedAt: at.toISOString(),
  status: "WAITING",
  contactChannel: "IN_PERSON",
  reservationId: null,
  visitId: null,
  note: null,
}
const catalog = {
  venue: {
    id: 1,
    version: 1,
    name: "21GAM",
    timezone: "Asia/Ho_Chi_Minh",
    businessDayStartLocal: "17:00",
    businessDayCutoffLocal: "05:00",
    upcomingWarningMinutes: 10,
    lateWarningMinutes: 15,
    noShowWarningMinutes: 30,
    waitlistHoldDefaultMinutes: 30,
    waitlistClaimLeaseSeconds: 300,
    reservationHoldPolicy: "SEQUENTIAL",
    reservationWindowMinutes: null,
    groupSymbolCount: 12,
    changeSeq: 0,
  },
  zones: [{ id: 1, version: 1, code: "A", name: "A", isBookable: true, isWaitingArea: false }],
  tables: [1, 2].map((id) => ({
    id,
    version: 4,
    code: `A${id}`,
    displayName: `A${id}`,
    zoneId: 1,
    zoneCode: "A",
    kind: "TABLE",
    capacity: 4,
    seqNo: null,
    isSpare: false,
    status: "ACTIVE",
    x: id * 50,
    y: 50,
    width: 40,
    height: 40,
  })),
  combinations: [{ id: 1, code: "A12", displayName: "A1+A2", memberIds: [1, 2], capacity: 8 }],
}
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
type Call = { method: string; path: string; body: unknown }
let calls: Call[]
let api: GamApi
let tableState: "AVAILABLE" | "RESERVED" | "IN_USE"
let failure: { path: string; status: number; code: string } | null
let floorSequence: number
let floorGroups: { id: number; symbolNo: number; tableIds: number[]; version?: number }[]

beforeEach(() => {
  calls = []
  tableState = "AVAILABLE"
  floorSequence = 0
  floorGroups = []
  failure = null
  vi.spyOn(clock, "now").mockReturnValue(at)
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const parsed = new URL(url)
      const path = parsed.pathname.replace("/api/v1", "") + parsed.search
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined
      calls.push({ method: init.method ?? "GET", path, body })
      if (failure?.path === path)
        return json({ error: { code: failure.code, message: "Máy chủ từ chối." } }, failure.status)
      if (path === "/tables/catalog") return json(catalog)
      if (path === "/settings")
        return json(
          init.method === "PUT"
            ? body
            : {
                quickTimes: ["21:00", "21:30", "22:00", "22:30"],
                upcomingMinutes: 10,
                noShowMinutes: 30,
              },
        )
      if (path === "/bookings/sources") return json({ sources: [{ code: "HOTLINE", name: "Hotline" }] })
      if (path.startsWith("/customers?"))
        return json([
          {
            id: 7,
            displayName: "An",
            phoneLast3: "123",
            phoneMasked: "*******123",
            visitCount: 2,
            lastVisitAt: at.toISOString(),
          },
        ])
      if (path === "/customers/7")
        return json({
          id: 7,
          displayName: "An",
          phoneLast3: "123",
          phoneMasked: "*******123",
          visitCount: 2,
          lastVisitAt: at.toISOString(),
          version: 1,
          notes: null,
          createdAt: at.toISOString(),
          visits30d: 1,
          visits90d: 2,
          averageParty: 3.5,
          visitsByMonth: [{ month: "2026-10", count: 2 }],
          visits: [
            {
              id: 31,
              version: 5,
              origin: "WALK_IN",
              customerId: 7,
              displayName: "An",
              phoneLast3: "123",
              guestCount: 4,
              startedAt: at.toISOString(),
              endedAt: null,
              endReason: null,
              paidMarkedAt: null,
              tableIds: [1],
              groupId: null,
              symbolNo: null,
              reservationId: null,
              businessDate: date,
              note: null,
            },
          ],
          bookings: [booking],
        })
      if (path.startsWith("/tables?"))
        return json({
          businessDate: parsed.searchParams.get("date"),
          serverNow: new Date(at.getTime() + floorSequence * 1000).toISOString(),
          changeSeq: String(floorSequence++),
          groups: floorGroups,
          tables: [1, 2].map((id) => ({
            tableId: id,
            tableCode: `A${id}`,
            catalogStatus: "ACTIVE",
            isSpare: false,
            displayState:
              id !== 1 || tableState === "AVAILABLE" ? "EMPTY" : tableState === "IN_USE" ? "IN_USE" : "BOOKED",
            arrivalPhase: null,
            arrivalTime: id === 1 && tableState === "RESERVED" ? at.toISOString() : null,
            minutesLate: 0,
            claim:
              id !== 1 || tableState === "AVAILABLE"
                ? null
                : tableState === "IN_USE"
                  ? {
                      kind: "VISIT",
                      reservationId: null,
                      visitId: 31,
                      waitlistEntryId: null,
                      holdId: null,
                      guestName: "Visit",
                      phoneLast3: null,
                      partySize: 4,
                      turnNo: null,
                      flags: [],
                      groupId: null,
                      groupDisplayCode: null,
                      groupMemberTableIds: [],
                      startsAt: "2026-10-29T13:00:00.000Z",
                      deadlineAt: null,
                      holdOverdue: false,
                      paid: false,
                      origin: "WALK_IN",
                      sourceCode: null,
                      version: 5,
                    }
                  : {
                      kind: "RESERVATION",
                      reservationId: 11,
                      visitId: null,
                      waitlistEntryId: null,
                      holdId: 41,
                      guestName: "An",
                      phoneLast3: "123",
                      partySize: 4,
                      turnNo: null,
                      flags: [],
                      groupId: null,
                      groupDisplayCode: null,
                      groupMemberTableIds: [],
                      startsAt: at.toISOString(),
                      deadlineAt: null,
                      holdOverdue: false,
                      paid: false,
                      origin: null,
                      sourceCode: "HOTLINE",
                      version: 3,
                    },
            groupId: null,
            groupDisplayCode: null,
            groupMemberTableIds: [],
            staleFromPreviousDay: false,
          })),
        })
      if (path.startsWith("/bookings?") || path.startsWith("/bookings/search?"))
        return json({
          businessDate: parsed.searchParams.get("date"),
          bookings: [{ ...booking, businessDate: parsed.searchParams.get("date") }],
        })
      if (path.startsWith("/waitlist?")) return json({ businessDate: date, entries: [entry] })
      if (path === "/bookings/walk-ins") return json({ visitId: 31 })
      if (path.endsWith("phone:reveal")) return json({ phoneNumber: "+84901234123" })
      if (path === "/bookings/11/call")
        return json({ callId: 71, bookingId: 11, initiatedAt: at.toISOString(), telUri: "tel:+84901234123" }, 201)
      if (path === "/waitlist/4/call")
        return json(
          {
            callId: 81,
            targetKind: "WAITLIST_ENTRY",
            targetId: 4,
            initiatedAt: at.toISOString(),
            telUri: "tel:+84901234123",
          },
          201,
        )
      if (path === "/bookings/11/calls")
        return json({
          calls: [
            {
              callId: 71,
              initiatedAt: at.toISOString(),
              initiatedBy: "Lễ tân 1",
              outcome: "NO_ANSWER",
              outcomeAt: at.toISOString(),
              outcomeBy: "Lễ tân 1",
            },
            {
              callId: 70,
              initiatedAt: at.toISOString(),
              initiatedBy: "Lễ tân 2",
              outcome: null,
              outcomeAt: null,
              outcomeBy: null,
            },
          ],
        })
      if (path === "/bookings/11/calls/71/outcome")
        return json({ callId: 71, bookingId: 11, outcome: body.outcome, outcomeAt: at.toISOString() })
      if (path === "/waitlist/21/seat" && (body as { arrived?: boolean })?.arrived) {
        return json({ entry: { ...entry, status: "SEATED", visitId: 31 }, reservationId: null, groupId: null })
      }
      if (path === "/waitlist" || path.startsWith("/waitlist/")) return json({ entry, reservationId: 11, groupId: 1 })
      if (/^\/tables\/groups\/\d+\/split$/.test(path))
        return json({
          operationId: 91,
          changeSeq: 12,
          summary: "Đã tách nhóm bàn.",
          undoable: false,
          splitGroupId: 1,
          group: null,
          keptTableIds: [1],
          releasedTableIds: [2],
        })
      if (path === "/accounts" && init.method === "POST")
        return json({
          temporaryPassword: null,
          account: {
            id: 5,
            username: "le_tan",
            displayName: "Lễ tân",
            status: "ACTIVE",
            membershipStatus: "ACTIVE",
            roles: ["RECEPTIONIST"],
            accessLevel: null,
            lastLoginAt: null,
            version: 1,
          },
        })
      if (path === "/accounts")
        return json({
          accounts: [
            {
              id: 5,
              username: "le_tan",
              displayName: "Lễ tân",
              status: "ACTIVE",
              membershipStatus: "ACTIVE",
              roles: ["RECEPTIONIST"],
              accessLevel: null,
              lastLoginAt: null,
              version: 3,
            },
          ],
          roles: [{ code: "RECEPTIONIST", name: "Lễ tân" }],
        })
      if (path === "/accounts/5/remove") return new Response(null, { status: 204 })
      if (path === "/accounts/me/password") return json({ revokedSessions: 1 })
      if (/^\/accounts\/\d+\/(access-level|password-reset)$/.test(path))
        return json({
          account: {
            id: 5,
            username: "le_tan",
            displayName: "Lễ tân",
            status: "ACTIVE",
            membershipStatus: "ACTIVE",
            roles: ["ADMIN"],
            accessLevel: "READ_ONLY",
            lastLoginAt: null,
            version: 4,
          },
          revokedSessions: 1,
        })
      if (/^\/accounts\/\d+\/status$/.test(path))
        return json({
          account: {
            id: 5,
            username: "le_tan",
            displayName: "Lễ tân",
            status: "DISABLED",
            membershipStatus: "ACTIVE",
            roles: ["RECEPTIONIST"],
            accessLevel: null,
            lastLoginAt: null,
            version: 4,
          },
          revokedSessions: 2,
        })
      if (path === "/operations/undo-state")
        return json({
          undo: { operationId: 81, action: "VISIT_TABLES_MOVED", summary: "đổi bàn lượt khách" },
          redo: null,
        })
      if (path === "/operations/undo" || path === "/operations/redo")
        return json({ operationId: 82, changeSeq: 9, summary: "Đã áp dụng.", undoable: true })
      if (/^\/visits\/\d+\/undo-check-in$/.test(path)) return json({ booking: { ...booking, version: 9 } })
      if (path.startsWith("/visits/"))
        return json({ visit: { id: 31, version: 6 }, group: { id: 1, symbolNo: 1, tableIds: [1, 2] } })
      if (path.startsWith("/tables/")) return json({ table: { id: 1, version: 5 } })
      if (path === "/bookings" || path === "/bookings/direct" || /^\/bookings\/11(?:\/.*)?$/.test(path))
        return json({
          booking: {
            ...booking,
            ...(path.endsWith("/assign")
              ? { version: 4, tableCodes: body.tableIds.map((id: number) => `A${id}`) }
              : {}),
          },
          group: { id: 1, symbolNo: 1, tableIds: [1, 2] },
        })
      throw new Error(`Unexpected endpoint: ${path}`)
    }),
  )
  api = createHttpApi(new HttpClient("http://api.test"), 1)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const writes = () => calls.filter((call) => call.method !== "GET")

describe("canonical contract reads", () => {
  it("reads the authenticated venue settings contract", async () => {
    expect(await api.getVenueSettings()).toEqual({
      quickTimes: ["21:00", "21:30", "22:00", "22:30"],
      upcomingMinutes: 10,
      noShowMinutes: 30,
    })
    expect(calls).toEqual([{ method: "GET", path: "/settings", body: undefined }])
  })
  it("exposes classification on canonical reservations", async () => {
    expect((await api.listReservations({ businessDate: date }))[0].classification).toBe("UNCLASSIFIED")
  })
  it.each([false, true, undefined])("preserves hasGuestName=%s on canonical reservations", async (hasGuestName) => {
    const original = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (new URL(String(input)).pathname === "/api/v1/bookings")
        return json({ businessDate: date, bookings: [{ ...booking, guestName: "Khách", hasGuestName }] })
      return original(input, init)
    })
    const [row] = await api.listReservations({ businessDate: date })
    expect(row).toMatchObject({ displayName: "Khách", hasGuestName: hasGuestName ?? true })
  })
  it("exports backend text verbatim through GamApi without a JSON wrapper", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("THỐNG KÊ\nBàn khách quen O: 2\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      }),
    )
    expect(await api.exportDailyBookingText(date)).toBe("THỐNG KÊ\nBàn khách quen O: 2\n")
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `http://api.test/api/v1/bookings/export?date=${date}`,
      expect.objectContaining({ method: "GET", credentials: "include" }),
    )
  })
  it("TU-50 bỏ hẳn tham số date khi để server quyết ngày kinh doanh", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("Danh sách bàn đặt 21Gam T7, 28/11\n", {
        headers: { "content-type": "text/plain; charset=utf-8", "x-business-date": "2026-11-28" },
      }),
    )
    expect(await api.exportDailyBookingText()).toBe("Danh sách bàn đặt 21Gam T7, 28/11\n")
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "http://api.test/api/v1/bookings/export",
      expect.objectContaining({ method: "GET", credentials: "include" }),
    )
  })
  it.each(["bookings", "tables", "waitlist"])("rejects a mismatched %s business date", async (resource) => {
    const original = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes(`/${resource}?`))
        return json({ businessDate: "1999-01-01", bookings: [], tables: [], entries: [] })
      return original(input, init)
    })
    const request =
      resource === "waitlist"
        ? api.listWaitlist(date)
        : resource === "bookings"
          ? api.listReservations({ businessDate: date })
          : api.getFloorState(at, date)
    await expect(request).rejects.toMatchObject({
      status: 502,
      code: "BUSINESS_DATE_RESPONSE_MISMATCH",
    })
  })
  it("uses an explicit selected floor date independently of wall-clock time", async () => {
    expect((await api.getFloorState(at, "2026-11-10")).businessDate).toBe("2026-11-10")
    expect(calls.filter((call) => /^(\/tables\?|\/bookings\?)/.test(call.path)).map((call) => call.path)).toEqual([
      "/tables?date=2026-11-10",
    ])
  })
  it("maps catalog, bookings/search and waitlist without inventing identities or dates", async () => {
    const data = await api.getCatalog()
    expect(data.sources[0].id).toBeNull()
    expect(data.tables[0]).toHaveProperty("seating", undefined)
    expect(data.combinations[0].pendingConfirmation).toBeNull()
    const rows = await api.listReservations({ businessDate: date, search: " An " })
    expect(calls.some((call) => call.path === `/bookings/search?date=${date}&q=An`)).toBe(true)
    expect(rows[0]).toMatchObject({ id: 11, tableIds: [1], createdAt: null, warning: "late", customerId: null })
    expect(rows[0].expectedAt).toEqual(at)
    expect((await api.listWaitlist(date))[0]).toMatchObject({
      id: 21,
      kind: "WALK_IN",
      displayName: "Binh",
      queuedAt: at,
    })
  })
  it("maps advance reservation identity, appointment time and server priority order", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      json({
        businessDate: date,
        entries: [
          { ...entry, id: 22, kind: "ADVANCE_RESERVATION", reservationId: 11, reservationExpectedAt: at.toISOString() },
          { ...entry, reservationExpectedAt: null },
        ],
      }),
    )
    const entries = await api.listWaitlist(date)
    expect(entries.map((row) => row.kind)).toEqual(["ADVANCE_RESERVATION", "WALK_IN"])
    expect(entries[0]).toMatchObject({ reservationId: 11, reservationExpectedAt: at })
    expect(entries[1]).toMatchObject({ reservationId: null, reservationExpectedAt: null })
  })
  it("loads the requested after-midnight business date, with no duration-based availability assumptions", async () => {
    const availability = await api.getAvailability(at, 4)
    expect(availability.businessDate).toBe(date)
    expect(availability.tables[0]).toMatchObject({
      status: "available",
      bookingConflicts: [{ reservationId: 11, expectedAt: at }],
    })
    expect(calls.filter((call) => /^(\/tables\?|\/bookings\?)/.test(call.path)).map((call) => call.path)).toEqual([
      `/tables?date=${date}`,
      `/bookings?date=${date}`,
    ])
    expect(availability.combinations[0].available).toBe(true)
    tableState = "IN_USE"
    expect((await api.getAvailability(at, 4)).tables[0].status).toBe("occupied_unknown_end")
    tableState = "RESERVED"
    expect((await api.getAvailability(at, 4)).tables[0].status).toBe("reserved")
  })
  it("uses the requested future date rather than today's date", async () => {
    const future = new Date("2026-11-10T20:00:00+07:00")
    expect((await api.getAvailability(future, 4)).businessDate).toBe("2026-11-10")
    expect(calls.some((call) => call.path === "/tables?date=2026-11-10")).toBe(true)
  })
  it("derives current counts while leaving unavailable historical totals null", async () => {
    tableState = "IN_USE"
    const overview = await api.getShiftOverview()
    expect(overview).toMatchObject({
      businessDate: date,
      reservationsTotal: 1,
      seatedVisits: 1,
      seatedGuests: 4,
      waitlistWalkIn: 1,
      visitsTonight: null,
      guestsTonight: null,
    })
    expect(overview.byHour.every((hour) => hour.seated === null)).toBe(true)
    expect(calls.some((call) => call.path === `/waitlist?date=${date}`)).toBe(true)
  })
  it("does not subscribe to an invented change feed", () => {
    const off = api.subscribe(vi.fn())
    off()
    expect(calls).toEqual([])
  })
})

describe("canonical contract writes", () => {
  it("updates only the supported venue settings contract", async () => {
    const input = { quickTimes: ["20:15", "00:15"], upcomingMinutes: 15, noShowMinutes: 45 }
    expect(await api.updateVenueSettings(input)).toEqual(input)
    expect(writes()).toEqual([{ method: "PUT", path: "/settings", body: input }])
  })
  it("starts a call without sending a phone and records the selected outcome against the same call", async () => {
    const call = await api.startCall({ kind: "booking", id: 11 })
    expect(call).toMatchObject({ callId: 71, telUri: "tel:+84901234123" })
    await api.recordCallOutcome({ kind: "booking", id: 11 }, 71, "LATE_CONFIRMED", 3)
    expect(writes()).toEqual([
      { method: "POST", path: "/bookings/11/call", body: {} },
      {
        method: "POST",
        path: "/bookings/11/calls/71/outcome",
        body: { outcome: "LATE_CONFIRMED", bookingVersion: 3 },
      },
    ])
    expect(JSON.stringify(writes())).not.toContain("+84901234123")
  })

  it("calls a waitlist entry that has no booking through the waitlist route", async () => {
    // Một đơn chờ Walk-in không có booking nào để gắn, nên nó phải có tuyến
    // riêng; trước đây lễ tân không gọi được những người này.
    const call = await api.startCall({ kind: "waitlist", id: 4 })
    expect(call).toMatchObject({ callId: 81, telUri: "tel:+84901234123" })
    expect(writes()).toEqual([{ method: "POST", path: "/waitlist/4/call", body: {} }])
    expect(JSON.stringify(writes())).not.toContain("+84901234123")
  })

  it("reads the call history without ever asking for a phone number", async () => {
    const calls = await api.listCalls({ kind: "booking", id: 11 })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ callId: 71, initiatedBy: "Lễ tân 1", outcome: "NO_ANSWER" })
    // A call nobody closed must come back as such, not be hidden.
    expect(calls[1]).toMatchObject({ callId: 70, outcome: null, outcomeBy: null })
    expect(calls[0].initiatedAt).toBeInstanceOf(Date)
    expect(JSON.stringify(calls)).not.toContain("+84")
  })

  it("forwards a full destination set for grouped visit and booking moves", async () => {
    tableState = "IN_USE"
    await api.moveClaim({ claim: { visitId: 31, version: 1 }, tableIds: [1, 2] })
    await api.moveClaim({ claim: { reservationId: 11, version: 1 }, tableIds: [2] })
    expect(writes()).toEqual([
      { method: "POST", path: "/visits/31/move", body: { version: 1, tableIds: [1, 2] } },
      { method: "POST", path: "/bookings/11/assign", body: { version: 1, tableIds: [2] } },
    ])
  })
  it("keeps classification in both create and update payloads", async () => {
    await api.createReservation({
      contactName: "An",
      partySize: 4,
      expectedAt: at,
      sourceCode: "HOTLINE",
      classification: "RETURNING",
    })
    await api.updateReservation({ id: 11, version: 3, classification: "NEW" })
    expect(writes().map((call) => (call.body as { classification: string }).classification)).toEqual([
      "RETURNING",
      "NEW",
    ])
  })
  it("returns the reservation and group assigned to a waitlist entry", async () => {
    expect(await api.seatWaitlist({ entryId: 21, version: 2, guestCount: 4, tableIds: [1, 2] })).toMatchObject({
      reservationId: 11,
      groupId: 1,
      undoable: false,
    })
    expect(writes()).toEqual([{ method: "POST", path: "/waitlist/21/seat", body: { version: 2, tableIds: [1, 2] } }])
  })
  it("sends explicit arrival for walk-in seating without a reservation", async () => {
    const result = await api.seatWaitlist({ entryId: 21, version: 2, guestCount: 4, tableIds: [1], arrived: true })
    expect(result).toMatchObject({ reservationId: null, groupId: null })
    expect(writes()).toEqual([
      { method: "POST", path: "/waitlist/21/seat", body: { version: 2, tableIds: [1], arrived: true } },
    ])
  })
  it("forwards the selected walk-in waitlist date and phone only on create", async () => {
    await api.addWaitlist({
      kind: "WALK_IN",
      businessDate: "2026-11-10",
      contactName: "An",
      phone: "0901234123",
      partySize: 4,
      channel: "IN_PERSON",
      preferenceMode: "ANY",
      preferences: [],
    })
    expect(writes()[0].body).toEqual({
      guestName: "An",
      phoneNumber: "0901234123",
      partySize: 4,
      businessDate: "2026-11-10",
      contactChannel: "IN_PERSON",
    })
  })
  it("creates and assigns atomically with +07:00 and the preceding business date", async () => {
    const created = await api.createReservation({
      contactName: "An",
      phone: "0901234123",
      partySize: 4,
      expectedAt: at,
      sourceCode: "HOTLINE",
      tableIds: [1],
    })
    expect(created).toMatchObject({ reservationId: 11, undoable: false, changeSeq: null })
    expect(writes()).toEqual([
      {
        method: "POST",
        path: "/bookings/direct",
        body: {
          guestName: "An",
          phoneNumber: "0901234123",
          partySize: 4,
          expectedAt: "2026-10-30T01:30:00+07:00",
          businessDate: date,
          sourceCode: "HOTLINE",
          tableIds: [1],
        },
      },
    ])
  })
  it("does not assign a booking created without tables", async () => {
    await api.createReservation({ contactName: "An", partySize: 4, expectedAt: at, sourceCode: "HOTLINE" })
    expect(writes()).toEqual([expect.objectContaining({ path: "/bookings" })])
  })
  /**
   * The backend stores and returns the three 0016 fields now, so the HTTP writer
   * sends them instead of dropping what the receptionist typed. The platform is
   * the one exception: it only travels while the target source is SOCIAL, which
   * matches the server clearing `social_platform` for every other source.
   */
  it("sends the 0016 fields at the real HTTP boundary for create, direct create and update", async () => {
    const metadata = { iconKeys: ["star"], honorific: "MR" as const, socialPlatform: "FB" }
    const fields = { contactName: "An", partySize: 4, expectedAt: at, sourceCode: "SOCIAL" as const, ...metadata }
    await api.createReservation(fields)
    await api.createReservation({ ...fields, tableIds: [1] })
    await api.updateReservation({ id: 11, version: 1, sourceCode: "SOCIAL", partySize: 5, ...metadata })
    await api.updateReservation({ id: 11, version: 1, partySize: 5, ...metadata })
    await api.updateReservation({ id: 11, version: 1, iconKeys: [], honorific: null, socialPlatform: null })
    expect(writes().map(({ method, path }) => [method, path])).toEqual([
      ["POST", "/bookings"],
      ["POST", "/bookings/direct"],
      ["PUT", "/bookings/11"],
      ["PUT", "/bookings/11"],
      ["PUT", "/bookings/11"],
    ])
    const [create, direct, socialUpdate, hotlineUpdate, cleared] = writes()
    for (const write of [create, direct, socialUpdate]) {
      expect(write!.body).toMatchObject({ iconKeys: ["star"], honorific: "MR", socialPlatform: "FB" })
    }
    // Booking 11 is stored as HOTLINE, so the platform is cleared rather than sent.
    expect(hotlineUpdate!.body).toMatchObject({ iconKeys: ["star"], honorific: "MR", socialPlatform: null })
    expect(cleared!.body).toMatchObject({ iconKeys: [], honorific: null, socialPlatform: null })
  })
  it("propagates atomic assignment failure without a fallback create or retry", async () => {
    failure = { path: "/bookings/direct", status: 409, code: "RESOURCE_CONFLICT" }
    await expect(
      api.createReservation({ contactName: "An", partySize: 4, expectedAt: at, sourceCode: "HOTLINE", tableIds: [1] }),
    ).rejects.toMatchObject({ status: 409, code: "RESOURCE_CONFLICT" })
    expect(writes()).toEqual([expect.objectContaining({ path: "/bookings/direct" })])
  })
  it("updates the complete body with the caller's stale version intact", async () => {
    await api.updateReservation({ id: 11, version: 1, partySize: 5, note: null })
    expect(writes()).toEqual([
      {
        method: "PUT",
        path: "/bookings/11",
        body: {
          version: 1,
          guestName: "An",
          partySize: 5,
          expectedAt: "2026-10-30T01:30:00+07:00",
          businessDate: date,
          sourceCode: "HOTLINE",
          classification: "UNCLASSIFIED",
          guestType: null,
          isBirthday: false,
          iconKeys: [],
          honorific: null,
          socialPlatform: null,
        },
      },
    ])
  })
  const cases: {
    name: string
    run: (api: GamApi) => Promise<unknown>
    method?: string
    path: string
    body: unknown
  }[] = [
    {
      name: "assign",
      run: (api) => api.assignTables(11, 3, [2]),
      path: "/bookings/11/assign",
      body: { version: 3, tableIds: [2] },
    },
    {
      name: "cancel",
      run: (api) => api.cancelReservation(11, 3, "OTHER", "Cancelled"),
      path: "/bookings/11/cancel",
      body: { version: 3, reasonNote: "Cancelled" },
    },
    { name: "no-show", run: (api) => api.markNoShow(11, 3), path: "/bookings/11/no-show", body: { version: 3 } },
    {
      name: "late confirm",
      run: (api) => api.confirmLate(11, 3),
      path: "/bookings/11/late-confirm",
      body: { version: 3 },
    },
    {
      name: "walk-in",
      run: (api) => api.seatWalkIn({ tableIds: [2], guestCount: 4, contactName: "An", phone: "0901234123" }),
      path: "/bookings/walk-ins",
      body: { tableIds: [2], partySize: 4, guestName: "An", phoneNumber: "0901234123", businessDate: date },
    },
    {
      name: "end visit",
      run: (api) => api.endVisit(31, 5),
      path: "/visits/31/close",
      body: { version: 5, mode: "MANUAL", reason: "GUEST_LEFT" },
    },
    {
      name: "table configuration",
      run: (api) => api.setTableStatus(1, 4, { isSpare: true }),
      method: "PATCH",
      path: "/tables/1/configuration",
      body: { version: 4, isSpare: true, reason: "Nhân viên cập nhật cờ bàn sơ cua." },
    },
    {
      name: "table status",
      run: (api) => api.setTableStatus(1, 4, { status: "ACTIVE", reason: "Repair completed" }),
      method: "PATCH",
      path: "/tables/1/configuration",
      body: { version: 4, status: "ACTIVE", reason: "Repair completed" },
    },
    {
      name: "add waitlist",
      run: (api) =>
        api.addWaitlist({
          kind: "WALK_IN",
          contactName: "Binh",
          partySize: 4,
          channel: "PHONE_CALLBACK",
          preferenceMode: "ANY",
          preferences: [],
          note: "Call",
        }),
      path: "/waitlist",
      body: { guestName: "Binh", partySize: 4, businessDate: date, contactChannel: "PHONE_CALLBACK", note: "Call" },
    },
    {
      name: "seat waitlist",
      run: (api) => api.seatWaitlist({ entryId: 21, version: 2, guestCount: 4, tableIds: [2] }),
      path: "/waitlist/21/seat",
      body: { version: 2, tableIds: [2] },
    },
    {
      name: "cancel waitlist",
      run: (api) => api.cancelWaitlist(21, 2, "CUSTOMER_WITHDREW", "Left"),
      path: "/waitlist/21/cancel",
      body: { version: 2, reasonCode: "CUSTOMER_WITHDREW", note: "Left" },
    },
    {
      name: "contact",
      run: (api) =>
        api.recordContact({
          entryId: 21,
          version: 2,
          channel: "PHONE_BY_AUTHORIZED",
          outcome: "CALLBACK_REQUESTED",
          note: "Later",
        }),
      path: "/waitlist/21/contact-attempts",
      body: { version: 2, channel: "PHONE_BY_AUTHORIZED", outcome: "CALLBACK_REQUESTED", note: "Later" },
    },
    {
      name: "phone reveal",
      run: (api) => api.revealPhone(99, "CALLBACK", { reservationId: 11 }),
      path: "/bookings/11/phone:reveal",
      body: {},
    },
    {
      name: "customer phone reveal",
      run: (api) => api.revealCustomerPhone(7, "CALLBACK"),
      path: "/customers/7/phone:reveal",
      body: { reason: "CALLBACK" },
    },
  ]
  it.each(cases)("$name uses the contract method/path/body", async ({ run, path, body, method = "POST" }) => {
    await run(api)
    expect(writes()).toEqual([{ method, path, body }])
  })
  it("creates advance entries using the reservation business date without duplicating guest data", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ booking: { ...booking, businessDate: "2030-10-24" } }))
    await api.addWaitlist({
      kind: "ADVANCE_RESERVATION",
      reservationId: 11,
      contactName: "Ignored duplicate",
      partySize: 999,
      channel: "ZALO_THREAD",
      preferenceMode: "ANY",
      preferences: [],
      note: "Waiting for a table",
    })
    expect(writes()).toEqual([
      {
        method: "POST",
        path: "/waitlist",
        body: {
          kind: "ADVANCE_RESERVATION",
          reservationId: 11,
          businessDate: "2030-10-24",
          contactChannel: "ZALO_THREAD",
          note: "Waiting for a table",
        },
      },
    ])
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      "http://api.test/api/v1/bookings/11",
      expect.objectContaining({ method: "GET" }),
    )
  })
  it("sends status and spare changes in one configuration write with the observed version and reason", async () => {
    await api.setTableStatus(1, 4, { status: "OUT_OF_SERVICE", isSpare: true, reason: "  Broken chair  " })
    expect(writes()).toEqual([
      {
        method: "PATCH",
        path: "/tables/1/configuration",
        body: {
          version: 4,
          status: "OUT_OF_SERVICE",
          isSpare: true,
          reason: "Broken chair",
        },
      },
    ])
  })
  describe("đếm khách theo tệp", () => {
    const mix = { local: 2, russian: 3, european: 0, asian: 0, foreignUnknown: 0 }
    /** Máy chủ giả trả booking với số khách và tệp cho trước; lệnh sửa trả bản mới, version 4. */
    const serveBooking = (stored: Record<string, unknown>) => {
      const original = vi.mocked(fetch).getMockImplementation()!
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        if (new URL(String(input)).pathname !== "/api/v1/bookings/11") return original(input, init)
        if (init?.method !== "PUT") return json({ booking: { ...booking, ...stored } })
        const body = JSON.parse(String(init.body))
        calls.push({ method: "PUT", path: "/bookings/11", body })
        return json({ booking: { ...booking, ...stored, ...body, version: 4 } })
      })
    }

    it("sửa số khách ở hộp check-in: lưu booking trước rồi check-in bằng version mới", async () => {
      serveBooking({ guestMix: null })
      await api.checkIn({ reservationId: 11, version: 3, guestCount: 5, guestMix: mix })
      expect(writes()).toMatchObject([
        { method: "PUT", path: "/bookings/11", body: { version: 3, partySize: 5, guestMix: mix } },
        { method: "POST", path: "/bookings/11/check-in", body: { version: 4 } },
      ])
    })
    it("tổng không đổi nhưng tệp đổi vẫn phải lưu booking", async () => {
      serveBooking({ partySize: 5, guestMix: { ...mix, local: 5, russian: 0 } })
      await api.checkIn({ reservationId: 11, version: 3, guestCount: 5, guestMix: mix, tableIds: [2] })
      expect(writes()).toMatchObject([
        { method: "POST", path: "/bookings/11/assign", body: { version: 3, tableIds: [2] } },
        { method: "PUT", path: "/bookings/11", body: { version: 4, partySize: 5, guestMix: mix } },
        { method: "POST", path: "/bookings/11/check-in" },
      ])
    })
    it("vừa chọn bàn vừa sửa số khách: gán bàn trước, để hộp hỏi bàn sơ cua hiện khi chưa ghi gì", async () => {
      await api.checkIn({ reservationId: 11, version: 3, guestCount: 5, guestMix: mix, tableIds: [2] })
      expect(writes().map((call) => call.path)).toEqual([
        "/bookings/11/assign",
        "/bookings/11",
        "/bookings/11/check-in",
      ])
    })
    it("tệp không đổi, hoặc màn hình không gửi tệp, thì check-in thẳng", async () => {
      serveBooking({ partySize: 5, guestMix: mix })
      await api.checkIn({ reservationId: 11, version: 3, guestCount: 5, guestMix: { ...mix } })
      await api.checkIn({ reservationId: 11, version: 3, guestCount: 5 })
      expect(writes().map((call) => call.path)).toEqual(["/bookings/11/check-in", "/bookings/11/check-in"])
    })
    it("tạo booking, walk-in và khách chờ gửi tệp kèm số khách", async () => {
      await api.createReservation({
        contactName: "An",
        partySize: 5,
        guestMix: mix,
        expectedAt: at,
        sourceCode: "HOTLINE",
        tableIds: [1],
      })
      await api.seatWalkIn({ tableIds: [1], guestCount: 5, guestMix: mix })
      await api.addWaitlist({
        kind: "WALK_IN",
        contactName: "An",
        partySize: 5,
        guestMix: mix,
        channel: "IN_PERSON",
        preferenceMode: "ANY",
        preferences: [],
      })
      expect(writes().map((call) => call.path)).toEqual(["/bookings/direct", "/bookings/walk-ins", "/waitlist"])
      for (const call of writes()) expect(call.body).toMatchObject({ partySize: 5, guestMix: mix })
    })
    it("khách chờ từ booking không gửi tệp: tệp nằm ở booking", async () => {
      await api.addWaitlist({
        kind: "ADVANCE_RESERVATION",
        reservationId: 11,
        partySize: 5,
        guestMix: mix,
        channel: "IN_PERSON",
        preferenceMode: "ANY",
        preferences: [],
      })
      expect(writes()[0].body).not.toHaveProperty("guestMix")
    })
    it("sửa booking chỉ gửi tệp khi màn hình đưa vào; null là xóa phân loại", async () => {
      await api.updateReservation({ id: 11, version: 3, partySize: 5, guestMix: mix })
      await api.updateReservation({ id: 11, version: 3, note: "x" })
      await api.updateReservation({ id: 11, version: 3, guestMix: null })
      const bodies = writes().map((call) => call.body as Record<string, unknown>)
      expect(bodies[0]).toMatchObject({ partySize: 5, guestMix: mix })
      expect(bodies[1]).not.toHaveProperty("guestMix")
      expect(bodies[2].guestMix).toBeNull()
    })
    it("đọc tệp ở booking, khách chờ và kết quả hủy check-in; máy chủ cũ thì là chưa phân loại", async () => {
      const original = vi.mocked(fetch).getMockImplementation()!
      expect((await api.listReservations({ businessDate: date }))[0].guestMix).toBeNull()
      expect((await api.listWaitlist(date))[0].guestMix).toBeNull()
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const { pathname } = new URL(String(input))
        if (pathname === "/api/v1/bookings")
          return json({ businessDate: date, bookings: [{ ...booking, partySize: 5, guestMix: mix }] })
        if (pathname === "/api/v1/waitlist")
          return json({ businessDate: date, entries: [{ ...entry, partySize: 5, guestMix: mix }] })
        if (pathname === "/api/v1/visits/31/undo-check-in")
          return json({ booking: { ...booking, partySize: 5, guestMix: mix } })
        return original(input, init)
      })
      expect((await api.listReservations({ businessDate: date }))[0].guestMix).toEqual(mix)
      expect((await api.listWaitlist(date))[0].guestMix).toEqual(mix)
      expect(await api.undoCheckIn(31, 5)).toMatchObject({ partySize: 5, guestMix: mix })
    })
  })
  it("checks in an equal guest count without changing the observed version", async () => {
    await api.checkIn({ reservationId: 11, version: 1, guestCount: 4 })
    expect(writes()).toEqual([{ method: "POST", path: "/bookings/11/check-in", body: { version: 1 } }])
  })
  it("assigns changed tables before check-in and uses the returned version", async () => {
    await api.checkIn({ reservationId: 11, version: 3, guestCount: 4, tableIds: [2] })
    expect(writes()).toEqual([
      { method: "POST", path: "/bookings/11/assign", body: { version: 3, tableIds: [2] } },
      { method: "POST", path: "/bookings/11/check-in", body: { version: 4 } },
    ])
  })
  it("checks in unchanged tables without reassigning or replacing a stale version", async () => {
    await api.checkIn({ reservationId: 11, version: 1, guestCount: 4, tableIds: [1] })
    expect(writes()).toEqual([{ method: "POST", path: "/bookings/11/check-in", body: { version: 1 } }])
  })
  it("combines idle tables using the layout even when a hidden claim comes first", async () => {
    floorGroups = [
      { id: 70, symbolNo: 7, tableIds: [1, 2] },
      { id: 80, symbolNo: 8, version: 3, tableIds: [1, 3] },
    ]
    await api.combineTables({ claim: {}, addTableIds: [1, 2] })
    expect(writes()).toEqual([{ method: "POST", path: "/tables/groups/80/members", body: { version: 3, tableIds: [2] } }])
  })

  it.each(["visit", "reservation"] as const)("moves and combines a %s through its real endpoints", async (kind) => {
    tableState = "IN_USE"
    const claim = kind === "visit" ? { visitId: 31 } : { reservationId: 11 }
    await api.moveClaim({ claim, fromTableId: 1, toTableId: 2 })
    await api.combineTables({ claim, addTableIds: [2] })
    expect(writes()).toEqual([
      {
        method: "POST",
        path: kind === "visit" ? "/visits/31/move" : "/bookings/11/assign",
        body: { version: kind === "visit" ? 5 : 3, tableIds: [2] },
      },
      {
        method: "POST",
        path: kind === "visit" ? "/visits/31/merge" : "/bookings/11/merge",
        body: { version: kind === "visit" ? 5 : 3, tableIds: [1, 2] },
      },
    ])
  })
  it("surfaces backend configuration allocation conflicts without retry", async () => {
    failure = { path: "/tables/1/configuration", status: 409, code: "TABLE_HAS_OPEN_ALLOCATION" }
    await expect(api.setTableStatus(1, 4, { status: "ACTIVE", reason: "Repair completed" })).rejects.toMatchObject({
      status: 409,
      code: "TABLE_HAS_OPEN_ALLOCATION",
    })
    expect(writes()).toHaveLength(1)
  })

  it("preserves observed versions for move/combine and refuses a stale source table", async () => {
    tableState = "IN_USE"
    await api.moveClaim({ claim: { visitId: 31, version: 1 }, fromTableId: 1, toTableId: 2 })
    await api.combineTables({ claim: { reservationId: 11, version: 1 }, addTableIds: [2] })
    expect(writes().map((write) => write.body)).toEqual([
      { version: 1, tableIds: [2] },
      { version: 1, tableIds: [1, 2] },
    ])
    calls = []
    await expect(api.moveClaim({ claim: { visitId: 31 }, fromTableId: 2, toTableId: 1 })).rejects.toMatchObject({
      status: 409,
      code: "TABLE_CONFLICT",
    })
    expect(writes()).toEqual([])
  })
})

describe("undo check-in HTTP contract", () => {
  it("posts the visit version and returns the booking to check in again", async () => {
    const result = await api.undoCheckIn(31, 5)
    expect(writes()).toEqual([{ method: "POST", path: "/visits/31/undo-check-in", body: { version: 5 } }])
    expect(result).toMatchObject({
      reservationId: booking.id,
      reservationVersion: 9,
      partySize: booking.partySize,
      undoable: false,
      summary: "Hủy check-in",
    })
  })
})

describe("customer directory", () => {
  it("searches customers over the masked endpoint", async () => {
    const list = await api.searchCustomers("  An  ")
    expect(calls.map((call) => call.path)).toEqual(["/customers?q=An"])
    expect(list).toEqual([
      {
        id: 7,
        displayName: "An",
        phoneLast3: "123",
        phoneMasked: "*******123",
        visitCount: 2,
        lastVisitAt: at,
      },
    ])
  })

  it("maps a profile's bookings through the table catalog", async () => {
    const profile = await api.getCustomer(7)
    expect(profile.averageParty).toBe(3.5)
    expect(profile.createdAt).toEqual(at)
    expect(profile.visits[0]).toMatchObject({ id: 31, startedAt: at, tableIds: [1] })
    // Backend gửi `tableCodes`; hồ sơ phải nói bằng id bàn như mọi màn khác.
    expect(profile.reservations[0]).toMatchObject({ id: 11, tableIds: [1], expectedAt: at })
    expect("bookings" in profile).toBe(false)
  })

  it("surfaces a missing profile as 404", async () => {
    failure = { path: "/customers/7", status: 404, code: "CUSTOMER_NOT_FOUND" }
    await expect(api.getCustomer(7)).rejects.toMatchObject({ status: 404, code: "CUSTOMER_NOT_FOUND" })
  })
})

describe("unsupported and transport failures", () => {
  const unavailable: { name: string; run: (api: GamApi) => Promise<unknown> }[] = [
    { name: "listVisits", run: (api) => api.listVisits(date) },
    { name: "updateCustomerNotes", run: (api) => api.updateCustomerNotes(1, 1, "x") },
    { name: "listOperations", run: (api) => api.listOperations(10) },
    { name: "listAllocations", run: (api) => api.listAllocations(date) },
    { name: "getReport", run: (api) => api.getReport({ from: date, to: date, zone: "ALL" }) },
    { name: "updateVenueConfig", run: (api) => api.updateVenueConfig({ version: 1 }) },
    { name: "setZoneFlags", run: (api) => api.setZoneFlags(1, 1, { isBookable: true, isWaitingArea: false }) },
    { name: "setHoldDeadline", run: (api) => api.setHoldDeadline(1, 1, at, "x") },
    { name: "releaseHold", run: (api) => api.releaseHold(1, 1, "OTHER") },
    { name: "claimWaitlist", run: (api) => api.claimWaitlist(21, 2) },
    { name: "releaseClaim", run: (api) => api.releaseClaim(21, 2) },
    { name: "markPaid", run: (api) => api.markPaid(31, 5) },
  ]
  it.each(unavailable)("$name rejects 501 without a network request", async ({ run }) => {
    await expect(run(api)).rejects.toMatchObject({ status: 501, code: "NOT_SUPPORTED_BY_BACKEND" })
    expect(calls).toEqual([])
  })
  it("identifies only the explicit unsupported ApiError", () => {
    expect(isNotSupported(new ApiError(501, "NOT_SUPPORTED_BY_BACKEND", "x"))).toBe(true)
    expect(isNotSupported(new ApiError(403, "PERMISSION_DENIED", "x"))).toBe(false)
  })
  it("does not mistake a waitlist customer id for a booking id or cache revealed numbers", async () => {
    await expect(api.revealPhone(99, "CALLBACK", { entryId: 21 })).rejects.toMatchObject({ status: 501 })
    expect(calls).toEqual([])
    await api.revealPhone(11, "CALLBACK", {})
    await api.revealPhone(11, "CALLBACK", {})
    expect(writes().map((write) => write.path)).toEqual(["/bookings/11/phone:reveal", "/bookings/11/phone:reveal"])
  })
  it("surfaces unauthenticated adapter calls as ApiError 401", async () => {
    failure = { path: `/waitlist?date=${date}`, status: 401, code: "AUTHENTICATION_REQUIRED" }
    await expect(api.listWaitlist(date)).rejects.toBeInstanceOf(ApiError)
    await expect(api.listWaitlist(date)).rejects.toMatchObject({ status: 401, code: "AUTHENTICATION_REQUIRED" })
  })
  it("does not silently discard unsupported advance waitlist preferences", async () => {
    await expect(
      api.addWaitlist({
        kind: "ADVANCE_RESERVATION",
        reservationId: 11,
        channel: "IN_PERSON",
        preferenceMode: "PREFERRED_ONLY",
        preferences: [{ tableId: 1 }],
      }),
    ).rejects.toMatchObject({ status: 501 })
    expect(calls).toEqual([])
  })
  it("requires an advance reservation id and a reason for service status changes before sending writes", async () => {
    await expect(
      api.addWaitlist({ kind: "ADVANCE_RESERVATION", channel: "IN_PERSON", preferenceMode: "ANY", preferences: [] }),
    ).rejects.toMatchObject({ status: 400 })
    await expect(api.setTableStatus(1, 4, { status: "OUT_OF_SERVICE" })).rejects.toMatchObject({
      status: 400,
      code: "REASON_REQUIRED",
    })
    await expect(api.setTableStatus(1, 4, { status: "ACTIVE", reason: "  " })).rejects.toMatchObject({
      status: 400,
      code: "REASON_REQUIRED",
    })
    expect(calls).toEqual([])
  })
})

describe("BA-020 Undo/Redo HTTP contract", () => {
  it("reads server state and sends operation ids to the canonical endpoints", async () => {
    expect(await api.getUndoState()).toEqual({
      undo: { operationId: 81, action: "VISIT_TABLES_MOVED", summary: "đổi bàn lượt khách" },
      redo: null,
    })
    expect(await api.undo(81)).toMatchObject({ operationId: 82, changeSeq: 9, undoable: true })
    expect(await api.redo(82)).toMatchObject({ operationId: 82, changeSeq: 9, undoable: true })
    expect(calls).toEqual([
      { method: "GET", path: "/operations/undo-state", body: undefined },
      { method: "POST", path: "/operations/undo", body: { operationId: 81 } },
      { method: "POST", path: "/operations/redo", body: { operationId: 82 } },
    ])
  })
})

describe("BA-021 Split HTTP contract", () => {
  it("posts the kept tables to the group split endpoint", async () => {
    expect(await api.splitGroup({ groupId: 7, keepTableIds: [1] })).toMatchObject({
      operationId: 91,
      changeSeq: 12,
      undoable: false,
    })
    expect(calls).toEqual([{ method: "POST", path: "/tables/groups/7/split", body: { keepTableIds: [1] } }])
  })
})

describe("BA-022 account management HTTP contract", () => {
  it("removes an account using its displayed version", async () => {
    await api.removeAccount(5, 3)
    expect(calls).toEqual([{ method: "POST", path: "/accounts/5/remove", body: { version: 3 } }])
  })

  it("uses the account, access-level and password routes without retaining secrets", async () => {
    const view = await api.listAccounts()
    expect(view.accounts[0]).toMatchObject({ id: 5, username: "le_tan", status: "ACTIVE", version: 3 })
    expect(view.roles).toEqual([{ code: "RECEPTIONIST", name: "Lễ tân" }])

    const created = await api.createAccount({
      username: "le_tan",
      displayName: "Lễ tân",
      password: "a-very-long-password",
      roleCode: "RECEPTIONIST",
    })
    expect(created.account.id).toBe(5)
    // TU-34: mật khẩu do người quản trị đặt thì không có mật khẩu tạm trả về.
    expect(created.temporaryPassword).toBeNull()

    const locked = await api.setAccountStatus(5, 3, "DISABLED")
    expect(locked.status).toBe("DISABLED")
    expect((await api.setAdminAccessLevel(5, 3, "READ_ONLY")).accessLevel).toBe("READ_ONLY")
    await api.resetAccountPassword(5, 3, "replacement-password")
    await api.changeOwnPassword("current-password", "next-password")
    expect(calls).toEqual([
      { method: "GET", path: "/accounts", body: undefined },
      {
        method: "POST",
        path: "/accounts",
        body: {
          username: "le_tan",
          displayName: "Lễ tân",
          password: "a-very-long-password",
          roleCode: "RECEPTIONIST",
        },
      },
      { method: "POST", path: "/accounts/5/status", body: { version: 3, status: "DISABLED" } },
      { method: "POST", path: "/accounts/5/access-level", body: { version: 3, accessLevel: "READ_ONLY" } },
      { method: "POST", path: "/accounts/5/password-reset", body: { version: 3, newPassword: "replacement-password" } },
      {
        method: "POST",
        path: "/accounts/me/password",
        body: { currentPassword: "current-password", newPassword: "next-password" },
      },
    ])
  })
})
