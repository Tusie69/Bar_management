import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { env } from '../../config/env.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { assertNoteHasNoPhoneNumber, redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import { applicationNow } from '../../time/application-clock.js'
import { normalizeSearchText } from '../../lib/search-text.js'
import { assertCheckInBusinessDate, currentBusinessDate, validateBookingSchedule } from './business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { deriveBookingTiming, type BookingDisplayStatus } from './booking-timing.js'
import { canCallBooking } from './booking-call.js'
import {
  resolveBookingMetadata,
  type BookingClassification,
  type GuestType,
} from './booking-metadata.js'
import {
  honorificFrom,
  iconKeysFrom,
  resolveSocialPlatform,
  socialPlatformFrom,
  type BookingIconFlags,
  type BookingIconKey,
  type Honorific,
  type SocialPlatform,
} from './booking-flags.js'
import { protectPhoneNumber, revealPhoneNumber, type PhoneKeyRing, type ProtectedPhone } from './phone-security.js'
import {
  customerClassification, customerHasPhone, DEFAULT_WALK_IN_NAME, enteredGuestName, hasCustomerWithPhone,
  markCustomerShareholder, renameNameOnlyCustomer, resolveCustomer, resolveCustomerIdentity, type ResolvedCustomer,
} from '../visits/customer-identity.js'
import { requireGuestMix, requireGuestName } from '../visits/guest-rules.js'
import {
  ALL_SESSIONS_TAKEN_MESSAGE, findSameTimeSessionConflicts, firstFreeSession, lockOccupancyConflicts,
  pickFreeWalkInSession, toSessionNo, type SessionNo,
} from '../tables/table-occupancy.js'
import { socialTableNotAssignable } from '../tables/social-table.js'
import { acknowledgeCapacity } from '../tables/table-capacity.js'
import {
  referrersFromRaw,
  referrersRawSql,
  SHAREHOLDER_SOURCE_CODE,
  type BookingReferrerView,
} from '../referrers/referrer-model.js'
import {
  readBookingReferrers,
  resolveBookingReferrers,
  sameReferrers,
  writeBookingReferrers,
} from '../referrers/referrer.repository.js'
import { lockTableRows, resolveLayoutExpansion } from '../tables/table-layout-group.repository.js'
import {
  claimGroupForTables,
  createTableGroup,
  dissolveUnusedGroups,
  lockAndValidateAssignableTables,
  lockAndValidateSameKindTables,
  lockAndValidateMergeTables,
} from '../tables/table-group.repository.js'
import {
  guestMixAssignments,
  guestMixColumns,
  guestMixPlaceholders,
  guestMixFromRow,
  guestMixSelect,
  guestMixValues,
  sameGuestMix,
  type GuestMix,
  type GuestMixRow,
} from '../visits/guest-mix.js'

export type BookingStatus = 'BOOKED' | 'CHECKED_IN' | 'CANCELLED' | 'NO_SHOW'
export type { BookingClassification } from './booking-metadata.js'

export interface BookingView {
  id: number
  guestName: string
  hasGuestName: boolean
  /** Hồ sơ khách đang gắn; `null` là "Chưa gắn khách". */
  customerId: number | null
  phoneLast3: string | null
  partySize: number
  /** 22/12/2026 (migration 0073): số khách theo tệp; `null` là chưa phân loại. */
  guestMix: GuestMix | null
  expectedAt: string
  businessDate: string
  classification: BookingClassification
  guestType: GuestType | null
  isBirthday: boolean
  /** 0016's is_boss_table/is_designated, as the icon keys the clients speak. */
  iconKeys: BookingIconKey[]
  honorific: Honorific | null
  /** Always null unless the source is SOCIAL. */
  socialPlatform: SocialPlatform | null
  status: BookingStatus
  source: string
  sourceCode: string
  tableCodes: string[]
  note: string | null
  version: number
  displayStatus: BookingDisplayStatus
  minutesLate: number
  autoNoShowDue: boolean
  lateConfirmedAt: string | null
  canCall: boolean
  /** Feedback 04/12/2026: phiên 1/2/3 của bàn. Dữ liệu cũ đọc ra 1. */
  sessionNo: SessionNo
  /** 20/12/2026 (migration 0068): tag phụ của nguồn — cổ đông hoặc nhân viên, nhãn lúc đặt. */
  referrers: BookingReferrerView[]
}

export interface BookingSourceView {
  code: string
  name: string
}

interface BookingSourceRow extends RowDataPacket {
  code: string
  name: string
}

export async function listBookingSources(actor: AuthenticatedActor): Promise<BookingSourceView[]> {
  const [rows] = await databasePool.execute<BookingSourceRow[]>(
    `SELECT code, name FROM booking_sources
     WHERE organization_id = ? AND is_active = 1
     ORDER BY sort_order, id`,
    [actor.organizationId],
  )
  return rows.map((source) => ({ code: source.code, name: source.name }))
}

interface BookingRow extends RowDataPacket, GuestMixRow {
  id: number
  guest_name: string
  has_guest_name: number
  customer_id: number | null
  phone_last3: string | null
  party_size: number
  expected_at: Date | string
  business_date: Date | string
  customer_classification: BookingClassification | null
  guest_type: GuestType | null
  is_birthday: number
  is_boss_table: number
  is_shareholder: number
  is_event_guest: number
  is_designated: number
  social_platform: string | null
  honorific: string | null
  status: BookingStatus
  source_name: string
  source_code: string
  table_codes: string | null
  note: string | null
  version: number
  upcoming_warning_minutes: number
  late_warning_minutes: number
  no_show_warning_minutes: number
  late_confirmed_at: Date | string | null
  session_no: number
  referrers_raw: string | null
}

function isoDateTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(`${value}Z`)
  return date.toISOString()
}

/**
 * Chốt 05/12/2026: hai phiên trên cùng một bàn không được cùng giờ hẹn trong một ngày làm việc.
 * Lý do nằm ở `findSameTimeSessionConflicts`. Ném 409 kèm mã riêng để giao diện nói đúng việc
 * cần làm (đổi giờ), thay vì báo chung chung là bàn đã bị chiếm.
 */
async function assertSessionTimesDiffer(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  businessDate: string,
  expectedAt: Date,
  excludeReservationId?: number,
): Promise<void> {
  const clashes = await findSameTimeSessionConflicts(
    connection, actor, tableIds, businessDate, expectedAt, excludeReservationId,
  )
  const first = clashes[0]
  if (!first) return
  throw new AppError(
    409,
    'SESSION_TIME_TAKEN',
    `Bàn đã có phiên ${first.session_no} hẹn đúng giờ này. Hai phiên của một bàn phải khác giờ hẹn.`,
  )
}

function dateOnly(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function toBooking(row: BookingRow, now = applicationNow()): BookingView {
  const timing = deriveBookingTiming(
    row.status,
    isoDateTime(row.expected_at),
    now,
    {
      upcomingMinutes: Number(row.upcoming_warning_minutes),
      lateAfterMinutes: Number(row.late_warning_minutes),
      noShowAfterMinutes: Number(row.no_show_warning_minutes),
    },
  )
  const businessDate = dateOnly(row.business_date)
  return {
    id: Number(row.id),
    guestName: row.guest_name,
    hasGuestName: Number(row.has_guest_name) !== 0,
    customerId: row.customer_id === null ? null : Number(row.customer_id),
    phoneLast3: row.phone_last3,
    partySize: row.party_size,
    guestMix: guestMixFromRow(row),
    expectedAt: isoDateTime(row.expected_at),
    businessDate,
    classification: row.customer_classification ?? 'UNCLASSIFIED',
    guestType: row.guest_type,
    isBirthday: Boolean(row.is_birthday),
    iconKeys: iconKeysFrom(row.is_boss_table, row.is_designated, row.is_shareholder, row.is_event_guest),
    honorific: honorificFrom(row.honorific),
    socialPlatform: socialPlatformFrom(row.social_platform),
    status: row.status,
    source: row.source_name,
    sourceCode: row.source_code,
    tableCodes: row.table_codes ? row.table_codes.split(',') : [],
    note: redactPhoneNumbersInNote(row.note),
    version: row.version,
    lateConfirmedAt: row.late_confirmed_at === null ? null : isoDateTime(row.late_confirmed_at),
    canCall: canCallBooking({ hasPhone: row.phone_last3 !== null }),
    sessionNo: toSessionNo(row.session_no),
    referrers: referrersFromRaw(row.referrers_raw),
    ...timing,
  }
}

const bookingSelect = `SELECT
  r.id, COALESCE(r.contact_name, c.display_name, 'Khách') AS guest_name,
  (c.display_name IS NOT NULL OR r.contact_name IS NOT NULL) AS has_guest_name, r.customer_id,
  COALESCE(r.phone_last3, c.phone_last3) AS phone_last3, r.party_size, r.expected_at, r.business_date,
  ${guestMixSelect((column) => `r.${column}`)},
  r.customer_classification, r.guest_type, r.is_birthday, r.status,
  r.is_boss_table, r.is_designated, r.is_shareholder, r.is_event_guest, r.social_platform, r.honorific,
  bs.name AS source_name, bs.code AS source_code, r.note, r.version, r.late_confirmed_at, r.session_no,
  v.upcoming_warning_minutes, v.late_warning_minutes, v.no_show_warning_minutes,
  GROUP_CONCAT(DISTINCT dt.code ORDER BY dt.id SEPARATOR ',') AS table_codes,
  ${referrersRawSql('r')} AS referrers_raw
FROM reservations AS r
JOIN venues AS v ON v.organization_id = r.organization_id AND v.id = r.venue_id
LEFT JOIN customers AS c ON c.organization_id = r.organization_id AND c.id = r.customer_id
JOIN booking_sources AS bs ON bs.organization_id = r.organization_id AND bs.id = r.source_id
LEFT JOIN table_holds AS h ON h.venue_id = r.venue_id AND h.reservation_id = r.id
LEFT JOIN table_allocations AS a ON a.venue_id = r.venue_id AND a.released_at IS NULL
  AND (a.hold_id = h.id OR (r.visit_id IS NOT NULL AND a.visit_id = r.visit_id))
LEFT JOIN dining_tables AS dt ON dt.venue_id = r.venue_id AND dt.id = a.table_id`

export async function listBookings(actor: AuthenticatedActor, businessDate: string): Promise<BookingView[]> {
  const [rows] = await databasePool.execute<BookingRow[]>(
    `${bookingSelect}
     WHERE r.organization_id = ? AND r.venue_id = ? AND r.business_date = ?
     GROUP BY r.id, c.display_name, r.contact_name, r.phone_last3, c.phone_last3, r.party_size, r.expected_at,
       r.business_date, r.customer_classification, r.guest_type, r.is_birthday,
       r.is_boss_table, r.is_designated, r.is_shareholder, r.is_event_guest, r.social_platform, r.honorific, r.status, bs.name, bs.code, r.note, r.version,
       v.upcoming_warning_minutes, v.late_warning_minutes, v.no_show_warning_minutes
     ORDER BY r.expected_at, r.id`,
    [actor.organizationId, actor.venueId, businessDate],
  )
  return rows.map((row) => toBooking(row))
}

export async function searchBookings(
  actor: AuthenticatedActor,
  businessDate: string,
  query: string,
): Promise<BookingView[]> {
  const normalizedQuery = query.trim().toLowerCase()
  const phoneLast3 = /^\d{3}$/.test(normalizedQuery) ? normalizedQuery : null
  const [rows] = await databasePool.execute<BookingRow[]>(
    `${bookingSelect}
     WHERE r.organization_id = ? AND r.venue_id = ? AND r.business_date = ?
       AND (
         LOCATE(?, LOWER(COALESCE(r.contact_name, c.display_name, ''))) > 0
         OR (? IS NOT NULL AND COALESCE(r.phone_last3, c.phone_last3) = ?)
       )
     GROUP BY r.id, c.display_name, r.contact_name, r.phone_last3, c.phone_last3, r.party_size, r.expected_at,
       r.business_date, r.customer_classification, r.guest_type, r.is_birthday,
       r.is_boss_table, r.is_designated, r.is_shareholder, r.is_event_guest, r.social_platform, r.honorific, r.status, bs.name, bs.code, r.note, r.version,
       v.upcoming_warning_minutes, v.late_warning_minutes, v.no_show_warning_minutes
     ORDER BY r.expected_at, r.id
     LIMIT 100`,
    [actor.organizationId, actor.venueId, businessDate, normalizedQuery, phoneLast3, phoneLast3],
  )
  return rows.map((row) => toBooking(row))
}

/**
 * Lịch sử đặt bàn của một hồ sơ khách, dùng cho `/admin/customers/:id`.
 *
 * Không giới hạn theo `business_date` như `listBookings`: hồ sơ khách cần cả
 * quá khứ. `limit` là hằng số trong SQL vì MySQL prepared statement không nhận
 * tham số cho LIMIT trên mọi phiên bản đang chạy.
 */
export async function listBookingsByCustomer(
  actor: AuthenticatedActor,
  customerId: number,
  limit = 25,
): Promise<BookingView[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new AppError(422, 'VALIDATION_FAILED', 'limit phải từ 1 đến 100.')
  }
  const [rows] = await databasePool.execute<BookingRow[]>(
    `${bookingSelect}
     WHERE r.organization_id = ? AND r.venue_id = ? AND r.customer_id = ?
     GROUP BY r.id, c.display_name, r.contact_name, r.phone_last3, c.phone_last3, r.party_size, r.expected_at,
       r.business_date, r.customer_classification, r.guest_type, r.is_birthday,
       r.is_boss_table, r.is_designated, r.is_shareholder, r.is_event_guest, r.social_platform, r.honorific, r.status, bs.name, bs.code, r.note, r.version,
       v.upcoming_warning_minutes, v.late_warning_minutes, v.no_show_warning_minutes
     ORDER BY r.expected_at DESC, r.id DESC
     LIMIT ${limit}`,
    [actor.organizationId, actor.venueId, customerId],
  )
  return rows.map((row) => toBooking(row))
}

export async function getBookingById(
  actor: AuthenticatedActor,
  id: number,
  connection: PoolConnection | typeof databasePool = databasePool,
): Promise<BookingView> {
  const [rows] = await connection.execute<BookingRow[]>(
    `${bookingSelect}
     WHERE r.organization_id = ? AND r.venue_id = ? AND r.id = ?
     GROUP BY r.id, c.display_name, r.contact_name, r.phone_last3, c.phone_last3, r.party_size, r.expected_at,
       r.business_date, r.customer_classification, r.guest_type, r.is_birthday,
       r.is_boss_table, r.is_designated, r.is_shareholder, r.is_event_guest, r.social_platform, r.honorific, r.status, bs.name, bs.code, r.note, r.version,
       v.upcoming_warning_minutes, v.late_warning_minutes, v.no_show_warning_minutes`,
    [actor.organizationId, actor.venueId, id],
  )
  const row = rows[0]
  if (!row) throw new AppError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đặt bàn.')
  return toBooking(row)
}

export interface CreateBookingInput {
  guestName?: string
  /** Khách cũ Lễ tân chạm chọn. Khi sửa: vắng mặt = giữ khách đang gắn, `null` = bỏ gắn. */
  customerId?: number | null
  partySize: number
  /**
   * Số khách theo tệp, tổng bằng `partySize`. Vắng mặt = client chưa biết tệp: tạo thì chưa phân loại; sửa thì giữ
   * tệp đang lưu nếu số khách không đổi, đổi số khách thì về chưa phân loại. `null` khi sửa = bỏ phân loại.
   */
  guestMix?: GuestMix | null
  expectedAt: string
  businessDate: string
  sourceCode: string
  note?: string | null
  phoneNumber?: string | null
  classification?: BookingClassification
  guestType?: GuestType | null
  isBirthday?: boolean
  /** Absent means "no icon"; the icon keys arrive parsed into their columns. */
  iconFlags?: BookingIconFlags
  honorific?: Honorific | null
  /** Ignored unless sourceCode is SOCIAL. */
  socialPlatform?: SocialPlatform | null
  /**
   * Feedback 04/12/2026: phiên 1/2/3 của bàn trong ngày. Thiếu thì là phiên 1.
   *
   * Số này là NHÃN, không phải thứ tự đến: phiên 2 được phép đến trước phiên 1, và nhả phiên 1
   * không làm phiên 2 đổi số.
   */
  sessionNo?: SessionNo
  /**
   * 20/12/2026: tag phụ của nguồn (`booking_referrers.id`). Cổ đông: bắt buộc ≥ 1; Nhân sự: tối đa 1;
   * nguồn khác: bỏ trống. Khi sửa, vắng mặt = giữ tag đang lưu nếu nguồn không đổi.
   */
  referrerIds?: number[]
}

