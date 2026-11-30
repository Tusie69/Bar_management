import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import type { BookingClassification, BookingStatus } from './booking.repository.js'

interface ExportRow extends RowDataPacket {
  id: number
  guest_name: string
  party_size: number
  expected_at: Date
  checked_in_at: Date | null
  status: BookingStatus
  customer_classification: BookingClassification | null
  is_birthday: number
  is_boss_table: number
  is_designated: number
  social_platform: string | null
  honorific: string | null
  source_code: string
  allocation_id: number | null
  table_code: string | null
  zone_code: string | null
  zone_name: string | null
  /** TU-51: id cụm ghép đang hoạt động của bàn này; NULL khi bàn không ghép. */
  active_group_id: number | null
}

interface WaitlistCountRow extends RowDataPacket {
  waiting_count: number
}

export interface BookingExportMetadata {
  bossTable: boolean
  returningCustomer: boolean | null
  designated: boolean
  birthday: boolean
  round: 1 | 2 | null
}

/** Một bàn vật lý đã gán cho booking, kèm trạng thái ghép ĐANG hiệu lực của nó. */
export interface ExportTable {
  code: string
  zoneCode: string
  zoneName: string
  /**
   * TU-51 — id cụm ghép đang hoạt động của bàn này, `null` khi bàn không ghép.
   *
   * Chỉ được điền từ cụm chưa bị tách (`table_groups.dissolved_at IS NULL`) và từ thành viên
   * còn hiệu lực. Lịch sử ghép (`table_group_members.left_at IS NOT NULL`, cụm đã dissolve)
   * không bao giờ chảy vào đây, nên dấu `+` trong text luôn là trạng thái hiện tại.
   */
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
  honorific: 'MR' | 'MS' | null
  tables: ExportTable[]
  metadata: BookingExportMetadata
}

export interface DailyBookingTextInput {
  businessDate: string
  bookings: DailyBookingTextItem[]
  waitlistCount: number
}

const ZONE_ORDER = ['A', 'B', 'C', 'BAR'] as const
const FIXED_TABLE_ORDER: Record<(typeof ZONE_ORDER)[number], string[]> = {
  // TU-51: thứ tự Khu A theo sơ đồ thực tế — A0 trước A10, A10 trước A1.
  A: ['A0', 'A10', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6'],
  B: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'],
  C: ['C1', 'C2', 'C4', 'C5'],
  BAR: ['1+2', '3+4', '5+6', '7+8', '9+10', '11+12', '13+14', '15+16', '17+18', '19', '20+21'],
}
const ZONE_LABEL: Record<(typeof ZONE_ORDER)[number], string> = {
  A: 'KHU A',
  B: 'KHU B',
  C: 'KHU C',
  BAR: 'QUẦY BAR',
}
const PHONE_LIKE = /(?:\+?84|0)(?:[\s().-]*\d){8,10}/g

function safeText(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(PHONE_LIKE, '[đã ẩn SĐT]').replace(/\s{2,}/g, ' ').trim()
}

function dateTitle(businessDate: string): string {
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
  return `Danh sách bàn đặt 21Gam ${weekday}, ${day}/${month}`
}

function venueTime(value: Date): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(value).replace(':', 'h')
}

function barSeatNumber(code: string): number | null {
  const match = /^BAR0?([1-9]|1\d|2[01])$/.exec(code.toUpperCase())
  return match ? Number(match[1]) : null
}

function barLabel(codes: string[]): string {
  const seats = codes.map(barSeatNumber).filter((seat): seat is number => seat !== null).sort((a, b) => a - b)
  if (seats.length === codes.length && seats.length > 0) return seats.join('+')
  return codes.join('+')
}

/**
 * TU-51 — một "ô" trên mẫu text: những bàn luôn in chung vì chúng là MỘT vị trí vật lý, không
 * phải vì ai ghép chúng lại. Hai nửa sofa B11/B12 là ô `B1`, các ghế quầy trong cùng một ô
 * `1+2` là một ô. Ghép bàn được xử lý ở tầng trên, trên các ô này.
 */
interface TableUnit {
  /** Khoá vị trí vật lý, cũng dùng để nhận ra ô ghế quầy. */
  key: string
  label: string
  zones: string[]
  groupIds: number[]
}

/** Ô ghế quầy cố định chứa ghế này, ví dụ BAR09 → `9+10`. */
function barSlotOf(code: string): string | null {
  const seat = barSeatNumber(code)
  if (seat === null) return null
  return FIXED_TABLE_ORDER.BAR.find((slot) => slot.split('+').map(Number).includes(seat)) ?? null
}

