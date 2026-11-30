// Development mock uses the backend US-07 formatter; HTTP exports are always server-produced.
import type { ReservationStatus as BookingStatus } from "@/domain/enums"

export interface BookingExportMetadata {
  bossTable: boolean
  returningCustomer: boolean | null
  designated: boolean
  birthday: boolean
  round: 1 | 2 | null
}

/** Một bàn vật lý đã gán cho booking, kèm trạng thái ghép đang hiệu lực của nó. */
export interface ExportTable {
  code: string
  zoneCode: string
  zoneName: string
  /** TU-51: id cụm ghép đang hoạt động của bàn này, `null` khi bàn không ghép. */
  groupId: number | null
}

export interface DailyBookingTextItem {
  id: number
  guestName: string
  partySize: number
  expectedAt: Date
  checkedInAt: Date | null
  status: BookingStatus
  sourceCode: string
  socialPlatform: string | null
  honorific: "MR" | "MS" | null
  tables: ExportTable[]
  metadata: BookingExportMetadata
}

export interface DailyBookingTextInput {
  businessDate: string
  bookings: DailyBookingTextItem[]
  waitlistCount: number
}

const ZONE_ORDER = ["A", "B", "C", "BAR"] as const
const FIXED_TABLE_ORDER: Record<(typeof ZONE_ORDER)[number], string[]> = {
  // TU-51: thứ tự Khu A theo sơ đồ thực tế — A0 trước A10, A10 trước A1.
  A: ["A0", "A10", "A1", "A2", "A3", "A4", "A5", "A6"],
  B: ["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8"],
  C: ["C1", "C2", "C4", "C5"],
  BAR: ["1+2", "3+4", "5+6", "7+8", "9+10", "11+12", "13+14", "15+16", "17+18", "19", "20+21"],
}
const ZONE_LABEL: Record<(typeof ZONE_ORDER)[number], string> = {
  A: "KHU A",
  B: "KHU B",
  C: "KHU C",
  BAR: "QUẦY BAR",
}
const PHONE_LIKE = /(?:\+?84|0)(?:[\s().-]*\d){8,10}/g

function safeText(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(PHONE_LIKE, "[đã ẩn SĐT]")
    .replace(/\s{2,}/g, " ")
    .trim()
}

function dateTitle(businessDate: string): string {
  const parts = businessDate.split("-")
  const year = Number(parts[0] ?? Number.NaN)
  const month = Number(parts[1] ?? Number.NaN)
  const day = Number(parts[2] ?? Number.NaN)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new Error("Invalid business date")
  }
  const weekday = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"][new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay()]
  return `Danh sách bàn đặt 21Gam ${weekday}, ${day}/${month}`
}

function venueTime(value: Date): string {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(value)
    .replace(":", "h")
}

function barSeatNumber(code: string): number | null {
  const match = /^BAR0?([1-9]|1\d|2[01])$/.exec(code.toUpperCase())
  return match ? Number(match[1]) : null
}

function barLabel(codes: string[]): string {
  const seats = codes
    .map(barSeatNumber)
    .filter((seat): seat is number => seat !== null)
    .sort((a, b) => a - b)
  if (seats.length === codes.length && seats.length > 0) return seats.join("+")
  return codes.join("+")
}

/** TU-51: một "ô" trên mẫu text — những bàn luôn in chung vì chúng là MỘT vị trí vật lý. */
interface TableUnit {
  key: string
  label: string
  zones: string[]
  groupIds: number[]
}

function barSlotOf(code: string): string | null {
  const seat = barSeatNumber(code)
  if (seat === null) return null
  return FIXED_TABLE_ORDER.BAR.find((slot) => slot.split("+").map(Number).includes(seat)) ?? null
}

function slotKey(table: ExportTable): string {
  const code = table.code.toUpperCase()
  if (table.zoneCode.toUpperCase() === "BAR") {
    const slot = barSlotOf(code)
    if (slot) return `BAR:${slot}`
  }
  if (code === "B11" || code === "B12") return "B:B1"
  if (code === "B21" || code === "B22") return "B:B2"
  return `T:${code}`
}

