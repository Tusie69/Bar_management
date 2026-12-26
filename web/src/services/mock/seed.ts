/**
 * Deterministic SYNTHETIC seed: catalogue from venue-layout.ts, 45 business
 * days of history (for reports and guest profiles) and a live shift tonight
 * that exercises every floor state: seated, reserved, late (15'), no-show
 * warning (30'), waitlist hold, overdue hold, combined groups, spare and
 * out-of-service positions.
 */
import { foldVietnamese } from "@/lib/text"
import { addDays, atBusinessTime, businessDateOf, MS, type BusinessDate } from "@/lib/time"
import type { AllocationReleaseReason, BookingSourceCode, VisitOrigin } from "@/domain/enums"
import { BAR_SEATS, BAR_SEAT_SIZE, COMBINATIONS, TABLES, ZONES, barSeatCode, venueLayout } from "@/domain/venue-layout"
import type { GuestMix } from "@/domain/guest-mix"
import type { ReservationRow, VisitRow, WaitlistEntryRow } from "@/domain/schema"
import { emptyDb, allocId, ORG_ID, VENUE_ID, type MockDb, type MockUser } from "./db"

export const DEMO_USERS: MockUser[] = [
  { id: 1, displayName: "Lễ tân 1", role: "RECEPTIONIST", deviceLabel: "iPad quầy" },
  { id: 2, displayName: "Lễ tân 2", role: "RECEPTIONIST", deviceLabel: "iPad cửa" },
  { id: 3, displayName: "Chủ quán", role: "OWNER", deviceLabel: "Laptop văn phòng" },
  { id: 4, displayName: "CSKH", role: "CUSTOMER_CARE", deviceLabel: "Điện thoại CSKH" },
  { id: 5, displayName: "Thu ngân", role: "CASHIER", deviceLabel: "Máy thu ngân" },
  // Module Phục vụ 1: để mở được /phucvu trong bản prototype (chế độ mock)
  // mà không cần backend. Quyền thật vẫn do backend quyết định ở chế độ HTTP.
  { id: 6, displayName: "Phục vụ 1", role: "WAITER", deviceLabel: "Điện thoại phục vụ" },
  { id: 7, displayName: "Quản trị viên", role: "ADMIN", deviceLabel: "Máy quản trị" },
  { id: 8, displayName: "Bartender", role: "BAR", deviceLabel: "Quầy bar" },
]

export const REMOTE_USER_ID = 2

const SOURCES: { code: BookingSourceCode; name: string }[] = [
  { code: "HOTLINE", name: "Hotline" },
  { code: "FANPAGE", name: "Fanpage" },
  { code: "ZALO", name: "Zalo" },
  { code: "SHAREHOLDER", name: "Cổ đông" },
  { code: "STAFF", name: "Nhân viên" },
  { code: "SOCIAL", name: "Social" },
  { code: "OTHER", name: "Khác" },
]

const FAMILY = [
  "Nguyễn",
  "Trần",
  "Lê",
  "Phạm",
  "Hoàng",
  "Vũ",
  "Võ",
  "Đặng",
  "Bùi",
  "Đỗ",
  "Hồ",
  "Ngô",
  "Dương",
  "Lý",
  "Phan",
  "Trịnh",
  "Mai",
  "Đinh",
  "Tạ",
  "Châu",
]
const MIDDLE = [
  "Minh",
  "Thu",
  "Gia",
  "Ngọc",
  "Hoàng",
  "Quốc",
  "Thanh",
  "Khánh",
  "Phương",
  "Đức",
  "Hải",
  "Bảo",
  "Anh",
  "Mỹ",
  "Quang",
  "Tuấn",
]
const GIVEN = [
  "Anh",
  "Hà",
  "Long",
  "Bảo",
  "Trâm",
  "Huy",
  "Linh",
  "Tùng",
  "Thảo",
  "Khoa",
  "Yến",
  "Thịnh",
  "Thư",
  "Ngọc",
  "Vy",
  "Nam",
  "Phúc",
  "Hân",
  "Duy",
  "My",
  "Vinh",
  "Lan",
  "Tâm",
  "Quân",
]

