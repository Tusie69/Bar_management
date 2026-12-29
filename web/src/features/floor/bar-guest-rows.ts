import type { ClaimView, FloorGroup, FloorTableState, TableLiveState, TableView } from "@/domain/models"
import { BAR_GUEST_LIST_BOUNDS } from "@/domain/venue-layout"
import { countPhoneDigits } from "@/domain/phone-shape"
import { fmtTime } from "@/lib/time"

/** 12/12/2026: Khách sự kiện — icon key `event` của booking (cột `is_event_guest`). */
export function isEventGuestToken(raw: string): boolean {
  const k = raw.trim().toLowerCase()
  return (
    k === "event" ||
    k === "event_guest" ||
    k === "khách sự kiện" ||
    k === "khach su kien" ||
    k === "sự kiện" ||
    k === "su kien"
  )
}

export interface BarGuestRowIcons {
  cake?: boolean
  vip?: boolean
  /** 12/12/2026: khách cổ đông. */
  shareholder?: boolean
  /** 12/12/2026: khách được áp dụng sự kiện. */
  event?: boolean
  returning?: boolean
  newGuest?: boolean
  pin?: boolean
}

export interface BarGuestRow {
  bookingKey: string
  seatNumbers: number[]
  seatsLabel: string
  time: string | null
  /**
   * Time the party sat down, for a row that has no booked time (walk-ins).
   * The mockup wants a time on every row; this keeps that promise without
   * passing an entry time off as a booking time, which `time` must never do.
   */
  seatedTime: string | null
  partySize: number
  guestName: string
  /**
   * Feedback 04/12/2026 (a Hưng): ba số cuối SĐT, để Lễ tân phân biệt hai khách trùng tên.
   *
   * `null` khi không có số, và cũng `null` khi tên khách bị che — đi theo đúng điều kiện của
   * `guestName`, nên view read-only của Admin không thấy đuôi số ở dòng đã che tên.
   */
  phoneLast3: string | null
  state: TableLiveState
  icons: BarGuestRowIcons
  /** 29/12/2026: ghế đầu tiên của khách, để mở ghi chú; `note` là `null` khi trống. */
  tableId?: number
  note?: string | null
}

export interface BuildBarGuestRowsOptions {
  tables: TableView[]
  states?: Map<number, FloorTableState> | FloorTableState[] | null
  groups?: FloorGroup[] | null
  /** Omit customer names in read-only admin projections without mutating source objects. */
  hideGuestNames?: boolean
  /** Suppress phone-shaped guest names in read-only admin projections without altering Reception rows. */
  maskPhoneNames?: boolean
}

/**
 * Khung khách quầy bar trong hệ toạ độ sơ đồ.
 *
 * a Luân 05/12/2026: bỏ hẳn dải "QUẦY BAR" (bản vẽ cũ: x 170..196) khỏi sơ đồ Lễ tân và trả TOÀN
 * BỘ chỗ đó cho danh sách tên khách. Khung vì thế bắt đầu ngay tại 170 thay vì 200 — rộng thêm
 * 30 đơn vị (166 → 196, +18%), tên khách đỡ bị cắt. Mép trái vẫn hở 4 đơn vị với dãy ghế 1–14
 * (tâm x = 156, đường kính 20, nên mép phải ở 166), đúng khoảng hở dải quầy vẫn chừa trước đây.
 */
export const DEFAULT_BAR_GUEST_LIST_BOUNDS = BAR_GUEST_LIST_BOUNDS ?? { x: 0, y: 0, width: 0, height: 0 }

/** Cơ sở đang build có danh sách "Khách quầy bar" không (cơ sở không có quầy bar thì không). */
export const HAS_BAR_GUEST_LIST = BAR_GUEST_LIST_BOUNDS !== null

/**
 * Feedback 05/12/2026 (a Hưng): dòng "Khách quầy bar" nằm ngay dưới dãy ghế 15–21, cách khoảng 2 mm.
 *
 * 2 mm trên điện thoại ≈ 12 px CSS (iPhone ~153 px CSS/inch). Khoảng cách tính bằng pixel màn hình
 * nên phóng to hay thu nhỏ sơ đồ vẫn giữ đúng ~2 mm.
 */
export const BAR_GUEST_LIST_GAP_PX = 12
const MIN_BAR_SEAT_SIZE = 20

