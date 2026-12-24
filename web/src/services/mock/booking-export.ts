/**
 * Mock của web dùng CHÍNH quy ước của backend US-07 / TU-04; bản xuất qua HTTP luôn do server sinh.
 *
 * File này là bản port của `api/src/modules/bookings/booking-export.ts`. Sau feedback 04/12/2026
 * (a Hưng) text đi TỪ SƠ ĐỒ BÀN, nên mock cũng phải đi từ sơ đồ — nếu không thì chế độ mock lại
 * hiện một định dạng khác với production, đúng kiểu lệch mà feedback đang phàn nàn.
 */
import type { ReservationStatus as BookingStatus } from "@/domain/enums"
import { guestMixStatistics, guestMixText, type GuestMix, type GuestMixTotals } from "@/domain/guest-mix"
import type { SessionNo } from "@/domain/models"
import { VENUE_META } from "@/domain/venue-layout/venue-data"
import { GUEST_COUNT_SPLIT_LABEL } from "@/features/floor/guest-count"

export interface BookingExportMetadata {
  bossTable: boolean
  shareholder?: boolean
  eventGuest?: boolean
  returningCustomer: boolean | null
  designated: boolean
  birthday: boolean
  round: SessionNo | null
}

/**
 * Một bàn vật lý trên sơ đồ — nguồn của mọi dòng trong text.
 *
 * `groupId` là cụm ghép ĐANG hiệu lực: chỉ cụm `origin = 'LAYOUT'` chưa bị tách
 * (`table_groups.dissolved_at IS NULL`) và thành viên còn hiệu lực
 * (`table_group_members.left_at IS NULL`). Theo quyết định C1 (anh Luân, họp 08/11/2026) cụm
 * bàn ghép là thực thể LAYOUT, tồn tại trước khi có khách và sống đến khi Lễ tân Tách bàn —
 * đúng cụm mà nút **Ghép bàn** tạo ra và sơ đồ vẽ.
 *
 * Cụm `CLAIM` cố ý **không** dùng: nó sinh ra chỉ vì một booking giữ nhiều hơn một bàn, nên
 * suy ra dấu `+` từ nó là "coi hai bàn là ghép chỉ vì chúng cùng khách".
 */
export interface ExportLayoutTable {
  code: string
  zoneCode: string
  zoneName: string
  /** Số ghế quầy 1..21; `null` với bàn thường. */
  barSeat: number | null
  groupId: number | null
  /** Fix 13/12/2026 (Bar 15+16): cụm CLAIM đang mở — sơ đồ vẽ nó là ghép, nên text ghép theo. */
  claimGroupId?: number | null
}

/** Một booking của ngày nghiệp vụ. Quyết định cả dòng bàn lẫn các số tự tính. */
export interface DailyBookingTextItem {
  id: number
  guestName: string
  partySize: number
  /** Khách theo tệp; null khi chưa phân loại. */
  guestMix?: GuestMix | null
  expectedAt: Date
  checkedInAt: Date | null
  status: BookingStatus
  sourceCode: string
  socialPlatform: string | null
  honorific: "MR" | "MS" | null
  /** Yêu cầu 13/12/2026: SĐT đầy đủ, in ngay sau giờ tới (bản port của formatter server). */
  phoneNumber?: string | null
  /** Mã bàn đang giữ hoặc đang dùng. Khu và cụm ghép đọc từ `layout`, không lặp ở đây. */
  tableCodes: string[]
  metadata: BookingExportMetadata
  /** 20/12/2026: tag phụ (tên cổ đông / nhân viên), in trong ngoặc nguồn — bản port của server. */
  referrerLabels?: string[]
}

/**
 * Feedback 04/12/2026: lượt khách đang mở mà KHÔNG có booking — khách walk-in.
 *
 * Họ chiếm bàn thật nên phải có mặt trên dòng bàn, nhưng không phải bàn đặt nên không vào
 * `Tổng bàn đặt`, `Tổng khách đặt` hay O/N. Đó là lý do chúng đi riêng khỏi `bookings`.
 */
export interface DailyWalkInItem {
  id: number
  guestName: string
  partySize: number
  guestMix?: GuestMix | null
  startedAt: Date
  tableCodes: string[]
}

export interface DailySocialGroupItem {
  /** `null` là khách lẻ. */
  guestName: string | null
  partySize: number
  guestMix?: GuestMix | null
  startedAt: Date
}

