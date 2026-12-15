/**
 * 15/12/2026 — báo cáo kiểm tra module Lễ tân: các lỗi phân quyền lượt khách và luật phiên.
 *
 *   - REC-BUG-009: quyền Trả / Đổi / Ghép bàn phải theo quyền hiệu dụng (vai trò ± quyền cấp riêng);
 *   - REC-BUG-003: sửa giờ phiên 1 không bị phiên 2 trên cùng bàn chặn, nhưng không được trùng giờ phiên 2;
 *   - REC-BUG-004: không đặt được phiên khác đúng giờ của phiên đã check-in;
 *   - REC-BUG-005: hai lễ tân đặt hai phiên cùng giờ cùng lúc thì chỉ một lệnh thành công;
 *   - REC-BUG-001: hoàn tác đổi bàn giữ đúng số phiên của booking;
 *   - REC-BUG-006: hoàn tác Trả bàn không bị booking phiên khác trên bàn chặn.
 */
import type { RowDataPacket } from 'mysql2'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import {
  assignBookingTables, checkInBooking, createAndAssignBooking, createWalkIn, updateBooking,
} from '../src/modules/bookings/booking.repository.js'
import { compensateOperation, getUndoState } from '../src/modules/operations/operation.repository.js'
import type { SessionNo } from '../src/modules/tables/table-occupancy.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

/** A1 là bàn của fixture; B2 cùng khu. */
const b2 = 9840
const nextDay = '2030-10-25'
const now = new Date(`${businessDate}T19:00:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 25_501 }
/** Tài khoản Chăm sóc khách của fixture: vai trò không có quyền `visit.end`. */
const careActor: AuthenticatedActor = { ...actor, userId: 9803, membershipId: 9803 }

async function addTable(): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y)
     VALUES (?, ?, ?, ?, 'B2', 'B2', 'TABLE', 4, 0, 10, 20)`,
    [b2, actor.organizationId, actor.venueId, tableId],
  )
}

function at(time: string): string {
  const day = Number(time.slice(0, 2)) < 12 ? nextDay : businessDate
  return `${day}T${time}:00+07:00`
}

async function book(table: number, sessionNo: SessionNo, guestName: string, time: string) {
  return createAndAssignBooking(deviceActor, {
    guestName, partySize: 2, expectedAt: at(time), businessDate,
    sourceCode: 'HOTLINE', tableIds: [table], sessionNo,
  }, now)
}

async function setOverride(userId: number, permissionCode: string, enabled: boolean): Promise<void> {
  await databasePool.execute(
    `INSERT INTO user_permission_overrides (organization_id, user_id, permission_id, is_enabled)
     SELECT ?, ?, id, ? FROM permissions WHERE code = ?`,
    [actor.organizationId, userId, enabled ? 1 : 0, permissionCode],
  )
}

async function holdSessions(table: number): Promise<number[]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT session_no FROM table_allocations
     WHERE venue_id = ? AND table_id = ? AND kind = 'HOLD' AND released_at IS NULL ORDER BY session_no`,
    [actor.venueId, table],
  )
  return rows.map((row) => Number(row.session_no))
}

async function usageSessions(visitId: number): Promise<number[][]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT table_id, session_no FROM table_allocations
     WHERE visit_id = ? AND kind = 'USAGE' AND released_at IS NULL ORDER BY table_id`,
    [visitId],
  )
  return rows.map((row) => [Number(row.table_id), Number(row.session_no)])
}

function walkIn(table = tableId) {
  return createWalkIn(deviceActor, { guestName: 'Khach ngoi', partySize: 2, businessDate, tableIds: [table] })
}

