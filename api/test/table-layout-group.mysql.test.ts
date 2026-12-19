/**
 * C1 — cụm bàn (layout cluster) independent of booking and visit.
 *
 * AC01 merge, AC02 split, AC03 lifecycle, AC04 capacity, AC05 permission and
 * spare tables, AC06 data safety and concurrency, AC07 the cross-zone flag,
 * AC10 regression of the older CLAIM grouping.
 *
 * AC08 (layout UI) and AC09 (the browser's SSE client) are covered on the web
 * side; what the server owes them is asserted here: the floor projection carries
 * an empty cluster with its code, members, seats and version, and the stream
 * cursor moves exactly once per committed mutation.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { AppError } from '../src/errors/app-error.js'
import {
  assignBookingTables,
  checkInBooking,
  closeBooking,
  createAndAssignBooking,
  createBooking,
  createWalkIn,
} from '../src/modules/bookings/booking.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import {
  addLayoutGroupMembers,
  createLayoutGroup,
  dissolveLayoutGroup,
  getLayoutGroup,
  listLayoutGroups,
  removeLayoutGroupMembers,
} from '../src/modules/tables/table-layout-group.repository.js'
import { listTableTurns, summarizeTableTurns } from '../src/modules/visits/table-turn.repository.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { runBusinessDayEndSweep } from '../src/modules/visits/business-day.worker.js'
import {
  actor,
  businessDate,
  clearFixture,
  initializeFixture,
  login,
  resetFixture,
  tableId,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

/** A1 comes from the fixture; these are B3/B4/B5 plus a spare and a second zone. */
const b3 = 9830
const b4 = 9831
const b5 = 9832
const spare = 9833
const otherZoneTable = 9834
const otherZoneId = 9835
/** Inside the fixture business date, which check-in requires. */
const checkInNow = new Date(`${businessDate}T21:30:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 24_001 }

async function addTables(): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y)
     VALUES
      (?, ?, ?, ?, 'B3', 'B3', 'TABLE', 4, 0, 10, 20),
      (?, ?, ?, ?, 'B4', 'B4', 'TABLE', 4, 0, 20, 20),
      (?, ?, ?, ?, 'B5', 'B5', 'TABLE', 4, 0, 30, 20),
      (?, ?, ?, ?, 'SP1', 'SP1', 'TABLE', 2, 1, 40, 20)`,
    [
      b3, actor.organizationId, actor.venueId, tableId,
      b4, actor.organizationId, actor.venueId, tableId,
      b5, actor.organizationId, actor.venueId, tableId,
      spare, actor.organizationId, actor.venueId, tableId,
    ],
  )
  await databasePool.execute(
    "INSERT INTO zones (id, organization_id, venue_id, code, name) VALUES (?, ?, ?, 'C', 'C')",
    [otherZoneId, actor.organizationId, actor.venueId],
  )
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES (?, ?, ?, ?, 'C1', 'C1', 'TABLE', 6, 50, 20)`,
    [otherZoneTable, actor.organizationId, actor.venueId, otherZoneId],
  )
}

async function groupRow(groupId: number): Promise<{
  origin: string
  dissolvedAt: Date | null
  version: number
  symbolNo: number
} | null> {
  const [rows] = await databasePool.execute<(RowDataPacket & {
    origin: string; dissolved_at: Date | null; version: number; symbol_no: number
  })[]>('SELECT origin, dissolved_at, version, symbol_no FROM table_groups WHERE id = ?', [groupId])
  const row = rows[0]
  return row
    ? { origin: row.origin, dissolvedAt: row.dissolved_at, version: Number(row.version), symbolNo: Number(row.symbol_no) }
    : null
}

async function activeMemberTableIds(groupId: number): Promise<number[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number })[]>(
    'SELECT table_id FROM table_group_members WHERE group_id = ? AND left_at IS NULL ORDER BY table_id',
    [groupId],
  )
  return rows.map((row) => Number(row.table_id))
}

async function memberHistoryCount(groupId: number): Promise<number> {
  const [rows] = await databasePool.execute<(RowDataPacket & { total: number })[]>(
    'SELECT COUNT(*) AS total FROM table_group_members WHERE group_id = ?',
    [groupId],
  )
  return Number(rows[0]?.total ?? 0)
}

async function venueChangeSeq(): Promise<bigint> {
  const [rows] = await databasePool.execute<(RowDataPacket & { change_seq: string })[]>(
    'SELECT change_seq FROM venues WHERE organization_id = ? AND id = ?',
    [actor.organizationId, actor.venueId],
  )
  return BigInt(rows[0]!.change_seq)
}

async function auditChanges(action: string): Promise<Record<string, unknown>> {
  const [rows] = await databasePool.execute<(RowDataPacket & { changes: unknown })[]>(
    'SELECT changes FROM operation_log WHERE action = ? ORDER BY id DESC LIMIT 1',
    [action],
  )
  const raw = rows[0]?.changes
  const decoded: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
  return (Array.isArray(decoded) ? decoded[0] : decoded) as Record<string, unknown>
}

function bookingInput(name: string, partySize = 4) {
  return {
    guestName: name,
    partySize,
    expectedAt: `${businessDate}T21:00:00+07:00`,
    businessDate,
    sourceCode: 'HOTLINE' as const,
  }
}

mysqlDescribe('C1 layout table groups', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTables()
  })
  afterAll(clearFixture)

  /* ---------------- AC01: merge ---------------- */

  it('AC01 merges B3+B4+B5 with no guest details and reports the real total capacity', async () => {
    const before = await venueChangeSeq()
    const outcome = await createLayoutGroup(deviceActor, { tableCodes: ['B3', 'B4', 'B5'] })

    expect(outcome.group.groupId).toBeGreaterThan(0)
    expect(outcome.group.groupCode).toBe(`TG-${outcome.group.groupId}`)
    expect(outcome.group.status).toBe('ACTIVE')
    expect(outcome.group.tableCodes).toEqual(['B3', 'B4', 'B5'])
    expect(outcome.group.tableIds).toEqual([b3, b4, b5])
    // 4 + 4 + 4, summed from dining_tables, never a constant.
    expect(outcome.group.totalCapacity).toBe(12)
    expect(outcome.group.inUseBy).toBeNull()
    expect(await activeMemberTableIds(outcome.group.groupId)).toEqual([b3, b4, b5])
    expect((await groupRow(outcome.group.groupId))?.origin).toBe('LAYOUT')
    // One committed mutation, one cursor step: what the SSE stream publishes.
    expect(await venueChangeSeq()).toBe(before + 1n)
  })

  it('AC01 accepts table ids as well as codes and needs no name, phone or party size', async () => {
    const outcome = await createLayoutGroup(deviceActor, { tableIds: [b4, b3] })
    expect(outcome.group.tableIds).toEqual([b3, b4])
    expect(outcome.group.totalCapacity).toBe(8)
    const [reservations] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM reservations')
    const [visits] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM visits')
    expect(reservations).toHaveLength(0)
    expect(visits).toHaveLength(0)
  })

  it('AC01 refuses one table, a repeated code and an unknown code', async () => {
    await expect(createLayoutGroup(deviceActor, { tableCodes: ['B3'] }))
      .rejects.toMatchObject({ code: 'MERGE_REQUIRES_MULTIPLE_TABLES', status: 400 })
    await expect(createLayoutGroup(deviceActor, { tableCodes: ['B3', 'B3'] }))
      .rejects.toMatchObject({ code: 'DUPLICATE_TABLE_CODE', status: 400 })
    await expect(createLayoutGroup(deviceActor, { tableIds: [b3, b3, b4] }))
      .rejects.toMatchObject({ code: 'DUPLICATE_TABLE_CODE', status: 400 })
    await expect(createLayoutGroup(deviceActor, { tableCodes: ['B3', 'NOPE'] }))
      .rejects.toMatchObject({ code: 'TABLE_NOT_FOUND', status: 400 })
    const [groups] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM table_groups')
    expect(groups).toHaveLength(0)
  })

  it('AC01/AC06 refuses a table that already belongs to another active cluster', async () => {
    const first = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    await expect(createLayoutGroup(deviceActor, { tableIds: [b4, b5] }))
      .rejects.toMatchObject({ code: 'TABLE_ALREADY_GROUPED', status: 409 })
    // The refusal changed nothing: the first cluster is intact and B5 is free.
    expect(await activeMemberTableIds(first.group.groupId)).toEqual([b3, b4])
    const [members] = await databasePool.execute<RowDataPacket[]>(
      'SELECT id FROM table_group_members WHERE table_id = ? AND left_at IS NULL', [b5],
    )
    expect(members).toHaveLength(0)
  })

  it('AC01 adds a table to a live cluster without dissolving it', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    const added = await addLayoutGroupMembers(deviceActor, {
      groupId: created.group.groupId,
      version: created.group.version,
      tableCodes: ['B5'],
    })
    expect(added.group.groupId).toBe(created.group.groupId)
    expect(added.group.tableIds).toEqual([b3, b4, b5])
    expect(added.group.totalCapacity).toBe(12)
    expect(added.group.version).toBe(created.group.version + 1)
    expect((await groupRow(created.group.groupId))?.dissolvedAt).toBeNull()
  })

  describe('13/12/2026: gộp hai cụm đã ghép thành một cụm', () => {
    const b6 = 9839
    beforeEach(async () => {
      await databasePool.execute(
        `INSERT INTO dining_tables
          (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y)
         VALUES (?, ?, ?, ?, 'B6', 'B6', 'TABLE', 4, 0, 60, 20)`,
        [b6, actor.organizationId, actor.venueId, tableId],
      )
    })

    it('cụm được thả lên giữ mã cụm, cụm kia giải tán trong cùng giao dịch', async () => {
      const target = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
      const absorbed = await createLayoutGroup(deviceActor, { tableIds: [b5, b6] })
      const before = await venueChangeSeq()
      const merged = await addLayoutGroupMembers(deviceActor, {
        groupId: target.group.groupId,
        version: target.group.version,
        tableIds: [b5, b6],
        absorbGroups: true,
      })
      expect(merged.group.groupId).toBe(target.group.groupId)
      expect(merged.group.tableIds).toEqual([b3, b4, b5, b6])
      expect(merged.group.totalCapacity).toBe(16)
      expect(await activeMemberTableIds(absorbed.group.groupId)).toEqual([])
      expect((await groupRow(absorbed.group.groupId))?.dissolvedAt).not.toBeNull()
      const [left] = await databasePool.execute<(RowDataPacket & { left_reason: string })[]>(
        'SELECT left_reason FROM table_group_members WHERE group_id = ? ORDER BY table_id',
        [absorbed.group.groupId],
      )
      expect(left.map((row) => row.left_reason)).toEqual(['GROUP_MERGED', 'GROUP_MERGED'])
      const audit = await auditChanges('TABLE_GROUP_MEMBERS_ADDED')
      expect(audit.absorbedGroups).toEqual([
        { groupId: absorbed.group.groupId, groupCode: absorbed.group.groupCode, tableIds: [b5, b6] },
      ])
      expect(await venueChangeSeq()).toBe(before + 1n)
    })

    it('không có tuỳ chọn gộp, hoặc chỉ lấy một phần cụm kia: vẫn từ chối như cũ', async () => {
      const target = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
      const other = await createLayoutGroup(deviceActor, { tableIds: [b5, b6] })
      await expect(addLayoutGroupMembers(deviceActor, {
        groupId: target.group.groupId, version: target.group.version, tableIds: [b5, b6],
      })).rejects.toMatchObject({ code: 'TABLE_ALREADY_GROUPED', status: 409 })
      await expect(addLayoutGroupMembers(deviceActor, {
        groupId: target.group.groupId, version: target.group.version, tableIds: [b5], absorbGroups: true,
      })).rejects.toMatchObject({ code: 'TABLE_ALREADY_GROUPED', status: 409 })
      expect(await activeMemberTableIds(other.group.groupId)).toEqual([b5, b6])
      expect(await activeMemberTableIds(target.group.groupId)).toEqual([b3, b4])
    })

    it('cụm kia đang có khách: không gộp, không cụm nào bị đổi', async () => {
      const target = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
      const other = await createLayoutGroup(deviceActor, { tableIds: [b5, b6] })
      await createWalkIn(actor, { guestName: 'Khách B5', partySize: 4, businessDate, tableIds: [b5] })
      await expect(addLayoutGroupMembers(deviceActor, {
        groupId: target.group.groupId, version: target.group.version, tableIds: [b5, b6], absorbGroups: true,
      })).rejects.toMatchObject({ status: 409 })
      expect(await activeMemberTableIds(other.group.groupId)).toEqual([b5, b6])
      expect((await groupRow(other.group.groupId))?.dissolvedAt).toBeNull()
    })

    it('route nhận absorbGroups', async () => {
      const target = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
      await createLayoutGroup(deviceActor, { tableIds: [b5, b6] })
      const receptionist = await login()
      const path = `/api/v1/tables/groups/${target.group.groupId}/members`
      const invalid = await receptionist.agent.post(path)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.csrfToken)
        .send({ version: target.group.version, tableIds: [b5, b6], absorbGroups: 'yes' })
      expect(invalid.status).toBe(400)
      const response = await receptionist.agent.post(path)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.csrfToken)
        .send({ version: target.group.version, tableIds: [b5, b6], absorbGroups: true })
      expect(response.status).toBe(200)
      expect(response.body).toMatchObject({ group: { tableIds: [b3, b4, b5, b6] } })
    })

    it.each([false, true])('edits and absorbs in one transaction, rolling back if removal fails (default=%s)', async (isDefault) => {
      const target = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
      const other = await createLayoutGroup(deviceActor, { tableIds: [b5, b6] })
      if (isDefault) {
        await databasePool.execute('UPDATE table_groups SET day_business_date = NULL WHERE id IN (?, ?)', [target.group.groupId, other.group.groupId])
        await databasePool.execute('UPDATE table_group_members SET day_business_date = NULL WHERE group_id IN (?, ?)', [target.group.groupId, other.group.groupId])
        await databasePool.execute('DELETE FROM table_group_day_plans WHERE venue_id = ?', [actor.venueId])
      }
      for (const [low, high] of [[b3, b4], [b4, b5], [b5, b6]] as const) {
        await databasePool.execute('INSERT INTO table_adjacencies (organization_id, venue_id, low_table_id, high_table_id) VALUES (?, ?, ?, ?)', [actor.organizationId, actor.venueId, low, high])
      }
      const receptionist = await login()
      const path = `/api/v1/tables/groups/${target.group.groupId}/members`
      const send = (removeTableIds: number[]) => receptionist.agent.post(path)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.csrfToken)
        .send({ version: target.group.version, tableIds: [b5, b6], absorbGroups: true, removeTableIds })
      const invalid = await send([b4])
      expect(invalid.status).toBe(409)
      expect(invalid.body).toMatchObject({ error: { code: 'TABLE_NOT_ADJACENT' } })
      expect(await activeMemberTableIds(target.group.groupId)).toEqual([b3, b4])
      expect(await activeMemberTableIds(other.group.groupId)).toEqual([b5, b6])
      const edited = await send([b3])
      expect(edited.status).toBe(200)
      expect(edited.body).toMatchObject({ group: { tableIds: [b4, b5, b6] } })
      expect(await activeMemberTableIds(other.group.groupId)).toEqual(isDefault ? [b5, b6] : [])
    })
  })

  it('Sửa cụm: thay được bàn đã ngừng phục vụ bằng bàn khác', async () => {
    const target = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    await databasePool.execute("UPDATE dining_tables SET status = 'OUT_OF_SERVICE' WHERE id = ?", [b4])
    const input = { groupId: target.group.groupId, version: target.group.version, tableIds: [b5] }
    // Bàn ngừng phục vụ còn ở lại cụm thì vẫn từ chối như trước.
    await expect(addLayoutGroupMembers(deviceActor, input)).rejects.toMatchObject({ code: 'TABLE_NOT_FOUND' })
    const edited = await addLayoutGroupMembers(deviceActor, { ...input, removeTableIds: [b4] })
    expect(edited.group.tableIds).toEqual([b3, b5])
  })

  it('Sửa cụm: thay toàn bộ bàn bằng bàn của khu khác, nhưng không để cụm nằm ở hai khu', async () => {
    const otherZoneTable2 = 9836
    await databasePool.execute(
      `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES (?, ?, ?, ?, 'C2', 'C2', 'TABLE', 6, 60, 20)`,
      [otherZoneTable2, actor.organizationId, actor.venueId, otherZoneId],
    )
    const target = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    const input = {
      groupId: target.group.groupId, version: target.group.version, tableIds: [otherZoneTable, otherZoneTable2],
    }
    await expect(addLayoutGroupMembers(deviceActor, { ...input, removeTableIds: [b3] }))
      .rejects.toMatchObject({ code: 'CROSS_ZONE_MERGE_DISABLED' })
    const edited = await addLayoutGroupMembers(deviceActor, { ...input, removeTableIds: [b3, b4] })
    expect(edited.group.tableIds).toEqual([otherZoneTable, otherZoneTable2])
  })

  it('updates membership without confirming a removed spare and replays the edit', async () => {
    const target = await createLayoutGroup(deviceActor, { tableIds: [b3, spare], spareOverrideConfirmed: true })
    const receptionist = await login()
    const send = (removeTableIds: number[]) => receptionist.agent.post(`/api/v1/tables/groups/${target.group.groupId}/members`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.csrfToken)
      .set('Idempotency-Key', 'edit-remove-spare-001')
      .send({ version: target.group.version, tableIds: [b4], removeTableIds })
    const first = await send([spare])
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ group: { tableIds: [b3, b4] } })
    expect((first.body as { summary: string }).summary).toContain('cập nhật')
    expect(first.body).not.toHaveProperty('releasedTableIds')
    const replay = await send([spare])
    expect(replay.status).toBe(200)
    expect(replay.headers['idempotent-replayed']).toBe('true')
    expect(replay.body).toEqual(first.body)
    const reused = await send([b3])
    expect(reused.status).toBe(422)
    expect(reused.body).toMatchObject({ error: { code: 'IDEMPOTENCY_KEY_REUSED' } })
  })

  it('AC06 refuses an add at a stale version and leaves the cluster untouched', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    await expect(addLayoutGroupMembers(deviceActor, {
      groupId: created.group.groupId,
      version: created.group.version + 7,
      tableIds: [b5],
    })).rejects.toMatchObject({ code: 'TABLE_GROUP_VERSION_CONFLICT', status: 409 })
    expect(await activeMemberTableIds(created.group.groupId)).toEqual([b3, b4])
  })

  /* ------------- 13/12/2026: bỏ riêng bàn khỏi cụm, cụm còn lại giữ nguyên ------------- */

  it('removes one table from a live cluster and keeps the cluster, its symbol and history', async () => {
    const created = await createLayoutGroup(deviceActor, { tableCodes: ['B3', 'B4', 'B5'] })
    const groupId = created.group.groupId
    const before = await venueChangeSeq()

    const outcome = await removeLayoutGroupMembers(deviceActor, {
      groupId, version: created.group.version, tableCodes: ['B5'],
    })

    expect(outcome.status).toBe('ACTIVE')
    expect(outcome.releasedTableIds).toEqual([b5])
    expect(outcome.group?.groupId).toBe(groupId)
    expect(outcome.group?.symbolNo).toBe(created.group.symbolNo)
    expect(outcome.group?.tableIds).toEqual([b3, b4])
    expect(outcome.group?.version).toBe(created.group.version + 1)
    expect(await activeMemberTableIds(groupId)).toEqual([b3, b4])
    expect((await groupRow(groupId))?.dissolvedAt).toBeNull()
    expect(await memberHistoryCount(groupId)).toBe(3)
    expect(await venueChangeSeq()).toBe(before + 1n)
    const [left] = await databasePool.execute<(RowDataPacket & { left_reason: string })[]>(
      'SELECT left_reason FROM table_group_members WHERE group_id = ? AND table_id = ?', [groupId, b5],
    )
    expect(left[0]?.left_reason).toBe('MEMBER_REMOVED')
    expect(await auditChanges('TABLE_GROUP_MEMBERS_REMOVED')).toMatchObject({
      groupId, removedTableIds: [b5], previousTableIds: [b3, b4, b5], memberTableIds: [b3, b4],
    })
    // The released table is free to join another cluster.
    expect((await createLayoutGroup(deviceActor, { tableIds: [b5, spare], spareOverrideConfirmed: true })).group.tableIds)
      .toEqual([b5, spare])
  })

  it('dissolves the cluster when fewer than two tables would remain', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    const outcome = await removeLayoutGroupMembers(deviceActor, {
      groupId: created.group.groupId, version: created.group.version, tableIds: [b4],
    })
    expect(outcome.status).toBe('DISSOLVED')
    expect(outcome.group).toBeNull()
    expect(outcome.releasedTableIds).toEqual([b3, b4])
    expect((await groupRow(created.group.groupId))?.dissolvedAt).not.toBeNull()
    expect(await activeMemberTableIds(created.group.groupId)).toEqual([])
  })

  it('refuses a stale version, a table outside the cluster, an empty list and a cluster in use', async () => {
    const created = await createLayoutGroup(deviceActor, { tableCodes: ['B3', 'B4', 'B5'] })
    const groupId = created.group.groupId
    const version = created.group.version
    await expect(removeLayoutGroupMembers(deviceActor, { groupId, version: version + 3, tableIds: [b5] }))
      .rejects.toMatchObject({ code: 'TABLE_GROUP_VERSION_CONFLICT', status: 409 })
    await expect(removeLayoutGroupMembers(deviceActor, { groupId, version, tableIds: [spare] }))
      .rejects.toMatchObject({ code: 'TABLE_NOT_IN_GROUP', status: 409 })
    await expect(removeLayoutGroupMembers(deviceActor, { groupId, version, tableIds: [] }))
      .rejects.toMatchObject({ status: 400 })
    await createWalkIn(actor, { guestName: 'Đang ngồi', partySize: 6, businessDate, tableIds: [b3] })
    await expect(removeLayoutGroupMembers(deviceActor, { groupId, version, tableIds: [b5] }))
      .rejects.toMatchObject({ code: 'TABLE_GROUP_IN_USE', status: 409 })
    expect(await activeMemberTableIds(groupId)).toEqual([b3, b4, b5])
  })

  it('serves POST /tables/groups/:id/members/remove to table.group.manage and refuses CSKH', async () => {
    const created = await createLayoutGroup(deviceActor, { tableCodes: ['B3', 'B4', 'B5'] })
    const path = `/api/v1/tables/groups/${created.group.groupId}/members/remove`
    const care = await login('integration_care')
    const refused = await care.agent.post(path)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', care.csrfToken)
      .send({ version: created.group.version, tableIds: [b5] })
    expect(refused.status).toBe(403)

    const receptionist = await login()
    const allowed = await receptionist.agent.post(path)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.csrfToken)
      .send({ version: created.group.version, tableIds: [b5] })
    expect(allowed.status).toBe(200)
    expect(allowed.body).toMatchObject({ status: 'ACTIVE', releasedTableIds: [b5], group: { tableIds: [b3, b4] } })
  })

  /* ---- 13/12/2026: lượt giữ của ngày khác không chặn ghép, tách hay bỏ bàn khỏi cụm ---- */

  it('merges, extends, removes and splits while a member is held for a booking on another business day', async () => {
    // Booking tomorrow holds B4+B5; today the receptionist still sees them free on the floor.
    const tomorrow = '2030-10-25'
    await createAndAssignBooking(actor, {
      ...bookingInput('Khách ngày mai'),
      businessDate: tomorrow,
      expectedAt: `${tomorrow}T21:00:00+07:00`,
      tableIds: [b4, b5],
    })
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], now: checkInNow })
    expect(created.group.tableIds).toEqual([b3, b4])
    const added = await addLayoutGroupMembers(deviceActor, {
      groupId: created.group.groupId, version: created.group.version, tableIds: [b5], now: checkInNow,
    })
    expect(added.group.tableIds).toEqual([b3, b4, b5])
    const removed = await removeLayoutGroupMembers(deviceActor, {
      groupId: created.group.groupId, version: added.group.version, tableIds: [b5], now: checkInNow,
    })
    expect(removed.group?.tableIds).toEqual([b3, b4])
    const dissolved = await dissolveLayoutGroup(deviceActor, { groupId: created.group.groupId, now: checkInNow })
    expect(dissolved.releasedTableIds).toEqual([b3, b4])
  })

  /* ---- 13/12/2026: mỗi ngày một sơ đồ cụm; sửa trên ngày nào chỉ áp dụng cho ngày đó ---- */

  async function heldTableIds(reservationId: number): Promise<number[]> {
    const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number })[]>(
      `SELECT a.table_id FROM table_allocations AS a JOIN table_holds AS h ON h.id = a.hold_id
       WHERE h.reservation_id = ? AND a.released_at IS NULL ORDER BY a.table_id`,
      [reservationId],
    )
    return rows.map((row) => Number(row.table_id))
  }

  /** Cụm mặc định B3+B4 (như G11 = B8+B5 ở quán): tạo thẳng ở dạng cụm mặc định, như dữ liệu trước 0062. */
  async function defaultCluster(tableIds: number[]): Promise<number> {
    const created = await createLayoutGroup(deviceActor, { tableIds, now: checkInNow })
    await databasePool.execute('UPDATE table_groups SET day_business_date = NULL WHERE id = ?', [created.group.groupId])
    await databasePool.execute(
      'UPDATE table_group_members SET day_business_date = NULL WHERE group_id = ?', [created.group.groupId],
    )
    await databasePool.execute(
      'DELETE FROM table_group_day_plans WHERE venue_id = ?', [actor.venueId],
    )
    return created.group.groupId
  }

  function floorCluster(projection: Awaited<ReturnType<typeof getFloorProjection>>, tableId: number) {
    return projection.groups.find((row) => row.tableIds.includes(tableId))
  }

  it('splits a default cluster on the viewed day only: before and after keep it (B8+B5 13/12 → 14/12 → 15/12)', async () => {
    const tomorrow = '2030-10-25'
    const dayAfter = '2030-10-26'
    const groupId = await defaultCluster([b3, b4])
    const tonight = await createAndAssignBooking(actor, {
      ...bookingInput('Tối nay'), expectedAt: `${businessDate}T23:00:00+07:00`, tableIds: [b3],
    }, checkInNow)
    expect(await heldTableIds(tonight.id)).toEqual([b3, b4])
    // Tách hôm nay vẫn bị chặn vì booking tối nay đang giữ cụm.
    await expect(dissolveLayoutGroup(deviceActor, { groupId, now: checkInNow }))
      .rejects.toMatchObject({ code: 'TABLE_GROUP_IN_USE' })

    // Đang xem ngày mai: tách được, chỉ cho ngày mai.
    const outcome = await dissolveLayoutGroup(deviceActor, { groupId, businessDate: tomorrow, now: checkInNow })
    expect(outcome.businessDate).toBe(tomorrow)
    expect(outcome.releasedTableIds).toEqual([b3, b4])
    expect(outcome.summary).toContain('cho ngày 25/10')
    expect(outcome.groupId).not.toBe(groupId)

    // Cụm mặc định còn nguyên; hôm nay và ngày kia vẫn thấy cụm; booking tối nay vẫn giữ hai bàn.
    expect((await groupRow(groupId))?.dissolvedAt).toBeNull()
    expect(await activeMemberTableIds(groupId)).toEqual([b3, b4])
    expect(floorCluster(await getFloorProjection(actor, businessDate, checkInNow), b3)?.tableIds).toEqual([b3, b4])
    expect(floorCluster(await getFloorProjection(actor, dayAfter, checkInNow), b3)?.tableIds).toEqual([b3, b4])
    expect(await heldTableIds(tonight.id)).toEqual([b3, b4])

    // Ngày mai: hai bàn đơn; đặt B3 ngày mai không kéo theo B4, đặt ngày kia thì kéo theo.
    expect(floorCluster(await getFloorProjection(actor, tomorrow, checkInNow), b3)).toBeUndefined()
    const nextDay = await createAndAssignBooking(actor, {
      ...bookingInput('Ngày mai'), businessDate: tomorrow, expectedAt: `${tomorrow}T21:00:00+07:00`, tableIds: [b3],
    }, checkInNow)
    expect(await heldTableIds(nextDay.id)).toEqual([b3])
    const later = await createAndAssignBooking(actor, {
      ...bookingInput('Ngày kia'), businessDate: dayAfter, expectedAt: `${dayAfter}T21:00:00+07:00`, tableIds: [b3],
    }, checkInNow)
    expect(await heldTableIds(later.id)).toEqual([b3, b4])
  })

  it('merges freely on the viewed day only, and a booking that day follows that day\'s clusters', async () => {
    const tomorrow = '2030-10-25'
    const groupId = await defaultCluster([b3, b4])
    // Ngày mai: bỏ B4 khỏi cụm rồi ghép B4+B5.
    const dissolved = await dissolveLayoutGroup(deviceActor, { groupId, businessDate: tomorrow, now: checkInNow })
    expect(dissolved.businessDate).toBe(tomorrow)
    const merged = await createLayoutGroup(deviceActor, { tableIds: [b4, b5], businessDate: tomorrow, now: checkInNow })
    expect(merged.summary).toContain('cho ngày 25/10')

    const next = await getFloorProjection(actor, tomorrow, checkInNow)
    expect(floorCluster(next, b3)).toBeUndefined()
    expect(floorCluster(next, b4)?.tableIds).toEqual([b4, b5])
    const today = await getFloorProjection(actor, businessDate, checkInNow)
    expect(floorCluster(today, b3)?.tableIds).toEqual([b3, b4])
    expect(floorCluster(today, b5)).toBeUndefined()

    // Ký hiệu chỉ cần khác trong ngày: cụm mới của ngày mai không đụng cụm mặc định.
    const booked = await createAndAssignBooking(actor, {
      ...bookingInput('Ngày mai'), businessDate: tomorrow, expectedAt: `${tomorrow}T21:00:00+07:00`, tableIds: [b5],
    }, checkInNow)
    expect(await heldTableIds(booked.id)).toEqual([b4, b5])

    // Danh sách cụm theo ngày.
    expect((await listLayoutGroups(actor, { businessDate: tomorrow })).groups.map((g) => g.tableIds)).toEqual([[b4, b5]])
    expect((await listLayoutGroups(actor, { businessDate })).groups.map((g) => g.tableIds)).toEqual([[b3, b4]])
  })

  it('moves that day\'s existing booking onto the day copy so the day copy is what it holds', async () => {
    const tomorrow = '2030-10-25'
    const groupId = await defaultCluster([b3, b4, b5])
    const booked = await createAndAssignBooking(actor, {
      ...bookingInput('Ngày mai'), businessDate: tomorrow, expectedAt: `${tomorrow}T21:00:00+07:00`, tableIds: [b3],
    }, checkInNow)
    expect(await heldTableIds(booked.id)).toEqual([b3, b4, b5])
    // Ngày mai có booking trên cụm: không bỏ bàn được, kể cả khi đang xem ngày mai.
    const dayScopedError = await removeLayoutGroupMembers(deviceActor, {
      groupId, version: 1, tableIds: [b5], businessDate: tomorrow, now: checkInNow,
    }).then(() => undefined, (reason: unknown) => reason)
    expect(dayScopedError).toBeInstanceOf(AppError)
    if (!(dayScopedError instanceof AppError)) throw dayScopedError
    expect(dayScopedError.code).toBe('TABLE_GROUP_IN_USE')
    expect(dayScopedError.message).toContain('25/10')
    // Hôm nay không có ai: bỏ B5 khỏi cụm cho hôm nay được, ngày mai và cụm mặc định không đổi.
    const removed = await removeLayoutGroupMembers(deviceActor, {
      groupId, version: 1, tableIds: [b5], now: checkInNow,
    })
    expect(removed.status).toBe('ACTIVE')
    expect(removed.businessDate).toBe(businessDate)
    expect(removed.group?.tableIds).toEqual([b3, b4])
    expect(await activeMemberTableIds(groupId)).toEqual([b3, b4, b5])
    expect(floorCluster(await getFloorProjection(actor, tomorrow, checkInNow), b3)?.tableIds).toEqual([b3, b4, b5])
    expect(floorCluster(await getFloorProjection(actor, businessDate, checkInNow), b3)?.tableIds).toEqual([b3, b4])
  })

  async function seatedVisit(): Promise<{ visitId: number; expectedVersion: number }> {
    const [rows] = await databasePool.execute<(RowDataPacket & { id: number; version: number })[]>(
      'SELECT id, version FROM visits WHERE venue_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1',
      [actor.venueId],
    )
    return { visitId: Number(rows[0]!.id), expectedVersion: Number(rows[0]!.version) }
  }

  it('keeps a cluster\'s turns when that day gets its own cluster plan mid-shift', async () => {
    // 14/12/2026: cụm B3+B4 đã có 1 lượt trả bàn; Lễ tân ghép cụm khác trên sơ đồ hôm nay → hôm nay có
    // bản chép riêng của B3+B4. Số lượt của cụm phải đi theo, không về 0 và không đánh số lại từ 1.
    const groupId = await defaultCluster([b3, b4])
    const today = { from: businessDate, to: businessDate, countedOnly: true }
    await createWalkIn(actor, { guestName: 'Lượt 1', partySize: 4, businessDate, tableIds: [b3] })
    await closeVisit(actor, { ...await seatedVisit(), mode: 'MANUAL', reason: 'GUEST_LEFT' })
    expect(floorCluster(await getFloorProjection(actor, businessDate, checkInNow), b3)?.seatedTurnCount).toBe(1)

    await createLayoutGroup(deviceActor, {
      tableIds: [b5, spare], spareOverrideConfirmed: true, businessDate, now: checkInNow,
    })
    const copy = floorCluster(await getFloorProjection(actor, businessDate, checkInNow), b3)!
    expect(copy.id).not.toBe(groupId)
    expect(copy.seatedTurnCount).toBe(1)

    // Lượt kế tiếp trên bản chép: đang ngồi đã là lượt 2, trả bàn vẫn là lượt 2.
    await createWalkIn(actor, { guestName: 'Lượt 2', partySize: 3, businessDate, tableIds: [b4] })
    expect(floorCluster(await getFloorProjection(actor, businessDate, checkInNow), b3)?.seatedTurnCount).toBe(2)
    await closeVisit(actor, { ...await seatedVisit(), mode: 'MANUAL', reason: 'GUEST_LEFT' })
    expect(floorCluster(await getFloorProjection(actor, businessDate, checkInNow), b3)?.seatedTurnCount).toBe(2)

    const turns = await listTableTurns(actor, { ...today, page: 1, pageSize: 10 })
    expect(turns.turns.map((turn) => [turn.guestName, turn.turnNo, turn.groupId])).toEqual([
      ['Lượt 2', 2, groupId], ['Lượt 1', 1, groupId],
    ])
    const summary = await summarizeTableTurns(actor, today)
    expect(summary.byScope.filter((row) => row.scope === 'GROUP'))
      .toEqual([expect.objectContaining({ groupId, turns: 2, guests: 7 })])
  })

  it('refuses to edit the clusters of a day that has passed', async () => {
    const groupId = await defaultCluster([b3, b4])
    await expect(dissolveLayoutGroup(deviceActor, { groupId, businessDate: '2030-10-23', now: checkInNow }))
      .rejects.toMatchObject({ code: 'LAYOUT_DAY_PASSED' })
  })

  it('still refuses a merge with a table held for a booking on the same business day', async () => {
    await createAndAssignBooking(actor, { ...bookingInput('Khách hôm nay'), tableIds: [b4] })
    await expect(createLayoutGroup(deviceActor, { tableIds: [b3, b4], now: checkInNow }))
      .rejects.toMatchObject({ code: 'TABLE_GROUP_MIXED_STATE', status: 409 })
  })

  /* ---------------- AC05: permission and spare tables ---------------- */

  it('AC05 lets a receptionist with table.group.manage merge, and refuses CSKH with 403', async () => {
    const receptionist = await login()
    const allowed = await receptionist.agent.post('/api/v1/tables/groups')
      .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.csrfToken)
      .send({ tableCodes: ['B3', 'B4'] })
    expect(allowed.status).toBe(201)

    const care = await login('integration_care')
    const refused = await care.agent.post('/api/v1/tables/groups')
      .set('Origin', env.webOrigin).set('X-CSRF-Token', care.csrfToken)
      .send({ tableCodes: ['B5', spare] })
    expect(refused.status).toBe(403)
    const [groups] = await databasePool.execute<(RowDataPacket & { total: number })[]>(
      'SELECT COUNT(*) AS total FROM table_groups',
    )
    expect(Number(groups[0]!.total)).toBe(1)
  })

  it('AC05 merges a spare table only once the warning is confirmed, and audits that', async () => {
    await expect(createLayoutGroup(deviceActor, { tableIds: [b3, spare] }))
      .rejects.toMatchObject({ code: 'SPARE_TABLE_OVERRIDE_REQUIRED', status: 409 })
    const [none] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM table_groups')
    expect(none).toHaveLength(0)

    const outcome = await createLayoutGroup(deviceActor, {
      tableIds: [b3, spare],
      spareOverrideConfirmed: true,
    })
    expect(outcome.group.tableIds).toEqual([b3, spare])
    // 4 + 2, still from the tables' own data.
    expect(outcome.group.totalCapacity).toBe(6)
    const audit = await auditChanges('TABLE_GROUP_FORMED')
    expect(audit.spareOverrideConfirmed).toBe(true)
    expect(audit.spareTableCodes).toEqual(['SP1'])
  })

  it('AC05 never merges an empty table with one that already has a guest', async () => {
    await createWalkIn(actor, { guestName: 'Khách B3', partySize: 2, businessDate, tableIds: [b3] })
    await expect(createLayoutGroup(deviceActor, { tableIds: [b3, b4] }))
      .rejects.toMatchObject({ code: 'TABLE_GROUP_MIXED_STATE', status: 409 })
    const [groups] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM table_groups WHERE origin = 'LAYOUT'",
    )
    expect(groups).toHaveLength(0)
  })

  it('AC05 never merges two tables carrying two different bookings', async () => {
    await createAndAssignBooking(actor, { ...bookingInput('Khách B3'), tableIds: [b3] })
    await createAndAssignBooking(actor, { ...bookingInput('Khách B4'), tableIds: [b4] })
    // Cùng ngày kinh doanh với hai booking: lượt giữ của ngày khác không còn chặn ghép (13/12/2026).
    await expect(createLayoutGroup(deviceActor, { tableIds: [b3, b4], now: checkInNow }))
      .rejects.toMatchObject({ code: 'TABLE_GROUP_MULTIPLE_CLAIMS', status: 409 })
  })

  /* ---------------- AC07: cross-zone flag ---------------- */

  it('AC07 refuses a cross-zone merge while ALLOW_CROSS_ZONE_TABLE_MERGE is off', async () => {
    expect(env.tableGroups.allowCrossZoneMerge).toBe(false)
    await expect(createLayoutGroup(deviceActor, { tableIds: [b3, otherZoneTable] }))
      .rejects.toMatchObject({ code: 'CROSS_ZONE_MERGE_DISABLED', status: 409 })
    // Same-zone merging is unaffected by the flag being off.
    const same = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    expect(same.group.tableIds).toEqual([b3, b4])
  })

  /* ---------------- AC02 and AC03: split and lifecycle ---------------- */

  it('AC02 splits a cluster back to single tables and keeps the membership history', async () => {
    const created = await createLayoutGroup(deviceActor, { tableCodes: ['B3', 'B4', 'B5'] })
    const groupId = created.group.groupId
    const before = await venueChangeSeq()

    const outcome = await dissolveLayoutGroup(deviceActor, { groupId, version: created.group.version })

    expect(outcome.status).toBe('DISSOLVED')
    expect(outcome.groupCode).toBe(`TG-${groupId}`)
    expect(outcome.releasedTableIds).toEqual([b3, b4, b5])
    expect(outcome.releasedTables).toEqual(['B3', 'B4', 'B5'])
    expect((await groupRow(groupId))?.dissolvedAt).not.toBeNull()
    expect(await activeMemberTableIds(groupId)).toEqual([])
    // Append-only: the member rows stay, they only gain left_at.
    expect(await memberHistoryCount(groupId)).toBe(3)
    expect(await venueChangeSeq()).toBe(before + 1n)

    // Dissolved means not ACTIVE, and the tables are free to merge again.
    expect((await listLayoutGroups(actor)).groups).toHaveLength(0)
    expect((await getLayoutGroup(actor, groupId)).group.status).toBe('DISSOLVED')
    const second = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    expect(second.group.groupId).not.toBe(groupId)
  })

  it('AC02/AC06 refuses a second split of the same cluster', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    await dissolveLayoutGroup(deviceActor, { groupId: created.group.groupId })
    await expect(dissolveLayoutGroup(deviceActor, { groupId: created.group.groupId }))
      .rejects.toMatchObject({ code: 'TABLE_GROUP_ALREADY_DISSOLVED', status: 409 })
  })

  it('AC06 refuses a split while the cluster is serving a party', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    const walkIn = await createWalkIn(actor, {
      guestName: 'Đang ngồi', partySize: 6, businessDate, tableIds: [b3],
    })
    await expect(dissolveLayoutGroup(deviceActor, { groupId: created.group.groupId }))
      .rejects.toMatchObject({ code: 'TABLE_GROUP_IN_USE', status: 409 })
    expect(await activeMemberTableIds(created.group.groupId)).toEqual([b3, b4])

    // Closing the visit frees the cluster to be split, but does not split it.
    await closeVisit(actor, { visitId: walkIn.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    expect((await groupRow(created.group.groupId))?.dissolvedAt).toBeNull()
    const outcome = await dissolveLayoutGroup(deviceActor, { groupId: created.group.groupId })
    expect(outcome.releasedTableIds).toEqual([b3, b4])
  })

  it('AC03 keeps the cluster through Close Visit, Cancel, No-show and the business-day sweep', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    const groupId = created.group.groupId

    // Guest A: booked on the cluster, checked in, then closed and paid up.
    const bookingA = await createAndAssignBooking(actor, { ...bookingInput('Khách A', 8), tableIds: [b3] })
    await checkInBooking(actor, bookingA.id, bookingA.version, checkInNow)
    const visitA = await databasePool.execute<(RowDataPacket & { visit_id: number })[]>(
      'SELECT visit_id FROM reservations WHERE id = ?', [bookingA.id],
    )
    const visitAId = Number(visitA[0][0]!.visit_id)
    await closeVisit(actor, { visitId: visitAId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    expect((await groupRow(groupId))?.dissolvedAt).toBeNull()

    // Guest B: a cancelled booking on the same cluster.
    const bookingB = await createAndAssignBooking(actor, { ...bookingInput('Khách B'), tableIds: [b4] })
    await closeBooking(actor, bookingB.id, bookingB.version, 'CANCELLED', 'Khách hủy')
    expect((await groupRow(groupId))?.dissolvedAt).toBeNull()

    // Guest C: a No-show on the same cluster.
    const bookingC = await createAndAssignBooking(actor, { ...bookingInput('Khách C'), tableIds: [b3] })
    await closeBooking(actor, bookingC.id, bookingC.version, 'NO_SHOW')
    expect((await groupRow(groupId))?.dissolvedAt).toBeNull()

    // End of the business day: the worker closes visits, never the layout.
    const bookingD = await createAndAssignBooking(actor, { ...bookingInput('Khách D'), tableIds: [b4] })
    await checkInBooking(actor, bookingD.id, bookingD.version, checkInNow)
    await runBusinessDayEndSweep({
      organizationId: actor.organizationId,
      venueId: actor.venueId,
      now: new Date('2030-10-26T00:00:00.000Z'),
    })
    expect((await groupRow(groupId))?.dissolvedAt).toBeNull()
    expect(await activeMemberTableIds(groupId)).toEqual([b3, b4])
  })

  it('AC03 keeps the cluster across a restart, because it is a row and not memory', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    // Nothing in this process holds the cluster: a fresh read is what a restarted
    // server does, and it finds the same ACTIVE cluster with the same members.
    const listed = await listLayoutGroups(actor)
    expect(listed.groups).toHaveLength(1)
    expect(listed.groups[0]!.groupId).toBe(created.group.groupId)
    expect(listed.groups[0]!.status).toBe('ACTIVE')
    expect(listed.groups[0]!.tableIds).toEqual([b3, b4])
  })

  it('AC03 serves several parties one after another on one cluster', async () => {
    const created = await createLayoutGroup(deviceActor, { tableCodes: ['B3', 'B4'], businessDate })
    const groupId = created.group.groupId

    for (const name of ['Lượt 1', 'Lượt 2', 'Lượt 3']) {
      const walkIn = await createWalkIn(actor, { guestName: name, partySize: 4, businessDate, tableIds: [b3] })
      // Booking one member books the whole cluster.
      const [allocations] = await databasePool.execute<(RowDataPacket & { table_id: number; group_id: number })[]>(
        `SELECT table_id, group_id FROM table_allocations
         WHERE visit_id = ? AND kind = 'USAGE' AND released_at IS NULL ORDER BY table_id`,
        [walkIn.visitId],
      )
      expect(allocations.map((row) => Number(row.table_id))).toEqual([b3, b4])
      expect(allocations.every((row) => Number(row.group_id) === groupId)).toBe(true)
      await closeVisit(actor, { visitId: walkIn.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
      expect((await groupRow(groupId))?.dissolvedAt).toBeNull()
    }

    // Three visits of history survive, and the cluster is still the same one.
    const [visits] = await databasePool.execute<(RowDataPacket & { total: number })[]>(
      'SELECT COUNT(*) AS total FROM visits',
    )
    expect(Number(visits[0]!.total)).toBe(3)
    expect(await activeMemberTableIds(groupId)).toEqual([b3, b4])
  })

  it('AC02 leaves every past booking and visit intact after the split', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    const booking = await createAndAssignBooking(actor, { ...bookingInput('Lịch sử'), tableIds: [b3] })
    await checkInBooking(actor, booking.id, booking.version, checkInNow)
    const [reservation] = await databasePool.execute<(RowDataPacket & { visit_id: number })[]>(
      'SELECT visit_id FROM reservations WHERE id = ?', [booking.id],
    )
    const visitId = Number(reservation[0]!.visit_id)
    await closeVisit(actor, { visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })

    const allocationsBefore = await databasePool.execute<(RowDataPacket & { total: number })[]>(
      'SELECT COUNT(*) AS total FROM table_allocations',
    )
    await dissolveLayoutGroup(deviceActor, { groupId: created.group.groupId })

    const [reservationsAfter] = await databasePool.execute<(RowDataPacket & { id: number; status: string })[]>(
      'SELECT id, status FROM reservations',
    )
    expect(reservationsAfter).toHaveLength(1)
    expect(reservationsAfter[0]!.status).toBe('CHECKED_IN')
    const [visitsAfter] = await databasePool.execute<(RowDataPacket & { id: number; ended_at: Date | null })[]>(
      'SELECT id, ended_at FROM visits',
    )
    expect(visitsAfter).toHaveLength(1)
    expect(visitsAfter[0]!.ended_at).not.toBeNull()
    const allocationsAfter = await databasePool.execute<(RowDataPacket & { total: number })[]>(
      'SELECT COUNT(*) AS total FROM table_allocations',
    )
    // The split writes no allocation row at all: it is a layout change.
    expect(Number(allocationsAfter[0][0]!.total)).toBe(Number(allocationsBefore[0][0]!.total))
  })

  /* ---------------- AC04: capacity ---------------- */

  it('AC04 saves an over-capacity booking without confirmation', async () => {
    // B3 seats 4; this is 6 guests on it.
    const saved = await createAndAssignBooking(actor, {
      ...bookingInput('Vượt sức chứa', 6),
      tableIds: [b3],
    })
    expect(saved.partySize).toBe(6)
    const audit = await auditChanges('RESERVATION_CREATED_AND_ASSIGNED')
    expect(audit.capacityOverride).toBeUndefined()
  })

  it('AC04 keeps every other rule: a positive party size, and no double booking', async () => {
    await expect(createWalkIn(actor, {
      guestName: 'Số khách sai', partySize: 0, businessDate, tableIds: [b3],
    })).rejects.toBeTruthy()

    await createWalkIn(actor, { guestName: 'Đã ngồi', partySize: 9, businessDate, tableIds: [b3], capacityOverrideConfirmed: true })
    // Over capacity is allowed with a confirmation; a second party on the same
    // table is still not, confirmation or no confirmation.
    await expect(createWalkIn(actor, {
      guestName: 'Chồng chéo', partySize: 2, businessDate, tableIds: [b3], capacityOverrideConfirmed: true,
    })).rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
  })

  it('AC04 allows an over-capacity assign without confirmation', async () => {
    const booking = await createBooking(actor, bookingInput('Gán vượt', 9))
    const assigned = await assignBookingTables(actor, booking.id, booking.version, [b3])
    expect(assigned.tableCodes).toEqual(['B3'])
  })

  /* ---------------- AC08/AC09: what the server owes the floor ---------------- */

  it('AC08 shows an empty cluster on the floor with its code, members, seats and version', async () => {
    const created = await createLayoutGroup(deviceActor, { tableCodes: ['B3', 'B4', 'B5'], businessDate })
    const projection = await getFloorProjection(actor, businessDate, new Date(`${businessDate}T13:00:00.000Z`))

    const group = projection.groups.find((row) => row.id === created.group.groupId)
    expect(group).toMatchObject({
      origin: 'LAYOUT',
      version: created.group.version,
      tableIds: [b3, b4, b5],
      totalSeats: 12,
      isOutOfService: false,
      displayState: 'EMPTY',
      claim: null,
    })
    expect(group?.displayCode).toBe(created.group.displayCode)

    // Touching one member identifies the whole cluster.
    for (const id of [b3, b4, b5]) {
      const table = projection.tables.find((row) => row.tableId === id)
      expect(table?.groupId).toBe(created.group.groupId)
      expect(table?.groupMemberTableIds).toEqual([b3, b4, b5])
      expect(table?.groupDisplayCode).toBe(created.group.displayCode)
      // An empty cluster has no claim, so no tile claims to own one.
      expect(table?.claimOwner).toBeNull()
    }
  })

  it('AC08 keeps each member table its own operational state while the cluster has a guest', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], businessDate })
    const walkIn = await createWalkIn(actor, {
      guestName: 'Đoàn khách', partySize: 7, businessDate, tableIds: [b3], capacityOverrideConfirmed: true,
    })
    const projection = await getFloorProjection(actor, businessDate, new Date(`${businessDate}T13:00:00.000Z`))

    const group = projection.groups.find((row) => row.id === created.group.groupId)
    expect(group?.displayState).toBe('IN_USE')
    expect(group?.claim?.visitId).toBe(walkIn.visitId)
    // The cluster colour does not replace the member's own operational state.
    for (const id of [b3, b4]) {
      const table = projection.tables.find((row) => row.tableId === id)
      expect(table?.displayState).toBe('IN_USE')
      expect(table?.claim?.visitId).toBe(walkIn.visitId)
      expect(table?.claimOwner).toBe('GROUP')
    }
  })

  /* ---------------- AC06: concurrency ---------------- */

  it('AC06 lets only one of two devices claim the same table, with no half-written cluster', async () => {
    const [first, second] = await Promise.allSettled([
      createLayoutGroup(deviceActor, { tableIds: [b3, b4] }),
      createLayoutGroup({ ...actor, authSessionId: 24_002 }, { tableIds: [b4, b5] }),
    ])
    const fulfilled = [first, second].filter((outcome) => outcome.status === 'fulfilled')
    expect(fulfilled).toHaveLength(1)

    const [activeGroups] = await databasePool.execute<(RowDataPacket & { total: number })[]>(
      "SELECT COUNT(*) AS total FROM table_groups WHERE origin = 'LAYOUT' AND dissolved_at IS NULL",
    )
    expect(Number(activeGroups[0]!.total)).toBe(1)
    // B4 is in exactly one active cluster, which is the database's guarantee.
    const [b4Members] = await databasePool.execute<(RowDataPacket & { total: number })[]>(
      'SELECT COUNT(*) AS total FROM table_group_members WHERE table_id = ? AND left_at IS NULL', [b4],
    )
    expect(Number(b4Members[0]!.total)).toBe(1)
  })

  it('AC06 lets only one of two devices split the same cluster', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4] })
    const outcomes = await Promise.allSettled([
      dissolveLayoutGroup(deviceActor, { groupId: created.group.groupId }),
      dissolveLayoutGroup({ ...actor, authSessionId: 24_002 }, { groupId: created.group.groupId }),
    ])
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(await memberHistoryCount(created.group.groupId)).toBe(2)
    expect(await activeMemberTableIds(created.group.groupId)).toEqual([])
  })

  it('AC06 replays a double-clicked merge instead of forming two clusters', async () => {
    const receptionist = await login()
    const send = () => receptionist.agent.post('/api/v1/tables/groups')
      .set('Origin', env.webOrigin)
      .set('X-CSRF-Token', receptionist.csrfToken)
      .set('Idempotency-Key', 'double-click-0001')
      .send({ tableCodes: ['B3', 'B4'] })

    const first = await send()
    expect(first.status).toBe(201)
    const second = await send()
    expect(second.status).toBe(201)
    expect((second.body as { group: { groupId: number } }).group.groupId)
      .toBe((first.body as { group: { groupId: number } }).group.groupId)
    const [groups] = await databasePool.execute<(RowDataPacket & { total: number })[]>(
      "SELECT COUNT(*) AS total FROM table_groups WHERE origin = 'LAYOUT'",
    )
    expect(Number(groups[0]!.total)).toBe(1)
  })

  it('AC06 rolls the whole merge back when one member is invalid', async () => {
    const before = await venueChangeSeq()
    await expect(createLayoutGroup(deviceActor, { tableIds: [b3, b4, 999_999] }))
      .rejects.toMatchObject({ code: 'TABLE_NOT_FOUND' })
    const [groups] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM table_groups')
    const [members] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM table_group_members')
    expect(groups).toHaveLength(0)
    expect(members).toHaveLength(0)
    // No cursor step, so the SSE stream publishes nothing for a rolled-back write.
    expect(await venueChangeSeq()).toBe(before)
  })

  /* ---------------- AC10: regression ---------------- */

  it('AC10 leaves the older CLAIM grouping and its auto-dissolve alone', async () => {
    const walkIn = await createWalkIn(actor, {
      guestName: 'Nhóm cũ', partySize: 8, businessDate, tableIds: [b3, b4],
    })
    const [allocations] = await databasePool.execute<(RowDataPacket & { group_id: number })[]>(
      `SELECT group_id FROM table_allocations
       WHERE visit_id = ? AND kind = 'USAGE' AND released_at IS NULL AND group_id IS NOT NULL LIMIT 1`,
      [walkIn.visitId],
    )
    const claimGroupId = Number(allocations[0]!.group_id)
    expect((await groupRow(claimGroupId))?.origin).toBe('CLAIM')
    expect(await activeMemberTableIds(claimGroupId)).toEqual([])

    // A CLAIM cluster still dissolves by itself once nothing uses it.
    await closeVisit(actor, { visitId: walkIn.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    expect((await groupRow(claimGroupId))?.dissolvedAt).not.toBeNull()
  })

  it('AC10 keeps a LAYOUT symbol reserved for its day so two clusters on one floor never share a mark', async () => {
    const layout = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], businessDate })
    // A booking on other tables forms a CLAIM cluster, which must take the next
    // symbol rather than reuse the layout cluster's.
    await createAndAssignBooking(actor, {
      ...bookingInput('Nhóm booking', 8),
      // A1 from the fixture sits in the same zone as B3-B5, so this is a plain
      // same-zone booking: the point here is the symbol, not the zone rule.
      tableIds: [b5, tableId],
    })
    const [symbols] = await databasePool.execute<(RowDataPacket & { symbol_no: number })[]>(
      'SELECT symbol_no FROM table_groups WHERE dissolved_at IS NULL ORDER BY symbol_no',
    )
    expect(symbols.map((row) => Number(row.symbol_no))).toEqual([1, 2])
    expect((await groupRow(layout.group.groupId))?.symbolNo).toBe(1)
  })
})
