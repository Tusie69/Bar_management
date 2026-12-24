import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { socialVisitSql } from '../tables/social-table.js'
import { AppError } from '../../errors/app-error.js'
import {
  guestMixColumns, guestMixSelect, guestMixSumSelect, guestMixTotalsFromRow,
  type GuestMixTotals, type GuestMixTotalsRow,
} from '../visits/guest-mix.js'
import { applicationNow } from '../../time/application-clock.js'
import { businessDateAt } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { AUTO_COUNT_KEYS, getAutoCounts, type AutoCountKey, type AutoCounts } from '../venues/auto-counts.js'

/**
 * Số khách đã tới. Lễ tân gõ tay Trước/Sau 21:30; yêu cầu 12/12/2026: `arrivedTotal` luôn là tổng
 * hai số đó (tự cộng), không còn gõ tay. Cột `arrived_total` vẫn ghi tổng để báo cáo cũ đọc đúng.
 */
export interface ManualGuestCountValues {
  arrivedBefore: number
  arrivedAfter: number
  arrivedTotal: number
}

/** Hai số Lễ tân gõ tay. */
export type EnteredGuestCountValues = Pick<ManualGuestCountValues, 'arrivedBefore' | 'arrivedAfter'>

/**
 * Yêu cầu 10/12/2026 (Đức): bốn ô khách đặt do hệ thống tự đếm — xem `getBookingCounts`. 21/12/2026: tắt tự đếm
 * số nào thì số đó là số Lễ tân điền (cột `manual_*`). Bốn cột cũ của bảng không còn đọc/ghi.
 */
export interface BookingCountValues {
  bookedTables: number
  bookedGuests: number
  returningGuests: number
  newGuests: number
}

export interface GuestCountValues extends ManualGuestCountValues, BookingCountValues {}

/**
 * Yêu cầu 21/12/2026 — Bàn out / Bàn hủy trong cửa sổ Đếm khách. `auto` theo công tắc trong Cài đặt: bật thì hai số
 * do hệ thống đếm (`getShiftTotals`), tắt thì là số Lễ tân tự điền (chưa điền là 0). Xuất text dùng đúng hai số này.
 */
export interface OutCancelledCounts {
  /** Cả hai số đều tự đếm. Từng số thì xem `GuestCountRecord.auto`. */
  auto: boolean
  outTables: number
  cancelledTables: number
}

/** Số Lễ tân điền cho những ô đang tắt tự đếm. */
export type ManualCounts = Record<AutoCountKey, number>

export interface GuestCountRecord extends GuestCountValues {
  floorTables?: { current: number; total: number }
  exits: OutCancelledCounts
  /** Ba số bàn đang chạy, đã thay bằng số Lễ tân điền ở ô nào tắt tự đếm. */
  live: LiveTableCounts
  /** 21/12/2026: số nào hệ thống tự đếm, số nào Lễ tân điền. */
  auto: AutoCounts
  businessDate: string
  version: number
  updatedAt: string | null
}

export interface GuestCountUpdate extends EnteredGuestCountValues {
  businessDate: string
  expectedVersion: number
  /** Số gõ tay. Số vắng mặt = giữ số đang lưu; số đang tự đếm thì bỏ qua. */
  manual?: Partial<ManualCounts>
}

interface GuestCountRow extends RowDataPacket {
  id: number
  business_date: Date | string
  arrived_before: number
  arrived_after: number
  arrived_total: number
  manual_booked_tables: number
  manual_booked_guests: number
  manual_returning_guests: number
  manual_new_guests: number
  manual_walk_in_tables: number
  manual_reserved_tables: number
  manual_in_use_tables: number
  manual_out_tables: number
  manual_cancelled_tables: number
  updated_at: Date | string
  version: number
}

const EMPTY_VALUES: ManualGuestCountValues = {
  arrivedBefore: 0,
  arrivedAfter: 0,
  arrivedTotal: 0,
}