export interface DailyBookingTextInput {
  floorTables?: { current: number; total: number }
  businessDate: string
  /** Sơ đồ bàn hiện tại. Dòng trong text sinh từ đây, kể cả ngày không có khách nào. */
  layout: ExportLayoutTable[]
  bookings: DailyBookingTextItem[]
  walkIns: DailyWalkInItem[]
  /** 22/12/2026: các nhóm khu Social trong ngày, kể cả đã về. */
  socialGroups?: DailySocialGroupItem[]
  waitlistCount: number
  /**
   * Feedback 08/12/2026 (a Hưng): các dòng thống kê lấy NGUYÊN số Lễ tân nhập trong cửa sổ
   * "Đếm khách" (chưa nhập thì là 0, đúng như cửa sổ hiện).
   */
  guestCount: ExportGuestCount
  /** Feedback 08/12/2026: ba số hệ thống tự đếm, đếm theo tốp khách. */
  liveCounts: ExportLiveCounts
  /** Yêu cầu 17/12/2026: Tổng bàn/Tổng khách toàn ca, Bàn hủy, Bàn out (`getShiftTotals` phía máy chủ). */
  shiftTotals?: ExportShiftTotals
  /** Khách theo tệp của cả ca (`getShiftGuestMix` phía máy chủ). */
  guestMix?: GuestMixTotals
  /** Mã bàn nổi bật của quán (`venue_settings.highlight_tables` phía máy chủ). Không có thì text không đổi. */
  highlightTables?: string[]
}

export interface ExportShiftTotals {
  tables: number
  guests: number
  cancelledTables: number
  outTables: number
}

export interface ExportGuestCount {
  arrivedBefore: number
  arrivedAfter: number
  arrivedTotal: number
  bookedTables: number
  bookedGuests: number
  returningGuests: number
  newGuests: number
}

export interface ExportLiveCounts {
  walkInTables: number
  bookedTables: number
  inUseTables: number
}

const ZONE_ORDER = ["A", "B", "C", "BAR"] as const
type KnownZone = (typeof ZONE_ORDER)[number]

/**
 * Thứ tự bàn trong khu, theo sơ đồ thực tế (TU-51 §4.1): Khu A là `A0 → A10 → A1 → A2 → …`,
 * không sắp được bằng so sánh chuỗi.
 *
 * Feedback 04/12/2026: khu BAR **không** còn danh sách ô cố định `1+2`, `3+4`… Ghế quầy xếp
 * theo số ghế và ghép theo đúng cụm trên sơ đồ, giống hệt các khu khác.
 */