/**
 * Hưng chốt 20/12/2026: chọn nguồn Cổ đông thì booking tự là ⭐ Bàn sếp (và không bỏ được khi nguồn còn
 * là Cổ đông). Nguồn khác giữ đúng icon Lễ tân chọn.
 */
function withShareholderStar(sourceCode: string, flags: BookingIconFlags | undefined): BookingIconFlags | undefined {
  if (sourceCode !== SHAREHOLDER_SOURCE_CODE) return flags
  return {
    isBossTable: true,
    isDesignated: flags?.isDesignated ?? false,
    isShareholder: flags?.isShareholder ?? false,
    isEventGuest: flags?.isEventGuest ?? false,
  }
}

export interface CreateAndAssignBookingInput extends CreateBookingInput {
  tableIds: number[]
  /** §3.1: the receptionist's explicit go-ahead to seat more guests than capacity. */
  capacityOverrideConfirmed?: boolean
}

export function phoneKeyRing(): PhoneKeyRing {
  const encryptionKeyId = env.phone.activeEncryptionKeyId
  const hmacKeyId = env.phone.activeHmacKeyId
  if (encryptionKeyId === undefined || hmacKeyId === undefined) {
    throw new AppError(503, 'PHONE_KEYS_UNAVAILABLE', 'Chức năng số điện thoại chưa được cấu hình.')
  }
  return {
    activeEncryptionKeyId: encryptionKeyId,
    encryptionKeys: env.phone.encryptionKeys,
    activeHmacKeyId: hmacKeyId,
    hmacKeys: env.phone.hmacKeys,
  }
}

function protectedPhoneValues(phone: ProtectedPhone | null): [Buffer | null, number | null, Buffer | null, number | null, string | null] {
  return phone
    ? [phone.ciphertext, phone.encryptionKeyId, phone.hmac, phone.hmacKeyId, phone.last3]
    : [null, null, null, null, null]
}

/**
 * BF-01: rebuilds the protected phone already stored on a reservation so the
 * Customer identity behind it can be resolved. The ciphertext is passed through
 * untouched; nothing is decrypted and nothing is logged, and the client is never
 * asked to resend the full number.
 */
async function storedReservationPhone(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  reservationId: number,
): Promise<ProtectedPhone | null> {
  const [rows] = await connection.execute<(RowDataPacket & {
    phone_ciphertext: Buffer | null
    phone_key_id: number | null
    phone_hmac: Buffer | null
    phone_hmac_key_id: number | null
    phone_last3: string | null
  })[]>(
    `SELECT phone_ciphertext, phone_key_id, phone_hmac, phone_hmac_key_id, phone_last3
     FROM reservations
     WHERE organization_id = ? AND venue_id = ? AND id = ?`,
    [actor.organizationId, actor.venueId, reservationId],
  )
  const row = rows[0]
  if (!row || !row.phone_ciphertext || row.phone_key_id === null
    || !row.phone_hmac || row.phone_hmac_key_id === null || !row.phone_last3) {
    return null
  }
  return {
    ciphertext: row.phone_ciphertext,
    encryptionKeyId: Number(row.phone_key_id),
    hmac: row.phone_hmac,
    hmacKeyId: Number(row.phone_hmac_key_id),
    last3: row.phone_last3,
  }
}

/** Chưa ai chọn O/N thì điền theo lịch sử của khách vừa gắn; đã chọn, kể cả chọn bỏ trống, thì giữ nguyên. */
async function classifiedMetadata(
  connection: PoolConnection, actor: AuthenticatedActor,
  input: Pick<CreateBookingInput, 'classification' | 'guestType'>, customerId: number | null,
): Promise<ReturnType<typeof resolveBookingMetadata>> {
  return customerId === null || input.classification !== undefined || input.guestType !== undefined
    ? resolveBookingMetadata(input)
    : resolveBookingMetadata({ classification: await customerClassification(connection, actor, customerId) })
}

export async function createBooking(
  actor: AuthenticatedActor,
  input: CreateBookingInput,
  now = applicationNow(),
  transaction?: PoolConnection,
): Promise<BookingView> {
  assertNoteHasNoPhoneNumber(input.note)
  resolveBookingMetadata(input)
  // TU-38: giờ ca đọc từ venue, không phải hằng số 17/5.
  const schedule = validateBookingSchedule(input.expectedAt, input.businessDate, now, await getVenueShift(actor))
  const phone = typeof input.phoneNumber === 'string' ? protectPhoneNumber(input.phoneNumber, phoneKeyRing()) : null
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()
    const [sourceRows] = await connection.execute<(RowDataPacket & { id: number })[]>(
      'SELECT id FROM booking_sources WHERE organization_id = ? AND code = ? AND is_active = 1',
      [actor.organizationId, input.sourceCode],
    )
    const source = sourceRows[0]
    if (!source) throw new AppError(400, 'BOOKING_SOURCE_NOT_FOUND', 'Nguồn đặt bàn không hợp lệ.')
    const referrers = await resolveBookingReferrers(connection, actor, {
      sourceCode: input.sourceCode, referrerIds: input.referrerIds,
    })
    const iconFlags = withShareholderStar(input.sourceCode, input.iconFlags)
    // Yêu cầu 27/12: chỉ có tên thì chưa gắn khách; tên vẫn nằm ở contact_name.
    const customerId = await resolveCustomerIdentity(connection, actor, {
      customerId: input.customerId, name: input.guestName, phone,
    })
    const metadata = await classifiedMetadata(connection, actor, input, customerId)
    await markCustomerShareholder(connection, actor, customerId, iconFlags?.isShareholder)
    const [result] = await connection.execute<ResultSetHeader>(
      `INSERT INTO reservations
        (organization_id, venue_id, customer_id, contact_name, contact_name_search,
         phone_ciphertext, phone_key_id, phone_hmac, phone_hmac_key_id, phone_last3,
         source_id, party_size, ${guestMixColumns}, expected_at, business_date, customer_classification,
         guest_type, is_birthday, is_boss_table, is_designated, is_shareholder, is_event_guest, social_platform, honorific,
         note, session_no, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${guestMixPlaceholders}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        actor.organizationId,
        actor.venueId,
        customerId,
        input.guestName ?? null,
        input.guestName ? normalizeSearchText(input.guestName) : null,
        ...protectedPhoneValues(phone),
        source.id,
        input.partySize,
        ...guestMixValues(input.guestMix),
        schedule.mysqlExpectedAt,
        schedule.businessDate,
        metadata.classification,
        metadata.guestType,
        input.isBirthday ?? false,
        iconFlags?.isBossTable ?? false,
        iconFlags?.isDesignated ?? false,
        iconFlags?.isShareholder ?? false,
        iconFlags?.isEventGuest ?? false,
        resolveSocialPlatform(input.sourceCode, input.socialPlatform),
        input.honorific ?? null,
        input.note ?? null,
        input.sessionNo ?? 1,
        actor.userId,
      ],
    )
    await writeBookingReferrers(connection, result.insertId, referrers)
    const booking = await getBookingById(actor, result.insertId, connection)
    if (ownsTransaction) await connection.commit()
    return booking
  } catch (error) {
    if (ownsTransaction) await connection.rollback()
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

export async function createAndAssignBooking(
  actor: AuthenticatedActor,
  input: CreateAndAssignBookingInput,
  now = applicationNow(),
  transaction?: PoolConnection,
): Promise<BookingView> {
  assertNoteHasNoPhoneNumber(input.note)
  resolveBookingMetadata(input)
  // TU-38: giờ ca đọc từ venue, không phải hằng số 17/5.
  const schedule = validateBookingSchedule(input.expectedAt, input.businessDate, now, await getVenueShift(actor))
  const phone = typeof input.phoneNumber === 'string' ? protectPhoneNumber(input.phoneNumber, phoneKeyRing()) : null
  const requestedTableIds = [...new Set(input.tableIds)].sort((left, right) => left - right)
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()
    // C1: booking one table of an active layout cluster books the whole cluster,
    // so the cluster is never half-booked and the client never has to know its
    // membership. The cluster also supplies the group identity for these rows.
    const { tableIds, layoutGroupId } = await resolveLayoutExpansion(
      connection, actor, requestedTableIds, schedule.businessDate,
    )
    const [sourceRows] = await connection.execute<(RowDataPacket & { id: number })[]>(
      'SELECT id FROM booking_sources WHERE organization_id = ? AND code = ? AND is_active = 1',
      [actor.organizationId, input.sourceCode],
    )
    const source = sourceRows[0]
    if (!source) throw new AppError(400, 'BOOKING_SOURCE_NOT_FOUND', 'Nguồn đặt bàn không hợp lệ.')
    const referrers = await resolveBookingReferrers(connection, actor, {
      sourceCode: input.sourceCode, referrerIds: input.referrerIds,
    })
    const iconFlags = withShareholderStar(input.sourceCode, input.iconFlags)

    const tables = await lockAndValidateAssignableTables(connection, actor, tableIds)
    const capacityOverride = acknowledgeCapacity({
      partySize: input.partySize,
      tables: tables.map((table) => ({ code: table.code, capacity: Number(table.capacity) })),
      confirmed: input.capacityOverrideConfirmed,
    })
    const sessionNo: SessionNo = input.sessionNo ?? 1
    // Chỉ chỗ giữ CÙNG số phiên mới chặn: đó là điều cho phép đặt phiên 2 trên bàn đã có phiên 1.
    const conflicts = await lockOccupancyConflicts(
      connection, actor, 'HOLD', tableIds, schedule.businessDate, [], now, sessionNo,
    )
    if (conflicts.length) {
      throw new AppError(409, 'TABLE_ALREADY_OCCUPIED', 'Một hoặc nhiều bàn đã được giữ hoặc đang sử dụng.')
    }
    await assertSessionTimesDiffer(connection, actor, tableIds, schedule.businessDate, schedule.expectedAtUtc)

    // Yêu cầu 27/12: chỉ có tên thì chưa gắn khách; tên vẫn nằm ở contact_name.
    const customerId = await resolveCustomerIdentity(connection, actor, {
      customerId: input.customerId, name: input.guestName, phone,
    })
    const metadata = await classifiedMetadata(connection, actor, input, customerId)
    await markCustomerShareholder(connection, actor, customerId, iconFlags?.isShareholder)
    const [reservation] = await connection.execute<ResultSetHeader>(
      `INSERT INTO reservations
        (organization_id, venue_id, customer_id, contact_name, contact_name_search,
         phone_ciphertext, phone_key_id, phone_hmac, phone_hmac_key_id, phone_last3,
         source_id, party_size, ${guestMixColumns}, expected_at, business_date, customer_classification,
         guest_type, is_birthday, is_boss_table, is_designated, is_shareholder, is_event_guest, social_platform, honorific,
         note, session_no, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${guestMixPlaceholders}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        actor.organizationId,
        actor.venueId,
        customerId,
        input.guestName ?? null,
        input.guestName ? normalizeSearchText(input.guestName) : null,
        ...protectedPhoneValues(phone),
        source.id,
        input.partySize,
        ...guestMixValues(input.guestMix),
        schedule.mysqlExpectedAt,
        schedule.businessDate,
        metadata.classification,
        metadata.guestType,
        input.isBirthday ?? false,
        iconFlags?.isBossTable ?? false,
        iconFlags?.isDesignated ?? false,
        iconFlags?.isShareholder ?? false,
        iconFlags?.isEventGuest ?? false,
        resolveSocialPlatform(input.sourceCode, input.socialPlatform),
        input.honorific ?? null,
        input.note ?? null,
        input.sessionNo ?? 1,
        actor.userId,
      ],
    )
    await writeBookingReferrers(connection, reservation.insertId, referrers)
    const [hold] = await connection.execute<ResultSetHeader>(
      `INSERT INTO table_holds
        (organization_id, venue_id, hold_kind, reservation_id, starts_at, created_by_user_id)
       VALUES (?, ?, 'RESERVATION', ?, ?, ?)`,
      [actor.organizationId, actor.venueId, reservation.insertId, schedule.mysqlExpectedAt, actor.userId],
    )
    const group = layoutGroupId !== null
      ? { id: layoutGroupId }
      : tableIds.length > 1
        ? await createTableGroup(connection, actor, { businessDate: schedule.businessDate })
        : null
    const allocationIds: number[] = []
    for (const tableId of tableIds) {
      const [allocation] = await connection.execute<ResultSetHeader>(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, hold_id, group_id, starts_at, business_date,
           session_no, created_by_user_id)
         VALUES (?, ?, ?, 'HOLD', ?, ?, ?, ?, ?, ?)`,
        [
          actor.organizationId,
          actor.venueId,
          tableId,
          hold.insertId,
          group?.id ?? null,
          schedule.mysqlExpectedAt,
          schedule.businessDate,
          sessionNo,
          actor.userId,
        ],
      )
      allocationIds.push(allocation.insertId)
    }
    const changeSequence = await nextVenueChangeSequence(connection, actor)
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
         auth_session_id, action, entity_type, entity_id, entity_version_before,
         entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'RESERVATION_CREATED_AND_ASSIGNED', 'reservation', ?, NULL, 1, ?, 'DIRECT_TABLE_BOOKING', 0)`,
      [
        actor.organizationId,
        actor.venueId,
        changeSequence,
        actor.userId,
        actor.membershipId,
        actor.authSessionId ?? null,
        reservation.insertId,
        JSON.stringify([{ type: 'reservation_created_and_assigned', holdId: hold.insertId,
          ...(capacityOverride ? { capacityOverride } : {}),
          groupId: group?.id ?? null, allocationIds, tableIds }]),
      ],
    )
    const booking = await getBookingById(actor, reservation.insertId, connection)
    if (ownsTransaction) await connection.commit()
    return booking
  } catch (error) {
    if (ownsTransaction) await connection.rollback()
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

interface LockedReservation extends RowDataPacket, GuestMixRow {
  id: number
  organization_id: number
  venue_id: number
  status: BookingStatus
  version: number
  expected_at: Date
  business_date: Date | string
  customer_classification: BookingClassification | null
  guest_type: GuestType | null
  is_birthday: number
  is_boss_table: number
  is_shareholder: number
  is_event_guest: number
  is_designated: number
  social_platform: string | null
  honorific: string | null
  customer_id: number | null
  contact_name: string | null
  party_size: number
  source_id: number
  note: string | null
  phone_hmac: Buffer | null
  session_no: number
}

async function lockReservation(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  id: number,
  expectedVersion: number,
): Promise<LockedReservation> {
  const [rows] = await connection.execute<LockedReservation[]>(
    `SELECT id, organization_id, venue_id, status, version, expected_at, business_date,
       customer_classification, guest_type, is_birthday, is_boss_table, is_designated, is_shareholder, is_event_guest,
       social_platform, honorific, customer_id, contact_name, party_size, ${guestMixColumns}, source_id, note, phone_hmac,
       session_no
     FROM reservations
     WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, id],
  )
  const reservation = rows[0]
  if (!reservation) throw new AppError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đặt bàn.')
  if (reservation.version !== expectedVersion)
    throw new AppError(409, 'VERSION_CONFLICT', 'Đặt bàn vừa được thay đổi. Vui lòng tải lại.')
  return reservation
}

interface ActiveHoldAllocationRow extends RowDataPacket {
  hold_id: number
  hold_starts_at: Date
  hold_version: number
  allocation_id: number | null
  table_id: number | null
  allocation_starts_at: Date | null
  allocation_business_date: Date | string | null
  planned_until: Date | null
}

export interface UpdateBookingInput extends Omit<CreateBookingInput, 'note'> {
  note?: string | null
  expectedVersion: number
  /** Quán bật nhóm khách: booking sau khi sửa phải có tên và đủ quốc tịch. */
  requireGuestDetails?: boolean
}

async function nextVenueChangeSequence(connection: PoolConnection, actor: AuthenticatedActor): Promise<string> {
  const [rows] = await connection.execute<(RowDataPacket & { change_seq: string })[]>(
    `SELECT change_seq FROM venues
     WHERE organization_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId],
  )
  const venue = rows[0]
  if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  const nextSequence = (BigInt(venue.change_seq) + 1n).toString()
  await connection.execute(
    `UPDATE venues SET change_seq = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND id = ?`,
    [nextSequence, actor.organizationId, actor.venueId],
  )
  return nextSequence
}

function sameInstant(left: Date | string, right: Date): boolean {
  const leftDate = left instanceof Date ? left : new Date(`${left}Z`)
  return leftDate.getTime() === right.getTime()
}

