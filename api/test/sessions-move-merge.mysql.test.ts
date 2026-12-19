/**
 * 14/12/2026 — chuyển bàn và ghép thêm bàn cho khách ĐANG NGỒI theo luật phiên 1/2/3.
 *
 * Trước đây hai thao tác này "không theo phiên": bàn đích có BẤT KỲ booking nào trong ngày (kể cả phiên 3
 * lúc 23h) là bị từ chối, và khách sau khi chuyển luôn bị ghi thành phiên 1. Nay chúng theo đúng luật của
 * walk-in và đổi chỗ:
 *   - bàn đích đang có khách ngồi: vẫn bận;
 *   - booking của các phiên khác ở lại bàn; khách giữ số phiên của mình nếu bàn đích còn trống số đó,
 *     không thì lấy số còn trống;
 *   - một khách ngồi nhiều bàn chỉ mang MỘT số phiên;
 *   - chỉ báo bận khi bàn đích đã có đủ 5 phiên đặt (tối đa 5 phiên từ 14/12/2026).
 */
import type { RowDataPacket } from 'mysql2'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import { checkInBooking, createAndAssignBooking, createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { compensateOperation, getUndoState } from '../src/modules/operations/operation.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import type { SessionNo } from '../src/modules/tables/table-occupancy.js'
import { mergeVisitTables, moveVisit } from '../src/modules/visits/visit.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

/** A1 là bàn của fixture; B2 cùng khu. */
const b2 = 9840
const now = new Date(`${businessDate}T19:00:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 25_401 }

async function addTable(): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y)
     VALUES (?, ?, ?, ?, 'B2', 'B2', 'TABLE', 4, 0, 10, 20)`,
    [b2, actor.organizationId, actor.venueId, tableId],
  )
}

async function book(table: number, sessionNo: SessionNo, guestName: string, at: string) {
  return createAndAssignBooking(deviceActor, {
    guestName, partySize: 2, expectedAt: `${businessDate}T${at}:00+07:00`, businessDate,
    sourceCode: 'HOTLINE', tableIds: [table], sessionNo,
  }, now)
}

async function walkIn(table = tableId): Promise<{ visitId: number; expectedVersion: number }> {
  const { visitId } = await createWalkIn(deviceActor, { guestName: 'Khach ngoi', partySize: 2, businessDate, tableIds: [table] })
  return { visitId, expectedVersion: 1 }
}

/** Bàn và số phiên của các allocation đang mở của một lượt khách. */
async function seatedSessions(visitId: number): Promise<number[][]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT table_id, session_no FROM table_allocations
     WHERE visit_id = ? AND kind = 'USAGE' AND released_at IS NULL ORDER BY table_id`,
    [visitId],
  )
  return rows.map((row) => [Number(row.table_id), Number(row.session_no)])
}

async function holdSessions(table: number): Promise<number[]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT session_no FROM table_allocations
     WHERE venue_id = ? AND table_id = ? AND kind = 'HOLD' AND released_at IS NULL ORDER BY session_no`,
    [actor.venueId, table],
  )
  return rows.map((row) => Number(row.session_no))
}