function unitLabel(key: string, codes: string[]): string {
  if (key === "B:B1") return "B1"
  if (key === "B:B2") return "B2"
  if (key.startsWith("BAR:")) return barLabel(codes)
  return codes[0] ?? ""
}

function unitsOf(tables: ExportTable[]): TableUnit[] {
  const buckets = new Map<string, ExportTable[]>()
  for (const table of tables) {
    const key = slotKey(table)
    const bucket = buckets.get(key)
    if (!bucket) buckets.set(key, [table])
    else if (!bucket.some((member) => member.code.toUpperCase() === table.code.toUpperCase())) bucket.push(table)
  }
  return [...buckets].map(([key, members]) => ({
    key,
    label: unitLabel(
      key,
      members.map((member) => member.code.toUpperCase()),
    ),
    zones: [...new Set(members.map((member) => member.zoneCode.toUpperCase()))],
    groupIds: [...new Set(members.map((member) => member.groupId).filter((id): id is number => id !== null))],
  }))
}

interface TableCluster {
  label: string
  zone: string
  barSlot: string | null
}

function unitRank(unit: TableUnit): number {
  const zone = unit.zones[0] ?? ""
  return ZONE_ORDER.indexOf(zone as (typeof ZONE_ORDER)[number]) * 1000 + tableRank(zone, unit.label)
}

function clusterOf(units: TableUnit[]): TableCluster {
  const sorted = [...units].sort(
    (left, right) => unitRank(left) - unitRank(right) || left.label.localeCompare(right.label, "vi", { numeric: true }),
  )
  const zones = [...new Set(sorted.flatMap((unit) => unit.zones))]
  const barUnit = sorted.length === 1 && sorted[0]!.key.startsWith("BAR:") ? sorted[0]! : null
  return {
    label: sorted.map((unit) => unit.label).join("+"),
    zone: zones.length === 1 ? zones[0]! : "MULTI_ZONE",
    barSlot: barUnit ? barUnit.key.slice("BAR:".length) : null,
  }
}

/**
 * TU-51: các cụm bàn của MỘT booking, theo trạng thái ghép đang hiệu lực. Cùng booking không
 * đủ để nối bằng `+`; bàn không ghép và bàn đã tách thành dòng riêng.
 */
function clustersOf(item: DailyBookingTextItem): TableCluster[] {
  const units = unitsOf(item.tables)
  if (!units.length) return [{ label: "Chưa gán", zone: "UNASSIGNED", barSlot: null }]
  const groups: Array<{ groupId: number | null; units: TableUnit[] }> = []
  for (const unit of units) {
    const groupId = unit.groupIds[0] ?? null
    const existing = groupId === null ? undefined : groups.find((group) => group.groupId === groupId)
    if (existing) existing.units.push(unit)
    else groups.push({ groupId, units: [unit] })
  }
  return groups.map((group) => clusterOf(group.units))
}

interface ZoneEntry {
  item: DailyBookingTextItem
  cluster: TableCluster
}

function entriesOf(bookings: DailyBookingTextItem[]): ZoneEntry[] {
  return bookings.flatMap((item) => clustersOf(item).map((cluster) => ({ item, cluster })))
}

/** TU-51: mã bàn Khu A không sắp được bằng so sánh chuỗi, nên dùng danh sách đã duyệt. */
function zoneATableRank(label: string): number {
  const order = FIXED_TABLE_ORDER.A
  const exact = order.indexOf(label)
  if (exact >= 0) return exact
  const first = label.split("+")[0] ?? label
  const firstExact = order.indexOf(first)
  if (firstExact >= 0) return firstExact
  const numeric = /^A(\d+)$/.exec(first)
  return numeric ? order.length + Number(numeric[1]) : order.length + 1_000
}

