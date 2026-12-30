import { describe, expect, it } from "vitest"
import { ApiError } from "../contracts"
import { getVenueLayout } from "@/domain/venue-layout"
import { deriveAvailability } from "./canonical-adapter"
import {
  mapCatalog,
  mapFloorProjection,
  mapFloorState,
  projectionState,
  type BackendBooking,
  type BackendCatalog,
  type BackendFloorProjection,
  type BackendFloorTableProjection,
  type BackendTableState,
} from "./floor-adapter"

const catalogPayload: BackendCatalog = {
  venue: {
    id: 1,
    version: 2,
    name: "21GAM",
    timezone: "Asia/Ho_Chi_Minh",
    businessDayStartLocal: "17:00:00",
    businessDayCutoffLocal: "05:00:00",
    upcomingWarningMinutes: 10,
    lateWarningMinutes: 15,
    noShowWarningMinutes: 30,
    waitlistHoldDefaultMinutes: 30,
    waitlistClaimLeaseSeconds: 300,
    reservationHoldPolicy: "SEQUENTIAL",
    reservationWindowMinutes: null,
    groupSymbolCount: 12,
    changeSeq: 8,
  },
  zones: [{ id: 1, version: 1, code: "A", name: "Khu A", isBookable: true, isWaitingArea: false }],
  tables: [
    {
      id: 1,
      version: 1,
      code: "A1",
      displayName: "Bàn A1",
      zoneId: 1,
      zoneCode: "A",
      kind: "TABLE",
      capacity: 4,
      seqNo: null,
      isSpare: false,
      status: "ACTIVE",
      x: 80,
      y: 654,
      width: 46,
      height: 32,
    },
    {
      id: 2,
      version: 3,
      code: "A10",
      displayName: "Bàn A10",
      zoneId: 1,
      zoneCode: "A",
      kind: "TABLE",
      capacity: 4,
      seqNo: null,
      isSpare: true,
      status: "ACTIVE",
      x: 231,
      y: 685,
      width: 38,
      height: 38,
    },
    {
      id: 3,
      version: 1,
      code: "A2",
      displayName: "Bàn A2",
      zoneId: 1,
      zoneCode: "A",
      kind: "TABLE",
      capacity: 4,
      seqNo: null,
      isSpare: false,
      status: "OUT_OF_SERVICE",
      x: 80,
      y: 609,
      width: 46,
      height: 32,
    },
  ],
  combinations: [],
}

const sources = [{ code: "HOTLINE", name: "Hotline" }]

function backendTable(
  overrides: Partial<BackendTableState> & Pick<BackendTableState, "id" | "code">,
): BackendTableState {
  return {
    state: "AVAILABLE",
    isBackup: false,
    activeVisit: null,
    ...overrides,
  }
}