export async function updateBooking(
  actor: AuthenticatedActor,
  id: number,
  input: UpdateBookingInput,
  now = applicationNow(),
): Promise<BookingView> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const reservation = await lockReservation(connection, actor, id, input.expectedVersion)
    if (reservation.status !== 'BOOKED') {
      throw new AppError(409, 'BOOKING_NOT_EDITABLE', 'Chỉ booking đang ở trạng thái BOOKED mới được chỉnh sửa.')
    }
    const guestName = input.guestName?.trim() || undefined
    const retainsPhone = input.phoneNumber === undefined && reservation.phone_hmac !== null
    // Booking chỉ có hồ sơ khách (không chép tên) vẫn đủ thông tin liên hệ.
    const hasCustomer = input.customerId ? true
      : input.customerId === undefined && reservation.customer_id !== null && reservation.contact_name === null
        // Bỏ số đang có là bỏ luôn hồ sơ tìm theo số đó.
        && !(input.phoneNumber === null && reservation.phone_hmac !== null)
    if (!guestName && !retainsPhone && !input.phoneNumber && !hasCustomer) {
      throw new AppError(400, 'BOOKING_CONTACT_REQUIRED', 'Cần ít nhất tên khách hoặc số điện thoại.')
    }

    const currentExpectedAt = reservation.expected_at
    const currentBusinessDate = dateOnly(reservation.business_date)
    const requestedExpectedAt = new Date(input.expectedAt)
    const scheduleUnchanged = !Number.isNaN(requestedExpectedAt.getTime())
      && requestedExpectedAt.getTime() === currentExpectedAt.getTime()
      && input.businessDate === currentBusinessDate
    const schedule = scheduleUnchanged
      ? {
          expectedAtUtc: currentExpectedAt,
          mysqlExpectedAt: currentExpectedAt.toISOString().slice(0, 23).replace('T', ' '),
          businessDate: currentBusinessDate,
        }
      : validateBookingSchedule(input.expectedAt, input.businessDate, now, await getVenueShift(actor, connection))
    if (input.note !== undefined) assertNoteHasNoPhoneNumber(input.note)
    const resolvedNote = input.note === undefined ? reservation.note : input.note

    const [sourceRows] = await connection.execute<(RowDataPacket & { id: number })[]>(
      'SELECT id FROM booking_sources WHERE organization_id = ? AND code = ? AND is_active = 1',
      [actor.organizationId, input.sourceCode],
    )
    const source = sourceRows[0]
    if (!source) throw new AppError(400, 'BOOKING_SOURCE_NOT_FOUND', 'Nguồn đặt bàn không hợp lệ.')

    const [holdRows] = await connection.execute<ActiveHoldAllocationRow[]>(
      `SELECT h.id AS hold_id, h.starts_at AS hold_starts_at, h.version AS hold_version,
         a.id AS allocation_id, a.table_id, a.starts_at AS allocation_starts_at,
         a.business_date AS allocation_business_date, a.planned_until
       FROM table_holds AS h
       LEFT JOIN table_allocations AS a
         ON a.organization_id = h.organization_id AND a.venue_id = h.venue_id
         AND a.hold_id = h.id AND a.kind = 'HOLD' AND a.released_at IS NULL
       WHERE h.organization_id = ? AND h.venue_id = ? AND h.reservation_id = ? AND h.status = 'ACTIVE'
       ORDER BY a.table_id, a.id
       FOR UPDATE`,
      [actor.organizationId, actor.venueId, id],
    )
    if (holdRows.some((row) => row.allocation_id === null || row.table_id === null)) {
      throw new AppError(
        409,
        'BOOKING_HOLD_INCONSISTENT',
        'Booking có HOLD không còn allocation hợp lệ; không thể tự động sửa.',
      )
    }
    if (
      holdRows.some(
        (row) =>
          !sameInstant(row.hold_starts_at, reservation.expected_at) ||
          row.allocation_starts_at === null ||
          !sameInstant(row.allocation_starts_at, reservation.expected_at) ||
          row.allocation_business_date === null ||
          dateOnly(row.allocation_business_date) !== dateOnly(reservation.business_date),
      )
    ) {
      throw new AppError(
        409,
        'BOOKING_HOLD_SCHEDULE_MISMATCH',
        'Lịch booking và HOLD hiện tại không nhất quán; đã dừng để bảo toàn lịch sử.',
      )
    }

    const scheduleChanged =
      currentExpectedAt.getTime() !== schedule.expectedAtUtc.getTime() ||
      dateOnly(reservation.business_date) !== schedule.businessDate
    if (scheduleChanged && holdRows.some((row) => row.planned_until !== null)) {
      throw new AppError(
        409,
        'WINDOWED_HOLD_EDIT_UNSUPPORTED',
        'Chưa thể sửa lịch cho HOLD có thời hạn mà vẫn bảo toàn đúng lịch sử.',
      )
    }

    const changedFields: string[] = []
    if (reservation.contact_name !== (guestName ?? null)) changedFields.push('guestName')
    const { guestMix, changedFields: guestFields } = resolveGuestChange(reservation, input)
    changedFields.push(...guestFields)
    if (input.requireGuestDetails) {
      requireGuestName(guestName)
      requireGuestMix(guestMix, guestMixFromRow(reservation))
    }
    if (Number(reservation.source_id) !== Number(source.id)) changedFields.push('sourceCode')
    if ((reservation.note ?? '') !== (resolvedNote ?? '')) changedFields.push('note')
    let metadata = resolveBookingMetadata(input, reservation.customer_classification ?? 'UNCLASSIFIED')
    if ((reservation.customer_classification ?? 'UNCLASSIFIED') !== metadata.classification) changedFields.push('classification')
    const isBirthday = input.isBirthday ?? Boolean(reservation.is_birthday)
    if (isBirthday !== Boolean(reservation.is_birthday)) changedFields.push('isBirthday')
    // Icons, honorific and the Social platform (0016). An absent field keeps
    // what is stored; the platform is re-resolved against the target source, so
    // moving a booking off SOCIAL clears it even when the client sent nothing.
    const iconFlags = withShareholderStar(input.sourceCode, input.iconFlags ?? {
      isBossTable: Boolean(reservation.is_boss_table),
      isDesignated: Boolean(reservation.is_designated),
      isShareholder: Boolean(reservation.is_shareholder),
      isEventGuest: Boolean(reservation.is_event_guest),
    })!
    const storedReferrers = await readBookingReferrers(connection, id)
    const referrers = await resolveBookingReferrers(connection, actor, {
      sourceCode: input.sourceCode, referrerIds: input.referrerIds, reservationId: id,
    })
    const referrersChanged = !sameReferrers(storedReferrers, referrers)
    if (referrersChanged) changedFields.push('referrers')
    if (iconFlags.isBossTable !== Boolean(reservation.is_boss_table)
      || iconFlags.isDesignated !== Boolean(reservation.is_designated)
      || iconFlags.isShareholder !== Boolean(reservation.is_shareholder)
      || iconFlags.isEventGuest !== Boolean(reservation.is_event_guest)) changedFields.push('iconKeys')
    const honorific = input.honorific === undefined ? honorificFrom(reservation.honorific) : input.honorific
    if (honorific !== honorificFrom(reservation.honorific)) changedFields.push('honorific')
    const socialPlatform = resolveSocialPlatform(
      input.sourceCode,
      input.socialPlatform === undefined ? socialPlatformFrom(reservation.social_platform) : input.socialPlatform,
    )
    if (socialPlatform !== socialPlatformFrom(reservation.social_platform)) changedFields.push('socialPlatform')
    const phone = input.phoneNumber === undefined
      ? undefined
      : typeof input.phoneNumber === 'string'
        ? protectPhoneNumber(input.phoneNumber, phoneKeyRing())
        : null
    let phoneChanged = phone !== undefined && (
      (phone === null && reservation.phone_hmac !== null)
      || (phone !== null && (reservation.phone_hmac === null || !reservation.phone_hmac.equals(phone.hmac)))
    )
    if (phoneChanged) changedFields.push('phoneNumber')
    const previousCustomerId = reservation.customer_id === null ? null : Number(reservation.customer_id)
    if (input.customerId !== undefined && input.customerId !== previousCustomerId) changedFields.push('customer')
    if (currentExpectedAt.getTime() !== schedule.expectedAtUtc.getTime()) changedFields.push('expectedAt')
    if (dateOnly(reservation.business_date) !== schedule.businessDate) changedFields.push('businessDate')
    if (!changedFields.length)
      throw new AppError(400, 'BOOKING_NOT_CHANGED', 'Booking không có thông tin nào thay đổi.')

    const allocationIds = holdRows.map((row) => Number(row.allocation_id))
    const tableIds = holdRows.map((row) => Number(row.table_id))
    if (scheduleChanged && allocationIds.length) {
      // 29/12/2026: bàn đã ẩn khỏi sơ đồ thì không nhận booking dời ngày tới. Đang giữ khoá chỗ giữ mà lệnh ẩn bàn cũng
      // phải khoá, nên trạng thái đã commit là mới nhất; không khoá bàn ở đây vì ngược thứ tự với đặt bàn.
      const [hidden] = await committedReadPool.execute<(RowDataPacket & { code: string })[]>(
        `SELECT code FROM dining_tables WHERE organization_id = ? AND venue_id = ? AND status = 'RETIRED'
           AND id IN (${tableIds.map(() => '?').join(',')})`,
        [actor.organizationId, actor.venueId, ...tableIds],
      )
      if (hidden.length) {
        throw new AppError(409, 'TABLE_HIDDEN', `Bàn ${hidden.map((row) => row.code).join(', ')} đang ẩn khỏi sơ đồ. Đổi bàn trước khi đổi giờ.`)
      }
      const allocationPlaceholders = allocationIds.map(() => '?').join(',')
      // REC-BUG-003 (15/12/2026): sửa giờ chỉ va với CÙNG phiên của booking, như lúc gán bàn
      // (`writeBookingAssignment`). Trước đây không truyền số phiên nên phiên 2 trên bàn chặn sửa
      // giờ phiên 1 dù không đụng tới nó.
      const conflicts = await lockOccupancyConflicts(
        connection, actor, 'HOLD', tableIds, schedule.businessDate, allocationIds, now,
        toSessionNo(reservation.session_no),
      )
      if (conflicts.length) {
        throw new AppError(
          409,
          'TABLE_ALREADY_OCCUPIED',
          'Bàn đang giữ đã có booking hoặc lượt sử dụng trong ngày làm việc mới.',
        )
      }
      // Giờ hẹn mới không được trùng giờ hẹn của phiên khác trên cùng bàn (chốt 05/12/2026).
      await assertSessionTimesDiffer(
        connection, actor, tableIds, schedule.businessDate, schedule.expectedAtUtc, id,
      )
      const holdId = Number(holdRows[0]?.hold_id)
      const [holdUpdate] = await connection.execute<ResultSetHeader>(
        `UPDATE table_holds
         SET starts_at = ?, updated_at = UTC_TIMESTAMP(3), version = version + 1
         WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'ACTIVE'`,
        [schedule.mysqlExpectedAt, actor.organizationId, actor.venueId, holdId],
      )
      if (holdUpdate.affectedRows !== 1) {
        throw new AppError(409, 'BOOKING_HOLD_CONFLICT', 'HOLD của booking vừa được thay đổi. Vui lòng tải lại.')
      }
      const [allocationUpdate] = await connection.execute<ResultSetHeader>(
        `UPDATE table_allocations
         SET starts_at = ?, business_date = ?
         WHERE organization_id = ? AND venue_id = ? AND kind = 'HOLD'
           AND released_at IS NULL AND id IN (${allocationPlaceholders})`,
        [schedule.mysqlExpectedAt, schedule.businessDate, actor.organizationId, actor.venueId, ...allocationIds],
      )
      if (allocationUpdate.affectedRows !== allocationIds.length) {
        throw new AppError(
          409,
          'BOOKING_ALLOCATION_CONFLICT',
          'Allocation của booking vừa được thay đổi. Vui lòng tải lại.',
        )
      }
    }

    // Khách gắn với booking. Không đổi khách và không đổi số thì giữ đúng hồ sơ đang gắn: hồ sơ đó có thể do Lễ tân gắn
    // sau, không suy lại từ tên hay số trên booking (BF-01: booking cũ có số mà chưa có hồ sơ thì vẫn tìm theo số).
    const storedPhone = phone === undefined ? await storedReservationPhone(connection, actor, id) : phone
    if (!guestName && !storedPhone && !hasCustomer) {
      throw new AppError(400, 'BOOKING_CONTACT_REQUIRED', 'Cần ít nhất tên khách hoặc số điện thoại.')
    }
    let savedPhone = phone ?? null
    let customer: ResolvedCustomer | null = null
    if (input.customerId) {
      customer = await resolveCustomer(connection, actor, { customerId: input.customerId, name: guestName, phone: phone ?? null })
      // Số còn trên booking là của khách trước: bỏ đi, booking đọc số từ hồ sơ mới.
      if (phone === undefined && customer?.id !== previousCustomerId && reservation.phone_hmac !== null) {
        phoneChanged = true
        savedPhone = null
      }
    } else if (previousCustomerId !== null && !phoneChanged && input.customerId === undefined) {
      const renamed = await customerHasPhone(connection, actor, previousCustomerId)
        ? (await resolveCustomer(connection, actor, { customerId: previousCustomerId, name: guestName }))?.renamed ?? false
        : await renameNameOnlyCustomer(connection, actor, previousCustomerId, guestName)
      customer = { id: previousCustomerId, created: false, renamed, phoneAdded: false }
    } else if (storedPhone) {
      const known = phone === undefined && await hasCustomerWithPhone(connection, actor, storedPhone)
      customer = await resolveCustomer(connection, actor, { name: guestName, phone: storedPhone })
      if (customer && known) customer.created = false
    }
    const phoneSql = phoneChanged
      ? ', phone_ciphertext = ?, phone_key_id = ?, phone_hmac = ?, phone_hmac_key_id = ?, phone_last3 = ?'
      : ''
    const phoneValues = phoneChanged ? protectedPhoneValues(savedPhone) : []
    const customerId = customer?.id ?? null
    // Đổi khách mà booking chưa có O/N và lần sửa này không chọn thì điền theo khách mới.
    if (customerId !== null && customerId !== previousCustomerId && metadata.classification === 'UNCLASSIFIED') {
      metadata = await classifiedMetadata(connection, actor, input, customerId)
      if (metadata.classification !== 'UNCLASSIFIED') changedFields.push('classification')
    }
    const replacedCustomerId = previousCustomerId === customerId ? null : previousCustomerId
    const [updateResult] = await connection.execute<ResultSetHeader>(
      `UPDATE reservations
       SET customer_id = ?, contact_name = ?, contact_name_search = ?, party_size = ?, ${guestMixAssignments}, source_id = ?,
           expected_at = ?, business_date = ?, customer_classification = ?, guest_type = ?, is_birthday = ?,
           is_boss_table = ?, is_designated = ?, is_shareholder = ?, is_event_guest = ?, social_platform = ?, honorific = ?, note = ?,
           updated_by_user_id = ?,
           updated_at = UTC_TIMESTAMP(3), version = version + 1${phoneSql}
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'BOOKED' AND version = ?`,
      [
        customerId,
        guestName ?? null,
        guestName ? normalizeSearchText(guestName) : null,
        input.partySize,
        ...guestMixValues(guestMix),
        source.id,
        schedule.mysqlExpectedAt,
        schedule.businessDate,
        metadata.classification,
        metadata.guestType,
        isBirthday,
        iconFlags.isBossTable,
        iconFlags.isDesignated,
        iconFlags.isShareholder,
        iconFlags.isEventGuest,
        socialPlatform,
        honorific,
        resolvedNote ?? null,
        actor.userId,
        ...phoneValues,
        actor.organizationId,
        actor.venueId,
        id,
        input.expectedVersion,
      ],
    )
    if (updateResult.affectedRows !== 1) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Booking vừa được thay đổi. Vui lòng tải lại.')
    }
    // Chỉ khi vừa chọn 💎 hoặc booking đổi khách: sửa giờ hay số khách của booking cũ không đưa một người
    // Lễ tân đã bỏ trở lại danh sách cổ đông.
    if (!reservation.is_shareholder || Number(reservation.customer_id ?? 0) !== Number(customerId ?? 0)) {
      await markCustomerShareholder(connection, actor, customerId, iconFlags.isShareholder)
    }
    if (referrersChanged) await writeBookingReferrers(connection, id, referrers)

    const changeSequence = await nextVenueChangeSequence(connection, actor)
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
         auth_session_id, action, entity_type, entity_id, entity_version_before,
         entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'RESERVATION_UPDATED', 'reservation', ?, ?, ?, ?, 'MANUAL', 0)`,
      [
        actor.organizationId,
        actor.venueId,
        changeSequence,
        actor.userId,
        actor.membershipId,
        actor.authSessionId ?? null,
        id,
        input.expectedVersion,
        input.expectedVersion + 1,
        JSON.stringify([
          {
            type: 'reservation',
            id,
            versionBefore: input.expectedVersion,
            versionAfter: input.expectedVersion + 1,
            changedFields,
          },
          // Chỉ mã hồ sơ, không tên hay SĐT: xóa hẳn lượt nhập nhầm dựa vào đây để biết hồ sơ nào sinh ra từ booking này.
          ...(customer?.created || customer?.renamed || replacedCustomerId !== null
            ? [{
                type: 'booking_customer', customerId, created: customer?.created ?? false, replacedCustomerId,
                renamed: customer?.renamed ?? false,
              }]
            : []),
          ...(scheduleChanged && allocationIds.length
            ? [
                {
                  type: 'active_hold_schedule',
                  holdId: Number(holdRows[0]?.hold_id),
                  allocationIds,
                  tableIds,
                  before: {
                    expectedAt: currentExpectedAt.toISOString(),
                    businessDate: dateOnly(reservation.business_date),
                  },
                  after: {
                    expectedAt: schedule.expectedAtUtc.toISOString(),
                    businessDate: schedule.businessDate,
                  },
                },
              ]
            : []),
        ]),
      ],
    )

    const updated = await getBookingById(actor, id, connection)
    await connection.commit()
    return updated
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

interface RevealPhoneRow extends RowDataPacket {
  customer_id: number | null
  phone_ciphertext: Buffer | null
  phone_key_id: number | null
}

export type BookingCallOutcome = 'CONTACTED' | 'NO_ANSWER' | 'LATE_CONFIRMED'

interface BookingCallRow extends RowDataPacket {
  id: number
  status: BookingStatus
  version: number
  expected_at: Date | string
  business_date: Date | string
  late_confirmed_at: Date | string | null
  phone_ciphertext: Buffer | null
  phone_key_id: number | null
  upcoming_warning_minutes: number
  late_warning_minutes: number
  no_show_warning_minutes: number
}

interface StoredCallRow extends RowDataPacket {
  id: number
  reservation_id: number
  outcome: BookingCallOutcome | null
  outcome_at: Date | string | null
}

export interface BookingCallHistoryEntry {
  callId: number
  initiatedAt: string
  initiatedBy: string
  outcome: BookingCallOutcome | null
  outcomeAt: string | null
  outcomeBy: string | null
}

export interface BookingCallStartResult {
  callId: number
  bookingId: number
  initiatedAt: string
  telUri: string
}

export interface BookingCallOutcomeResult {
  callId: number
  bookingId: number
  outcome: BookingCallOutcome
  outcomeAt: string
  lateConfirmation: LateConfirmationResult | null
}

export async function initiateBookingCall(
  actor: AuthenticatedActor,
  id: number,
  now = applicationNow(),
): Promise<BookingCallStartResult> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<BookingCallRow[]>(
      `SELECT r.id, r.status, r.version, r.expected_at, r.business_date, r.late_confirmed_at,
         COALESCE(r.phone_ciphertext, c.phone_ciphertext) AS phone_ciphertext,
         COALESCE(r.phone_key_id, c.phone_key_id) AS phone_key_id,
         v.upcoming_warning_minutes, v.late_warning_minutes, v.no_show_warning_minutes
       FROM reservations r
       JOIN venues v ON v.organization_id = r.organization_id AND v.id = r.venue_id
       LEFT JOIN customers c ON c.organization_id = r.organization_id AND c.id = r.customer_id
       WHERE r.organization_id = ? AND r.venue_id = ? AND r.id = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, id],
    )
    const booking = rows[0]
    if (!booking) throw new AppError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đặt bàn.')
    // Không chặn theo ngày nghiệp vụ nữa: lễ tân vẫn phải gọi nhắc khách của
    // đêm mai, hoặc gọi lại khách của đêm qua để xin lỗi / xác nhận.
    if (!booking.phone_ciphertext || booking.phone_key_id === null) {
      throw new AppError(422, 'BOOKING_PHONE_UNAVAILABLE', 'Booking không có số điện thoại hợp lệ.')
    }
    const eligible = canCallBooking({
      hasPhone: booking.phone_ciphertext !== null && booking.phone_key_id !== null,
    })
    if (!eligible) throw new AppError(409, 'BOOKING_CALL_NOT_ALLOWED', 'Booking chưa đủ điều kiện gọi khách.')
    const phone = revealPhoneNumber(booking.phone_ciphertext, Number(booking.phone_key_id), phoneKeyRing())
    const initiatedAt = now.toISOString()
    const mysqlNow = initiatedAt.slice(0, 23).replace('T', ' ')
    const [insert] = await connection.execute<ResultSetHeader>(
      `INSERT INTO booking_call_logs
       (organization_id, venue_id, reservation_id, initiated_by_user_id, initiated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [actor.organizationId, actor.venueId, id, actor.userId, mysqlNow],
    )
    await connection.execute(
      `INSERT INTO operation_log
       (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
        action, entity_type, entity_id, changes, reason_code, is_undoable)
       VALUES (?, ?, 'USER', ?, ?, ?, 'BOOKING_CALL_INITIATED', 'reservation', ?, ?, 'CALL_CUSTOMER', 0)`,
      [actor.organizationId, actor.venueId, actor.userId, actor.membershipId, actor.authSessionId ?? null,
        id, JSON.stringify([{ type: 'booking_call', callId: insert.insertId }])],
    )
    await connection.commit()
    return { callId: insert.insertId, bookingId: id, initiatedAt, telUri: `tel:${phone}` }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

interface CallHistoryRow extends RowDataPacket {
  id: number
  initiated_at: Date
  initiated_by: string | null
  outcome: string | null
  outcome_at: Date | null
  outcome_by: string | null
}

/**
 * Every call placed on a booking, newest first.
 *
 * booking_call_logs was written and never read back: nobody in the app could
 * see that a colleague had already rung this guest twice, nor that a call was
 * left without an outcome. The rows existed only for an audit nobody could
 * reach from a screen.
 *
 * No phone number is returned - the history says who rang and how it went,
 * which needs no number, so this stays readable by anyone who may call.
 */
export async function listBookingCalls(
  actor: AuthenticatedActor,
  bookingId: number,
): Promise<BookingCallHistoryEntry[]> {
  const [rows] = await databasePool.execute<CallHistoryRow[]>(
    `SELECT l.id, l.initiated_at, iu.display_name AS initiated_by,
            l.outcome, l.outcome_at, ou.display_name AS outcome_by
       FROM booking_call_logs l
       JOIN users iu ON iu.id = l.initiated_by_user_id
       LEFT JOIN users ou ON ou.id = l.outcome_by_user_id
      WHERE l.organization_id = ? AND l.venue_id = ? AND l.reservation_id = ?
      ORDER BY l.initiated_at DESC, l.id DESC
      LIMIT 50`,
    [actor.organizationId, actor.venueId, bookingId],
  )
  return rows.map((row) => ({
    callId: Number(row.id),
    initiatedAt: isoDateTime(row.initiated_at),
    initiatedBy: row.initiated_by ?? 'Không rõ',
    outcome: (row.outcome as BookingCallOutcome | null) ?? null,
    outcomeAt: row.outcome_at === null ? null : isoDateTime(row.outcome_at),
    outcomeBy: row.outcome_by ?? null,
  }))
}

export async function recordBookingCallOutcome(
  actor: AuthenticatedActor,
  bookingId: number,
  callId: number,
  outcome: BookingCallOutcome,
  expectedBookingVersion: number | undefined,
  now = applicationNow(),
): Promise<BookingCallOutcomeResult> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<StoredCallRow[]>(
      `SELECT id, reservation_id, outcome, outcome_at FROM booking_call_logs
       WHERE organization_id = ? AND venue_id = ? AND reservation_id = ? AND id = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, bookingId, callId],
    )
    const existing = rows[0]
    if (!existing) throw new AppError(404, 'BOOKING_CALL_NOT_FOUND', 'Không tìm thấy lần gọi khách.')
    if (existing.outcome !== null) {
      if (existing.outcome !== outcome) {
        throw new AppError(409, 'BOOKING_CALL_OUTCOME_CONFLICT', 'Lần gọi này đã có kết quả khác.')
      }
      await connection.commit()
      return {
        callId, bookingId, outcome,
        outcomeAt: isoDateTime(existing.outcome_at!),
        lateConfirmation: null,
      }
    }

    let lateConfirmation: LateConfirmationResult | null = null
    if (outcome === 'LATE_CONFIRMED') {
      if (!expectedBookingVersion) {
        throw new AppError(400, 'INVALID_VERSION', 'Phiên bản booking không hợp lệ.')
      }
      // Use the outcome transaction for TU-12 so the reservation transition and
      // call result commit atomically without consuming a nested pool connection.
      lateConfirmation = await confirmBookingLateInTransaction(
        connection,
        actor,
        bookingId,
        expectedBookingVersion,
        now,
        { allowCurrentVersionReplay: true },
      )
    }

    const outcomeAt = now.toISOString()
    const mysqlNow = outcomeAt.slice(0, 23).replace('T', ' ')
    await connection.execute(
      `UPDATE booking_call_logs SET outcome = ?, outcome_by_user_id = ?, outcome_at = ?
       WHERE organization_id = ? AND venue_id = ? AND reservation_id = ? AND id = ?`,
      [outcome, actor.userId, mysqlNow, actor.organizationId, actor.venueId, bookingId, callId],
    )
    await connection.commit()
    return { callId, bookingId, outcome, outcomeAt, lateConfirmation }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

