import type { BookingSourceCode, VisitOrigin } from "@/domain/enums"
import type {
  BillRequestView,
  Catalog,
  ClaimView,
  FloorState,
  FloorTableState,
  TableLiveState,
  TableSessionView,
  WaiterVisitPhase,
} from "@/domain/models"
import { layoutFor, layoutTableGeometry, ZONES } from "@/domain/venue-layout"
import { businessDateOf, type BusinessDate } from "@/lib/time"
import { ApiError } from "../contracts"
import type { GuestMix } from "@/domain/guest-mix"
import type { SessionNo } from "@/domain/models"
import type { SocialView } from "@/domain/social"

const sourceCodes = ["HOTLINE", "FANPAGE", "ZALO", "SHAREHOLDER", "STAFF", "SOCIAL", "OTHER"] as const
const visitOrigins = ["RESERVATION", "WALK_IN", "WAITLIST"] as const

export interface BackendCatalog {
  venue: Catalog["venue"]
  zones: Array<Omit<Catalog["zones"][number], "code"> & { code: string }>
  tables: Array<{
    id: number
    version: number
    code: string
    displayName: string
    zoneId: number
    zoneCode: string
    kind: "TABLE" | "BAR_SEAT"
    capacity: number
    seqNo: number | null
    isSpare: boolean
    status: "ACTIVE" | "OUT_OF_SERVICE"
    x: number | null
    y: number | null
    width: number | null
    height: number | null
  }>
  combinations: Array<Omit<Catalog["combinations"][number], "pendingConfirmation">>
}

export interface BackendFloorGroup {
  id: number
  version?: number
  name?: string
  zoneId?: number
  totalSeats?: number
  displayState?: BackendDisplayState
  isOutOfService?: boolean
  claim?: BackendFloorClaimProjection | null
  seatedTurnCount?: number
  completedTurnCount?: number
  currentTurnNo?: number | null
  businessDate?: BusinessDate
  symbolNo: number
  displayCode?: string
  tableIds: number[]
}

export type BackendDisplayState =
  "EMPTY" | "BOOKED" | "UPCOMING" | "CONTACTED" | "LATE" | "LATE_CONFIRMED" | "NO_SHOW" | "IN_USE" | "OUT_OF_SERVICE"

/** Một phiên của bàn, đúng hình dạng máy chủ gửi (feedback 04/12/2026). */
export interface BackendFloorSessionProjection {
  sessionNo: SessionNo
  kind: "RESERVATION" | "VISIT" | "WAITLIST_HOLD"
  displayState: BackendDisplayState
  arrivalPhase: BackendFloorTableProjection["arrivalPhase"]
  guestName?: string
  partySize: number
  guestMix?: GuestMix | null
  /**
   * Chuỗi ISO trên dây. Bộ `revive` của HTTP client chỉ đổi các khoá kết thúc bằng `At` sang Date,
   * nên `arrivalTime` tới đây vẫn là chuỗi — `sessionArrivalAt` đổi nó.
   */
  arrivalTime: Date | string
  reservationId: number | null
  visitId: number | null
  holdId: number | null
  version: number
  /** Feedback 05/12/2026: chỗ giữ đầy đủ của phiên, để cửa sổ bàn chuyển hẳn sang phiên được bấm. */
  minutesLate?: number
  claim?: BackendFloorClaimProjection
}

/**
 * Lỗi 05/12/2026 "Không kiểm tra được bàn" (INVALID_BACKEND_DATE): `validDate` đòi Date, còn
 * `arrivalTime` của phiên đến dưới dạng chuỗi. Mọi bàn có booking làm cả phép chiếu sơ đồ hỏng:
 * ô bàn không hiện booking (C5 trống dù text có) và form đặt bàn không kiểm tra được bàn.
 */
function sessionArrivalAt(value: Date | string): Date {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : (value as Date)
}

