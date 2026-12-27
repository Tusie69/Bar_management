/**
 * Xuất text đặt bàn hằng ngày cho Lễ tân (US-07 / TU-04, TU-50, TU-51).
 *
 * **Feedback 04/12/2026 (a Hưng) — đổi chiều của cả module này.**
 *
 * Trước đây text đi TỪ BOOKING: truy vấn bắt đầu ở `reservations` rồi suy ra dòng bàn từ
 * allocation của booking. Hệ quả là form không bao giờ đồng bộ được với sơ đồ:
 *
 * - ngày chưa có booking thì không có dòng nào, nên quan hệ ghép bàn biến mất;
 * - cụm ghép không trùng tên ô mẫu (`C1+C2`, `B3+B4`) rơi xuống cuối khu, Lễ tân quét theo
 *   mẫu thì tưởng mất khách — đúng triệu chứng "nhóm bàn khu B và C không hiển thị";
 * - ghế quầy bị ép về các ô cố định `1+2`, `3+4`… nên không theo quy ước ghép;
 * - khách đang ngồi mà không có booking (walk-in) không có dòng nào cả.
 *
 * Giờ text đi TỪ SƠ ĐỒ: mỗi dòng là một cụm ghép đang hiệu lực hoặc một bàn đơn, lấy thẳng
 * từ `dining_tables` + cụm `LAYOUT` chưa tách. Booking và lượt khách được *gắn lên* các dòng
 * đó. Sơ đồ và text vì vậy không thể lệch nhau, kể cả ngày hoàn toàn trống.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { phoneKeyRing } from './booking.repository.js'
import { revealPhoneNumber, type PhoneKeyRing } from './phone-security.js'
import type { BookingClassification, BookingStatus } from './booking.repository.js'
import {
  getReceptionGuestCount,
  getShiftGuestMix,
  getShiftTotals,
  type GuestCountValues,
} from '../reception/guest-count.repository.js'
import { layoutGroupOnDate } from '../tables/layout-day.js'
import { readVenueFeatures } from '../venues/venue-features.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { applicationNow } from '../../time/application-clock.js'
import { businessDateAt } from './business-date.js'
import { isSessionNo, type SessionNo } from '../tables/table-occupancy.js'
import { socialVisitSql } from '../tables/social-table.js'
import { referrersFromRaw, referrersRawSql } from '../referrers/referrer-model.js'
import {
  asianCountriesText, guestMixFromRow, guestMixSelect, guestMixText, guestMixTotal,
  type GuestMix, type GuestMixRow, type GuestMixTotals,
} from '../visits/guest-mix.js'


interface ExportRow extends RowDataPacket, GuestMixRow {
  id: number
  referrers_raw: string | null
  guest_name: string
  party_size: number
  expected_at: Date
  checked_in_at: Date | null
  status: BookingStatus
  customer_classification: BookingClassification | null
  is_birthday: number
  is_boss_table: number
  is_shareholder: number
  is_event_guest: number
  is_designated: number
  social_platform: string | null
  honorific: string | null
  source_code: string
  session_no: number
  phone_ciphertext: Buffer | null
  phone_key_id: number | null
  allocation_id: number | null
  table_code: string | null
}

interface LayoutRow extends RowDataPacket {
  code: string
  zone_code: string
  zone_name: string
  kind: string
  seq_no: number | null
  active_group_id: number | null
}

interface ClaimGroupRow extends RowDataPacket {
  code: string
  group_id: number
}

interface WalkInRow extends RowDataPacket, GuestMixRow {
  id: number
  guest_name: string
  guest_count: number
  started_at: Date
  table_code: string | null
}

interface WaitlistCountRow extends RowDataPacket {
  waiting_count: number
}


export interface BookingExportMetadata {
  bossTable: boolean
  /** 12/12/2026: Cổ đông. Tuỳ chọn để input cũ (test, mock) vẫn hợp lệ. */
  shareholder?: boolean
  /** 12/12/2026: Khách sự kiện — icon 📝, cùng hình tờ giấy + bút chì với sticker trên sơ đồ. */
  eventGuest?: boolean
  returningCustomer: boolean | null
  designated: boolean
  birthday: boolean
  /**
   * Phiên 1/2/3 của bàn (feedback 04/12/2026 — trước đây gọi là "lượt").
   *
   * Feedback 14/12/2026: form text KHÔNG in số phiên nữa (trước đây 1️⃣ 2️⃣ 3️⃣): chỉ Lễ tân cần biết,
   * và đã có trên sơ đồ (góc gấp). Các phiên của một bàn vẫn cùng một dòng, ngăn bằng " / ".
   * Giữ trường này cho dữ liệu; `null` cho dữ liệu không mang số phiên.
   */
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
  /**
   * Fix 13/12/2026 (Bar 15+16): cụm `CLAIM` đang mở của bàn trong ngày nghiệp vụ. Kéo bàn trống
   * thả lên bàn có khách (`combineTables`) sinh ra cụm CLAIM, và sơ đồ vẽ nó là bàn ghép — text
   * phải ghép theo, không thì sơ đồ in một cụm còn text in hai dòng rời.
   */
  claimGroupId?: number | null
}

/** Một booking của ngày nghiệp vụ. Quyết định cả dòng bàn lẫn các số tự tính. */
export interface DailyBookingTextItem {
  id: number
  guestName: string
  partySize: number
  /** 22/12/2026: số khách theo tệp, in ngay sau số khách. Tuỳ chọn để input cũ (test, mock) vẫn hợp lệ. */
  guestMix?: GuestMix | null
  expectedAt: Date
  checkedInAt: Date | null
  status: BookingStatus
  sourceCode: string
  socialPlatform: string | null
  honorific: 'MR' | 'MS' | null
  /**
   * Yêu cầu 13/12/2026: SĐT đầy đủ dạng `0xxxxxxxxx`, in ngay sau giờ tới. Chỉ có khi người
   * xuất có `customer.phone.reveal`; không có số hoặc không đủ quyền thì bỏ trống.
   */
  phoneNumber?: string | null
  /** Mã bàn đang giữ hoặc đang dùng. Khu và cụm ghép đọc từ `layout`, không lặp ở đây. */
  tableCodes: string[]
  metadata: BookingExportMetadata
  /**
   * 20/12/2026 (migration 0068): tag phụ của nguồn, theo thứ tự Lễ tân chọn — tên cổ đông ("Mr Việt") hoặc
   * nhân viên ("Bằng - PV"). In ngay trong ngoặc nguồn.
   */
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
  /** 22/12/2026: số khách theo tệp, in ngay sau số khách. Tuỳ chọn để input cũ (test, mock) vẫn hợp lệ. */
  guestMix?: GuestMix | null
  startedAt: Date
  tableCodes: string[]
}

