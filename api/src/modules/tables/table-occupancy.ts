/**
 * BE-01 / BF-03 — the single occupancy policy for allocating tables.
 *
 * Every command that allocates a table asks the same question, so they all ask
 * it here, with the predicate the floor projection already applies when it
 * reads. Keeping one policy on both sides is the point: the two bugs were a
 * floor that offered a table the API refused, and a floor that showed a table
 * in use while the API handed it out.
 *
 *   - an unreleased `HOLD` blocks only the business date being allocated, so
 *     each operating day is planned independently;
 *   - an unreleased `USAGE` always blocks a command that seats a party now
 *     (`intent: 'USAGE'`), whatever date it carries, because the party is
 *     physically on the table — and the unique active-usage key makes it
 *     impossible anyway;
 *   - for a command that only plans a day (`intent: 'HOLD'`), an unreleased
 *     `USAGE` blocks the dates it is relevant to: the current or a past
 *     operating day carries it over, while planning a later day sees only a
 *     USAGE of that same day, exactly as the floor projection reads it.
 *
 * No release time is ever inferred. A party still on a table blocks seating
 * today because nothing tells us when it leaves; planning a later day stays
 * under the approved planning rule, which `future-floor-projection` covers.
 *
 * Before this existed, `createWalkIn` blocked on any unreleased allocation of
 * any date (BE-01: tomorrow's hold refused a guest standing at the counter) and
 * the create-and-assign, assign, merge and seat paths filtered on business date
 * alone (BF-03: an unreleased carry-over USAGE did not block today's booking,
 * and merging a visit onto such a table leaked a raw unique-key error).
 * `moveVisit` already carried most of the right predicate; this generalises it.
 *
 * The helper only reads `table_allocations`, with the same `FOR UPDATE` the call
 * sites already used, so it does not widen any transaction's lock footprint, and
 * callers keep their own error code and message.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { businessDateAt } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { applicationNow } from '../../time/application-clock.js'

/** What the calling command is about to allocate. */
export type OccupancyIntent = 'HOLD' | 'USAGE'

export interface OccupancyConflict extends RowDataPacket {
  id: number
  table_id: number
  kind: 'HOLD' | 'USAGE'
  business_date: Date | string
  session_no: number
}

/**
 * Feedback 04/12/2026 (a Hưng) — phiên 1/2/3 trên cùng một bàn.
 *
 * Số phiên của lệnh đang chạy. `undefined` nghĩa là "lệnh không theo phiên": mọi chỗ giữ
 * đều chặn, đúng như hành vi trước khi có phiên — các đường tách bàn, xếp khách chờ vẫn dùng
 * nghĩa đó, nên thêm phiên không nới lỏng chúng một cách im lặng. Walk-in, đổi chỗ và (từ
 * 14/12/2026) chuyển bàn / ghép bàn cho khách đang ngồi cũng gọi không số phiên, rồi tự chọn
 * phiên trống từ kết quả bằng `pickSeatedSession`.
 *
 * Có số phiên thì luật là:
 *   - `intent: 'USAGE'` (cho khách vào bàn ngay): MỌI allocation USAGE chưa nhả đều chặn, bất
 *     kể phiên nào — "một bàn chỉ một phiên đang sử dụng", và `uq_alloc_one_active_usage`
 *     cũng không cho phép khác đi;
 *   - chỗ giữ HOLD chỉ chặn khi CÙNG số phiên, nên Lễ tân đặt được phiên 2 trên bàn đã có
 *     phiên 1 — đúng yêu cầu;
 *   - `intent: 'HOLD'` (chỉ lên kế hoạch cho một ngày): một USAGE chỉ chặn khi cùng số phiên,
 *     vì khách đang ngồi ở phiên 1 không cản việc đặt trước phiên 2.
 */
export type SessionNo = 1 | 2 | 3 | 4 | 5

/**
 * 14/12/2026: một bàn nhận tối đa 5 phiên trong một ngày làm việc (trước đây 3). Database chặn cùng
 * giới hạn này (`ck_reservations_session`, `ck_alloc_session`, migration 0063).
 */
export const SESSION_NUMBERS: readonly SessionNo[] = [1, 2, 3, 4, 5]
export const MAX_SESSION_NO = 5

export function isSessionNo(value: unknown): value is SessionNo {
  return typeof value === 'number' && (SESSION_NUMBERS as readonly number[]).includes(value)
}

/** Số phiên đọc từ database; giá trị lạ (thiếu, 0) coi là phiên 1. */
export function toSessionNo(value: unknown): SessionNo {
  const number = Number(value)
  return isSessionNo(number) ? number : 1
}