function slotKey(table: ExportTable): string {
  const code = table.code.toUpperCase()
  if (table.zoneCode.toUpperCase() === 'BAR') {
    const slot = barSlotOf(code)
    if (slot) return `BAR:${slot}`
  }
  if (code === 'B11' || code === 'B12') return 'B:B1'
  if (code === 'B21' || code === 'B22') return 'B:B2'
  return `T:${code}`
}

function unitLabel(key: string, codes: string[]): string {
  if (key === 'B:B1') return 'B1'
  if (key === 'B:B2') return 'B2'
  if (key.startsWith('BAR:')) return barLabel(codes)
  return codes[0] ?? ''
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
    label: unitLabel(key, members.map((member) => member.code.toUpperCase())),
    zones: [...new Set(members.map((member) => member.zoneCode.toUpperCase()))],
    groupIds: [...new Set(members.map((member) => member.groupId).filter((id): id is number => id !== null))],
  }))
}

/** Một dòng bàn trong text: nhãn, khu, và ô ghế quầy cố định nếu cụm chỉ gồm một ô quầy. */
interface TableCluster {
  label: string
  zone: string
  barSlot: string | null
}

function clusterOf(units: TableUnit[]): TableCluster {
  const ordered = [...units].sort((left, right) => unitRank(left) - unitRank(right)
    || left.label.localeCompare(right.label, 'vi', { numeric: true }))
  const zones = [...new Set(ordered.flatMap((unit) => unit.zones))]
  const barUnit = ordered.length === 1 && ordered[0]!.key.startsWith('BAR:') ? ordered[0]! : null
  return {
    label: ordered.map((unit) => unit.label).join('+'),
    zone: zones.length === 1 ? zones[0]! : 'MULTI_ZONE',
    barSlot: barUnit ? barUnit.key.slice('BAR:'.length) : null,
  }
}

function unitRank(unit: TableUnit): number {
  const zone = unit.zones[0] ?? ''
  return ZONE_ORDER.indexOf(zone as (typeof ZONE_ORDER)[number]) * 1000 + tableRank(zone, unit.label)
}

/**
 * TU-51 — các cụm bàn của MỘT booking, theo trạng thái ghép đang hiệu lực.
 *
 * Cùng booking không đủ để nối bằng `+`: chỉ các ô thuộc cùng một `groupId` đang hoạt động mới
 * về một cụm. Bàn không ghép, và bàn đã tách (đã mất `groupId`), thành cụm riêng — tức là dòng
 * riêng trong text. Một bàn vật lý chỉ thuộc tối đa một cụm đang hoạt động, điều này do
 * `uq_group_member_active` trong database bảo đảm, nên gom theo `groupId` là đủ.
 */
function clustersOf(item: DailyBookingTextItem): TableCluster[] {
  const units = unitsOf(item.tables)
  if (!units.length) return [{ label: 'Chưa gán', zone: 'UNASSIGNED', barSlot: null }]
  const groups: Array<{ groupId: number | null; units: TableUnit[] }> = []
  for (const unit of units) {
    const groupId = unit.groupIds[0] ?? null
    const existing = groupId === null ? undefined : groups.find((group) => group.groupId === groupId)
    if (existing) existing.units.push(unit)
    else groups.push({ groupId, units: [unit] })
  }
  return groups.map((group) => clusterOf(group.units))
}

/** Một dòng text: một cụm bàn của một booking. */
interface ZoneEntry {
  item: DailyBookingTextItem
  cluster: TableCluster
}

function entriesOf(bookings: DailyBookingTextItem[]): ZoneEntry[] {
  return bookings.flatMap((item) => clustersOf(item).map((cluster) => ({ item, cluster })))
}

/**
 * TU-51 — thứ tự Khu A. Mã bàn Khu A không sắp được bằng so sánh chuỗi (`A10` phải đứng trước
 * `A1`) nên dùng danh sách đã duyệt; mã ngoài danh sách (A7, A11, A12…) xếp sau toàn bộ danh
 * sách và theo số, nên bàn nhiều chữ số không bị gom vào chỗ của bàn một chữ số.
 */