interface QueryExecutor {
  execute: typeof databasePool.execute
}

const MANUAL_COLUMNS = {
  bookedTables: 'manual_booked_tables',
  bookedGuests: 'manual_booked_guests',
  returningGuests: 'manual_returning_guests',
  newGuests: 'manual_new_guests',
  walkInTables: 'manual_walk_in_tables',
  reservedTables: 'manual_reserved_tables',
  inUseTables: 'manual_in_use_tables',
  outTables: 'manual_out_tables',
  cancelledTables: 'manual_cancelled_tables',
} as const satisfies Record<AutoCountKey, keyof GuestCountRow>

const manualColumnList = AUTO_COUNT_KEYS.map((key) => MANUAL_COLUMNS[key])

const COLUMNS = `id, business_date, arrived_before, arrived_after, arrived_total,
  ${manualColumnList.join(', ')}, updated_at, version`

function manualCounts(row: GuestCountRow | undefined): ManualCounts {
  return Object.fromEntries(
    AUTO_COUNT_KEYS.map((key) => [key, Number(row?.[MANUAL_COLUMNS[key]] ?? 0)]),
  ) as ManualCounts
}

function dateOnly(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10)
  return value.toISOString().slice(0, 10)
}

function isoDateTime(value: Date | string): string {
  return (typeof value === 'string' ? new Date(`${value.replace(' ', 'T')}Z`) : value).toISOString()
}

function manualValues(row: GuestCountRow): ManualGuestCountValues {
  const arrivedBefore = Number(row.arrived_before)
  const arrivedAfter = Number(row.arrived_after)
  // Dòng lưu trước 12/12/2026 có thể có tổng gõ tay lệch; tổng luôn đọc lại từ hai số.
  return { arrivedBefore, arrivedAfter, arrivedTotal: arrivedBefore + arrivedAfter }
}

// BLANK: đếm từng ô kể cả ba bàn đứng và các bàn ghép. Nhiều phiên
// trên cùng một bàn chỉ chiếm một vị trí trên sàn.
async function blankFloorTables(
  actor: Pick<AuthenticatedActor, 'organizationId' | 'venueId'>,
  date: string,
  executor: QueryExecutor,
) {
  const today = businessDateAt(applicationNow(), await getVenueShift(actor, executor))
  const [rows] = await executor.execute<(RowDataPacket & { occupied: number; total: number })[]>(
    `SELECT COUNT(DISTINCT CASE WHEN r.id IS NOT NULL OR v.id IS NOT NULL THEN dt.id END) AS occupied,
            COUNT(DISTINCT dt.id) AS total
     FROM dining_tables dt
     LEFT JOIN table_allocations a ON a.organization_id = dt.organization_id AND a.venue_id = dt.venue_id
       AND a.table_id = dt.id AND a.released_at IS NULL
       AND ((a.kind = 'HOLD' AND a.business_date = ?)
         OR (a.kind = 'USAGE' AND a.business_date <= ? AND (? <= ? OR a.business_date = ?)))
     LEFT JOIN table_holds h ON h.organization_id = a.organization_id AND h.venue_id = a.venue_id
       AND h.id = a.hold_id AND h.status = 'ACTIVE'
     LEFT JOIN reservations r ON r.organization_id = h.organization_id AND r.venue_id = h.venue_id
       AND r.id = h.reservation_id AND r.status = 'BOOKED'
     LEFT JOIN visits v ON v.organization_id = a.organization_id AND v.venue_id = a.venue_id
       AND v.id = a.visit_id AND v.ended_at IS NULL
     WHERE dt.organization_id = ? AND dt.venue_id = ? AND dt.status <> 'RETIRED' AND dt.is_spare = 0`,
    [date, date, date, today, date, actor.organizationId, actor.venueId],
  )
  return { current: Number(rows[0]?.occupied ?? 0), total: Number(rows[0]?.total ?? 0) }
}