/** Số phiên nhỏ nhất chưa có trong `taken`, hoặc `null` khi cả 5 phiên đã có chỗ giữ. */
export function firstFreeSession(taken: ReadonlySet<number>): SessionNo | null {
  return SESSION_NUMBERS.find((sessionNo) => !taken.has(sessionNo)) ?? null
}

/** Báo bận khi bàn đã có đủ số phiên tối đa. */
export const ALL_SESSIONS_TAKEN_MESSAGE = `Bàn đã có khách đặt cả ${MAX_SESSION_NO} phiên của ngày làm việc này.`

/**
 * Locks and returns the allocations that block `tableIds` on `businessDate`.
 *
 * `intent` says whether the command seats a party now or only plans a day.
 * `excludeAllocationIds` lets a command ignore allocations it already owns, such
 * as a booking keeping its own tables while its schedule is edited. `now` decides
 * which operating day is current, so a caller that already has an injected clock
 * should pass it; the rest use the application clock.
 */
export async function lockOccupancyConflicts(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  intent: OccupancyIntent,
  tableIds: number[],
  businessDate: string,
  excludeAllocationIds: number[] = [],
  now: Date = applicationNow(),
  sessionNo?: SessionNo,
): Promise<OccupancyConflict[]> {
  if (!tableIds.length) return []
  // TU-38: mốc cắt ca đọc từ venue (có cache), không phải hằng số 05:00.
  const currentBusinessDate = businessDateAt(now, await getVenueShift(actor, connection))
  const tablePlaceholders = tableIds.map(() => '?').join(',')
  const exclusion = excludeAllocationIds.length
    ? ` AND a.id NOT IN (${excludeAllocationIds.map(() => '?').join(',')})`
    : ''
  // Seating now: any unreleased USAGE blocks. Planning a day: only a USAGE this
  // date would actually carry, which is how the floor projection reads it.
  // Chỉ lệnh có số phiên mới được lọc theo phiên; không có thì giữ nguyên nghĩa cũ.
  const sameSession = sessionNo === undefined ? '' : ' AND a.session_no = ?'
  const sessionValue = sessionNo === undefined ? [] : [sessionNo]
  const usageClause = intent === 'USAGE'
    ? "a.kind = 'USAGE'"
    : `(a.kind = 'USAGE' AND a.business_date <= ? AND (? <= ? OR a.business_date = ?)${sameSession})`
  const usageValues = intent === 'USAGE'
    ? []
    : [businessDate, businessDate, currentBusinessDate, businessDate, ...sessionValue]
  const [rows] = await connection.execute<OccupancyConflict[]>(
    `SELECT a.id, a.table_id, a.kind, a.business_date, a.session_no
     FROM table_allocations AS a
     WHERE a.organization_id = ? AND a.venue_id = ? AND a.released_at IS NULL
       AND a.table_id IN (${tablePlaceholders})
       AND (${usageClause} OR (a.kind = 'HOLD' AND a.business_date = ?${sameSession}))${exclusion}
     ORDER BY a.table_id, a.id
     FOR UPDATE`,
    [
      actor.organizationId, actor.venueId, ...tableIds,
      ...usageValues, businessDate, ...sessionValue,
      ...excludeAllocationIds,
    ],
  )
  return rows
}

export interface SameTimeSessionConflict extends RowDataPacket {
  table_id: number
  session_no: number
  reservation_id: number
}

/**
 * Chốt 05/12/2026 (a Lương Tuấn Hưng): số phiên KHÔNG quy định thứ tự — khách phiên 1 không
 * bắt buộc đến sớm hơn phiên 2 — nhưng **giờ hẹn của các phiên trên cùng một bàn trong cùng
 * một ngày làm việc không được trùng nhau**.
 *
 * Luật này tồn tại vì sơ đồ chỉ in được MỘT phiên trên ô bàn, và phiên được chọn là phiên có
 * giờ hẹn gần nhất. Hai phiên cùng giờ thì "gần nhất" không còn nghĩa: ô bàn phải bốc thăm, và
 * Lễ tân bấm vào ô sẽ mở nhầm khách. Chặn ngay lúc đặt rẻ hơn nhiều so với để hai khách cùng
 * đứng ở cửa lúc 21h35 rồi mới phát hiện.
 *
 * Khác với `lockOccupancyConflicts`: hàm kia hỏi "bàn có bị chiếm không", hàm này hỏi "giờ này
 * đã có phiên khác giữ chưa" — nên nó KHÔNG lọc theo số phiên, và cố ý bỏ qua chính booking
 * đang sửa (`excludeReservationId`).
 */