function tableRank(zone: string, label: string): number {
  if (!ZONE_ORDER.includes(zone as (typeof ZONE_ORDER)[number])) return Number.MAX_SAFE_INTEGER
  if (zone === "A") return zoneATableRank(label)
  const order = FIXED_TABLE_ORDER[zone as (typeof ZONE_ORDER)[number]]
  const exact = order.indexOf(label)
  if (exact >= 0) return exact
  if (zone === "BAR") {
    const firstSeat = Number(label.split("+")[0])
    const containing = order.findIndex((slot) => slot.split("+").map(Number).includes(firstSeat))
    if (containing >= 0) return containing
  }
  const firstCode = label.split("+")[0] ?? label
  const prefix = order.findIndex((slot) => firstCode.startsWith(slot))
  return prefix >= 0 ? prefix : order.length
}

function icons(item: DailyBookingTextItem): string {
  const values = [
    item.metadata.bossTable ? "⭐️" : "",
    item.metadata.returningCustomer === true ? "🔥" : "",
    item.metadata.designated ? "📌" : "",
    item.metadata.birthday ? "🎂" : "",
    item.status === "CHECKED_IN" ? "✅" : "",
    item.metadata.round === 1 ? "1️⃣" : "",
    item.metadata.round === 2 ? "2️⃣" : "",
  ].filter(Boolean)
  return values.length ? ` ${values.join(" ")}` : ""
}

function sourceLabel(item: DailyBookingTextItem): string {
  if (item.sourceCode === "SOCIAL") return safeText(item.socialPlatform ?? "Social")
  return (
    (
      { HOTLINE: "hotline", FANPAGE: "FB", ZALO: "Zalo", SHAREHOLDER: "CĐ", STAFF: "NV", OTHER: "khác" } as Record<
        string,
        string
      >
    )[item.sourceCode] ?? safeText(item.sourceCode)
  )
}

function bookingDetails(item: DailyBookingTextItem): string {
  const honorific = item.honorific === "MR" ? "Mr " : item.honorific === "MS" ? "Ms " : ""
  return `${honorific}${safeText(item.guestName)} ${item.partySize}p ${venueTime(item.expectedAt)} (${sourceLabel(item)})${icons(item)}`
}

function slotLabel(zone: (typeof ZONE_ORDER)[number], slot: string): string {
  return (zone === "A" && /^A[1-6]$/.test(slot)) || (zone === "B" && /^(B1|B2)$/.test(slot)) ? `${slot} (sofa)` : slot
}

function outputSlot(entry: ZoneEntry, zone: (typeof ZONE_ORDER)[number]): string {
  if (zone !== "BAR") return entry.cluster.label
  return entry.cluster.barSlot ?? entry.cluster.label
}

function ordered(entries: ZoneEntry[], zone: string): ZoneEntry[] {
  return [...entries].sort((left, right) => {
    const leftLabel = left.cluster.label
    const rightLabel = right.cluster.label
    const leftZone = zone || left.cluster.zone
    const rightZone = zone || right.cluster.zone
    const leftZoneRank = ZONE_ORDER.indexOf(leftZone as (typeof ZONE_ORDER)[number])
    const rightZoneRank = ZONE_ORDER.indexOf(rightZone as (typeof ZONE_ORDER)[number])
    return (
      (leftZoneRank < 0 ? ZONE_ORDER.length : leftZoneRank) - (rightZoneRank < 0 ? ZONE_ORDER.length : rightZoneRank) ||
      tableRank(leftZone, leftLabel) - tableRank(rightZone, rightLabel) ||
      leftLabel.localeCompare(rightLabel, "vi", { numeric: true }) ||
      left.item.expectedAt.getTime() - right.item.expectedAt.getTime() ||
      left.item.id - right.item.id
    )
  })
}

/**
 * Pure, deterministic and privacy-allowlisted formatter for US-07.
 *
 * TU-51 — `Bàn Out`, `Bàn Huỷ` và hai mốc 21:30 cố ý để trống cho Lễ tân tự điền. `Tổng bàn
 * đặt` / `Tổng khách đặt` vẫn tự tính và đếm theo BOOKING, nên cách hiển thị cụm ghép không
 * đổi được hai số đó.
 */