function mulberry32(seed: number) {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function seedDb(now: Date): MockDb {
  const db = emptyDb()
  const rng = mulberry32(21)
  const pick = <T>(arr: T[]) => arr[Math.floor(rng() * arr.length)]
  const bd = businessDateOf(now)
  const created = new Date(now.getTime() - 120 * MS.DAY)

  DEMO_USERS.forEach((u) => db.users.set(u.id, u))

  db.venue.set(VENUE_ID, {
    id: VENUE_ID,
    organizationId: ORG_ID,
    code: "21GAM",
    name: "21GAM",
    status: "ACTIVE",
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
    // Bằng số bàn + ghế bar của sơ đồ, giống luật của migration 0035: mock
    // phải chạm cùng một trần với backend, nếu không prototype sẽ không bao
    // giờ tái hiện được lỗi "hết ký hiệu" mà máy thật gặp.
    groupSymbolCount: TABLES.length + BAR_SEATS.length,
    changeSeq: 1200,
    settings: { quick_times: ["21:00", "21:30", "22:00", "22:30"], upcoming_minutes: 10, no_show_minutes: 30 },
    version: 1,
  })

  /* ---------- catalogue ---------- */
  const zoneId: Record<string, number> = {}
  ZONES.forEach((z, i) => {
    const id = allocId(db, "zones")
    zoneId[z.code] = id
    db.zones.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      floorId: null,
      code: z.code,
      name: z.name,
      isBookable: z.isBookable,
      isWaitingArea: z.isWaitingArea,
      sortOrder: i,
      isActive: true,
      version: 1,
    })
  })

  const tableId: Record<string, number> = {}
  TABLES.forEach((t) => {
    const id = allocId(db, "tables")
    tableId[t.code] = id
    db.tables.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      zoneId: zoneId[t.zone],
      code: t.code,
      displayName: `Bàn ${t.code}`,
      kind: "TABLE",
      capacity: t.capacity,
      seqNo: null,
      isSpare: t.isSpare,
      status: t.retired ? "RETIRED" : "ACTIVE",
      posX: t.x,
      posY: t.y,
      width: t.w,
      height: t.h,
      rotationDeg: 0,
      version: 1,
      seating: t.seating,
    })
  })
  db.nextId.tables = 101
  BAR_SEATS.forEach((s) => {
    const id = allocId(db, "tables")
    const code = barSeatCode(s.no)
    tableId[code] = id
    db.tables.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      zoneId: zoneId.BAR,
      code,
      displayName: `Ghế Bar ${s.no}`,
      kind: "BAR_SEAT",
      capacity: 1,
      seqNo: s.no,
      isSpare: false,
      status: s.no === 21 ? "OUT_OF_SERVICE" : "ACTIVE",
      posX: s.x,
      posY: s.y,
      width: venueLayout.barSeatStrip?.w ?? BAR_SEAT_SIZE,
      height: venueLayout.barSeatStrip?.h ?? BAR_SEAT_SIZE,
      rotationDeg: 0,
      version: 1,
      seating: "bar",
    })
  })

  COMBINATIONS.forEach((c) => {
    const id = allocId(db, "combinations")
    db.combinations.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      code: c.code,
      displayName: c.displayName,
      // Cấu hình có bàn đã bỏ khỏi sơ đồ (A6L chứa A7) không còn dùng được.
      isActive: !c.members.some((m) => TABLES.find((t) => t.code === m)?.retired),
      version: 1,
      members: c.members.map((m) => tableId[m]),
      pendingConfirmation: c.pendingConfirmation,
    })
  })

  const sourceId: Record<string, number> = {}
  SOURCES.forEach((s, i) => {
    const id = allocId(db, "sources")
    sourceId[s.code] = id
    db.sources.set(id, { id, organizationId: ORG_ID, code: s.code, name: s.name, isActive: true, sortOrder: i })
  })

  /* ---------- customers ---------- */
  const usedLast3 = new Set<string>()
  const customerIds: number[] = []
  for (let i = 0; i < 56; i++) {
    const name = `${pick(FAMILY)} ${pick(MIDDLE)} ${pick(GIVEN)}`
    let last3 = String(Math.floor(rng() * 1000)).padStart(3, "0")
    while (usedLast3.has(last3)) last3 = String(Math.floor(rng() * 1000)).padStart(3, "0")
    usedLast3.add(last3)
    const prefix = pick(["090", "093", "097", "098", "091", "035", "086", "070"])
    const mid = String(Math.floor(rng() * 10000)).padStart(4, "0")
    const phone = `+84${prefix.slice(1)}${mid}${last3}`
    const id = allocId(db, "customers")
    customerIds.push(id)
    db.customers.set(id, {
      id,
      organizationId: ORG_ID,
      displayName: name,
      nameSearch: foldVietnamese(name),
      phoneLast3: last3,
      status: "ACTIVE",
      mergedIntoCustomerId: null,
      anonymizedAt: null,
      createdAt: created,
      version: 1,
      phoneE164: phone,
      notes: i % 7 === 0 ? "Thích ngồi gần quầy Bar." : i % 9 === 0 ? "Hay đi nhóm đông, báo trước để ghép bàn." : null,
    })
  }
  // Three synthetic same-name profiles without phones for the ledger review panel.
  for (const targetId of customerIds.slice(0, 3)) {
    const target = db.customers.get(targetId)!
    const id = allocId(db, "customers")
    db.customers.set(id, { ...target, id, phoneE164: null, phoneLast3: null, notes: null })
  }
  // A handful of regulars get most of the visits.
  const regularWeight = customerIds.map((_, i) => (i < 10 ? 6 : i < 25 ? 2 : 1))
  const totalWeight = regularWeight.reduce((a, b) => a + b, 0)
  const pickCustomer = () => {
    let r = rng() * totalWeight
    for (let i = 0; i < customerIds.length; i++) {
      r -= regularWeight[i]
      if (r <= 0) return customerIds[i]
    }
    return customerIds[0]
  }
  const nameOf = (cid: number) => db.customers.get(cid)?.displayName ?? null

  /* ---------- helpers ---------- */
  const abTables = TABLES.filter((t) => !t.isSpare && !t.retired && t.zone !== "C").map((t) => tableId[t.code])
  const barSeatIds = BAR_SEATS.filter((s) => s.no !== 21).map((s) => tableId[barSeatCode(s.no)])

  function addReservation(p: {
    bd: BusinessDate
    time: string
    party: number
    guestMix?: GuestMix
    customerId: number | null
    name: string
    source: BookingSourceCode
    status: ReservationRow["status"]
    note?: string | null
    createdBy?: number
    visitId?: number | null
    closeReason?: ReservationRow["closeReasonCode"]
  }): ReservationRow {
    const id = allocId(db, "reservations")
    const expectedAt = atBusinessTime(p.bd, p.time)
    const createdAt = new Date(expectedAt.getTime() - (2 + Math.floor(rng() * 70)) * MS.HOUR)
    const closed = p.status === "CANCELLED" || p.status === "NO_SHOW"
    const row: ReservationRow = {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      customerId: p.customerId,
      contactName: p.name,
      contactNameSearch: foldVietnamese(p.name),
      sourceId: sourceId[p.source],
      partySize: p.party,
      guestMix: p.guestMix ?? null,
      expectedAt,
      businessDate: p.bd,
      // Demo data only: makes the plan exercise the corner-icon system
      // (O khách từng đặt bàn, N khách chưa từng đặt, 🎂 sinh nhật, ⭐ bàn sếp, 📌 chỉ định).
      customerClassification: "UNCLASSIFIED",
      isBirthday: id % 7 === 0,
      // Icons only, keyed off the id so every run looks the same. These go through
      // iconKeys rather than customerClassification on purpose: classification feeds
      // the Zalo report counts, and demo decoration must not move business numbers.
      iconKeys: [
        ...(id % 3 === 0 ? ["RETURNING"] : id % 3 === 1 ? ["NEW"] : []),
        ...(id % 5 === 0 ? ["VIP"] : id % 5 === 2 ? ["DESIGNATED"] : []),
      ],
      status: p.status,
      note: p.note ?? null,
      visitId: p.visitId ?? null,
      checkedInAt: p.status === "CHECKED_IN" ? new Date(expectedAt.getTime() + 4 * MS.MIN) : null,
      checkedInByUserId: p.status === "CHECKED_IN" ? 1 : null,
      closedAt: closed ? new Date(expectedAt.getTime() + (p.status === "NO_SHOW" ? 40 : -60) * MS.MIN) : null,
      closedByUserId: closed ? 1 : null,
      closeReasonCode: closed
        ? (p.closeReason ?? (p.status === "NO_SHOW" ? "NO_SHOW_CONFIRMED" : "CUSTOMER_REQUEST"))
        : null,
      closeReasonNote: null,
      lateWarnedAt: null,
      lateConfirmedAt: null,
      lateConfirmedByUserId: null,
      noShowWarnedAt: null,
      createdByUserId: p.createdBy ?? 1,
      createdAt,
      updatedByUserId: null,
      updatedAt: createdAt,
      version: 1,
    }
    db.reservations.set(id, row)
    return row
  }

  function addVisit(p: {
    bd: BusinessDate
    origin: VisitOrigin
    customerId: number | null
    name: string | null
    guests: number
    guestMix?: GuestMix
    startedAt: Date
    endedAt: Date | null
    paid?: boolean
    note?: string | null
  }): VisitRow {
    const id = allocId(db, "visits")
    const row: VisitRow = {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      origin: p.origin,
      customerId: p.customerId,
      contactName: p.name,
      guestCount: p.guests,
      guestMix: p.guestMix ?? null,
      startedAt: p.startedAt,
      businessDate: p.bd,
      endedAt: p.endedAt,
      endedByUserId: p.endedAt ? 5 : null,
      endReason: p.endedAt ? "GUEST_LEFT" : null,
      mergedIntoVisitId: null,
      paidMarkedAt: p.paid ? new Date((p.endedAt ?? p.startedAt).getTime() - 10 * MS.MIN) : null,
      paidMarkedByUserId: p.paid ? 5 : null,
      note: p.note ?? null,
      createdByUserId: 1,
      createdAt: p.startedAt,
      version: 1,
    }
    db.visits.set(id, row)
    return row
  }

  function addGroup(bd: BusinessDate, symbolNo: number, formedAt: Date, dissolvedAt: Date | null) {
    const id = allocId(db, "groups")
    db.groups.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      businessDate: bd,
      symbolNo,
      formedAt,
      formedByUserId: 1,
      dissolvedAt,
      dissolvedByUserId: dissolvedAt ? 1 : null,
      version: 1,
    })
    return id
  }

  function addAlloc(p: {
    tableId: number
    kind: "HOLD" | "USAGE"
    holdId?: number | null
    visitId?: number | null
    groupId?: number | null
    startsAt: Date
    bd: BusinessDate
    releasedAt?: Date | null
    reason?: AllocationReleaseReason
  }) {
    const id = allocId(db, "allocations")
    db.allocations.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      tableId: p.tableId,
      kind: p.kind,
      holdId: p.holdId ?? null,
      visitId: p.visitId ?? null,
      groupId: p.groupId ?? null,
      startsAt: p.startsAt,
      plannedUntil: null,
      businessDate: p.bd,
      releasedAt: p.releasedAt ?? null,
      releasedByUserId: p.releasedAt ? 1 : null,
      releaseReason: p.releasedAt ? (p.reason ?? "GUEST_LEFT") : null,
      createdByUserId: 1,
      createdAt: p.startsAt,
      version: 1,
    })
    return id
  }

  function addReservationHold(res: ReservationRow, tables: number[], groupSymbol: number | null) {
    const id = allocId(db, "holds")
    db.holds.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      holdKind: "RESERVATION",
      reservationId: res.id,
      waitlistEntryId: null,
      status: "ACTIVE",
      startsAt: res.expectedAt,
      customerConfirmedAt: null,
      deadlineAt: null,
      deadlineBasis: null,
      defaultMinutesSnapshot: null,
      deadlineSetByUserId: null,
      deadlineReason: null,
      deadlineWarnedAt: null,
      convertedAt: null,
      convertedVisitId: null,
      releasedAt: null,
      releasedByUserId: null,
      releaseReasonCode: null,
      releaseReasonNote: null,
      createdByUserId: 1,
      createdAt: res.createdAt,
      version: 1,
    })
    const groupId =
      tables.length > 1 && groupSymbol ? addGroup(res.businessDate, groupSymbol, res.createdAt, null) : null
    tables.forEach((t) =>
      addAlloc({ tableId: t, kind: "HOLD", holdId: id, groupId, startsAt: res.createdAt, bd: res.businessDate }),
    )
    return id
  }

  /* ---------- history: 45 previous business days ---------- */
  for (let d = 45; d >= 1; d--) {
    const day = addDays(bd, -d)
    const weekday = new Date(atBusinessTime(day, "20:00").getTime() + 7 * MS.HOUR).getUTCDay()
    const busy = weekday === 5 || weekday === 6 ? 1.5 : 1
    const count = Math.round((16 + rng() * 16) * busy)
    for (let i = 0; i < count; i++) {
      const roll = rng()
      const origin: VisitOrigin = roll < 0.45 ? "RESERVATION" : roll < 0.9 ? "WALK_IN" : "WAITLIST"
      const atBar = rng() < 0.3
      const startMin = 30 + Math.floor(rng() * 450) // 17:30 .. 01:00
      const startedAt = new Date(atBusinessTime(day, "17:00").getTime() + startMin * MS.MIN)
      const endedAt = new Date(startedAt.getTime() + (60 + Math.floor(rng() * 180)) * MS.MIN)
      const cid = origin === "WALK_IN" && rng() < 0.7 ? null : pickCustomer()
      let tables: number[]
      let guests: number
      // Cơ sở không có ghế bar / bàn ghép thì rơi xuống nhánh bàn thường. Điều kiện phụ đặt SAU
      // lời gọi rng() nên chuỗi ngẫu nhiên của cơ sở 1 không đổi.
      if (atBar && barSeatIds.length > 0) {
        const n = 1 + Math.floor(rng() * 3)
        const start = Math.floor(rng() * (barSeatIds.length - n))
        tables = barSeatIds.slice(start, start + n)
        guests = n
      } else if (rng() < 0.12 && db.combinations.size > 0) {
        const combo = pick([...db.combinations.values()])
        tables = combo.members
        guests = 5 + Math.floor(rng() * 4)
      } else {
        tables = [pick(abTables)]
        guests = 2 + Math.floor(rng() * 3)
      }
      const visit = addVisit({
        bd: day,
        origin,
        customerId: cid,
        name: cid ? nameOf(cid) : null,
        guests,
        startedAt,
        endedAt,
        paid: true,
      })
      if (origin === "RESERVATION" && cid) {
        const r = addReservation({
          bd: day,
          time: `${String((17 + Math.floor(startMin / 60)) % 24).padStart(2, "0")}:${startMin % 60 < 30 ? "00" : "30"}`,
          party: guests,
          customerId: cid,
          name: nameOf(cid) ?? "Khách",
          source: pick(["HOTLINE", "FANPAGE", "ZALO", "ZALO", "STAFF", "SHAREHOLDER"]),
          status: "CHECKED_IN",
          visitId: visit.id,
        })
        r.checkedInAt = startedAt
      }
      const groupId = tables.length > 1 ? addGroup(day, 1 + (i % 12), startedAt, endedAt) : null
      const moved = !atBar && tables.length === 1 && rng() < 0.12
      const combined = !atBar && tables.length === 1 && !moved && rng() < 0.07
      if (moved) {
        const mid = new Date(startedAt.getTime() + 25 * MS.MIN)
        addAlloc({
          tableId: tables[0],
          kind: "USAGE",
          visitId: visit.id,
          startsAt: startedAt,
          bd: day,
          releasedAt: mid,
          reason: "MOVED",
        })
        addAlloc({
          tableId: pick(abTables),
          kind: "USAGE",
          visitId: visit.id,
          startsAt: mid,
          bd: day,
          releasedAt: endedAt,
          reason: "GUEST_LEFT",
        })
      } else if (combined) {
        const mid = new Date(startedAt.getTime() + 40 * MS.MIN)
        const g = addGroup(day, 1 + ((i + 5) % 12), mid, endedAt)
        addAlloc({
          tableId: tables[0],
          kind: "USAGE",
          visitId: visit.id,
          startsAt: startedAt,
          bd: day,
          releasedAt: mid,
          reason: "REGROUPED",
        })
        addAlloc({
          tableId: tables[0],
          kind: "USAGE",
          visitId: visit.id,
          groupId: g,
          startsAt: mid,
          bd: day,
          releasedAt: endedAt,
          reason: "GUEST_LEFT",
        })
        addAlloc({
          tableId: pick(abTables),
          kind: "USAGE",
          visitId: visit.id,
          groupId: g,
          startsAt: mid,
          bd: day,
          releasedAt: endedAt,
          reason: "GUEST_LEFT",
        })
        visit.guestCount += 2
      } else {
        tables.forEach((t) =>
          addAlloc({
            tableId: t,
            kind: "USAGE",
            visitId: visit.id,
            groupId,
            startsAt: startedAt,
            bd: day,
            releasedAt: endedAt,
            reason: "GUEST_LEFT",
          }),
        )
      }
    }
    // Cancelled / no-show bookings for history
    if (rng() < 0.7) {
      const cid = pickCustomer()
      addReservation({
        bd: day,
        time: pick(["20:00", "21:00", "22:00"]),
        party: 2 + Math.floor(rng() * 4),
        customerId: cid,
        name: nameOf(cid) ?? "Khách",
        source: "HOTLINE",
        status: rng() < 0.5 ? "CANCELLED" : "NO_SHOW",
      })
    }
  }

  /* ---------- tonight ---------- */
  const T = (code: string) => tableId[code]
  const B = (no: number) => tableId[barSeatCode(no)]
  const at = (time: string) => atBusinessTime(bd, time)
  const C = customerIds

  const seatReservation = (opts: {
    cust: number
    time: string
    party: number
    source: BookingSourceCode
    tables: number[]
    seatedAt: string
    symbol?: number
    note?: string
    paid?: boolean
  }) => {
    const v = addVisit({
      bd,
      origin: "RESERVATION",
      customerId: opts.cust,
      name: nameOf(opts.cust),
      guests: opts.party,
      startedAt: at(opts.seatedAt),
      endedAt: null,
      paid: opts.paid,
      note: opts.note,
    })
    if (opts.paid) v.paidMarkedAt = new Date(now.getTime() - 6 * MS.MIN)
    const r = addReservation({
      bd,
      time: opts.time,
      party: opts.party,
      customerId: opts.cust,
      name: nameOf(opts.cust) ?? "",
      source: opts.source,
      status: "CHECKED_IN",
      visitId: v.id,
      note: opts.note,
    })
    r.checkedInAt = at(opts.seatedAt)
    const groupId = opts.tables.length > 1 ? addGroup(bd, opts.symbol ?? 1, at(opts.seatedAt), null) : null
    opts.tables.forEach((t) =>
      addAlloc({ tableId: t, kind: "USAGE", visitId: v.id, groupId, startsAt: at(opts.seatedAt), bd }),
    )
    return { v, r }
  }

  /* ---------- Blank (cơ sở 12): kịch bản tối nay ----------
     Chỉ để xem sơ đồ lúc đông khách khi chạy mock; mã bàn theo `venue-12.ts`. */
  if (venueLayout.venueId === 12) {
    seatReservation({ cust: C[0], time: "18:30", party: 2, source: "HOTLINE", tables: [T("S1")], seatedAt: "18:34" })
    seatReservation({
      cust: C[1],
      time: "19:00",
      party: 6,
      source: "ZALO",
      tables: [T("VIP")],
      seatedAt: "19:05",
      note: "Sinh nhật, chuẩn bị nến.",
    })
    seatReservation({
      cust: C[2],
      time: "19:30",
      party: 4,
      source: "FANPAGE",
      tables: [T("S3"), T("S4")],
      seatedAt: "19:33",
      symbol: 2,
    })
    seatReservation({
      cust: C[30],
      time: "20:00",
      party: 6,
      source: "STAFF",
      tables: [T("A1")],
      seatedAt: "20:06",
      paid: true,
    })

    // Đoàn 10 người ngồi kín Bàn Đứng (ghép cả 3 ô).
    {
      const v = addVisit({
        bd,
        origin: "WALK_IN",
        customerId: null,
        name: "Đoàn áo trắng",
        guests: 10,
        startedAt: at("20:40"),
        endedAt: null,
      })
      const g = addGroup(bd, 4, at("20:40"), null)
      ;[T("DUNG1"), T("DUNG2"), T("DUNG3")].forEach((t) =>
        addAlloc({ tableId: t, kind: "USAGE", visitId: v.id, groupId: g, startsAt: at("20:40"), bd }),
      )
    }

    // Khách lẻ: một bàn đang dùng, một bàn đã báo thanh toán.
    {
      const v1 = addVisit({
        bd,
        origin: "WALK_IN",
        customerId: null,
        name: null,
        guests: 3,
        startedAt: at("21:02"),
        endedAt: null,
      })
      addAlloc({ tableId: T("B1"), kind: "USAGE", visitId: v1.id, startsAt: at("21:02"), bd })
      const v2 = addVisit({
        bd,
        origin: "WALK_IN",
        customerId: null,
        name: null,
        guests: 4,
        startedAt: at("20:15"),
        endedAt: null,
        paid: true,
      })
      v2.paidMarkedAt = new Date(now.getTime() - 5 * MS.MIN)
      addAlloc({ tableId: T("N2"), kind: "USAGE", visitId: v2.id, startsAt: at("20:15"), bd })
    }

    // Bàn đang giữ cho khách đã đặt.
    const blankLate = addReservation({
      bd,
      time: "21:05",
      party: 4,
      customerId: C[3],
      name: nameOf(C[3]) ?? "",
      source: "HOTLINE",
      status: "BOOKED",
    })
    addReservationHold(blankLate, [T("N1")], null)
    blankLate.lateWarnedAt = at("21:20")
    const blankSoon = addReservation({
      bd,
      time: "21:40",
      party: 4,
      customerId: C[4],
      name: nameOf(C[4]) ?? "",
      source: "ZALO",
      status: "BOOKED",
      note: "Khách quen, thích bàn sát tường.",
    })
    addReservationHold(blankSoon, [T("B2")], null)
    const blankBig = addReservation({
      bd,
      time: "22:30",
      party: 8,
      customerId: C[7],
      name: nameOf(C[7]) ?? "",
      source: "ZALO",
      status: "BOOKED",
      note: "Đoàn công ty, cần 2 bàn sát nhau.",
    })
    addReservationHold(blankBig, [T("N3"), T("N4")], 3)

    // Đã đặt nhưng chưa phân bàn.
    addReservation({
      bd,
      time: "22:15",
      party: 2,
      customerId: C[8],
      name: nameOf(C[8]) ?? "",
      source: "HOTLINE",
      status: "BOOKED",
    })

    // Lượt khách trước trong tối, để S6 hiện huy hiệu lượt.
    {
      const v = addVisit({
        bd,
        origin: "WALK_IN",
        customerId: C[6],
        name: nameOf(C[6]),
        guests: 2,
        startedAt: at("17:30"),
        endedAt: at("19:10"),
        paid: true,
      })
      addAlloc({
        tableId: T("S6"),
        kind: "USAGE",
        visitId: v.id,
        startsAt: at("17:30"),
        bd,
        releasedAt: at("19:10"),
        reason: "GUEST_LEFT",
      })
    }
    return db
  }
  // Kịch bản "tối nay" bên dưới viết theo mã bàn của cơ sở 1; MID9 có kịch bản riêng,
  // cơ sở khác chỉ có lịch sử.
  if (venueLayout.venueId === 11) {
    seedMid9Tonight()
    return db
  }
  if (venueLayout.venueId !== 1) return db

  /** MID9: đủ các trạng thái trên sơ đồ dọc (đang ngồi, ghép bàn, ghế bar, chờ thanh toán, giữ bàn, đến muộn, no-show). */
  function seedMid9Tonight() {
    const walkIn = (opts: {
      tables: number[]
      guests: number
      from: string
      name?: string | null
      cust?: number
      symbol?: number
      paidMinutesAgo?: number
    }) => {
      const v = addVisit({
        bd,
        origin: "WALK_IN",
        customerId: opts.cust ?? null,
        name: opts.cust ? nameOf(opts.cust) : (opts.name ?? null),
        guests: opts.guests,
        startedAt: at(opts.from),
        endedAt: null,
        paid: opts.paidMinutesAgo != null,
      })
      if (opts.paidMinutesAgo != null) v.paidMarkedAt = new Date(now.getTime() - opts.paidMinutesAgo * MS.MIN)
      const g = opts.tables.length > 1 ? addGroup(bd, opts.symbol ?? 1, at(opts.from), null) : null
      opts.tables.forEach((t) =>
        addAlloc({ tableId: t, kind: "USAGE", visitId: v.id, groupId: g, startsAt: at(opts.from), bd }),
      )
      return v
    }
    const earlierTurn = (code: string, cust: number, guests: number, from: string, to: string) => {
      const v = addVisit({
        bd,
        origin: "WALK_IN",
        customerId: cust,
        name: nameOf(cust),
        guests,
        startedAt: at(from),
        endedAt: at(to),
        paid: true,
      })
      addAlloc({
        tableId: T(code),
        kind: "USAGE",
        visitId: v.id,
        startsAt: at(from),
        bd,
        releasedAt: at(to),
        reason: "GUEST_LEFT",
      })
    }
    const book = (opts: {
      cust: number
      time: string
      party: number
      source: BookingSourceCode
      tables?: number[]
      symbol?: number
      note?: string
    }) => {
      const r = addReservation({
        bd,
        time: opts.time,
        party: opts.party,
        customerId: opts.cust,
        name: nameOf(opts.cust) ?? "",
        source: opts.source,
        status: "BOOKED",
        note: opts.note,
      })
      if (opts.tables) addReservationHold(r, opts.tables, opts.symbol ?? null)
      return r
    }

    // Lượt trước trong tối, để huy hiệu lượt hiện trên bàn đang có khách.
    earlierTurn("V4", C[2], 3, "19:35", "20:50")
    earlierTurn("D3", C[4], 4, "19:40", "20:45")

    // Đang ngồi từ đặt chỗ
    seatReservation({ cust: C[0], time: "21:00", party: 4, source: "HOTLINE", tables: [T("V4")], seatedAt: "21:02" })
    seatReservation({
      cust: C[1],
      time: "20:30",
      party: 9,
      source: "ZALO",
      tables: [T("B10")],
      seatedAt: "20:34",
      note: "Sinh nhật, chuẩn bị nến.",
    })
    seatReservation({
      cust: C[3],
      time: "20:45",
      party: 7,
      source: "FANPAGE",
      tables: [T("D3"), T("D2")],
      seatedAt: "20:55",
      symbol: 2,
    })
    seatReservation({
      cust: C[6],
      time: "19:45",
      party: 5,
      source: "SHAREHOLDER",
      tables: [T("E1")],
      seatedAt: "19:50",
      paid: true,
    })
    // Ngồi V1 rồi đổi sang V2 (giữ lịch sử đổi bàn)
    {
      const v = addVisit({
        bd,
        origin: "RESERVATION",
        customerId: C[11],
        name: nameOf(C[11]),
        guests: 3,
        startedAt: at("20:05"),
        endedAt: null,
      })
      const r = addReservation({
        bd,
        time: "20:00",
        party: 3,
        customerId: C[11],
        name: nameOf(C[11]) ?? "",
        source: "STAFF",
        status: "CHECKED_IN",
        visitId: v.id,
      })
      r.checkedInAt = at("20:05")
      addAlloc({
        tableId: T("V1"),
        kind: "USAGE",
        visitId: v.id,
        startsAt: at("20:05"),
        bd,
        releasedAt: at("20:25"),
        reason: "MOVED",
      })
      addAlloc({ tableId: T("V2"), kind: "USAGE", visitId: v.id, startsAt: at("20:25"), bd })
    }

    // Walk-in
    walkIn({ tables: [T("G1")], guests: 4, from: "21:08", name: "Nhóm áo trắng" })
    walkIn({ tables: [T("D5")], guests: 2, from: "20:20", cust: C[30], paidMinutesAgo: 4 })
    walkIn({ tables: [B(3), B(4)], guests: 2, from: "20:40", symbol: 5 })
    walkIn({ tables: [B(1)], guests: 1, from: "21:12" })
    walkIn({ tables: [B(7)], guests: 1, from: "19:58", paidMinutesAgo: 12 })

    // Đặt chỗ có giữ bàn
    const late = book({ cust: C[5], time: "21:05", party: 4, source: "HOTLINE", tables: [T("V6")] })
    late.lateWarnedAt = at("21:20")
    book({
      cust: C[7],
      time: "21:20",
      party: 3,
      source: "ZALO",
      tables: [T("V7")],
      note: "Khách quen, thích bàn sát tường.",
    })
    const noshow = book({ cust: C[8], time: "20:55", party: 4, source: "FANPAGE", tables: [T("D6")] })
    noshow.lateWarnedAt = at("21:10")
    noshow.noShowWarnedAt = at("21:25")
    book({
      cust: C[9],
      time: "22:30",
      party: 9,
      source: "ZALO",
      tables: [T("G2"), T("G3")],
      symbol: 3,
      note: "Đoàn công ty, cần 2 bàn sát nhau.",
    })
    book({ cust: C[12], time: "22:15", party: 2, source: "SOCIAL", tables: [B(8), B(9)], symbol: 7 })

    // Đặt chỗ chưa phân bàn
    book({ cust: C[13], time: "22:15", party: 2, source: "HOTLINE" })
    book({ cust: C[14], time: "23:00", party: 4, source: "FANPAGE" })
    // Huỷ trong tối
    addReservation({
      bd,
      time: "20:30",
      party: 4,
      customerId: C[10],
      name: nameOf(C[10]) ?? "",
      source: "HOTLINE",
      status: "CANCELLED",
      closeReason: "CUSTOMER_REQUEST",
    })
  }

  // Seated from reservations
  seatReservation({ cust: C[0], time: "19:00", party: 4, source: "HOTLINE", tables: [T("A3")], seatedAt: "19:04" })
  seatReservation({
    cust: C[1],
    time: "19:30",
    party: 7,
    source: "ZALO",
    tables: [T("B11"), T("B12")],
    seatedAt: "19:36",
    symbol: 2,
    note: "Sinh nhật, chuẩn bị nến.",
  })
  seatReservation({
    cust: C[2],
    time: "20:00",
    party: 2,
    source: "FANPAGE",
    tables: [B(5), B(6)],
    seatedAt: "20:02",
    symbol: 5,
  })
  // R12: seated at A1 then moved to A2 (history preserved)
  {
    const v = addVisit({
      bd,
      origin: "RESERVATION",
      customerId: C[11],
      name: nameOf(C[11]),
      guests: 3,
      startedAt: at("19:48"),
      endedAt: null,
    })
    const r = addReservation({
      bd,
      time: "19:45",
      party: 3,
      customerId: C[11],
      name: nameOf(C[11]) ?? "",
      source: "STAFF",
      status: "CHECKED_IN",
      visitId: v.id,
    })
    r.checkedInAt = at("19:48")
    addAlloc({
      tableId: T("A1"),
      kind: "USAGE",
      visitId: v.id,
      startsAt: at("19:48"),
      bd,
      releasedAt: at("20:10"),
      reason: "MOVED",
    })
    addAlloc({ tableId: T("A2"), kind: "USAGE", visitId: v.id, startsAt: at("20:10"), bd })
  }

  // Walk-ins
  {
    const v1 = addVisit({
      bd,
      origin: "WALK_IN",
      customerId: null,
      name: null,
      guests: 7,
      guestMix: { local: 3, russian: 0, european: 0, asian: 4, foreignUnknown: 0 },
      startedAt: at("21:08"),
      endedAt: null,
    })
    const g = addGroup(bd, 4, at("21:08"), null)
    ;[T("B8"), T("B6")].forEach((t) =>
      addAlloc({ tableId: t, kind: "USAGE", visitId: v1.id, groupId: g, startsAt: at("21:08"), bd }),
    )
    const v2 = addVisit({
      bd,
      origin: "WALK_IN",
      customerId: null,
      name: "Nhóm áo đen",
      guests: 3,
      startedAt: at("21:14"),
      endedAt: null,
    })
    const g2 = addGroup(bd, 6, at("21:14"), null)
    ;[B(10), B(11), B(12)].forEach((t) =>
      addAlloc({ tableId: t, kind: "USAGE", visitId: v2.id, groupId: g2, startsAt: at("21:14"), bd }),
    )
    const v3 = addVisit({
      bd,
      origin: "WALK_IN",
      customerId: null,
      name: null,
      guests: 1,
      startedAt: at("20:47"),
      endedAt: null,
    })
    addAlloc({ tableId: B(1), kind: "USAGE", visitId: v3.id, startsAt: at("20:47"), bd })
    const v4 = addVisit({
      bd,
      origin: "WALK_IN",
      customerId: null,
      name: null,
      guests: 1,
      startedAt: at("19:55"),
      endedAt: null,
      paid: true,
    })
    v4.paidMarkedAt = new Date(now.getTime() - 12 * MS.MIN)
    addAlloc({ tableId: B(14), kind: "USAGE", visitId: v4.id, startsAt: at("19:55"), bd })
    const v5 = addVisit({
      bd,
      origin: "WALK_IN",
      customerId: C[30],
      name: nameOf(C[30]),
      guests: 2,
      startedAt: at("20:20"),
      endedAt: null,
      paid: true,
    })
    v5.paidMarkedAt = new Date(now.getTime() - 4 * MS.MIN)
    addAlloc({ tableId: T("A0"), kind: "USAGE", visitId: v5.id, startsAt: at("20:20"), bd })
  }

  // Booked with table holds
  const late = addReservation({
    bd,
    time: "21:05",
    party: 4,
    customerId: C[3],
    name: nameOf(C[3]) ?? "",
    source: "HOTLINE",
    status: "BOOKED",
  })
  addReservationHold(late, [T("B3")], null)
  late.lateWarnedAt = at("21:20")
  const soon = addReservation({
    bd,
    time: "21:20",
    party: 3,
    customerId: C[4],
    name: nameOf(C[4]) ?? "",
    source: "ZALO",
    status: "BOOKED",
    note: "Khách quen, thích bàn sát tường.",
  })
  addReservationHold(soon, [T("A5")], null)
  const noshow = addReservation({
    bd,
    time: "20:55",
    party: 6,
    customerId: C[5],
    name: nameOf(C[5]) ?? "",
    source: "FANPAGE",
    status: "BOOKED",
  })
  addReservationHold(noshow, [T("A6")], 1)
  noshow.lateWarnedAt = at("21:10")
  noshow.noShowWarnedAt = at("21:25")
  const later = addReservation({
    bd,
    time: "22:00",
    party: 4,
    customerId: C[6],
    name: nameOf(C[6]) ?? "",
    source: "SHAREHOLDER",
    status: "BOOKED",
  })
  addReservationHold(later, [T("B4")], null)
  const big = addReservation({
    bd,
    time: "22:30",
    party: 8,
    guestMix: { local: 2, russian: 4, european: 2, asian: 0, foreignUnknown: 0 },
    customerId: C[7],
    name: nameOf(C[7]) ?? "",
    source: "ZALO",
    status: "BOOKED",
    note: "Đoàn công ty, cần 2 bàn sát nhau.",
  })
  addReservationHold(big, [T("B21"), T("B22")], 3)
  const barRes = addReservation({
    bd,
    time: "22:15",
    party: 2,
    customerId: C[12],
    name: nameOf(C[12]) ?? "",
    source: "SOCIAL",
    status: "BOOKED",
  })
  addReservationHold(barRes, [B(16), B(17)], 7)

  // Booked without table ("Chờ phân bàn")
  addReservation({
    bd,
    time: "22:15",
    party: 2,
    customerId: C[8],
    name: nameOf(C[8]) ?? "",
    source: "HOTLINE",
    status: "BOOKED",
  })
  addReservation({
    bd,
    time: "23:30",
    party: 4,
    customerId: C[13],
    name: nameOf(C[13]) ?? "",
    source: "FANPAGE",
    status: "BOOKED",
  })
  // Cancelled tonight
  addReservation({
    bd,
    time: "20:30",
    party: 4,
    customerId: C[10],
    name: nameOf(C[10]) ?? "",
    source: "HOTLINE",
    status: "CANCELLED",
    closeReason: "CUSTOMER_REQUEST",
  })

  /* ---------- earlier turns tonight ----------
     A few tables that already served a party and were released, so the floor
     shows the turn badge, which only appears from the SECOND turn of the day. */
  const earlierTurn = (code: string, cust: number, guests: number, from: string, to: string) => {
    const v = addVisit({
      bd,
      origin: "WALK_IN",
      customerId: cust,
      name: nameOf(cust),
      guests,
      startedAt: at(from),
      endedAt: at(to),
      paid: true,
    })
    addAlloc({
      tableId: T(code),
      kind: "USAGE",
      visitId: v.id,
      startsAt: at(from),
      bd,
      releasedAt: at(to),
      reason: "GUEST_LEFT",
    })
  }
  earlierTurn("A3", C[2], 3, "17:30", "19:20")
  earlierTurn("B11", C[4], 4, "17:45", "19:40")
  earlierTurn("A2", C[6], 2, "18:00", "19:55")

  /* ---------- waitlist tonight ---------- */
  const addEntry = (p: Partial<WaitlistEntryRow> & { kind: "ADVANCE_RESERVATION" | "WALK_IN"; queuedAt: Date }) => {
    const id = allocId(db, "waitlist")
    db.waitlist.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      priorityClass: p.kind === "ADVANCE_RESERVATION" ? 1 : 2,
      reservationId: null,
      customerId: null,
      contactName: null,
      partySize: null,
      preferenceMode: "ANY",
      contactChannel: "IN_PERSON",
      businessDate: bd,
      status: "WAITING",
      claimedByUserId: null,
      claimedAt: null,
      claimExpiresAt: null,
      offeredAt: null,
      visitId: null,
      closedAt: null,
      closedByUserId: null,
      closeReasonCode: null,
      closeReasonNote: null,
      note: null,
      createdByUserId: 1,
      createdAt: p.queuedAt,
      version: 1,
      ...p,
    })
    return id
  }
  const addPref = (entryId: number, rank: number, p: { tableId?: number; zoneId?: number; combinationId?: number }) => {
    const id = allocId(db, "prefs")
    db.prefs.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      entryId,
      prefRank: rank,
      tableId: p.tableId ?? null,
      combinationId: p.combinationId ?? null,
      zoneId: p.zoneId ?? null,
      version: 1,
    })
  }

  // ADVANCE: booked guest waiting for a specific busy table (B3)
  const advRes = addReservation({
    bd,
    time: "23:00",
    party: 4,
    customerId: C[9],
    name: nameOf(C[9]) ?? "",
    source: "ZALO",
    status: "BOOKED",
  })
  const w1 = addEntry({
    kind: "ADVANCE_RESERVATION",
    reservationId: advRes.id,
    contactChannel: "ZALO_THREAD",
    preferenceMode: "PREFERRED_ONLY",
    queuedAt: at("18:40"),
  })
  addPref(w1, 1, { tableId: T("B3") })
  // ADVANCE: group of 6 wants zone B, being contacted by the other tablet
  const advRes2 = addReservation({
    bd,
    time: "22:00",
    party: 6,
    customerId: C[14],
    name: nameOf(C[14]) ?? "",
    source: "HOTLINE",
    status: "BOOKED",
  })
  const w2 = addEntry({
    kind: "ADVANCE_RESERVATION",
    reservationId: advRes2.id,
    contactChannel: "PHONE_CALLBACK",
    preferenceMode: "PREFERRED_FIRST",
    queuedAt: at("19:10"),
    status: "CONTACTING",
    claimedByUserId: 2,
    claimedAt: new Date(now.getTime() - 70_000),
    claimExpiresAt: new Date(now.getTime() + 230_000),
  })
  addPref(w2, 1, { zoneId: zoneId.B })
  // WALK_IN: in person, zone A preferred
  const w3 = addEntry({
    kind: "WALK_IN",
    contactName: "Nhóm áo xanh",
    partySize: 4,
    contactChannel: "IN_PERSON",
    preferenceMode: "PREFERRED_FIRST",
    queuedAt: at("21:12"),
    note: "Đứng chờ ở khu C.",
  })
  addPref(w3, 1, { zoneId: zoneId.A })
  // WALK_IN: accepted an offer, table A4 held with a 30' deadline
  const w4 = addEntry({
    kind: "WALK_IN",
    customerId: C[20],
    contactName: nameOf(C[20]),
    partySize: 2,
    contactChannel: "PHONE_CALLBACK",
    preferenceMode: "ANY",
    queuedAt: at("20:58"),
    status: "HOLD_ACTIVE",
    offeredAt: at("21:16"),
  })
  // WALK_IN: accepted, deadline passed -> "Quá hạn giữ"
  const w5 = addEntry({
    kind: "WALK_IN",
    contactName: "Anh Tuấn",
    partySize: 4,
    contactChannel: "ZALO_THREAD",
    preferenceMode: "ANY",
    queuedAt: at("20:41"),
    status: "HOLD_ACTIVE",
    offeredAt: at("20:52"),
  })
  // WALK_IN: plain waiting, any table
  addEntry({
    kind: "WALK_IN",
    contactName: "Chị mặc váy đỏ",
    partySize: 2,
    guestMix: { local: 1, russian: 0, european: 0, asian: 0, foreignUnknown: 1 },
    contactChannel: "IN_PERSON",
    preferenceMode: "ANY",
    queuedAt: at("21:24"),
  })

  const addOfferHold = (entryId: number, tables: number[], confirmed: Date) => {
    const id = allocId(db, "holds")
    db.holds.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      holdKind: "WAITLIST_OFFER",
      reservationId: null,
      waitlistEntryId: entryId,
      status: "ACTIVE",
      startsAt: confirmed,
      customerConfirmedAt: confirmed,
      deadlineAt: new Date(confirmed.getTime() + 30 * MS.MIN),
      deadlineBasis: "DEFAULT",
      defaultMinutesSnapshot: 30,
      deadlineSetByUserId: null,
      deadlineReason: null,
      deadlineWarnedAt: null,
      convertedAt: null,
      convertedVisitId: null,
      releasedAt: null,
      releasedByUserId: null,
      releaseReasonCode: null,
      releaseReasonNote: null,
      createdByUserId: 1,
      createdAt: confirmed,
      version: 1,
    })
    tables.forEach((t) => addAlloc({ tableId: t, kind: "HOLD", holdId: id, startsAt: confirmed, bd }))
    const attemptId = allocId(db, "attempts")
    db.attempts.set(attemptId, {
      id: attemptId,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      entryId,
      attemptNo: 1,
      attemptedByUserId: 1,
      channel: "ZALO_THREAD",
      startedAt: new Date(confirmed.getTime() - 2 * MS.MIN),
      endedAt: confirmed,
      outcome: "ACCEPTED",
      offeredTableIds: tables,
      note: null,
      version: 1,
    })
    return id
  }
  addOfferHold(w4, [T("A4")], at("21:16"))
  const overdueHold = addOfferHold(w5, [T("A1")], at("20:52"))
  const oh = db.holds.get(overdueHold)
  if (oh) oh.deadlineWarnedAt = at("21:22")

  // Contact attempt history for the CONTACTING entry
  {
    const id = allocId(db, "attempts")
    db.attempts.set(id, {
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      entryId: w2,
      attemptNo: 1,
      attemptedByUserId: 4,
      channel: "PHONE_BY_AUTHORIZED",
      startedAt: at("20:30"),
      endedAt: at("20:31"),
      outcome: "NO_ANSWER",
      offeredTableIds: null,
      note: null,
      version: 1,
    })
  }

  /* ---------- upcoming days (availability is per date, not current state) ---------- */
  const tomorrow = addDays(bd, 1)
  const t1 = addReservation({
    bd: tomorrow,
    time: "20:00",
    party: 4,
    customerId: C[15],
    name: nameOf(C[15]) ?? "",
    source: "HOTLINE",
    status: "BOOKED",
  })
  addReservationHold(t1, [T("B3")], null)
  const t2 = addReservation({
    bd: tomorrow,
    time: "21:00",
    party: 2,
    customerId: C[16],
    name: nameOf(C[16]) ?? "",
    source: "FANPAGE",
    status: "BOOKED",
  })
  addReservationHold(t2, [B(8), B(9)], 1)
  const t3 = addReservation({
    bd: tomorrow,
    time: "21:30",
    party: 7,
    customerId: C[17],
    name: nameOf(C[17]) ?? "",
    source: "ZALO",
    status: "BOOKED",
    note: "Đặt cọc qua Zalo.",
  })
  addReservationHold(t3, [T("B11"), T("B12")], 2)
  addReservation({
    bd: tomorrow,
    time: "22:00",
    party: 4,
    customerId: C[18],
    name: nameOf(C[18]) ?? "",
    source: "STAFF",
    status: "BOOKED",
  })
  const d2 = addReservation({
    bd: addDays(bd, 2),
    time: "20:30",
    party: 4,
    customerId: C[19],
    name: nameOf(C[19]) ?? "",
    source: "HOTLINE",
    status: "BOOKED",
  })
  addReservationHold(d2, [T("A3")], null)

  /* ---------- seeded activity log (other devices, not undoable from here) ---------- */
  const seedOp = (
    minutesAgo: number,
    userId: number,
    action: string,
    entityType: string,
    entityId: number,
    summary: string,
  ) => {
    const id = allocId(db, "ops")
    db.ops.push({
      id,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      changeSeq: 1100 + id,
      occurredAt: new Date(now.getTime() - minutesAgo * MS.MIN),
      actorKind: userId === 0 ? "SYSTEM" : "USER",
      actorUserId: userId === 0 ? null : userId,
      actorMembershipId: null,
      authSessionId: null,
      requestId: null,
      idempotencyKey: null,
      action,
      entityType,
      entityId,
      entityVersionBefore: null,
      entityVersionAfter: 1,
      changes: null,
      reasonCode: null,
      reasonNote: null,
      isUndoable: false,
      compensatesOperationId: null,
      summary,
      businessDate: bd,
      undo: [],
      compensatedBy: null,
    })
  }
  seedOp(152, 1, "CHECKED_IN", "reservation", 0, "Check-in A3 · 4 khách")
  seedOp(80, 2, "TABLE_MOVED", "visit", 0, "Đổi bàn A1 → A2")
  seedOp(38, 4, "HOLD_ACCEPTED", "waitlist_entry", w5, "Khách chờ nhận bàn A1 · giữ 30'")
  seedOp(22, 1, "WALKIN_SEATED", "visit", 0, "Walk-in B8 + B6 · 7 khách · ký hiệu Vuông")
  seedOp(14, 0, "RESERVATION_LATE_WARNING", "reservation", late.id, "B3 · booking 21:05 đến muộn 15'")
  seedOp(14, 1, "HOLD_ACCEPTED", "waitlist_entry", w4, "Khách chờ nhận bàn A4 · giữ 30'")
  seedOp(8, 0, "HOLD_DEADLINE_WARNING", "table_hold", overdueHold, "A1 · quá hạn giữ cho khách chờ")
  seedOp(5, 0, "RESERVATION_NO_SHOW_WARNING", "reservation", noshow.id, "A6 · booking 20:55 chưa đến sau 30'")

  return db
}

