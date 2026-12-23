/**
 * Yêu cầu 22/12/2026 — xóa hẳn lượt nhập nhầm: khách vào, Lễ tân đã nhập, khách xem rồi về, chưa gọi món.
 *
 * Xóa thật mọi dòng của đúng lượt đó (booking, lượt khách, bàn chờ, chỗ giữ, cuộc gọi, nhật ký…), nên báo cáo, Bàn Huỷ
 * và text như chưa từng nhập. Nhật ký chỉ còn một dòng `ENTRY_PURGED` ghi ai xóa, lúc nào, bàn nào.
 *
 * Mọi lệnh DELETE đều theo mã dòng cụ thể đã gom sau khi khoá, trong đúng tổ chức và quán; không bao giờ xóa theo tên,
 * số điện thoại hay khoảng giờ.
 *
 * Thứ tự khoá: booking → lượt khách → bàn chờ → hồ sơ khách (theo mã) → chỗ giữ → phân bổ bàn → quán (`venues`). Khoá lượt khách
 * trước quán giống `createWaiterOrder` (lượt khách → … → quán) và `closeVisit`, nên đơn gửi cùng lúc hoặc vào trước
 * (xóa bị từ chối vì đã có đơn), hoặc vào sau và nhận 404 `VISIT_NOT_FOUND`. Khoá booking, lượt khách và bàn chờ rồi thì
 * không máy nào thêm được dòng con (InnoDB phải khoá dòng cha khi kiểm khoá ngoại), nên danh sách dòng cần xóa là đủ.
 *
 * Còn một chỗ ngược thứ tự: `undoBookingCheckIn` khoá lượt khách trước rồi mới tới booking. Hủy check-in và xóa hẳn cùng
 * một khách đúng một lúc thì MySQL có thể hủy một bên vì khoá chéo; bên đó nhận 409 `CONCURRENT_UPDATE_RETRY`, chưa ghi gì
 * và bấm lại được.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { applicationNow } from '../../time/application-clock.js'
import { getBusinessDate } from '../bookings/business-date.js'
import { dissolveUnusedGroups } from '../tables/table-group.repository.js'
import { getVenueShift } from '../venues/venue-shift.js'

export interface PurgeEntryInput {
  id: number
  /** Phiên bản của booking (`purgeBooking`) hoặc của lượt khách (`purgeVisit`). */
  version: number
}

export interface PurgeResult {
  purged: true
}

type Param = string | number | null
type EntityType = 'reservation' | 'visit' | 'waitlist_entry'

interface IdRow extends RowDataPacket {
  id: number
}

/** Ba loại dòng gốc của một lượt; `created_*` để nhận ra hồ sơ khách sinh ra cùng lúc. */
interface EntryRow extends RowDataPacket {
  id: number
  customer_id: number | null
  created_by_user_id: number
  created_at: Date
}

interface LockedReservation extends EntryRow {
  status: string
  version: number
  visit_id: number | null
  business_date: Date | string
}

interface LockedVisit extends EntryRow {
  origin: string
  version: number
  business_date: Date | string
  ended_at: Date | null
  end_reason: string | null
  paid_marked_at: Date | null
}

interface LockedCustomer extends RowDataPacket {
  id: number
  status: string
  version: number
  is_shareholder: number
  created_by_user_id: number | null
  created_at: Date
}

/** Dòng ở các bảng này nghĩa là lượt khách đã gọi món hoặc có hóa đơn, dù đơn hay hóa đơn đã hủy. */
const SALES_TABLES = [
  'sales_orders', 'bills', 'sales_order_cancellations', 'preparation_tickets', 'preparation_ready_events',
  'preparation_ready_notifications', 'staff_notifications',
] as const

/**
 * Hồ sơ khách được tạo trong cùng transaction, ngay trước booking / lượt khách / bàn chờ, nên hai giờ tạo cách nhau vài
 * mili giây. Schema không có cột nối hồ sơ với lượt đã sinh ra nó, nên cùng người tạo và cách không quá chừng này là
 * điều kiện chặt nhất kiểm được. Chậm hơn (máy chủ đang nghẽn) thì giữ hồ sơ.
 */
const SAME_TRANSACTION_MS = 5_000

const calendarDate = (value: Date | string): string =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)

const marks = (values: readonly unknown[]): string => values.map(() => '?').join(', ')