export async function findSameTimeSessionConflicts(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  tableIds: number[],
  businessDate: string,
  expectedAt: Date,
  excludeReservationId?: number,
): Promise<SameTimeSessionConflict[]> {
  if (tableIds.length === 0) return []
  const tablePlaceholders = tableIds.map(() => '?').join(',')
  const exclusion = excludeReservationId === undefined ? '' : ' AND r.id <> ?'
  // REC-BUG-004 (15/12/2026): booking đã check-in không còn chỗ giữ HOLD (đã đổi thành USAGE), nên
  // phải tìm cả allocation USAGE của lượt khách sinh ra từ booking — không thì đặt được phiên khác
  // đúng giờ của phiên vừa check-in.
  //
  // REC-BUG-005: đọc có khoá (`FOR UPDATE`) để là "current read". Lệnh gọi đã khoá bàn nên hai lễ
  // tân đặt cùng bàn chạy lần lượt, nhưng SELECT thường dưới REPEATABLE READ đọc ảnh chụp lúc đầu
  // transaction và không thấy booking máy kia vừa ghi.
  const [rows] = await connection.execute<SameTimeSessionConflict[]>(
    `SELECT a.table_id, a.session_no, r.id AS reservation_id
     FROM reservations AS r
     LEFT JOIN table_holds AS h ON h.venue_id = r.venue_id AND h.reservation_id = r.id
     JOIN table_allocations AS a ON a.venue_id = r.venue_id AND a.released_at IS NULL
       AND (a.hold_id = h.id OR (r.visit_id IS NOT NULL AND a.kind = 'USAGE' AND a.visit_id = r.visit_id))
     WHERE a.organization_id = ? AND a.venue_id = ?
       AND a.business_date = ?
       AND a.table_id IN (${tablePlaceholders})
       AND r.expected_at = ?
       AND r.status IN ('BOOKED', 'CHECKED_IN')${exclusion}
     ORDER BY a.table_id, a.session_no
     FOR UPDATE`,
    [
      actor.organizationId, actor.venueId, businessDate, ...tableIds, expectedAt,
      ...(excludeReservationId === undefined ? [] : [excludeReservationId]),
    ],
  )
  return rows
}

/**
 * Chốt 05/12/2026 (a Hưng): "Tự đẩy walk-in sang 1 phiên còn trống khác. Chỉ khi cả 3 phiên
 * đã có khách đặt thì mới báo bận với khách." Từ 14/12/2026 là cả 5 phiên.
 *
 * Khách đứng ở cửa không quan tâm số phiên — số phiên là việc của hệ thống. Nên walk-in không
 * còn mặc định phiên 1 rồi báo bận vì phiên 1 đã có người đặt trước: nó lấy số phiên nhỏ nhất
 * còn trống trên **tất cả** các bàn được chọn.
 *
 * Trả về `null` khi thật sự bận, hai trường hợp:
 *   - có allocation `USAGE` chưa nhả: bàn đang có khách ngồi, và một bàn chỉ một phiên đang
 *     sử dụng (`uq_alloc_one_active_usage`), nên không phiên nào cứu được;
 *   - cả 5 phiên đều đã có chỗ giữ của ngày đó.
 *
 * Nhận đúng kết quả `lockOccupancyConflicts(..., 'USAGE', ...)` **không truyền số phiên**, tức
 * đã khoá hàng (`FOR UPDATE`) nên không có cửa sổ đua giữa lúc chọn phiên và lúc ghi.
 */
export function pickFreeWalkInSession(conflicts: OccupancyConflict[]): SessionNo | null {
  return pickSeatedSession(conflicts)
}

/**
 * 14/12/2026 — số phiên cho khách đang ngồi khi chuyển bàn hoặc ghép thêm bàn, cùng luật với walk-in:
 * bàn đang có khách khác ngồi thì bận; không thì giữ `preferred` (phiên khách đang mang) nếu còn trống,
 * hết thì lấy số nhỏ nhất còn trống; cả 5 phiên đã có chỗ giữ thì `null`.
 *
 * Nhận kết quả `lockOccupancyConflicts(..., 'USAGE', ...)` không truyền số phiên, đã loại các allocation
 * của chính khách này.
 */
export function pickSeatedSession(conflicts: OccupancyConflict[], preferred?: SessionNo): SessionNo | null {
  if (conflicts.some((conflict) => conflict.kind === 'USAGE')) return null
  const taken = new Set(conflicts.map((conflict) => Number(conflict.session_no)))
  if (preferred !== undefined && !taken.has(preferred)) return preferred
  return firstFreeSession(taken)
}

/** Lỗi 409 khi `pickSeatedSession` trả `null`: nói đúng lý do bàn bận. */
export function seatedSessionBusyMessage(conflicts: OccupancyConflict[]): string {
  return conflicts.some((conflict) => conflict.kind === 'USAGE')
    ? 'Một hoặc nhiều bàn mới đang có khách sử dụng.'
    : ALL_SESSIONS_TAKEN_MESSAGE
}