/** Ghép số hệ thống đếm với số Lễ tân điền theo công tắc từng số. */
async function readRecord(
  actor: Pick<AuthenticatedActor, 'organizationId' | 'venueId'>,
  businessDate: string,
  row: GuestCountRow | undefined,
  executor: QueryExecutor,
): Promise<GuestCountRecord> {
  const auto = await getAutoCounts(actor, executor)
  const booking = await getBookingCounts(actor, businessDate, executor)
  const live = await getLiveTableCounts(actor, businessDate, executor)
  const totals = auto.outTables || auto.cancelledTables
    ? await getShiftTotals(actor, businessDate, executor)
    : { outTables: 0, cancelledTables: 0 }
  const manual = manualCounts(row)
  const pick = (key: AutoCountKey, counted: number): number => (auto[key] ? counted : manual[key])
  return {
    businessDate: row ? dateOnly(row.business_date) : businessDate,
    ...(actor.venueId === 12 ? { floorTables: await blankFloorTables(actor, businessDate, executor) } : {}),
    ...(row ? manualValues(row) : EMPTY_VALUES),
    bookedTables: pick('bookedTables', booking.bookedTables),
    bookedGuests: pick('bookedGuests', booking.bookedGuests),
    returningGuests: pick('returningGuests', booking.returningGuests),
    newGuests: pick('newGuests', booking.newGuests),
    live: {
      walkInTables: pick('walkInTables', live.walkInTables),
      bookedTables: pick('reservedTables', live.bookedTables),
      inUseTables: pick('inUseTables', live.inUseTables),
    },
    exits: {
      auto: auto.outTables && auto.cancelledTables,
      outTables: pick('outTables', totals.outTables),
      cancelledTables: pick('cancelledTables', totals.cancelledTables),
    },
    auto,
    version: Number(row?.version ?? 0),
    updatedAt: row ? isoDateTime(row.updated_at) : null,
  }
}

export async function getReceptionGuestCount(
  actor: Pick<AuthenticatedActor, 'organizationId' | 'venueId'>,
  businessDate: string,
  executor: QueryExecutor = databasePool,
): Promise<GuestCountRecord> {
  const [rows] = await executor.execute<GuestCountRow[]>(
    `SELECT ${COLUMNS}
     FROM reception_guest_counts
     WHERE organization_id = ? AND venue_id = ? AND business_date = ?`,
    [actor.organizationId, actor.venueId, businessDate],
  )
  return readRecord(actor, businessDate, rows[0], executor)
}