const closeInput = (visitId: number) =>
  ({ visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' }) as const

async function undoLatest(): Promise<void> {
  const state = await getUndoState(deviceActor)
  await compensateOperation(deviceActor, state.undo!.operationId, 'undo')
}

mysqlDescribe('báo cáo Lễ tân 15/12: quyền lượt khách và luật phiên', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTable()
  })
  afterAll(clearFixture)

  describe('REC-BUG-009 quyền cấp riêng', () => {
    it('tài khoản không có quyền theo vai trò nhưng được bật riêng thì Trả bàn được', async () => {
      const { visitId } = await walkIn()
      await expect(closeVisit(careActor, closeInput(visitId))).rejects.toMatchObject({ code: 'VISIT_END_FORBIDDEN' })

      await setOverride(careActor.userId, 'visit.end', true)
      await expect(closeVisit(careActor, closeInput(visitId))).resolves.toBeDefined()
    })

    it('tài khoản có quyền theo vai trò nhưng bị tắt riêng thì không Trả bàn được', async () => {
      const { visitId } = await walkIn()
      await setOverride(actor.userId, 'visit.end', false)
      await expect(closeVisit(actor, closeInput(visitId))).rejects.toMatchObject({ code: 'VISIT_END_FORBIDDEN' })
    })
  })

  describe('REC-BUG-003 sửa giờ hẹn trên bàn nhiều phiên', () => {
    it('sửa giờ phiên 1 không bị phiên 2 của bàn chặn', async () => {
      const first = await book(tableId, 1, 'Phien mot', '23:30')
      await book(tableId, 2, 'Phien hai', '00:30')

      const updated = await updateBooking(deviceActor, first.id, {
        expectedVersion: first.version, guestName: 'Phien mot', partySize: 2,
        expectedAt: at('23:45'), businessDate, sourceCode: 'HOTLINE',
      }, now)
      expect(updated.expectedAt).toBe(new Date(at('23:45')).toISOString())
      expect(await holdSessions(tableId)).toEqual([1, 2])
    })

    it('không sửa được giờ phiên 1 thành đúng giờ phiên 2', async () => {
      const first = await book(tableId, 1, 'Phien mot', '23:30')
      await book(tableId, 2, 'Phien hai', '00:30')
      await expect(updateBooking(deviceActor, first.id, {
        expectedVersion: first.version, guestName: 'Phien mot', partySize: 2,
        expectedAt: at('00:30'), businessDate, sourceCode: 'HOTLINE',
      }, now)).rejects.toMatchObject({ code: 'SESSION_TIME_TAKEN' })
    })
  })

  describe('REC-BUG-004 / 005 hai phiên trùng giờ', () => {
    it('không đặt được phiên 2 đúng giờ của phiên 1 đã check-in', async () => {
      const first = await book(tableId, 1, 'Phien mot', '21:00')
      await checkInBooking(deviceActor, first.id, first.version, now)
      await expect(book(tableId, 2, 'Phien hai', '21:00')).rejects.toMatchObject({ code: 'SESSION_TIME_TAKEN' })
    })

    it('hai lễ tân đặt hai phiên cùng giờ cùng lúc: chỉ một lệnh thành công', async () => {
      const results = await Promise.allSettled([
        book(tableId, 1, 'May A', '22:00'),
        book(tableId, 2, 'May B', '22:00'),
      ])
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult
      expect(rejected.reason).toMatchObject({ code: 'SESSION_TIME_TAKEN' })
      expect(await holdSessions(tableId)).toHaveLength(1)
    })
  })

  describe('Hoàn tác giữ đúng phiên', () => {
    it('REC-BUG-001: hoàn tác đổi bàn của booking phiên 2 trả chỗ giữ về đúng phiên 2', async () => {
      await book(tableId, 1, 'Phien mot', '20:00')
      const second = await book(tableId, 2, 'Phien hai', '23:00')

      await assignBookingTables(deviceActor, second.id, second.version, [b2])
      expect(await holdSessions(tableId)).toEqual([1])
      await undoLatest()

      expect(await holdSessions(tableId)).toEqual([1, 2])
      expect(await holdSessions(b2)).toEqual([])
    })

    it('REC-BUG-006: hoàn tác Trả bàn phiên 1 trên bàn có booking phiên 2', async () => {
      await book(tableId, 2, 'Phien hai', '23:30')
      const { visitId } = await walkIn()
      expect(await usageSessions(visitId)).toEqual([[tableId, 1]])

      await closeVisit(deviceActor, closeInput(visitId))
      await undoLatest()

      expect(await usageSessions(visitId)).toEqual([[tableId, 1]])
      expect(await holdSessions(tableId)).toEqual([2])
    })
  })
})