export interface BackendFloorClaimProjection {
  kind: "RESERVATION" | "VISIT" | "WAITLIST_HOLD"
  /** Vắng mặt ở các phép chiếu chưa mang phiên; đọc như phiên 1. */
  sessionNo?: SessionNo
  reservationId: number | null
  visitId: number | null
  waitlistEntryId: number | null
  /** 14/12/2026: phiên bản booking của chỗ giữ từ Bàn chờ (xem `ClaimView.reservationVersion`). */
  reservationVersion?: number | null
  holdId: number | null
  /**
   * Vắng mặt trong phép chiếu của Phục vụ (`GET /tables/service`): máy chủ
   * không gửi tên khách cho vai đó. `undefined` ở đây nghĩa là "endpoint này
   * không mang dữ liệu khách", không phải "khách chưa có tên".
   */
  guestName?: string
  phoneLast3?: string | null
  customerId?: number | null
  partySize: number
  /** Vắng mặt trong phép chiếu của Phục vụ. */
  guestMix?: GuestMix | null
  turnNo: number | null
  flags: Array<"BIRTHDAY" | "NEW" | "RETURNING">
  groupId: number | null
  groupDisplayCode: string | null
  groupMemberTableIds: number[]
  startsAt: Date
  deadlineAt: Date | null
  holdOverdue: boolean
  paid: boolean
  origin: string | null
  sourceCode: string | null
  version: number
  lateConfirmedAt?: Date | null
  canCall?: boolean
  reservedExpectedAt?: Date | null
  contactedAt?: Date | null
  contactStatus?: ClaimView["contactStatus"]
  iconKeys?: string[]
  honorific?: ClaimView["honorific"]
  /** 20/12/2026: tag phụ (cổ đông / nhân viên). Vắng ở sơ đồ Phục vụ. */
  referrers?: ClaimView["referrers"]
  /** 29/12/2026: ghi chú đã che SĐT. Sơ đồ Phục vụ chỉ có ở bàn đang ngồi. */
  note?: string | null
}

export interface BackendFloorTableProjection {
  tableId: number
  seatedTurnCount?: number
  claimOwner?: "GROUP" | "TABLE" | null
  isOutOfService?: boolean
  tableCode: string
  catalogStatus: "ACTIVE" | "OUT_OF_SERVICE"
  isSpare: boolean
  displayState: BackendDisplayState
  arrivalPhase: "SCHEDULED" | "ARRIVING" | "WAITING" | "LATE" | "LATE_CONFIRMED" | "NO_SHOW" | null
  arrivalTime: Date | null
  minutesLate: number
  claim: BackendFloorClaimProjection | null
  /** Rỗng trong phép chiếu của Phục vụ: phiên là lịch đặt bàn, không phải việc của Phục vụ. */
  sessions?: BackendFloorSessionProjection[]
  groupId: number | null
  groupDisplayCode: string | null
  groupMemberTableIds: number[]
  staleFromPreviousDay: boolean
  /**
   * Chỉ `GET /tables/service` (phép chiếu của Phục vụ) gửi trường này. Vắng
   * mặt ở `GET /tables`, nên nó là tuỳ chọn chứ không phải nullable bắt buộc.
   */
  waiterPhase?: WaiterVisitPhase | null
  /**
   * Chỉ `GET /tables/service`: giờ đặt sớm nhất của bàn (chỉ giờ, không kèm khách). Bộ `revive` đổi
   * khoá kết thúc bằng `At` thành Date. Vắng ở `GET /tables`.
   */
  nextBookingAt?: Date | null
  /** Chỉ `GET /tables/service`: ai báo tính tiền và lúc nào. Máy chủ cũ không gửi. */
  billRequest?: BillRequestView | null
  /** Đợt 4, chỉ `GET /tables/service`: đơn chờ leader và phục vụ phụ trách bàn. Máy chủ cũ không gửi. */
  pendingOrderCount?: number
  oldestPendingAt?: Date | null
  assignee?: { membershipId: number; name: string } | null
}