export async function updateReceptionGuestCount(
  actor: AuthenticatedActor,
  input: GuestCountUpdate,
): Promise<{ guestCount: GuestCountRecord; changeSeq: string }> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const [venueRows] = await connection.execute<(RowDataPacket & { change_seq: string })[]>(
      `SELECT change_seq FROM venues
       WHERE organization_id = ? AND id = ? AND status = 'ACTIVE' FOR UPDATE`,
      [actor.organizationId, actor.venueId],
    )
    const venue = venueRows[0]
    if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')

    const [rows] = await connection.execute<GuestCountRow[]>(
      `SELECT ${COLUMNS}
       FROM reception_guest_counts
       WHERE organization_id = ? AND venue_id = ? AND business_date = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, input.businessDate],
    )
    const current = rows[0]
    const currentVersion = Number(current?.version ?? 0)
    if (input.expectedVersion !== currentVersion) {
      throw new AppError(
        409,
        'GUEST_COUNT_VERSION_CONFLICT',
        'Bộ đếm khách vừa được cập nhật trên máy khác. Vui lòng tải dữ liệu mới.',
        { currentVersion },
      )
    }

    let entityId: number
    const nextVersion = currentVersion + 1
    const arrivedTotal = input.arrivedBefore + input.arrivedAfter
    // 21/12/2026: chỉ nhận số gõ tay của những ô đang tắt tự đếm.
    const auto = await getAutoCounts(actor, connection)
    const manualKeys = AUTO_COUNT_KEYS.filter((key) => !auto[key])
    const storedManual = manualCounts(current)
    const nextManual: ManualCounts = { ...storedManual }
    for (const key of manualKeys) nextManual[key] = input.manual?.[key] ?? storedManual[key]
    const manualParams = AUTO_COUNT_KEYS.map((key) => nextManual[key])
    const manualOnly = (counts: ManualCounts) => Object.fromEntries(manualKeys.map((key) => [key, counts[key]]))
    if (current) {
      const [updated] = await connection.execute<ResultSetHeader>(
        `UPDATE reception_guest_counts
         SET arrived_before = ?, arrived_after = ?, arrived_total = ?,
           ${manualColumnList.map((column) => `${column} = ?`).join(', ')}, updated_by_user_id = ?,
           updated_at = UTC_TIMESTAMP(3), version = version + 1
         WHERE organization_id = ? AND venue_id = ? AND business_date = ? AND version = ?`,
        [
          input.arrivedBefore,
          input.arrivedAfter,
          arrivedTotal,
          ...manualParams,
          actor.userId,
          actor.organizationId,
          actor.venueId,
          input.businessDate,
          currentVersion,
        ],
      )
      if (updated.affectedRows !== 1) {
        throw new AppError(409, 'GUEST_COUNT_VERSION_CONFLICT', 'Bộ đếm khách vừa được cập nhật trên máy khác.')
      }
      entityId = Number(current.id)
    } else {
      const [inserted] = await connection.execute<ResultSetHeader>(
        `INSERT INTO reception_guest_counts
          (organization_id, venue_id, business_date, arrived_before, arrived_after,
           arrived_total, ${manualColumnList.join(', ')}, created_by_user_id, updated_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ${manualColumnList.map(() => '?').join(', ')}, ?, ?)`,
        [
          actor.organizationId,
          actor.venueId,
          input.businessDate,
          input.arrivedBefore,
          input.arrivedAfter,
          arrivedTotal,
          ...manualParams,
          actor.userId,
          actor.userId,
        ],
      )
      entityId = inserted.insertId
    }

    const changeSeq = (BigInt(venue.change_seq) + 1n).toString()
    await connection.execute<ResultSetHeader>(
      `UPDATE venues SET change_seq = ?, updated_at = UTC_TIMESTAMP(3), version = version + 1
       WHERE organization_id = ? AND id = ?`,
      [changeSeq, actor.organizationId, actor.venueId],
    )
    await connection.execute(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
         auth_session_id, action, entity_type, entity_id, entity_version_before,
         entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'RECEPTION_GUEST_COUNT_UPDATED',
         'guest_count', ?, ?, ?, ?, 'MANUAL', 0)`,
      [
        actor.organizationId,
        actor.venueId,
        changeSeq,
        actor.userId,
        actor.membershipId,
        actor.authSessionId ?? null,
        entityId,
        currentVersion || null,
        nextVersion,
        JSON.stringify([
          {
            type: 'guest_count_values',
            before: {
              ...(current ? manualValues(current) : EMPTY_VALUES),
              ...manualOnly(storedManual),
            },
            after: {
              arrivedBefore: input.arrivedBefore,
              arrivedAfter: input.arrivedAfter,
              arrivedTotal,
              ...manualOnly(nextManual),
            },
          },
        ]),
      ],
    )

    const [savedRows] = await connection.execute<GuestCountRow[]>(
      `SELECT ${COLUMNS} FROM reception_guest_counts WHERE id = ?`,
      [entityId],
    )
    const saved = savedRows[0]
    if (!saved) throw new AppError(500, 'GUEST_COUNT_SAVE_FAILED', 'Không đọc lại được bộ đếm vừa lưu.')
    const guestCount = await readRecord(actor, input.businessDate, saved, connection)
    await connection.commit()
    return { guestCount, changeSeq }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/**
 * Feedback 08/12/2026 (a Hưng): ba số hệ thống TỰ ĐẾM, hiện trong cửa sổ "Đếm khách" (chỉ đọc)
 * và in thành dòng riêng khi Xuất text. Mọi số đếm theo TỐP khách: một tốp ngồi cụm nhiều bàn
 * vẫn là một bàn.
 *
 * - `walkInTables`: lượt Walk-in Lễ tân đã mở trong ngày nghiệp vụ (mở thẳng hoặc "Mở Walk-in" từ
 *   Bàn chờ), kể cả lượt đã trả bàn; bỏ lượt đóng vì nhập sai (`ENTRY_ERROR`). Walk-in = lượt
 *   khách không booking nào trỏ tới (LT-0712a).
 * - `bookedTables`: booking còn hiệu lực chưa tới (`BOOKED`) đang giữ ít nhất một bàn — gồm cả
 *   bàn đang "sắp tới" và "trễ", vì khách vẫn giữ bàn. Booking chưa gán bàn không tính.
 * - `inUseTables`: lượt khách đang ngồi (chưa trả bàn) còn giữ ít nhất một bàn, cả khách đặt lẫn
 *   Walk-in.
 */