/**
 * Mép dưới (toạ độ sơ đồ) của dãy ghế bar nằm phía trên khung khách quầy bar — tức dãy 15–21.
 * Ghế được vẽ quanh tâm (x, y), nên mép dưới là y + h/2.
 *
 * `frameTop` là mép trên của khung danh sách: chỉ xét ghế nằm trên nó. Truyền vào thay vì đọc hằng
 * số, vì trên điện thoại máy cao bản vẽ đã được kéo giãn dọc nên khung lẫn ghế đều tụt xuống.
 *
 * `null` khi không có ghế nào phía trên khung: MID9 (15/12/2026) không có dãy 15–21, khung bắt đầu
 * ngay đầu quầy. Trước đây trả số 336 của cơ sở 1 nên khung trôi xuống giữa quầy bar MID9.
 */
export function barTopSeatRowBottom(
  tables: readonly TableView[] | undefined | null,
  frameTop: number = DEFAULT_BAR_GUEST_LIST_BOUNDS.y,
): number | null {
  const { x, width } = DEFAULT_BAR_GUEST_LIST_BOUNDS
  const y = frameTop
  let bottom: number | null = null
  for (const t of tables ?? []) {
    if (t.kind !== "BAR_SEAT") continue
    if (t.y >= y || t.x < x - MIN_BAR_SEAT_SIZE || t.x > x + width + MIN_BAR_SEAT_SIZE) continue
    const seatBottom = t.y + Math.max(t.h, MIN_BAR_SEAT_SIZE) / 2
    bottom = bottom == null ? seatBottom : Math.max(bottom, seatBottom)
  }
  return bottom
}

/**
 * Extracts the numerical sequence number of a bar seat (1..21).
 */
export function extractBarSeatNumber(table: TableView): number | null {
  if (table.seqNo != null && table.seqNo > 0) {
    return table.seqNo
  }
  const match = table.code.match(/\d+/)
  if (match) {
    const num = parseInt(match[0], 10)
    if (!Number.isNaN(num) && num > 0) return num
  }
  return null
}

/**
 * Ghế quầy bar, theo `kind`. Không suy từ khu: MID9 có bàn lớn B10 nằm trong khu BAR (15/12/2026),
 * trước đây lên danh sách khách quầy bar thành "Bar10".
 */
export function isBarSeat(table: TableView): boolean {
  return table.kind === "BAR_SEAT"
}

/**
 * Formats a list of seat numbers into the concise standard:
 * - Single seat: "Bar1"
 * - Consecutive range: "Bar7-8", "Bar1-3"
 * - Non-consecutive list: "Bar15, 19", "Bar5, 17"
 * - Mixed: "Bar1-2, 5"
 */
export function formatBarSeatLabel(seatNumbers: number[]): string {
  if (!seatNumbers.length) return ""
  const sorted = Array.from(new Set(seatNumbers)).sort((a, b) => a - b)

  const ranges: Array<[number, number]> = []
  let start = sorted[0]
  let prev = sorted[0]

  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]
    if (cur === prev + 1) {
      prev = cur
    } else {
      ranges.push([start, prev])
      start = cur
      prev = cur
    }
  }
  ranges.push([start, prev])

  return ranges
    .map(([s, e], idx) => {
      const seg = s === e ? `${s}` : `${s}-${e}`
      return idx === 0 ? `Bar${seg}` : seg
    })
    .join(", ")
}

/**
 * Detects phone-shaped guest names for Admin masking: normalizes with NFKC,
 * maps every Unicode decimal digit (`\p{Nd}`) to ASCII `0-9`, and treats any
 * string containing 9 or more digits anywhere as phone-shaped.
 */
export function isPhoneLikeGuestName(displayName?: string | null): boolean {
  return countPhoneDigits(displayName ?? "") >= 9
}

/**
 * Formats the customer name according to the business rules:
 * - Real name is preserved without alteration.
 * - Walk-in or phone-only bookings without a name show "Khách Walk-in".
 * - Never shows a phone number or made-up name.
 */
export function formatBarGuestName(displayName?: string | null): string {
  const raw = (displayName ?? "").trim()
  if (!raw) return "Khách Walk-in"

  // Check if string contains only phone number digits / separators (e.g. 0901234567, +84..., 090-123)
  const isPhoneOnly = (!/[a-zA-ZÀ-ỹ]/.test(raw) && /\d{4,}/.test(raw)) || /^\+?[\d\s.\-()]{6,}$/.test(raw)
  if (isPhoneOnly) {
    return "Khách Walk-in"
  }

  // Walk-in synonyms
  if (/^(khách walk-in|walk-in|khách vãng lai|khách lẻ|khách)$/i.test(raw)) {
    return "Khách Walk-in"
  }

  return raw
}

/**
 * Formats the booked time according to the rules:
 * - Before check-in: uses booked time (claim.reservedExpectedAt ?? claim.startsAt).
 * - After check-in (seated / visit): uses reservedExpectedAt when present.
 *   Never shows the entry time (startsAt) as if it were the booked time. Absent shows nothing (null).
 */