export interface BackendFloorProjection {
  businessDate: string
  serverNow: string
  changeSeq: string
  tables: BackendFloorTableProjection[]
  groups: BackendFloorGroup[]
  social?: SocialView | null
}

export interface BackendSource {
  code: string
  name: string
}

export interface BackendTableState {
  id: number
  code: string
  state: "AVAILABLE" | "RESERVED" | "IN_USE" | "OUT_OF_SERVICE"
  isBackup: boolean
  staleFromPreviousDay?: boolean
  allocationBusinessDate?: string | null
  activeVisit: {
    id: number
    version: number
    tableCodes: string[]
    displayName: string
    phoneLast3: string | null
    guestCount: number
    startedAt: Date
    origin: string
    paid: boolean
    note: string | null
  } | null
}

export interface BackendBooking {
  id: number
  guestName: string
  phoneLast3: string | null
  partySize: number
  expectedAt: Date
  businessDate: string
  status: "BOOKED" | "CHECKED_IN" | "CANCELLED" | "NO_SHOW"
  sourceCode: string
  tableCodes: string[]
  note: string | null
  version: number
  displayStatus: "UPCOMING" | "WAITING" | "LATE" | "NO_SHOW" | "CHECKED_IN" | "CANCELLED"
  minutesLate: number
}

function contractError(code: string, message: string): never {
  throw new ApiError(502, code, message)
}

function includes<T extends string>(values: readonly T[], value: string): value is T {
  return values.includes(value as T)
}

function validDate(value: Date, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    contractError("INVALID_BACKEND_DATE", `Backend trả về ${field} không hợp lệ.`)
  }
  return value
}

/**
 * `knownZones`: mã khu có trên sơ đồ của cơ sở đang build (kế hoạch 3 cơ sở). Catalog
 * mang khu ngoài sơ đồ nghĩa là bản web và API lệch cơ sở — báo lỗi rõ thay vì vẽ sai.
 */
export function mapCatalog(
  payload: BackendCatalog,
  sources: BackendSource[],
  knownZones: readonly string[] = ZONES.map((zone) => zone.code),
): Catalog {
  const zones = payload.zones.map((zone) => {
    if (!knownZones.includes(zone.code)) {
      contractError("UNSUPPORTED_ZONE_CODE", `Floor Map chưa hỗ trợ mã khu '${zone.code}'.`)
    }
    return { ...zone, code: zone.code }
  })

  const layout = layoutFor(payload.tables.map((table) => table.code))
  const tables = payload.tables.map((table) => {
    if (!knownZones.includes(table.zoneCode)) {
      contractError("UNSUPPORTED_ZONE_CODE", `Bàn ${table.code} thuộc mã khu chưa được hỗ trợ '${table.zoneCode}'.`)
    }
    if (table.x === null || table.y === null || table.width === null || table.height === null) {
      contractError("CATALOG_GEOMETRY_MISSING", `Bàn ${table.code} thiếu vị trí hoặc kích thước trong database.`)
    }
    return {
      id: table.id,
      version: table.version,
      code: table.code,
      displayName: table.displayName,
      zoneId: table.zoneId,
      zoneCode: table.zoneCode,
      kind: table.kind,
      capacity: table.capacity,
      seqNo: table.seqNo,
      isSpare: table.isSpare,
      status: table.status,
      x: table.x,
      y: table.y,
      w: table.width,
      h: table.height,
      // MID9, Blank: file sơ đồ thắng database, để bàn luôn thẳng với Bếp mở / quầy.
      ...layoutTableGeometry(table.code, layout),
      // Chair orientation is intentionally omitted: the schema does not store it.
      seating: table.kind === "BAR_SEAT" ? ("bar" as const) : undefined,
    }
  })

  return {
    venue: payload.venue,
    zones,
    tables,
    combinations: payload.combinations.map((combination) => ({ ...combination, pendingConfirmation: null })),
    sources: sources.map((source) => {
      if (!includes(sourceCodes, source.code)) {
        contractError("UNSUPPORTED_BOOKING_SOURCE", `Backend trả về nguồn booking chưa được hỗ trợ '${source.code}'.`)
      }
      return { id: null, code: source.code, name: source.name }
    }),
  }
}