/** 22/12/2026: một nhóm khách đứng ở khu Social trong ngày, kể cả đã về; `guestName` null là khách lẻ. */
export interface DailySocialGroupItem {
  guestName: string | null
  partySize: number
  guestMix: GuestMix | null
  startedAt: Date
}

export interface DailyBookingTextInput {
  venueId?: number
  floorTables?: { current: number; total: number }
  businessDate: string
  /** Sơ đồ bàn hiện tại. Dòng trong text sinh từ đây, kể cả ngày không có khách nào. */
  layout: ExportLayoutTable[]
  bookings: DailyBookingTextItem[]
  walkIns: DailyWalkInItem[]
  /** 22/12/2026: các nhóm khu Social, theo số thứ tự. Trống hoặc không có thì text không có mục SOCIAL. */
  socialGroups?: DailySocialGroupItem[]
  waitlistCount: number
  /**
   * Feedback 08/12/2026 (a Hưng): các dòng thống kê lấy NGUYÊN số Lễ tân nhập trong cửa sổ
   * "Đếm khách" (chưa nhập thì là 0, đúng như cửa sổ hiện).
   */
  guestCount: ExportGuestCount
  /** Feedback 08/12/2026: ba số hệ thống tự đếm, đếm theo tốp khách — xem `getLiveTableCounts`. */
  liveCounts: ExportLiveCounts
  /**
   * Yêu cầu 17/12/2026: Tổng bàn/Tổng khách toàn ca (đặt trước + Walk-in), Bàn hủy, Bàn out — xem
   * `getShiftTotals`. Không có (dữ liệu cũ, test) thì Tổng bàn = bàn đặt + bàn Walk-in, Tổng khách =
   * khách đặt, Bàn hủy / Bàn out = 0.
   */
  shiftTotals?: ExportShiftTotals
  /** 22/12/2026: khách theo tệp của cả ca, cùng tập khách tự đếm với Tổng khách — xem `getShiftGuestMix`. */
  guestMix?: GuestMixTotals
  /**
   * Việc 103 (chốt 24/12/2026): MID9 và Blank in khách Local / NNN thành hai dòng riêng ngay dưới Tổng khách. Không có
   * (21GAM) thì text giữ nguyên từng ký tự.
   */
  splitGuestMix?: boolean
  /**
   * Kế hoạch 3 cơ sở, Task 7: thứ tự khu từ `venue_settings.export_zone_order`. Dòng
   * "-BC (Bàn Chờ +n):" nằm ở khu đầu tiên. Không có (cơ sở 1) thì giữ nguyên mẫu 21Gam: khu
   * A, B, C, Quầy Bar, thứ tự bàn cố định và nhãn "(sofa)" — hai thứ đó chỉ đúng với sơ đồ
   * cơ sở 1, nên cơ sở có cấu hình xếp bàn theo số (ghế quầy theo số ghế) và không có sofa.
   */
  zoneOrder?: string[]
  /** Tên khu theo mã, cho tiêu đề khu ngoài A/B/C/BAR: in `name` viết hoa. */
  zoneNames?: Record<string, string>
  /** Tên cơ sở trên dòng tiêu đề; không có thì "21Gam" như cũ. */
  venueName?: string
  /**
   * Mốc chia K sớm / K sau, "HH:MM" (`venue_settings.guest_count_split`; biên bản họp anh Bằng
   * 14/12/2026: MID9 22:30). Không có thì 21:30 như cơ sở 1.
   */
  guestCountSplit?: string
  /**
   * 22/12/2026: mã bàn nổi bật (`venue_settings.highlight_tables`; MID9: B10). Nhãn của bàn đó in
   * `🪑 B10`. Không có thì text không đổi.
   */
  highlightTables?: string[]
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

export interface ExportShiftTotals {
  tables: number
  guests: number
  cancelledTables: number
  outTables: number
}

export interface ExportLiveCounts {
  walkInTables: number
  bookedTables: number
  inUseTables: number
}

const ZONE_ORDER = ['A', 'B', 'C', 'BAR'] as const
type KnownZone = (typeof ZONE_ORDER)[number]

/**
 * Thứ tự bàn trong khu, theo sơ đồ thực tế (TU-51 §4.1): Khu A là `A0 → A10 → A1 → A2 → …`,
 * không sắp được bằng so sánh chuỗi.
 *
 * Feedback 04/12/2026: khu BAR **không** còn danh sách ô cố định `1+2`, `3+4`… Ghế quầy xếp
 * theo số ghế và ghép theo đúng cụm trên sơ đồ, giống hệt các khu khác.
 */
const FIXED_TABLE_ORDER: Record<Exclude<KnownZone, 'BAR'>, string[]> = {
  A: ['A0', 'A10', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6'],
  B: ['B11', 'B12', 'B21', 'B22', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'],
  C: ['C1', 'C2', 'C4', 'C5'],
}
const ZONE_LABEL: Record<KnownZone, string> = {
  A: 'KHU A',
  B: 'KHU B',
  C: 'KHU C',
  BAR: 'QUẦY BAR',
}
const PHONE_LIKE = /(?:\+?84|0)(?:[\s().-]*\d){8,10}/g

function safeText(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(PHONE_LIKE, '[đã ẩn SĐT]').replace(/\s{2,}/g, ' ').trim()
}

function dateTitle(businessDate: string, venueName: string): string {
  const parts = businessDate.split('-')
  const year = Number(parts[0] ?? Number.NaN)
  const month = Number(parts[1] ?? Number.NaN)
  const day = Number(parts[2] ?? Number.NaN)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new Error('Invalid business date')
  }
  const weekday = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][
    new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay()
  ]
  return `Danh sách bàn đặt ${venueName} ${weekday}, ${day}/${month}`
}

function venueTime(value: Date): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(value).replace(':', 'h')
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

/** Thứ tự khu và luật riêng của sơ đồ cơ sở 1 (thứ tự bàn cố định, sofa). */
interface ZoneRules {
  order: readonly string[]
  venueOneLayout: boolean
}

function tableRank(zone: string, unit: TableUnit, rules: ZoneRules): number {
  if (zone === 'BAR') return unit.barSeat ?? Number.MAX_SAFE_INTEGER
  // Cơ sở khác: không có thứ tự cố định, bàn xếp theo mã so sánh tự nhiên (V2 trước V10) ở
  // bước so nhãn của `linesOf`.
  if (!rules.venueOneLayout) return Number.MAX_SAFE_INTEGER
  const order = FIXED_TABLE_ORDER[zone as Exclude<KnownZone, 'BAR'>] as string[] | undefined
  if (!order) return Number.MAX_SAFE_INTEGER
  const exact = order.indexOf(unit.label)
  if (exact >= 0) return exact
  // Mã ngoài danh sách (A7, A11, B9…) xếp sau toàn bộ danh sách và theo số, nên bàn nhiều
  // chữ số không bị gom vào chỗ của bàn một chữ số.
  const numeric = /^[A-Z]+(\d+)$/.exec(unit.label)
  return numeric ? order.length + Number(numeric[1]) : order.length + 1_000
}

function unitRank(unit: TableUnit, rules: ZoneRules): number {
  const zoneIndex = rules.order.indexOf(unit.zoneCode)
  // Nhân với một số lớn hơn mọi hạng bàn (kể cả MAX_SAFE_INTEGER của bàn không xếp) thì cộng
  // dồn sẽ tràn; khu chỉ cần so trước, nên dùng hạng bàn đã chặn trần.
  return (zoneIndex < 0 ? rules.order.length : zoneIndex) * 100_000 + Math.min(tableRank(unit.zoneCode, unit, rules), 99_999)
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

/** Nhãn đơn vị của bàn nổi bật (MID9 B10), ví dụ `🪑 B10`. */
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
function linesOf(layout: ExportLayoutTable[], rules: ZoneRules, highlight: ReadonlySet<string>): TableLine[] {
  const units = unitsOf(layout)
  // Cụm LAYOUT và cụm CLAIM có thể chồng nhau (cụm A1+A2 rồi kéo thêm A3 cho khách ngồi đó):
  // gộp bắc cầu như sơ đồ, nên mọi bàn nối nhau qua bất kỳ cụm nào về chung một dòng.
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
    if (unit.groupId !== null) {
      parent.set(`layout:${unit.groupId}`, find(`layout:${unit.groupId}`))
      union(`layout:${unit.groupId}`, unit.key)
    }
    if (unit.claimGroupId !== null) {
      parent.set(`claim:${unit.claimGroupId}`, find(`claim:${unit.claimGroupId}`))
      union(`claim:${unit.claimGroupId}`, unit.key)
    }
  }
  const groups = new Map<string, TableUnit[]>()
  for (const unit of units) {
    const key = find(unit.key)
    const bucket = groups.get(key)
    if (bucket) bucket.push(unit)
    else groups.set(key, [unit])
  }
  const lines = [...groups.values()].map((members) => {
    const ordered = [...members].sort((left, right) => unitRank(left, rules) - unitRank(right, rules)
      || left.label.localeCompare(right.label, 'vi', { numeric: true }))
    const zones = [...new Set(ordered.map((unit) => unit.zoneCode))]
    const first = ordered[0]!
    return {
      label: ordered.map((unit) => unit.label).join('+'),
      display: ordered
        .map((unit) => (unit.barSeat === null && highlight.has(unit.label) ? highlightedLabel(unit.label) : unit.label))
        .join('+'),
      zone: zones.length === 1 ? zones[0]! : 'MULTI_ZONE',
      zoneName: first.zoneName,
      codes: ordered.flatMap((unit) => unit.codes),
      rank: unitRank(first, rules),
      sofa: rules.venueOneLayout && ordered.length === 1 && SOFA_SLOT.test(first.label),
    }
  })
  return lines.sort((left, right) => left.rank - right.rank
    || left.label.localeCompare(right.label, 'vi', { numeric: true }))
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
    item.metadata.bossTable ? '⭐️' : '',
    item.metadata.shareholder ? '💎' : '',
    // Feedback 04/12/2026 (a Hưng): ký hiệu chữ thay emoji — khách đã từng đặt bàn là `O`, chưa từng là `N`.
    // `UNCLASSIFIED` (null) cố ý không in gì: Lễ tân chưa chọn thì không đoán hộ.
    item.metadata.returningCustomer === true ? 'O' : '',
    item.metadata.returningCustomer === false ? 'N' : '',
    item.metadata.designated ? '📌' : '',
    item.metadata.birthday ? '🎂' : '',
    item.metadata.eventGuest ? '📝' : '',
    item.status === 'CHECKED_IN' ? '✅' : '',
  ].filter(Boolean)
  return values.length ? ` ${values.join(' ')}` : ''
}