export function formatBarBookedTime(claim: ClaimView | null | undefined, state: TableLiveState): string | null {
  if (!claim) return null

  const isCheckedIn = state === "seated" || claim.kind === "visit"

  if (isCheckedIn) {
    // After check-in, only show booked time if reservedExpectedAt is present
    if (claim.reservedExpectedAt) {
      const timeStr = fmtTime(claim.reservedExpectedAt)
      return timeStr === "--:--" ? null : timeStr
    }
    return null
  }

  // Before check-in
  const expectedDate = claim.reservedExpectedAt ?? claim.startsAt
  if (expectedDate) {
    const timeStr = fmtTime(expectedDate)
    return timeStr === "--:--" ? null : timeStr
  }

  return null
}

/**
 * Entry time of a party that is already sitting, used only when there is no
 * booked time to show. Null while the party has not arrived.
 */
export function formatBarSeatedTime(claim: ClaimView | null | undefined, state: TableLiveState): string | null {
  if (!claim) return null
  const isCheckedIn = state === "seated" || claim.kind === "visit"
  if (!isCheckedIn || !claim.startsAt) return null
  const timeStr = fmtTime(claim.startsAt)
  return timeStr === "--:--" ? null : timeStr
}

/**
 * Resolves special icons from real claim metadata.
 * Real data only; never hardcoded or hallucinated.
 */
export function extractBarGuestIcons(claim: ClaimView | null | undefined): BarGuestRowIcons {
  const icons: BarGuestRowIcons = {}
  if (!claim) return icons

  const tokens = [
    ...(Array.isArray(claim.flags) ? claim.flags : []),
    ...(Array.isArray(claim.iconKeys) ? claim.iconKeys : []),
  ]
    .filter(Boolean)
    .map((t) => String(t).trim().toLowerCase())

  if (
    tokens.some(
      (k) => k === "birthday" || k === "cake" || k === "is_birthday" || k === "sinh nhật" || k === "sinh nhat",
    )
  ) {
    icons.cake = true
  }

  if (tokens.some((k) => k === "star" || k === "vip" || k === "boss" || k === "bàn sếp" || k === "ban sep")) {
    icons.vip = true
  }

  if (tokens.some((k) => k === "shareholder" || k === "cổ đông" || k === "co dong")) {
    icons.shareholder = true
  }

  if (tokens.some(isEventGuestToken)) {
    icons.event = true
  }

  const hasReturning = tokens.some(
    (k) => k === "returning" || k === "fire" || k === "regular" || k === "khách quen" || k === "khach quen",
  )
  const hasNew = tokens.some((k) => k === "new" || k === "khách mới" || k === "khach moi")

  if (hasReturning) {
    icons.returning = true
  } else if (hasNew) {
    icons.newGuest = true
  }

  if (tokens.some((k) => k === "pin" || k === "designated" || k === "chỉ định" || k === "chi dinh")) {
    icons.pin = true
  }

  return icons
}

interface GroupedBooking {
  bookingKey: string
  seatNumbers: number[]
  tableIds: number[]
  claim: ClaimView
  state: TableLiveState
}

/**
 * Pure function mapping floor model data to bar guest rows.
 *
 * Rules:
 * - One row per booking even with several seats.
 * - A booking with both tables and Bar seats lists only its Bar seats, with the booking's total count.
 * - Cancelled bookings are gone.
 * - Sort by seat number (lowest seat number first).
 * - No hardcoded data, no duplicate rows.
 * - Guest count comes from partySize (never multiplied by seats).
 */