export interface LiveTableCounts {
  walkInTables: number
  bookedTables: number
  inUseTables: number
}

interface LiveCountRow extends RowDataPacket {
  walk_in_tables: number | string
  booked_tables: number | string
  in_use_tables: number | string
}

export async function getLiveTableCounts(
  actor: Pick<AuthenticatedActor, 'organizationId' | 'venueId'>,
  businessDate: string,
  executor: QueryExecutor = databasePool,
): Promise<LiveTableCounts> {
  const scope = [actor.organizationId, actor.venueId, businessDate]
  const [rows] = await executor.execute<LiveCountRow[]>(
    `SELECT
       (SELECT COUNT(*) FROM visits AS v
         WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date = ?
           AND (v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR')
           AND NOT EXISTS (SELECT 1 FROM reservations AS r
             WHERE r.organization_id = v.organization_id AND r.venue_id = v.venue_id AND r.visit_id = v.id)
           AND NOT ${socialVisitSql('v')}
       ) AS walk_in_tables,
       (SELECT COUNT(DISTINCT r.id) FROM reservations AS r
         JOIN table_holds AS h ON h.organization_id = r.organization_id AND h.venue_id = r.venue_id
           AND h.reservation_id = r.id AND h.status = 'ACTIVE'
         JOIN table_allocations AS a ON a.organization_id = h.organization_id AND a.venue_id = h.venue_id
           AND a.hold_id = h.id AND a.released_at IS NULL
         WHERE r.organization_id = ? AND r.venue_id = ? AND r.business_date = ? AND r.status = 'BOOKED'
       ) AS booked_tables,
       (SELECT COUNT(DISTINCT v.id) FROM visits AS v
         JOIN table_allocations AS a ON a.organization_id = v.organization_id AND a.venue_id = v.venue_id
           AND a.visit_id = v.id AND a.released_at IS NULL AND a.shared_table = 0
         WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date = ? AND v.ended_at IS NULL
       ) AS in_use_tables`,
    [...scope, ...scope, ...scope],
  )
  const row = rows[0]
  return {
    walkInTables: Number(row?.walk_in_tables ?? 0),
    bookedTables: Number(row?.booked_tables ?? 0),
    inUseTables: Number(row?.in_use_tables ?? 0),
  }
}

interface BookingCountRow extends RowDataPacket {
  booked_tables: number | string
  booked_guests: number | string | null
  returning_guests: number | string | null
  new_guests: number | string | null
}

/**
 * Yêu cầu 10/12/2026 (Đức): bốn ô khách đặt của cửa sổ Đếm khách, hệ thống tự đếm, chỉ đọc.
 * Xuất text đọc cùng hàm này (qua `getReceptionGuestCount`), nên số trên cửa sổ và trong text
 * luôn khớp nhau.
 *
 * - `bookedTables`: booking trong ngày đang Đã đặt (`BOOKED`) hoặc Đã tới (`CHECKED_IN`). Một
 *   booking giữ nhiều bàn (B21+B22) vẫn là 1. Booking đã hủy / không tới không tính.
 * - `bookedGuests`: cộng số khách (`party_size`) của các booking trên.
 * - `returningGuests` / `newGuests`: trong các booking trên, số booking Lễ tân chọn O / N lúc
 *   nhập. Booking không chọn O hay N không vào ô nào.
 */