describe("Phase 2A floor adapter", () => {
  it("maps every server display state and keeps spare independent from occupancy", () => {
    const projected = (displayState: BackendFloorTableProjection["displayState"], isSpare = false) =>
      projectionState({ displayState, isSpare, claim: null } as BackendFloorTableProjection)

    expect(projected("EMPTY")).toBe("free")
    expect(projected("EMPTY", true)).toBe("spare")
    expect(projected("BOOKED", true)).toBe("reserved")
    expect(projected("UPCOMING")).toBe("upcoming")
    expect(projected("CONTACTED")).toBe("upcoming")
    expect(projected("LATE")).toBe("late")
    expect(projected("LATE_CONFIRMED")).toBe("late_confirmed")
    expect(projected("NO_SHOW")).toBe("noshow")
    expect(projected("IN_USE")).toBe("seated")
    expect(projected("OUT_OF_SERVICE")).toBe("oos")
  })

  it("maps the atomic NO_SHOW group projection without browser timing or private fields", () => {
    const catalog = mapCatalog(catalogPayload, sources)
    const claim = {
      kind: "RESERVATION" as const,
      reservationId: 11,
      visitId: null,
      waitlistEntryId: null,
      holdId: 41,
      guestName: "Khách đặt",
      phoneLast3: "123",
      partySize: 6,
      guestMix: { local: 2, russian: 4, european: 0, asian: 0, foreignUnknown: 0 },
      turnNo: null,
      flags: ["RETURNING" as const],
      groupId: 9,
      groupDisplayCode: "G27",
      groupMemberTableIds: [1, 2],
      startsAt: new Date("2026-10-28T12:30:00.000Z"),
      deadlineAt: null,
      holdOverdue: false,
      paid: false,
      origin: null,
      sourceCode: "HOTLINE",
      version: 3,
      phoneNumber: "+84901234123",
      reservedExpectedAt: new Date("2026-10-28T12:30:00.000Z"),
      contactedAt: new Date("2026-10-28T12:40:00.000Z"),
      contactStatus: "CONTACTED" as const,
      iconKeys: ["star", "pin"],
      honorific: "MS" as const,
      note: "Gần sân khấu",
    }
    const projection: BackendFloorProjection = {
      businessDate: "2026-10-28",
      serverNow: "2026-10-28T13:00:00.000Z",
      changeSeq: "12",
      groups: [
        {
          id: 9,
          version: 42,
          symbolNo: 27,
          displayCode: "G27",
          name: "Cặp bàn",
          zoneId: 1,
          tableIds: [1, 2],
          totalSeats: 8,
          displayState: "NO_SHOW",
          isOutOfService: false,
          claim,
          seatedTurnCount: 3,
          completedTurnCount: 1,
          currentTurnNo: 3,
          businessDate: "2026-10-28",
        },
      ],
      tables: [1, 2].map((tableId) => ({
        tableId,
        tableCode: tableId === 1 ? "A1" : "A10",
        catalogStatus: "ACTIVE",
        isSpare: false,
        displayState: "NO_SHOW",
        arrivalPhase: "NO_SHOW",
        arrivalTime: claim.startsAt,
        minutesLate: 30,
        claim,
        groupId: 9,
        groupDisplayCode: "G27",
        groupMemberTableIds: [1, 2],
        staleFromPreviousDay: false,
        seatedTurnCount: 3,
        claimOwner: "GROUP",
      })),
    }
    Object.assign(projection.groups[0]!, { phoneNumber: "+84901234123", note: "private group field" })
    const floor = mapFloorProjection(projection, catalog)
    expect(floor.at).toEqual(new Date(projection.serverNow))
    expect(floor.changeSeq).toBe(12)
    expect(floor.tables.map((table) => table.state)).toEqual(["noshow", "noshow"])
    expect(floor.tables[0]?.claim).toMatchObject({
      reservationId: 11,
      phoneLast3: "123",
      guestMix: claim.guestMix,
      tableIds: [1, 2],
      symbolNo: 27,
      groupDisplayCode: "G27",
      flags: ["RETURNING"],
      note: "Gần sân khấu",
      version: 3,
      reservedExpectedAt: claim.reservedExpectedAt,
      contactedAt: claim.contactedAt,
      contactStatus: "CONTACTED",
      iconKeys: ["star", "pin"],
      honorific: "MS",
    })
    expect(floor.tables[0]).toMatchObject({ seatedTurnCount: 3, claimOwner: "GROUP" })
    expect(floor.groups[0]).toMatchObject({
      version: 42,
      seatedTurnCount: 3,
      totalSeats: 8,
      state: "noshow",
      claim: {
        version: 3,
        reservedExpectedAt: claim.reservedExpectedAt,
        iconKeys: ["star", "pin"],
        honorific: "MS",
        note: "Gần sân khấu",
      },
    })
    expect(JSON.stringify(floor)).not.toContain("+84901234123")
    expect(floor.groups[0]).not.toHaveProperty("note")
    expect(floor.tables[0]?.claim).not.toHaveProperty("phoneNumber")
  })

  it("HF-1412: một bàn lệch nhóm chỉ hiện như bàn đơn, không làm mất cả sơ đồ", () => {
    const catalog = mapCatalog(catalogPayload, sources)
    // Như sự cố 14/12/2026: cụm G27 chỉ có bàn 1, nhưng bàn 2 có khách mang mã G27.
    const claim = {
      kind: "VISIT" as const,
      reservationId: null,
      visitId: 122,
      waitlistEntryId: null,
      holdId: null,
      guestName: "Huy",
      phoneLast3: null,
      partySize: 3,
      turnNo: 1,
      flags: [],
      groupId: 9,
      groupDisplayCode: "G27",
      groupMemberTableIds: [1],
      startsAt: new Date("2026-10-28T12:30:00.000Z"),
      deadlineAt: null,
      holdOverdue: false,
      paid: false,
      origin: "WALK_IN",
      sourceCode: null,
      version: 1,
    }
    const projection: BackendFloorProjection = {
      businessDate: "2026-10-28",
      serverNow: "2026-10-28T13:00:00.000Z",
      changeSeq: "12",
      groups: [{ id: 9, symbolNo: 27, displayCode: "G27", tableIds: [1] }],
      tables: [1, 2].map((tableId) => ({
        tableId,
        tableCode: tableId === 1 ? "A1" : "A10",
        catalogStatus: "ACTIVE",
        isSpare: false,
        displayState: "IN_USE",
        arrivalPhase: null,
        arrivalTime: claim.startsAt,
        minutesLate: 0,
        claim,
        groupId: 9,
        groupDisplayCode: "G27",
        groupMemberTableIds: [1],
        staleFromPreviousDay: false,
        claimOwner: "GROUP",
      })) as unknown as BackendFloorTableProjection[],
    }
    const floor = mapFloorProjection(projection, catalog)
    expect(floor.tables).toHaveLength(2)
    const stray = floor.tables.find((table) => table.tableId === 2)!
    expect(stray.claim).toMatchObject({ visitId: 122, groupId: null, groupDisplayCode: null })
    expect(floor.tables.find((table) => table.tableId === 1)!.claim).toMatchObject({ visitId: 122, groupId: 9 })
  })

  it("HF-1412 (báo cáo 15/12): phiên 2 mang mã cụm không chứa bàn được gỡ dù phiên 1 bình thường", () => {
    const catalog = mapCatalog(catalogPayload, sources)
    const claimOf = (groupId: number | null) => ({
      kind: "RESERVATION" as const,
      reservationId: groupId === null ? 31 : 32,
      visitId: null,
      waitlistEntryId: null,
      holdId: 5,
      guestName: "Lan",
      phoneLast3: null,
      partySize: 2,
      turnNo: 1,
      flags: [],
      groupId,
      groupDisplayCode: groupId === null ? null : "G27",
      groupMemberTableIds: groupId === null ? [] : [1],
      startsAt: new Date("2026-10-28T14:00:00.000Z"),
      deadlineAt: null,
      holdOverdue: false,
      paid: false,
      origin: null,
      sourceCode: "HOTLINE",
      version: 1,
    })
    const session = (sessionNo: 1 | 2, groupId: number | null) => ({
      sessionNo,
      kind: "RESERVATION",
      displayState: "RESERVED",
      arrivalPhase: "UPCOMING",
      partySize: 2,
      arrivalTime: "2026-10-28T14:00:00.000Z",
      reservationId: groupId === null ? 31 : 32,
      visitId: null,
      claim: claimOf(groupId),
    })
    const projection: BackendFloorProjection = {
      businessDate: "2026-10-28",
      serverNow: "2026-10-28T13:00:00.000Z",
      changeSeq: "12",
      groups: [{ id: 9, symbolNo: 27, displayCode: "G27", tableIds: [1] }],
      tables: [
        {
          tableId: 2,
          tableCode: "A10",
          catalogStatus: "ACTIVE",
          isSpare: false,
          displayState: "RESERVED",
          arrivalPhase: "UPCOMING",
          arrivalTime: null,
          minutesLate: 0,
          claim: claimOf(null),
          groupId: null,
          groupDisplayCode: null,
          groupMemberTableIds: [],
          staleFromPreviousDay: false,
          claimOwner: "TABLE",
          sessions: [session(1, null), session(2, 9)],
        },
      ] as unknown as BackendFloorTableProjection[],
    }
    const floor = mapFloorProjection(projection, catalog)
    const sessions = floor.tables[0]!.sessions!
    expect(sessions).toHaveLength(2)
    expect(sessions[1]!.claim).toMatchObject({ groupId: null, groupDisplayCode: null })
  })

  it("keeps an overdue waitlist hold occupied without mapping it to NO_SHOW", () => {
    const catalog = mapCatalog(catalogPayload, sources)
    const projection: BackendFloorProjection = {
      businessDate: "2026-10-28",
      serverNow: "2026-10-28T13:00:00.000Z",
      changeSeq: "13",
      groups: [],
      tables: [
        {
          tableId: 1,
          tableCode: "A1",
          catalogStatus: "ACTIVE",
          isSpare: false,
          displayState: "BOOKED",
          arrivalPhase: null,
          arrivalTime: null,
          minutesLate: 0,
          claim: {
            kind: "WAITLIST_HOLD",
            reservationId: null,
            visitId: null,
            waitlistEntryId: 22,
            holdId: 42,
            guestName: "Khách chờ",
            phoneLast3: null,
            partySize: 2,
            turnNo: null,
            flags: [],
            groupId: null,
            groupDisplayCode: null,
            groupMemberTableIds: [],
            startsAt: new Date("2026-10-28T12:30:00.000Z"),
            deadlineAt: new Date("2026-10-28T12:45:00.000Z"),
            holdOverdue: true,
            paid: false,
            origin: null,
            sourceCode: null,
            version: 1,
          },
          groupId: null,
          groupDisplayCode: null,
          groupMemberTableIds: [],
          staleFromPreviousDay: false,
        },
      ],
    }
    expect(mapFloorProjection(projection, catalog).tables[0]).toMatchObject({
      state: "hold_overdue",
      claim: { kind: "waitlist_hold", waitlistEntryId: 22 },
    })
    const mapped = mapFloorProjection(projection, catalog)
    expect(mapped.tables[0]).not.toHaveProperty("seatedTurnCount")
    expect(mapped.tables[0]).not.toHaveProperty("claimOwner")
    expect(mapped.tables[0]!.claim).not.toHaveProperty("reservedExpectedAt")
    expect(mapped.tables[0]!.claim).not.toHaveProperty("iconKeys")
    expect(mapped.tables[0]!.claim).not.toHaveProperty("reservationVersion")
    // 14/12/2026: chỗ giữ từ Bàn chờ gắn booking mang phiên bản booking để kéo thả.
    const linked = structuredClone(projection)
    Object.assign(linked.tables[0]!.claim!, { reservationId: 8, reservationVersion: 5 })
    expect(mapFloorProjection(linked, catalog).tables[0]!.claim).toMatchObject({
      reservationId: 8,
      reservationVersion: 5,
      version: 1,
    })
  })
  it("maps persisted catalog geometry, source codes, spare and out-of-service configuration", () => {
    const catalog = mapCatalog(catalogPayload, sources)

    expect(catalog.venue.name).toBe("21GAM")
    expect(catalog.sources).toEqual([{ id: null, code: "HOTLINE", name: "Hotline" }])
    expect(catalog.tables.find((table) => table.code === "A10")?.isSpare).toBe(true)
    expect(catalog.tables.find((table) => table.code === "A2")?.status).toBe("OUT_OF_SERVICE")
    expect(catalog.tables[0]).toMatchObject({ x: 80, y: 654, w: 46, h: 32 })
  })

  it("fails closed when database geometry is missing instead of inventing coordinates", () => {
    const payload = structuredClone(catalogPayload)
    payload.tables[0]!.x = null

    expect(() => mapCatalog(payload, sources)).toThrowError(ApiError)
    expect(() => mapCatalog(payload, sources)).toThrowError(/thiếu vị trí hoặc kích thước/)
  })

  it("kế hoạch 3 cơ sở: nhận mã khu theo sơ đồ của cơ sở đang build, từ chối khu lạ", () => {
    const mid9 = structuredClone(catalogPayload)
    mid9.zones[0] = { ...mid9.zones[0]!, code: "V", name: "Khu V" }
    mid9.tables = [{ ...mid9.tables[0]!, code: "V1", zoneCode: "V" }]
    const mid9Zones = getVenueLayout(11).zones.map((zone) => zone.code)

    expect(mapCatalog(mid9, sources, mid9Zones).tables[0]).toMatchObject({ code: "V1", zoneCode: "V" })
    // Bản build cơ sở 1 nhận catalog MID9 (sai subdomain/API) thì báo lỗi rõ, không vẽ sai.
    expect(() => mapCatalog(mid9, sources)).toThrowError(/chưa hỗ trợ mã khu 'V'/)
  })

  it("maps available, spare, reserved, occupied and out-of-service states from backend", () => {
    const catalog = mapCatalog(catalogPayload, sources)
    const expectedAt = new Date("2026-10-28T12:30:00.000Z")
    const booking: BackendBooking = {
      id: 11,
      guestName: "Khách đặt",
      phoneLast3: "123",
      partySize: 4,
      expectedAt,
      businessDate: "2026-10-28",
      status: "BOOKED",
      sourceCode: "HOTLINE",
      tableCodes: ["A1"],
      note: null,
      version: 2,
      displayStatus: "LATE",
      minutesLate: 20,
    }
    const tables: BackendTableState[] = [
      backendTable({ id: 1, code: "A1", state: "RESERVED" }),
      backendTable({ id: 2, code: "A10", isBackup: true }),
      backendTable({ id: 3, code: "A2", state: "OUT_OF_SERVICE" }),
      backendTable({
        id: 4,
        code: "A3",
        state: "IN_USE",
        activeVisit: {
          id: 21,
          version: 4,
          tableCodes: ["A3"],
          displayName: "Khách walk-in",
          phoneLast3: null,
          guestCount: 3,
          startedAt: new Date("2026-10-28T12:00:00.000Z"),
          origin: "WALK_IN",
          paid: false,
          note: null,
        },
      }),
    ]

    const floor = mapFloorState(new Date("2026-10-28T13:00:00.000Z"), "2026-10-28", tables, [booking], catalog)

    expect(floor.tables.map(({ tableId, state }) => [tableId, state])).toEqual([
      [1, "late"],
      [2, "spare"],
      [3, "oos"],
      [4, "seated"],
    ])
    expect(floor.tables[0]?.claim).toMatchObject({ reservationId: 11, displayName: "Khách đặt" })
    expect(floor.tables[3]?.claim).toMatchObject({ visitId: 21, displayName: "Khách walk-in" })
  })

  it("does not treat the spare flag as occupancy", () => {
    const catalog = mapCatalog(catalogPayload, sources)
    const floor = mapFloorState(
      new Date("2026-10-28T13:00:00.000Z"),
      "2026-10-28",
      [backendTable({ id: 2, code: "A10", isBackup: true })],
      [],
      catalog,
    )

    expect(floor.tables[0]).toMatchObject({ state: "spare", claim: null })
  })

  it("preserves stale holds and groups and excludes them from available tables", () => {
    const catalog = mapCatalog(catalogPayload, sources)
    const at = new Date("2026-10-30T13:00:00.000Z")
    const groups = [{ id: 9, symbolNo: 2, tableIds: [1, 2] }]
    const floor = mapFloorState(
      at,
      "2026-10-30",
      [
        backendTable({
          id: 1,
          code: "A1",
          state: "RESERVED",
          staleFromPreviousDay: true,
          allocationBusinessDate: "2026-10-29",
        }),
        backendTable({
          id: 2,
          code: "A10",
          state: "RESERVED",
          isBackup: true,
          staleFromPreviousDay: true,
          allocationBusinessDate: "2026-10-29",
        }),
      ],
      [],
      catalog,
      groups,
    )

    expect(floor.tables).toEqual([
      { tableId: 1, state: "reserved", staleFromPreviousDay: true, claim: null },
      { tableId: 2, state: "reserved", staleFromPreviousDay: true, claim: null },
    ])
    expect(floor.groups).toEqual(groups)
    expect(
      deriveAvailability(at, 2, floor, [], catalog)
        .tables.slice(0, 2)
        .map((table) => table.status),
    ).toEqual(["reserved", "reserved"])
  })

  it("uses allocation business dates for stale visits instead of inferring from startedAt", () => {
    const catalog = mapCatalog(catalogPayload, sources)
    const at = new Date("2026-10-30T13:00:00.000Z")
    const floor = mapFloorState(
      at,
      "2026-10-30",
      [
        backendTable({
          id: 1,
          code: "A1",
          state: "IN_USE",
          staleFromPreviousDay: true,
          allocationBusinessDate: "2026-10-29",
          activeVisit: {
            id: 20,
            version: 1,
            tableCodes: ["A1"],
            displayName: "Prior shift",
            phoneLast3: null,
            guestCount: 2,
            startedAt: at,
            origin: "WALK_IN",
            paid: false,
            note: null,
          },
        }),
      ],
      [],
      catalog,
    )

    expect(floor.tables[0]).toMatchObject({ state: "seated", staleFromPreviousDay: true, claim: { visitId: 20 } })
    expect(deriveAvailability(at, 2, floor, [], catalog).tables[0]?.status).toBe("occupied_unknown_end")
  })

  it("does not mark same-day allocations or released tables stale", () => {
    const catalog = mapCatalog(catalogPayload, sources)
    const floor = mapFloorState(
      new Date("2026-10-30T13:00:00.000Z"),
      "2026-10-30",
      [
        backendTable({
          id: 1,
          code: "A1",
          state: "RESERVED",
          staleFromPreviousDay: false,
          allocationBusinessDate: "2026-10-30",
        }),
        backendTable({ id: 2, code: "A10", staleFromPreviousDay: false, allocationBusinessDate: null }),
      ],
      [],
      catalog,
    )
    expect(floor.tables.map((table) => table.staleFromPreviousDay)).toEqual([false, false])
    expect(floor.tables[1]?.state).toBe("free")
  })
})