export function buildBarGuestRows(
  tablesOrOptions: TableView[] | BuildBarGuestRowsOptions,
  maybeStates?: Map<number, FloorTableState> | FloorTableState[] | null,
  maybeGroups?: FloorGroup[] | null,
): BarGuestRow[] {
  let tables: TableView[]
  let statesInput: Map<number, FloorTableState> | FloorTableState[] | null | undefined
  let groups: FloorGroup[] = []
  let hideGuestNames = false
  let maskPhoneNames = false

  if (Array.isArray(tablesOrOptions)) {
    tables = tablesOrOptions
    statesInput = maybeStates
    groups = maybeGroups ?? []
  } else if (tablesOrOptions && typeof tablesOrOptions === "object") {
    tables = tablesOrOptions.tables
    statesInput = tablesOrOptions.states
    groups = tablesOrOptions.groups ?? []
    hideGuestNames = Boolean(tablesOrOptions.hideGuestNames)
    maskPhoneNames = Boolean(tablesOrOptions.maskPhoneNames)
  } else {
    return []
  }

  if (!tables || !tables.length) return []

  const statesMap: Map<number, FloorTableState> =
    statesInput instanceof Map
      ? statesInput
      : Array.isArray(statesInput)
        ? new Map(statesInput.map((s) => [s.tableId, s]))
        : new Map()

  // Track bookings by unique key to combine multi-seat bookings into 1 row
  const bookingMap = new Map<string, GroupedBooking>()
  // Keep object identity mapping for claims that may not have explicit IDs
  const claimRefKeyMap = new Map<ClaimView, string>()

  // Filter only bar seats
  const barTables = tables.filter(isBarSeat)

  for (const table of barTables) {
    const fs = statesMap.get(table.id)
    if (!fs || !fs.claim) continue

    const state = fs.state
    // Free, spare, or out of service seats do not have active guest rows
    if (state === "free" || state === "spare" || state === "oos") continue

    const claim = fs.claim
    // Cancelled bookings are gone
    if (
      (claim as unknown as { status?: string }).status === "CANCELLED" ||
      (claim as unknown as { cancelledAt?: unknown }).cancelledAt != null
    ) {
      continue
    }

    const seatNo = extractBarSeatNumber(table)
    if (seatNo == null) continue

    // Determine authoritative booking key
    let bookingKey = claimRefKeyMap.get(claim)
    if (!bookingKey) {
      if (claim.reservationId != null) {
        bookingKey = `res:${claim.reservationId}`
      } else if (claim.visitId != null) {
        bookingKey = `visit:${claim.visitId}`
      } else if (claim.holdId != null) {
        bookingKey = `hold:${claim.holdId}`
      } else if (claim.waitlistEntryId != null) {
        bookingKey = `wait:${claim.waitlistEntryId}`
      } else if (claim.groupId != null) {
        bookingKey = `group:${claim.groupId}`
      } else if (claim.tableIds && claim.tableIds.length > 0) {
        const sortedIds = [...claim.tableIds].sort((a, b) => a - b).join(",")
        bookingKey = `tables:${sortedIds}`
      } else {
        bookingKey = `claim_${table.id}_${claim.displayName ?? ""}_${claim.startsAt ? new Date(claim.startsAt).getTime() : ""}`
      }
      claimRefKeyMap.set(claim, bookingKey)
    }

    let existing = bookingMap.get(bookingKey)
    if (!existing) {
      existing = {
        bookingKey,
        seatNumbers: [],
        tableIds: [],
        claim,
        state,
      }
      bookingMap.set(bookingKey, existing)
    }

    if (!existing.seatNumbers.includes(seatNo)) {
      existing.seatNumbers.push(seatNo)
    }
    if (!existing.tableIds.includes(table.id)) existing.tableIds.push(table.id)

    // If one of the seats has a more advanced state (e.g. seated), prefer seated
    if (state === "seated") {
      existing.state = "seated"
    }
  }

  // Convert to output rows
  const rows: BarGuestRow[] = []

  for (const item of bookingMap.values()) {
    item.seatNumbers.sort((a, b) => a - b)
    const realGroup = groups.find(
      (group) =>
        (item.claim.groupId !== null && group.id === item.claim.groupId) ||
        (item.tableIds.length > 1 && item.tableIds.every((tableId) => group.tableIds.includes(tableId))),
    )
    const seatsLabel = realGroup?.displayCode || formatBarSeatLabel(item.seatNumbers)
    const time = formatBarBookedTime(item.claim, item.state)
    const seatedTime = time ? null : formatBarSeatedTime(item.claim, item.state)
    const partySize = item.claim.partySize ?? 1
    const guestName = hideGuestNames
      ? ""
      : maskPhoneNames && isPhoneLikeGuestName(item.claim.displayName)
        ? ""
        : formatBarGuestName(item.claim.displayName)
    const icons = extractBarGuestIcons(item.claim)
    // Feedback 04/12/2026: đuôi số chỉ đi cùng tên khách, và chỉ trên màn của Lễ tân. `maskPhoneNames`
    // là projection read-only của Admin, nơi đã chốt chỉ xem tên (ADM-02/ADM-05).
    const phoneLast3 =
      guestName && !maskPhoneNames && /^\d{3}$/.test(item.claim.phoneLast3 ?? "") ? item.claim.phoneLast3 : null

    rows.push({
      bookingKey: item.bookingKey,
      seatNumbers: item.seatNumbers,
      seatsLabel,
      time,
      seatedTime,
      partySize,
      guestName,
      phoneLast3,
      state: item.state,
      icons,
      tableId: item.tableIds[0],
      note: item.claim.note?.trim() ? item.claim.note : null,
    })
  }

  // Sort rows by seat number (lowest seat number first)
  rows.sort((a, b) => (a.seatNumbers[0] ?? 0) - (b.seatNumbers[0] ?? 0))

  return rows
}