export async function getBookingCounts(
  actor: Pick<AuthenticatedActor, 'organizationId' | 'venueId'>,
  businessDate: string,
  executor: QueryExecutor = databasePool,
): Promise<BookingCountValues> {
  const [rows] = await executor.execute<BookingCountRow[]>(
    `SELECT COUNT(*) AS booked_tables,
       COALESCE(SUM(party_size), 0) AS booked_guests,
       COALESCE(SUM(customer_classification = 'RETURNING'), 0) AS returning_guests,
       COALESCE(SUM(customer_classification = 'NEW'), 0) AS new_guests
     FROM reservations
     WHERE organization_id = ? AND venue_id = ? AND business_date = ?
       AND status IN ('BOOKED', 'CHECKED_IN')`,
    [actor.organizationId, actor.venueId, businessDate],
  )
  const row = rows[0]
  return {
    bookedTables: Number(row?.booked_tables ?? 0),
    bookedGuests: Number(row?.booked_guests ?? 0),
    returningGuests: Number(row?.returning_guests ?? 0),
    newGuests: Number(row?.new_guests ?? 0),
  }
}

/**
 * Yêu cầu 17/12/2026: bốn số toàn ca cho Xuất text.
 *
 * - `tables` / `guests` ("Tổng bàn/Tổng khách"): gộp cả bàn đặt trước lẫn Walk-in. Phần đặt trước đếm
 *   như `getBookingCounts` (booking Đã đặt / Đã tới, số khách theo `party_size`); phần Walk-in đếm như
 *   `walkInTables` của `getLiveTableCounts` (lượt khách không booking nào trỏ tới, kể cả đã trả bàn,
 *   bỏ lượt đóng vì nhập sai), số khách theo `guest_count` của lượt. Nhóm khu Social (22/12/2026) có trong số khách,
 *   không có trong số bàn: họ không chiếm bàn thật.
 * - `cancelledTables` ("Bàn hủy"): booking trong ngày đã bị huỷ. Trạng thái `CANCELLED` chỉ đến từ
 *   nút "Hủy booking" (kể cả thả bàn vào thùng rác — cùng một lệnh), booking chưa check-in; Hoàn tác
 *   không huỷ và không khôi phục booking, nên mỗi lần huỷ là đúng +1.
 * - `outTables` ("Bàn out"): lượt khách trong ngày đang kết thúc bằng "Nhả bàn" (khách rời, thao tác
 *   `VISIT_CLOSED` là lần đóng gần nhất). Nhả bàn rồi Hoàn tác thì lượt mở lại nên không còn tính;
 *   đóng do thanh toán bill, nhập sai, gộp lượt hay tự đóng cuối ngày không phải Nhả bàn nên không tính.
 */
export interface ShiftTotals {
  tables: number
  guests: number
  cancelledTables: number
  outTables: number
  /** Phần Walk-in trong `guests`, để thay phần đặt trước khi Lễ tân tự điền Tổng khách đặt. */
  walkInGuests: number
}

interface ShiftTotalsRow extends RowDataPacket {
  booked_tables: number | string
  booked_guests: number | string | null
  walk_in_tables: number | string
  walk_in_guests: number | string | null
  cancelled_tables: number | string
  out_tables: number | string
}

