/**
 * Yêu cầu 22/12/2026 — khu Social cho khách đứng tại MID9. Bàn ảo và luật khoá: `tables/social-table.ts`.
 *
 * Trạng thái bật là trạng thái của chính bàn SOCIAL: ACTIVE là bật, RETIRED là tắt, chưa có dòng là chưa bật lần nào.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { phoneKeyRing } from '../bookings/booking.repository.js'
import { protectPhoneNumber } from '../bookings/phone-security.js'
import {
  assertSocialSupported, findActiveSocialTable, insertSocialAllocation, lockSocialTable, socialLabel, socialVisitSql, unpaidVisitSql,
} from '../tables/social-table.js'
import {
  enteredGuestName, fillMissingName, lockCustomer, renameNameOnlyCustomer, resolveCustomerIdentity,
} from '../visits/customer-identity.js'
import {
  guestMixAssignments, guestMixColumns, guestMixFromRow, guestMixPlaceholders, guestMixSelect, guestMixValues, sameGuestMix,
  type GuestMix, type GuestMixRow,
} from '../visits/guest-mix.js'
import { requireGuestMix } from '../visits/guest-rules.js'

export interface SocialGroupView {
  visitId: number
  version: number
  /** Số thứ tự nhóm trong ngày kinh doanh. */
  socialNo: number
  /** Tên khách; không tên thì `Khách lẻ #<socialNo>`. */
  label: string
  guestName: string | null
  /** Hồ sơ khách đang gắn; `null` là chưa gắn. */
  customerId: number | null
  partySize: number
  guestMix: GuestMix | null
  startedAt: string
  phoneLast3: string | null
  /** OPEN: còn món chưa lên bill hoặc bill chưa thu. PAID: có món và đã thu hết. NONE: chưa có món nào. */
  payment: 'NONE' | 'OPEN' | 'PAID'
}

export interface SocialView {
  tableId: number
  groupCount: number
  guestCount: number
  groups: SocialGroupView[]
}

type VenueScope = Pick<AuthenticatedActor, 'organizationId' | 'venueId'>

interface SocialGroupRow extends RowDataPacket, GuestMixRow {
  id: number
  version: number
  social_no: number
  guest_name: string | null
  customer_id: number | null
  guest_count: number
  started_at: Date
  phone_last3: string | null
  unpaid: number
  has_paid_bill: number
}

/** Các nhóm đang mở, đọc trong ảnh chụp dữ liệu của sơ đồ và theo cùng luật ngày với khách ngồi bàn. */
export async function readSocialView(
  connection: PoolConnection,
  actor: VenueScope,
  businessDate: string,
  currentBusinessDate: string,
): Promise<SocialView | null> {
  const tableId = await findActiveSocialTable(actor, connection)
  if (tableId === null) return null
  const [rows] = await connection.execute<SocialGroupRow[]>(
    `SELECT v.id, v.version, v.social_no, COALESCE(v.contact_name, c.display_name) AS guest_name, v.customer_id, v.guest_count,
       ${guestMixSelect((column) => `v.${column}`)}, v.started_at, c.phone_last3,
       ${unpaidVisitSql('v')} AS unpaid,
       EXISTS (SELECT 1 FROM bills AS pb
         WHERE pb.venue_id = v.venue_id AND pb.visit_id = v.id AND pb.status = 'PAID') AS has_paid_bill
     FROM table_allocations AS a
     JOIN visits AS v ON v.organization_id = a.organization_id AND v.venue_id = a.venue_id AND v.id = a.visit_id
     LEFT JOIN customers AS c ON c.organization_id = v.organization_id AND c.venue_id = v.venue_id AND c.id = v.customer_id
     WHERE a.organization_id = ? AND a.venue_id = ? AND a.table_id = ? AND a.kind = 'USAGE' AND a.released_at IS NULL
       AND v.ended_at IS NULL AND a.business_date <= ? AND (? <= ? OR a.business_date = ?)
     ORDER BY v.business_date, v.social_no`,
    [actor.organizationId, actor.venueId, tableId, businessDate, businessDate, currentBusinessDate, businessDate],
  )
  const groups = rows.map((row): SocialGroupView => ({
    visitId: Number(row.id),
    version: Number(row.version),
    socialNo: Number(row.social_no),
    label: socialLabel(row.guest_name, Number(row.social_no)),
    guestName: row.guest_name,
    customerId: row.customer_id === null ? null : Number(row.customer_id),
    partySize: Number(row.guest_count),
    guestMix: guestMixFromRow(row),
    startedAt: row.started_at.toISOString(),
    phoneLast3: row.phone_last3,
    payment: Number(row.unpaid) ? 'OPEN' : Number(row.has_paid_bill) ? 'PAID' : 'NONE',
  }))
  return { tableId, groupCount: groups.length, guestCount: groups.reduce((sum, group) => sum + group.partySize, 0), groups }
}