export async function revealBookingPhone(actor: AuthenticatedActor, id: number): Promise<string> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<RevealPhoneRow[]>(
      `SELECT r.customer_id,
         COALESCE(r.phone_ciphertext, c.phone_ciphertext) AS phone_ciphertext,
         COALESCE(r.phone_key_id, c.phone_key_id) AS phone_key_id
       FROM reservations AS r
       LEFT JOIN customers AS c ON c.organization_id = r.organization_id AND c.id = r.customer_id
       WHERE r.organization_id = ? AND r.venue_id = ? AND r.id = ?
       FOR UPDATE`,
      [actor.organizationId, actor.venueId, id],
    )
    const row = rows[0]
    if (!row) throw new AppError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đặt bàn.')
    if (!row.phone_ciphertext || row.phone_key_id === null) {
      throw new AppError(422, 'BOOKING_PHONE_UNAVAILABLE', 'Booking không có số điện thoại hợp lệ.')
    }
    const phoneNumber = revealPhoneNumber(row.phone_ciphertext, Number(row.phone_key_id), phoneKeyRing())
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
         action, entity_type, entity_id, changes, reason_code, is_undoable)
       VALUES (?, ?, 'USER', ?, ?, ?, 'CUSTOMER_PHONE_REVEAL', 'reservation', ?, ?, 'CALL_CUSTOMER', 0)`,
      [
        actor.organizationId,
        actor.venueId,
        actor.userId,
        actor.membershipId,
        actor.authSessionId ?? null,
        id,
        JSON.stringify([{ type: 'phone_access', bookingId: id, customerId: row.customer_id }]),
      ],
    )
    await connection.commit()
    return phoneNumber
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

async function releaseActiveHold(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  reservationId: number,
  reason: string,
): Promise<void> {
  const holdReasonCode =
    reason === 'NO_SHOW'
      ? 'CUSTOMER_NO_SHOW'
      : reason === 'RESERVATION_CANCELLED'
        ? 'RESERVATION_CANCELLED'
        : 'STAFF_REASSIGNED'
  await connection.execute(
    `UPDATE table_allocations AS a
     JOIN table_holds AS h ON h.venue_id = a.venue_id AND h.id = a.hold_id
     SET a.released_at = UTC_TIMESTAMP(3), a.released_by_user_id = ?, a.release_reason = ?
     WHERE h.venue_id = ? AND h.reservation_id = ? AND a.released_at IS NULL`,
    [actor.userId, reason, actor.venueId, reservationId],
  )
  await connection.execute(
    `UPDATE table_holds SET status = 'RELEASED', released_at = UTC_TIMESTAMP(3),
       released_by_user_id = ?, release_reason_code = ?
     WHERE venue_id = ? AND reservation_id = ? AND status = 'ACTIVE'`,
    [actor.userId, holdReasonCode, actor.venueId, reservationId],
  )
}

type ActiveHoldAllocation = RowDataPacket & { id: number; table_id: number; group_id: number | null }

/** Khoá các dòng giữ bàn đang hiệu lực của một booking (bàn đang gán). */
async function lockActiveHoldAllocations(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  reservationId: number,
): Promise<ActiveHoldAllocation[]> {
  const [rows] = await connection.execute<ActiveHoldAllocation[]>(
    `SELECT a.id, a.table_id, a.group_id FROM table_allocations AS a
     JOIN table_holds AS h ON h.venue_id = a.venue_id AND h.id = a.hold_id
     WHERE h.organization_id = ? AND h.venue_id = ? AND h.reservation_id = ?
       AND h.status = 'ACTIVE' AND a.kind = 'HOLD' AND a.released_at IS NULL
     ORDER BY a.table_id, a.id FOR UPDATE`,
    [actor.organizationId, actor.venueId, reservationId],
  )
  return rows
}

/**
 * Ghi bàn mới cho một booking đã khoá và đã nhả bàn cũ: kiểm bàn, kiểm trùng ca, tạo giữ bàn,
 * tăng version và ghi nhật ký. Dùng chung cho gán/đổi bàn và hoán đổi bàn giữa hai booking.
 */
async function writeBookingAssignment(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  reservation: LockedReservation,
  expectedVersion: number,
  previousAllocations: ActiveHoldAllocation[],
  uniqueTableIds: number[],
  layoutGroupId: number | null,
  capacityOverrideConfirmed: boolean | undefined,
  swap?: { withReservationId?: number; withVisitId?: number },
  options: { skipSessionTimeCheck?: boolean } = {},
): Promise<void> {
  const id = Number(reservation.id)
  const tableRows = uniqueTableIds.length > 1
    ? await lockAndValidateSameKindTables(connection, actor, uniqueTableIds)
    : await lockAndValidateAssignableTables(connection, actor, uniqueTableIds)
  const capacityOverride = acknowledgeCapacity({
    partySize: Number(reservation.party_size),
    tables: tableRows.map((table) => ({ code: table.code, capacity: Number(table.capacity) })),
    confirmed: capacityOverrideConfirmed,
  })
  const previousTableIds = previousAllocations.map((allocation) => Number(allocation.table_id))
  const requestedTableIds = [...uniqueTableIds].sort((left, right) => left - right)
  // Phiên của booking đi theo booking, Lễ tân không chọn lại khi gán bàn.
  const sessionNo = Number(reservation.session_no) as SessionNo
  const conflicts = await lockOccupancyConflicts(
    connection, actor, 'HOLD', uniqueTableIds, dateOnly(reservation.business_date), [], undefined, sessionNo,
  )
  if (conflicts.length)
    throw new AppError(409, 'TABLE_ALREADY_OCCUPIED', 'Một hoặc nhiều bàn đã được giữ hoặc đang sử dụng.')
  // Đổi chỗ với khách đang ngồi: trùng giờ chỉ là cảnh báo Lễ tân đã xác nhận, không chặn.
  if (!options.skipSessionTimeCheck) {
    await assertSessionTimesDiffer(
      connection, actor, uniqueTableIds, dateOnly(reservation.business_date),
      new Date(reservation.expected_at), id,
    )
  }
  const [holdResult] = await connection.execute<ResultSetHeader>(
    `INSERT INTO table_holds
      (organization_id, venue_id, hold_kind, reservation_id, starts_at, created_by_user_id)
     VALUES (?, ?, 'RESERVATION', ?, ?, ?)`,
    [actor.organizationId, actor.venueId, id, reservation.expected_at, actor.userId],
  )
  const group = requestedTableIds.length > 1
    ? layoutGroupId !== null
      ? { id: layoutGroupId, symbolNo: 0 }
      : await createTableGroup(connection, actor, { businessDate: dateOnly(reservation.business_date) })
    : null
  const newAllocationIds: number[] = []
  for (const tableId of requestedTableIds) {
    const [allocationResult] = await connection.execute<ResultSetHeader>(
      `INSERT INTO table_allocations
        (organization_id, venue_id, table_id, kind, hold_id, group_id, starts_at, business_date,
         session_no, created_by_user_id)
       VALUES (?, ?, ?, 'HOLD', ?, ?, ?, ?, ?, ?)`,
      [
        actor.organizationId,
        actor.venueId,
        tableId,
        holdResult.insertId,
        group?.id ?? null,
        reservation.expected_at,
        dateOnly(reservation.business_date),
        sessionNo,
        actor.userId,
      ],
    )
    newAllocationIds.push(allocationResult.insertId)
  }
  const [reservationUpdate] = await connection.execute<ResultSetHeader>(
    `UPDATE reservations SET version = version + 1, updated_by_user_id = ?, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ? AND status = 'BOOKED'`,
    [actor.userId, actor.organizationId, actor.venueId, id, expectedVersion],
  )
  if (reservationUpdate.affectedRows !== 1)
    throw new AppError(409, 'VERSION_CONFLICT', 'Booking vừa được thay đổi. Vui lòng tải lại.')
  const changeSequence = await nextVenueChangeSequence(connection, actor)
  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
       auth_session_id, action, entity_type, entity_id, entity_version_before,
       entity_version_after, changes, reason_code, is_undoable)
      VALUES (?, ?, ?, 'USER', ?, ?, ?, ?, 'reservation', ?, ?, ?, ?, ?, ?)`,
    [
      actor.organizationId,
      actor.venueId,
      changeSequence,
      actor.userId,
      actor.membershipId,
      actor.authSessionId ?? null,
      swap
        ? 'RESERVATION_TABLES_SWAPPED'
        : previousAllocations.length ? 'RESERVATION_TABLES_REASSIGNED' : 'RESERVATION_TABLES_ASSIGNED',
      id,
      expectedVersion,
      expectedVersion + 1,
      JSON.stringify([
        {
          type: 'reservation_table_assignment',
          ...(capacityOverride ? { capacityOverride } : {}),
          ...(swap?.withReservationId ? { swappedWithReservationId: swap.withReservationId } : {}),
          ...(swap?.withVisitId ? { swappedWithVisitId: swap.withVisitId } : {}),
          previousAllocationIds: previousAllocations.map((allocation) => Number(allocation.id)),
          previousTableIds,
          holdId: holdResult.insertId,
          groupId: group?.id ?? null,
          newAllocationIds,
          newTableIds: requestedTableIds,
        },
      ]),
      previousAllocations.length ? 'STAFF_REASSIGNED' : 'INITIAL_ASSIGNMENT',
      // Hoán đổi chạm hai booking cùng lúc, hoàn tác một nửa sẽ đụng bàn của booking kia —
      // muốn đổi lại thì hoán đổi thêm một lần nữa.
      !swap && previousAllocations.length > 0 && actor.authSessionId ? 1 : 0,
    ],
  )
}

