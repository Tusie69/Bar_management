import { beforeEach, describe, expect, it, vi } from "vitest"
import { BAR_SEATS, POSITION_COUNT, TABLES } from "@/domain/venue-layout"
import { addDays, atBusinessTime, businessDateOf, fromVenueLocal } from "@/lib/time"
import { clock } from "../clock"
import { ApiError } from "../contracts"
import type { MockDb } from "./db"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

const receptionist = DEMO_USERS[0]
const owner = DEMO_USERS.find((u) => u.role === "OWNER")!

async function expectApiError(p: Promise<unknown>, code: string) {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError)
    expect((e as ApiError).code).toBe(code)
    return e as ApiError
  }
  throw new Error(`expected ApiError ${code}`)
}

describe("venue layout", () => {
  it("has exactly 45 positions: 24 tables (2 optional) + 21 bar seats in order", () => {
    expect(TABLES).toHaveLength(24)
    expect(BAR_SEATS).toHaveLength(21)
    expect(POSITION_COUNT).toBe(45)
    expect(BAR_SEATS.map((s) => s.no)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1))
  })
})

describe("business date", () => {
  it("assigns 01:30 to the previous business day (17:00-05:00)", () => {
    expect(businessDateOf(fromVenueLocal("2026-10-21", "01:30"))).toBe("2026-10-20")
    expect(businessDateOf(fromVenueLocal("2026-10-21", "17:00"))).toBe("2026-10-21")
    expect(businessDateOf(fromVenueLocal("2026-10-21", "04:59"))).toBe("2026-10-20")
  })

  it("keeps the existing closed-hours default stable through 17:00", () => {
    expect(businessDateOf(fromVenueLocal("2026-10-21", "05:00"))).toBe("2026-10-21")
    expect(businessDateOf(fromVenueLocal("2026-10-21", "16:59"))).toBe("2026-10-21")
    expect(businessDateOf(fromVenueLocal("2026-10-21", "17:00"))).toBe("2026-10-21")
  })
})