function sourceLabel(item: DailyBookingTextItem): string {
  if (item.sourceCode === 'SOCIAL') return safeText(item.socialPlatform ?? 'Social')
  const base = ({ HOTLINE: 'hotline', FANPAGE: 'FB', ZALO: 'Zalo', SHAREHOLDER: 'CĐ', STAFF: 'NV', OTHER: 'khác' } as Record<string, string>)[item.sourceCode]
    ?? safeText(item.sourceCode)
  const labels = (item.referrerLabels ?? []).map(safeText).filter(Boolean)
  if (!labels.length) return base
  // Hưng chốt 20/12/2026: Zalo không giữ màu chữ khi dán, nên tên cổ đông nổi bật bằng CHỮ IN HOA
  // (cùng ⭐️ Bàn sếp ở cuối dòng). Nhân viên giữ nguyên chữ thường: "NV: Bằng - PV".
  const shown = item.sourceCode === 'SHAREHOLDER' ? labels.map((label) => label.toLocaleUpperCase('vi')) : labels
  return `${base}: ${shown.join(', ')}`
}

/** "4p (Local 2, NNN Nga 2)"; chưa phân loại hoặc toàn khách Local thì chỉ "4p". */
function partyText(item: { partySize: number; guestMix?: GuestMix | null }): string {
  const mix = guestMixText(item.guestMix ?? null)
  return `${item.partySize}p${mix ? ` (${mix})` : ''}`
}