export async function assignBookingTables(
  actor: AuthenticatedActor,
  id: number,
  expectedVersion: number,
  tableIds: number[],
  capacityOverrideConfirmed?: boolean,
): Promise<BookingView> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const reservation = await lockReservation(connection, actor, id, expectedVersion)
    if (reservation.status !== 'BOOKED')
      throw new AppError(409, 'BOOKING_NOT_ASSIGNABLE', 'Chỉ đặt bàn đang chờ mới được gán bàn.')
    const { tableIds: uniqueTableIds, layoutGroupId } = await resolveLayoutExpansion(
      connection, actor, tableIds, dateOnly(reservation.business_date),
    )
    const previousAllocations = await lockActiveHoldAllocations(connection, actor, id)
    const previousTableIds = previousAllocations.map((allocation) => Number(allocation.table_id))
    const requestedTableIds = [...uniqueTableIds].sort((left, right) => left - right)
    if (
      previousTableIds.length === requestedTableIds.length &&
      previousTableIds.every((tableId, index) => tableId === requestedTableIds[index])
    ) {
      throw new AppError(409, 'TABLE_ASSIGNMENT_UNCHANGED', 'Booking đã được gán đúng các bàn đã chọn.')
    }
    await releaseActiveHold(connection, actor, id, previousAllocations.length ? 'MOVED' : 'HOLD_RELEASED')
    await dissolveUnusedGroups(connection, actor, previousAllocations.map((allocation) => allocation.group_id))
    await writeBookingAssignment(
      connection, actor, reservation, expectedVersion, previousAllocations, uniqueTableIds, layoutGroupId,
      capacityOverrideConfirmed,
    )
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  return getBookingById(actor, id)
}

/**
 * Rule 11/12/2026: hai bàn đang ĐÃ ĐẶT có thể đổi vị trí cho nhau. Booking A nhận đúng các bàn của
 * booking B và ngược lại, trong MỘT giao dịch — không có lúc nào một bàn bị trống hay bị giữ hai lần.
 * Hai booking phải cùng ngày, đều đang chờ (BOOKED) và đều đã có bàn.
 */
export async function swapBookingTables(
  actor: AuthenticatedActor,
  first: { id: number; version: number },
  second: { id: number; version: number },
  capacityOverrideConfirmed?: boolean,
): Promise<{ first: BookingView; second: BookingView }> {
  if (first.id === second.id)
    throw new AppError(400, 'SWAP_SAME_BOOKING', 'Chọn hai booking khác nhau để đổi bàn.')
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    // Khoá theo thứ tự id để hai Lễ tân hoán đổi chéo cùng lúc không khoá chết nhau.
    const ordered = [first, second].sort((left, right) => left.id - right.id)
    const locked = new Map<number, LockedReservation>()
    for (const item of ordered) locked.set(item.id, await lockReservation(connection, actor, item.id, item.version))
    const a = locked.get(first.id)!
    const b = locked.get(second.id)!
    if (a.status !== 'BOOKED' || b.status !== 'BOOKED')
      throw new AppError(409, 'BOOKING_NOT_ASSIGNABLE', 'Chỉ đặt bàn đang chờ mới được đổi bàn.')
    if (dateOnly(a.business_date) !== dateOnly(b.business_date))
      throw new AppError(409, 'SWAP_DIFFERENT_DATE', 'Chỉ đổi bàn giữa hai đặt bàn cùng ngày.')
    const allocations = new Map<number, ActiveHoldAllocation[]>()
    for (const item of ordered) allocations.set(item.id, await lockActiveHoldAllocations(connection, actor, item.id))
    const aAllocations = allocations.get(first.id)!
    const bAllocations = allocations.get(second.id)!
    if (!aAllocations.length || !bAllocations.length)
      throw new AppError(409, 'SWAP_NEEDS_TABLES', 'Cả hai đặt bàn phải đang giữ bàn mới đổi được.')
    const aTableIds = aAllocations.map((allocation) => Number(allocation.table_id))
    const bTableIds = bAllocations.map((allocation) => Number(allocation.table_id))
    if (aTableIds.some((tableId) => bTableIds.includes(tableId)))
      throw new AppError(409, 'SWAP_SHARED_TABLE', 'Hai đặt bàn đang dùng chung bàn, không đổi được.')
    // Nhả CẢ HAI trước rồi mới ghi, để bàn của bên này trống khi bên kia nhận.
    for (const item of ordered) {
      await releaseActiveHold(connection, actor, item.id, 'MOVED')
      await dissolveUnusedGroups(
        connection, actor, allocations.get(item.id)!.map((allocation) => allocation.group_id),
      )
    }
    const aTarget = await resolveLayoutExpansion(connection, actor, bTableIds, dateOnly(a.business_date))
    await writeBookingAssignment(
      connection, actor, a, first.version, aAllocations, aTarget.tableIds, aTarget.layoutGroupId,
      capacityOverrideConfirmed, { withReservationId: second.id },
    )
    const bTarget = await resolveLayoutExpansion(connection, actor, aTableIds, dateOnly(b.business_date))
    await writeBookingAssignment(
      connection, actor, b, second.version, bAllocations, bTarget.tableIds, bTarget.layoutGroupId,
      capacityOverrideConfirmed, { withReservationId: first.id },
    )
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  return { first: await getBookingById(actor, first.id), second: await getBookingById(actor, second.id) }
}

export type SeatedSwapSide =
  | { kind: 'VISIT'; id: number; version: number }
  | { kind: 'RESERVATION'; id: number; version: number }

export interface SeatedSwapSideResult {
  kind: 'VISIT' | 'RESERVATION'
  id: number
  version: number
  tableCodes: string[]
}

/** Cảnh báo khi đổi chỗ: không chặn, chỉ bắt Lễ tân xác nhận một lần. */
export type SeatedSwapWarning = 'DESIGNATED' | 'NEAR_BOOKING'

/** Booking khác trên bàn mới cách giờ hẹn dưới mức này thì cảnh báo. */
const NEAR_BOOKING_MS = 60 * 60 * 1000

type SeatedAllocation = RowDataPacket & {
  id: number; table_id: number; group_id: number | null; session_no: number; shared_table: number
}

interface LockedSwapSide {
  side: SeatedSwapSide
  businessDate: string
  allocations: SeatedAllocation[]
  tableIds: number[]
  groupId: number | null
  reservation?: LockedReservation
}

