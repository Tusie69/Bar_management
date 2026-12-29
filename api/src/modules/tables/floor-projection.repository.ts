import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import type { BookingReferrerView } from '../referrers/referrer-model.js'
import { readReferrersForReservations } from '../referrers/referrer.repository.js'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { sqlBoolean } from '../../database/row-value.js'
import { AppError } from '../../errors/app-error.js'
import { redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import { businessDateAt } from '../bookings/business-date.js'
import { shiftFromCutoff } from '../venues/venue-shift.js'
import {
  honorificFrom,
  iconKeysFrom,
  type BookingIconKey,
  type Honorific,
} from '../bookings/booking-flags.js'
import { guestMixFromRow, guestMixSelect, type GuestMix, type GuestMixRow } from '../visits/guest-mix.js'
import { completedTurnCounts } from '../visits/table-turn.repository.js'
import { toSessionNo, type SessionNo } from './table-occupancy.js'
import { layoutGroupOnDate } from './layout-day.js'
import { readSocialView, type SocialView } from '../social/social.repository.js'
import { applicationNow } from '../../time/application-clock.js'
import {
  deriveTableDisplayState,
  type ArrivalPhase,
  type TableDisplayState,
} from './table-display-state.js'

export type FloorClaimKind = 'RESERVATION' | 'VISIT' | 'WAITLIST_HOLD'

/**
 * Feedback 04/12/2026 (a Hưng) — một phiên của bàn trong ngày.
 *
 * Một bàn có tối đa 5 phiên (1–5, từ 14/12/2026) cùng tồn tại. `claim` của bàn là phiên ĐƯỢC HIỂN THỊ
 * (phiên đang sử dụng, không có thì phiên có giờ đến sớm nhất), còn `sessions` là đủ cả ba để
 * cửa sổ đặt bàn tô đúng màu từng icon phiên và để ô bàn biết "phiên khác sắp tới".
 *
 * `displayState` ở đây tính RIÊNG cho từng phiên bằng cùng `deriveTableDisplayState` mà bàn
 * dùng, nên màu của icon phiên không thể lệch với màu của ô bàn.
 */
export interface FloorSessionProjection {
  sessionNo: SessionNo
  kind: FloorClaimKind
  displayState: TableDisplayState
  arrivalPhase: ArrivalPhase
  guestName: string
  partySize: number
  /** Số khách theo tệp; `null` là chưa phân loại. */
  guestMix: GuestMix | null
  /** Giờ khách báo sẽ đến (booking) hoặc giờ vào bàn (đang sử dụng). */
  arrivalTime: string
  reservationId: number | null
  visitId: number | null
  holdId: number | null
  /**
   * Phiên bản của chỗ giữ, để Lễ tân check-in được MỘT phiên khác ngay tại ô bàn
   * (chốt 05/12/2026: "Check-in phiên 2 có thể thực hiện tại ô bàn").
   */
  version: number
  /** Số phút trễ của riêng phiên này (cùng công thức với ô bàn). */
  minutesLate: number
  /**
   * Feedback 05/12/2026 (a Hưng): bấm số phiên trên cửa sổ bàn thì cửa sổ chuyển hẳn sang phiên đó,
   * đủ thao tác như khi chạm ô bàn (ghép/tách, gọi khách, khách đã đến...). Vì vậy mỗi phiên mang
   * nguyên chỗ giữ của nó, dựng bằng đúng `buildClaim` mà `claim` của bàn dùng.
   */
  claim: FloorClaimProjection
}
export type FloorCustomerFlag = 'BIRTHDAY' | 'NEW' | 'RETURNING'

export interface FloorClaimProjection {
  kind: FloorClaimKind
  /** Phiên mà chỗ giữ này thuộc về (1 với dữ liệu trước feedback 04/12/2026). */
  sessionNo: SessionNo
  reservationId: number | null
  visitId: number | null
  waitlistEntryId: number | null
  /**
   * 14/12/2026: chỉ có ở chỗ giữ từ Bàn chờ gắn booking — `version` là phiên bản mục chờ, còn đây là phiên
   * bản booking để đổi bàn/ghép/đổi chỗ qua booking (kéo thả trên sơ đồ).
   */
  reservationVersion?: number | null
  holdId: number | null
  guestName: string
  /** Hồ sơ khách đang gắn; `null` là "Chưa gắn khách". */
  customerId: number | null
  phoneLast3: string | null
  partySize: number
  /** Số khách theo tệp, cùng nguồn với `partySize`; `null` là chưa phân loại. */
  guestMix: GuestMix | null
  turnNo: null
  flags: FloorCustomerFlag[]
  /** 0016's honorific, so the floor can show "Mr Nam" instead of a bare name. */
  honorific: Honorific | null
  /** 0016's is_boss_table/is_designated, as icon keys. */
  iconKeys: BookingIconKey[]
  groupId: number | null
  groupDisplayCode: string | null
  groupMemberTableIds: number[]
  startsAt: string
  deadlineAt: string | null
  holdOverdue: boolean
  paid: boolean
  origin: 'RESERVATION' | 'WALK_IN' | 'WAITLIST' | null
  sourceCode: string | null
  version: number
  lateConfirmedAt: string | null
  canCall: boolean
  /** 20/12/2026 (migration 0068): tag phụ của booking — cổ đông / nhân viên giới thiệu. */
  referrers: BookingReferrerView[]
  /** 29/12/2026: ghi chú, đã che SĐT; `null` khi trống. Khách đặt trước đã ngồi vẫn dùng ghi chú của booking. */
  note: string | null
}

export interface FloorTableProjection {
  // Legacy additive fields retained while HTTP clients migrate to the projection fields below.
  id: number
  code: string
  displayName: string
  type: 'TABLE' | 'BAR_SEAT'
  capacity: number
  area: { code: string; name: string; floor: number }
  position: { x: number; y: number }
  state: 'AVAILABLE' | 'RESERVED' | 'IN_USE' | 'OUT_OF_SERVICE'
  isBackup: boolean
  version: number
  staleFromPreviousDay: boolean
  allocationBusinessDate: string | null
  activeVisit: {
    id: number
    version: number
    tableCodes: string[]
    displayName: string
    phoneLast3: string | null
    guestCount: number
    startedAt: string
    origin: 'RESERVATION' | 'WALK_IN' | 'WAITLIST'
    paid: boolean
    note: null
  } | null

  tableId: number
  tableCode: string
  catalogStatus: 'ACTIVE' | 'OUT_OF_SERVICE'
  isSpare: boolean
  displayState: TableDisplayState
  arrivalPhase: ArrivalPhase
  arrivalTime: string | null
  minutesLate: number
  claim: FloorClaimProjection | null
  /**
   * Mọi phiên đang sống của bàn trong ngày, xếp theo số phiên. Rỗng khi bàn trống.
   * `claim` luôn là một phần tử của danh sách này khi danh sách không rỗng.
   */
  sessions: FloorSessionProjection[]
  groupId: number | null
  groupDisplayCode: string | null
  groupMemberTableIds: number[]
  /**
   * Where the claim is drawn. 'GROUP' means this table is a cluster member and the
   * cluster tile owns the display; the table's own `claim` stays populated so
   * older clients keep working.
   */
  claimOwner: 'GROUP' | 'TABLE' | null
  /**
   * C2: turns completed on this table or its cluster during the operating day
   * being viewed. The badge shows it from 1 and resets with the operating day,
   * because the count is scoped to that date and never to live state.
   */
  seatedTurnCount: number
}

export interface FloorGroupProjection {
  id: number
  symbolNo: number
  displayCode: string
  tableIds: number[]
  /**
   * C1 fields. A LAYOUT cluster exists with no guest, so these describe the
   * cluster itself; `claim` is the one booking or visit using it, if any.
   * `version` is the cluster's layout version, never a guest's version: merge and
   * split commands carry this one, commands on a guest carry claim.version.
   */
  origin?: 'CLAIM' | 'LAYOUT'
  version?: number
  name?: string
  zoneId?: number
  totalSeats?: number
  isOutOfService?: boolean
  displayState?: TableDisplayState
  claim?: FloorClaimProjection | null
  businessDate?: string
  /** One badge for the whole cluster, never one per member table. */
  seatedTurnCount?: number
}

export interface FloorProjection {
  businessDate: string
  serverNow: string
  changeSeq: string
  tables: FloorTableProjection[]
  groups: FloorGroupProjection[]
  /** 22/12/2026: các nhóm khách đứng ở khu Social; `null` khi tắt. Bàn SOCIAL không có trong `tables`. */
  social: SocialView | null
}

interface VenueProjectionRow extends RowDataPacket {
  change_seq: string
  upcoming_warning_minutes: number
  late_warning_minutes: number
  no_show_warning_minutes: number
  business_day_cutoff_local: string
}

interface LayoutMemberRow extends RowDataPacket {
  group_id: number
  table_id: number
  symbol_no: number
  name: string | null
  version: number
  business_date: Date | string
  /** Cụm mặc định mà cụm của ngày này chép từ; lượt của cụm được ghi theo cụm đó. */
  day_source_group_id: number | null
}

interface ProjectionRow extends RowDataPacket, GuestMixRow {
  table_id: number
  table_code: string
  table_display_name: string
  table_kind: 'TABLE' | 'BAR_SEAT'
  table_capacity: number
  table_status: 'ACTIVE' | 'OUT_OF_SERVICE'
  is_spare: number
  table_version: number
  pos_x: string | number | null
  pos_y: string | number | null
  zone_id: number
  zone_code: string
  zone_name: string
  allocation_id: number | null
  allocation_kind: 'HOLD' | 'USAGE' | null
  allocation_session_no: number | null
  allocation_business_date: Date | string | null
  hold_id: number | null
  visit_id: number | null
  visit_note: string | null
  reservation_note: string | null
  offer_note: string | null
  group_id: number | null
  group_symbol_no: number | null
  group_dissolved_at: Date | null
  hold_kind: 'RESERVATION' | 'WAITLIST_OFFER' | null
  hold_status: 'ACTIVE' | 'CONVERTED' | 'RELEASED' | null
  hold_version: number | null
  hold_starts_at: Date | string | null
  customer_confirmed_at: Date | string | null
  deadline_at: Date | string | null
  hold_reservation_id: number | null
  hold_waitlist_entry_id: number | null
  reservation_status: 'BOOKED' | 'CHECKED_IN' | 'CANCELLED' | 'NO_SHOW' | null
  reservation_version: number | null
  reservation_expected_at: Date | string | null
  reservation_business_date: Date | string | null
  reservation_contact_name: string | null
  reservation_party_size: number | null
  reservation_phone_last3: string | null
  reservation_classification: 'NEW' | 'RETURNING' | 'UNCLASSIFIED' | null
  reservation_is_birthday: number | null
  reservation_honorific: string | null
  reservation_is_boss_table: number | null
  reservation_is_shareholder: number | null
  reservation_is_event_guest: number | null
  reservation_is_designated: number | null
  reservation_source_code: string | null
  reservation_late_confirmed_at: Date | string | null
  linked_waitlist_entry_id: number | null
  linked_waitlist_status: string | null
  linked_waitlist_version: number | null
  offer_waitlist_entry_id: number | null
  offer_waitlist_status: string | null
  offer_waitlist_version: number | null
  offer_contact_name: string | null
  offer_party_size: number | null
  offer_phone_last3: string | null
  offer_reservation_id: number | null
  offer_reservation_contact_name: string | null
  offer_reservation_party_size: number | null
  offer_reservation_phone_last3: string | null
  offer_reservation_classification: 'NEW' | 'RETURNING' | 'UNCLASSIFIED' | null
  offer_reservation_is_birthday: number | null
  offer_reservation_honorific: string | null
  offer_reservation_is_boss_table: number | null
  offer_reservation_is_shareholder: number | null
  offer_reservation_is_event_guest: number | null
  offer_reservation_is_designated: number | null
  active_visit_id: number | null
  visit_version: number | null
  visit_contact_name: string | null
  visit_customer_name: string | null
  visit_phone_last3: string | null
  claim_customer_id: number | null
  visit_guest_count: number | null
  visit_started_at: Date | string | null
  visit_business_date: Date | string | null
  visit_origin: 'RESERVATION' | 'WALK_IN' | 'WAITLIST' | null
  visit_paid: number | null
  // B02: the booking this visit was checked in from, via reservations.visit_id.
  visit_reservation_id: number | null
  visit_reservation_classification: 'NEW' | 'RETURNING' | 'UNCLASSIFIED' | null
  visit_reservation_is_birthday: number | null
  visit_reservation_honorific: string | null
  visit_reservation_is_boss_table: number | null
  visit_reservation_is_shareholder: number | null
  visit_reservation_is_event_guest: number | null
  visit_reservation_is_designated: number | null
  visit_reservation_source_code: string | null
  visit_reservation_phone_last3: string | null
}

function dateOnly(value: Date | string | null): string | null {
  if (value === null) return null
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

function isoDateTime(value: Date | string): string {
  return (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
}

/**
 * Mã hiển thị của một cụm bàn: G01, G02, … G50.
 *
 * Trước đây hàm này trả về chữ cái kiểu Excel kèm tiền tố ◆ ('◆A'). Ký hiệu
 * đó không đến từ yêu cầu nào; trong khi đó web lại tự quy đổi nó thành "G01"
 * để vẽ pill trên sơ đồ, nên cùng một cụm mang hai tên tùy chỗ người dùng
 * nhìn. Mã này được nhân viên đọc to qua bộ đàm, nên chốt một dạng duy
 * nhất, và là dạng đọc được thành lời.
 *
 * Bộ hình (Nơ, Sao, Thoi…) ở web là một cách đọc KHÁC của cùng `symbol_no`
 * và không liên quan tới hàm này.
 *
 * `symbol_no` bị chặn trong khoảng 1..50 (`ck_table_groups_symbol`), nên hai
 * chữ số là đủ; `padStart` không cắt bớt nếu sau này nới rộng.
 */
export function groupDisplayCode(symbolNo: number): string {
  if (!Number.isSafeInteger(symbolNo) || symbolNo < 1) throw new Error('GROUP_SYMBOL_INVALID')
  return `G${String(symbolNo).padStart(2, '0')}`
}

function customerFlags(
  classification: 'NEW' | 'RETURNING' | 'UNCLASSIFIED' | null,
  isBirthday: number | null,
): FloorCustomerFlag[] {
  const flags: FloorCustomerFlag[] = []
  if (isBirthday) flags.push('BIRTHDAY')
  if (classification === 'NEW' || classification === 'RETURNING') flags.push(classification)
  return flags
}

function isActiveWaitlistStatus(status: string | null): boolean {
  return status === 'HOLD_ACTIVE' || status === 'OFFERED' || status === 'CONTACTING' || status === 'WAITING'
}

function claimKind(row: ProjectionRow): FloorClaimKind | null {
  if (row.allocation_kind === 'USAGE' && row.active_visit_id !== null) return 'VISIT'
  if (row.allocation_kind !== 'HOLD' || row.hold_status !== 'ACTIVE') return null
  if (row.hold_kind === 'WAITLIST_OFFER' && row.offer_waitlist_entry_id !== null
    && isActiveWaitlistStatus(row.offer_waitlist_status)) return 'WAITLIST_HOLD'
  if (row.hold_kind === 'RESERVATION' && row.linked_waitlist_entry_id !== null
    && row.linked_waitlist_status === 'HOLD_ACTIVE') return 'WAITLIST_HOLD'
  if (row.hold_kind === 'RESERVATION' && row.hold_reservation_id !== null
    && row.reservation_status === 'BOOKED') return 'RESERVATION'
  return null
}

/** Giờ quyết định thứ tự của một phiên: giờ vào bàn, hoặc giờ khách báo sẽ đến. */
function claimTimeOf(row: ProjectionRow): number {
  const value = row.active_visit_id !== null
    ? row.visit_started_at
    : row.reservation_expected_at ?? row.customer_confirmed_at ?? row.hold_starts_at
  if (!value) return Number.MAX_SAFE_INTEGER
  return new Date(isoDateTime(value)).getTime()
}

function sessionNoOf(row: ProjectionRow): SessionNo {
  return toSessionNo(row.allocation_session_no)
}

/**
 * Phiên nào được vẽ trên ô bàn.
 *
 * Feedback 04/12/2026 (a Hưng): "ô bàn hiện phiên đang sử dụng; nếu nhiều phiên mà chưa ai đến
 * thì hiện phiên có giờ đến sớm nhất". Số phiên KHÔNG quyết định thứ tự — phiên 2 có thể đến
 * trước phiên 1 — nên ở đây so giờ, không so số.
 */
function selectClaimRow(rows: ProjectionRow[]): ProjectionRow | null {
  const claims = rows.filter((row) => claimKind(row) !== null)
  if (!claims.length) return null
  const inUse = claims.filter((row) => claimKind(row) === 'VISIT')
  const pool = inUse.length ? inUse : claims
  return [...pool].sort((left, right) => claimTimeOf(left) - claimTimeOf(right)
    || sessionNoOf(left) - sessionNoOf(right))[0]!
}

const customerIdOf = (row: ProjectionRow): number | null => row.claim_customer_id === null ? null : Number(row.claim_customer_id)

function buildClaim(
  row: ProjectionRow,
  kind: FloorClaimKind,
  now: Date,
  memberIds: number[],
): FloorClaimProjection {
  const groupId = row.group_id === null ? null : Number(row.group_id)
  const displayCode = row.group_symbol_no === null ? null : groupDisplayCode(Number(row.group_symbol_no))
  if (kind === 'VISIT') {
    // B02: a visit checked in from a booking keeps that booking's identity, so
    // the floor does not lose it the moment the guest sits down. A Walk-in or
    // Waitlist visit has no reservation and falls back to its own data.
    return {
      kind,
      sessionNo: sessionNoOf(row),
      reservationId: row.visit_reservation_id === null ? null : Number(row.visit_reservation_id),
      visitId: Number(row.active_visit_id),
      waitlistEntryId: null,
      holdId: null,
      guestName: row.visit_contact_name ?? row.visit_customer_name ?? 'Khách',
      customerId: customerIdOf(row),
      phoneLast3: row.visit_phone_last3 ?? row.visit_reservation_phone_last3,
      partySize: Number(row.visit_guest_count),
      guestMix: guestMixFromRow(row),
      turnNo: null,
      flags: customerFlags(row.visit_reservation_classification, row.visit_reservation_is_birthday),
      honorific: honorificFrom(row.visit_reservation_honorific),
      iconKeys: iconKeysFrom(
        row.visit_reservation_is_boss_table, row.visit_reservation_is_designated,
        row.visit_reservation_is_shareholder, row.visit_reservation_is_event_guest,
      ),
      groupId,
      groupDisplayCode: displayCode,
      groupMemberTableIds: memberIds,
      startsAt: isoDateTime(row.visit_started_at!),
      deadlineAt: null,
      holdOverdue: false,
      paid: sqlBoolean(row.visit_paid),
      origin: row.visit_origin,
      sourceCode: row.visit_reservation_source_code,
      version: Number(row.visit_version),
      lateConfirmedAt: null,
      // Gán sau trong readProjection.
      canCall: false,
      referrers: [],
      note: claimNote(row.visit_note),
    }
  }

  const directOffer = row.hold_kind === 'WAITLIST_OFFER'
  const startsAt = directOffer
    ? row.customer_confirmed_at ?? row.hold_starts_at!
    : row.reservation_expected_at ?? row.hold_starts_at!
  const deadlineAt = row.deadline_at === null ? null : isoDateTime(row.deadline_at)
  if (kind === 'WAITLIST_HOLD') {
    const waitlistEntryId = directOffer ? row.offer_waitlist_entry_id : row.linked_waitlist_entry_id
    const reservationId = directOffer ? row.offer_reservation_id : row.hold_reservation_id
    return {
      kind,
      sessionNo: sessionNoOf(row),
      reservationId: reservationId === null ? null : Number(reservationId),
      visitId: null,
      waitlistEntryId: Number(waitlistEntryId),
      reservationVersion: directOffer || row.reservation_version === null ? null : Number(row.reservation_version),
      holdId: Number(row.hold_id),
      guestName: directOffer
        ? row.offer_reservation_contact_name ?? row.offer_contact_name ?? 'Khách chờ'
        : row.reservation_contact_name ?? 'Khách chờ',
      customerId: customerIdOf(row),
      phoneLast3: directOffer ? row.offer_reservation_phone_last3 ?? row.offer_phone_last3 : row.reservation_phone_last3,
      partySize: Number(directOffer ? row.offer_reservation_party_size ?? row.offer_party_size : row.reservation_party_size),
      guestMix: guestMixFromRow(row),
      turnNo: null,
      flags: customerFlags(
        directOffer ? row.offer_reservation_classification : row.reservation_classification,
        directOffer ? row.offer_reservation_is_birthday : row.reservation_is_birthday,
      ),
      honorific: honorificFrom(
        directOffer ? row.offer_reservation_honorific : row.reservation_honorific,
      ),
      iconKeys: directOffer
        ? iconKeysFrom(
          row.offer_reservation_is_boss_table, row.offer_reservation_is_designated, row.offer_reservation_is_shareholder,
          row.offer_reservation_is_event_guest,
        )
        : iconKeysFrom(
          row.reservation_is_boss_table, row.reservation_is_designated,
          row.reservation_is_shareholder, row.reservation_is_event_guest,
        ),
      groupId,
      groupDisplayCode: displayCode,
      groupMemberTableIds: memberIds,
      startsAt: isoDateTime(startsAt),
      deadlineAt,
      holdOverdue: deadlineAt !== null && now.getTime() > new Date(deadlineAt).getTime(),
      paid: false,
      origin: null,
      sourceCode: directOffer ? null : row.reservation_source_code,
      version: Number(directOffer ? row.offer_waitlist_version : row.linked_waitlist_version),
      lateConfirmedAt: null,
      // Gán sau trong readProjection, khi đã biết reservationId và phoneLast3.
      canCall: false,
      referrers: [],
      note: claimNote(directOffer ? row.offer_note : row.reservation_note),
    }
  }

  return {
    kind,
    sessionNo: sessionNoOf(row),
    reservationId: Number(row.hold_reservation_id),
    visitId: null,
    waitlistEntryId: null,
    holdId: Number(row.hold_id),
    guestName: row.reservation_contact_name ?? 'Khách đặt',
    customerId: customerIdOf(row),
    phoneLast3: row.reservation_phone_last3,
    partySize: Number(row.reservation_party_size),
    guestMix: guestMixFromRow(row),
    turnNo: null,
    flags: customerFlags(row.reservation_classification, row.reservation_is_birthday),
    honorific: honorificFrom(row.reservation_honorific),
    iconKeys: iconKeysFrom(
          row.reservation_is_boss_table, row.reservation_is_designated,
          row.reservation_is_shareholder, row.reservation_is_event_guest,
        ),
    groupId,
    groupDisplayCode: displayCode,
    groupMemberTableIds: memberIds,
    startsAt: isoDateTime(row.reservation_expected_at!),
    deadlineAt: null,
    holdOverdue: false,
    paid: false,
    origin: null,
    sourceCode: row.reservation_source_code,
    version: Number(row.reservation_version),
    lateConfirmedAt: row.reservation_late_confirmed_at === null ? null : isoDateTime(row.reservation_late_confirmed_at),
    // Gán sau trong readProjection.
    canCall: false,
    referrers: [],
    note: claimNote(row.reservation_note),
  }
}

const claimNote = (note: string | null) => (note?.trim() ? redactPhoneNumbersInNote(note) : null)

/** Cột của đúng dòng cho ra `partySize` trong `buildClaim`: lượt khách, booking của mục chờ, mục chờ, booking. */
const claimColumn = (column: string) => `CASE WHEN v.id IS NOT NULL THEN v.${column}
         WHEN orr.id IS NOT NULL THEN orr.${column} WHEN ow.id IS NOT NULL THEN ow.${column} ELSE r.${column} END`
const claimGuestMixSelect = guestMixSelect(claimColumn)

async function readProjection(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  businessDate: string,
  now: Date,
): Promise<FloorProjection> {
  const [venueRows] = await connection.execute<VenueProjectionRow[]>(
    `SELECT change_seq, upcoming_warning_minutes, late_warning_minutes, no_show_warning_minutes,
       TIME_FORMAT(business_day_cutoff_local, '%H:%i:%s') AS business_day_cutoff_local
     FROM venues WHERE organization_id = ? AND id = ? AND status = 'ACTIVE'`,
    [actor.organizationId, actor.venueId],
  )
  const venue = venueRows[0]
  if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  // TU-38: mốc cắt ca đến từ cùng hàng venue vừa đọc, nên không thêm round trip nào cho
  // đường đi nóng nhất của Lễ tân. Preserve real carry-over on current/past views; future
  // planning sees only exact-date USAGE.
  const currentBusinessDate = businessDateAt(now, shiftFromCutoff(venue.business_day_cutoff_local))

  const [rows] = await connection.execute<ProjectionRow[]>(
    `SELECT
       dt.id AS table_id, dt.code AS table_code, dt.display_name AS table_display_name,
       dt.kind AS table_kind, dt.capacity AS table_capacity, dt.status AS table_status,
       dt.is_spare, dt.version AS table_version, dt.pos_x, dt.pos_y,
       dt.zone_id, z.code AS zone_code, z.name AS zone_name,
       a.id AS allocation_id, a.kind AS allocation_kind, a.business_date AS allocation_business_date,
       a.session_no AS allocation_session_no,
       a.hold_id, a.visit_id, a.group_id,
       g.symbol_no AS group_symbol_no, g.dissolved_at AS group_dissolved_at,
       h.hold_kind, h.status AS hold_status, h.version AS hold_version, h.starts_at AS hold_starts_at,
       h.customer_confirmed_at, h.deadline_at,
       h.reservation_id AS hold_reservation_id, h.waitlist_entry_id AS hold_waitlist_entry_id,
       r.status AS reservation_status, r.version AS reservation_version,
       r.expected_at AS reservation_expected_at, r.business_date AS reservation_business_date,
       COALESCE(r.contact_name, rc.display_name) AS reservation_contact_name,
       r.party_size AS reservation_party_size, COALESCE(r.phone_last3, rc.phone_last3) AS reservation_phone_last3,
       r.customer_classification AS reservation_classification, r.is_birthday AS reservation_is_birthday,
       r.honorific AS reservation_honorific,
       r.is_boss_table AS reservation_is_boss_table, r.is_designated AS reservation_is_designated,
       r.is_shareholder AS reservation_is_shareholder, r.is_event_guest AS reservation_is_event_guest,
       bs.code AS reservation_source_code,
       r.late_confirmed_at AS reservation_late_confirmed_at,
       lw.id AS linked_waitlist_entry_id, lw.status AS linked_waitlist_status, lw.version AS linked_waitlist_version,
       ow.id AS offer_waitlist_entry_id, ow.status AS offer_waitlist_status, ow.version AS offer_waitlist_version,
       COALESCE(ow.contact_name, owc.display_name) AS offer_contact_name, ow.party_size AS offer_party_size,
       owc.phone_last3 AS offer_phone_last3, ow.reservation_id AS offer_reservation_id,
       COALESCE(orr.contact_name, orc.display_name) AS offer_reservation_contact_name,
       orr.party_size AS offer_reservation_party_size,
       COALESCE(orr.phone_last3, orc.phone_last3) AS offer_reservation_phone_last3,
       orr.customer_classification AS offer_reservation_classification,
       orr.is_birthday AS offer_reservation_is_birthday,
       orr.honorific AS offer_reservation_honorific,
       orr.is_boss_table AS offer_reservation_is_boss_table, orr.is_shareholder AS offer_reservation_is_shareholder,
       orr.is_event_guest AS offer_reservation_is_event_guest,
       orr.is_designated AS offer_reservation_is_designated,
       v.id AS active_visit_id, v.version AS visit_version, v.contact_name AS visit_contact_name,
       vc.display_name AS visit_customer_name, vc.phone_last3 AS visit_phone_last3,
       ${claimGuestMixSelect},
       ${claimColumn('customer_id')} AS claim_customer_id,
       COALESCE(NULLIF(TRIM(v.note), ''), vr.note) AS visit_note,
       COALESCE(NULLIF(TRIM(r.note), ''), lw.note) AS reservation_note,
       COALESCE(NULLIF(TRIM(ow.note), ''), orr.note) AS offer_note,
       v.guest_count AS visit_guest_count, v.started_at AS visit_started_at,
       v.business_date AS visit_business_date, v.origin AS visit_origin,
       (v.paid_marked_at IS NOT NULL) AS visit_paid,
       vr.id AS visit_reservation_id,
       vr.customer_classification AS visit_reservation_classification,
       vr.is_birthday AS visit_reservation_is_birthday,
       vr.honorific AS visit_reservation_honorific,
       vr.is_boss_table AS visit_reservation_is_boss_table, vr.is_shareholder AS visit_reservation_is_shareholder,
       vr.is_event_guest AS visit_reservation_is_event_guest,
       vr.is_designated AS visit_reservation_is_designated,
       vbs.code AS visit_reservation_source_code,
       COALESCE(vr.phone_last3, vrc.phone_last3) AS visit_reservation_phone_last3
     FROM dining_tables AS dt
     JOIN zones AS z ON z.organization_id = dt.organization_id AND z.venue_id = dt.venue_id AND z.id = dt.zone_id
     LEFT JOIN table_allocations AS a ON a.organization_id = dt.organization_id AND a.venue_id = dt.venue_id
       AND a.table_id = dt.id AND a.released_at IS NULL
       AND ((a.kind = 'USAGE' AND a.business_date <= ?
         AND (? <= ? OR a.business_date = ?))
         OR (a.kind = 'HOLD' AND a.business_date = ?))
     LEFT JOIN table_groups AS g ON g.organization_id = a.organization_id AND g.venue_id = a.venue_id
       AND g.id = a.group_id AND g.dissolved_at IS NULL
     LEFT JOIN visits AS v ON a.kind = 'USAGE' AND v.organization_id = a.organization_id
       AND v.venue_id = a.venue_id AND v.id = a.visit_id AND v.ended_at IS NULL
     LEFT JOIN customers AS vc ON vc.organization_id = v.organization_id AND vc.venue_id = v.venue_id AND vc.id = v.customer_id
     LEFT JOIN reservations AS vr ON vr.organization_id = v.organization_id AND vr.venue_id = v.venue_id
       AND vr.visit_id = v.id
     LEFT JOIN customers AS vrc ON vrc.organization_id = vr.organization_id AND vrc.venue_id = vr.venue_id AND vrc.id = vr.customer_id
     LEFT JOIN booking_sources AS vbs ON vbs.organization_id = vr.organization_id AND vbs.id = vr.source_id
     LEFT JOIN table_holds AS h ON a.kind = 'HOLD' AND h.organization_id = a.organization_id
       AND h.venue_id = a.venue_id AND h.id = a.hold_id
     LEFT JOIN reservations AS r ON r.organization_id = h.organization_id AND r.venue_id = h.venue_id
       AND r.id = h.reservation_id AND r.business_date = ?
     LEFT JOIN customers AS rc ON rc.organization_id = r.organization_id AND rc.venue_id = r.venue_id AND rc.id = r.customer_id
     LEFT JOIN booking_sources AS bs ON bs.organization_id = r.organization_id AND bs.id = r.source_id
     LEFT JOIN waitlist_entries AS lw ON lw.organization_id = r.organization_id AND lw.venue_id = r.venue_id
       AND lw.reservation_id = r.id AND lw.status = 'HOLD_ACTIVE'
     LEFT JOIN waitlist_entries AS ow ON ow.organization_id = h.organization_id AND ow.venue_id = h.venue_id
       AND ow.id = h.waitlist_entry_id AND ow.business_date = ?
     LEFT JOIN customers AS owc ON owc.organization_id = ow.organization_id AND owc.venue_id = ow.venue_id AND owc.id = ow.customer_id
     LEFT JOIN reservations AS orr ON orr.organization_id = ow.organization_id AND orr.venue_id = ow.venue_id
       AND orr.id = ow.reservation_id AND orr.business_date = ?
     LEFT JOIN customers AS orc ON orc.organization_id = orr.organization_id AND orc.venue_id = orr.venue_id AND orc.id = orr.customer_id
     WHERE dt.organization_id = ? AND dt.venue_id = ? AND dt.status <> 'RETIRED' AND dt.kind <> 'SOCIAL'
     ORDER BY dt.id, CASE WHEN a.kind = 'USAGE' THEN 0 ELSE 1 END,
       a.business_date DESC, a.id DESC`,
    [
      businessDate,
      businessDate,
      currentBusinessDate,
      businessDate,
      businessDate,
      businessDate,
      businessDate,
      businessDate,
      actor.organizationId,
      actor.venueId,
    ],
  )

  const rowsByTable = new Map<number, ProjectionRow[]>()
  for (const row of rows) {
    const tableId = Number(row.table_id)
    const values = rowsByTable.get(tableId) ?? []
    values.push(row)
    rowsByTable.set(tableId, values)
  }
  const selectedByTable = new Map<number, ProjectionRow | null>()
  for (const [tableId, tableRows] of rowsByTable) selectedByTable.set(tableId, selectClaimRow(tableRows))

  // C1: a LAYOUT cluster's membership is its own table, so a cluster with no
  // booking and nobody sitting at it still appears on the floor. Read separately
  // from the allocation-derived CLAIM grouping, which is left as it was.
  const [layoutRows] = await connection.execute<LayoutMemberRow[]>(
    `SELECT m.group_id, m.table_id, g.symbol_no, g.name, g.version, g.business_date, g.day_source_group_id
     FROM table_group_members AS m
     JOIN table_groups AS g ON g.organization_id = m.organization_id
       AND g.venue_id = m.venue_id AND g.id = m.group_id
     JOIN dining_tables AS mt ON mt.organization_id = m.organization_id
       AND mt.venue_id = m.venue_id AND mt.id = m.table_id AND mt.status <> 'RETIRED'
     WHERE m.organization_id = ? AND m.venue_id = ? AND m.left_at IS NULL
       AND ${layoutGroupOnDate('g')}
     ORDER BY m.group_id, m.table_id`,
    // 13/12/2026: mỗi ngày một sơ đồ cụm — ngày có sơ đồ riêng thì lấy cụm của ngày đó, không thì cụm mặc định.
    [actor.organizationId, actor.venueId, businessDate, businessDate],
  )
  const layoutGroups = new Map<number, {
    symbolNo: number
    name: string | null
    version: number
    businessDate: string
    tableIds: number[]
  }>()
  const layoutGroupByTable = new Map<number, number>()
  // 14/12/2026: lượt của cụm chép cho một ngày được ghi theo cụm mặc định gốc (table-turn.repository).
  const turnKeyByGroup = new Map<number, number>()
  for (const row of layoutRows) {
    const groupId = Number(row.group_id)
    const tableId = Number(row.table_id)
    turnKeyByGroup.set(groupId, row.day_source_group_id === null ? groupId : Number(row.day_source_group_id))
    const existing = layoutGroups.get(groupId)
    if (existing) existing.tableIds.push(tableId)
    else {
      layoutGroups.set(groupId, {
        symbolNo: Number(row.symbol_no),
        name: row.name,
        version: Number(row.version),
        businessDate: dateOnly(row.business_date)!,
        tableIds: [tableId],
      })
    }
    layoutGroupByTable.set(tableId, groupId)
  }
  // Hotfix 09/12/2026: bàn đã bỏ khỏi sơ đồ (RETIRED, vd. A7) không còn là thành viên cụm. Cụm chỉ
  // còn một bàn thì không còn là cụm — nếu không, sơ đồ trả về nhóm lệch với bàn và giao diện từ
  // chối cả sơ đồ (mọi bàn hiện "Trống").
  for (const [groupId, layout] of layoutGroups) {
    if (layout.tableIds.length >= 2) continue
    layoutGroups.delete(groupId)
    for (const tableId of layout.tableIds) layoutGroupByTable.delete(tableId)
  }

  const turnCounts = await completedTurnCounts(connection, actor, businessDate)
  const groupTurnCount = (groupId: number): number | undefined =>
    turnCounts.byGroup.get(turnKeyByGroup.get(groupId) ?? groupId)

  // Thành viên nhóm theo MỌI chỗ giữ (không chỉ chỗ được hiển thị), để phiên 2/3 của một bàn ghép
  // vẫn biết đủ các bàn trong nhóm của nó.
  const claimGroupMembers = new Map<number, Map<string, Set<number>>>()
  const claimGroupSymbols = new Map<number, number>()
  const allocationOwner = (row: ProjectionRow) => `${row.allocation_kind}:${row.visit_id ?? row.hold_id}`
  for (const [tableId, tableRows] of rowsByTable) {
    for (const row of tableRows) {
      if (row.group_id === null || row.group_symbol_no === null || row.group_dissolved_at !== null) continue
      const groupId = Number(row.group_id)
      const owners = claimGroupMembers.get(groupId) ?? new Map<string, Set<number>>()
      const owner = allocationOwner(row)
      const members = owners.get(owner) ?? new Set<number>()
      members.add(tableId)
      owners.set(owner, members)
      claimGroupMembers.set(groupId, owners)
      claimGroupSymbols.set(groupId, Number(row.group_symbol_no))
    }
  }
  const claimMembersOf = (row: ProjectionRow): number[] =>
    row.group_id === null ? [] : [...(claimGroupMembers.get(Number(row.group_id))?.get(allocationOwner(row)) ?? [])].sort((left, right) => left - right)

  const visitMembers = new Map<number, number[]>()
  for (const [tableId, row] of selectedByTable) {
    if (!row || row.active_visit_id === null) continue
    const visitId = Number(row.active_visit_id)
    const members = visitMembers.get(visitId) ?? []
    members.push(tableId)
    visitMembers.set(visitId, members)
  }

  const thresholds = {
    upcomingMinutes: Number(venue.upcoming_warning_minutes),
    lateAfterMinutes: Number(venue.late_warning_minutes),
    noShowAfterMinutes: Number(venue.no_show_warning_minutes),
  }

  /** Trạng thái của MỘT phiên, tính riêng bằng cùng công thức mà ô bàn dùng. */
  const sessionsOf = (base: ProjectionRow, tableRows: ProjectionRow[]): FloorSessionProjection[] => {
    const seen = new Set<number>()
    const sessions: FloorSessionProjection[] = []
    for (const row of tableRows) {
      const kind = claimKind(row)
      if (kind === null) continue
      const sessionNo = sessionNoOf(row)
      // Khoá `uq_alloc_one_open_claim` không cho hai chỗ giữ mở cùng số phiên trên một bàn/ngày;
      // `seen` chỉ để dữ liệu lạ không sinh ra hai icon cùng số.
      if (seen.has(sessionNo)) continue
      seen.add(sessionNo)
      const claim = buildClaim(row, kind, now, claimMembersOf(row))
      const derived = deriveTableDisplayState({
        catalogState: base.table_status,
        isSpare: Boolean(base.is_spare),
        activeVisit: kind === 'VISIT' ? { active: true } : null,
        activeHold: kind === 'WAITLIST_HOLD' ? { active: true } : null,
        reservation: kind === 'RESERVATION' && row.reservation_expected_at
          ? {
              status: row.reservation_status!,
              expectedAt: row.reservation_expected_at,
              businessDate: dateOnly(row.reservation_business_date)!,
              lateConfirmedAt: row.reservation_late_confirmed_at,
            }
          : null,
        businessDate,
        now,
        thresholds,
      })
      sessions.push({
        sessionNo,
        kind,
        displayState: derived.displayState,
        arrivalPhase: derived.arrivalPhase,
        guestName: claim.guestName,
        partySize: claim.partySize,
        guestMix: claim.guestMix,
        arrivalTime: claim.startsAt,
        reservationId: claim.reservationId,
        visitId: claim.visitId,
        holdId: claim.holdId,
        version: claim.version,
        minutesLate: derived.minutesLate,
        claim,
      })
    }
    return sessions.sort((left, right) => left.sessionNo - right.sessionNo)
  }

  const tables = [...rowsByTable.entries()].map(([tableId, tableRows]) => {
    const base = tableRows[0]!
    const selected = selectedByTable.get(tableId) ?? null
    const kind = selected ? claimKind(selected) : null
    const memberIds = selected ? claimMembersOf(selected) : []
    const claim = selected && kind ? buildClaim(selected, kind, now, memberIds) : null
    const reservation = kind === 'RESERVATION' && selected?.reservation_expected_at
      ? {
          status: selected.reservation_status!,
          expectedAt: selected.reservation_expected_at,
          businessDate: dateOnly(selected.reservation_business_date)!,
          lateConfirmedAt: selected.reservation_late_confirmed_at,
        }
      : null
    const derived = deriveTableDisplayState({
      catalogState: base.table_status,
      isSpare: Boolean(base.is_spare),
      activeVisit: kind === 'VISIT' ? { active: true } : null,
      activeHold: kind === 'WAITLIST_HOLD' ? { active: true } : null,
      reservation,
      businessDate,
      now,
      thresholds,
    })
    const sessions = sessionsOf(base, tableRows)
    if (claim) {
      // Một điều kiện duy nhất cho mọi loại chỗ giữ: có chỗ để ghi log cuộc
      // gọi (booking, mục chờ hoặc lượt ghé) và có số điện thoại. Quy tắc cũ
      // còn đòi displayState nằm trong UPCOMING/LATE/LATE_CONFIRMED, nên nút
      // Gọi khách biến mất đúng lúc khách quá ngưỡng no-show - lúc cần gọi
      // nhất - và chưa bao giờ xuất hiện trên khách chờ hay khách đã ngồi.
      const target = claim.reservationId ?? claim.waitlistEntryId ?? claim.visitId
      claim.canCall = target !== null && claim.phoneLast3 !== null
    }
    const allocationDate = dateOnly(selected?.allocation_business_date ?? null)
    const layoutGroupId = layoutGroupByTable.get(tableId) ?? null
    const layoutGroup = layoutGroupId === null ? undefined : layoutGroups.get(layoutGroupId)
    // A claim extended beyond its layout cluster has its own group (HF-1412).
    // Resolve each session independently so a later booking cannot inherit the displayed visit's group.
    const applyLayout = (item: FloorClaimProjection) => {
      if (layoutGroup && item.groupId === layoutGroupId) {
        item.groupId = layoutGroupId
        item.groupDisplayCode = groupDisplayCode(layoutGroup.symbolNo)
        item.groupMemberTableIds = [...layoutGroup.tableIds]
      }
    }
    if (claim) applyLayout(claim)
    const groupId = claim ? claim.groupId : layoutGroupId
    const groupCode = claim ? claim.groupDisplayCode : (layoutGroup ? groupDisplayCode(layoutGroup.symbolNo) : null)
    const groupMemberTableIds = claim ? claim.groupMemberTableIds : (layoutGroup ? [...layoutGroup.tableIds] : [])
    for (const session of sessions) {
      const sessionClaim = session.claim
      const target = sessionClaim.reservationId ?? sessionClaim.waitlistEntryId ?? sessionClaim.visitId
      sessionClaim.canCall = target !== null && sessionClaim.phoneLast3 !== null
      applyLayout(sessionClaim)
    }
    const visitTableIds = selected?.active_visit_id === null
      ? []
      : visitMembers.get(Number(selected?.active_visit_id)) ?? []
    const visitTableCodes = visitTableIds.map((id) => rowsByTable.get(id)?.[0]?.table_code).filter((code): code is string => Boolean(code))
    const legacyState = derived.displayState === 'OUT_OF_SERVICE'
      ? 'OUT_OF_SERVICE' as const
      : derived.displayState === 'IN_USE'
        ? 'IN_USE' as const
        : derived.displayState === 'EMPTY'
          ? 'AVAILABLE' as const
          : 'RESERVED' as const
    return {
      id: tableId,
      code: base.table_code,
      displayName: base.table_display_name,
      type: base.table_kind,
      capacity: Number(base.table_capacity),
      area: { code: base.zone_code, name: base.zone_name, floor: 1 },
      position: { x: Number(base.pos_x ?? 0) / 5.6, y: Number(base.pos_y ?? 0) / 7.6 },
      state: legacyState,
      isBackup: Boolean(base.is_spare),
      version: Number(base.table_version),
      staleFromPreviousDay: kind === 'VISIT' && allocationDate !== null && allocationDate < businessDate,
      allocationBusinessDate: allocationDate,
      activeVisit: kind === 'VISIT' && claim
        ? {
            id: claim.visitId!,
            version: claim.version,
            tableCodes: visitTableCodes,
            displayName: claim.guestName,
            phoneLast3: claim.phoneLast3,
            guestCount: claim.partySize,
            startedAt: claim.startsAt,
            origin: claim.origin!,
            paid: claim.paid,
            note: null,
          }
        : null,
      tableId,
      tableCode: base.table_code,
      catalogStatus: base.table_status,
      isSpare: Boolean(base.is_spare),
      displayState: derived.displayState,
      arrivalPhase: derived.arrivalPhase,
      arrivalTime: kind === 'RESERVATION' ? claim?.startsAt ?? null : null,
      minutesLate: derived.minutesLate,
      claim,
      sessions,
      groupId,
      groupDisplayCode: groupCode,
      groupMemberTableIds,
      claimOwner: claim === null ? null : claim.groupId === null ? 'TABLE' : 'GROUP',
      // A member of a LAYOUT cluster shows the cluster's count; the client draws it
      // once, on the cluster's anchor cell, so the number is never multiplied.
      seatedTurnCount:
        (layoutGroupId === null ? undefined : groupTurnCount(layoutGroupId))
        ?? turnCounts.byTable.get(tableId)
        ?? 0,
    } satisfies FloorTableProjection
  })

  const groups: FloorGroupProjection[] = []
  const tableById = new Map(tables.map((table) => [table.tableId, table]))

  // LAYOUT clusters first, and unconditionally: an empty cluster is exactly the
  // thing the floor could not show before. Its displayState comes from the one
  // claim using it, so the cluster tile and its member tables can never disagree.
  for (const [groupId, layout] of layoutGroups) {
    const memberTables = layout.tableIds
      .map((tableId) => tableById.get(tableId))
      .filter((table): table is FloorTableProjection => table !== undefined)
    const owner = memberTables.find((table) => table.claim?.groupId === groupId) ?? null
    groups.push({
      id: groupId,
      symbolNo: layout.symbolNo,
      displayCode: groupDisplayCode(layout.symbolNo),
      tableIds: [...layout.tableIds],
      origin: 'LAYOUT',
      version: layout.version,
      name: layout.name ?? groupDisplayCode(layout.symbolNo),
      zoneId: Number(rowsByTable.get(layout.tableIds[0]!)?.[0]?.zone_id ?? 0),
      // Real seats, summed from the member tables' own capacity.
      totalSeats: memberTables.reduce((total, table) => total + table.capacity, 0),
      isOutOfService: memberTables.some((table) => table.catalogStatus === 'OUT_OF_SERVICE'),
      displayState: owner?.displayState ?? 'EMPTY',
      claim: owner?.claim ?? null,
      businessDate: layout.businessDate,
      seatedTurnCount: groupTurnCount(groupId) ?? 0,
    })
  }

  for (const [groupId, owners] of claimGroupMembers) {
    // A stray single-table allocation carrying another owner's CLAIM id must not
    // expand that group. Legitimate groups in non-displayed sessions still appear.
    const tableIds = [...new Set([...owners.values()].filter((members) => members.size >= 2).flatMap((members) => [...members]))]
      .sort((left, right) => left - right)
    if (tableIds.length < 2 || layoutGroups.has(groupId)) continue
    const symbolNo = claimGroupSymbols.get(groupId)!
    groups.push({
      id: groupId,
      symbolNo,
      displayCode: groupDisplayCode(symbolNo),
      tableIds,
      origin: 'CLAIM',
      seatedTurnCount: turnCounts.byTable.get(tableIds[0]!) ?? 0,
    })
  }
  groups.sort((left, right) => left.id - right.id)

  // Hotfix 09/12/2026: mọi groupId trên bàn / claim / phiên phải trỏ tới một nhóm có trong
  // `groups`. Nhóm có thể bị loại vì chỉ còn một bàn nhìn thấy được (vd. booking giữ A6 + A7 khi
  // A7 đã RETIRED) — khi đó bàn còn lại hiển thị như bàn đơn thay vì làm hỏng cả sơ đồ.
  //
  // Sự cố 14/12/2026: nhóm CÓ trong `groups` nhưng danh sách bàn của nhóm không chứa bàn này (ghế bar 18 mang
  // mã cụm G17 = ghế 19+20) cũng làm web bỏ cả sơ đồ. Bàn đó hiển thị như bàn đơn — một ô lệch thay vì mất
  // hết booking của ca.
  const shownGroupIds = new Set(groups.map((group) => group.id))
  const shownGroupTables = new Map(groups.map((group) => [group.id, new Set(group.tableIds)]))
  type GroupRef = { groupId: number | null; groupDisplayCode: string | null; groupMemberTableIds: number[] }
  const clear = (claim: GroupRef) => {
    claim.groupId = null
    claim.groupDisplayCode = null
    claim.groupMemberTableIds = []
  }
  // Báo cáo 15/12/2026: một mã nhóm còn phải là nhóm CHỨA bàn này — xét cho từng phiên, không chỉ khi
  // mã nhóm của bàn lệch (phiên 1 bình thường mà phiên 2–5 mang mã cụm khác thì trước đây lọt qua).
  const detach = (claim: GroupRef | null, tableId: number) => {
    if (!claim || claim.groupId === null) return
    if (shownGroupIds.has(claim.groupId) && shownGroupTables.get(claim.groupId)!.has(tableId)) return
    clear(claim)
  }
  for (const table of tables) {
    const strayGroupId = table.groupId !== null && shownGroupIds.has(table.groupId)
      && !shownGroupTables.get(table.groupId)!.has(table.tableId)
      ? table.groupId
      : null
    if (strayGroupId !== null) {
      if (table.claim?.groupId === strayGroupId) clear(table.claim)
      for (const session of table.sessions ?? []) if (session.claim.groupId === strayGroupId) clear(session.claim)
    }
    detach(table.claim, table.tableId)
    for (const session of table.sessions ?? []) detach(session.claim, table.tableId)
    if (table.groupId !== null && (!shownGroupIds.has(table.groupId) || strayGroupId !== null)) {
      table.groupId = null
      table.groupDisplayCode = null
      table.groupMemberTableIds = []
      if (table.claim) table.claimOwner = 'TABLE'
    }
  }

  // 20/12/2026: tag phụ (cổ đông / nhân viên) cho mọi chỗ giữ có booking — một truy vấn cho cả sơ đồ.
  const claimsWithBooking: FloorClaimProjection[] = []
  const collect = (claim: FloorClaimProjection | null | undefined) => {
    if (claim && claim.reservationId !== null) claimsWithBooking.push(claim)
  }
  for (const table of tables) {
    collect(table.claim)
    for (const session of table.sessions ?? []) collect(session.claim)
  }
  for (const group of groups) collect(group.claim)
  if (claimsWithBooking.length) {
    const byReservation = await readReferrersForReservations(
      connection, claimsWithBooking.map((claim) => claim.reservationId!),
    )
    for (const claim of claimsWithBooking) claim.referrers = byReservation.get(claim.reservationId!) ?? []
  }

  return {
    businessDate,
    serverNow: now.toISOString(),
    changeSeq: String(venue.change_seq),
    tables,
    groups,
    social: await readSocialView(connection, actor, businessDate, currentBusinessDate),
  }
}

export async function getFloorProjection(
  actor: AuthenticatedActor,
  businessDate: string,
  now = applicationNow(),
): Promise<FloorProjection> {
  const connection = await databasePool.getConnection()
  try {
    // Multiple fixed-count queries share one non-locking, repeatable-read snapshot.
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    await connection.query('START TRANSACTION READ ONLY')
    const projection = await readProjection(connection, actor, businessDate, now)
    await connection.commit()
    return projection
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}