export interface SeededPaymentBillInput {
  tableSignature: string
  status: "SERVING" | "AWAITING_PAYMENT"
  pendingAt?: string
  requestedAt?: string
  /** Phục vụ báo tính tiền: "HH:mm" và tên. */
  billRequest?: { at: string; byName: string }
  waiterName: string
  lines: {
    orderRound: number
    roundTime: string
    roundBy: string
    name: string
    unit: string
    qty: number
    unitPriceVnd: number
    state: "SERVED" | "MAKING" | "CANCELLED"
    note?: string
  }[]
}

export function paymentTableSignature(tables: readonly string[]): string {
  return [...tables].sort().join(",")
}

/**
 * NA-45/46 temporary mock payment line fixtures attached 1:1 to real active visits
 * from `seedDb` by their initial table signature (no separate `s...` visit IDs).
 * Seeded visits without an entry here (e.g. BAR10+BAR11+BAR12) and newly created
 * visits intentionally have empty lines (honest no-mock-order state).
 */
export function seedPaymentBills(): SeededPaymentBillInput[] {
  const item = (
    orderRound: number,
    roundTime: string,
    roundBy: string,
    qty: number,
    name: string,
    unit: string,
    unitPriceVnd: number,
    state: "SERVED" | "MAKING" | "CANCELLED" = "SERVED",
    note?: string,
  ) => ({
    orderRound,
    roundTime,
    roundBy,
    name,
    unit,
    qty,
    unitPriceVnd,
    state,
    note,
  })

  return [
    {
      tableSignature: paymentTableSignature(["A3"]),
      status: "SERVING",
      waiterName: "Minh",
      lines: [
        item(1, "19:08", "Minh", 2, "Tiger Crystal", "Chai 330ml", 42_800),
        item(1, "19:08", "Minh", 1, "Khoai tây lắc phô mai", "Đĩa", 69_000, "SERVED", "Ít muối"),
        item(2, "20:15", "Minh", 1, "Mojito", "Ly", 55_000, "MAKING", "Ít đá"),
        item(2, "20:15", "Minh", 1, "Margarita", "Ly", 120_000, "CANCELLED", "Khách đổi món"),
      ],
    },
    {
      tableSignature: paymentTableSignature(["B11", "B12"]),
      status: "AWAITING_PAYMENT",
      pendingAt: "21:31",
      waiterName: "Minh",
      lines: [
        item(1, "19:38", "Minh", 1, "Chivas 18", "Chai 700ml", 2_150_000),
        item(1, "19:38", "Minh", 1, "Trái cây thập cẩm", "Đĩa lớn", 189_000),
        item(1, "19:38", "Minh", 6, "Coca-Cola", "Lon", 25_000),
        item(2, "20:10", "Minh", 2, "Khô bò", "Đĩa", 99_000),
        item(3, "20:55", "Hà", 4, "Nước suối", "Chai", 20_000),
        item(3, "20:55", "Hà", 1, "Tháp bia Heineken", "Tháp 3L", 450_000, "CANCELLED", "Hết bia tháp"),
      ],
    },
    {
      tableSignature: paymentTableSignature(["B6", "B8"]),
      status: "SERVING",
      requestedAt: "21:38",
      waiterName: "Hà",
      lines: [
        item(1, "21:12", "Hà", 3, "Heineken", "Chai 330ml", 38_000),
        item(1, "21:12", "Hà", 1, "Mực chiên giòn", "Đĩa", 129_000),
        item(2, "21:30", "Hà", 2, "Heineken", "Chai 330ml", 38_000),
      ],
    },
    {
      tableSignature: paymentTableSignature([barSeatCode(1)]),
      status: "SERVING",
      waiterName: "Khoa",
      lines: [
        item(1, "20:49", "Khoa", 1, "Old Fashioned", "Ly", 165_000),
        item(1, "20:49", "Khoa", 1, "Đậu phộng rang", "Đĩa", 35_000),
      ],
    },
    {
      tableSignature: paymentTableSignature(["A2"]),
      status: "SERVING",
      billRequest: { at: "21:40", byName: "Minh" },
      waiterName: "Minh",
      lines: [
        item(1, "20:14", "Minh", 2, "Tiger Crystal", "Chai 330ml", 42_800),
        item(1, "20:14", "Minh", 1, "Khô bò", "Đĩa", 99_000),
      ],
    },
    {
      tableSignature: paymentTableSignature([barSeatCode(5), barSeatCode(6)]),
      status: "SERVING",
      waiterName: "Khoa",
      lines: [
        item(1, "20:06", "Khoa", 2, "Mojito", "Ly", 55_000),
        item(1, "20:06", "Khoa", 1, "Khoai tây lắc phô mai", "Đĩa", 69_000),
      ],
    },
  ]
}