function bookingClaim(booking: BackendBooking, tableIds: number[], group?: BackendFloorGroup): ClaimView {
  if (!includes(sourceCodes, booking.sourceCode)) {
    contractError("UNSUPPORTED_BOOKING_SOURCE", `Booking #${booking.id} có sourceCode không được hỗ trợ.`)
  }
  return {
    kind: "reservation",
    visitId: null,
    reservationId: booking.id,
    waitlistEntryId: null,
    holdId: null,
    displayName: booking.guestName,
    phoneLast3: booking.phoneLast3,
    partySize: booking.partySize,
    startsAt: validDate(booking.expectedAt, `expectedAt của booking #${booking.id}`),
    deadlineAt: null,
    paid: false,
    origin: null,
    tableIds,
    groupId: group?.id ?? null,
    symbolNo: group?.symbolNo ?? null,
    warning: booking.displayStatus === "LATE" ? "late" : booking.displayStatus === "NO_SHOW" ? "noshow" : null,
    minutesLate: booking.minutesLate,
    sourceCode: booking.sourceCode as BookingSourceCode,
    note: booking.note,
    version: booking.version,
  }
}

function visitClaim(table: BackendTableState, tableIds: number[], group?: BackendFloorGroup): ClaimView | null {
  const visit = table.activeVisit
  if (!visit) return null
  if (!includes(visitOrigins, visit.origin)) {
    contractError("UNSUPPORTED_VISIT_ORIGIN", `Visit #${visit.id} có origin không được hỗ trợ.`)
  }
  return {
    kind: "visit",
    visitId: visit.id,
    reservationId: null,
    waitlistEntryId: null,
    holdId: null,
    displayName: visit.displayName,
    phoneLast3: visit.phoneLast3,
    partySize: visit.guestCount,
    startsAt: validDate(visit.startedAt, `startedAt của visit #${visit.id}`),
    deadlineAt: null,
    paid: visit.paid,
    origin: visit.origin as VisitOrigin,
    tableIds,
    groupId: group?.id ?? null,
    symbolNo: group?.symbolNo ?? null,
    warning: null,
    minutesLate: 0,
    sourceCode: null,
    note: visit.note,
    version: visit.version,
  }
}

function tableState(table: BackendTableState, booking: BackendBooking | undefined): TableLiveState {
  if (table.state === "OUT_OF_SERVICE") return "oos"
  if (table.state === "IN_USE") return "seated"
  if (table.state === "RESERVED") {
    if (booking?.displayStatus === "LATE") return "late"
    if (booking?.displayStatus === "NO_SHOW") return "noshow"
    return "reserved"
  }
  return table.isBackup ? "spare" : "free"
}