export function formatDailyBookingText(input: DailyBookingTextInput): string {
  const active = input.bookings.filter((item) => item.status === "BOOKED" || item.status === "CHECKED_IN")
  const title = dateTitle(input.businessDate)
  const sections: string[] = [title]
  const entries = entriesOf(active)

  for (const zone of ZONE_ORDER) {
    const zoneEntries = ordered(
      entries.filter((entry) => entry.cluster.zone === zone),
      zone,
    )
    const used = new Set<ZoneEntry>()
    const rows: string[] = []
    if (zone === "A") rows.push(`-BC (Bàn Chờ +${input.waitlistCount}):`)
    for (const slot of FIXED_TABLE_ORDER[zone]) {
      const matches = zoneEntries.filter((entry) => outputSlot(entry, zone) === slot)
      matches.forEach((entry) => used.add(entry))
      const details = matches.map((entry) => bookingDetails(entry.item)).join(" / ")
      rows.push(`-${slotLabel(zone, slot)}:${details ? ` ${details}` : ""}`)
    }
    for (const entry of zoneEntries.filter((candidate) => !used.has(candidate))) {
      rows.push(`-${entry.cluster.label}: ${bookingDetails(entry.item)}`)
    }
    sections.push([ZONE_LABEL[zone], ...rows].join("\n\n"))
  }

  const additionalZones = [...new Set(entries.map((entry) => entry.cluster.zone))]
    .filter(
      (zone) =>
        !ZONE_ORDER.includes(zone as (typeof ZONE_ORDER)[number]) && zone !== "UNASSIGNED" && zone !== "MULTI_ZONE",
    )
    .sort((left, right) => left.localeCompare(right, "vi", { numeric: true }))
  for (const zone of additionalZones) {
    const zoneName = active.flatMap((item) => item.tables).find((table) => table.zoneCode === zone)?.zoneName
    const rows = ordered(
      entries.filter((entry) => entry.cluster.zone === zone),
      zone,
    ).map((entry) => `-${entry.cluster.label}: ${bookingDetails(entry.item)}`)
    sections.push([`KHU ${safeText(zoneName ?? zone)}`, ...rows].join("\n\n"))
  }

  const unassigned = entries.filter((entry) => entry.cluster.zone === "UNASSIGNED")
  const multiZone = entries.filter((entry) => entry.cluster.zone === "MULTI_ZONE")
  if (unassigned.length) {
    sections.push(
      [
        "CHƯA GÁN BÀN",
        ...ordered(unassigned, "UNASSIGNED").map((entry) => `-${entry.cluster.label}: ${bookingDetails(entry.item)}`),
      ].join("\n\n"),
    )
  }
  if (multiZone.length) {
    sections.push(
      [
        "LIÊN KHU",
        ...ordered(multiZone, "MULTI_ZONE").map((entry) => `-${entry.cluster.label}: ${bookingDetails(entry.item)}`),
      ].join("\n\n"),
    )
  }

  const returning = active.filter((item) => item.metadata.returningCustomer === true).length
  const newCustomers = active.filter((item) => item.metadata.returningCustomer === false).length
  const statistics = [
    "Khách vào trước 21:30:",
    "Khách vào sau 21:30:",
    `Tổng bàn đặt/ Tổng khách đặt: ${active.length}/${active.reduce((total, item) => total + item.partySize, 0)}`,
    `Bàn khách từng đặt bàn O: ${returning}`,
    `Bàn khách chưa từng đặt bàn N: ${newCustomers}`,
    `Tổng khách đã đến: ${active
      .filter((item) => item.status === "CHECKED_IN")
      .reduce((total, item) => total + item.partySize, 0)}`,
  ].join("\n")
  const legend = [
    "⭐️Bàn sếp",
    "🔥Khách từng đặt bàn",
    "📌Chỉ định",
    "🎂Sinh nhật",
    "✅bàn đã tới",
    "1️⃣ bàn đặt lượt 1",
    "2️⃣ bàn đặt lượt 2",
  ].join("\n")
  sections.push("_____\nBàn Out:\n\nBàn Huỷ:", title, statistics, legend)
  return `${sections.join("\n\n")}\n`
}