interface OperationEntry {
  action: string
  entityType: 'visit' | 'venue'
  entityId: number
  versionBefore: number | null
  versionAfter: number
  changes: unknown[]
}

/** Khoá quán và lấy số thay đổi kế tiếp. Luôn khoá sau lượt khách và bàn SOCIAL. */
async function lockVenue(connection: PoolConnection, actor: AuthenticatedActor): Promise<{ version: number; changeSeq: string }> {
  const [rows] = await connection.execute<(RowDataPacket & { version: number; change_seq: string })[]>(
    "SELECT version, change_seq FROM venues WHERE organization_id = ? AND id = ? AND status = 'ACTIVE' FOR UPDATE",
    [actor.organizationId, actor.venueId],
  )
  const venue = rows[0]
  if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  return { version: Number(venue.version), changeSeq: (BigInt(venue.change_seq) + 1n).toString() }
}

/** Tăng `venues.change_seq` để mọi máy tải lại sơ đồ, và ghi một dòng nhật ký không hoàn tác được. */
async function recordChange(
  connection: PoolConnection, actor: AuthenticatedActor, changeSeq: string, entry: OperationEntry,
): Promise<void> {
  await connection.execute(
    `UPDATE venues SET change_seq = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND id = ?`,
    [changeSeq, actor.organizationId, actor.venueId],
  )
  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
       action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
     VALUES (?, ?, ?, 'USER', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL', 0)`,
    [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId, actor.authSessionId ?? null,
      entry.action, entry.entityType, entry.entityId, entry.versionBefore, entry.versionAfter, JSON.stringify(entry.changes)],
  )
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

export interface CreateSocialGroupInput {
  guestName?: string
  phoneNumber?: string
  /** Khách cũ Lễ tân chạm chọn. */
  customerId?: number | null
  partySize: number
  guestMix: GuestMix | null
  businessDate: string
}

export async function createSocialGroup(
  actor: AuthenticatedActor, input: CreateSocialGroupInput, transaction?: PoolConnection,
): Promise<{ visitId: number }> {
  return inTransaction(transaction, async (connection) => {
    // Giữ bàn SOCIAL tới khi commit nên các máy thêm nhóm nối đuôi nhau; số thứ tự đọc từ dữ liệu đã commit là đúng.
    const table = await lockSocialTable(connection, actor)
    if (table?.status !== 'ACTIVE') throw new AppError(409, 'SOCIAL_DISABLED', 'Tính năng Khách đứng đang tắt.')
    // Như walk-in: chỉ có tên thì chưa gắn khách.
    const customerId = await resolveCustomerIdentity(connection, actor, {
      customerId: input.customerId,
      name: input.guestName,
      phone: input.phoneNumber ? protectPhoneNumber(input.phoneNumber, phoneKeyRing()) : null,
    })
    const { changeSeq } = await lockVenue(connection, actor)
    // Nhóm còn nợ từ hôm trước vẫn nằm trong danh sách: đếm tiếp sau số của nó để không có hai "Khách lẻ #1".
    const [numbers] = await committedReadPool.execute<(RowDataPacket & { next_no: number })[]>(
      `SELECT GREATEST(
         (SELECT COALESCE(MAX(social_no), 0) FROM visits
          WHERE organization_id = ? AND venue_id = ? AND business_date = ?),
         (SELECT COALESCE(MAX(v.social_no), 0) FROM table_allocations AS a
          JOIN visits AS v ON v.organization_id = a.organization_id AND v.venue_id = a.venue_id AND v.id = a.visit_id
          WHERE a.organization_id = ? AND a.venue_id = ? AND a.table_id = ? AND a.released_at IS NULL)
       ) + 1 AS next_no`,
      [actor.organizationId, actor.venueId, input.businessDate, actor.organizationId, actor.venueId, table.id],
    )
    const socialNo = Number(numbers[0]!.next_no)
    const [visit] = await connection.execute<ResultSetHeader>(
      `INSERT INTO visits
        (organization_id, venue_id, origin, customer_id, contact_name, guest_count, ${guestMixColumns},
         started_at, business_date, created_by_user_id, social_no)
       VALUES (?, ?, 'WALK_IN', ?, ?, ?, ${guestMixPlaceholders}, UTC_TIMESTAMP(3), ?, ?, ?)`,
      [actor.organizationId, actor.venueId, customerId, enteredGuestName(input.guestName), input.partySize,
        ...guestMixValues(input.guestMix), input.businessDate, actor.userId, socialNo],
    )
    const visitId = Number(visit.insertId)
    const allocationId = await insertSocialAllocation(connection, actor, {
      visitId, businessDate: input.businessDate, createdByUserId: actor.userId,
    })
    await recordChange(connection, actor, changeSeq, {
      action: 'SOCIAL_GROUP_CREATED', entityType: 'visit', entityId: visitId, versionBefore: null, versionAfter: 1,
      changes: [{ type: 'social_group_created', socialNo, allocationIds: [allocationId], partySize: input.partySize }],
    })
    return { visitId }
  })
}

export interface UpdateSocialGroupInput {
  visitId: number
  expectedVersion: number
  /** Vắng mặt là giữ tên cũ; `null` là bỏ tên. */
  guestName?: string | null
  partySize: number
  guestMix: GuestMix | null
  /** Quán bật nhóm khách: phải đủ quốc tịch. */
  requireGuestDetails?: boolean
}

export async function updateSocialGroup(
  actor: AuthenticatedActor, input: UpdateSocialGroupInput,
): Promise<{ visitId: number; version: number }> {
  return inTransaction(undefined, async (connection) => {
    await assertSocialSupported(connection, actor)
    const notFound = () => new AppError(404, 'SOCIAL_GROUP_NOT_FOUND', 'Không tìm thấy nhóm khách đứng này.')
    const [visits] = await connection.execute<(RowDataPacket & GuestMixRow & {
      version: number; ended_at: Date | null; contact_name: string | null; customer_id: number | null; guest_count: number
    })[]>(
      'SELECT * FROM visits WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE',
      [actor.organizationId, actor.venueId, input.visitId],
    )
    const visit = visits[0]
    if (!visit) throw notFound()
    // Hỏi sau khi đã khoá: nhóm vừa được chuyển sang bàn thật ở máy khác không còn là nhóm Social.
    const [social] = await connection.execute<RowDataPacket[]>(
      `SELECT 1 FROM visits AS v WHERE v.organization_id = ? AND v.venue_id = ? AND v.id = ? AND ${socialVisitSql('v')}`,
      [actor.organizationId, actor.venueId, input.visitId],
    )
    if (!social.length || await findActiveSocialTable(actor, connection) === null) throw notFound()
    if (visit.ended_at !== null) throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Nhóm này đã đóng.')
    if (Number(visit.version) !== input.expectedVersion) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Nhóm vừa được thay đổi trên máy khác. Vui lòng tải lại.')
    }
    if (input.requireGuestDetails) requireGuestMix(input.guestMix, guestMixFromRow(visit))
    // So với tên đang hiện: nhóm chỉ nhập SĐT thì hiện tên trên hồ sơ của số đó.
    const customer = visit.customer_id === null ? null : await lockCustomer(connection, actor, Number(visit.customer_id))
    const shownName = visit.contact_name ?? customer?.display_name ?? null
    const guestName = input.guestName === undefined ? shownName : enteredGuestName(input.guestName)
    const nameChanged = guestName !== shownName
    if (nameChanged && guestName === null && customer?.phone_hmac) {
      throw new AppError(400, 'INVALID_GUEST_NAME', 'Khách này đã lưu số điện thoại nên không bỏ trống tên được. Hãy nhập tên khác.')
    }
    const changedFields = [
      ...(nameChanged ? ['guestName'] : []),
      ...(input.partySize === Number(visit.guest_count) ? [] : ['partySize']),
      ...(sameGuestMix(input.guestMix, guestMixFromRow(visit)) ? [] : ['guestMix']),
    ]
    if (!changedFields.length) return { visitId: input.visitId, version: input.expectedVersion }
    // Hồ sơ khách đi theo tên như khi sửa booking: hồ sơ chỉ có tên thì đổi theo, bỏ tên thì gỡ ra; hồ sơ có SĐT giữ tên của nó,
    // chỉ được điền khi chưa có tên. Nhóm chưa có hồ sơ thì tên chỉ nằm trên lượt khách.
    const detached = nameChanged && guestName === null && customer !== null
    const renamed = nameChanged && guestName !== null && customer !== null && (customer.phone_hmac
      ? await fillMissingName(connection, actor, customer, guestName)
      : await renameNameOnlyCustomer(connection, actor, Number(customer.id), guestName))
    const customerId = customer === null || detached ? null : Number(customer.id)
    const version = input.expectedVersion + 1
    await connection.execute(
      `UPDATE visits SET customer_id = ?, contact_name = ?, guest_count = ?, ${guestMixAssignments}, version = ?,
         updated_at = UTC_TIMESTAMP(3)
       WHERE organization_id = ? AND venue_id = ? AND id = ?`,
      [customerId, nameChanged ? guestName : visit.contact_name, input.partySize, ...guestMixValues(input.guestMix), version, actor.organizationId, actor.venueId, input.visitId],
    )
    const { changeSeq } = await lockVenue(connection, actor)
    await recordChange(connection, actor, changeSeq, {
      action: 'SOCIAL_GROUP_UPDATED', entityType: 'visit', entityId: input.visitId,
      versionBefore: input.expectedVersion, versionAfter: version,
      changes: [
        { type: 'social_group_updated', changedFields },
        // Chỉ mã hồ sơ: xóa hẳn nhóm nhập nhầm đọc dòng này, như với booking (`traceCustomers`).
        ...(renamed || detached
          ? [{
              type: 'booking_customer', customerId, created: false,
              replacedCustomerId: detached ? Number(customer.id) : null, renamed,
            }]
          : []),
      ],
    })
    return { visitId: input.visitId, version }
  })
}