async function lockSwapSide(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  side: SeatedSwapSide,
): Promise<LockedSwapSide> {
  let businessDate: string
  let reservation: LockedReservation | undefined
  let allocations: SeatedAllocation[]
  if (side.kind === 'RESERVATION') {
    reservation = await lockReservation(connection, actor, side.id, side.version)
    if (reservation.status !== 'BOOKED')
      throw new AppError(409, 'BOOKING_NOT_ASSIGNABLE', 'Chỉ đặt bàn đang chờ mới được đổi bàn.')
    businessDate = dateOnly(reservation.business_date)
    const [rows] = await connection.execute<SeatedAllocation[]>(
      `SELECT a.id, a.table_id, a.group_id, a.session_no, a.shared_table FROM table_allocations AS a
       JOIN table_holds AS h ON h.venue_id = a.venue_id AND h.id = a.hold_id
       WHERE h.organization_id = ? AND h.venue_id = ? AND h.reservation_id = ?
         AND h.status = 'ACTIVE' AND a.kind = 'HOLD' AND a.released_at IS NULL
       ORDER BY a.table_id, a.id FOR UPDATE`,
      [actor.organizationId, actor.venueId, side.id],
    )
    allocations = rows
  } else {
    const [visits] = await connection.execute<(RowDataPacket & { business_date: Date | string; ended_at: Date | null; version: number })[]>(
      `SELECT business_date, ended_at, version FROM visits
       WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, side.id],
    )
    const visit = visits[0]
    if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt khách.')
    if (visit.ended_at !== null) throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Lượt khách đã kết thúc trước đó.')
    if (Number(visit.version) !== side.version)
      throw new AppError(409, 'VERSION_CONFLICT', 'Lượt khách vừa được thay đổi. Vui lòng tải lại.')
    businessDate = dateOnly(visit.business_date)
    const [rows] = await connection.execute<SeatedAllocation[]>(
      `SELECT id, table_id, group_id, session_no, shared_table FROM table_allocations
       WHERE organization_id = ? AND venue_id = ? AND visit_id = ? AND kind = 'USAGE' AND released_at IS NULL
       ORDER BY table_id, id FOR UPDATE`,
      [actor.organizationId, actor.venueId, side.id],
    )
    allocations = rows
  }
  // Nhóm Social sang bàn thật bằng Chuyển bàn, không đổi chỗ được: bên kia không thể vào bàn Social.
  if (allocations.some((row) => Number(row.shared_table) === 1)) throw socialTableNotAssignable()
  if (!allocations.length)
    throw new AppError(409, 'SWAP_NEEDS_TABLES', 'Cả hai bên phải đang có bàn mới đổi chỗ được.')
  const groupIds = [...new Set(allocations.map((row) => (row.group_id === null ? null : Number(row.group_id))))]
  if (groupIds.length > 1) throw new AppError(409, 'GROUP_STATE_INCONSISTENT', 'Một bên đang thuộc nhiều cụm bàn.')
  return {
    side,
    businessDate,
    allocations,
    tableIds: allocations.map((row) => Number(row.table_id)),
    groupId: groupIds[0] ?? null,
    ...(reservation ? { reservation } : {}),
  }
}

/** Booking `reservation` sắp nhận các bàn `tableIds`: cần Lễ tân lưu ý điều gì. */
async function seatedSwapWarnings(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  reservation: LockedReservation,
  tableIds: number[],
): Promise<SeatedSwapWarning[]> {
  const warnings: SeatedSwapWarning[] = []
  if (Number(reservation.is_designated)) warnings.push('DESIGNATED')
  const placeholders = tableIds.map(() => '?').join(',')
  const [others] = await connection.execute<(RowDataPacket & { expected_at: Date })[]>(
    `SELECT DISTINCT r.id, r.expected_at FROM table_allocations AS a
     JOIN table_holds AS h ON h.venue_id = a.venue_id AND h.id = a.hold_id
     JOIN reservations AS r ON r.id = h.reservation_id
     WHERE a.organization_id = ? AND a.venue_id = ? AND a.released_at IS NULL AND a.kind = 'HOLD'
       AND a.business_date = ? AND a.table_id IN (${placeholders})
       AND r.status = 'BOOKED' AND r.id <> ?`,
    [actor.organizationId, actor.venueId, dateOnly(reservation.business_date), ...tableIds, Number(reservation.id)],
  )
  const expectedAt = new Date(reservation.expected_at).getTime()
  if (others.some((row) => Math.abs(new Date(row.expected_at).getTime() - expectedAt) < NEAR_BOOKING_MS))
    warnings.push('NEAR_BOOKING')
  return warnings
}

const SWAP_WARNING_TEXT: Record<SeatedSwapWarning, string> = {
  DESIGNATED: 'khách đã chỉ định bàn này',
  NEAR_BOOKING: 'bàn mới có booking khác hẹn cách dưới 1 tiếng',
}

/**
 * 13/12/2026 (a Tú): khách đã tới quán được ưu tiên. Kéo khách đang ngồi sang bàn của một booking
 * hôm nay, hoặc sang bàn của khách đang ngồi khác, là hai bên đổi chỗ cho nhau trong MỘT giao dịch.
 *
 * - Cụm bàn đứng yên, chỉ người ngồi đổi: bên này nhận nguyên các bàn và mã cụm của bên kia.
 * - Không hỏi sức chứa (khách có thể ngồi chật, hoặc nhân viên tự ghép thêm bàn).
 * - Booking phiên sau trên các bàn đó ở lại bàn. Ai nhận bàn thì lấy số phiên còn trống.
 * - Booking chỉ định bàn, hoặc bàn mới có booking khác sát giờ: chỉ cảnh báo
 *   (`SWAP_CONFIRMATION_REQUIRED`), xác nhận thì vẫn đổi.
 * Hai booking đổi cho nhau vẫn đi `swapBookingTables`.
 */
export async function swapSeatedTables(
  actor: AuthenticatedActor,
  first: SeatedSwapSide,
  second: SeatedSwapSide,
  options: { warningsConfirmed?: boolean } = {},
): Promise<{ first: SeatedSwapSideResult; second: SeatedSwapSideResult }> {
  if (first.kind === second.kind && first.id === second.id)
    throw new AppError(400, 'SWAP_SAME_CLAIM', 'Chọn hai bàn khác nhau để đổi chỗ.')
  if (first.kind === 'RESERVATION' && second.kind === 'RESERVATION')
    throw new AppError(400, 'SWAP_NEEDS_SEATED_GUEST', 'Hai booking đổi chỗ qua /bookings/swap-tables.')
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    // Khoá theo một thứ tự cố định (booking trước, rồi lượt khách, theo id) để hai Lễ tân đổi chéo
    // cùng lúc không khoá chết nhau.
    const ordered = [first, second].sort((left, right) =>
      left.kind === right.kind ? left.id - right.id : left.kind === 'RESERVATION' ? -1 : 1)
    const locked = new Map<SeatedSwapSide, LockedSwapSide>()
    for (const side of ordered) locked.set(side, await lockSwapSide(connection, actor, side))
    const a = locked.get(first)!
    const b = locked.get(second)!
    if (a.businessDate !== b.businessDate)
      throw new AppError(409, 'SWAP_DIFFERENT_DATE', 'Chỉ đổi chỗ giữa hai bên cùng ngày.')
    if (a.tableIds.some((tableId) => b.tableIds.includes(tableId)))
      throw new AppError(409, 'SWAP_SHARED_TABLE', 'Hai bên đang dùng chung bàn, không đổi được.')

    const warnings = [
      ...(a.reservation ? await seatedSwapWarnings(connection, actor, a.reservation, b.tableIds) : []),
      ...(b.reservation ? await seatedSwapWarnings(connection, actor, b.reservation, a.tableIds) : []),
    ]
    if (warnings.length && !options.warningsConfirmed) {
      const unique = [...new Set(warnings)]
      throw new AppError(
        409,
        'SWAP_CONFIRMATION_REQUIRED',
        `Lưu ý: ${unique.map((warning) => SWAP_WARNING_TEXT[warning]).join('; ')}. Vẫn đổi chỗ?`,
        { warnings: unique },
      )
    }

    // Nhả CẢ HAI trước rồi mới ghi. Không giải tán cụm: cụm đi theo bàn, bên kia nhận lại.
    for (const item of [a, b]) {
      if (item.side.kind === 'RESERVATION') {
        await releaseActiveHold(connection, actor, item.side.id, 'MOVED')
      } else {
        await connection.execute(
          `UPDATE table_allocations SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason = 'MOVED'
           WHERE organization_id = ? AND venue_id = ? AND visit_id = ? AND kind = 'USAGE' AND released_at IS NULL`,
          [actor.userId, actor.organizationId, actor.venueId, item.side.id],
        )
      }
    }

    const place = async (item: LockedSwapSide, other: LockedSwapSide) => {
      const partner = other.side.kind === 'VISIT' ? { withVisitId: other.side.id } : { withReservationId: other.side.id }
      if (item.side.kind === 'VISIT') {
        const conflicts = await lockOccupancyConflicts(connection, actor, 'USAGE', other.tableIds, item.businessDate)
        const sessionNo = pickFreeWalkInSession(conflicts)
        if (sessionNo === null)
          throw new AppError(409, 'TABLE_ALREADY_OCCUPIED', ALL_SESSIONS_TAKEN_MESSAGE)
        const newAllocationIds: number[] = []
        for (const tableId of other.tableIds) {
          const [inserted] = await connection.execute<ResultSetHeader>(
            `INSERT INTO table_allocations
              (organization_id, venue_id, table_id, kind, session_no, visit_id, group_id,
               starts_at, business_date, created_by_user_id)
             VALUES (?, ?, ?, 'USAGE', ?, ?, ?, UTC_TIMESTAMP(3), ?, ?)`,
            [actor.organizationId, actor.venueId, tableId, sessionNo, item.side.id, other.groupId,
              item.businessDate, actor.userId],
          )
          newAllocationIds.push(inserted.insertId)
        }
        const [updated] = await connection.execute<ResultSetHeader>(
          `UPDATE visits SET version = version + 1, updated_at = UTC_TIMESTAMP(3)
           WHERE organization_id = ? AND venue_id = ? AND id = ? AND ended_at IS NULL AND version = ?`,
          [actor.organizationId, actor.venueId, item.side.id, item.side.version],
        )
        if (updated.affectedRows !== 1)
          throw new AppError(409, 'VERSION_CONFLICT', 'Lượt khách vừa được thay đổi. Vui lòng tải lại.')
        const changeSequence = await nextVenueChangeSequence(connection, actor)
        await connection.execute(
          `INSERT INTO operation_log
            (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
             auth_session_id, action, entity_type, entity_id, entity_version_before,
             entity_version_after, changes, reason_code, is_undoable)
           VALUES (?, ?, ?, 'USER', ?, ?, ?, 'VISIT_TABLES_SWAPPED', 'visit', ?, ?, ?, ?, 'MANUAL', 0)`,
          [
            actor.organizationId, actor.venueId, changeSequence, actor.userId, actor.membershipId,
            actor.authSessionId ?? null, item.side.id, item.side.version, item.side.version + 1,
            JSON.stringify([{
              type: 'visit_table_swap',
              ...(partner.withVisitId ? { swappedWithVisitId: partner.withVisitId } : {}),
              ...(partner.withReservationId ? { swappedWithReservationId: partner.withReservationId } : {}),
              previousAllocationIds: item.allocations.map((row) => Number(row.id)),
              previousTableIds: item.tableIds,
              newAllocationIds,
              newTableIds: other.tableIds,
              groupId: other.groupId,
              sessionNo,
            }]),
          ],
        )
        return
      }
      const reservation = item.reservation!
      // Số phiên chỉ là nhãn: trùng với booking khác trên bàn mới thì lấy số còn trống.
      const conflicts = await lockOccupancyConflicts(connection, actor, 'HOLD', other.tableIds, item.businessDate)
      const taken = new Set(conflicts.map((conflict) => Number(conflict.session_no)))
      const current = toSessionNo(reservation.session_no)
      const sessionNo = taken.has(current) ? firstFreeSession(taken) : current
      if (sessionNo === null)
        throw new AppError(409, 'TABLE_ALREADY_OCCUPIED', ALL_SESSIONS_TAKEN_MESSAGE)
      if (sessionNo !== current) {
        await connection.execute(
          'UPDATE reservations SET session_no = ? WHERE organization_id = ? AND venue_id = ? AND id = ?',
          [sessionNo, actor.organizationId, actor.venueId, item.side.id],
        )
        reservation.session_no = sessionNo
      }
      await writeBookingAssignment(
        connection, actor, reservation, item.side.version, item.allocations,
        other.tableIds, other.groupId, true, partner, { skipSessionTimeCheck: true },
      )
    }
    await place(a, b)
    await place(b, a)
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  const describe = async (side: SeatedSwapSide): Promise<SeatedSwapSideResult> => {
    if (side.kind === 'RESERVATION') {
      const booking = await getBookingById(actor, side.id)
      return { kind: side.kind, id: side.id, version: booking.version, tableCodes: booking.tableCodes }
    }
    const [rows] = await databasePool.execute<(RowDataPacket & { code: string; version: number })[]>(
      `SELECT dt.code, v.version FROM visits AS v
       JOIN table_allocations AS a ON a.venue_id = v.venue_id AND a.visit_id = v.id
         AND a.kind = 'USAGE' AND a.released_at IS NULL
       JOIN dining_tables AS dt ON dt.venue_id = a.venue_id AND dt.id = a.table_id
       WHERE v.organization_id = ? AND v.venue_id = ? AND v.id = ? ORDER BY dt.code`,
      [actor.organizationId, actor.venueId, side.id],
    )
    return { kind: side.kind, id: side.id, version: Number(rows[0]?.version ?? side.version + 1), tableCodes: rows.map((row) => row.code) }
  }
  return { first: await describe(first), second: await describe(second) }
}

export async function mergeBookingTables(
  actor: AuthenticatedActor,
  id: number,
  expectedVersion: number,
  tableIds: number[],
  capacityOverrideConfirmed?: boolean,
): Promise<{ booking: BookingView; group: { id: number; symbolNo: number; tableIds: number[] } }> {
  const connection = await databasePool.getConnection()
  let group!: { id: number; symbolNo: number }
  const requested = [...new Set(tableIds)].sort((a, b) => a - b)
  try {
    await connection.beginTransaction()
    const reservation = await lockReservation(connection, actor, id, expectedVersion)
    if (reservation.status !== 'BOOKED') throw new AppError(409, 'BOOKING_NOT_ASSIGNABLE', 'Booking không còn có thể ghép bàn.')
    const tables = await lockAndValidateMergeTables(connection, actor, requested)
    const [allocations] = await connection.execute<(RowDataPacket & { id: number; table_id: number; hold_id: number; group_id: number | null })[]>(
      `SELECT a.id, a.table_id, a.hold_id, a.group_id FROM table_allocations a
       JOIN table_holds h ON h.venue_id = a.venue_id AND h.id = a.hold_id
       WHERE h.organization_id = ? AND h.venue_id = ? AND h.reservation_id = ?
         AND h.status = 'ACTIVE' AND a.kind = 'HOLD' AND a.released_at IS NULL
       ORDER BY a.table_id FOR UPDATE`,
      [actor.organizationId, actor.venueId, id],
    )
    if (!allocations.length) throw new AppError(409, 'BOOKING_HAS_NO_ACTIVE_TABLES', 'Booking chưa có bàn nguồn để ghép.')
    const currentIds = allocations.map((row) => Number(row.table_id))
    if (currentIds.some((tableId) => !requested.includes(tableId))) {
      throw new AppError(409, 'MERGE_CANNOT_REMOVE_TABLES', 'Ghép bàn không được loại bỏ bàn đang thuộc booking.')
    }
    const additions = requested.filter((tableId) => !currentIds.includes(tableId))
    if (!additions.length) throw new AppError(409, 'TABLE_ASSIGNMENT_UNCHANGED', 'Nhóm bàn không thay đổi.')
    const capacityOverride = acknowledgeCapacity({
      partySize: Number(reservation.party_size),
      tables: tables.map((table) => ({ code: table.code, capacity: Number(table.capacity) })),
      confirmed: capacityOverrideConfirmed,
    })
    const conflicts = await lockOccupancyConflicts(
      connection, actor, 'HOLD', additions, dateOnly(reservation.business_date),
    )
    if (conflicts.length) throw new AppError(409, 'TABLE_ALREADY_OCCUPIED', 'Một bàn được chọn đang thuộc nhóm khách khác.')
    const groupIds = [...new Set(allocations.map((row) => row.group_id).filter((value): value is number => value !== null))]
    if (groupIds.length > 1) throw new AppError(409, 'GROUP_STATE_INCONSISTENT', 'Booking đang có nhiều group identity.')
    if (groupIds[0]) {
      const [rows] = await connection.execute<(RowDataPacket & { symbol_no: number })[]>(
        'SELECT symbol_no FROM table_groups WHERE venue_id = ? AND id = ? AND dissolved_at IS NULL FOR UPDATE',
        [actor.venueId, groupIds[0]],
      )
      if (!rows[0]) throw new AppError(409, 'GROUP_STATE_INCONSISTENT', 'Group của booking không còn hoạt động.')
      group = { id: Number(groupIds[0]), symbolNo: Number(rows[0].symbol_no) }
      // HF-1412: booking đặt trên CỤM SƠ ĐỒ ghép thêm bàn ngoài cụm thì chuyển sang nhóm tạm mới, như ghép bàn
      // của khách đang ngồi (visit.repository mergeVisitTables).
      const regrouped = await claimGroupForTables(
        connection, actor, group.id, requested, dateOnly(reservation.business_date),
      )
      if (regrouped.changed && regrouped.groupId !== null) {
        group = { id: regrouped.groupId, symbolNo: regrouped.symbolNo! }
        await connection.execute(
          `UPDATE table_allocations SET group_id = ? WHERE venue_id = ? AND id IN (${allocations.map(() => '?').join(',')})`,
          [group.id, actor.venueId, ...allocations.map((row) => Number(row.id))],
        )
      }
    } else {
      group = await createTableGroup(connection, actor, { businessDate: dateOnly(reservation.business_date) })
      await connection.execute(
        `UPDATE table_allocations SET group_id = ? WHERE venue_id = ? AND id IN (${allocations.map(() => '?').join(',')})`,
        [group.id, actor.venueId, ...allocations.map((row) => Number(row.id))],
      )
    }
    for (const tableId of additions) {
      await connection.execute(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, hold_id, group_id, starts_at, business_date,
           session_no, created_by_user_id)
         VALUES (?, ?, ?, 'HOLD', ?, ?, ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, tableId, allocations[0]!.hold_id, group.id,
          reservation.expected_at, dateOnly(reservation.business_date),
          Number(reservation.session_no), actor.userId],
      )
    }
    await connection.execute(
      `UPDATE reservations SET version = version + 1, updated_by_user_id = ?, updated_at = UTC_TIMESTAMP(3)
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ?`,
      [actor.userId, actor.organizationId, actor.venueId, id, expectedVersion],
    )
    const changeSequence = await nextVenueChangeSequence(connection, actor)
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
         action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
        VALUES (?, ?, ?, 'USER', ?, ?, ?, 'RESERVATION_TABLES_MERGED', 'reservation', ?, ?, ?, ?, 'MANUAL', ?)`,
      [actor.organizationId, actor.venueId, changeSequence, actor.userId, actor.membershipId,
        actor.authSessionId ?? null, id, expectedVersion, expectedVersion + 1,
        JSON.stringify([{ type: 'table_group', groupId: group.id, previousTableIds: currentIds, tableIds: requested,
          ...(capacityOverride ? { capacityOverride } : {}) }]),
        actor.authSessionId ? 1 : 0],
    )
    const booking = await getBookingById(actor, id, connection)
    await connection.commit()
    return { booking, group: { ...group, tableIds: requested } }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally { connection.release() }
}

export async function closeBooking(
  actor: AuthenticatedActor,
  id: number,
  expectedVersion: number,
  status: 'CANCELLED' | 'NO_SHOW',
  closeReasonNote?: string,
): Promise<BookingView> {
  assertNoteHasNoPhoneNumber(closeReasonNote)
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const reservation = await lockReservation(connection, actor, id, expectedVersion)
    if (reservation.status !== 'BOOKED')
      throw new AppError(409, 'BOOKING_NOT_CLOSABLE', 'Đặt bàn này không còn ở trạng thái chờ.')
    const [activeAllocationRows] = await connection.execute<(RowDataPacket & { id: number; table_id: number; group_id: number | null })[]>(
      `SELECT a.id, a.table_id, a.group_id FROM table_allocations AS a
       JOIN table_holds AS h ON h.organization_id = a.organization_id AND h.venue_id = a.venue_id AND h.id = a.hold_id
       WHERE h.organization_id = ? AND h.venue_id = ? AND h.reservation_id = ?
         AND h.status = 'ACTIVE' AND a.released_at IS NULL
       ORDER BY a.id FOR UPDATE`,
      [actor.organizationId, actor.venueId, id],
    )
    await releaseActiveHold(connection, actor, id, status === 'NO_SHOW' ? 'NO_SHOW' : 'RESERVATION_CANCELLED')
    const [entries] = await connection.execute<(RowDataPacket & { id: number; status: string; version: number })[]>(
      `SELECT id, status, version FROM waitlist_entries WHERE organization_id = ? AND venue_id = ?
       AND reservation_id = ? AND status NOT IN ('SEATED', 'DECLINED', 'CANCELLED') ORDER BY id FOR UPDATE`,
      [actor.organizationId, actor.venueId, id],
    )
    await connection.execute(
      `UPDATE waitlist_entries SET status = 'CANCELLED', closed_at = UTC_TIMESTAMP(3),
         closed_by_user_id = ?, close_reason_code = 'RESERVATION_CANCELLED',
         claimed_by_user_id = NULL, claimed_at = NULL, claim_expires_at = NULL,
         updated_at = UTC_TIMESTAMP(3), version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND reservation_id = ?
         AND status NOT IN ('SEATED', 'DECLINED', 'CANCELLED')`,
      [actor.userId, actor.organizationId, actor.venueId, id],
    )
    await dissolveUnusedGroups(connection, actor, activeAllocationRows.map((allocation) => allocation.group_id))
    const [updateResult] = await connection.execute<ResultSetHeader>(
      `UPDATE reservations SET status = ?, closed_at = UTC_TIMESTAMP(3), closed_by_user_id = ?,
       close_reason_code = ?, close_reason_note = ?, updated_by_user_id = ?, updated_at = UTC_TIMESTAMP(3),
       version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'BOOKED' AND version = ?`,
      [
        status,
        actor.userId,
        status === 'NO_SHOW' ? 'NO_SHOW_CONFIRMED' : 'CUSTOMER_REQUEST',
        closeReasonNote ?? null,
        actor.userId,
        actor.organizationId,
        actor.venueId,
        id,
        expectedVersion,
      ],
    )
    if (updateResult.affectedRows !== 1)
      throw new AppError(409, 'VERSION_CONFLICT', 'Booking vừa được thay đổi. Vui lòng tải lại.')
    for (const entry of entries) {
      const sequence = await nextVenueChangeSequence(connection, actor)
      await connection.execute(
        `INSERT INTO operation_log
         (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
          auth_session_id, action, entity_type, entity_id, entity_version_before,
          entity_version_after, changes, reason_code, is_undoable)
         VALUES (?, ?, ?, 'USER', ?, ?, ?, 'WAITLIST_CANCELLED', 'waitlist_entry', ?, ?, ?, ?, 'RESERVATION_CANCELLED', 0)`,
        [actor.organizationId, actor.venueId, sequence, actor.userId, actor.membershipId,
          actor.authSessionId ?? null, entry.id, entry.version, entry.version + 1,
          JSON.stringify([{ type: 'waitlist_cancelled', reservationId: id,
            before: { status: entry.status, version: entry.version },
            after: { status: 'CANCELLED', version: entry.version + 1 } }])],
      )
    }
    const changeSequence = await nextVenueChangeSequence(connection, actor)
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
         auth_session_id, action, entity_type, entity_id, entity_version_before,
         entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, ?, 'reservation', ?, ?, ?, ?, ?, 0)`,
      [
        actor.organizationId,
        actor.venueId,
        changeSequence,
        actor.userId,
        actor.membershipId,
        actor.authSessionId ?? null,
        status === 'NO_SHOW' ? 'RESERVATION_NO_SHOW' : 'RESERVATION_CANCELLED',
        id,
        expectedVersion,
        expectedVersion + 1,
        JSON.stringify([
          {
            type: 'released_hold_allocations',
            allocations: activeAllocationRows.map((row) => ({
              id: Number(row.id),
              tableId: Number(row.table_id),
            })),
          },
        ]),
        status === 'NO_SHOW' ? 'NO_SHOW_CONFIRMED' : 'CUSTOMER_REQUEST',
      ],
    )
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  return getBookingById(actor, id)
}

/** Số khách vừa đếm lúc check-in. `guestMix` vắng: giữ tệp nếu số khách như cũ, đổi số thì về chưa phân loại. */
export interface CheckInGuests {
  partySize: number
  guestMix?: GuestMix | null
}

/** Dùng chung cho sửa booking và check-in: tệp sẽ lưu và tên các trường số khách thay đổi. */
function resolveGuestChange(reservation: GuestMixRow & { party_size: number }, guests: CheckInGuests) {
  const partySizeChanged = Number(reservation.party_size) !== guests.partySize
  const stored = guestMixFromRow(reservation)
  // Client cũ sửa số khách mà không gửi tệp: tệp đang lưu không còn khớp tổng nên về chưa phân loại.
  const guestMix = guests.guestMix !== undefined ? guests.guestMix : partySizeChanged ? null : stored
  const changedFields = [
    ...(partySizeChanged ? ['partySize'] : []),
    ...(sameGuestMix(stored, guestMix) ? [] : ['guestMix']),
  ]
  return { guestMix, changedFields }
}

export async function checkInBooking(
  actor: AuthenticatedActor,
  id: number,
  expectedVersion: number,
  now = applicationNow(),
  guests?: CheckInGuests,
): Promise<BookingView> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const reservation = await lockReservation(connection, actor, id, expectedVersion)
    if (reservation.status !== 'BOOKED')
      throw new AppError(409, 'BOOKING_NOT_CHECKIN', 'Chỉ đặt bàn đang chờ mới được check-in.')
    assertCheckInBusinessDate(dateOnly(reservation.business_date), now, await getVenueShift(actor, connection))
    // 19/12/2026: khoá bàn trước chỗ giữ, cùng thứ tự với đặt / ghép / tách bàn. Khoá ngược lại thì đón khách
    // đúng lúc máy kia tách cụm đó làm hai lệnh kẹt nhau.
    const [heldTables] = await connection.execute<(RowDataPacket & { table_id: number })[]>(
      `SELECT a.table_id FROM table_allocations AS a
       JOIN table_holds AS h ON h.venue_id = a.venue_id AND h.id = a.hold_id
       WHERE h.venue_id = ? AND h.reservation_id = ? AND h.status = 'ACTIVE' AND a.released_at IS NULL`,
      [actor.venueId, id],
    )
    await lockTableRows(connection, actor, heldTables.map((row) => Number(row.table_id)))
    const [allocationRows] = await connection.execute<(RowDataPacket & { table_id: number; hold_id: number; group_id: number | null; session_no: number })[]>(
      `SELECT a.table_id, a.hold_id, a.group_id, a.session_no FROM table_allocations AS a
       JOIN table_holds AS h ON h.venue_id = a.venue_id AND h.id = a.hold_id
       WHERE h.venue_id = ? AND h.reservation_id = ? AND h.status = 'ACTIVE' AND a.released_at IS NULL FOR UPDATE`,
      [actor.venueId, id],
    )
    if (!allocationRows.length) throw new AppError(409, 'BOOKING_TABLE_REQUIRED', 'Cần gán bàn trước khi check-in.')
    const firstAllocation = allocationRows[0]
    if (!firstAllocation) throw new AppError(409, 'BOOKING_TABLE_REQUIRED', 'Cần gán bàn trước khi check-in.')
    const tableIds = allocationRows.map((allocation) => allocation.table_id)
    const tablePlaceholders = tableIds.map(() => '?').join(',')
    const [usageConflicts] = await connection.execute<(RowDataPacket & { code: string })[]>(
      `SELECT dt.code
       FROM table_allocations AS a
       JOIN dining_tables AS dt ON dt.venue_id = a.venue_id AND dt.id = a.table_id
       WHERE a.venue_id = ? AND a.kind = 'USAGE' AND a.released_at IS NULL
         AND a.table_id IN (${tablePlaceholders})
       FOR UPDATE`,
      [actor.venueId, ...tableIds],
    )
    if (usageConflicts.length) {
      const codes = usageConflicts.map((row) => row.code.replace(/^BAR0?/, '')).join(', ')
      throw new AppError(409, 'TABLE_ALREADY_OCCUPIED', `Không thể check-in: bàn ${codes} đang được sử dụng.`)
    }
    // Ghi cùng giao dịch với check-in, không qua sửa booking: chỗ giữ từ Bàn chờ có giờ khác giờ hẹn nên
    // `updateBooking` từ chối, và check-in hỏng thì số khách đang lưu phải còn nguyên.
    const partySize = guests?.partySize ?? Number(reservation.party_size)
    const { guestMix, changedFields } = resolveGuestChange(reservation, { ...guests, partySize })
    const [visitResult] = await connection.execute<ResultSetHeader>(
      `INSERT INTO visits
        (organization_id, venue_id, origin, customer_id, contact_name, guest_count, ${guestMixColumns}, started_at,
         business_date, created_by_user_id)
       VALUES (?, ?, 'RESERVATION', ?, ?, ?, ${guestMixPlaceholders}, UTC_TIMESTAMP(3), ?, ?)`,
      [
        actor.organizationId,
        actor.venueId,
        reservation.customer_id,
        reservation.contact_name,
        partySize,
        ...guestMixValues(guestMix),
        dateOnly(reservation.business_date),
        actor.userId,
      ],
    )
    const holdId = firstAllocation.hold_id
    await connection.execute(
      `UPDATE table_allocations SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?,
       release_reason = 'CONVERTED_TO_USAGE' WHERE venue_id = ? AND hold_id = ? AND released_at IS NULL`,
      [actor.userId, actor.venueId, holdId],
    )
    await connection.execute(
      `UPDATE table_holds SET status = 'CONVERTED', converted_at = UTC_TIMESTAMP(3), converted_visit_id = ?
       WHERE venue_id = ? AND id = ?`,
      [visitResult.insertId, actor.venueId, holdId],
    )
    // HF-1412: cụm có thể đã đổi thành viên từ lúc đặt; chỗ ngồi chỉ mang mã cụm khi các bàn vẫn thuộc cụm.
    const usageGroupIds = [...new Set(allocationRows.map((allocation) => allocation.group_id))]
    const usageGroupId = usageGroupIds.length === 1
      ? (await claimGroupForTables(
        connection, actor, usageGroupIds[0] ?? null, allocationRows.map((allocation) => Number(allocation.table_id)),
        dateOnly(reservation.business_date),
      )).groupId
      : null
    for (const allocation of allocationRows) {
      await connection.execute(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, visit_id, group_id, starts_at, business_date,
           session_no, created_by_user_id)
         VALUES (?, ?, ?, 'USAGE', ?, ?, UTC_TIMESTAMP(3), ?, ?, ?)`,
        [
          actor.organizationId,
          actor.venueId,
          allocation.table_id,
          visitResult.insertId,
          usageGroupIds.length === 1 ? usageGroupId : allocation.group_id,
          dateOnly(reservation.business_date),
          // Phiên đi theo chỗ giữ vừa đổi thành lượt sử dụng, không đánh số lại.
          Number(allocation.session_no),
          actor.userId,
        ],
      )
    }
    await connection.execute(
      `UPDATE reservations SET status = 'CHECKED_IN', visit_id = ?, party_size = ?, ${guestMixAssignments},
       checked_in_at = UTC_TIMESTAMP(3), checked_in_by_user_id = ?, updated_by_user_id = ?, version = version + 1
       WHERE id = ?`,
      [visitResult.insertId, partySize, ...guestMixValues(guestMix), actor.userId, actor.userId, id],
    )
    // REC-BUG-002 (15/12/2026): check-in đổi sơ đồ bàn nên phải tăng `change_seq` và ghi nhật ký như
    // walk-in — không thì máy Lễ tân khác không nhận tín hiệu realtime và chỉ thấy khách tới ở lần tải
    // lại 15 giây sau. Trước đây chỉ booking có khách chờ mới tăng (dòng WAITLIST_SEATED bên dưới).
    const checkInSequence = await nextVenueChangeSequence(connection, actor)
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
         auth_session_id, action, entity_type, entity_id, entity_version_before,
         entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'RESERVATION_CHECKED_IN', 'reservation', ?, ?, ?, ?, 'CHECK_IN', 0)`,
      [
        actor.organizationId, actor.venueId, checkInSequence, actor.userId, actor.membershipId,
        actor.authSessionId ?? null, id, reservation.version, reservation.version + 1,
        JSON.stringify([
          {
            type: 'reservation', id, versionBefore: reservation.version, versionAfter: reservation.version + 1,
            ...(changedFields.length ? { changedFields } : {}),
          },
          { type: 'visit', id: visitResult.insertId },
          { type: 'table_allocation', tableIds: allocationRows.map((allocation) => Number(allocation.table_id)) },
        ]),
      ],
    )
    const [entries] = await connection.execute<(RowDataPacket & { id: number; version: number })[]>(
      `SELECT id, version FROM waitlist_entries WHERE organization_id = ? AND venue_id = ?
       AND reservation_id = ? AND status NOT IN ('SEATED', 'DECLINED', 'CANCELLED') FOR UPDATE`,
      [actor.organizationId, actor.venueId, id],
    )
    for (const entry of entries) {
      await connection.execute(
        `UPDATE waitlist_entries SET status = 'SEATED', visit_id = ?, closed_at = UTC_TIMESTAMP(3),
         closed_by_user_id = ?, close_reason_code = 'SEATED_OTHERWISE',
         claimed_by_user_id = NULL, claimed_at = NULL, claim_expires_at = NULL,
         updated_at = UTC_TIMESTAMP(3), version = version + 1 WHERE id = ? AND venue_id = ?`,
        [visitResult.insertId, actor.userId, entry.id, actor.venueId],
      )
      const sequence = await nextVenueChangeSequence(connection, actor)
      await connection.execute(
        `INSERT INTO operation_log
         (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
          auth_session_id, action, entity_type, entity_id, entity_version_before,
          entity_version_after, changes, reason_code, is_undoable)
         VALUES (?, ?, ?, 'USER', ?, ?, ?, 'WAITLIST_SEATED', 'waitlist_entry', ?, ?, ?, ?, 'SEATED_OTHERWISE', 0)`,
        [actor.organizationId, actor.venueId, sequence, actor.userId, actor.membershipId,
          actor.authSessionId ?? null, entry.id, entry.version, entry.version + 1,
          JSON.stringify([{ type: 'waitlist_seated', reservationId: id, visitId: visitResult.insertId }])],
      )
    }
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  return getBookingById(actor, id)
}

/** 14/12/2026: hủy check-in chỉ để sửa check-in nhầm — trong khoảng này và khi khách chưa gọi gì. */
export const CHECKIN_UNDO_WINDOW_MS = 15 * 60_000

/**
 * 14/12/2026 — Lễ tân chạm đúp bàn đang có khách để hủy check-in: booking về `BOOKED` trên đúng các bàn
 * khách đang ngồi, lượt khách đóng `ENTRY_ERROR` (báo cáo và số khách đã bỏ qua lý do này) và không ghi
 * lượt bàn. Khoá theo lượt khách vì sơ đồ chỉ mang id và phiên bản của lượt khách.
 * Hoàn tác là check-in lại (`checkInBooking`), nên nhật ký ghi `is_undoable = 0`.
 */
export async function undoBookingCheckIn(
  actor: AuthenticatedActor,
  visitId: number,
  expectedVisitVersion: number,
  now = applicationNow(),
): Promise<BookingView> {
  const connection = await databasePool.getConnection()
  let reservationId: number
  try {
    await connection.beginTransaction()
    const [visitRows] = await connection.execute<(RowDataPacket & {
      id: number; origin: string; ended_at: Date | null; version: number; paid_marked_at: Date | null
    })[]>(
      `SELECT id, origin, ended_at, version, paid_marked_at FROM visits
       WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, visitId],
    )
    const visit = visitRows[0]
    if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt khách.')
    if (visit.ended_at !== null) throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Lượt khách đã kết thúc trước đó.')
    if (visit.version !== expectedVisitVersion)
      throw new AppError(409, 'VERSION_CONFLICT', 'Lượt khách vừa được thay đổi. Vui lòng tải lại.')
    const [linked] = await connection.execute<(RowDataPacket & { id: number; version: number })[]>(
      `SELECT id, version FROM reservations
       WHERE organization_id = ? AND venue_id = ? AND visit_id = ? AND status = 'CHECKED_IN'`,
      [actor.organizationId, actor.venueId, visitId],
    )
    if (visit.origin !== 'RESERVATION' || !linked[0])
      throw new AppError(409, 'CHECKIN_UNDO_NOT_BOOKING', 'Lượt khách này không đến từ đặt bàn.')
    reservationId = Number(linked[0].id)
    const reservation = await lockReservation(connection, actor, reservationId, linked[0].version)

    const [usageRows] = await connection.execute<(RowDataPacket & {
      id: number; table_id: number; group_id: number | null; session_no: number
    })[]>(
      `SELECT id, table_id, group_id, session_no FROM table_allocations
       WHERE organization_id = ? AND venue_id = ? AND visit_id = ? AND kind = 'USAGE' AND released_at IS NULL
       ORDER BY table_id FOR UPDATE`,
      [actor.organizationId, actor.venueId, visitId],
    )
    if (!usageRows.length)
      throw new AppError(409, 'VISIT_HAS_NO_ACTIVE_TABLES', 'Lượt khách không còn bàn đang sử dụng.')

    const count = async (table: 'sales_orders' | 'pending_orders' | 'bills') => {
      const [result] = await connection.execute<(RowDataPacket & { total: number })[]>(
        `SELECT COUNT(*) AS total FROM ${table} WHERE organization_id = ? AND venue_id = ? AND visit_id = ?`,
        [actor.organizationId, actor.venueId, visitId],
      )
      return Number(result[0]?.total ?? 0)
    }
    if (await count('sales_orders') || await count('pending_orders'))
      throw new AppError(409, 'CHECKIN_UNDO_HAS_ORDERS', 'Khách đã gọi món, không hủy check-in được.')
    if (visit.paid_marked_at !== null || await count('bills'))
      throw new AppError(409, 'CHECKIN_UNDO_HAS_BILL', 'Bàn đã có hoá đơn, không hủy check-in được.')

    const [checkedRows] = await connection.execute<(RowDataPacket & { checked_in_at: Date | null })[]>(
      'SELECT checked_in_at FROM reservations WHERE id = ?',
      [reservationId],
    )
    const checkedInAt = checkedRows[0]?.checked_in_at
    if (!checkedInAt || now.getTime() - new Date(checkedInAt).getTime() > CHECKIN_UNDO_WINDOW_MS)
      throw new AppError(409, 'CHECKIN_UNDO_EXPIRED', 'Đã check-in quá 15 phút, không hủy được.')
    assertCheckInBusinessDate(dateOnly(reservation.business_date), now, await getVenueShift(actor, connection))

    const [holdRows] = await connection.execute<(RowDataPacket & { id: number; version: number })[]>(
      `SELECT id, version FROM table_holds
       WHERE organization_id = ? AND venue_id = ? AND reservation_id = ? AND status = 'CONVERTED' AND converted_visit_id = ?
       FOR UPDATE`,
      [actor.organizationId, actor.venueId, reservationId, visitId],
    )
    const hold = holdRows[0]
    if (!hold) throw new AppError(409, 'CHECKIN_UNDO_NO_HOLD', 'Không tìm thấy chỗ giữ cũ của đặt bàn.')
    const [oldAllocations] = await connection.execute<(RowDataPacket & {
      starts_at: Date; planned_until: Date | null; business_date: Date | string
    })[]>(
      `SELECT starts_at, planned_until, business_date FROM table_allocations
       WHERE venue_id = ? AND hold_id = ? AND release_reason = 'CONVERTED_TO_USAGE' ORDER BY id LIMIT 1`,
      [actor.venueId, hold.id],
    )
    const previous = oldAllocations[0]
    if (!previous) throw new AppError(409, 'CHECKIN_UNDO_NO_HOLD', 'Không tìm thấy chỗ giữ cũ của đặt bàn.')

    await connection.execute(
      `UPDATE visits SET ended_at = UTC_TIMESTAMP(3), ended_by_user_id = ?, end_reason = 'ENTRY_ERROR',
         ordering_since = NULL, ordering_by_user_id = NULL, updated_at = UTC_TIMESTAMP(3), version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND id = ?`,
      [actor.userId, actor.organizationId, actor.venueId, visitId],
    )
    const usageIds = usageRows.map((usage) => usage.id)
    await connection.execute(
      `UPDATE table_allocations SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason = 'ENTRY_ERROR'
       WHERE venue_id = ? AND id IN (${usageIds.map(() => '?').join(',')}) AND released_at IS NULL`,
      [actor.userId, actor.venueId, ...usageIds],
    )
    await connection.execute(
      `UPDATE table_holds SET status = 'ACTIVE', converted_at = NULL, converted_visit_id = NULL,
         updated_at = UTC_TIMESTAMP(3), version = version + 1
       WHERE venue_id = ? AND id = ?`,
      [actor.venueId, hold.id],
    )
    // Một số phiên cho cả chỗ giữ, lấy từ booking: USAGE sau đổi/ghép bàn có thể đã lấy phiên khác, không phải
    // phiên của booking. Trùng phiên với chỗ giữ khác trên các bàn này thì lấy số còn trống (như đổi chỗ).
    const restoreTableIds = usageRows.map((usage) => Number(usage.table_id))
    const conflicts = await lockOccupancyConflicts(
      connection, actor, 'HOLD', restoreTableIds, dateOnly(previous.business_date), [], now,
    )
    const taken = new Set(conflicts.map((conflict) => Number(conflict.session_no)))
    const current = toSessionNo(reservation.session_no)
    const sessionNo = taken.has(current) ? firstFreeSession(taken) : current
    if (sessionNo === null)
      throw new AppError(409, 'TABLE_ALREADY_OCCUPIED', ALL_SESSIONS_TAKEN_MESSAGE)
    // REC-BUG-004: khách đã đổi sang bàn khác rồi mới hủy check-in thì chỗ giữ trở lại ở bàn MỚI — bàn
    // đó có thể đã có phiên khác hẹn đúng giờ này. Hai phiên cùng giờ trên một bàn bị cấm (chốt 05/12/2026).
    await assertSessionTimesDiffer(
      connection, actor, restoreTableIds, dateOnly(previous.business_date),
      new Date(reservation.expected_at), reservationId,
    )
    if (sessionNo !== current) {
      await connection.execute(
        'UPDATE reservations SET session_no = ? WHERE organization_id = ? AND venue_id = ? AND id = ?',
        [sessionNo, actor.organizationId, actor.venueId, reservationId],
      )
    }
    // HF-1412: như check-in — chỗ giữ chỉ mang mã cụm khi mọi bàn vẫn thuộc cụm.
    const holdGroupIds = [...new Set(usageRows.map((usage) => usage.group_id ?? null))]
    const holdGroupId = holdGroupIds.length === 1
      ? (await claimGroupForTables(
        connection, actor, holdGroupIds[0] ?? null, restoreTableIds, dateOnly(previous.business_date),
      )).groupId
      : null
    for (const usage of usageRows) {
      await connection.execute(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, hold_id, group_id, starts_at, planned_until, business_date,
           session_no, created_by_user_id)
         VALUES (?, ?, ?, 'HOLD', ?, ?, ?, ?, ?, ?, ?)`,
        [
          actor.organizationId, actor.venueId, usage.table_id, hold.id,
          holdGroupIds.length === 1 ? holdGroupId : usage.group_id ?? null,
          previous.starts_at, previous.planned_until, dateOnly(previous.business_date),
          sessionNo, actor.userId,
        ],
      )
    }
    await connection.execute(
      `UPDATE reservations SET status = 'BOOKED', visit_id = NULL, checked_in_at = NULL, checked_in_by_user_id = NULL,
         updated_by_user_id = ?, version = version + 1 WHERE id = ?`,
      [actor.userId, reservationId],
    )
    const sequence = await nextVenueChangeSequence(connection, actor)
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
         auth_session_id, action, entity_type, entity_id, entity_version_before,
         entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'RESERVATION_CHECKIN_REVERTED', 'reservation', ?, ?, ?, ?, 'ENTRY_ERROR', 0)`,
      [
        actor.organizationId, actor.venueId, sequence, actor.userId, actor.membershipId, actor.authSessionId ?? null,
        reservationId, reservation.version, reservation.version + 1,
        JSON.stringify([
          { type: 'reservation', id: reservationId, versionBefore: reservation.version, versionAfter: reservation.version + 1 },
          { type: 'visit', id: visitId, versionBefore: visit.version, versionAfter: visit.version + 1 },
          { type: 'table_hold', id: hold.id },
          { type: 'table_allocation', releasedIds: usageIds },
        ]),
      ],
    )
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  return getBookingById(actor, reservationId)
}