export function mapFloorState(
  at: Date,
  businessDate: BusinessDate,
  tables: BackendTableState[],
  bookings: BackendBooking[],
  catalog: Catalog,
  groups: BackendFloorGroup[] = [],
): FloorState {
  const tableIdByCode = new Map(catalog.tables.map((table) => [table.code, table.id]))
  const bookingByTableCode = new Map<string, BackendBooking>()
  const groupByTableId = new Map(groups.flatMap((group) => group.tableIds.map((tableId) => [tableId, group] as const)))
  for (const booking of bookings) {
    if (booking.status !== "BOOKED") continue
    for (const code of booking.tableCodes) bookingByTableCode.set(code, booking)
  }

  const states: FloorTableState[] = tables.map((table) => {
    const booking = bookingByTableCode.get(table.code)
    const visitTableIds =
      table.activeVisit?.tableCodes
        .map((code) => tableIdByCode.get(code))
        .filter((id): id is number => id !== undefined) ?? []
    const bookingTableIds =
      booking?.tableCodes.map((code) => tableIdByCode.get(code)).filter((id): id is number => id !== undefined) ?? []
    const group = groupByTableId.get(table.id)
    return {
      tableId: table.id,
      // Prefer the allocation projection: startedAt can belong to a different
      // business date. The fallback supports older servers during rollout.
      staleFromPreviousDay:
        table.staleFromPreviousDay ??
        (table.allocationBusinessDate
          ? table.allocationBusinessDate < businessDate
          : Boolean(table.activeVisit && businessDateOf(table.activeVisit.startedAt) < businessDate)),
      state: tableState(table, booking),
      claim:
        table.state === "IN_USE"
          ? visitClaim(table, visitTableIds, group)
          : table.state === "RESERVED" && booking
            ? bookingClaim(booking, bookingTableIds, group)
            : null,
    }
  })

  return {
    at,
    businessDate,
    tables: states,
    groups: groups.map(({ id, symbolNo, displayCode, tableIds }) => ({ id, symbolNo, displayCode, tableIds })),
    changeSeq: catalog.venue.changeSeq,
  }
}

export function projectionState(
  table: Pick<BackendFloorTableProjection, "displayState" | "isOutOfService" | "claim" | "isSpare">,
): TableLiveState {
  if (table.isOutOfService || table.displayState === "OUT_OF_SERVICE") return "oos"
  if (table.displayState === "IN_USE") return "seated"
  if (table.claim?.kind === "WAITLIST_HOLD") return table.claim.holdOverdue ? "hold_overdue" : "hold"
  if (table.displayState === "LATE") return "late"
  if (table.displayState === "LATE_CONFIRMED") return "late_confirmed"
  if (table.displayState === "NO_SHOW") return "noshow"
  if (table.displayState === "UPCOMING") return "upcoming"
  if (table.displayState === "CONTACTED") return "upcoming"
  if (table.displayState === "BOOKED") return "reserved"
  return table.isSpare ? "spare" : "free"
}