/** "NNN Âu 1, NNN Nga 2, NNN Á 4: Trung 1, Hàn 3"; ba nhóm luôn in, "Chưa rõ" chỉ in khi dữ liệu cũ có. */
function foreignGroups(totals: GuestMixTotals): string {
  return [
    `NNN Âu ${totals.european}`, `NNN Nga ${totals.russian}`,
    ...(totals.foreignUnknown > 0 ? [`Chưa rõ ${totals.foreignUnknown}`] : []),
    `NNN Á ${totals.asian}${asianCountriesText(totals.asianCountries)}`,
  ].join(', ')
}

/** Dòng khách theo tệp gộp một dòng của quán không tách dòng; `null` khi cả ca chưa có lượt nào được phân loại. */
function guestMixStatistic(totals: GuestMixTotals | undefined): string | null {
  if (!totals || guestMixTotal(totals) === 0) return null
  const unclassified = totals.unclassified > 0 ? ` | Chưa phân loại: ${totals.unclassified}` : ''
  return `Local: ${totals.local} | Khách NNN: ${guestMixTotal(totals) - totals.local} (${foreignGroups(totals)})${unclassified}`
}

/**
 * Việc 103: `Tổng khách Local` và `Tổng khách NNN`, luôn in cả khi bằng 0. Phần không vào được hai dòng này thì ghi ra,
 * không đoán hộ: khách chưa phân loại (dữ liệu cũ) một dòng, và một dòng báo lệch khi `Tổng khách` có số Lễ tân tự điền.
 */
function guestMixLines(totals: GuestMixTotals, guests: number): string[] {
  const foreign = guestMixTotal(totals) - totals.local
  const counted = totals.local + foreign + totals.unclassified
  return [
    `Tổng khách Local: ${totals.local}`,
    `Tổng khách NNN: ${foreign} (${foreignGroups(totals)})`,
    ...(totals.unclassified > 0 ? [`Khách chưa phân loại: ${totals.unclassified}`] : []),
    ...(counted === guests ? [] : [`Lưu ý: hệ thống đếm ${counted} khách, Tổng khách ghi ${guests} vì có số Lễ tân tự điền`]),
  ]
}

function bookingDetails(item: DailyBookingTextItem): string {
  const honorific = item.honorific === 'MR' ? 'Mr ' : item.honorific === 'MS' ? 'Ms ' : ''
  const phone = item.phoneNumber ? ` ${item.phoneNumber}` : ''
  return `${honorific}${safeText(item.guestName)} ${partyText(item)} ${venueTime(item.expectedAt)}${phone} (${sourceLabel(item)})${icons(item)}`
}

/** Walk-in: `(walk-in)` thay nguồn booking, và `✅` vì khách đang ngồi ở bàn. */
function walkInDetails(item: DailyWalkInItem): string {
  return `${safeText(item.guestName)} ${partyText(item)} ${venueTime(item.startedAt)} (walk-in) ✅`
}

function occupantsOf(input: DailyBookingTextInput): Occupant[] {
  const active = input.bookings.filter((item) => item.status === 'BOOKED' || item.status === 'CHECKED_IN')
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
    .join(' / ')
}

function lineLabel(line: TableLine): string {
  return line.sofa ? `${line.display} (sofa)` : line.display
}

/** Mục SOCIAL: nhóm có tên mỗi nhóm một dòng, khách lẻ gộp một dòng cuối. `null` khi cả ngày không có nhóm nào. */
function socialSection(groups: readonly DailySocialGroupItem[]): string | null {
  if (!groups.length) return null
  const guests = (items: readonly DailySocialGroupItem[]) => items.reduce((sum, group) => sum + group.partySize, 0)
  const anonymous = groups.filter((group) => group.guestName === null)
  return [
    `SOCIAL (${groups.length} nhóm, ${guests(groups)} khách)`,
    ...groups.flatMap((group) => group.guestName === null
      ? []
      : [`-${safeText(group.guestName)} ${partyText(group)} ${venueTime(group.startedAt)}`]),
    ...(anonymous.length ? [`-Khách lẻ: ${guests(anonymous)}p (${anonymous.length} nhóm)`] : []),
  ].join('\n\n')
}

/**
 * Pure, deterministic and privacy-allowlisted formatter for US-07.
 *
 * Yêu cầu 17/12/2026: `Bàn Out` và `Bàn Huỷ` (trước đây để trống cho Lễ tân tự điền) giờ tự đếm, và
 * dòng `Tổng bàn đặt/ Tổng khách đặt` thành `Tổng bàn/ Tổng khách` gộp cả Walk-in — xem `getShiftTotals`.
 *
 * Feedback 08/12/2026 (a Hưng): bảy dòng số (trước/sau 21:30, bàn/khách đặt, O, N, tổng đã đến)
 * lấy nguyên số Lễ tân nhập ở cửa sổ "Đếm khách"; ba dòng `Tổng bàn Walk-in`, `Tổng bàn Đã đặt`,
 * `Tổng bàn Đang sử dụng` do hệ thống tự đếm theo tốp khách.
 */
