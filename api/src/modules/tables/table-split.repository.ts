/**
 * BA-021 — Split (Tách bàn).
 *
 * US-04 (20/10) approves Split as an operation of its own with its own button,
 * and the client contract already in this repository defines its semantics:
 * keep the chosen tables with the party and release every other table of the
 * group with reason SPLIT. Splitting dissolves the group identity; the kept
 * tables are re-allocated, and if two or more are kept they form a new group
 * with a freshly assigned symbol.
 *
 * Allocation history is append-only: nothing is deleted, released rows stay.
 * Lock order matches the merge path (owner entity, then allocations, then the
 * group, then the venue) so Split and Merge cannot deadlock against each other.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { createTableGroup } from './table-group.repository.js'
import { ensureDayPlan, lockTableRows } from './table-layout-group.repository.js'

export interface SplitTableGroupInput {
  groupId: number
  /** Tables that stay with the party. Every other table of the group is released. */
  keepTableIds: number[]
  /** All tables shown for this owner when the operator chose which to release. */
  expectedTableIds?: number[]
  owner?: { kind: 'VISIT' | 'HOLD'; id: number }
  /**
   * Module Phục vụ 1 — người gọi chỉ có `visit.split`, không có
   * `table.group.manage`.
   *
   * `visit.split` là quyền tách một ĐOÀN KHÁCH ĐANG NGỒI; `table.group.manage`
   * là quyền xếp mặt bằng, kể cả trên cụm bàn chưa có ai. Route này nhận cả
   * hai permission, nên nếu không có cờ này thì một tài khoản Phục vụ sẽ tách
   * được cả cụm đang trống hoặc cụm chỉ đang giữ cho booking chưa tới — tức là
   * sắp xếp mặt bằng bằng đúng quyền mà biên bản KHÔNG cấp cho họ.
   *
   * Kiểm ở đây, sau khi đã lock chủ sở hữu, chứ không kiểm ở route: giữa lúc
   * route đọc trạng thái và lúc transaction này ghi, khách có thể đã rời bàn.
   */
  requireSeatedVisit?: boolean
}

/** Mirrors the client MutationResult contract, plus the split-specific detail. */
export interface SplitTableGroupResult {
  operationId: number
  changeSeq: number
  summary: string
  undoable: false
  splitGroupId: number
  group: { id: number; symbolNo: number; tableIds: number[] } | null
  keptTableIds: number[]
  releasedTableIds: number[]
  owner: { kind: 'VISIT' | 'HOLD'; id: number; version: number }
}

interface GroupRow extends RowDataPacket {
  id: number
  origin: 'CLAIM' | 'LAYOUT'
  business_date: Date | string
  day_business_date?: Date | string | null
  symbol_no: number
  dissolved_at: Date | null
}

interface GroupAllocationRow extends RowDataPacket {
  id: number
  table_id: number
  table_code: string
  table_capacity: number
  kind: 'HOLD' | 'USAGE'
  hold_id: number | null
  visit_id: number | null
  business_date: Date | string
  session_no: number
}