function projectionClaim(
  table: Pick<BackendFloorTableProjection, "tableId" | "tableCode" | "displayState" | "claim" | "minutesLate">,
  group?: BackendFloorGroup,
): ClaimView | null {
  const claim = table.claim
  if (!claim) return null
  if (claim.origin !== null && !includes(visitOrigins, claim.origin)) {
    contractError("UNSUPPORTED_VISIT_ORIGIN", `Visit #${claim.visitId ?? "?"} có origin không được hỗ trợ.`)
  }
  if (claim.sourceCode !== null && !includes(sourceCodes, claim.sourceCode)) {
    contractError("UNSUPPORTED_BOOKING_SOURCE", `Claim của bàn ${table.tableCode} có sourceCode không được hỗ trợ.`)
  }
  const tableIds = claim.groupMemberTableIds.length ? claim.groupMemberTableIds : [table.tableId]
  return {
    kind: claimKindOf(claim.kind),
    visitId: claim.visitId,
    reservationId: claim.reservationId,
    waitlistEntryId: claim.waitlistEntryId,
    ...(claim.reservationVersion == null ? {} : { reservationVersion: claim.reservationVersion }),
    holdId: claim.holdId,
    displayName: claim.guestName ?? "",
    phoneLast3: claim.phoneLast3 ?? null,
    ...(claim.customerId === undefined ? {} : { customerId: claim.customerId }),
    partySize: claim.partySize,
    guestMix: claim.guestMix ?? null,
    startsAt: validDate(claim.startsAt, `startsAt của bàn ${table.tableCode}`),
    deadlineAt: claim.deadlineAt === null ? null : validDate(claim.deadlineAt, `deadlineAt của bàn ${table.tableCode}`),
    paid: claim.paid,
    origin: claim.origin as VisitOrigin | null,
    tableIds,
    groupId: claim.groupId,
    symbolNo: group?.symbolNo ?? null,
    groupDisplayCode: claim.groupDisplayCode,
    turnNo: claim.turnNo,
    flags: [...claim.flags],
    warning: table.displayState === "LATE" ? "late" : table.displayState === "NO_SHOW" ? "noshow" : null,
    minutesLate: table.minutesLate,
    sourceCode: claim.sourceCode as BookingSourceCode | null,
    // 29/12/2026: máy chủ đã che SĐT trong ghi chú; máy chủ cũ chưa gửi thì coi như không có.
    note: claim.note ?? null,
    version: claim.version,
    lateConfirmedAt: claim.lateConfirmedAt ?? null,
    canCall: claim.canCall ?? false,
    ...(claim.reservedExpectedAt === undefined
      ? {}
      : {
          reservedExpectedAt:
            claim.reservedExpectedAt === null ? null : validDate(claim.reservedExpectedAt, "reservedExpectedAt"),
        }),
    ...(claim.contactedAt === undefined
      ? {}
      : {
          contactedAt: claim.contactedAt === null ? null : validDate(claim.contactedAt, "contactedAt"),
        }),
    ...(claim.contactStatus === undefined ? {} : { contactStatus: claim.contactStatus }),
    ...(claim.iconKeys === undefined ? {} : { iconKeys: [...claim.iconKeys] }),
    ...(claim.honorific === undefined ? {} : { honorific: claim.honorific }),
    ...(claim.sessionNo === undefined ? {} : { sessionNo: claim.sessionNo }),
    ...(claim.referrers === undefined ? {} : { referrers: claim.referrers.map((item) => ({ ...item })) }),
  }
}

function claimKindOf(kind: BackendFloorClaimProjection["kind"]): ClaimView["kind"] {
  return kind === "VISIT" ? "visit" : kind === "WAITLIST_HOLD" ? "waitlist_hold" : "reservation"
}

/**
 * Các phiên của một bàn.
 *
 * Trạng thái của từng phiên đi qua ĐÚNG `projectionState` mà ô bàn dùng, nên icon phiên và ô bàn
 * không thể lệch màu. Phiên không mang tên khách (sơ đồ Phục vụ) đọc ra tên trung tính.
 */
function projectionSessions(
  table: Pick<BackendFloorTableProjection, "tableId" | "tableCode" | "sessions" | "isSpare">,
  groupsById?: ReadonlyMap<number, BackendFloorGroup>,
): TableSessionView[] | undefined {
  if (table.sessions === undefined) return undefined
  return table.sessions.map((session) => ({
    ...(session.claim
      ? {
          claim: projectionClaim(
            {
              tableId: table.tableId,
              tableCode: table.tableCode,
              displayState: session.displayState,
              claim: session.claim,
              minutesLate: session.minutesLate ?? 0,
            },
            session.claim.groupId === null ? undefined : groupsById?.get(session.claim.groupId),
          )!,
        }
      : {}),
    sessionNo: session.sessionNo,
    kind: claimKindOf(session.kind),
    state: projectionState({
      displayState: session.displayState,
      isSpare: table.isSpare,
      claim: { kind: session.kind, holdOverdue: false } as BackendFloorClaimProjection,
    }),
    displayName: session.guestName ?? "Khách",
    partySize: session.partySize,
    guestMix: session.guestMix ?? null,
    arrivalAt: validDate(
      sessionArrivalAt(session.arrivalTime),
      `arrivalTime của phiên ${session.sessionNo} bàn ${table.tableCode}`,
    ),
    reservationId: session.reservationId,
    visitId: session.visitId,
    version: session.version,
  }))
}