/**
 * Lần bật đầu tiên: khu và bàn SOCIAL. Sức chứa chỉ để thoả ràng buộc cột, không giới hạn số khách. Quán đã có khu hoặc
 * bàn thật mang mã này thì từ chối, không dùng nhờ.
 */
async function createSocialTable(connection: PoolConnection, actor: AuthenticatedActor): Promise<void> {
  try {
    const [zone] = await connection.execute<ResultSetHeader>(
      "INSERT INTO zones (organization_id, venue_id, code, name, is_bookable, sort_order) VALUES (?, ?, 'SOCIAL', 'Social', 0, 999)",
      [actor.organizationId, actor.venueId],
    )
    await connection.execute(
      `INSERT INTO dining_tables (organization_id, venue_id, zone_id, code, display_name, kind, capacity)
       VALUES (?, ?, ?, 'SOCIAL', 'Social', 'SOCIAL', 50)`,
      [actor.organizationId, actor.venueId, zone.insertId],
    )
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ER_DUP_ENTRY') throw error
    throw new AppError(409, 'SOCIAL_CODE_IN_USE', 'Quán đã có khu hoặc bàn mang mã SOCIAL. Đổi mã đó rồi mới bật được Khách đứng.')
  }
}

export async function setSocialEnabled(actor: AuthenticatedActor, enabled: boolean): Promise<void> {
  await inTransaction(undefined, async (connection) => {
    await assertSocialSupported(connection, actor)
    // Chưa có bàn thì khoá quán trước rồi tìm lại: hai máy cùng bật lần đầu chỉ tạo một bàn.
    const [known] = await committedReadPool.execute<RowDataPacket[]>(
      "SELECT id FROM dining_tables WHERE organization_id = ? AND venue_id = ? AND code = 'SOCIAL' AND kind = 'SOCIAL'",
      [actor.organizationId, actor.venueId],
    )
    if (!known.length) await lockVenue(connection, actor)
    const table = await lockSocialTable(connection, actor)
    if ((table?.status === 'ACTIVE') === enabled) return
    const venue = await lockVenue(connection, actor)
    if (!table) {
      await createSocialTable(connection, actor)
    } else {
      if (!enabled) {
        const [open] = await committedReadPool.execute<RowDataPacket[]>(
          'SELECT 1 FROM table_allocations WHERE venue_id = ? AND table_id = ? AND released_at IS NULL LIMIT 1',
          [actor.venueId, table.id],
        )
        if (open.length) {
          throw new AppError(409, 'SOCIAL_HAS_OPEN_GROUPS', 'Khu Khách đứng còn nhóm đang mở. Đóng hoặc chuyển hết nhóm rồi mới tắt được.')
        }
      }
      await connection.execute(
        'UPDATE dining_tables SET status = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE venue_id = ? AND id = ?',
        [enabled ? 'ACTIVE' : 'RETIRED', actor.venueId, table.id],
      )
    }
    await recordChange(connection, actor, venue.changeSeq, {
      action: 'VENUE_SETTINGS_UPDATED', entityType: 'venue', entityId: actor.venueId,
      versionBefore: venue.version, versionAfter: venue.version + 1,
      changes: [{ type: 'social_enabled', before: !enabled, value: enabled }],
    })
  })
}