mysqlDescribe('chuyển bàn / ghép bàn cho khách đang ngồi theo phiên', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTable()
  })
  afterAll(clearFixture)

  it('chuyển sang bàn có booking phiên sau: được, khách lấy phiên trống, booking ở lại bàn', async () => {
    await book(b2, 1, 'Phien mot B2', '23:00')
    const visit = await walkIn()
    expect(await seatedSessions(visit.visitId)).toEqual([[tableId, 1]])

    await moveVisit(actor, { ...visit, tableIds: [b2] })

    expect(await seatedSessions(visit.visitId)).toEqual([[b2, 2]])
    expect(await holdSessions(b2)).toEqual([1])
    const projection = await getFloorProjection(actor, businessDate, now)
    const table = projection.tables.find((row) => row.tableId === b2)!
    expect(table.displayState).toBe('IN_USE')
    expect(table.sessions.map((session) => [session.sessionNo, session.kind])).toEqual([[1, 'RESERVATION'], [2, 'VISIT']])
  })

  it('chuyển bàn giữ nguyên số phiên của khách khi bàn mới còn trống số đó', async () => {
    const booking = await book(tableId, 2, 'Phien hai', '19:30')
    await checkInBooking(deviceActor, booking.id, booking.version, now)
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      'SELECT id, version FROM visits WHERE venue_id = ? AND ended_at IS NULL', [actor.venueId])
    const visit = { visitId: Number(rows[0]!.id), expectedVersion: Number(rows[0]!.version) }

    await book(b2, 1, 'Phien mot B2', '23:00')
    await moveVisit(actor, { ...visit, tableIds: [b2] })
    expect(await seatedSessions(visit.visitId)).toEqual([[b2, 2]])
  })

  it('vẫn báo bận khi bàn mới đã có đủ 5 phiên', async () => {
    const visit = await walkIn()
    await book(b2, 1, 'Mot', '19:30')
    await book(b2, 2, 'Hai', '20:30')
    await book(b2, 3, 'Ba', '21:30')
    await book(b2, 4, 'Bon', '22:30')
    await book(b2, 5, 'Nam', '23:30')
    await expect(moveVisit(actor, { ...visit, tableIds: [b2] }))
      .rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
    await expect(mergeVisitTables(actor, { ...visit, tableIds: [tableId, b2] }))
      .rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
    expect(await seatedSessions(visit.visitId)).toEqual([[tableId, 1]])
  })

  it('không chuyển sang bàn đang có khách khác ngồi', async () => {
    const visit = await walkIn()
    await walkIn(b2)
    await expect(moveVisit(actor, { ...visit, tableIds: [b2] }))
      .rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
  })

  it('ghép thêm bàn có booking phiên sau: được, mọi bàn của khách mang chung một phiên trống', async () => {
    await book(b2, 1, 'Phien mot B2', '23:00')
    const visit = await walkIn()

    await mergeVisitTables(actor, { ...visit, tableIds: [tableId, b2] })

    expect(await seatedSessions(visit.visitId)).toEqual([[tableId, 2], [b2, 2]])
    expect(await holdSessions(b2)).toEqual([1])
  })

  it('hoàn tác và làm lại chuyển bàn / ghép bàn vẫn được khi bàn có booking phiên khác', async () => {
    // Khách walk-in ngồi A1 phiên 2 vì A1 đã có booking phiên 1; B2 có booking phiên 1.
    await book(tableId, 1, 'Phien mot A1', '23:00')
    await book(b2, 1, 'Phien mot B2', '23:30')
    const visit = await walkIn()
    expect(await seatedSessions(visit.visitId)).toEqual([[tableId, 2]])

    await moveVisit(deviceActor, { ...visit, tableIds: [b2] })
    const moveUndo = await compensateOperation(deviceActor, (await getUndoState(deviceActor)).undo!.operationId, 'undo')
    expect(await seatedSessions(visit.visitId)).toEqual([[tableId, 2]])
    await compensateOperation(deviceActor, moveUndo.operationId, 'redo')
    expect(await seatedSessions(visit.visitId)).toEqual([[b2, 2]])

    const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT version FROM visits WHERE id = ?', [visit.visitId])
    await mergeVisitTables(deviceActor, { visitId: visit.visitId, expectedVersion: Number(rows[0]!.version), tableIds: [tableId, b2] })
    expect(await seatedSessions(visit.visitId)).toEqual([[tableId, 2], [b2, 2]])
    const mergeUndo = await compensateOperation(deviceActor, (await getUndoState(deviceActor)).undo!.operationId, 'undo')
    expect(await seatedSessions(visit.visitId)).toEqual([[b2, 2]])
    await compensateOperation(deviceActor, mergeUndo.operationId, 'redo')
    expect(await seatedSessions(visit.visitId)).toEqual([[tableId, 2], [b2, 2]])
    expect(await holdSessions(tableId)).toEqual([1])
    expect(await holdSessions(b2)).toEqual([1])
  })

  it.each(['chuyển', 'ghép'] as const)('hoàn tác %s bàn trả khách về đúng số phiên cũ, làm lại thì lấy lại phiên mới', async (kind) => {
    await book(b2, 1, 'Phien mot B2', '23:00')
    const visit = await walkIn()
    const before = [[tableId, 1]]
    const after = kind === 'chuyển' ? [[b2, 2]] : [[tableId, 2], [b2, 2]]
    if (kind === 'chuyển') await moveVisit(deviceActor, { ...visit, tableIds: [b2] })
    else await mergeVisitTables(deviceActor, { ...visit, tableIds: [tableId, b2] })
    expect(await seatedSessions(visit.visitId)).toEqual(after)

    for (let round = 0; round < 2; round += 1) {
      await compensateOperation(deviceActor, (await getUndoState(deviceActor)).undo!.operationId, 'undo')
      expect(await seatedSessions(visit.visitId)).toEqual(before)
      await compensateOperation(deviceActor, (await getUndoState(deviceActor)).redo!.operationId, 'redo')
      expect(await seatedSessions(visit.visitId)).toEqual(after)
    }
  })

  it('ghép thêm bàn giữ nguyên số phiên khi các bàn còn trống số đó', async () => {
    await book(b2, 2, 'Phien hai B2', '23:00')
    const visit = await walkIn()
    await mergeVisitTables(actor, { ...visit, tableIds: [tableId, b2] })
    expect(await seatedSessions(visit.visitId)).toEqual([[tableId, 1], [b2, 1]])
  })
})