function dateOnly(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

async function nextVenueChangeSequence(connection: PoolConnection, actor: AuthenticatedActor): Promise<string> {
  const [rows] = await connection.execute<(RowDataPacket & { change_seq: string })[]>(
    'SELECT change_seq FROM venues WHERE organization_id = ? AND id = ? FOR UPDATE',
    [actor.organizationId, actor.venueId],
  )
  if (!rows[0]) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  const next = (BigInt(rows[0].change_seq) + 1n).toString()
  await connection.execute(
    `UPDATE venues SET change_seq = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE organization_id = ? AND id = ?`,
    [next, actor.organizationId, actor.venueId],
  )
  return next
}

/** Read table metadata without taking locks on dining_tables. */
async function groupAllocations(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  groupId: number,
): Promise<GroupAllocationRow[]> {
  const [rows] = await connection.execute<GroupAllocationRow[]>(
    `SELECT a.id, a.table_id, dt.code AS table_code, dt.capacity AS table_capacity,
            a.kind, a.hold_id, a.visit_id, a.business_date, a.session_no
     FROM table_allocations AS a
     JOIN dining_tables AS dt ON dt.venue_id = a.venue_id AND dt.id = a.table_id
     WHERE a.organization_id = ? AND a.venue_id = ? AND a.group_id = ? AND a.released_at IS NULL
     ORDER BY a.table_id, a.id`,
    [actor.organizationId, actor.venueId, groupId],
  )
  return rows
}

interface SplitOwner {
  kind: 'VISIT' | 'HOLD'
  id: number
  version: number
  /** visits.guest_count, or the reservation party_size behind a hold. */
  guestCount: number
}

async function lockOwner(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  allocation: GroupAllocationRow,
): Promise<SplitOwner> {
  if (allocation.kind === 'USAGE') {
    const visitId = Number(allocation.visit_id)
    const [visits] = await connection.execute<(RowDataPacket & {
      version: number; ended_at: Date | null; guest_count: number
    })[]>(
      `SELECT version, ended_at, guest_count FROM visits
       WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, visitId],
    )
    const visit = visits[0]
    if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt khách.')
    if (visit.ended_at) throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Lượt khách đã kết thúc.')
    return { kind: 'VISIT', id: visitId, version: Number(visit.version), guestCount: Number(visit.guest_count) }
  }
  const holdId = Number(allocation.hold_id)
  const [holds] = await connection.execute<(RowDataPacket & {
    version: number; status: string; party_size: number | null
  })[]>(
    `SELECT h.version, h.status, r.party_size FROM table_holds AS h
     LEFT JOIN reservations AS r ON r.organization_id = h.organization_id
       AND r.venue_id = h.venue_id AND r.id = h.reservation_id
     WHERE h.organization_id = ? AND h.venue_id = ? AND h.id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId, holdId],
  )
  const hold = holds[0]
  if (!hold) throw new AppError(404, 'HOLD_NOT_FOUND', 'Không tìm thấy lượt giữ bàn.')
  if (hold.status !== 'ACTIVE') throw new AppError(409, 'HOLD_NOT_ACTIVE', 'Lượt giữ bàn không còn hiệu lực.')
  return { kind: 'HOLD', id: holdId, version: Number(hold.version), guestCount: Number(hold.party_size ?? 0) }
}

/**
 * Cụm mà Tách bàn (khách đang ngồi) thật sự sửa. Cụm LAYOUT mặc định: đổi sang bản chép trên sơ đồ ngày của
 * lượt khách / lượt giữ (tạo sơ đồ ngày đó nếu chưa có). Cụm của một ngày hoặc cụm CLAIM: giữ nguyên.
 */
async function dayGroupForSplit(connection: PoolConnection, actor: AuthenticatedActor, groupId: number, day: string, probeId: number, ownersOnDay: number): Promise<number> {
  const [groups] = await connection.execute<(RowDataPacket & { origin: string; day_business_date: Date | string | null })[]>(
    `SELECT origin, day_business_date FROM table_groups WHERE organization_id = ? AND venue_id = ? AND id = ?`,
    [actor.organizationId, actor.venueId, groupId],
  )
  const group = groups[0]
  if (!group || group.origin !== 'LAYOUT' || group.day_business_date !== null || ownersOnDay > 1) return groupId
  await ensureDayPlan(connection, actor, day)
  const [copies] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM table_groups
     WHERE organization_id = ? AND venue_id = ? AND day_business_date = ? AND day_source_group_id = ?
       AND dissolved_at IS NULL AND id = (SELECT group_id FROM table_allocations WHERE id = ? AND released_at IS NULL)
     ORDER BY id DESC LIMIT 1`,
    [actor.organizationId, actor.venueId, day, groupId, probeId],
  )
  // Ngày đó đã có sơ đồ riêng từ trước mà lượt này vẫn trỏ cụm mặc định (dữ liệu cũ): tách như trước.
  return copies[0] ? Number(copies[0].id) : groupId
}

export async function splitTableGroup(
  actor: AuthenticatedActor,
  input: SplitTableGroupInput,
  transaction?: PoolConnection,
): Promise<SplitTableGroupResult> {
  const keep = [...new Set(input.keepTableIds)].sort((a, b) => a - b)
  if (!keep.length) {
    throw new AppError(400, 'SPLIT_REQUIRES_KEPT_TABLE',
      'Giữ lại ít nhất một bàn cho đoàn khách. Muốn trả hết bàn hãy dùng Nhả bàn.')
  }
  if (keep.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new AppError(400, 'INVALID_TABLE_ID', 'Mã bàn không hợp lệ.')
  }

  // SPL-03: when BA-002 supplies the idempotency transaction, the compensation
  // shares it so the committed response and this mutation land together.
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()

    // 13/12/2026 (mỗi ngày một sơ đồ cụm): tách cụm mặc định đang có khách chỉ sửa sơ đồ của ngày
    // lượt khách đó — chép sơ đồ ngày đó ra (ensureDayPlan chuyển luôn lượt khách sang bản chép) rồi tách
    // trên bản chép, để các ngày khác vẫn giữ cụm.
    // Discovery only: find the owning entity so the locks below are taken in the
    // same order the merge path uses. Everything is re-validated after locking.
    const allProbe = await groupAllocations(connection, actor, input.groupId)
    if (!allProbe.length) throw new AppError(404, 'GROUP_NOT_FOUND', 'Nhóm ghép không còn tồn tại.')
    const ownerKey = (row: GroupAllocationRow) => `${row.kind === 'USAGE' ? 'VISIT' : 'HOLD'}:${row.visit_id ?? row.hold_id}`
    const owners = new Set(allProbe.map(ownerKey))
    if (!input.owner && owners.size > 1) {
      throw new AppError(409, 'GROUP_STATE_INCONSISTENT', 'Nhóm ghép đang thuộc nhiều chủ sở hữu.')
    }
    const key = input.owner ? `${input.owner.kind}:${input.owner.id}` : ownerKey(allProbe[0]!)
    const probe = allProbe.filter((row) => ownerKey(row) === key)
    if (!probe.length) throw new AppError(404, 'GROUP_NOT_FOUND', 'Nhóm ghép không còn tồn tại.')
    // A shared group must stay intact, including its default/day identity and other owners' allocations.
    const originalGroupId = input.groupId
    const targetDay = dateOnly(probe[0]!.business_date)
    const ownersOnDay = new Set(allProbe.filter((row) => dateOnly(row.business_date) === targetDay).map(ownerKey))
    input = { ...input, groupId: await dayGroupForSplit(connection, actor, input.groupId, targetDay, probe[0]!.id, ownersOnDay.size) }

    const owner = await lockOwner(connection, actor, probe[0]!)
    if (input.requireSeatedVisit === true && owner.kind !== 'VISIT') {
      throw new AppError(403, 'SPLIT_REQUIRES_SEATED_VISIT',
        'Chỉ tách được cụm bàn đang có khách. Cụm bàn trống hoặc đang giữ cho booking do Lễ tân sắp xếp.')
    }
    // Khoá bàn của cụm trước khi đổi cụm, như mọi lệnh sửa cụm: máy khác đang đặt phiên sau trên cụm này thì
    // hoặc ghi xong trước (cụm được giữ lại), hoặc chờ rồi thấy cụm đã tan (resolveLayoutExpansion).
    // Thứ tự chung của mọi lệnh: bàn trước, chỗ ngồi / chỗ giữ sau. Đảo lại thì hai máy kẹt nhau.
    const [memberRows] = await connection.execute<(RowDataPacket & { table_id: number })[]>(
      `SELECT table_id FROM table_group_members
       WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND left_at IS NULL`,
      [actor.organizationId, actor.venueId, input.groupId],
    )
    await lockTableRows(connection, actor, [...probe, ...memberRows].map((row) => Number(row.table_id)))
    // Lock the owner's full current set, including rows added after the initial read.
    const ownerColumn = owner.kind === 'VISIT' ? 'visit_id' : 'hold_id'
    const ownerIndex = owner.kind === 'VISIT' ? 'ix_alloc_visit' : 'ix_alloc_hold'
    const [allocations] = await connection.execute<(GroupAllocationRow & { group_id: number | null })[]>(
      `SELECT id, table_id, group_id, kind, hold_id, visit_id, business_date, session_no
       FROM table_allocations FORCE INDEX (${ownerIndex})
       WHERE organization_id = ? AND venue_id = ? AND ${ownerColumn} = ? AND released_at IS NULL
       ORDER BY table_id, id FOR UPDATE`,
      [actor.organizationId, actor.venueId, owner.id],
    )
    if (allocations.length !== probe.length
      || allocations.some((row, index) => row.id !== probe[index]!.id || String(row.group_id) !== String(input.groupId))) {
      throw new AppError(409, 'GROUP_STATE_CHANGED', 'Nhóm ghép vừa được thay đổi, hãy tải lại sơ đồ.')
    }
    const [groups] = await connection.execute<GroupRow[]>(
      `SELECT id, origin, business_date, day_business_date, symbol_no, dissolved_at FROM table_groups
       WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE`,
      [actor.organizationId, actor.venueId, input.groupId],
    )
    const group = groups[0]
    if (!group || group.dissolved_at !== null) {
      throw new AppError(404, 'GROUP_NOT_FOUND', 'Nhóm ghép không còn tồn tại.')
    }

    const allAllocations = await groupAllocations(connection, actor, input.groupId)
    let shared = allAllocations.some((row) => ownerKey(row) !== key)
    if (!shared && originalGroupId === input.groupId) {
      // The idempotency transaction may have an old REPEATABLE READ snapshot.
      // Read committed additions without locking other owners. A new day copy
      // is still private to this transaction and was checked above.
      // Separate pool: this command already holds a databasePool connection.
      const [others] = await committedReadPool.execute<RowDataPacket[]>(
        `SELECT 1 FROM table_allocations
         WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND released_at IS NULL
           AND NOT (${ownerColumn} <=> ?) LIMIT 1`,
        [actor.organizationId, actor.venueId, input.groupId, owner.id],
      )
      shared = others.length > 0
    }
    if (shared && (!input.owner || originalGroupId !== input.groupId)) {
      throw new AppError(409, 'GROUP_STATE_INCONSISTENT', 'Nhóm ghép đang thuộc nhiều chủ sở hữu.')
    }
    if (!shared && ownersOnDay.size > 1) {
      throw new AppError(409, 'GROUP_STATE_CHANGED', 'Nhóm ghép vừa được thay đổi, hãy tải lại sơ đồ.')
    }

    const groupTableIds = allocations.map((row) => Number(row.table_id))
    // A second merge can keep the same group ID. Never release newly added tables by omission.
    if (input.expectedTableIds) {
      const expected = new Set(input.expectedTableIds)
      if (expected.size !== groupTableIds.length || groupTableIds.some((id) => !expected.has(id))) {
        throw new AppError(409, 'GROUP_STATE_CHANGED', 'Nhóm ghép vừa được thay đổi, hãy tải lại sơ đồ.')
      }
    }
    if (keep.some((id) => !groupTableIds.includes(id))) {
      throw new AppError(409, 'SPLIT_TABLE_NOT_IN_GROUP', 'Bàn giữ lại không thuộc nhóm ghép.')
    }

    const businessDate = dateOnly(allocations[0]!.business_date)
    const released = groupTableIds.filter((id) => !keep.includes(id))

    // SPL-02 (PO 07/11/2026): a Split must actually release a table. Keeping the
    // whole group is not a Split; it would only churn the group symbol.
    if (!released.length) {
      throw new AppError(409, 'SPLIT_RELEASES_NO_TABLE',
        'Tách bàn phải nhả ít nhất một bàn. Nhóm ghép giữ nguyên.')
    }
    // SPL-01 (PO 07/11/2026) từng chặn khi bàn giữ lại ít chỗ hơn số khách. Fix 13/12/2026: sức
    // chứa chỉ để tham khảo, không chặn (table-capacity.ts) — gán bàn, ghép bàn, walk-in đều đã
    // theo luật đó, riêng Tách bàn còn sót. Ghế quầy có sức chứa cứng 1 nên khách 2 người ngồi
    // 2 ghế không bao giờ tách được về 1 ghế.

    // Release every allocation of the group, then re-allocate the kept tables.
    // Released rows are kept, so usage history survives the split.
    await connection.execute(
      `UPDATE table_allocations FORCE INDEX (PRIMARY)
       SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason = 'SPLIT'
       WHERE organization_id = ? AND venue_id = ? AND released_at IS NULL
         AND id IN (${allocations.map(() => '?').join(',')})`,
      [actor.userId, actor.organizationId, actor.venueId, ...allocations.map((row) => Number(row.id))],
    )
    const preserveGroup = shared || (group.origin === 'LAYOUT' && group.day_business_date === null)
    if (!preserveGroup) await connection.execute(
      `UPDATE table_groups SET dissolved_at = UTC_TIMESTAMP(3), dissolved_by_user_id = ?,
         version = version + 1
       WHERE organization_id = ? AND venue_id = ? AND id = ? AND dissolved_at IS NULL`,
      [actor.userId, actor.organizationId, actor.venueId, input.groupId],
    )
    // C1: releasing tables out of a LAYOUT cluster reshapes the floor, so the
    // cluster's membership ends with it. The kept tables, if still two or more,
    // form a new LAYOUT cluster, which keeps "a cluster is always used whole".
    const isLayout = group.origin === 'LAYOUT' && !preserveGroup
    if (isLayout) {
      await connection.execute(
        `UPDATE table_group_members
         SET left_at = UTC_TIMESTAMP(3), left_by_user_id = ?, left_reason = 'SPLIT'
         WHERE organization_id = ? AND venue_id = ? AND group_id = ? AND left_at IS NULL`,
        [actor.userId, actor.organizationId, actor.venueId, input.groupId],
      )
    }

    const layoutDay = group.day_business_date == null ? null : dateOnly(group.day_business_date)
    const newGroup = keep.length > 1
      ? await createTableGroup(connection, actor, isLayout
        ? { origin: 'LAYOUT', ...(layoutDay ? { dayBusinessDate: layoutDay } : {}) }
        : { businessDate })
      : null
    if (newGroup && isLayout) {
      for (const tableId of keep) {
        await connection.execute(
          `INSERT INTO table_group_members
            (organization_id, venue_id, group_id, day_business_date, table_id, joined_at, joined_by_user_id)
           VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?)`,
          [actor.organizationId, actor.venueId, newGroup.id, layoutDay, tableId, actor.userId],
        )
      }
    }
    for (const tableId of keep) {
      const source = allocations.find((row) => Number(row.table_id) === tableId)!
      await connection.execute(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, hold_id, visit_id, group_id,
           starts_at, business_date, session_no, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?, ?, ?)`,
        [actor.organizationId, actor.venueId, tableId, source.kind,
          source.hold_id === null ? null : Number(source.hold_id),
          source.visit_id === null ? null : Number(source.visit_id),
          newGroup?.id ?? null, dateOnly(source.business_date), Number(source.session_no), actor.userId],
      )
    }

    const nextVersion = owner.version + 1
    if (owner.kind === 'VISIT') {
      await connection.execute(
        `UPDATE visits SET version = version + 1, updated_at = UTC_TIMESTAMP(3)
         WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ?`,
        [actor.organizationId, actor.venueId, owner.id, owner.version],
      )
    } else {
      await connection.execute(
        `UPDATE table_holds SET version = version + 1
         WHERE organization_id = ? AND venue_id = ? AND id = ? AND version = ?`,
        [actor.organizationId, actor.venueId, owner.id, owner.version],
      )
    }

    const changeSeq = await nextVenueChangeSequence(connection, actor)
    // is_undoable = 0: BA-020 cannot compensate a Split yet, so the audit row
    // must not claim that it can. Undo therefore fails closed with NOT_UNDOABLE.
    const [logged] = await connection.execute<ResultSetHeader>(
      `INSERT INTO operation_log
        (organization_id, venue_id, change_seq, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
         action, entity_type, entity_id, entity_version_before, entity_version_after, changes, reason_code, is_undoable)
       VALUES (?, ?, ?, 'USER', ?, ?, ?, 'TABLES_SPLIT', 'table_group', ?, ?, ?, CAST(? AS JSON), 'MANUAL', 0)`,
      [actor.organizationId, actor.venueId, changeSeq, actor.userId, actor.membershipId,
        actor.authSessionId ?? null, input.groupId, owner.version, nextVersion,
        JSON.stringify([{
          type: 'table_group_split',
          groupId: input.groupId,
          symbolNo: Number(group.symbol_no),
          previousTableIds: groupTableIds,
          keptTableIds: keep,
          releasedTableIds: released,
          newGroupId: newGroup?.id ?? null,
          owner: { kind: owner.kind, id: owner.id },
        }])],
    )

    const codes = (ids: number[]): string => ids
      .map((id) => probe.find((row) => Number(row.table_id) === id)?.table_code ?? String(id))
      .join(', ')
    const summary = released.length
      ? `Đã tách nhóm bàn, giữ ${codes(keep)} và nhả ${codes(released)}.`
      : `Đã bỏ ký hiệu ghép, giữ ${codes(keep)}.`

    if (ownsTransaction) await connection.commit()
    return {
      operationId: logged.insertId,
      changeSeq: Number(changeSeq),
      summary,
      undoable: false,
      splitGroupId: input.groupId,
      group: newGroup ? { ...newGroup, tableIds: keep } : null,
      keptTableIds: keep,
      releasedTableIds: released,
      owner: { ...owner, version: nextVersion },
    }
  } catch (error) {
    if (ownsTransaction) await connection.rollback()
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}