export function formatDailyBookingText(input: DailyBookingTextInput): string {
  const title = dateTitle(input.businessDate, input.venueName ?? '21Gam')
  const sections: string[] = [title]
  const rules: ZoneRules = input.zoneOrder === undefined
    ? { order: ZONE_ORDER, venueOneLayout: true }
    : { order: input.zoneOrder.map((zone) => zone.toUpperCase()), venueOneLayout: false }
  const highlight = new Set((input.highlightTables ?? []).map((code) => code.toUpperCase()))
  const lines = linesOf(input.layout, rules, highlight)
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
    return `-${lineLabel(line)}:${details ? ` ${details}` : ''}`
  }

  const blankIcons: Record<string, string> = {
    VIP: '👑', B: '🅑', S: '🅢', A: '🅐', DUNG: '🅓', N: '🅝', MULTI_ZONE: '🔗',
  }
  const heading = (zone: string, label: string) => {
    if (input.venueId !== 12) return label
    return blankIcons[zone] ? `${blankIcons[zone]} ${label}` : label
  }
  const zoneLabel = (zone: string, fallbackName: string | undefined): string => {
    const known = ZONE_LABEL[zone as KnownZone] as string | undefined
    return known ?? safeText(input.zoneNames?.[zone] ?? fallbackName ?? zone).toUpperCase()
  }
  const waitingZone = rules.order[0]
  for (const zone of rules.order) {
    const zoneLines = lines.filter((line) => line.zone === zone)
    // Khu không có bàn nào trên sơ đồ thì không in tiêu đề rỗng — trừ khu mang dòng Bàn Chờ.
    if (!zoneLines.length && zone !== waitingZone) continue
    const rows = zone === waitingZone ? [`-BC (Bàn Chờ +${input.waitlistCount}):`] : []
    rows.push(...zoneLines.map(renderLine))
    sections.push([heading(zone, zoneLabel(zone, zoneLines[0]?.zoneName)), ...rows].join('\n\n'))
  }

  const extraZones = [...new Set(lines.map((line) => line.zone))]
    .filter((zone) => !rules.order.includes(zone) && zone !== 'MULTI_ZONE')
    .sort((left, right) => left.localeCompare(right, 'vi', { numeric: true }))
  for (const zone of extraZones) {
    const zoneLines = lines.filter((line) => line.zone === zone)
    const zoneName = zoneLines[0]?.zoneName ?? zone
    const label = input.venueId === 12 ? zoneLabel(zone, zoneName) : `KHU ${safeText(zoneName)}`
    sections.push([heading(zone, label), ...zoneLines.map(renderLine)].join('\n\n'))
  }

  const multiZone = lines.filter((line) => line.zone === 'MULTI_ZONE')
  if (multiZone.length) {
    sections.push([heading('MULTI_ZONE', 'LIÊN KHU'), ...multiZone.map(renderLine)].join('\n\n'))
  }

  const social = socialSection(input.socialGroups ?? [])
  if (social) sections.push(social)

  // Feedback 08/12/2026 (a Hưng): số trong các dòng dưới lấy đúng số của cửa sổ "Đếm khách" — ba
  // số Lễ tân gõ tay, bốn số khách đặt tự đếm (yêu cầu 10/12/2026) và ba dòng bàn tự đếm.
  const count = input.guestCount
  const live = input.liveCounts
  const totals: ExportShiftTotals = input.shiftTotals ?? {
    tables: count.bookedTables + live.walkInTables,
    guests: count.bookedGuests,
    cancelledTables: 0,
    outTables: 0,
  }
  const splitLines = input.splitGuestMix && input.guestMix ? guestMixLines(input.guestMix, totals.guests) : []
  const guestMixLine = input.splitGuestMix ? null : guestMixStatistic(input.guestMix)
  const statistics = [
    `Khách vào trước ${input.guestCountSplit ?? '21:30'}: ${count.arrivedBefore}`,
    `Khách vào sau ${input.guestCountSplit ?? '21:30'}: ${count.arrivedAfter}`,
    `Tổng bàn/ Tổng khách: ${totals.tables}/${totals.guests}`,
    ...splitLines,
    `Tổng bàn Walk-in: ${live.walkInTables}`,
    `Tổng bàn Đã đặt: ${live.bookedTables}`,
    `Tổng bàn Đang sử dụng: ${live.inUseTables}`,
    ...(input.venueId === 12 && input.floorTables
      ? [`Tổng số bàn hiện tại: ${input.floorTables.current}/${input.floorTables.total}`] : []),
    `Bàn khách từng đặt bàn O: ${count.returningGuests}`,
    `Bàn khách chưa từng đặt bàn N: ${count.newGuests}`,
    `Tổng khách đã đến: ${count.arrivedTotal}`,
    ...(guestMixLine ? [guestMixLine] : []),
  ].join('\n')
  const legend = ['⭐️Sếp đặt', '💎Khách cổ đông', 'O Khách từng đặt bàn', 'N Khách chưa từng đặt', '📌Chỉ định', '🎂Sinh nhật', '📝Khách sự kiện', '✅bàn đã tới'].join('\n')
  sections.push(`_____\nBàn Out: ${totals.outTables}\n\nBàn Huỷ: ${totals.cancelledTables}`, title, statistics, legend)
  return `${sections.join('\n\n')}\n`
}

/**
 * Sơ đồ bàn của venue, kèm cụm ghép đang hiệu lực.
 *
 * Cố ý KHÔNG lọc theo ngày nghiệp vụ: cụm LAYOUT sống qua nhiều ngày, và sơ đồ là sơ đồ.
 * Cũng cố ý KHÔNG lọc bàn ngưng phục vụ (`OUT_OF_SERVICE`): bàn đó vẫn có dòng trong mẫu, vì mẫu
 * liệt kê đủ mọi vị trí và `Bàn Out` là ô Lễ tân tự điền (TU-51). Chỉ bàn đã bỏ khỏi sơ đồ
 * (`RETIRED`, vd. A7 từ 08/12/2026) mới không có dòng.
 */
async function loadLayout(connection: PoolConnection, actor: AuthenticatedActor, businessDate: string) {
  const [rows] = await connection.execute<LayoutRow[]>(
    `SELECT dt.code, dt.kind, dt.seq_no, z.code AS zone_code, z.name AS zone_name,
       lg.id AS active_group_id
     FROM dining_tables AS dt
     JOIN zones AS z ON z.organization_id = dt.organization_id AND z.venue_id = dt.venue_id
       AND z.id = dt.zone_id
     LEFT JOIN table_group_members AS m ON m.organization_id = dt.organization_id
       AND m.venue_id = dt.venue_id AND m.table_id = dt.id AND m.left_at IS NULL
       AND EXISTS (SELECT 1 FROM table_groups AS mg WHERE mg.venue_id = m.venue_id AND mg.id = m.group_id
         AND ${layoutGroupOnDate('mg')})
     LEFT JOIN table_groups AS lg ON lg.organization_id = m.organization_id
       AND lg.venue_id = m.venue_id AND lg.id = m.group_id
       AND lg.origin = 'LAYOUT' AND lg.dissolved_at IS NULL
     WHERE dt.organization_id = ? AND dt.venue_id = ? AND dt.status <> 'RETIRED' AND dt.kind <> 'SOCIAL'
     ORDER BY dt.code`,
    // 13/12/2026: cụm theo sơ đồ của chính ngày xuất (mỗi ngày một sơ đồ cụm).
    [businessDate, businessDate, actor.organizationId, actor.venueId],
  )
  return rows
}

/**
 * Fix 13/12/2026: cụm `CLAIM` đang mở trong ngày nghiệp vụ, cùng điều kiện sơ đồ dùng để vẽ
 * (chỗ giữ HOLD của đúng ngày, lượt ngồi USAGE còn mở từ ngày đó trở về trước).
 *
 * REC-BUG-007 (15/12/2026): lượt ngồi còn mở chỉ mang sang ngày đang chạy hoặc ngày đã qua, đúng luật của
 * `lockOccupancyConflicts` và sơ đồ ngày tương lai. Trước đây xuất text cho NGÀY MAI vẫn kéo cụm ghép đang
 * ngồi tối nay (vd. C1+C2) vào bảng ngày mai.
 */