const FIXED_TABLE_ORDER: Record<Exclude<KnownZone, "BAR">, string[]> = {
  A: ["A0", "A10", "A1", "A2", "A3", "A4", "A5", "A6"],
  B: ["B11", "B12", "B21", "B22", "B3", "B4", "B5", "B6", "B7", "B8"],
  C: ["C1", "C2", "C4", "C5"],
}
const ZONE_LABEL: Record<KnownZone, string> = {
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

function dateTitle(businessDate: string, venueName = "21Gam"): string {
  const parts = businessDate.split("-")
  const year = Number(parts[0] ?? Number.NaN)
  const month = Number(parts[1] ?? Number.NaN)
  const day = Number(parts[2] ?? Number.NaN)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new Error("Invalid business date")
  }
  const weekday = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"][new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay()]
  return `Danh sách bàn đặt ${venueName} ${weekday}, ${day}/${month}`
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

/**
 * Một "ô" trên sơ đồ: mặc định mỗi bàn vật lý là một ô; chỉ ghế quầy cùng số mới gộp.
 *
 * Feedback 08/12/2026 (a Hưng): `B11`, `B12`, `B21`, `B22` là bàn riêng biệt như mọi bàn khác —
 * trước đây chúng bị gộp cứng thành ô `B1`/`B2` nên text chỉ in một dòng cho cả hai nửa sofa.
 * Giờ chúng chỉ in chung một dòng khi đang ghép thật trên sơ đồ.
 *
 * Ghép bàn được xử lý ở tầng trên, trên các ô này.
 */
interface TableUnit {
  key: string
  label: string
  zoneCode: string
  zoneName: string
  /** Số ghế quầy nhỏ nhất của ô, để xếp thứ tự khu BAR. */
  barSeat: number | null
  groupId: number | null
  claimGroupId: number | null
  codes: string[]
}

function unitKeyOf(table: ExportLayoutTable): { key: string; label: string } {
  const code = table.code.toUpperCase()
  if (table.barSeat !== null) return { key: `BAR:${table.barSeat}`, label: String(table.barSeat) }
  return { key: `T:${code}`, label: code }
}

function unitsOf(layout: ExportLayoutTable[]): TableUnit[] {
  const units = new Map<string, TableUnit>()
  for (const table of layout) {
    const { key, label } = unitKeyOf(table)
    const existing = units.get(key)
    if (!existing) {
      units.set(key, {
        key,
        label,
        zoneCode: table.zoneCode.toUpperCase(),
        zoneName: table.zoneName,
        barSeat: table.barSeat,
        groupId: table.groupId,
        claimGroupId: table.claimGroupId ?? null,
        codes: [table.code.toUpperCase()],
      })
      continue
    }
    if (!existing.codes.includes(table.code.toUpperCase())) existing.codes.push(table.code.toUpperCase())
    // Ghế quầy cùng số: ô coi như đang ghép nếu bất kỳ ghế nào trong ô đang ghép.
    existing.groupId ??= table.groupId
    existing.claimGroupId ??= table.claimGroupId ?? null
    if (table.barSeat !== null && (existing.barSeat === null || table.barSeat < existing.barSeat)) {
      existing.barSeat = table.barSeat
    }
  }
  return [...units.values()]
}

function tableRank(zone: string, unit: TableUnit): number {
  if (zone === "BAR") return unit.barSeat ?? Number.MAX_SAFE_INTEGER
  const order = FIXED_TABLE_ORDER[zone as Exclude<KnownZone, "BAR">] as string[] | undefined
  if (!order) return Number.MAX_SAFE_INTEGER
  const exact = order.indexOf(unit.label)
  if (exact >= 0) return exact
  // Mã ngoài danh sách (A7, A11, B9…) xếp sau toàn bộ danh sách và theo số, nên bàn nhiều
  // chữ số không bị gom vào chỗ của bàn một chữ số.
  const numeric = /^[A-Z]+(\d+)$/.exec(unit.label)
  return numeric ? order.length + Number(numeric[1]) : order.length + 1_000
}

function unitRank(unit: TableUnit): number {
  const zoneIndex = ZONE_ORDER.indexOf(unit.zoneCode as KnownZone)
  return (zoneIndex < 0 ? ZONE_ORDER.length : zoneIndex) * 100_000 + tableRank(unit.zoneCode, unit)
}

/** Một dòng bàn trong text: một cụm ghép đang hiệu lực, hoặc một bàn đơn. */
interface TableLine {
  label: string
  zone: string
  zoneName: string
  /** Nhãn in ra text: như `label`, riêng bàn nổi bật mang thêm dấu hiệu (`label` vẫn là khoá xếp thứ tự). */
  display: string
  /** Mã bàn thuộc dòng này, để gắn khách lên đúng dòng. */
  codes: string[]
  rank: number
  sofa: boolean
}

/** Nhãn đơn vị của bàn nổi bật (MID9 B10), như máy chủ: `🪑 B10`. */
function highlightedLabel(label: string): string {
  return `🪑 ${label}`
}

const SOFA_SLOT = /^(A[1-6]|B11|B12|B21|B22)$/

/**
 * Dựng các dòng bàn từ sơ đồ.
 *
 * Cùng một `groupId` đang hiệu lực thì về một dòng, nối bằng `+`. Bàn không ghép, và bàn đã
 * tách (đã mất `groupId`), thành dòng riêng. Một bàn vật lý chỉ thuộc tối đa một cụm đang
 * hoạt động — `uq_group_member_active` trong database bảo đảm điều đó — nên gom theo
 * `groupId` là đủ.
 */
function linesOf(layout: ExportLayoutTable[], highlight: ReadonlySet<string>): TableLine[] {
  const units = unitsOf(layout)
  // Cụm LAYOUT và cụm CLAIM có thể chồng nhau: gộp bắc cầu như sơ đồ (bản port của server).
  const parent = new Map<string, string>()
  const find = (key: string): string => {
    let root = key
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!
    parent.set(key, root)
    return root
  }
  const union = (left: string, right: string) => {
    const a = find(left)
    const b = find(right)
    if (a !== b) parent.set(b, a)
  }
  for (const unit of units) {
    parent.set(unit.key, unit.key)
    if (unit.groupId !== null) union(`layout:${unit.groupId}`, unit.key)
    if (unit.claimGroupId !== null) union(`claim:${unit.claimGroupId}`, unit.key)
  }
  const groups = new Map<string, TableUnit[]>()
  for (const unit of units) {
    const key = find(unit.key)
    const bucket = groups.get(key)
    if (bucket) bucket.push(unit)
    else groups.set(key, [unit])
  }
  const lines = [...groups.values()].map((members) => {
    const ordered = [...members].sort(
      (left, right) =>
        unitRank(left) - unitRank(right) || left.label.localeCompare(right.label, "vi", { numeric: true }),
    )
    const zones = [...new Set(ordered.map((unit) => unit.zoneCode))]
    const first = ordered[0]!
    return {
      label: ordered.map((unit) => unit.label).join("+"),
      display: ordered
        .map((unit) => (unit.barSeat === null && highlight.has(unit.label) ? highlightedLabel(unit.label) : unit.label))
        .join("+"),
      zone: zones.length === 1 ? zones[0]! : "MULTI_ZONE",
      zoneName: first.zoneName,
      codes: ordered.flatMap((unit) => unit.codes),
      rank: unitRank(first),
      sofa: ordered.length === 1 && SOFA_SLOT.test(first.label),
    }
  })
  return lines.sort(
    (left, right) => left.rank - right.rank || left.label.localeCompare(right.label, "vi", { numeric: true }),
  )
}

/** Một khách trên dòng bàn: booking hoặc lượt khách walk-in. */
interface Occupant {
  /** Giờ khách báo sẽ đến, hoặc giờ vào với walk-in. Quyết định thứ tự trên dòng. */
  at: Date
  sortKey: number
  text: string
  tableCodes: string[]
}

function icons(item: DailyBookingTextItem): string {
  const values = [
    item.metadata.bossTable ? "⭐️" : "",
    item.metadata.shareholder ? "💎" : "",
    // Feedback 04/12/2026 (a Hưng): ký hiệu chữ thay emoji — khách đã từng đặt bàn là `O`, chưa từng là `N`.
    // a Luân 05/12/2026: chữ O / N trơn, không khoanh tròn — khớp với sơ đồ, và Zalo trên máy cũ
    // không có font cho Ⓞ/Ⓝ nên hay ra ô vuông.
    // `UNCLASSIFIED` (null) cố ý không in gì: Lễ tân chưa chọn thì không đoán hộ.
    item.metadata.returningCustomer === true ? "O" : "",
    item.metadata.returningCustomer === false ? "N" : "",
    item.metadata.designated ? "📌" : "",
    item.metadata.birthday ? "🎂" : "",
    item.metadata.eventGuest ? "📝" : "",
    item.status === "CHECKED_IN" ? "✅" : "",
  ].filter(Boolean)
  return values.length ? ` ${values.join(" ")}` : ""
}

function sourceLabel(item: DailyBookingTextItem): string {
  if (item.sourceCode === "SOCIAL") return safeText(item.socialPlatform ?? "Social")
  const base =
    (
      { HOTLINE: "hotline", FANPAGE: "FB", ZALO: "Zalo", SHAREHOLDER: "CĐ", STAFF: "NV", OTHER: "khác" } as Record<
        string,
        string
      >
    )[item.sourceCode] ?? safeText(item.sourceCode)
  const labels = (item.referrerLabels ?? []).map(safeText).filter(Boolean)
  if (!labels.length) return base
  // Zalo không giữ màu chữ khi dán: tên cổ đông nổi bật bằng CHỮ IN HOA (Hưng chốt 20/12/2026).
  const shown = item.sourceCode === "SHAREHOLDER" ? labels.map((label) => label.toLocaleUpperCase("vi")) : labels
  return `${base}: ${shown.join(", ")}`
}

/** "5p (2 Việt, 3 Nga)"; chưa phân loại hoặc toàn khách Việt thì chỉ có số khách. */
function partyText(item: { partySize: number; guestMix?: GuestMix | null }): string {
  const mix = guestMixText(item.guestMix)
  return `${item.partySize}p${mix ? ` (${mix})` : ""}`
}

function bookingDetails(item: DailyBookingTextItem): string {
  const honorific = item.honorific === "MR" ? "Mr " : item.honorific === "MS" ? "Ms " : ""
  const phone = item.phoneNumber ? ` ${item.phoneNumber}` : ""
  return `${honorific}${safeText(item.guestName)} ${partyText(item)} ${venueTime(item.expectedAt)}${phone} (${sourceLabel(item)})${icons(item)}`
}

/** Walk-in: `(walk-in)` thay nguồn booking, và `✅` vì khách đang ngồi ở bàn. */
function walkInDetails(item: DailyWalkInItem): string {
  return `${safeText(item.guestName)} ${partyText(item)} ${venueTime(item.startedAt)} (walk-in) ✅`
}

function occupantsOf(input: DailyBookingTextInput): Occupant[] {
  const active = input.bookings.filter((item) => item.status === "BOOKED" || item.status === "CHECKED_IN")
  return [
    ...active.map((item) => ({
      at: item.expectedAt,
      sortKey: item.id,
      text: bookingDetails(item),
      tableCodes: item.tableCodes.map((code) => code.toUpperCase()),
    })),
    ...input.walkIns.map((item) => ({
      at: item.startedAt,
      // Walk-in và booking có thể trùng id; cộng thêm một khoảng để thứ tự vẫn xác định.
      sortKey: item.id + 1_000_000,
      text: walkInDetails(item),
      tableCodes: item.tableCodes.map((code) => code.toUpperCase()),
    })),
  ]
}

/** Khách trên một dòng, xếp trái sang phải theo giờ đến rồi tới id. */
function renderOccupants(occupants: Occupant[]): string {
  return [...occupants]
    .sort((left, right) => left.at.getTime() - right.at.getTime() || left.sortKey - right.sortKey)
    .map((occupant) => occupant.text)
    .join(" / ")
}

/** Mục SOCIAL: nhóm có tên mỗi nhóm một dòng, khách lẻ gộp một dòng cuối. */
function socialSection(groups: readonly DailySocialGroupItem[]): string | null {
  if (!groups.length) return null
  const guests = (items: readonly DailySocialGroupItem[]) => items.reduce((sum, group) => sum + group.partySize, 0)
  const anonymous = groups.filter((group) => group.guestName === null)
  return [
    `SOCIAL (${groups.length} nhóm, ${guests(groups)} khách)`,
    ...groups.flatMap((group) =>
      group.guestName === null
        ? []
        : [`-${safeText(group.guestName)} ${partyText(group)} ${venueTime(group.startedAt)}`],
    ),
    ...(anonymous.length ? [`-Khách lẻ: ${guests(anonymous)}p (${anonymous.length} nhóm)`] : []),
  ].join("\n\n")
}

function lineLabel(line: TableLine): string {
  return line.sofa ? `${line.display} (sofa)` : line.display
}

/**
 * Pure, deterministic and privacy-allowlisted formatter for US-07.
 *
 * 17/12/2026: `Bàn Out`, `Bàn Huỷ` tự đếm và `Tổng bàn/ Tổng khách` gộp Walk-in (`shiftTotals`).
 *
 * Bốn mục `Bàn Out`, `Bàn Huỷ`, `Khách vào trước 21:30` và `Khách vào sau 21:30` (TU-51) cùng
 * `Tổng khách đã đến` (feedback 04/12/2026) cố ý để trống: Lễ tân tự điền khi chốt ca, vì chỉ
 * họ biết số thật.
 *
 * `Tổng bàn đặt` và `Tổng khách đặt` vẫn tự tính và đếm theo BOOKING — một booking nhiều bàn,
 * hay một booking nằm trên nhiều dòng ghép, vẫn chỉ là một bàn đặt. Cách hiển thị dòng không
 * đổi được hai số này, và walk-in không bao giờ vào đó.
 */
export function formatDailyBookingText(input: DailyBookingTextInput): string {
  const blank = input.floorTables ? VENUE_META[12] : undefined
  const title = dateTitle(input.businessDate, blank?.name)
  const sections: string[] = [title]
  const highlight = new Set((input.highlightTables ?? []).map((code) => code.toUpperCase()))
  const lines = linesOf(input.layout, highlight)
  const occupants = occupantsOf(input)

  const byCode = new Map<string, TableLine[]>()
  for (const line of lines) {
    for (const code of line.codes) {
      const bucket = byCode.get(code)
      if (bucket) bucket.push(line)
      else byCode.set(code, [line])
    }
  }
  // Một khách nằm trên mọi dòng chứa bàn của họ: booking giữ cụm A1+A2 và thêm bàn A5 hiện ở
  // hai dòng, đúng như trên sơ đồ.
  // Feedback 07/12/2026 (a Hưng): bỏ hẳn mục "CHƯA GÁN BÀN". Khách không còn bàn nào trên sơ
  // đồ (vd. đã tới rồi trả bàn) thì không in ra đâu cả; các số tự tính bên dưới không đổi.
  const onLine = new Map<TableLine, Occupant[]>()
  for (const occupant of occupants) {
    const targets = new Set<TableLine>()
    for (const code of occupant.tableCodes) {
      for (const line of byCode.get(code) ?? []) targets.add(line)
    }
    for (const line of targets) {
      const bucket = onLine.get(line)
      if (bucket) bucket.push(occupant)
      else onLine.set(line, [occupant])
    }
  }

  const renderLine = (line: TableLine): string => {
    const details = renderOccupants(onLine.get(line) ?? [])
    return `-${lineLabel(line)}:${details ? ` ${details}` : ""}`
  }

  const order: readonly string[] = blank?.exportZoneOrder ?? ZONE_ORDER
  const blankIcons: Record<string, string> = { VIP: "👑", B: "🅑", S: "🅢", A: "🅐", DUNG: "🅓", N: "🅝" }
  for (const zone of order) {
    const zoneLines = lines.filter((line) => line.zone === zone)
    // Khu không có bàn nào trên sơ đồ thì không in tiêu đề rỗng.
    if (!zoneLines.length && zone !== order[0]) continue
    const rows = zone === order[0] ? [`-BC (Bàn Chờ +${input.waitlistCount}):`] : []
    rows.push(...zoneLines.map(renderLine))
    const label = ZONE_LABEL[zone as KnownZone] ?? safeText(zoneLines[0]?.zoneName ?? zone).toUpperCase()
    const heading = blank && blankIcons[zone] ? `${blankIcons[zone]} ${label}` : label
    sections.push([heading, ...rows].join("\n\n"))
  }

  const extraZones = [...new Set(lines.map((line) => line.zone))]
    .filter((zone) => !order.includes(zone) && zone !== "MULTI_ZONE")
    .sort((left, right) => left.localeCompare(right, "vi", { numeric: true }))
  for (const zone of extraZones) {
    const zoneLines = lines.filter((line) => line.zone === zone)
    const zoneName = zoneLines[0]?.zoneName ?? zone
    sections.push([`KHU ${safeText(zoneName)}`, ...zoneLines.map(renderLine)].join("\n\n"))
  }

  const multiZone = lines.filter((line) => line.zone === "MULTI_ZONE")
  if (multiZone.length) {
    sections.push([blank ? "🔗 LIÊN KHU" : "LIÊN KHU", ...multiZone.map(renderLine)].join("\n\n"))
  }

  const social = socialSection(input.socialGroups ?? [])
  if (social) sections.push(social)

  // Feedback 08/12/2026 (a Hưng): số trong các dòng dưới lấy từ cửa sổ "Đếm khách" (Lễ tân nhập
  // tay) và ba dòng bàn tự đếm; không còn tự tính từ danh sách booking.
  const count = input.guestCount
  const live = input.liveCounts
  const totals: ExportShiftTotals = input.shiftTotals ?? {
    tables: count.bookedTables + live.walkInTables,
    guests: count.bookedGuests,
    cancelledTables: 0,
    outTables: 0,
  }
  const statistics = [
    `Khách vào trước ${GUEST_COUNT_SPLIT_LABEL}: ${count.arrivedBefore}`,
    `Khách vào sau ${GUEST_COUNT_SPLIT_LABEL}: ${count.arrivedAfter}`,
    `Tổng bàn/ Tổng khách: ${totals.tables}/${totals.guests}`,
    ...guestMixStatistics(input.guestMix, totals.guests),
    `Tổng bàn Walk-in: ${live.walkInTables}`,
    `Tổng bàn Đã đặt: ${live.bookedTables}`,
    `Tổng bàn Đang sử dụng: ${live.inUseTables}`,
    ...(input.floorTables ? [`Tổng số bàn hiện tại: ${input.floorTables.current}/${input.floorTables.total}`] : []),
    `Bàn khách từng đặt bàn O: ${count.returningGuests}`,
    `Bàn khách chưa từng đặt bàn N: ${count.newGuests}`,
    `Tổng khách đã đến: ${count.arrivedTotal}`,
  ].join("\n")
  const legend = [
    "⭐️Sếp đặt",
    "💎Khách cổ đông",
    "O Khách từng đặt bàn",
    "N Khách chưa từng đặt",
    "📌Chỉ định",
    "🎂Sinh nhật",
    "📝Khách sự kiện",
    "✅bàn đã tới",
  ].join("\n")
  sections.push(`_____\nBàn Out: ${totals.outTables}\n\nBàn Huỷ: ${totals.cancelledTables}`, title, statistics, legend)
  return `${sections.join("\n\n")}\n`
}