function zoneATableRank(label: string): number {
  const order = FIXED_TABLE_ORDER.A
  const exact = order.indexOf(label)
  if (exact >= 0) return exact
  // Cụm ghép (`A1+A2`) xếp theo bàn đầu của cụm, nên các dòng cụm ghép cũng theo thứ tự sơ đồ.
  const first = label.split('+')[0] ?? label
  const firstExact = order.indexOf(first)
  if (firstExact >= 0) return firstExact
  const numeric = /^A(\d+)$/.exec(first)
  return numeric ? order.length + Number(numeric[1]) : order.length + 1_000
}

function tableRank(zone: string, label: string): number {
  if (!ZONE_ORDER.includes(zone as (typeof ZONE_ORDER)[number])) return Number.MAX_SAFE_INTEGER
  if (zone === 'A') return zoneATableRank(label)
  const order = FIXED_TABLE_ORDER[zone as (typeof ZONE_ORDER)[number]]
  const exact = order.indexOf(label)
  if (exact >= 0) return exact
  if (zone === 'BAR') {
    const firstSeat = Number(label.split('+')[0])
    const containing = order.findIndex((slot) => slot.split('+').map(Number).includes(firstSeat))
    if (containing >= 0) return containing
  }
  const firstCode = label.split('+')[0] ?? label
  const prefix = order.findIndex((slot) => firstCode.startsWith(slot))
  return prefix >= 0 ? prefix : order.length
}

function icons(item: DailyBookingTextItem): string {
  const values = [
    item.metadata.bossTable ? '⭐️' : '',
    item.metadata.returningCustomer === true ? '🔥' : '',
    item.metadata.designated ? '📌' : '',
    item.metadata.birthday ? '🎂' : '',
    item.status === 'CHECKED_IN' ? '✅' : '',
    item.metadata.round === 1 ? '1️⃣' : '',
    item.metadata.round === 2 ? '2️⃣' : '',
  ].filter(Boolean)
  return values.length ? ` ${values.join(' ')}` : ''
}

function sourceLabel(item: DailyBookingTextItem): string {
  if (item.sourceCode === 'SOCIAL') return safeText(item.socialPlatform ?? 'Social')
  return ({ HOTLINE: 'hotline', FANPAGE: 'FB', ZALO: 'Zalo', SHAREHOLDER: 'CĐ', STAFF: 'NV', OTHER: 'khác' } as Record<string, string>)[item.sourceCode]
    ?? safeText(item.sourceCode)
}

function bookingDetails(item: DailyBookingTextItem): string {
  const honorific = item.honorific === 'MR' ? 'Mr ' : item.honorific === 'MS' ? 'Ms ' : ''
  return `${honorific}${safeText(item.guestName)} ${item.partySize}p ${venueTime(item.expectedAt)} (${sourceLabel(item)})${icons(item)}`
}

function slotLabel(zone: (typeof ZONE_ORDER)[number], slot: string): string {
  return zone === 'A' && /^A[1-6]$/.test(slot) || zone === 'B' && /^(B1|B2)$/.test(slot)
    ? `${slot} (sofa)`
    : slot
}

/** Ô cố định mà cụm này chiếm trong khu, dùng để in cụm vào đúng dòng mẫu. */
function outputSlot(entry: ZoneEntry, zone: (typeof ZONE_ORDER)[number]): string {
  if (zone !== 'BAR') return entry.cluster.label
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
    return (leftZoneRank < 0 ? ZONE_ORDER.length : leftZoneRank)
      - (rightZoneRank < 0 ? ZONE_ORDER.length : rightZoneRank)
      || tableRank(leftZone, leftLabel) - tableRank(rightZone, rightLabel)
      || leftLabel.localeCompare(rightLabel, 'vi', { numeric: true })
      || left.item.expectedAt.getTime() - right.item.expectedAt.getTime()
      || left.item.id - right.item.id
  })
}

/**
 * Pure, deterministic and privacy-allowlisted formatter for US-07.
 *
 * TU-51 — bốn mục `Bàn Out`, `Bàn Huỷ`, `Khách vào trước 21:30` và `Khách vào sau 21:30` cố ý
 * để trống: Lễ tân tự điền khi chốt ca, vì chỉ họ biết số thật. Hai mục `Tổng bàn đặt` và
 * `Tổng khách đặt` vẫn tự tính và đếm theo BOOKING (một booking nhiều bàn, hay một booking có
 * nhiều cụm ghép, vẫn chỉ là một bàn đặt) — cách hiển thị cụm ghép không đổi được hai số này.
 */