describe("MockGamApi", () => {
  let api: MockGamApi
  let bd: string

  beforeEach(() => {
    clock.resetToScenario()
    api = new MockGamApi()
    api.setSession(receptionist)
    bd = businessDateOf(clock.now())
  })

  it.each([
    { codes: ["C4"], moveTo: null },
    { codes: ["C4", "C5"], moveTo: null },
    { codes: ["C4"], moveTo: "C5" },
  ])("keeps the counted check-in after clock-ticking release: %j", async ({ codes, moveTo }) => {
    api.setSession(owner)
    const filters = { from: bd, to: bd, checkedInByUserId: receptionist.id }
    const before = await api.getTableTurnSummary(filters)
    api.setSession(receptionist)
    const catalog = await api.getCatalog()
    let tableIds = codes.map((code) => catalog.tables.find((row) => row.code === code)!.id)
    const seated = await api.seatWalkIn({ tableIds, guestCount: 2, contactName: "NA-34 open mock" })
    let claim = (await api.getFloorState(clock.now())).tables.find((row) => row.tableId === tableIds[0])!.claim!
    if (moveTo) {
      tableIds = [catalog.tables.find((row) => row.code === moveTo)!.id]
      await api.moveClaim({ claim: { visitId: seated.visitId, version: claim.version }, tableIds })
      claim = (await api.getFloorState(clock.now())).tables.find((row) => row.tableId === tableIds[0])!.claim!
    }
    api.setSession(owner)
    const open = await api.getTableTurns({ ...filters, pageSize: 200 })
    expect(open.turns.find((row) => row.visitId === seated.visitId)).toMatchObject({
      status: "OPEN",
      turnId: null,
      releasedAt: null,
      counted: true,
      checkedInByUserId: receptionist.id,
      memberTableIds: tableIds,
    })
    expect(await api.getTableTurnSummary(filters)).toMatchObject({
      completedTotal: before.completedTotal + 1,
      guestTotal: before.guestTotal + 2,
    })
    let closeTime = clock.now().getTime()
    const tickingClock = vi.spyOn(clock, "now").mockImplementation(() => new Date(closeTime++))
    try {
      await api.endVisit(seated.visitId, claim.version)
    } finally {
      tickingClock.mockRestore()
    }
    const closed = await api.getTableTurns({ ...filters, pageSize: 200 })
    expect(closed.turns.filter((row) => row.visitId === seated.visitId)).toHaveLength(1)
    expect(closed.turns.find((row) => row.visitId === seated.visitId)).toMatchObject({
      status: "CLOSED",
      checkedInByUserId: receptionist.id,
      closedByUserId: owner.id,
      memberTableIds: tableIds,
      turnNo: open.turns.find((row) => row.visitId === seated.visitId)!.turnNo,
    })
    expect(await api.getTableTurnSummary(filters)).toMatchObject({
      completedTotal: before.completedTotal + 1,
      guestTotal: before.guestTotal + 2,
    })
    const floor = await api.getFloorState(clock.now(), bd)
    const summary = await api.getTableTurnSummary(filters)
    const anchor = Math.min(...tableIds)
    const count = summary.byScope.find((row) => row.tableId === anchor)!.turns
    expect(floor.tables.find((row) => row.tableId === anchor)?.seatedTurnCount).toBe(count)
    if (moveTo) {
      const previousTable = catalog.tables.find((row) => row.code === codes[0])!
      expect(floor.tables.find((row) => row.tableId === previousTable.id)?.seatedTurnCount).toBe(0)
    }
  })

  it("TU-38 serves monthly totals, both denominators and the zero-turn scopes", async () => {
    api.setSession(owner)
    const catalog = await api.getCatalog()
    const countable = catalog.tables.filter((row) => row.status === "ACTIVE" && !row.isSpare)
    const summary = await api.getTableTurnSummary({ from: bd, to: bd })

    // AC03: the denominators describe the venue, and the averages divide by them.
    expect(summary.scopeTotal).toBe(countable.length)
    expect(summary.physicalTableTotal).toBe(countable.length)
    expect(summary.averagePerScope).toBeCloseTo(Math.round((summary.completedTotal / countable.length) * 100) / 100, 5)
    expect(summary.averagePerPhysicalTable).toBe(summary.averagePerScope)

    // AC04: one bucket per calendar month of the operating days, and they add up.
    expect(summary.byMonth.map((row) => row.month)).toEqual([bd.slice(0, 7)])
    expect(summary.byMonth.reduce((sum, row) => sum + row.turns, 0)).toBe(
      summary.byBusinessDate.reduce((sum, row) => sum + row.turns, 0),
    )

    // AC01: zero-turn scopes only on request, and never a duplicate of a measured one.
    const withZeroes = await api.getTableTurnSummary({ from: bd, to: bd, includeZeroScopes: true })
    expect(withZeroes.byScope.length).toBeGreaterThan(summary.byScope.length)
    expect(withZeroes.byScope.filter((row) => row.turns === 0).length).toBeGreaterThan(0)
    expect(new Set(withZeroes.byScope.map((row) => `${row.scope}:${row.groupId ?? row.tableId}`)).size).toBe(
      withZeroes.byScope.length,
    )
    expect(withZeroes.completedTotal).toBe(summary.completedTotal)
    expect(withZeroes.byScope.filter((row) => row.turns > 0)).toEqual(summary.byScope)
  })

  it("TU-38 saves the operating shift and refuses one the booking window outgrows", async () => {
    api.setSession(owner)
    const before = await api.getVenueSettings()
    expect(before).toMatchObject({ businessDayStartLocal: "17:00:00", businessDayCutoffLocal: "05:00:00" })
    const thresholds = {
      quickTimes: before.quickTimes,
      upcomingMinutes: before.upcomingMinutes,
      noShowMinutes: before.noShowMinutes,
    }

    // A shift that cannot serve 19:00–01:00 is refused, exactly as the API refuses it.
    for (const shift of [
      { businessDayStartLocal: "20:00", businessDayCutoffLocal: "02:00" },
      { businessDayStartLocal: "11:00", businessDayCutoffLocal: "23:00" },
      { businessDayStartLocal: "17:00", businessDayCutoffLocal: "17:00" },
    ]) {
      await expect(api.updateVenueSettings({ ...thresholds, ...shift })).rejects.toThrow()
    }
    // Half a shift is refused too.
    await expect(api.updateVenueSettings({ ...thresholds, businessDayStartLocal: "18:00" })).rejects.toThrow()
    expect(await api.getVenueSettings()).toMatchObject({ businessDayStartLocal: "17:00:00" })

    // The seeded floor has parties sitting, so moving the shift is refused while they do.
    await expect(
      api.updateVenueSettings({
        ...thresholds,
        businessDayStartLocal: "18:00",
        businessDayCutoffLocal: "03:00",
      }),
    ).rejects.toThrow(/đang ngồi/)

    // Omitting the shift keeps the stored pair, and is accepted while parties are seated.
    const kept = await api.updateVenueSettings({ ...thresholds, upcomingMinutes: 18 })
    expect(kept).toMatchObject({
      upcomingMinutes: 18,
      businessDayStartLocal: "17:00:00",
      businessDayCutoffLocal: "05:00:00",
    })

    // With every visit closed the shift moves, and "HH:mm" in comes back as "HH:mm:ss".
    const db = (api as unknown as { db: MockDb }).db
    for (const visit of db.visits.values()) visit.endedAt ??= clock.now()
    const saved = await api.updateVenueSettings({
      ...thresholds,
      businessDayStartLocal: "18:00",
      businessDayCutoffLocal: "03:00",
    })
    expect(saved).toMatchObject({ businessDayStartLocal: "18:00:00", businessDayCutoffLocal: "03:00:00" })
    // The catalog the whole app reads its shift from follows.
    expect((await api.getCatalog()).venue).toMatchObject({
      businessDayStartLocal: "18:00:00",
      businessDayCutoffLocal: "03:00:00",
    })
  })

  it("keeps layout badges and ledger in sync through close and entry correction", async () => {
    const catalog = await api.getCatalog()
    const tableIds = ["C4", "C5"].map((code) => catalog.tables.find((row) => row.code === code)!.id)
    await api.createTableGroup({ tableIds })
    const seated = await api.seatWalkIn({ tableIds, guestCount: 2 })
    const open = await api.getFloorState(clock.now(), bd)
    const group = open.groups.find((row) => row.tableIds.includes(tableIds[0]))!
    api.setSession(owner)
    expect(open.groups.find((row) => row.id === group.id)?.seatedTurnCount).toBe(1)
    expect(open.tables.filter((row) => tableIds.includes(row.tableId)).map((row) => row.seatedTurnCount)).toEqual([
      1, 1,
    ])
    expect(
      (await api.getTableTurnSummary({ from: bd, to: bd })).byScope.find((row) => row.groupId === group.id)?.turns,
    ).toBe(1)
    await api.endVisit(seated.visitId, group.claim!.version)
    expect((await api.getFloorState(clock.now(), bd)).groups.find((row) => row.id === group.id)?.seatedTurnCount).toBe(
      1,
    )
    const db = (api as unknown as { db: MockDb }).db
    db.visits.get(seated.visitId)!.endReason = "ENTRY_ERROR"
    for (const allocation of db.allocations.values()) {
      if (allocation.visitId === seated.visitId && allocation.releaseReason === "GUEST_LEFT")
        allocation.releaseReason = "ENTRY_ERROR"
    }
    const corrected = await api.getFloorState(clock.now(), bd)
    expect(corrected.groups.find((row) => row.id === group.id)?.seatedTurnCount).toBe(0)
    expect(corrected.tables.filter((row) => tableIds.includes(row.tableId)).map((row) => row.seatedTurnCount)).toEqual([
      0, 0,
    ])
    expect((await api.getTableTurnSummary({ from: bd, to: bd })).byScope.some((row) => row.groupId === group.id)).toBe(
      false,
    )
    expect(
      (await api.getTableTurns({ from: bd, to: bd, includeUncounted: true })).turns.find(
        (row) => row.visitId === seated.visitId,
      ),
    ).toMatchObject({ status: "CLOSED", counted: false, endReason: "ENTRY_ERROR" })
  })

  it("mock-only booking metadata survives create, update, floor claims and source changes", async () => {
    const tableId = (await api.getCatalog()).tables.find((t) => t.code === "C4")!.id
    const created = await api.createReservation({
      contactName: "Social guest",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "SOCIAL",
      socialPlatform: "INSTAGRAM",
      iconKeys: ["birthday", "vip"],
      tableIds: [tableId],
    })
    const read = async () =>
      (await api.listReservations({ businessDate: bd })).find((r) => r.id === created.reservationId)!
    let row = await read()
    expect(row).toMatchObject({ socialPlatform: "INSTAGRAM", iconKeys: ["birthday", "vip"] })
    expect((await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!.claim).toMatchObject({
      socialPlatform: "INSTAGRAM",
      iconKeys: ["birthday", "vip"],
    })
    await api.updateReservation({ id: row.id, version: row.version, socialPlatform: "FACEBOOK", iconKeys: ["new"] })
    row = await read()
    expect(row).toMatchObject({ socialPlatform: "FACEBOOK", iconKeys: ["new"] })
    await api.updateReservation({
      id: row.id,
      version: row.version,
      sourceCode: "HOTLINE",
      socialPlatform: "INSTAGRAM",
    })
    row = await read()
    expect(row).toMatchObject({ socialPlatform: null, iconKeys: ["new"] })
    await api.updateReservation({ id: row.id, version: row.version, sourceCode: "SOCIAL", iconKeys: [] })
    expect(await read()).toMatchObject({ socialPlatform: null, iconKeys: [] })
  })

  it("đầu việc 107: đổi SĐT booking thì ô bàn theo 3 số cuối mới, nhật ký không lộ số", async () => {
    const tableId = (await api.getCatalog()).tables.find((t) => t.code === "C1")!.id
    const created = await api.createReservation({
      contactName: "Khách Đổi Số",
      phone: "0901234567",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
      tableIds: [tableId],
    })
    const read = async () =>
      (await api.listReservations({ businessDate: bd })).find((r) => r.id === created.reservationId)!
    const row = await read()
    expect(row.phoneLast3).toBe("567")
    await api.updateReservation({ id: row.id, version: row.version, phone: "0912345678" })
    expect((await read()).phoneLast3).toBe("678")
    const table = (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!
    expect(table.claim?.phoneLast3).toBe("678")
  })

  it("đầu việc 108: gợi ý khách chỉ có 3 số cuối, chạm mới lấy số đầy đủ", async () => {
    await api.createReservation({
      contactName: "Trần Gợi Ý",
      phone: "0901234567",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
    })
    const items = await api.suggestCustomers("goi y")
    expect(items).toMatchObject([{ name: "Trần Gợi Ý", phoneLast3: "567" }])
    expect(JSON.stringify(items)).not.toContain("901234567")
    expect(await api.getCustomerForBooking(items[0].id)).toMatchObject({ phoneNumber: "+84901234567" })
  })

  it("mock stores, updates, and clears honorific (round trip)", async () => {
    const tableId = (await api.getCatalog()).tables.find((t) => t.code === "C1")!.id
    const created = await api.createReservation({
      contactName: "Nam",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
      honorific: "MR",
      tableIds: [tableId],
    })
    const read = async () =>
      (await api.listReservations({ businessDate: bd })).find((r) => r.id === created.reservationId)!
    let row = await read()
    expect(row.honorific).toBe("MR")
    expect((await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!.claim?.honorific).toBe(
      "MR",
    )

    // Update to MS
    await api.updateReservation({ id: row.id, version: row.version, honorific: "MS" })
    row = await read()
    expect(row.honorific).toBe("MS")

    // Clear honorific (set to null)
    await api.updateReservation({ id: row.id, version: row.version, honorific: null })
    row = await read()
    expect(row.honorific).toBeNull()

    // Create without honorific has no default
    const unselected = await api.createReservation({
      contactName: "Lan",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "23:30"),
      sourceCode: "HOTLINE",
    })
    const unselectedRow = (await api.listReservations({ businessDate: bd })).find(
      (r) => r.id === unselected.reservationId,
    )!
    expect(unselectedRow.honorific).toBeNull()
  })

  it("mock-only ignores social platform for non-social bookings", async () => {
    const created = await api.createReservation({
      contactName: "Hotline guest",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
      socialPlatform: "INSTAGRAM",
      iconKeys: [],
    })
    expect(
      (await api.listReservations({ businessDate: bd })).find((r) => r.id === created.reservationId),
    ).toMatchObject({ socialPlatform: null, iconKeys: [] })
  })

  it("mock-only C1 merges three idle tables without creating guest allocations", async () => {
    const catalog = await api.getCatalog()
    const ids = ["B5", "B6", "B7"].map((code) => catalog.tables.find((t) => t.code === code)!.id)
    const before = mutationState()
    const occupied = (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === ids[1])!.claim!
    await api.endVisit(occupied.visitId!, occupied.version)
    const empty = mutationState()
    await api.combineTables({ claim: {}, addTableIds: ids })
    const group = (await api.getFloorState(clock.now())).groups.find((g) => g.tableIds.includes(ids[0]))!
    expect(group.tableIds).toEqual(ids)
    expect(mutationState().allocations).toEqual(empty.allocations)
    expect(mutationState().reservations).toEqual(before.reservations)
    expect(mutationState().visits).toEqual(empty.visits)
    await api.splitGroup({ groupId: group.id, version: group.version!, mode: "ALL_TO_SINGLE" })
    expect((await api.getFloorState(clock.now())).groups.some((g) => g.id === group.id)).toBe(false)
  })

  it("uses HU-32 spare tables and accepts bookings on all four Khu C tables", async () => {
    const catalog = await api.getCatalog()
    const zone = catalog.zones.find((z) => z.code === "C")!
    expect(zone).toMatchObject({ isBookable: true, isWaitingArea: false })
    expect(
      catalog.tables
        .filter((t) => t.isSpare)
        .map((t) => t.code)
        .sort(),
    ).toEqual(["A0", "A10", "B8"])
    for (const code of ["C1", "C2", "C4", "C5"]) {
      const tableId = catalog.tables.find((t) => t.code === code)!.id
      const created = await api.createReservation({
        tableIds: [tableId],
        contactName: "Khu C P1",
        partySize: 4,
        expectedAt: atBusinessTime(bd, "23:00"),
        sourceCode: "HOTLINE",
      })
      expect(
        (await api.listReservations({ businessDate: bd })).find((r) => r.id === created.reservationId)?.tableIds,
      ).toEqual([tableId])
    }
  })

  it("mock-only C1 keeps a Bar pair after booking, check-in, departure and business day end", async () => {
    const catalog = await api.getCatalog()
    const ids = ["BAR02", "BAR03"].map((code) => catalog.tables.find((t) => t.code === code)!.id)
    await api.combineTables({ claim: {}, addTableIds: ids })
    const gid = (await api.getFloorState(clock.now())).groups.find((g) => g.tableIds.includes(ids[0]))!.id
    const created = await api.createReservation({
      tableIds: ids,
      contactName: "C1 couple",
      partySize: 3,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
    })
    const reservation = (await api.listReservations({ businessDate: bd })).find((r) => r.id === created.reservationId)!
    await api.checkIn({ reservationId: reservation.id, version: reservation.version, guestCount: 3 })
    let claim = (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === ids[0])!.claim!
    api.setSession(owner)
    await api.markPaid(claim.visitId!, claim.version)
    claim = (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === ids[0])!.claim!
    await api.endVisit(claim.visitId!, claim.version)
    expect((await api.getFloorState(clock.now())).groups.find((g) => g.id === gid)?.tableIds).toEqual(ids)
    clock.advance(24 * 60)
    // 13/12/2026 — mỗi ngày một sơ đồ cụm: cụm ghép hôm nay chỉ cho hôm nay, ngày mới về cụm mặc định.
    expect((await api.getFloorState(clock.now())).groups.find((g) => g.id === gid)).toBeUndefined()
  })

  // Include released rows and operation history so a rejected mutation cannot
  // hide an orphan hold/group or a partially released previous assignment.
  function mutationState() {
    const db = (api as unknown as { db: MockDb }).db
    return structuredClone({
      customers: db.customers,
      reservations: db.reservations,
      visits: db.visits,
      waitlist: db.waitlist,
      holds: db.holds,
      groups: db.groups,
      allocations: db.allocations,
      operations: db.ops,
      venue: db.venue,
    })
  }

  it.each([{ codes: ["A10"], partySize: 2, code: "SPARE_TABLE_NOT_BOOKABLE" }])(
    "atomically rejects direct booking $codes with $code even with owner override",
    async ({ codes, partySize, code }) => {
      api.setSession(owner)
      const catalog = await api.getCatalog()
      const tableIds = codes.map((code) => catalog.tables.find((table) => table.code === code)!.id)
      const before = mutationState()
      await expect(
        api.createReservation({
          contactName: "Rejected direct guest",
          phone: "0901112233",
          expectedAt: atBusinessTime(addDays(bd, 1), "23:00"),
          sourceCode: "HOTLINE",
          partySize,
          tableIds,
          overrideReason: "Owner approval cannot bypass HTTP rules",
        }),
      ).rejects.toMatchObject({ status: 409, code })
      expect(mutationState()).toEqual(before)
    },
  )

  it.each([
    { codes: ["A2", "BAR11"], partySize: 2 },
    { codes: ["A2", "B7"], partySize: 2 },
  ])(
    "accepts direct booking $codes in mock mode (mock-only pending Tu C1 / cross-zone approval)",
    async ({ codes, partySize }) => {
      api.setSession(owner)
      const catalog = await api.getCatalog()
      const tableIds = codes.map((code) => catalog.tables.find((table) => table.code === code)!.id)
      await expect(
        api.createReservation({
          contactName: "Cross-zone mock guest",
          phone: "0901112233",
          expectedAt: atBusinessTime(addDays(bd, 1), "23:00"),
          sourceCode: "HOTLINE",
          partySize,
          tableIds,
        }),
      ).resolves.toMatchObject({ reservationId: expect.any(Number) })
    },
  )

  it.each(["assignment", "reservation move", "visit move"] as const)(
    "atomically rejects invalid %s destinations despite owner override",
    async (operation) => {
      api.setSession(owner)
      const catalog = await api.getCatalog()
      const ids = (codes: string[]) => codes.map((code) => catalog.tables.find((table) => table.code === code)!.id)
      const created = await api.createReservation({
        contactName: "Strict assignment guest",
        partySize: 2,
        expectedAt: atBusinessTime(bd, "23:00"),
        sourceCode: "HOTLINE",
        tableIds: ids(["B5", "B7"]),
      })
      const reservation = (await api.listReservations({ businessDate: bd })).find(
        (row) => row.id === created.reservationId,
      )!
      if (operation === "visit move") {
        await api.checkIn({ reservationId: reservation.id, version: reservation.version, guestCount: 2 })
      }
      const current = (await api.listReservations({ businessDate: bd })).find((row) => row.id === reservation.id)!
      const visit =
        operation === "visit move" ? (await api.listVisits(bd)).find((row) => row.id === current.visitId)! : null
      const before = mutationState()
      for (const [codes, code] of [[["A10"], "SPARE_TABLE_NOT_BOOKABLE"]] as const) {
        const tableIds = ids([...codes])
        const request = visit
          ? api.moveClaim({
              claim: { visitId: visit.id, version: visit.version },
              tableIds,
              overrideReason: "Owner approval",
            })
          : operation === "reservation move"
            ? api.moveClaim({
                claim: { reservationId: reservation.id, version: reservation.version },
                tableIds,
                overrideReason: "Owner approval",
              })
            : api.assignTables(reservation.id, reservation.version, tableIds, "Owner approval")
        await expect(request).rejects.toMatchObject({ status: 409, code })
        expect(mutationState()).toEqual(before)
      }

      // In mock mode (mock-only pending Tu C1), table+bar combination [B5, BAR18] is allowed
      const mixedIds = ids(["B5", "BAR18"])
      const mixedRequest = visit
        ? api.moveClaim({
            claim: { visitId: visit.id, version: visit.version },
            tableIds: mixedIds,
            overrideReason: "Owner approval",
          })
        : operation === "reservation move"
          ? api.moveClaim({
              claim: { reservationId: reservation.id, version: reservation.version },
              tableIds: mixedIds,
              overrideReason: "Owner approval",
            })
          : api.assignTables(reservation.id, reservation.version, mixedIds, "Owner approval")
      await expect(mixedRequest).resolves.toBeDefined()
    },
  )

  it("creates a same-zone Bar pair and permits cross-zone same-kind reassignment and movement", async () => {
    const catalog = await api.getCatalog()
    const ids = (codes: string[]) => codes.map((code) => catalog.tables.find((table) => table.code === code)!.id)
    const pair = ids(["BAR18", "BAR19"])
    const created = await api.createReservation({
      contactName: "Compatible direct pair",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
      tableIds: pair,
    })
    let row = (await api.listReservations({ businessDate: bd })).find((row) => row.id === created.reservationId)!
    expect(row).toMatchObject({ tableIds: pair, status: "BOOKED", visitId: null })
    expect(
      (await api.getFloorState(clock.now(), bd)).groups.find((group) => group.tableIds.includes(pair[0]))?.tableIds,
    ).toEqual(pair)
    const crossZone = ids(["A2", "B7"])
    const occupied = (await api.getFloorState(clock.now(), bd)).tables.find(
      (table) => table.tableId === ids(["A2"])[0],
    )!.claim!
    await api.endVisit(occupied.visitId!, occupied.version)
    await api.assignTables(row.id, row.version, crossZone)
    row = (await api.listReservations({ businessDate: bd })).find((item) => item.id === row.id)!
    expect(row.tableIds).toEqual(crossZone)
    await api.checkIn({ reservationId: row.id, version: row.version, guestCount: 2 })
    row = (await api.listReservations({ businessDate: bd })).find((item) => item.id === row.id)!
    const visit = (await api.listVisits(bd)).find((item) => item.id === row.visitId)!
    const group = (await api.getFloorState(clock.now(), bd)).groups.find((item) =>
      item.tableIds.includes(crossZone[0]),
    )!
    const destination = ids(["A2", "B5"])
    await api.moveClaim({ claim: { visitId: visit.id, version: visit.version }, tableIds: destination })
    const floor = await api.getFloorState(clock.now(), bd)
    expect(floor.groups.find((item) => item.id === group.id)?.tableIds).toEqual(destination)
    for (const tableId of destination) {
      expect(floor.tables.find((table) => table.tableId === tableId)?.claim).toMatchObject({
        visitId: visit.id,
        groupId: group.id,
      })
    }
  })

  it("keeps classification in mock writes and exports privacy-filtered statistics", async () => {
    // a Hưng 07/12/2026: text không còn mục "CHƯA GÁN BÀN", nên booking phải giữ bàn mới có dòng.
    const catalog = await api.getCatalog()
    const floor = await api.getFloorState(clock.now(), bd)
    const freeTable = catalog.tables.find(
      (table) =>
        table.kind === "TABLE" &&
        catalog.zones.find((zone) => zone.id === table.zoneId)?.isBookable &&
        !table.isSpare &&
        floor.tables.find((row) => row.tableId === table.id)?.state === "free",
    )!
    const created = await api.createReservation({
      tableIds: [freeTable.id],
      contactName: "Export guest",
      phone: "0901234567",
      partySize: 3,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
      classification: "RETURNING",
    })
    let row = (await api.listReservations({ businessDate: bd })).find((r) => r.id === created.reservationId)!
    expect(row.classification).toBe("RETURNING")
    await api.updateReservation({ id: row.id, version: row.version, classification: "NEW" })
    row = (await api.listReservations({ businessDate: bd })).find((r) => r.id === row.id)!
    expect(row.classification).toBe("NEW")
    const exported = await api.exportDailyBookingText(bd)
    expect(exported).toContain("Export guest")
    // TU-51: hai mốc 21:30 để trống, nhãn khách mới thành "chưa từng đặt bàn".
    expect(exported).toContain("Khách vào trước 21:30: 0\nKhách vào sau 21:30: 0")
    // 10/12/2026: O/N trong text lấy đúng số cửa sổ Đếm khách, nay hệ thống tự đếm từ booking.
    const counted = await api.getReceptionGuestCount(bd)
    expect(counted.newGuests).toBeGreaterThan(0)
    expect(exported).toContain(`Bàn khách chưa từng đặt bàn N: ${counted.newGuests}`)
    // a Hưng 07–08/12/2026: ba dòng bàn tự đếm nằm ngay dưới Tổng bàn/ Tổng khách (17/12/2026: gộp Walk-in).
    expect(exported).toMatch(
      /Tổng bàn\/ Tổng khách: \d+\/\d+\nTổng bàn Walk-in: \d+\nTổng bàn Đã đặt: \d+\nTổng bàn Đang sử dụng: \d+\n/,
    )
    expect(exported).not.toContain("CHƯA GÁN BÀN")
    // 13/12/2026: Lễ tân có quyền xem số gốc, nên text in đủ SĐT ngay sau giờ tới.
    expect(exported).toMatch(/Export guest \d+p \d{2}h\d{2} 0901234567 \(/)
    // Vai không có quyền xem số gốc thì text không có SĐT.
    api.setSession(DEMO_USERS.find((u) => u.role === "CUSTOMER_CARE")!)
    expect(await api.exportDailyBookingText(bd)).not.toContain("0901234567")
  })

  it("10/12/2026: bốn ô khách đặt tự đếm, ba số bàn tự đếm và text lấy số từ cửa sổ Đếm khách", async () => {
    const before = await api.getReceptionGuestCount(bd)
    const live = (await api.listReservations({ businessDate: bd })).filter(
      (r) => r.status === "BOOKED" || r.status === "CHECKED_IN",
    )
    expect(before.bookedTables).toBe(live.length)
    expect(before.bookedGuests).toBe(live.reduce((sum, r) => sum + r.partySize, 0))
    const catalog = await api.getCatalog()
    const floor = await api.getFloorState(clock.now(), bd)
    const free = catalog.tables.find(
      (table) =>
        table.kind === "TABLE" &&
        catalog.zones.find((zone) => zone.id === table.zoneId)?.isBookable &&
        !table.isSpare &&
        floor.tables.find((row) => row.tableId === table.id)?.state === "free",
    )!
    await api.seatWalkIn({ tableIds: [free.id], guestCount: 2 })
    const afterWalkIn = await api.getReceptionGuestCount(bd)
    expect(afterWalkIn.live.walkInTables).toBe(before.live.walkInTables + 1)
    expect(afterWalkIn.live.inUseTables).toBe(before.live.inUseTables + 1)

    const saved = await api.updateReceptionGuestCount({
      businessDate: bd,
      version: afterWalkIn.version,
      arrivedBefore: 1,
      arrivedAfter: 2,
      arrivedTotal: 3,
    })
    // Walk-in không phải booking: bốn số khách đặt giữ nguyên.
    expect(saved).toMatchObject({
      bookedTables: before.bookedTables,
      bookedGuests: before.bookedGuests,
      returningGuests: before.returningGuests,
      newGuests: before.newGuests,
    })
    // 17/12/2026: Tổng bàn/Tổng khách gộp booking Đã đặt / Đã tới và mọi Walk-in trong ca (bỏ nhập sai).
    const visits = await api.listVisits(bd)
    const walkInGuests = visits
      .filter((v) => v.businessDate === bd && !v.reservationId && v.endReason !== "ENTRY_ERROR")
      .reduce((sum, v) => sum + v.guestCount, 0)
    const shiftTables = saved.bookedTables + afterWalkIn.live.walkInTables
    const shiftGuests = saved.bookedGuests + walkInGuests
    const text = await api.exportDailyBookingText(bd)
    expect(text).toContain(
      [
        "Khách vào trước 21:30: 1",
        "Khách vào sau 21:30: 2",
        `Tổng bàn/ Tổng khách: ${shiftTables}/${shiftGuests}`,
        `Tổng bàn Walk-in: ${afterWalkIn.live.walkInTables}`,
        `Tổng bàn Đã đặt: ${afterWalkIn.live.bookedTables}`,
        `Tổng bàn Đang sử dụng: ${afterWalkIn.live.inUseTables}`,
        `Bàn khách từng đặt bàn O: ${saved.returningGuests}`,
        `Bàn khách chưa từng đặt bàn N: ${saved.newGuests}`,
        "Tổng khách đã đến: 3",
      ].join("\n"),
    )
  })

  it("21/12/2026: tắt tự đếm thì Bàn Out / Bàn Huỷ là số Lễ tân điền, bật lại thì về số tự đếm", async () => {
    const receptionist = DEMO_USERS.find((u) => u.role === "RECEPTIONIST")!
    const auto = (await api.getReceptionGuestCount(bd)).exits!
    expect(auto.auto).toBe(true)

    // Lễ tân tự gạt được công tắc, không cần Chủ quán.
    api.setSession(receptionist)
    const off = await api.updateAutoCounts({ outTables: false, cancelledTables: false })
    expect(off.autoCounts).toMatchObject({ outTables: false, cancelledTables: false, newGuests: true })
    let count = await api.getReceptionGuestCount(bd)
    expect(count.exits).toEqual({ auto: false, outTables: 0, cancelledTables: 0 })
    const arrived = { businessDate: bd, arrivedBefore: 1, arrivedAfter: 0, arrivedTotal: 1 }
    count = await api.updateReceptionGuestCount({
      ...arrived,
      version: count.version,
      // Tổng khách đặt đang tự đếm: số gửi kèm bị bỏ qua.
      manual: { outTables: 7, cancelledTables: 3, bookedGuests: 999 },
    })
    expect(count.bookedGuests).not.toBe(999)
    expect(count.exits).toEqual({ auto: false, outTables: 7, cancelledTables: 3 })
    // Nút + − ngoài sơ đồ không gửi hai số này: phải còn nguyên.
    count = await api.updateReceptionGuestCount({ ...arrived, version: count.version })
    expect(count.exits).toEqual({ auto: false, outTables: 7, cancelledTables: 3 })
    expect(await api.exportDailyBookingText(bd)).toContain("Bàn Out: 7\n\nBàn Huỷ: 3")

    await api.updateAutoCounts({ outTables: true, cancelledTables: true })
    expect((await api.getReceptionGuestCount(bd)).exits).toEqual(auto)
  })

  it("21/12/2026: tra cứu khách bằng tên và số điện thoại cùng lúc phải khớp cả hai", async () => {
    api.setSession(DEMO_USERS.find((u) => u.role === "RECEPTIONIST")!)
    const target = (await api.lookupCustomers("an")).items.find((c) => c.phoneNumber)!
    const full = `0${target.phoneNumber!.slice(3)}`
    const both = await api.lookupCustomers(target.name, 1, null, full)
    expect(both.items.map((c) => c.id)).toEqual([target.id])
    expect((await api.lookupCustomers("", 1, null, full.slice(-3))).items.map((c) => c.id)).toContain(target.id)
    expect((await api.lookupCustomers("khong co ai ten nay", 1, null, full)).items).toEqual([])
    await expect(api.lookupCustomers(target.name, 1, null, "0901")).rejects.toMatchObject({ status: 422 })
  })

  it("17/12/2026: Bàn Huỷ +1 mỗi lần Hủy booking, Bàn Out +1 mỗi lần Nhả bàn", async () => {
    const numberAfter = (text: string, label: string) => Number(new RegExp(`${label}: (\\d+)`).exec(text)?.[1])
    const before = await api.exportDailyBookingText(bd)
    const booked = (await api.listReservations({ businessDate: bd })).find((r) => r.status === "BOOKED")!
    await api.cancelReservation(booked.id, booked.version, "CUSTOMER_REQUEST")
    const floor = await api.getFloorState(clock.now(), bd)
    const seated = floor.tables.find((row) => row.claim?.kind === "visit" && row.claim.visitId)!.claim!
    await api.endVisit(seated.visitId!, seated.version)
    const after = await api.exportDailyBookingText(bd)
    expect(numberAfter(after, "Bàn Huỷ")).toBe(numberAfter(before, "Bàn Huỷ") + 1)
    expect(numberAfter(after, "Bàn Out")).toBe(numberAfter(before, "Bàn Out") + 1)
  })

  it("a Hưng 08/12/2026: bàn A7 đã bỏ khỏi sơ đồ và text", async () => {
    const catalog = await api.getCatalog()
    expect(catalog.tables.some((table) => table.code === "A7")).toBe(false)
    expect(await api.exportDailyBookingText(bd)).not.toContain("A7")
  })

  it("assigns waitlist groups to a reservation hold without seating the party", async () => {
    const cat = await api.getCatalog()
    const ids = ["B5", "B7"].map((code) => cat.tables.find((table) => table.code === code)!.id)
    const created = await api.addWaitlist({
      kind: "WALK_IN",
      contactName: "Waiting group",
      phone: "0901234567",
      partySize: 4,
      channel: "IN_PERSON",
      preferenceMode: "ANY",
      preferences: [],
    })
    const entry = (await api.listWaitlist(bd)).find((row) => row.id === created.entryId)!
    expect(entry.phoneLast3).toBe("567")
    const assigned = await api.seatWaitlist({ entryId: entry.id, version: entry.version, guestCount: 4, tableIds: ids })
    expect(assigned.reservationId).toBeGreaterThan(0)
    expect(assigned.groupId).toBeGreaterThan(0)
    const reservation = (await api.listReservations({ businessDate: bd })).find(
      (row) => row.id === assigned.reservationId,
    )!
    expect(reservation).toMatchObject({ status: "BOOKED", tableIds: ids, visitId: null })
    expect((await api.listWaitlist(bd)).find((row) => row.id === entry.id)).toMatchObject({
      status: "HOLD_ACTIVE",
      reservationId: reservation.id,
    })
    const floor = await api.getFloorState(clock.now(), bd)
    expect(floor.groups.find((group) => group.id === assigned.groupId)?.tableIds.sort()).toEqual(ids.sort())
    await expect(
      api.seatWaitlist({ entryId: entry.id, version: entry.version, guestCount: 4, tableIds: ids }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" })
    await api.checkIn({ reservationId: reservation.id, version: reservation.version, guestCount: 4 })
    expect((await api.listWaitlist(bd)).find((row) => row.id === entry.id)?.status).toBe("SEATED")
    const seated = await api.getFloorState(clock.now(), bd)
    expect(seated.groups.find((group) => group.id === assigned.groupId)?.tableIds.sort()).toEqual(ids.sort())
  })

  it("rolls back a direct booking and its customer when table assignment conflicts", async () => {
    const table = (await api.getCatalog()).tables.find((row) => row.code === "B3")!
    const before = await api.listReservations({ businessDate: bd })
    const allocations = await api.listAllocations(bd)
    const operations = await api.listOperations(100)
    await expect(
      api.createReservation({
        contactName: "Atomic conflict guest",
        phone: "0901112233",
        partySize: 2,
        expectedAt: atBusinessTime(bd, "23:00"),
        sourceCode: "HOTLINE",
        tableIds: [table.id],
      }),
    ).rejects.toMatchObject({ code: "TABLE_CONFLICT" })
    expect(await api.listReservations({ businessDate: bd })).toEqual(before)
    expect(await api.listAllocations(bd)).toEqual(allocations)
    expect(await api.listOperations(100)).toEqual(operations)
    expect(await api.searchCustomers("Atomic conflict guest")).toEqual([])
  })

  it("moves a visit to a complete destination set with version checks and stable group identity", async () => {
    const catalog = await api.getCatalog()
    const floor = await api.getFloorState(clock.now())
    const free = catalog.tables
      .filter(
        (table) =>
          table.kind === "TABLE" &&
          catalog.zones.find((zone) => zone.id === table.zoneId)?.isBookable &&
          !table.isSpare &&
          floor.tables.find((row) => row.tableId === table.id)?.state === "free",
      )
      .slice(0, 2)
    expect(free).toHaveLength(2)
    const seated = await api.seatWalkIn({ tableIds: [free[0].id], guestCount: 2 })
    const before = (await api.listVisits(bd)).find((row) => row.id === seated.visitId)!
    const targetIds = free.map((table) => table.id)
    await expect(
      api.moveClaim({ claim: { visitId: before.id, version: before.version - 1 }, tableIds: targetIds }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" })
    await api.moveClaim({ claim: { visitId: before.id, version: before.version }, tableIds: targetIds })
    const moved = await api.getFloorState(clock.now())
    const claim = moved.tables.find((row) => row.tableId === targetIds[0])!.claim!
    expect(claim).toMatchObject({ visitId: before.id, tableIds: targetIds, version: before.version + 1 })
    expect(moved.groups.find((row) => row.id === claim.groupId)?.tableIds).toEqual(targetIds)
    await api.moveClaim({ claim: { visitId: before.id, version: claim.version }, tableIds: [targetIds[0]] })
    const single = await api.getFloorState(clock.now())
    expect(single.groups.some((row) => row.id === claim.groupId)).toBe(false)
    expect(single.tables.find((row) => row.tableId === targetIds[0])?.claim).toMatchObject({
      visitId: before.id,
      groupId: null,
    })
    expect(single.tables.find((row) => row.tableId === targetIds[1])?.claim).toBeNull()
  })

  it("assigns an advance waitlist entry without creating a duplicate reservation", async () => {
    const created = await api.createReservation({
      contactName: "Advance group",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
    })
    const before = await api.listReservations({ businessDate: bd })
    const queued = await api.addWaitlist({
      kind: "ADVANCE_RESERVATION",
      reservationId: created.reservationId,
      channel: "IN_PERSON",
      preferenceMode: "ANY",
      preferences: [],
    })
    const entry = (await api.listWaitlist(bd)).find((row) => row.id === queued.entryId)!
    const table = (await api.getCatalog()).tables.find((row) => row.code === "B5")!
    const assigned = await api.seatWaitlist({
      entryId: entry.id,
      version: entry.version,
      guestCount: 2,
      tableIds: [table.id],
    })
    expect(assigned).toMatchObject({ reservationId: created.reservationId, groupId: null })
    const after = await api.listReservations({ businessDate: bd })
    expect(after).toHaveLength(before.length)
    expect(after.find((row) => row.id === created.reservationId)?.tableIds).toEqual([table.id])
  })

  it.each(["WALK_IN", "ADVANCE_RESERVATION"] as const)(
    "converts an accepted %s offer into a reservation hold before normal check-in",
    async (kind) => {
      const catalog = await api.getCatalog()
      const ids = ["B5", "B7"].map((code) => catalog.tables.find((table) => table.code === code)!.id)
      const linked =
        kind === "ADVANCE_RESERVATION"
          ? await api.createReservation({
              contactName: "Accepted advance",
              partySize: 4,
              expectedAt: atBusinessTime(bd, "23:00"),
              sourceCode: "HOTLINE",
            })
          : null
      const queued = await api.addWaitlist({
        kind,
        reservationId: linked?.reservationId,
        contactName: "Accepted party",
        partySize: 4,
        channel: "IN_PERSON",
        preferenceMode: "ANY",
        preferences: [],
      })
      const entry = async () => (await api.listWaitlist(bd)).find((row) => row.id === queued.entryId)!
      await api.claimWaitlist(queued.entryId, (await entry()).version)
      await api.recordContact({
        entryId: queued.entryId,
        version: (await entry()).version,
        channel: "IN_PERSON",
        outcome: "ACCEPTED",
        offeredTableIds: ids,
      })
      const accepted = await entry()
      expect(accepted.status).toBe("HOLD_ACTIVE")
      const offerFloor = await api.getFloorState(clock.now(), bd)
      const offerGroup = offerFloor.groups.find((group) => group.tableIds.includes(ids[0]))!
      const reservationsBefore = await api.listReservations({ businessDate: bd })
      const visitsBefore = await api.listVisits(bd)
      await expect(
        api.seatWaitlist({ entryId: accepted.id, version: accepted.version - 1, guestCount: 4 }),
      ).rejects.toMatchObject({ code: "VERSION_CONFLICT" })
      const assigned = await api.seatWaitlist({
        entryId: accepted.id,
        version: accepted.version,
        guestCount: 4,
        tableIds: linked ? ids : undefined,
      })
      expect(assigned.groupId).toBe(offerGroup.id)
      if (linked) expect(assigned.reservationId).toBe(linked.reservationId)
      const reservations = await api.listReservations({ businessDate: bd })
      expect(reservations).toHaveLength(reservationsBefore.length + (linked ? 0 : 1))
      const reservation = reservations.find((row) => row.id === assigned.reservationId)!
      expect(reservation).toMatchObject({ status: "BOOKED", tableIds: ids, visitId: null })
      expect(await api.listVisits(bd)).toEqual(visitsBefore)
      expect(await entry()).toMatchObject({
        status: "HOLD_ACTIVE",
        reservationId: reservation.id,
        claimedBy: null,
        claimExpiresAt: null,
      })
      const allocations = (await api.listAllocations(bd)).filter((row) => ids.includes(row.tableId) && !row.releasedAt)
      expect(allocations).toHaveLength(ids.length)
      expect(
        allocations.every(
          (row) => row.kind === "HOLD" && row.holdKind === "RESERVATION" && row.reservationId === reservation.id,
        ),
      ).toBe(true)
      await api.checkIn({ reservationId: reservation.id, version: reservation.version, guestCount: 4 })
      expect((await entry()).status).toBe("SEATED")
      const floor = await api.getFloorState(clock.now(), bd)
      expect(floor.groups.find((group) => group.id === assigned.groupId)?.tableIds).toEqual(ids)
      expect(floor.tables.filter((row) => ids.includes(row.tableId)).every((row) => row.state === "seated")).toBe(true)
      expect(
        (await api.listAllocations(bd)).filter((row) => ids.includes(row.tableId) && !row.releasedAt),
      ).toHaveLength(ids.length)
    },
  )

  it("retains an accepted offer on conflict and releases replaced tables without leaking allocations", async () => {
    const catalog = await api.getCatalog()
    const id = (code: string) => catalog.tables.find((table) => table.code === code)!.id
    const ids = [id("B5"), id("B7")]
    const queued = await api.addWaitlist({
      kind: "WALK_IN",
      contactName: "Replacement party",
      partySize: 2,
      channel: "IN_PERSON",
      preferenceMode: "ANY",
      preferences: [],
    })
    const entry = async () => (await api.listWaitlist(bd)).find((row) => row.id === queued.entryId)!
    await api.claimWaitlist(queued.entryId, (await entry()).version)
    await api.recordContact({
      entryId: queued.entryId,
      version: (await entry()).version,
      channel: "IN_PERSON",
      outcome: "ACCEPTED",
      offeredTableIds: ids,
    })
    const accepted = await entry()
    const before = await api.listAllocations(bd)
    const reservationsBefore = await api.listReservations({ businessDate: bd })
    await expect(
      api.seatWaitlist({
        entryId: accepted.id,
        version: accepted.version,
        guestCount: 2,
        tableIds: [ids[0], id("B3")],
      }),
    ).rejects.toMatchObject({ code: "TABLE_CONFLICT" })
    expect(await api.listAllocations(bd)).toEqual(before)
    expect(await api.listReservations({ businessDate: bd })).toEqual(reservationsBefore)
    expect(await entry()).toEqual(accepted)
    const assigned = await api.seatWaitlist({
      entryId: accepted.id,
      version: accepted.version,
      guestCount: 2,
      tableIds: [ids[0]],
    })
    expect(assigned.groupId).toBeNull()
    const floor = await api.getFloorState(clock.now(), bd)
    expect(floor.tables.find((row) => row.tableId === ids[0])).toMatchObject({
      state: "upcoming",
      claim: { reservationId: assigned.reservationId },
    })
    expect(floor.tables.find((row) => row.tableId === ids[1])).toMatchObject({ state: "free", claim: null })
    expect(floor.groups.some((row) => row.tableIds.some((tableId) => ids.includes(tableId)))).toBe(false)
    const active = (await api.listAllocations(bd)).filter((row) => ids.includes(row.tableId) && !row.releasedAt)
    expect(active).toHaveLength(1)
    expect(active[0]).toMatchObject({ tableId: ids[0], holdKind: "RESERVATION", reservationId: assigned.reservationId })
  })

  it("rejects reception-window changes while allowing legacy times to remain unchanged", async () => {
    await expect(
      api.createReservation({
        contactName: "Outside window",
        partySize: 2,
        expectedAt: atBusinessTime(bd, "01:30"),
        sourceCode: "HOTLINE",
      }),
    ).rejects.toMatchObject({ code: "EXPECTED_AT_OUTSIDE_BOOKING_WINDOW" })
    const created = await api.createReservation({
      contactName: "Allowed",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "00:30"),
      sourceCode: "HOTLINE",
    })
    const row = (await api.listReservations({ businessDate: bd })).find((r) => r.id === created.reservationId)!
    await expect(
      api.updateReservation({ id: row.id, version: row.version, expectedAt: atBusinessTime(bd, "01:30") }),
    ).rejects.toMatchObject({ code: "EXPECTED_AT_OUTSIDE_BOOKING_WINDOW" })
    expect((await api.listReservations({ businessDate: bd })).find((r) => r.id === row.id)?.expectedAt).toEqual(
      row.expectedAt,
    )
  })

  it("derives every live state from the seed", async () => {
    const floor = await api.getFloorState(clock.now())
    const cat = await api.getCatalog()
    const stateOf = (code: string) =>
      floor.tables.find((t) => t.tableId === cat.tables.find((x) => x.code === code)!.id)!.state
    expect(stateOf("A3")).toBe("seated")
    expect(stateOf("B3")).toBe("late")
    expect(stateOf("A6")).toBe("noshow")
    expect(stateOf("A5")).toBe("upcoming")
    expect(stateOf("A4")).toBe("hold")
    expect(stateOf("A1")).toBe("hold_overdue")
    expect(stateOf("A10")).toBe("spare")
    expect(stateOf("BAR21")).toBe("oos")
    expect(stateOf("B5")).toBe("free")
    // Distinct symbols for concurrent groups
    const symbols = floor.groups.map((g) => g.symbolNo)
    expect(new Set(symbols).size).toBe(symbols.length)
  })

  it("does not mix an allocation into the next business date and keeps history queryable", async () => {
    const catalog = await api.getCatalog()
    const tableId = catalog.tables.find((table) => table.code === "B5")!.id
    const otherId = catalog.tables.find((table) => table.code === "B7")!.id
    await api.seatWalkIn({ tableIds: [tableId, otherId], guestCount: 2 })
    const current = await api.getFloorState(clock.now(), bd)
    const group = current.groups.find((row) => row.tableIds.includes(tableId))!
    const nextBusinessDate = addDays(bd, 1)
    const next = await api.getFloorState(atBusinessTime(nextBusinessDate, "19:00"), nextBusinessDate)
    const history = await api.getFloorState(clock.now(), bd)
    expect(current.tables.find((table) => table.tableId === tableId)?.state).toBe("seated")
    expect(next.tables.find((table) => table.tableId === tableId)?.state).toBe("free")
    expect(next.tables.find((table) => table.tableId === otherId)).toMatchObject({
      state: "free",
      staleFromPreviousDay: false,
      claim: null,
    })
    expect(next.groups.some((row) => row.id === group.id)).toBe(false)
    expect(history.tables.find((table) => table.tableId === tableId)?.state).toBe("seated")
  })

  it("auto-closes grouped visits at the cutoff while preserving history and selected-date isolation", async () => {
    const catalog = await api.getCatalog()
    const ids = ["B5", "B7"].map((code) => catalog.tables.find((table) => table.code === code)!.id)
    const seated = await api.seatWalkIn({ tableIds: ids, guestCount: 4 })
    const original = await api.getFloorState(clock.now(), bd)
    const group = original.groups.find((row) => row.tableIds.includes(ids[0]))!
    const visit = (await api.listVisits(bd)).find((row) => row.id === seated.visitId)!
    const cutoff = atBusinessTime(bd, "05:00")
    const observed = vi.spyOn(clock, "now").mockReturnValue(new Date(cutoff.getTime() - 1))
    try {
      clock.advance(0)
      expect((await api.getFloorState(clock.now(), bd)).groups.find((row) => row.id === group.id)).toEqual(group)
      expect((await api.listVisits(bd)).find((row) => row.id === visit.id)?.endedAt).toBeNull()
      observed.mockReturnValue(cutoff)
      clock.advance(0)
      const nextDate = addDays(bd, 1)
      const floor = await api.getFloorState(clock.now(), nextDate)
      expect(floor.tables.filter((row) => ids.includes(row.tableId))).toEqual(
        expect.arrayContaining(
          ids.map((tableId) => ({
            tableId,
            state: "free",
            staleFromPreviousDay: false,
            claim: null,
            // Feedback 04/12/2026: bàn trống thì không có phiên nào.
            sessions: [],
            claimOwner: null,
            seatedTurnCount: 0,
          })),
        ),
      )
      expect(floor.groups.some((row) => row.id === group.id)).toBe(false)
      const closed = (await api.listVisits(bd)).find((row) => row.id === visit.id)!
      expect(closed).toMatchObject({ endedAt: cutoff, endReason: "BUSINESS_DAY_END", version: visit.version + 1 })
      api.setSession(owner)
      const history = await api.getFloorState(clock.now(), bd)
      expect(history.tables.find((row) => row.tableId === Math.min(...ids))?.seatedTurnCount).toBe(0)
      expect(
        (await api.getTableTurnSummary({ from: bd, to: bd })).byScope.some((row) => row.tableId === Math.min(...ids)),
      ).toBe(false)
      expect(
        (await api.getTableTurns({ from: bd, to: bd, includeUncounted: true, pageSize: 200 })).turns.find(
          (row) => row.visitId === visit.id,
        ),
      ).toMatchObject({ status: "CLOSED", counted: false, endReason: "BUSINESS_DAY_END" })
      expect((await api.listVisits(nextDate)).some((row) => row.id === visit.id)).toBe(false)
      expect(
        (await api.listReservations({ businessDate: nextDate })).every((row) => row.businessDate === nextDate),
      ).toBe(true)
      expect((await api.listWaitlist(nextDate)).every((row) => row.businessDate === nextDate)).toBe(true)
      const allocations = (await api.listAllocations(bd)).filter((row) => row.visitId === visit.id)
      expect(allocations).toHaveLength(2)
      expect(
        allocations.every(
          (row) => row.releasedAt?.getTime() === cutoff.getTime() && row.releaseReason === "BUSINESS_DAY_END",
        ),
      ).toBe(true)
      const operations = (await api.listOperations(100)).filter(
        (row) => row.action === "VISIT_AUTO_CLOSED_BUSINESS_DAY",
      )
      expect(operations.find((row) => row.entityId === visit.id)).toMatchObject({
        actorKind: "SYSTEM",
        actorName: "H\u1ec7 th\u1ed1ng",
        isUndoable: false,
      })
      clock.advance(0)
      expect((await api.listOperations(100)).filter((row) => row.action === "VISIT_AUTO_CLOSED_BUSINESS_DAY")).toEqual(
        operations,
      )
      await expect(api.endVisit(visit.id, visit.version)).rejects.toMatchObject({ code: "VERSION_CONFLICT" })
      await expect(api.undo(operations.find((row) => row.entityId === visit.id)!.id)).rejects.toMatchObject({
        code: "NOT_UNDOABLE",
      })
    } finally {
      observed.mockRestore()
    }
  })

  it("retains carry-over claims and groups when the business-day worker is disabled", async () => {
    const disabled = new MockGamApi({ businessDayWorkerEnabled: false })
    const catalog = await disabled.getCatalog()
    const ids = ["B5", "B7"].map((code) => catalog.tables.find((table) => table.code === code)!.id)
    const seated = await disabled.seatWalkIn({ tableIds: ids, guestCount: 2 })
    const original = await disabled.getFloorState(clock.now(), bd)
    const group = original.groups.find((row) => row.tableIds.includes(ids[0]))!
    const next = addDays(bd, 1)
    const preview = await disabled.getFloorState(atBusinessTime(next, "19:00"), next)
    expect(preview.tables.filter((row) => ids.includes(row.tableId)).every((row) => row.claim === null)).toBe(true)
    clock.advance(24 * 60)
    const floor = await disabled.getFloorState(clock.now(), next)
    for (const id of ids) {
      expect(floor.tables.find((row) => row.tableId === id)).toMatchObject({
        state: "seated",
        staleFromPreviousDay: true,
        claim: { visitId: seated.visitId, groupId: group.id, tableIds: ids },
      })
    }
    expect(floor.groups.find((row) => row.id === group.id)).toEqual({ ...group, seatedTurnCount: 0 })
    expect((await disabled.listVisits(bd)).find((row) => row.id === seated.visitId)?.endedAt).toBeNull()
    const claim = floor.tables.find((row) => row.tableId === ids[0])!.claim!
    await disabled.endVisit(seated.visitId, claim.version!)
    const closed = await disabled.getFloorState(clock.now(), next)
    expect(closed.tables.filter((row) => ids.includes(row.tableId)).every((row) => row.claim === null)).toBe(true)
    expect(closed.groups.some((row) => row.id === group.id)).toBe(false)
  })

  it("preserves checked-in reservations and seated waitlist history on automatic close", async () => {
    const table = (await api.getCatalog()).tables.find((row) => row.code === "B5")!
    const queued = await api.addWaitlist({
      kind: "WALK_IN",
      contactName: "Closing history",
      partySize: 2,
      channel: "IN_PERSON",
      preferenceMode: "ANY",
      preferences: [],
    })
    const entry = (await api.listWaitlist(bd)).find((row) => row.id === queued.entryId)!
    const held = await api.seatWaitlist({
      entryId: entry.id,
      version: entry.version,
      guestCount: 2,
      tableIds: [table.id],
    })
    const reservation = (await api.listReservations({ businessDate: bd })).find((row) => row.id === held.reservationId)!
    await api.checkIn({ reservationId: reservation.id, version: reservation.version, guestCount: 2 })
    const before = (await api.listReservations({ businessDate: bd })).find((row) => row.id === reservation.id)!
    const seated = (await api.listWaitlist(bd)).find((row) => row.id === entry.id)!
    expect(before.status).toBe("CHECKED_IN")
    expect(seated.status).toBe("SEATED")
    clock.advance(24 * 60)
    expect((await api.listReservations({ businessDate: bd })).find((row) => row.id === before.id)).toMatchObject({
      id: before.id,
      version: before.version,
      status: "CHECKED_IN",
      checkedInAt: before.checkedInAt,
      visitId: before.visitId,
      tableIds: [],
    })
    expect((await api.listWaitlist(bd)).find((row) => row.id === entry.id)).toEqual(seated)
    expect((await api.listVisits(bd)).find((row) => row.id === before.visitId)?.endReason).toBe("BUSINESS_DAY_END")
    expect((await api.getFloorState(clock.now())).tables.find((row) => row.tableId === table.id)?.claim).toBeNull()
  })

  it("never auto-cancels after the 30' warning", async () => {
    clock.advance(120)
    const list = await api.listReservations({ businessDate: bd })
    const stillBooked = list.filter((r) => r.status === "BOOKED" && r.warning === "noshow")
    expect(stillBooked.length).toBeGreaterThan(0)
    expect(list.some((r) => r.status === "NO_SHOW")).toBe(false)
    clock.resetToScenario()
  })

  it("availability for tomorrow ignores tonight's occupancy", async () => {
    const cat = await api.getCatalog()
    const a3 = cat.tables.find((t) => t.code === "A3")!.id
    const b3 = cat.tables.find((t) => t.code === "B3")!.id
    const tonight = await api.getAvailability(atBusinessTime(bd, "23:00"), 2)
    expect(tonight.tables.find((t) => t.tableId === a3)!.status).toBe("occupied_unknown_end")
    const tomorrow = await api.getAvailability(atBusinessTime(addDays(bd, 1), "19:00"), 2)
    expect(tomorrow.tables.find((t) => t.tableId === a3)!.status).toBe("available")
    expect(tomorrow.tables.find((t) => t.tableId === b3)!.status).toBe("reserved")
  })

  it("requires a name or phone for advance bookings", async () => {
    await expectApiError(
      api.createReservation({ partySize: 2, expectedAt: atBusinessTime(bd, "23:30"), sourceCode: "HOTLINE" }),
      "VALIDATION_FAILED",
    )
  })

  it("rejects phone numbers inside notes", async () => {
    await expectApiError(
      api.createReservation({
        contactName: "Khách test",
        partySize: 2,
        expectedAt: atBusinessTime(bd, "23:30"),
        sourceCode: "HOTLINE",
        note: "gọi 0901234567",
      }),
      "VALIDATION_FAILED",
    )
  })

  it("keeps the raw phone out of lists; reveal is explicit (Lễ tân được mở số từ 13/12/2026)", async () => {
    const res = await api.createReservation({
      contactName: "Khách test",
      phone: "0901234567",
      partySize: 2,
      expectedAt: atBusinessTime(bd, "23:30"),
      sourceCode: "HOTLINE",
    })
    const list = await api.listReservations({ businessDate: bd })
    const created = list.find((r) => r.id === res.reservationId)!
    expect(JSON.stringify(created)).not.toContain("901234567")
    expect(created.phoneLast3).toBe("567")
    const customers = await api.searchCustomers("567")
    expect(JSON.stringify(customers)).not.toContain("0901234567")
    expect((await api.revealPhone(customers[0].id, "CALLBACK", {})).phoneE164).toBe("+84901234567")
    api.setSession(owner)
    const reveal = await api.revealPhone(customers[0].id, "CALLBACK", {})
    expect(reveal.phoneE164).toBe("+84901234567")
  })

  /**
   * Chốt 05/12/2026 (a Hưng): "Tự đẩy walk-in sang 1 phiên còn trống khác. Chỉ khi cả 3 phiên
   * đã có khách đặt thì mới báo bận với khách." Trước đó bàn B4 giữ cho booking muộn là chặn
   * luôn walk-in; giờ khách vẫn được ngồi, ở một phiên khác của cùng bàn.
   */
  it("seats a walk-in into a free session on a table held for a later booking", async () => {
    const cat = await api.getCatalog()
    const b4 = cat.tables.find((t) => t.code === "B4")!.id
    const seated = await api.seatWalkIn({ tableIds: [b4], guestCount: 2 })
    expect(seated.visitId).toBeGreaterThan(0)
    const table = (await api.getFloorState(clock.now(), bd)).tables.find((t) => t.tableId === b4)!
    const visit = table.sessions?.find((session) => session.kind === "visit")
    expect(visit?.sessionNo).toBeGreaterThan(1)
  })

  it("needs owner override for spare tables", async () => {
    const cat = await api.getCatalog()
    const a10 = cat.tables.find((t) => t.code === "A10")!.id
    await expectApiError(api.seatWalkIn({ tableIds: [a10], guestCount: 2 }), "PERMISSION_DENIED")
    api.setSession(owner)
    await expectApiError(api.seatWalkIn({ tableIds: [a10], guestCount: 2 }), "OVERRIDE_REQUIRED")
    const ok = await api.seatWalkIn({ tableIds: [a10], guestCount: 2, overrideReason: "Cuối tuần đông" })
    expect(ok.visitId).toBeGreaterThan(0)
  })

  it("check-in converts the hold into usage and keeps history", async () => {
    const list = await api.listReservations({ businessDate: bd })
    const r = list.find((x) => x.status === "BOOKED" && x.tableIds.length === 1 && x.warning === null)!
    await api.checkIn({ reservationId: r.id, version: r.version, guestCount: r.partySize })
    const after = (await api.listReservations({ businessDate: bd })).find((x) => x.id === r.id)!
    expect(after.status).toBe("CHECKED_IN")
    const floor = await api.getFloorState(clock.now())
    expect(floor.tables.find((t) => t.tableId === r.tableIds[0])!.state).toBe("seated")
  })

  it("combine assigns the smallest free symbol and split releases detached tables", async () => {
    const cat = await api.getCatalog()
    const id = (code: string) => cat.tables.find((t) => t.code === code)!.id
    const walk = await api.seatWalkIn({ tableIds: [id("B5")], guestCount: 4 })
    await api.combineTables({ claim: { visitId: walk.visitId }, addTableIds: [id("B7")] })
    let floor = await api.getFloorState(clock.now())
    const group = floor.groups.find((g) => g.tableIds.includes(id("B5")))!
    expect(group.tableIds.sort()).toEqual([id("B5"), id("B7")].sort())
    expect(floor.groups.filter((g) => g.symbolNo === group.symbolNo)).toHaveLength(1)
    await api.splitGroup({ groupId: group.id, keepTableIds: [id("B5")] })
    floor = await api.getFloorState(clock.now())
    expect(floor.tables.find((t) => t.tableId === id("B7"))!.state).toBe("free")
    expect(floor.tables.find((t) => t.tableId === id("B5"))!.state).toBe("seated")
  })

  it("13/12/2026: khách đang ngồi ghép thêm trọn một cụm trống (như G07 ghép G01)", async () => {
    const cat = await api.getCatalog()
    const id = (code: string) => cat.tables.find((t) => t.code === code)!.id
    const walk = await api.seatWalkIn({ tableIds: [id("B5")], guestCount: 2 })
    // Hai bàn trống dựng thành một cụm mặt bằng riêng.
    await api.createTableGroup({ tableIds: [id("C1"), id("C2")] })
    await api.combineTables({ claim: { visitId: walk.visitId }, addTableIds: [id("C1"), id("C2")] })
    const floor = await api.getFloorState(clock.now())
    for (const code of ["B5", "C1", "C2"]) {
      expect(floor.tables.find((t) => t.tableId === id(code))!.claim?.visitId).toBe(walk.visitId)
    }
  })

  it("split still requires a released table but leaves capacity to staff", async () => {
    const cat = await api.getCatalog()
    const id = (code: string) => cat.tables.find((t) => t.code === code)!.id
    const seats = (code: string) => cat.tables.find((t) => t.code === code)!.capacity
    const party = seats("B5") + seats("B7")
    // Seat the full party across both tables, so the group already fits exactly.
    await api.seatWalkIn({ tableIds: [id("B5"), id("B7")], guestCount: party })
    const floor = await api.getFloorState(clock.now())
    const group = floor.groups.find((g) => g.tableIds.includes(id("B5")))!

    // SPL-02: keeping every table releases nothing.
    await expectApiError(api.splitGroup({ groupId: group.id, keepTableIds: [id("B5"), id("B7")] }), "VALIDATION_FAILED")
    expect((await api.getFloorState(clock.now())).groups.find((g) => g.id === group.id)?.tableIds.sort()).toEqual(
      [id("B5"), id("B7")].sort(),
    )
    await api.splitGroup({ groupId: group.id, keepTableIds: [id("B5")] })
    const after = await api.getFloorState(clock.now())
    expect(after.tables.find((t) => t.tableId === id("B5"))?.claim?.partySize).toBe(party)
    expect(after.tables.find((t) => t.tableId === id("B7"))?.claim).toBeNull()
  })

  it("undo is blocked when another device changed the data", async () => {
    const cat = await api.getCatalog()
    const b5 = cat.tables.find((t) => t.code === "B5")!.id
    const walk = await api.seatWalkIn({ tableIds: [b5], guestCount: 2 })
    const msg = await api.simulateRemoteActivity()
    expect(msg).toContain("iPad cửa")
    await expectApiError(api.undo(walk.operationId!), "UNDO_CONFLICT_MODIFIED")
  })

  it("undo and redo round-trip", async () => {
    const cat = await api.getCatalog()
    const b5 = cat.tables.find((t) => t.code === "B5")!.id
    const walk = await api.seatWalkIn({ tableIds: [b5], guestCount: 2 })
    const undo = await api.undo(walk.operationId!)
    let floor = await api.getFloorState(clock.now())
    expect(floor.tables.find((t) => t.tableId === b5)!.state).toBe("free")
    await api.redo(undo.operationId!)
    floor = await api.getFloorState(clock.now())
    expect(floor.tables.find((t) => t.tableId === b5)!.state).toBe("seated")
  })

  it("undo and redo walk through several operations on the same party", async () => {
    const cat = await api.getCatalog()
    const free = (await api.getFloorState(clock.now())).tables.filter((t) => t.state === "free").map((t) => t.tableId)
    const [first, second, third] = cat.tables.filter((t) => t.kind === "TABLE" && free.includes(t.id)).map((t) => t.id)
    const tables = async () => (await api.getFloorState(clock.now())).tables
    const tableOf = async (visitId: number) => (await tables()).find((t) => t.claim?.visitId === visitId)?.tableId
    const walk = await api.seatWalkIn({ tableIds: [first], guestCount: 2 })
    const visitId = (await tables()).find((t) => t.tableId === first)!.claim!.visitId!
    const move = async (tableId: number) => {
      const version = (await tables()).find((t) => t.claim?.visitId === visitId)!.claim!.version
      return api.moveClaim({ claim: { visitId, version }, tableIds: [tableId] })
    }
    const toSecond = await move(second)
    const toThird = await move(third)

    const undoThird = await api.undo(toThird.operationId!)
    expect(await tableOf(visitId)).toBe(second)
    const undoSecond = await api.undo(toSecond.operationId!)
    expect(await tableOf(visitId)).toBe(first)
    const redoSecond = await api.redo(undoSecond.operationId!)
    expect(await tableOf(visitId)).toBe(second)
    const redoThird = await api.redo(undoThird.operationId!)
    expect(await tableOf(visitId)).toBe(third)
    await api.undo(redoThird.operationId!)
    await api.undo(redoSecond.operationId!)
    await api.undo(walk.operationId!)
    expect(await tableOf(visitId)).toBeUndefined()
  })

  it("no-show confirmation only after 30 minutes", async () => {
    const list = await api.listReservations({ businessDate: bd })
    const notYet = list.find((r) => r.status === "BOOKED" && r.warning === "late")!
    await expectApiError(api.markNoShow(notYet.id, notYet.version), "INVALID_STATE")
    const ready = list.find((r) => r.status === "BOOKED" && r.warning === "noshow")!
    await api.markNoShow(ready.id, ready.version)
  })

  it("waitlist claim is exclusive per lease", async () => {
    const entries = await api.listWaitlist(bd)
    const claimedByOther = entries.find((e) => e.status === "CONTACTING")!
    await expectApiError(api.claimWaitlist(claimedByOther.id, claimedByOther.version), "ENTRY_ALREADY_CLAIMED")
    const waiting = entries.find((e) => e.status === "WAITING" && e.kind === "WALK_IN")!
    await api.claimWaitlist(waiting.id, waiting.version)
  })

  it("reports count one visit per party across several tables", async () => {
    api.setSession(owner)
    const r = await api.getReport({ from: addDays(bd, -30), to: addDays(bd, -1), zone: "ALL" })
    expect(r.visits).toBeGreaterThan(0)
    expect(r.tableTurns).toBeGreaterThanOrEqual(r.visits)
    const sumGuests = r.byDate.reduce((s, d) => s + d.guests, 0)
    expect(sumGuests).toBe(r.guests)
  })
})

describe("undo check-in (mock)", () => {
  let api: MockGamApi
  let bd: string

  beforeEach(() => {
    clock.resetToScenario()
    api = new MockGamApi()
    api.setSession(receptionist)
    bd = businessDateOf(clock.now())
  })

  async function checkedInAt(code: string) {
    const catalog = await api.getCatalog()
    const tableId = catalog.tables.find((t) => t.code === code)!.id
    const created = await api.createReservation({
      tableIds: [tableId],
      contactName: "Undo guest",
      partySize: 3,
      expectedAt: atBusinessTime(bd, "23:00"),
      sourceCode: "HOTLINE",
    })
    const reservation = (await api.listReservations({ businessDate: bd })).find((r) => r.id === created.reservationId)!
    await api.checkIn({ reservationId: reservation.id, version: reservation.version, guestCount: 3 })
    const claim = (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!.claim!
    return { tableId, reservationId: reservation.id, claim }
  }

  it("returns the table to the booking and lets it check in again", async () => {
    const { tableId, reservationId, claim } = await checkedInAt("C4")
    const result = await api.undoCheckIn(claim.visitId!, claim.version)
    expect(result).toMatchObject({ reservationId, partySize: 3, undoable: false })
    const after = (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!.claim!
    expect(after).toMatchObject({ kind: "reservation", reservationId, visitId: null })
    await api.checkIn({ reservationId, version: result.reservationVersion, guestCount: result.partySize })
    expect((await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!.claim!.kind).toBe("visit")
  })

  it("refuses after 15 minutes", async () => {
    const { claim } = await checkedInAt("C4")
    clock.advance(16)
    await expectApiError(api.undoCheckIn(claim.visitId!, claim.version), "CHECKIN_UNDO_EXPIRED")
  })

  it("refuses a paid visit", async () => {
    const { tableId, claim } = await checkedInAt("C4")
    api.setSession(owner)
    await api.markPaid(claim.visitId!, claim.version)
    const paid = (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableId)!.claim!
    api.setSession(receptionist)
    await expectApiError(api.undoCheckIn(paid.visitId!, paid.version), "CHECKIN_UNDO_HAS_BILL")
  })

  it("review 14/12/2026: a check-in undone by mistake is not a visit, guests or a table turn", async () => {
    api.setSession(owner)
    const before = await api.getReport({ from: bd, to: bd, zone: "ALL" })
    api.setSession(receptionist)
    const { claim } = await checkedInAt("C4")
    await api.undoCheckIn(claim.visitId!, claim.version)
    api.setSession(owner)
    const after = await api.getReport({ from: bd, to: bd, zone: "ALL" })
    expect([after.visits, after.guests, after.tableTurns]).toEqual([before.visits, before.guests, before.tableTurns])
    const turns = await api.getTableTurns({ from: bd, to: bd, includeUncounted: true, pageSize: 500 })
    expect(turns.turns.filter((t) => t.visitId === claim.visitId).every((t) => !t.counted)).toBe(true)
  })

  it("review 14/12/2026: same error code as the API for a visit already closed", async () => {
    const { claim } = await checkedInAt("C4")
    await api.undoCheckIn(claim.visitId!, claim.version)
    await expectApiError(api.undoCheckIn(claim.visitId!, claim.version), "VISIT_ALREADY_CLOSED")
  })

  it("refuses a walk-in", async () => {
    const catalog = await api.getCatalog()
    const tableIds = [catalog.tables.find((t) => t.code === "C5")!.id]
    const seated = await api.seatWalkIn({ tableIds, guestCount: 2, contactName: "Walk" })
    const claim = (await api.getFloorState(clock.now())).tables.find((t) => t.tableId === tableIds[0])!.claim!
    await expectApiError(api.undoCheckIn(seated.visitId, claim.version), "CHECKIN_UNDO_NOT_BOOKING")
  })
})