export async function getShiftTotals(
  actor: Pick<AuthenticatedActor, 'organizationId' | 'venueId'>,
  businessDate: string,
  executor: QueryExecutor = databasePool,
): Promise<ShiftTotals> {
  const scope = [actor.organizationId, actor.venueId, businessDate]
  const [rows] = await executor.execute<ShiftTotalsRow[]>(
    `SELECT b.booked_tables, b.booked_guests, w.walk_in_tables, w.walk_in_guests,
       (SELECT COUNT(*) FROM reservations AS r
         WHERE r.organization_id = ? AND r.venue_id = ? AND r.business_date = ? AND r.status = 'CANCELLED'
       ) AS cancelled_tables,
       (SELECT COUNT(*) FROM visits AS v
         WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date = ?
           AND v.ended_at IS NOT NULL AND v.end_reason = 'GUEST_LEFT' AND NOT ${socialVisitSql('v')}
           AND (SELECT ol.action FROM operation_log AS ol
             WHERE ol.organization_id = v.organization_id AND ol.entity_type = 'visit' AND ol.entity_id = v.id
               AND ol.venue_id = v.venue_id AND ol.action IN ('VISIT_CLOSED', 'VISIT_CLOSED_AFTER_PAYMENT')
             ORDER BY ol.id DESC LIMIT 1) = 'VISIT_CLOSED'
       ) AS out_tables
     FROM
       (SELECT COUNT(*) AS booked_tables, COALESCE(SUM(party_size), 0) AS booked_guests
         FROM reservations
         WHERE organization_id = ? AND venue_id = ? AND business_date = ? AND status IN ('BOOKED', 'CHECKED_IN')
       ) AS b,
       (SELECT COALESCE(SUM(NOT ${socialVisitSql('v')}), 0) AS walk_in_tables, COALESCE(SUM(v.guest_count), 0) AS walk_in_guests
         FROM visits AS v
         WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date = ?
           AND (v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR')
           AND NOT EXISTS (SELECT 1 FROM reservations AS r
             WHERE r.organization_id = v.organization_id AND r.venue_id = v.venue_id AND r.visit_id = v.id)
       ) AS w`,
    [...scope, ...scope, ...scope, ...scope],
  )
  const row = rows[0]
  return {
    tables: Number(row?.booked_tables ?? 0) + Number(row?.walk_in_tables ?? 0),
    guests: Number(row?.booked_guests ?? 0) + Number(row?.walk_in_guests ?? 0),
    cancelledTables: Number(row?.cancelled_tables ?? 0),
    outTables: Number(row?.out_tables ?? 0),
    walkInGuests: Number(row?.walk_in_guests ?? 0),
  }
}

/**
 * Yêu cầu 22/12/2026: khách theo tệp của cả ca, cùng tập khách với `guests` của `getShiftTotals`: booking Đã đặt /
 * Đã tới theo `party_size`, cộng mọi lượt Walk-in của ngày trừ lượt nhập sai theo `guest_count`.
 */
export async function getShiftGuestMix(
  actor: Pick<AuthenticatedActor, 'organizationId' | 'venueId'>,
  businessDate: string,
  executor: QueryExecutor = databasePool,
): Promise<GuestMixTotals> {
  const scope = [actor.organizationId, actor.venueId, businessDate]
  const [rows] = await executor.execute<(RowDataPacket & GuestMixTotalsRow)[]>(
    `SELECT ${guestMixSumSelect('g', 'guests')}
     FROM (
       SELECT party_size AS guests, ${guestMixColumns}
         FROM reservations
         WHERE organization_id = ? AND venue_id = ? AND business_date = ? AND status IN ('BOOKED', 'CHECKED_IN')
       UNION ALL
       SELECT v.guest_count, ${guestMixSelect((column) => `v.${column}`)}
         FROM visits AS v
         WHERE v.organization_id = ? AND v.venue_id = ? AND v.business_date = ?
           AND (v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR')
           AND NOT EXISTS (SELECT 1 FROM reservations AS r
             WHERE r.organization_id = v.organization_id AND r.venue_id = v.venue_id AND r.visit_id = v.id)
     ) AS g`,
    [...scope, ...scope],
  )
  return guestMixTotalsFromRow(rows[0])
}