function safeChangeSequence(value: string): number {
  if (!/^\d+$/.test(value)) contractError("INVALID_CHANGE_SEQUENCE", "Backend trả về changeSeq không hợp lệ.")
  const sequence = Number(value)
  if (!Number.isSafeInteger(sequence))
    contractError("UNSAFE_CHANGE_SEQUENCE", "changeSeq vượt giới hạn an toàn của trình duyệt.")
  return sequence
}

type GroupRef = { groupId: number | null; groupDisplayCode: string | null; groupMemberTableIds: number[] }

function withoutGroup<T extends GroupRef>(ref: T): T {
  return { ...ref, groupId: null, groupDisplayCode: null, groupMemberTableIds: [] }
}

/**
 * HF-1412 (sự cố 14/12/2026): bàn mang mã một nhóm không có, hoặc nhóm không chứa bàn đó (ghế bar 18 mang mã
 * cụm G17 = ghế 19+20). Trước đây cả sơ đồ bị từ chối (INCONSISTENT_FLOOR_GROUP) và Lễ tân thấy mất hết booking.
 * Giờ chỉ bàn đó hiện như bàn đơn — khách/booking của nó vẫn hiện — và lỗi được ghi ra console để còn sửa dữ liệu.
 */
function detachInconsistentGroup(
  table: BackendFloorTableProjection,
  groupsById: ReadonlyMap<number, BackendFloorGroup>,
): BackendFloorTableProjection {
  // Báo cáo 15/12/2026: xét từng mã nhóm riêng — của bàn, của claim và của TỪNG phiên. Trước đây chỉ xét khi
  // bàn mang mã nhóm lệch, nên phiên 2–5 mang mã một cụm không chứa bàn này vẫn lọt qua khi phiên 1 bình thường.
  const consistent = (ref: GroupRef): boolean => {
    if (ref.groupId === null) return true
    const group = groupsById.get(ref.groupId)
    return Boolean(group && group.tableIds.includes(table.tableId))
  }
  const tableGroup = table.groupId === null ? undefined : groupsById.get(table.groupId)
  const tableOk =
    table.groupId === null ||
    Boolean(tableGroup && tableGroup.displayCode === table.groupDisplayCode && consistent(table))
  const claimOk = !table.claim || consistent(table.claim)
  const sessionsOk = (table.sessions ?? []).every((session) => !session.claim || consistent(session.claim))
  if (tableOk && claimOk && sessionsOk) return table
  console.warn(
    `[floor] Nhóm của bàn ${table.tableCode} không nhất quán (nhóm #${table.groupId}); hiển thị như bàn đơn.`,
  )
  // Mã nhóm lệch của bàn kéo theo claim / phiên cùng mã, như trước.
  const strayGroupId = tableOk ? null : table.groupId
  const fix = <T extends GroupRef>(ref: T): T =>
    (strayGroupId !== null && ref.groupId === strayGroupId) || !consistent(ref) ? withoutGroup(ref) : ref
  return {
    ...(tableOk ? table : withoutGroup(table)),
    claim: table.claim ? fix(table.claim) : table.claim,
    ...(table.sessions === undefined
      ? {}
      : {
          sessions: table.sessions.map((session) =>
            session.claim ? { ...session, claim: fix(session.claim) } : session,
          ),
        }),
  }
}