export function formatDailyBookingText(input: DailyBookingTextInput): string {
  const active = input.bookings.filter((item) => item.status === 'BOOKED' || item.status === 'CHECKED_IN')
  const title = dateTitle(input.businessDate)
  const sections: string[] = [title]
  const entries = entriesOf(active)

  for (const zone of ZONE_ORDER) {
    const zoneEntries = ordered(entries.filter((entry) => entry.cluster.zone === zone), zone)
    const used = new Set<ZoneEntry>()
    const rows: string[] = []
    if (zone === 'A') rows.push(`-BC (Bàn Chờ +${input.waitlistCount}):`)
    for (const slot of FIXED_TABLE_ORDER[zone]) {
      const matches = zoneEntries.filter((entry) => outputSlot(entry, zone) === slot)
      matches.forEach((entry) => used.add(entry))
      const details = matches.map((entry) => bookingDetails(entry.item)).join(' / ')
      rows.push(`-${slotLabel(zone, slot)}:${details ? ` ${details}` : ''}`)
    }
    for (const entry of zoneEntries.filter((candidate) => !used.has(candidate))) {
      rows.push(`-${entry.cluster.label}: ${bookingDetails(entry.item)}`)
    }
    sections.push([ZONE_LABEL[zone], ...rows].join('\n\n'))
  }

  const additionalZones = [...new Set(entries.map((entry) => entry.cluster.zone))]
    .filter((zone) => !ZONE_ORDER.includes(zone as (typeof ZONE_ORDER)[number])
      && zone !== 'UNASSIGNED' && zone !== 'MULTI_ZONE')
    .sort((left, right) => left.localeCompare(right, 'vi', { numeric: true }))
  for (const zone of additionalZones) {
    const zoneName = active.flatMap((item) => item.tables).find((table) => table.zoneCode === zone)?.zoneName
    const rows = ordered(entries.filter((entry) => entry.cluster.zone === zone), zone)
      .map((entry) => `-${entry.cluster.label}: ${bookingDetails(entry.item)}`)
    sections.push([`KHU ${safeText(zoneName ?? zone)}`, ...rows].join('\n\n'))
  }

  const unassigned = entries.filter((entry) => entry.cluster.zone === 'UNASSIGNED')
  const multiZone = entries.filter((entry) => entry.cluster.zone === 'MULTI_ZONE')
  if (unassigned.length) {
    sections.push(['CHƯA GÁN BÀN', ...ordered(unassigned, 'UNASSIGNED')
      .map((entry) => `-${entry.cluster.label}: ${bookingDetails(entry.item)}`)].join('\n\n'))
  }
  if (multiZone.length) {
    sections.push(['LIÊN KHU', ...ordered(multiZone, 'MULTI_ZONE')
      .map((entry) => `-${entry.cluster.label}: ${bookingDetails(entry.item)}`)].join('\n\n'))
  }

  const returning = active.filter((item) => item.metadata.returningCustomer === true).length
  const newCustomers = active.filter((item) => item.metadata.returningCustomer === false).length
  const statistics = [
    'Khách vào trước 21:30:',
    'Khách vào sau 21:30:',
    `Tổng bàn đặt/ Tổng khách đặt: ${active.length}/${active.reduce((total, item) => total + item.partySize, 0)}`,
    `Bàn khách từng đặt bàn O: ${returning}`,
    `Bàn khách chưa từng đặt bàn N: ${newCustomers}`,
    `Tổng khách đã đến: ${active.filter((item) => item.status === 'CHECKED_IN').reduce((total, item) => total + item.partySize, 0)}`,
  ].join('\n')
  const legend = ['⭐️Bàn sếp', '🔥Khách từng đặt bàn', '📌Chỉ định', '🎂Sinh nhật', '✅bàn đã tới', '1️⃣ bàn đặt lượt 1', '2️⃣ bàn đặt lượt 2'].join('\n')
  sections.push('_____\nBàn Out:\n\nBàn Huỷ:', title, statistics, legend)
  return `${sections.join('\n\n')}\n`
}