async function loadClaimGroups(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  businessDate: string,
  now: Date = applicationNow(),
) {
  const currentBusinessDate = businessDateAt(now, await getVenueShift(actor, connection))
  const [rows] = await connection.execute<ClaimGroupRow[]>(
    `SELECT DISTINCT dt.code, g.id AS group_id
     FROM table_allocations AS a
     JOIN table_groups AS g ON g.organization_id = a.organization_id AND g.venue_id = a.venue_id
       AND g.id = a.group_id AND g.origin = 'CLAIM' AND g.dissolved_at IS NULL
     JOIN dining_tables AS dt ON dt.organization_id = a.organization_id AND dt.venue_id = a.venue_id
       AND dt.id = a.table_id
     WHERE a.organization_id = ? AND a.venue_id = ? AND a.released_at IS NULL
       AND ((a.kind = 'HOLD' AND a.business_date = ?)
         OR (a.kind = 'USAGE' AND a.business_date <= ? AND (? <= ? OR a.business_date = ?)))`,
    [actor.organizationId, actor.venueId, businessDate, businessDate, businessDate, currentBusinessDate, businessDate],
  )
  return rows
}

function normalizeLayout(rows: LayoutRow[], claimRows: ClaimGroupRow[] = []): ExportLayoutTable[] {
  const tables = new Map<string, ExportLayoutTable>()
  for (const row of rows) {
    const code = row.code.toUpperCase()
    const existing = tables.get(code)
    const groupId = row.active_group_id === null ? null : Number(row.active_group_id)
    if (existing) {
      existing.groupId ??= groupId
      continue
    }
    tables.set(code, {
      code,
      zoneCode: row.zone_code.toUpperCase(),
      zoneName: row.zone_name,
      barSeat: row.kind === 'BAR_SEAT' && row.seq_no !== null ? Number(row.seq_no) : null,
      groupId,
      claimGroupId: null,
    })
  }
  for (const row of claimRows) {
    const table = tables.get(row.code.toUpperCase())
    if (table) table.claimGroupId ??= Number(row.group_id)
  }
  return [...tables.values()]
}

async function loadBookingRows(connection: PoolConnection, actor: AuthenticatedActor, businessDate: string) {
  const [rows] = await connection.execute<ExportRow[]>(
    `SELECT r.id, COALESCE(r.contact_name, c.display_name, 'Khách') AS guest_name,
       r.party_size, ${guestMixSelect((column) => `r.${column}`)},
       r.expected_at, r.checked_in_at, r.status, r.customer_classification, r.is_birthday,
       r.is_boss_table, r.is_designated, r.is_shareholder, r.is_event_guest, r.social_platform, r.honorific, bs.code AS source_code,
       r.session_no, ${referrersRawSql('r')} AS referrers_raw,
       COALESCE(r.phone_ciphertext, c.phone_ciphertext) AS phone_ciphertext,
       COALESCE(r.phone_key_id, c.phone_key_id) AS phone_key_id, a.id AS allocation_id, dt.code AS table_code
     FROM reservations AS r
     LEFT JOIN customers AS c ON c.organization_id = r.organization_id AND c.id = r.customer_id
     JOIN booking_sources AS bs ON bs.organization_id = r.organization_id AND bs.id = r.source_id
     LEFT JOIN table_holds AS h ON h.organization_id = r.organization_id
       AND h.venue_id = r.venue_id AND h.reservation_id = r.id
     LEFT JOIN table_allocations AS a ON a.organization_id = r.organization_id AND a.venue_id = r.venue_id
       AND (a.hold_id = h.id OR (r.visit_id IS NOT NULL AND a.visit_id = r.visit_id))
       AND (a.released_at IS NULL OR
         (r.status = 'CANCELLED' AND a.release_reason = 'RESERVATION_CANCELLED') OR
         (r.status = 'NO_SHOW' AND a.release_reason = 'NO_SHOW'))
     LEFT JOIN dining_tables AS dt ON dt.organization_id = r.organization_id
       AND dt.venue_id = r.venue_id AND dt.id = a.table_id
     WHERE r.organization_id = ? AND r.venue_id = ? AND r.business_date = ?
     ORDER BY r.expected_at, r.id, a.id`,
    [actor.organizationId, actor.venueId, businessDate],
  )
  return rows
}

/**
 * Feedback 04/12/2026 — lượt khách đang mở mà không gắn booking nào: khách walk-in.
 *
 * `NOT EXISTS` trên `reservations.visit_id` là chỗ tránh đếm hai lần: booking đã check-in
 * cũng có visit, nhưng nó đã có mặt trong `loadBookingRows` rồi.
 */
async function loadWalkInRows(connection: PoolConnection, actor: AuthenticatedActor, businessDate: string) {
  const [rows] = await connection.execute<WalkInRow[]>(
    `SELECT v.id, COALESCE(v.contact_name, c.display_name, 'Khách') AS guest_name,
       v.guest_count, ${guestMixSelect((column) => `v.${column}`)}, v.started_at, dt.code AS table_code
     FROM visits AS v
     LEFT JOIN customers AS c ON c.organization_id = v.organization_id AND c.id = v.customer_id
     LEFT JOIN table_allocations AS a ON a.organization_id = v.organization_id AND a.venue_id = v.venue_id
       AND a.visit_id = v.id AND a.released_at IS NULL
     LEFT JOIN dining_tables AS dt ON dt.organization_id = a.organization_id
       AND dt.venue_id = a.venue_id AND dt.id = a.table_id
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date = ?
       AND v.ended_at IS NULL AND NOT ${socialVisitSql('v')}
       AND NOT EXISTS (SELECT 1 FROM reservations AS r
         WHERE r.organization_id = v.organization_id AND r.venue_id = v.venue_id AND r.visit_id = v.id)
     ORDER BY v.started_at, v.id`,
    [actor.organizationId, actor.venueId, businessDate],
  )
  return rows
}

interface SocialGroupRow extends RowDataPacket, GuestMixRow {
  guest_name: string | null
  guest_count: number
  started_at: Date
}