/** Maps only server-derived projection fields; no browser clock or booking-list inference is used. */
export function mapFloorProjection(payload: BackendFloorProjection, catalog: Catalog): FloorState {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.businessDate)) {
    contractError("INVALID_BUSINESS_DATE", "Backend trả về businessDate không hợp lệ.")
  }
  const serverNow = new Date(payload.serverNow)
  if (Number.isNaN(serverNow.getTime())) contractError("INVALID_SERVER_NOW", "Backend trả về serverNow không hợp lệ.")
  const catalogIds = new Set(catalog.tables.map((table) => table.id))
  const groupsById = new Map(payload.groups.map((group) => [group.id, group]))
  const seenTableIds = new Set<number>()
  const tables = payload.tables.map((rawTable): FloorTableState => {
    if (!catalogIds.has(rawTable.tableId))
      contractError("UNKNOWN_TABLE", `Projection chứa bàn lạ #${rawTable.tableId}.`)
    if (seenTableIds.has(rawTable.tableId)) contractError("DUPLICATE_TABLE", `Projection lặp bàn #${rawTable.tableId}.`)
    seenTableIds.add(rawTable.tableId)
    const table = detachInconsistentGroup(rawTable, groupsById)
    return {
      tableId: table.tableId,
      state: projectionState(table),
      ...(table.seatedTurnCount === undefined ? {} : { seatedTurnCount: table.seatedTurnCount }),
      ...(table.claimOwner === undefined ? {} : { claimOwner: table.claimOwner }),
      claim: projectionClaim(table, table.claim?.groupId == null ? undefined : groupsById.get(table.claim.groupId)),
      ...(table.sessions === undefined ? {} : { sessions: projectionSessions(table, groupsById) ?? [] }),
      staleFromPreviousDay: Boolean(table.staleFromPreviousDay),
      ...(table.waiterPhase === undefined ? {} : { waiterPhase: table.waiterPhase }),
      ...(table.nextBookingAt === undefined ? {} : { nextBookingAt: table.nextBookingAt }),
      ...(table.billRequest === undefined ? {} : { billRequest: table.billRequest }),
      ...(table.pendingOrderCount === undefined ? {} : { pendingOrderCount: table.pendingOrderCount }),
      ...(table.oldestPendingAt === undefined ? {} : { oldestPendingAt: table.oldestPendingAt }),
      ...(table.assignee === undefined ? {} : { assignee: table.assignee }),
    }
  })
  return {
    at: serverNow,
    businessDate: payload.businessDate as BusinessDate,
    tables,
    ...(payload.social === undefined ? {} : { social: payload.social }),
    groups: payload.groups.map((group) => {
      const { claim, displayState } = group
      return {
        id: group.id,
        symbolNo: group.symbolNo,
        displayCode: group.displayCode,
        ...(group.version === undefined ? {} : { version: group.version }),
        ...(group.name === undefined ? {} : { name: group.name }),
        ...(group.zoneId === undefined ? {} : { zoneId: group.zoneId }),
        ...(group.totalSeats === undefined ? {} : { totalSeats: group.totalSeats }),
        ...(group.isOutOfService === undefined ? {} : { isOutOfService: group.isOutOfService }),
        ...(group.seatedTurnCount === undefined ? {} : { seatedTurnCount: group.seatedTurnCount }),
        ...(group.completedTurnCount === undefined ? {} : { completedTurnCount: group.completedTurnCount }),
        ...(group.currentTurnNo === undefined ? {} : { currentTurnNo: group.currentTurnNo }),
        ...(group.businessDate === undefined ? {} : { businessDate: group.businessDate }),
        tableIds: [...group.tableIds],
        ...(group.displayState === undefined
          ? {}
          : {
              state: projectionState({
                displayState: group.displayState,
                isOutOfService: group.isOutOfService,
                claim: claim ?? null,
                isSpare: false,
              }),
            }),
        ...(claim === undefined
          ? {}
          : {
              claim: projectionClaim(
                {
                  tableId: group.tableIds[0],
                  tableCode: group.displayCode ?? String(group.id),
                  claim,
                  displayState: displayState ?? "EMPTY",
                  minutesLate: group.claim?.reservedExpectedAt
                    ? Math.max(0, Math.floor((serverNow.getTime() - group.claim.reservedExpectedAt.getTime()) / 60_000))
                    : 0,
                },
                claim?.groupId == null ? undefined : groupsById.get(claim.groupId),
              ),
            }),
      }
    }),
    changeSeq: safeChangeSequence(payload.changeSeq),
  }
}