interface LateConfirmReservationRow extends RowDataPacket {
  id: number
  status: BookingStatus
  version: number
  expected_at: Date | string
  business_date: Date | string
  visit_id: number | null
  late_confirmed_at: Date | string | null
  late_confirmed_by_user_id: number | null
  no_show_warning_minutes: number
}

export interface LateConfirmationResult {
  bookingId: number
  lateConfirmed: true
  lateConfirmedAt: string
  version: number
  changeSeq: string
}

interface LateConfirmationOptions {
  allowCurrentVersionReplay?: boolean
}

async function confirmBookingLateInTransaction(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  id: number,
  expectedVersion: number,
  now: Date,
  options: LateConfirmationOptions = {},
): Promise<LateConfirmationResult> {
  const [rows] = await connection.execute<LateConfirmReservationRow[]>(
    `SELECT r.id, r.status, r.version, r.expected_at, r.business_date, r.visit_id,
       r.late_confirmed_at, r.late_confirmed_by_user_id, v.no_show_warning_minutes
     FROM reservations AS r
     JOIN venues AS v ON v.organization_id = r.organization_id AND v.id = r.venue_id
     WHERE r.organization_id = ? AND r.venue_id = ? AND r.id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, id],
  )
  const reservation = rows[0]
  if (!reservation) throw new AppError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đặt bàn.')
  if (reservation.status !== 'BOOKED' || reservation.visit_id !== null) {
    throw new AppError(409, 'BOOKING_NOT_LATE_CONFIRMABLE', 'Booking không còn ở trạng thái chờ khách.')
  }

  let activeBusinessDate: string
  try {
    activeBusinessDate = currentBusinessDate(now, await getVenueShift(actor))
  } catch {
    throw new AppError(409, 'LATE_CONFIRM_OUTSIDE_BUSINESS_HOURS', 'Không có ca đang hoạt động để xác nhận tới muộn.')
  }
  if (dateOnly(reservation.business_date) !== activeBusinessDate) {
    throw new AppError(409, 'BOOKING_BUSINESS_DATE_NOT_CURRENT', 'Chỉ xác nhận booking thuộc ngày nghiệp vụ hiện tại.')
  }

  const [claims] = await connection.execute<(RowDataPacket & { hold_id: number })[]>(
    `SELECT h.id AS hold_id
     FROM table_holds AS h
     JOIN table_allocations AS a ON a.organization_id = h.organization_id AND a.venue_id = h.venue_id
       AND a.hold_id = h.id AND a.kind = 'HOLD' AND a.released_at IS NULL
       AND a.business_date = ?
     WHERE h.organization_id = ? AND h.venue_id = ? AND h.reservation_id = ?
       AND h.status = 'ACTIVE'
     LIMIT 1 FOR UPDATE`,
    [activeBusinessDate, actor.organizationId, actor.venueId, id],
  )
  if (!claims[0]) {
    throw new AppError(409, 'BOOKING_ACTIVE_CLAIM_REQUIRED', 'Booking không còn giữ bàn hợp lệ.')
  }

  if (reservation.late_confirmed_at !== null) {
    const [auditRows] = await connection.execute<(RowDataPacket & {
      id: number
      change_seq: string
      entity_version_before: number
      entity_version_after: number
    })[]>(
      `SELECT id, change_seq, entity_version_before, entity_version_after FROM operation_log
       WHERE organization_id = ? AND venue_id = ? AND action = 'RESERVATION_LATE_CONFIRMED'
         AND entity_type = 'reservation' AND entity_id = ?
         AND entity_version_after = ?
       ORDER BY id DESC LIMIT 1`,
      [actor.organizationId, actor.venueId, id, reservation.version],
    )
    const audit = auditRows[0]
    const versionMatches = options.allowCurrentVersionReplay
      ? expectedVersion === reservation.version
      : Number(audit?.entity_version_before) === expectedVersion
    if (!audit || !versionMatches) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Đặt bàn vừa được thay đổi. Vui lòng tải lại.')
    }
    return {
      bookingId: id,
      lateConfirmed: true,
      lateConfirmedAt: isoDateTime(reservation.late_confirmed_at),
      version: reservation.version,
      changeSeq: String(audit.change_seq),
    }
  }

  if (reservation.version !== expectedVersion) {
    throw new AppError(409, 'VERSION_CONFLICT', 'Đặt bàn vừa được thay đổi. Vui lòng tải lại.')
  }
  const expectedAt = reservation.expected_at instanceof Date
    ? reservation.expected_at
    : new Date(`${reservation.expected_at}Z`)
  const elapsedMs = now.getTime() - expectedAt.getTime()
  if (Number.isNaN(expectedAt.getTime()) || elapsedMs < 0) {
    throw new AppError(409, 'BOOKING_NOT_LATE', 'Chỉ xác nhận tới muộn sau giờ hẹn.')
  }
  if (elapsedMs >= Number(reservation.no_show_warning_minutes) * 60_000) {
    throw new AppError(
      409,
      'LATE_CONFIRM_NO_SHOW_THRESHOLD_REACHED',
      'Không thể xác nhận tới muộn khi booking đã đạt ngưỡng Không tới.',
    )
  }

  const confirmedAt = now.toISOString().slice(0, 23).replace('T', ' ')
  const [update] = await connection.execute<ResultSetHeader>(
    `UPDATE reservations
     SET late_confirmed_at = ?, late_confirmed_by_user_id = ?, updated_by_user_id = ?,
       updated_at = ?, version = version + 1
     WHERE organization_id = ? AND venue_id = ? AND id = ? AND status = 'BOOKED'
       AND visit_id IS NULL AND version = ? AND late_confirmed_at IS NULL`,
    [confirmedAt, actor.userId, actor.userId, confirmedAt, actor.organizationId, actor.venueId, id, expectedVersion],
  )
  if (update.affectedRows !== 1) {
    throw new AppError(409, 'VERSION_CONFLICT', 'Đặt bàn vừa được thay đổi. Vui lòng tải lại.')
  }
  const sequence = await nextVenueChangeSequence(connection, actor)
  await connection.execute(
    `INSERT INTO operation_log
     (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
      auth_session_id, action, entity_type, entity_id, entity_version_before,
      entity_version_after, changes, reason_code, is_undoable)
     VALUES (?, ?, ?, 'USER', ?, ?, ?, 'RESERVATION_LATE_CONFIRMED', 'reservation', ?, ?, ?, ?,
      'CUSTOMER_CONFIRMED_LATE', 0)`,
    [actor.organizationId, actor.venueId, sequence, actor.userId, actor.membershipId,
      actor.authSessionId ?? null, id, expectedVersion, expectedVersion + 1,
      JSON.stringify([{ type: 'late_confirmed', confirmedAt: now.toISOString() }])],
  )
  return {
    bookingId: id,
    lateConfirmed: true,
    lateConfirmedAt: now.toISOString(),
    version: expectedVersion + 1,
    changeSeq: sequence,
  }
}

/**
 * Records a customer's late-arrival confirmation without releasing their hold.
 * The reservation row and active claim are locked so the mutation, audit row and
 * venue sequence are one atomic change. An exact replay of the successful input
 * version is returned without creating another change.
 */
export async function confirmBookingLate(
  actor: AuthenticatedActor,
  id: number,
  expectedVersion: number,
  now = applicationNow(),
): Promise<LateConfirmationResult> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const result = await confirmBookingLateInTransaction(connection, actor, id, expectedVersion, now)
    await connection.commit()
    return result
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

export interface CreateWalkInInput {
  guestName?: string
  phoneNumber?: string
  /** Khách cũ Lễ tân chạm chọn. */
  customerId?: number | null
  partySize: number
  /** Số khách theo tệp, tổng bằng `partySize`; vắng mặt là chưa phân loại. */
  guestMix?: GuestMix | null
  businessDate: string
  tableIds: number[]
  /** §3.1: the receptionist's explicit go-ahead to seat more guests than capacity. */
  capacityOverrideConfirmed?: boolean
}

export async function createWalkIn(
  actor: AuthenticatedActor,
  input: CreateWalkInInput,
  transaction?: PoolConnection,
): Promise<{ visitId: number }> {
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()
    const { tableIds: uniqueTableIds, layoutGroupId } = await resolveLayoutExpansion(
      connection, actor, input.tableIds, input.businessDate, { skipPartlyOccupied: true },
    )
    if (!uniqueTableIds.length) throw new AppError(400, 'TABLE_REQUIRED', 'Cần chọn ít nhất một bàn cho khách walk-in.')
    const tables = await lockAndValidateAssignableTables(connection, actor, uniqueTableIds)
    const capacityOverride = acknowledgeCapacity({
      partySize: input.partySize,
      tables: tables.map((table) => ({ code: table.code, capacity: Number(table.capacity) })),
      confirmed: input.capacityOverrideConfirmed,
    })
    const conflicts = await lockOccupancyConflicts(connection, actor, 'USAGE', uniqueTableIds, input.businessDate)
    // Chốt 05/12/2026: walk-in tự nhận phiên còn trống, chỉ báo bận khi hết cả 5 phiên (14/12/2026).
    const walkInSession = pickFreeWalkInSession(conflicts)
    if (walkInSession === null) {
      throw new AppError(
        409,
        'TABLE_ALREADY_OCCUPIED',
        conflicts.some((conflict) => conflict.kind === 'USAGE')
          ? 'Một hoặc nhiều bàn đang có khách sử dụng.'
          : ALL_SESSIONS_TAKEN_MESSAGE,
      )
    }

    // Yêu cầu 27/12: walk-in chỉ có tên thì chưa gắn khách, tên nằm ở contact_name.
    const customerId = await resolveCustomerIdentity(connection, actor, {
      customerId: input.customerId,
      name: input.guestName,
      phone: input.phoneNumber ? protectPhoneNumber(input.phoneNumber, phoneKeyRing()) : null,
    })

    const group = layoutGroupId !== null
      ? { id: layoutGroupId }
      : uniqueTableIds.length > 1
        ? await createTableGroup(connection, actor, { businessDate: input.businessDate })
        : null
    const [visitResult] = await connection.execute<ResultSetHeader>(
      `INSERT INTO visits
        (organization_id, venue_id, origin, customer_id, contact_name, guest_count, ${guestMixColumns},
         started_at, business_date, created_by_user_id)
       VALUES (?, ?, 'WALK_IN', ?, ?, ?, ${guestMixPlaceholders}, UTC_TIMESTAMP(3), ?, ?)`,
      // Tên mặc định "Khách Walk-in" không đè tên trên hồ sơ của SĐT.
      [actor.organizationId, actor.venueId, customerId, enteredGuestName(input.guestName) ?? (customerId === null ? DEFAULT_WALK_IN_NAME : null),
        input.partySize, ...guestMixValues(input.guestMix), input.businessDate, actor.userId],
    )
    const allocationIds: number[] = []
    for (const tableId of uniqueTableIds) {
      const [allocation] = await connection.execute<ResultSetHeader>(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, session_no, visit_id, group_id,
           starts_at, business_date, created_by_user_id)
         VALUES (?, ?, ?, 'USAGE', ?, ?, ?, UTC_TIMESTAMP(3), ?, ?)`,
        [actor.organizationId, actor.venueId, tableId, walkInSession, visitResult.insertId, group?.id ?? null,
          input.businessDate, actor.userId],
      )
      allocationIds.push(allocation.insertId)
    }
    const changeSequence = await nextVenueChangeSequence(connection, actor)
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
         auth_session_id, action, entity_type, entity_id, entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'WALK_IN_CREATED', 'visit', ?, 1, ?, 'DIRECT_WALK_IN', 0)`,
      [actor.organizationId, actor.venueId, changeSequence, actor.userId, actor.membershipId,
        actor.authSessionId ?? null, visitResult.insertId,
        JSON.stringify([{ type: 'walk_in_created', groupId: group?.id ?? null, allocationIds,
          ...(capacityOverride ? { capacityOverride } : {}),
          tableIds: uniqueTableIds, partySize: input.partySize }])],
    )
    if (ownsTransaction) await connection.commit()
    return { visitId: visitResult.insertId }
  } catch (error) {
    if (ownsTransaction) await connection.rollback()
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}