describe("deriveAvailability", () => {
  // BF-03: every state that keeps a table on the date must block it, not only "reserved".
  it.each(["reserved", "upcoming", "late", "late_confirmed", "noshow", "hold", "hold_overdue"] as const)(
    "reports %s as not bookable for that date",
    (state) => {
      const catalog = mapCatalog(catalogPayload, sources)
      const at = new Date("2026-10-30T15:00:00.000Z")
      const floor = {
        at,
        businessDate: "2026-10-30",
        changeSeq: 1,
        groups: [],
        tables: catalog.tables.map((table) => ({ tableId: table.id, state, claim: null })),
      } as unknown as Parameters<typeof deriveAvailability>[2]
      expect(deriveAvailability(at, 2, floor, [], catalog).tables[0]?.status).toBe("reserved")
    },
  )
})

describe("15/12/2026 — toạ độ bàn của MID9, Blank theo file sơ đồ", () => {
  it("Blank: mọi bàn có toạ độ trong file, thẳng cột với Bếp mở; cơ sở 1 vẫn theo database", async () => {
    const { getVenueLayout, layoutTableGeometry } = await import("@/domain/venue-layout")
    const blank = getVenueLayout(12)
    const b1 = layoutTableGeometry("B1", blank)!
    // Thẳng cột với Bếp mở (x 203, rộng 116).
    expect(b1.x - b1.w / 2).toBe(203)
    expect(b1.x + b1.w / 2).toBe(203 + 116)
    expect(layoutTableGeometry("BAR09", getVenueLayout(11))).toMatchObject({ w: 120, h: 41 })
    expect(layoutTableGeometry("KHONG_CO", blank)).toBeNull()
    expect(layoutTableGeometry("A1", getVenueLayout(1))).toBeNull()
  })
})