async function loadBookingRows(connection: PoolConnection, actor: AuthenticatedActor, businessDate: string) {
  const [rows] = await connection.execute<ExportRow[]>(
    `SELECT r.id, COALESCE(r.contact_name, c.display_name, 'Khách') AS guest_name,
       r.party_size, r.expected_at, r.checked_in_at, r.status, r.customer_classification, r.is_birthday,
       r.is_boss_table, r.is_designated, r.social_platform, r.honorific, bs.code AS source_code,
       a.id AS allocation_id, dt.code AS table_code, z.code AS zone_code, z.name AS zone_name,
       lg.id AS active_group_id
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
     LEFT JOIN zones AS z ON z.organization_id = r.organization_id
       AND z.venue_id = r.venue_id AND z.id = dt.zone_id
     -- TU-51: cum ghep dang hieu luc cua ban nay.
     --
     -- Nguon su that la cum LAYOUT cua migration 0017: theo quyet dinh C1 (anh Luan, hop
     -- 08/11/2026) mot cum ban ghep la thuc the LAYOUT, ton tai truoc khi co khach va song
     -- den khi le tan Tach ban. Day cung la cum ma so do ban cua Le tan ve, nen text va so
     -- do khong the lech nhau. (Chu thich trong SQL de khong dau: template literal.)
     --
     -- Co y KHONG dung cum CLAIM: no duoc sinh ra chi vi mot booking giu nhieu hon mot ban,
     -- nen suy ra dau + tu no dung la "suy luan cac ban ghep chi vi chung cung booking".
     --
     -- table_group_members la bang append-only: dong da co left_at la lich su, va dieu kien
     -- left_at IS NULL cung voi dissolved_at IS NULL loai het lich su o day. Cum LAYOUT song
     -- qua nhieu ngay nghiep vu nen khong loc theo ngay.
     LEFT JOIN table_group_members AS m ON m.organization_id = r.organization_id
       AND m.venue_id = r.venue_id AND m.table_id = a.table_id AND m.left_at IS NULL
     LEFT JOIN table_groups AS lg ON lg.organization_id = m.organization_id
       AND lg.venue_id = m.venue_id AND lg.id = m.group_id
       AND lg.origin = 'LAYOUT' AND lg.dissolved_at IS NULL
     WHERE r.organization_id = ? AND r.venue_id = ? AND r.business_date = ?
     ORDER BY r.expected_at, r.id, a.id`,
    [actor.organizationId, actor.venueId, businessDate],
  )
  return rows
}

function normalizeBookings(rows: ExportRow[]): DailyBookingTextItem[] {
  const items = new Map<number, DailyBookingTextItem>()
  for (const row of rows) {
    let item = items.get(Number(row.id))
    if (!item) {
      item = {
        id: Number(row.id), guestName: row.guest_name, partySize: Number(row.party_size),
        expectedAt: row.expected_at, checkedInAt: row.checked_in_at, status: row.status,
        sourceCode: row.source_code, socialPlatform: row.social_platform,
        honorific: row.honorific === 'MR' || row.honorific === 'MS' ? row.honorific : null, tables: [],
        metadata: {
          bossTable: Number(row.is_boss_table) !== 0,
          returningCustomer: row.customer_classification === 'RETURNING'
            ? true
            : row.customer_classification === 'NEW' ? false : null,
          designated: Number(row.is_designated) !== 0,
          birthday: Number(row.is_birthday) !== 0,
          round: null,
        },
      }
      items.set(item.id, item)
    }
    if (row.allocation_id !== null && row.table_code && row.zone_code && row.zone_name
      && !item.tables.some((table) => table.code === row.table_code)) {
      item.tables.push({
        code: row.table_code,
        zoneCode: row.zone_code,
        zoneName: row.zone_name,
        groupId: row.active_group_id === null ? null : Number(row.active_group_id),
      })
    }
  }
  return [...items.values()]
}

/** One consistent MySQL snapshot; deliberately excludes every phone/customer identifier field. */
export async function getDailyBookingTextInput(
  actor: AuthenticatedActor,
  businessDate: string,
): Promise<DailyBookingTextInput> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const rows = await loadBookingRows(connection, actor, businessDate)
    const [waitlistRows] = await connection.execute<WaitlistCountRow[]>(
      `SELECT COUNT(*) AS waiting_count FROM waitlist_entries
       WHERE organization_id = ? AND venue_id = ? AND business_date = ?
         AND status IN ('WAITING','CONTACTING','OFFERED')`,
      [actor.organizationId, actor.venueId, businessDate],
    )
    await connection.commit()
    // TU-51: không còn đọc bàn OUT_OF_SERVICE và không còn tính mốc 21:30 — bốn mục đó đã
    // thành ô trống cho Lễ tân tự điền, nên truy vấn tương ứng bị bỏ hẳn thay vì bỏ qua kết quả.
    return {
      businessDate,
      bookings: normalizeBookings(rows),
      waitlistCount: Number(waitlistRows[0]?.waiting_count ?? 0),
    }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}