function notPurgeable(reason: string): AppError {
  return new AppError(409, 'ENTRY_NOT_PURGEABLE', reason)
}

const versionConflict = () =>
  new AppError(409, 'VERSION_CONFLICT', 'Lượt này vừa được thay đổi trên máy khác. Vui lòng tải lại.')

async function selectIds(executor: Pick<PoolConnection, 'execute'>, sql: string, values: Param[]): Promise<number[]> {
  const [rows] = await executor.execute<IdRow[]>(sql, values)
  return rows.map((row) => Number(row.id))
}

async function lockReservation(connection: PoolConnection, actor: AuthenticatedActor, id: number): Promise<LockedReservation | null> {
  const [rows] = await connection.execute<LockedReservation[]>(
    `SELECT id, status, version, visit_id, business_date, customer_id, created_by_user_id, created_at
     FROM reservations WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, id],
  )
  return rows[0] ?? null
}

async function lockVisits(connection: PoolConnection, actor: AuthenticatedActor, ids: readonly number[]): Promise<LockedVisit[]> {
  if (!ids.length) return []
  const [rows] = await connection.execute<LockedVisit[]>(
    `SELECT id, origin, version, business_date, ended_at, end_reason, paid_marked_at, customer_id, created_by_user_id, created_at
     FROM visits WHERE organization_id = ? AND venue_id = ? AND id IN (${marks(ids)}) ORDER BY id FOR UPDATE`,
    [actor.organizationId, actor.venueId, ...ids],
  )
  return rows
}

/** Dấu vết hồ sơ khách trong nhật ký của chính lượt này. */
interface CustomerTrace {
  /** Mọi hồ sơ từng gắn vào lượt qua sửa booking, sửa nhóm Social hoặc gán khách. */
  ids: number[]
  created: Set<number>
  /** Số lần chính lượt này đổi hoặc điền tên từng hồ sơ; mỗi lần tăng một phiên bản. */
  renames: Map<number, number>
}

/** Gọi sau khi đã khoá booking và lượt khách: nhật ký của chúng chỉ ghi dưới khoá đó nên không thiếu dòng nào. */
async function traceCustomers(
  actor: AuthenticatedActor, reservationIds: readonly number[], visitIds: readonly number[],
): Promise<CustomerTrace> {
  const [logs] = await committedReadPool.execute<(RowDataPacket & { action: string; changes: unknown })[]>(
    `SELECT action, changes FROM operation_log WHERE organization_id = ? AND venue_id = ?
       AND ((action = 'RESERVATION_UPDATED' AND entity_type = 'reservation' AND entity_id IN (${marks([0, ...reservationIds])}))
         OR (action IN ('VISIT_CUSTOMER_ASSIGNED', 'SOCIAL_GROUP_UPDATED') AND entity_type = 'visit' AND entity_id IN (${marks([0, ...visitIds])})))`,
    [actor.organizationId, actor.venueId, 0, ...reservationIds, 0, ...visitIds],
  )
  const trace: CustomerTrace = { ids: [], created: new Set(), renames: new Map() }
  for (const log of logs) {
    const changes = (typeof log.changes === 'string' ? JSON.parse(log.changes) : log.changes) as {
      type?: string; customerId?: number | null; created?: boolean; replacedCustomerId?: number | null; renamed?: boolean
      after?: { customerId?: number | null; customerCreated?: boolean }
    }[]
    for (const change of changes) {
      const { customerId, created, replacedCustomerId, renamed } = log.action === 'VISIT_CUSTOMER_ASSIGNED'
        ? { customerId: change.after?.customerId, created: change.after?.customerCreated, replacedCustomerId: null, renamed: false }
        : change.type === 'booking_customer' ? change : {}
      if (replacedCustomerId) trace.ids.push(replacedCustomerId)
      if (!customerId) continue
      trace.ids.push(customerId)
      if (created) trace.created.add(customerId)
      if (renamed) trace.renames.set(customerId, (trace.renames.get(customerId) ?? 0) + 1)
    }
  }
  return trace
}

/** Các lượt khách cũ của booking đã hủy check-in: đã đóng `ENTRY_ERROR` nhưng vẫn giữ tên, chỉ nhật ký còn nối về booking. */
async function revertedVisitIds(actor: AuthenticatedActor, reservationId: number): Promise<number[]> {
  const [rows] = await committedReadPool.execute<(RowDataPacket & { changes: unknown })[]>(
    `SELECT changes FROM operation_log
     WHERE organization_id = ? AND venue_id = ? AND entity_type = 'reservation' AND entity_id = ?
       AND action = 'RESERVATION_CHECKIN_REVERTED'`,
    [actor.organizationId, actor.venueId, reservationId],
  )
  return rows.flatMap((row) => {
    const changes = (typeof row.changes === 'string' ? JSON.parse(row.changes) : row.changes) as { type?: string; id?: number }[]
    return changes.filter((change) => change.type === 'visit').map((change) => Number(change.id))
  })
}

/** Dòng con trỏ tới đúng một tập mã của lượt đang xóa. */
function childIds(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  table: string,
  links: readonly (readonly [column: string, ids: readonly number[]])[],
): Promise<number[]> {
  const used = links.filter(([, ids]) => ids.length)
  if (!used.length) return Promise.resolve([])
  return selectIds(
    connection,
    `SELECT id FROM ${table} WHERE organization_id = ? AND venue_id = ?
       AND (${used.map(([column, ids]) => `${column} IN (${marks(ids)})`).join(' OR ')}) ORDER BY id`,
    [actor.organizationId, actor.venueId, ...used.flatMap(([, ids]) => ids)],
  )
}

async function deleteByIds(
  connection: PoolConnection, actor: AuthenticatedActor, table: string, ids: readonly number[], order: 'ASC' | 'DESC' = 'ASC',
): Promise<void> {
  if (!ids.length) return
  await connection.execute<ResultSetHeader>(
    `DELETE FROM ${table} WHERE organization_id = ? AND venue_id = ? AND id IN (${marks(ids)}) ORDER BY id ${order}`,
    [actor.organizationId, actor.venueId, ...ids],
  )
}

async function nextVenueChangeSequence(connection: PoolConnection, actor: AuthenticatedActor): Promise<string> {
  const [rows] = await connection.execute<(RowDataPacket & { change_seq: string })[]>(
    'SELECT change_seq FROM venues WHERE organization_id = ? AND id = ? FOR UPDATE',
    [actor.organizationId, actor.venueId],
  )
  if (!rows[0]) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  const sequence = (BigInt(rows[0].change_seq) + 1n).toString()
  await connection.execute(
    `UPDATE venues SET change_seq = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND id = ?`,
    [sequence, actor.organizationId, actor.venueId],
  )
  return sequence
}

/**
 * Xóa nhật ký của chính lượt này.
 *
 * Giữ lại, vì là lịch sử của việc khác và không chứa tên hay số điện thoại:
 * - `CUSTOMER_PHONE_*`: ai đã mở số điện thoại nào, lúc nào;
 * - đổi chỗ với khách khác: mỗi bên một dòng, dòng của bên kia chỉ ghi mã bàn và mã lượt, `is_undoable = 0`;
 * - ghép / tách cụm bàn (`table_group`): là lịch sử của cụm bàn, `is_undoable = 0`.
 * Hoàn tác tìm dòng theo mã lượt khách / booking nên không còn gì để chạy trên lượt đã xóa. Máy khác có bước vừa mất theo
 * lượt này thì nút Hoàn tác của máy đó chuyển sang bước trước đó của chính máy đó. Dòng được giữ mà đang bù cho
 * một dòng bị xóa thì bỏ liên kết và khoá hoàn tác.
 */
async function deleteEntryLog(
  connection: PoolConnection, actor: AuthenticatedActor, entities: readonly (readonly [EntityType, readonly number[]])[],
): Promise<void> {
  const used = entities.filter(([, ids]) => ids.length)
  const ids = await selectIds(
    connection,
    `SELECT id FROM operation_log WHERE organization_id = ? AND venue_id = ?
       AND (${used.map(([, group]) => `(entity_type = ? AND entity_id IN (${marks(group)}))`).join(' OR ')})
       AND action NOT LIKE 'CUSTOMER\\_PHONE\\_%'`,
    [actor.organizationId, actor.venueId, ...used.flatMap(([type, group]) => [type, ...group])],
  )
  if (!ids.length) return
  await connection.execute(
    `UPDATE operation_log SET compensates_operation_id = NULL, is_undoable = 0
     WHERE organization_id = ? AND venue_id = ? AND compensates_operation_id IN (${marks(ids)}) AND id NOT IN (${marks(ids)})`,
    [actor.organizationId, actor.venueId, ...ids, ...ids],
  )
  // Dòng bù luôn có mã lớn hơn dòng nó bù: xóa từ mới về cũ thì khoá ngoại tự trỏ không chặn.
  await deleteByIds(connection, actor, 'operation_log', ids, 'DESC')
}

/**
 * Kết quả đã lưu của các yêu cầu tạo ra lượt này còn chứa tên khách. Bảng không có cột nối tới lượt, nên so đúng mã trong
 * kết quả, ở đúng các đường tạo của quán này. Thay kết quả bằng lỗi 410 chứ không xóa dòng: máy gửi lại yêu cầu cũ thì
 * được báo lượt đã xóa, không nhận lại dữ liệu cũ và cũng không tạo ra một lượt mới.
 */
async function eraseStoredResponses(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  reservationIds: readonly number[],
  visitIds: readonly number[],
  entryIds: readonly number[],
): Promise<void> {
  const venue = `@venue:${actor.venueId}`
  const targets: { endpoints: string[]; path: string; ids: readonly number[] }[] = [
    { endpoints: [`booking.create${venue}`, `booking.direct${venue}`], path: '$.booking.id', ids: reservationIds },
    { endpoints: [`booking.walk_in${venue}`, `social.group.create${venue}`], path: '$.visitId', ids: visitIds },
    { endpoints: [`waitlist.create${venue}`], path: '$.entry.id', ids: entryIds },
    {
      endpoints: visitIds.flatMap((id) => [
        `customer-history:/visits/${id}/customer-assignment${venue}`,
        `customer-history:/visits/${id}/customer-assignment/undo${venue}`,
      ]),
      path: '$.visitId',
      ids: visitIds,
    },
  ].filter((target) => target.ids.length)
  const [rows] = await connection.execute<(RowDataPacket & { idem_key: string })[]>(
    `SELECT idem_key FROM idempotency_keys WHERE organization_id = ? AND response_body IS NOT NULL AND (${targets.map((target) =>
      `(endpoint IN (${marks(target.endpoints)}) AND CAST(JSON_EXTRACT(response_body, '${target.path}') AS UNSIGNED) IN (${marks(target.ids)}))`,
    ).join(' OR ')})`,
    [actor.organizationId, ...targets.flatMap((target) => [...target.endpoints, ...target.ids])],
  )
  const erased = JSON.stringify({
    error: { code: 'ENTRY_PURGED', message: 'Lượt này đã bị xóa hẳn vì nhập nhầm. Muốn nhập lại thì tạo lượt mới.' },
  })
  for (const row of rows) {
    await connection.execute(
      `UPDATE idempotency_keys SET response_status = 410, response_body = CAST(? AS JSON)
       WHERE organization_id = ? AND idem_key = ?`,
      [erased, actor.organizationId, row.idem_key],
    )
  }
}

/**
 * Xóa hồ sơ khách chỉ khi chắc chắn nó sinh ra từ chính lượt này: nhật ký của lượt ghi là đã tạo nó, hoặc cùng người tạo
 * và cùng lúc tạo với lượt. Ngoài ra phải chưa ai khác sửa (phiên bản chỉ tăng đúng số lần lượt này đổi tên), không phải cổ
 * đông, không dính gộp hồ sơ, và không còn chỗ nào trong cả tổ chức trỏ tới, kể cả dòng cổ đông đang ẩn (khoá ngoại 0079
 * là SET NULL nên MySQL không tự chặn). Hồ sơ có từ trước mà chỉ được gắn, thay hay
 * điền tên thì luôn giữ. Còn nghi ngờ thì giữ. Gọi sau khi đã xóa lượt; dòng hồ sơ đang bị khoá nên không máy nào gắn thêm được.
 */
async function deleteCustomerOfEntry(
  connection: PoolConnection, actor: AuthenticatedActor, customer: LockedCustomer, origins: readonly EntryRow[],
  trace: CustomerTrace,
): Promise<void> {
  const id = Number(customer.id)
  const createdHere = trace.created.has(id) || origins.some((origin) => {
    const elapsed = new Date(origin.created_at).getTime() - new Date(customer.created_at).getTime()
    return customer.created_by_user_id !== null
      && Number(origin.created_by_user_id) === Number(customer.created_by_user_id)
      && elapsed >= 0 && elapsed <= SAME_TRANSACTION_MS
  })
  const editedElsewhere = Number(customer.version) - 1 !== (trace.renames.get(id) ?? 0)
  if (!createdHere || editedElsewhere || customer.status !== 'ACTIVE' || Number(customer.is_shareholder) !== 0) return
  const scope = [actor.organizationId, id]
  const [references] = await connection.execute<RowDataPacket[]>(
    `SELECT 1 FROM reservations WHERE organization_id = ? AND customer_id = ?
     UNION ALL SELECT 1 FROM visits WHERE organization_id = ? AND customer_id = ?
     UNION ALL SELECT 1 FROM waitlist_entries WHERE organization_id = ? AND customer_id = ?
     UNION ALL SELECT 1 FROM customers WHERE organization_id = ? AND merged_into_customer_id = ?
     UNION ALL SELECT 1 FROM booking_referrers WHERE organization_id = ? AND customer_id = ?
     UNION ALL SELECT 1 FROM customer_duplicate_dismissals WHERE organization_id = ? AND ? IN (source_customer_id, target_customer_id)
     UNION ALL SELECT 1 FROM operation_log WHERE organization_id = ? AND entity_type = 'customer' AND entity_id = ?
       AND action NOT LIKE 'CUSTOMER\\_PHONE\\_%'
     LIMIT 1`,
    [...scope, ...scope, ...scope, ...scope, ...scope, ...scope, ...scope],
  )
  if (references.length) return
  await connection.execute('DELETE FROM customers WHERE organization_id = ? AND venue_id = ? AND id = ?', [actor.organizationId, actor.venueId, id])
}

/** Xóa lượt đã khoá booking (nếu có). `visitId` là lượt khách đang ngồi, `null` khi booking chưa check-in. */
async function purgeLockedEntry(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  reservation: LockedReservation | null,
  visitId: number | null,
  now: Date,
  expectedVisitVersion?: number,
): Promise<PurgeResult> {
  const org = [actor.organizationId, actor.venueId]
  const instead = visitId === null ? 'Hãy dùng Hủy booking.' : 'Hãy dùng Trả bàn.'
  const unusual = () => notPurgeable(`Lượt này còn gắn với lượt khác nên không xóa hẳn được. ${instead}`)

  // Đọc ngoài transaction này để ảnh chụp dữ liệu chỉ bắt đầu sau khi đã khoá xong.
  const reverted = reservation ? await revertedVisitIds(actor, Number(reservation.id)) : []
  const visits = await lockVisits(connection, actor, [...new Set([...reverted, ...(visitId === null ? [] : [visitId])])])
  const seated = visitId === null ? null : visits.find((visit) => Number(visit.id) === visitId)
  if (seated === undefined) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy Phiên bàn trong địa điểm này.')
  if (seated && expectedVisitVersion !== undefined && Number(seated.version) !== expectedVisitVersion) throw versionConflict()
  if (seated?.ended_at) throw notPurgeable('Khách này đã trả bàn nên không xóa hẳn được.')
  if (seated && (seated.origin === 'RESERVATION') !== (reservation !== null)) throw unusual()

  const reservationIds = reservation ? [Number(reservation.id)] : []
  const visitIds = visits.map((visit) => Number(visit.id))
  const linkedEntryIds = await selectIds(
    committedReadPool,
    `SELECT id FROM waitlist_entries WHERE organization_id = ? AND venue_id = ?
       AND (reservation_id IN (${marks([0, ...reservationIds])}) OR visit_id IN (${marks([0, ...visitIds])}))`,
    [...org, 0, ...reservationIds, 0, ...visitIds],
  )
  const [entries] = linkedEntryIds.length
    ? await connection.execute<(EntryRow & { reservation_id: number | null })[]>(
      `SELECT id, reservation_id, customer_id, created_by_user_id, created_at FROM waitlist_entries
       WHERE organization_id = ? AND venue_id = ? AND id IN (${marks(linkedEntryIds)}) ORDER BY id FOR UPDATE`,
      [...org, ...linkedEntryIds],
    )
    : [[]]
  const entryIds = entries.map((entry) => Number(entry.id))
  const origins: EntryRow[] = [...(reservation ? [reservation] : []), ...visits, ...entries]
  const trace = await traceCustomers(actor, reservationIds, visitIds)
  const customerIds = [...new Set([
    ...origins.flatMap((row) => row.customer_id === null ? [] : [Number(row.customer_id)]), ...trace.ids,
  ])].sort((a, b) => a - b)
  const [customers] = customerIds.length
    ? await connection.execute<LockedCustomer[]>(
      `SELECT id, status, version, is_shareholder, created_by_user_id, created_at FROM customers
       WHERE organization_id = ? AND venue_id = ? AND id IN (${marks(customerIds)}) ORDER BY id FOR UPDATE`,
      [actor.organizationId, actor.venueId, ...customerIds],
    )
    : [[]]

  // Từ đây mọi dòng gốc đã khoá: các câu đọc thường thấy đúng dữ liệu mới nhất và không ai thêm được dòng con.
  const today = getBusinessDate(now, await getVenueShift(actor, connection))
  if ([...(reservation ? [reservation] : []), ...visits].some((row) => calendarDate(row.business_date) !== today)) {
    throw notPurgeable(`Chỉ xóa hẳn được lượt của ngày đang chạy. ${instead}`)
  }
  let hasSales = visits.some((visit) => visit.paid_marked_at !== null)
  for (const table of SALES_TABLES) hasSales ||= (await childIds(connection, actor, table, [['visit_id', visitIds]])).length > 0
  if (hasSales) {
    throw new AppError(409, 'ENTRY_HAS_SALES', 'Khách đã gọi món hoặc có hóa đơn nên không xóa hẳn được. Hãy dùng Trả bàn.')
  }

  // Dòng của khách khác mà trỏ vào lượt này thì từ chối, không xóa lây.
  const holdIds = await childIds(connection, actor, 'table_holds', [
    ['reservation_id', reservationIds], ['converted_visit_id', visitIds], ['waitlist_entry_id', entryIds],
  ])
  const [holds] = holdIds.length
    ? await connection.execute<(RowDataPacket & { reservation_id: number | null; waitlist_entry_id: number | null })[]>(
      `SELECT reservation_id, waitlist_entry_id FROM table_holds
       WHERE organization_id = ? AND venue_id = ? AND id IN (${marks(holdIds)}) ORDER BY id FOR UPDATE`,
      [...org, ...holdIds],
    )
    : [[]]
  const foreignHold = holds.some((hold) =>
    (hold.reservation_id !== null && !reservationIds.includes(Number(hold.reservation_id)))
    || (hold.waitlist_entry_id !== null && !entryIds.includes(Number(hold.waitlist_entry_id))))
  const otherReservations = (await childIds(connection, actor, 'reservations', [['visit_id', visitIds]]))
    .filter((id) => !reservationIds.includes(id))
  if (
    foreignHold || otherReservations.length
    || (await childIds(connection, actor, 'visits', [['merged_into_visit_id', visitIds]])).length
    || entries.some((entry) => entry.reservation_id !== null && !reservationIds.includes(Number(entry.reservation_id)))
    || visits.some((visit) => visit !== seated && visit.end_reason !== 'ENTRY_ERROR')
  ) throw unusual()

  const allocationIds = await childIds(connection, actor, 'table_allocations', [['visit_id', visitIds], ['hold_id', holdIds]])
  const [allocations] = allocationIds.length
    ? await connection.execute<(RowDataPacket & { group_id: number | null; table_id: number; released_at: Date | null })[]>(
      `SELECT group_id, table_id, released_at FROM table_allocations
       WHERE organization_id = ? AND venue_id = ? AND id IN (${marks(allocationIds)}) ORDER BY id FOR UPDATE`,
      [...org, ...allocationIds],
    )
    : [[]]
  const tableIds = [...new Set(allocations.filter((row) => row.released_at === null).map((row) => Number(row.table_id)))]
  const [tables] = tableIds.length
    ? await connection.execute<(RowDataPacket & { code: string })[]>(
      `SELECT code FROM dining_tables WHERE organization_id = ? AND venue_id = ? AND id IN (${marks(tableIds)}) ORDER BY code`,
      [...org, ...tableIds],
    )
    : [[]]
  const callIds = await childIds(connection, actor, 'booking_call_logs', [
    ['reservation_id', reservationIds], ['visit_id', visitIds], ['waitlist_entry_id', entryIds],
  ])
  const turnIds = await childIds(connection, actor, 'table_turns', [['reservation_id', reservationIds], ['visit_id', visitIds]])

  // Khoá quán trước khi xóa: lệnh DELETE khoá cả khoảng trống ở các chỉ mục khoá ngoại, các giao dịch khác chờ ở đây.
  const changeSequence = await nextVenueChangeSequence(connection, actor)

  await deleteByIds(connection, actor, 'booking_call_logs', callIds)
  await deleteByIds(connection, actor, 'table_turns', turnIds)
  await deleteByIds(connection, actor, 'table_allocations', allocationIds)
  await deleteByIds(connection, actor, 'table_holds', holdIds)
  if (entryIds.length) {
    for (const table of ['waitlist_contact_attempts', 'waitlist_table_preferences']) {
      await connection.execute(
        `DELETE FROM ${table} WHERE organization_id = ? AND venue_id = ? AND entry_id IN (${marks(entryIds)})`, [...org, ...entryIds],
      )
    }
    await deleteByIds(connection, actor, 'waitlist_entries', entryIds)
  }
  if (reservation) {
    // Bảng nối không có cột quán; `reservation.id` đã khoá đúng quán ở trên.
    await connection.execute('DELETE FROM reservation_referrers WHERE reservation_id = ?', [reservation.id])
    await deleteByIds(connection, actor, 'reservations', reservationIds)
  }
  await deleteByIds(connection, actor, 'visits', visitIds)
  await dissolveUnusedGroups(connection, actor, allocations.map((row) => row.group_id))
  await deleteEntryLog(connection, actor, [
    ['reservation', reservationIds], ['visit', visitIds], ['waitlist_entry', entryIds],
  ])
  await eraseStoredResponses(connection, actor, reservationIds, visitIds, entryIds)
  for (const customer of customers) await deleteCustomerOfEntry(connection, actor, customer, origins, trace)

  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id,
       auth_session_id, action, entity_type, entity_id, changes, is_undoable)
     VALUES (?, ?, ?, 'USER', ?, ?, ?, 'ENTRY_PURGED', ?, ?, ?, 0)`,
    [
      ...org, changeSequence, actor.userId, actor.membershipId, actor.authSessionId ?? null,
      reservation ? 'reservation' : 'visit', reservation ? reservation.id : visitId,
      JSON.stringify([{ type: 'entry_purged', kind: reservation ? 'BOOKING' : 'VISIT', tableCodes: tables.map((table) => table.code) }]),
    ],
  )
  return { purged: true }
}