/** Mọi nhóm Social của ngày kể cả đã về; bỏ nhóm nhập nhầm và nhóm đã chuyển sang bàn (đã có dòng bàn). */
async function loadSocialGroups(
  connection: PoolConnection, actor: AuthenticatedActor, businessDate: string,
): Promise<DailySocialGroupItem[]> {
  const [rows] = await connection.execute<SocialGroupRow[]>(
    `SELECT COALESCE(v.contact_name, c.display_name) AS guest_name, v.guest_count,
       ${guestMixSelect((column) => `v.${column}`)}, v.started_at
     FROM visits AS v
     LEFT JOIN customers AS c ON c.organization_id = v.organization_id AND c.id = v.customer_id
     WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date = ?
       AND (v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR') AND ${socialVisitSql('v')}
     ORDER BY v.social_no`,
    [actor.organizationId, actor.venueId, businessDate],
  )
  return rows.map((row) => ({
    guestName: row.guest_name, partySize: Number(row.guest_count), guestMix: guestMixFromRow(row), startedAt: row.started_at,
  }))
}

/** `+84xxxxxxxxx` (E.164 đã lưu) → `0xxxxxxxxx` như Lễ tân vẫn viết. */
function displayPhone(e164: string): string {
  return e164.startsWith('+84') ? `0${e164.slice(3)}` : e164
}

/** Mở SĐT của một booking; số hỏng hoặc thiếu khoá thì bỏ trống thay vì làm hỏng cả bản xuất. */
function phoneOf(row: ExportRow, keys: PhoneKeyRing | null): string | null {
  if (!keys || !row.phone_ciphertext || row.phone_key_id === null) return null
  try {
    return displayPhone(revealPhoneNumber(row.phone_ciphertext, Number(row.phone_key_id), keys))
  } catch {
    return null
  }
}

function normalizeBookings(rows: ExportRow[], keys: PhoneKeyRing | null): DailyBookingTextItem[] {
  const items = new Map<number, DailyBookingTextItem>()
  for (const row of rows) {
    let item = items.get(Number(row.id))
    if (!item) {
      item = {
        id: Number(row.id), guestName: row.guest_name, partySize: Number(row.party_size),
        guestMix: guestMixFromRow(row),
        expectedAt: row.expected_at, checkedInAt: row.checked_in_at, status: row.status,
        sourceCode: row.source_code, socialPlatform: row.social_platform,
        honorific: row.honorific === 'MR' || row.honorific === 'MS' ? row.honorific : null, tableCodes: [],
        phoneNumber: phoneOf(row, keys),
        referrerLabels: referrersFromRaw(row.referrers_raw).map((referrer) => referrer.label),
        metadata: {
          bossTable: Number(row.is_boss_table) !== 0,
          shareholder: Number(row.is_shareholder) !== 0,
          eventGuest: Number(row.is_event_guest) !== 0,
          returningCustomer: row.customer_classification === 'RETURNING'
            ? true
            : row.customer_classification === 'NEW' ? false : null,
          designated: Number(row.is_designated) !== 0,
          birthday: Number(row.is_birthday) !== 0,
          // Giữ số phiên trong dữ liệu; phần in không ghi số phiên (feedback 14/12/2026).
          round: isSessionNo(Number(row.session_no)) ? Number(row.session_no) as SessionNo : null,
        },
      }
      items.set(item.id, item)
    }
    if (row.allocation_id !== null && row.table_code) {
      const code = row.table_code.toUpperCase()
      if (!item.tableCodes.includes(code)) item.tableCodes.push(code)
    }
  }
  return [...items.values()]
}

function normalizeWalkIns(rows: WalkInRow[]): DailyWalkInItem[] {
  const items = new Map<number, DailyWalkInItem>()
  for (const row of rows) {
    let item = items.get(Number(row.id))
    if (!item) {
      item = {
        id: Number(row.id),
        guestName: row.guest_name,
        partySize: Number(row.guest_count),
        guestMix: guestMixFromRow(row),
        startedAt: row.started_at,
        tableCodes: [],
      }
      items.set(item.id, item)
    }
    if (row.table_code) {
      const code = row.table_code.toUpperCase()
      if (!item.tableCodes.includes(code)) item.tableCodes.push(code)
    }
  }
  // Lượt khách chưa gắn bàn nào thì không có gì để in lên sơ đồ.
  return [...items.values()].filter((item) => item.tableCodes.length > 0)
}

/** One consistent MySQL snapshot; deliberately excludes every phone/customer identifier field. */
function exportGuestCount(record: GuestCountValues): ExportGuestCount {
  return {
    arrivedBefore: record.arrivedBefore,
    arrivedAfter: record.arrivedAfter,
    arrivedTotal: record.arrivedTotal,
    bookedTables: record.bookedTables,
    bookedGuests: record.bookedGuests,
    returningGuests: record.returningGuests,
    newGuests: record.newGuests,
  }
}

/**
 * Kế hoạch 3 cơ sở, Task 7: cơ sở mới khai `export_zone_order` khi provisioning. Cơ sở 1 không
 * có khoá này, nên không trả gì và formatter giữ nguyên mẫu 21Gam.
 */
/**
 * `venue_settings.highlight_tables` là mảng mã bàn. Sai dạng hoặc thiếu thì coi như không có bàn nổi bật:
 * một cấu hình hỏng không được làm hỏng cả bản xuất text.
 */
export function parseHighlightTables(raw: unknown): string[] {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw) } catch { return [] }
  }
  if (!Array.isArray(parsed) || !parsed.every((code): code is string => typeof code === 'string')) return []
  return parsed
}

async function loadHighlightTables(connection: PoolConnection, actor: AuthenticatedActor): Promise<string[]> {
  const [rows] = await connection.execute<(RowDataPacket & { value: unknown })[]>(
    "SELECT `value` FROM venue_settings WHERE organization_id = ? AND venue_id = ? AND `key` = 'highlight_tables'",
    [actor.organizationId, actor.venueId],
  )
  return parseHighlightTables(rows[0]?.value)
}