describe("nextBookingAt của sơ đồ Phục vụ", () => {
  const catalog = mapCatalog(catalogPayload, sources)
  const emptyTable = (extra: Record<string, unknown>): BackendFloorTableProjection =>
    ({
      tableId: 1,
      tableCode: "A1",
      catalogStatus: "ACTIVE",
      isSpare: false,
      displayState: "EMPTY",
      arrivalPhase: null,
      arrivalTime: null,
      minutesLate: 0,
      claim: null,
      groupId: null,
      groupDisplayCode: null,
      groupMemberTableIds: [],
      staleFromPreviousDay: false,
      ...extra,
    }) as BackendFloorTableProjection
  const map = (table: BackendFloorTableProjection) =>
    mapFloorProjection(
      {
        businessDate: "2026-11-20",
        serverNow: "2026-11-20T13:00:00.000Z",
        changeSeq: "1",
        groups: [],
        tables: [table],
      },
      catalog,
    ).tables[0]!

  it("giữ nguyên giờ đặt máy chủ gửi (đã là Date sau bộ revive)", () => {
    const at = new Date("2026-11-20T14:30:00.000Z")
    expect(map(emptyTable({ nextBookingAt: at })).nextBookingAt).toEqual(at)
  })

  it("giữ null: bàn không có lịch", () => {
    const state = map(emptyTable({ nextBookingAt: null }))
    expect(state).toHaveProperty("nextBookingAt", null)
  })

  it("đơn chờ leader và người phụ trách bàn đi theo ô bàn; máy chủ cũ không gửi thì vắng", () => {
    const at = new Date("2026-11-20T12:57:00.000Z")
    const extra = { pendingOrderCount: 1, oldestPendingAt: at, assignee: { membershipId: 3, name: "Hoa" } }
    expect(map(emptyTable(extra))).toMatchObject(extra)
    expect(map(emptyTable({}))).not.toHaveProperty("pendingOrderCount")
    expect(map(emptyTable({}))).not.toHaveProperty("assignee")
  })

  it("vắng ở payload Lễ tân thì vắng ở kết quả, để mọi luật theo giờ đặt không chạy", () => {
    expect(map(emptyTable({}))).not.toHaveProperty("nextBookingAt")
  })
})