async function inTransaction<T>(existing: PoolConnection | undefined, run: (connection: PoolConnection) => Promise<T>): Promise<T> {
  if (existing) return run(existing)
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const result = await run(connection)
    await connection.commit()
    return result
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/** Xóa hẳn một booking chưa check-in, hoặc đã check-in mà khách còn ngồi (khi đó xóa cả lượt khách). */
export async function purgeBooking(
  actor: AuthenticatedActor, input: PurgeEntryInput, now = applicationNow(), transaction?: PoolConnection,
): Promise<PurgeResult> {
  return inTransaction(transaction, async (connection) => {
    const reservation = await lockReservation(connection, actor, input.id)
    if (!reservation) throw new AppError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đặt bàn.')
    if (Number(reservation.version) !== input.version) throw versionConflict()
    if (reservation.status !== 'BOOKED' && reservation.status !== 'CHECKED_IN') {
      throw notPurgeable('Booking này đã hủy hoặc đã đóng nên không xóa hẳn được.')
    }
    return purgeLockedEntry(connection, actor, reservation, reservation.visit_id === null ? null : Number(reservation.visit_id), now)
  })
}

/** Xóa hẳn một lượt khách còn ngồi: walk-in, khách từ bàn chờ, hoặc booking đã check-in (khi đó xóa cả booking). */
export async function purgeVisit(
  actor: AuthenticatedActor, input: PurgeEntryInput, now = applicationNow(), transaction?: PoolConnection,
): Promise<PurgeResult> {
  return inTransaction(transaction, async (connection) => {
    // Booking phải khoá trước lượt khách. Chưa khoá nên booking có thể đổi ngay sau đó: kiểm lại bên dưới.
    const [linkedId] = await selectIds(
      committedReadPool,
      'SELECT id FROM reservations WHERE organization_id = ? AND venue_id = ? AND visit_id = ?',
      [actor.organizationId, actor.venueId, input.id],
    )
    const reservation = linkedId === undefined ? null : await lockReservation(connection, actor, linkedId)
    if (linkedId !== undefined && Number(reservation?.visit_id) !== input.id) throw versionConflict()
    return purgeLockedEntry(connection, actor, reservation, input.id, now, input.version)
  })
}