async function loadZoneSettings(
  connection: PoolConnection,
  actor: AuthenticatedActor,
): Promise<Pick<DailyBookingTextInput, 'zoneOrder' | 'zoneNames' | 'venueName' | 'guestCountSplit'>> {
  const [settings] = await connection.execute<(RowDataPacket & { key: string; value: unknown })[]>(
    "SELECT `key`, `value` FROM venue_settings WHERE organization_id = ? AND venue_id = ? AND `key` IN ('export_zone_order', 'guest_count_split')",
    [actor.organizationId, actor.venueId],
  )
  const valueOf = (key: string): unknown => settings.find((row) => row.key === key)?.value
  // Cột JSON: tuỳ driver, chuỗi "22:30" về dạng 22:30 hoặc "22:30" (còn ngoặc kép): nhận cả hai.
  const splitRaw = valueOf('guest_count_split')
  const split = typeof splitRaw === 'string' ? splitRaw.replace(/^"|"$/g, '') : undefined
  const guestCountSplit = split && /^([01]\d|2[0-3]):[0-5]\d$/.test(split) ? { guestCountSplit: split } : {}
  const raw = valueOf('export_zone_order')
  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!Array.isArray(parsed) || !parsed.every((zone): zone is string => typeof zone === 'string')) return guestCountSplit
  const [zones] = await connection.execute<(RowDataPacket & { code: string; name: string })[]>(
    'SELECT code, name FROM zones WHERE organization_id = ? AND venue_id = ?',
    [actor.organizationId, actor.venueId],
  )
  const [venues] = await connection.execute<(RowDataPacket & { name: string })[]>(
    'SELECT name FROM venues WHERE organization_id = ? AND id = ?',
    [actor.organizationId, actor.venueId],
  )
  return {
    zoneOrder: parsed,
    zoneNames: Object.fromEntries(zones.map((zone) => [zone.code.toUpperCase(), zone.name])),
    ...(venues[0] ? { venueName: venues[0].name } : {}),
    ...guestCountSplit,
  }
}

export async function getDailyBookingTextInput(
  actor: AuthenticatedActor,
  businessDate: string,
  options: { includePhone?: boolean } = {},
): Promise<DailyBookingTextInput> {
  // Khoá chưa cấu hình thì vẫn xuất text, chỉ là không có SĐT.
  let keys: PhoneKeyRing | null = null
  if (options.includePhone) {
    try { keys = phoneKeyRing() } catch { keys = null }
  }
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const layoutRows = await loadLayout(connection, actor, businessDate)
    const claimRows = await loadClaimGroups(connection, actor, businessDate)
    const rows = await loadBookingRows(connection, actor, businessDate)
    const walkInRows = await loadWalkInRows(connection, actor, businessDate)
    const socialGroups = await loadSocialGroups(connection, actor, businessDate)
    const [waitlistRows] = await connection.execute<WaitlistCountRow[]>(
      `SELECT COUNT(*) AS waiting_count FROM waitlist_entries
       WHERE organization_id = ? AND venue_id = ? AND business_date = ?
         AND status IN ('WAITING','CONTACTING','OFFERED')`,
      [actor.organizationId, actor.venueId, businessDate],
    )
    // Mọi dòng số lấy từ chính cửa sổ Đếm khách (tự đếm hoặc Lễ tân điền), trong cùng ảnh chụp dữ liệu với
    // danh sách booking, nên text và cửa sổ luôn ra cùng số.
    const guestCount = await getReceptionGuestCount(actor, businessDate, connection)
    // Yêu cầu 17/12/2026: Tổng bàn/Tổng khách toàn ca, Bàn hủy, Bàn out — cùng ảnh chụp dữ liệu.
    const shiftTotals = await getShiftTotals(actor, businessDate, connection)
    const guestMix = await getShiftGuestMix(actor, businessDate, connection)
    const zoneSettings = await loadZoneSettings(connection, actor)
    const highlightTables = await loadHighlightTables(connection, actor)
    const splitGuestMix = (await readVenueFeatures(actor, connection)).guestMix
    const bookings = normalizeBookings(rows, keys)
    // REC-BUG-008 (15/12/2026): chỉ ghi dấu vết cho SĐT thật sự in ra text — `formatDailyBookingText` chỉ in
    // booking BOOKED / CHECKED_IN; booking đã huỷ hay no-show có SĐT nhưng không ra text, không được ghi là đã xuất.
    const phoneBookingIds = bookings
      .filter((item) => item.phoneNumber && (item.status === 'BOOKED' || item.status === 'CHECKED_IN'))
      .map((item) => item.id)
    if (phoneBookingIds.length) {
      // Xuất text có SĐT là mở số hàng loạt nên phải để lại dấu vết như `phone:reveal`.
      // Mỗi booking một dòng, cùng dạng với `CUSTOMER_PHONE_REVEAL`, để tra theo booking vẫn thấy.
      await connection.query(
        `INSERT INTO operation_log
          (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
           action, entity_type, entity_id, changes, reason_code, is_undoable)
         VALUES ?`,
        [phoneBookingIds.map((bookingId) => [
          actor.organizationId,
          actor.venueId,
          'USER',
          actor.userId,
          actor.membershipId,
          actor.authSessionId ?? null,
          'CUSTOMER_PHONE_EXPORT',
          'reservation',
          bookingId,
          JSON.stringify([{ type: 'phone_export', bookingId, businessDate }]),
          'BOOKING_TEXT_EXPORT',
          0,
        ])],
      )
    }
    await connection.commit()
    // TU-51: không còn đọc bàn OUT_OF_SERVICE cho `Bàn Out` và không còn tính mốc 21:30 —
    // các ô đó Lễ tân tự điền, nên truy vấn tương ứng bị bỏ hẳn thay vì bỏ qua kết quả.
    return {
      businessDate,
      layout: normalizeLayout(layoutRows, claimRows),
      bookings,
      walkIns: normalizeWalkIns(walkInRows),
      socialGroups,
      waitlistCount: Number(waitlistRows[0]?.waiting_count ?? 0),
      guestCount: exportGuestCount(guestCount),
      liveCounts: guestCount.live,
      guestMix,
      venueId: actor.venueId,
      ...(guestCount.floorTables ? { floorTables: guestCount.floorTables } : {}),
      // Yêu cầu 21/12/2026: ô nào tắt tự đếm thì text in số Lễ tân điền ở cửa sổ Đếm khách; Tổng bàn/Tổng khách
      // cộng lại từ các ô đó. Số khách Walk-in không có ô riêng nên luôn tự đếm.
      shiftTotals: {
        tables: guestCount.bookedTables + guestCount.live.walkInTables,
        guests: guestCount.bookedGuests + shiftTotals.walkInGuests,
        outTables: guestCount.exits.outTables,
        cancelledTables: guestCount.exits.cancelledTables,
      },
      ...zoneSettings,
      ...(highlightTables.length ? { highlightTables } : {}),
      ...(splitGuestMix ? { splitGuestMix } : {}),
    }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}
