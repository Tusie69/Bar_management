import { randomBytes } from 'node:crypto'
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { app } from '../src/app.js'
import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { hashPassword } from '../src/auth/password.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import {
  assignBookingTables,
  checkInBooking,
  closeBooking,
  createAndAssignBooking,
  createBooking,
  createWalkIn,
  mergeBookingTables,
  swapBookingTables,
  swapSeatedTables,
} from '../src/modules/bookings/booking.repository.js'
import { listActiveTableGroups, listTables } from '../src/modules/tables/table.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { runBusinessDayEndSweep } from '../src/modules/visits/business-day.worker.js'
import { closeVisit, mergeVisitTables, moveVisit } from '../src/modules/visits/visit.repository.js'

const integrationEnabled = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
const mysqlDescribe = integrationEnabled ? describe : describe.skip
const organizationId = 1
const venueId = 1
const userId = 9601
const membershipId = 9601
const tableOneId = 9601
const tableTwoId = 9602
const outOfServiceTableId = 9603
const spareTableId = 9604
const lowCapacityTableId = 9605
const barSeatOneId = 9606
const barSeatTwoId = 9607
const tableA7Id = 9608
const tableB3Id = 9609
const tableC1Id = 9610
const tableC2Id = 9611
const barSeat21Id = 9612
const actor: AuthenticatedActor = { organizationId, venueId, userId, membershipId }
const checkInNow = new Date('2030-10-24T19:00:00+07:00')
const password = randomBytes(24).toString('base64url')
let passwordHash = ''

interface AuthResponse {
  csrfToken: string
  permissions: string[]
}

async function clearFixture(): Promise<void> {
  const statements = [
    'DELETE FROM booking_call_logs',
    'DELETE FROM operation_log',
    'DELETE FROM reception_guest_counts',
    'DELETE FROM table_turns',
    'DELETE FROM table_allocations',
    'DELETE FROM table_group_members',
    'DELETE FROM table_group_day_plans',
    'DELETE FROM table_groups',
    'DELETE FROM table_holds',
    'DELETE FROM waitlist_table_preferences',
    'DELETE FROM waitlist_contact_attempts',
    'DELETE FROM waitlist_entries',
    'DELETE FROM reservations',
    'DELETE FROM visits',
    'DELETE FROM customers',
    'DELETE FROM table_combination_members',
    'DELETE FROM table_combinations',
    'DELETE FROM table_adjacencies',
    'DELETE FROM dining_tables',
    'DELETE FROM zones',
    'DELETE FROM floors',
    'DELETE FROM auth_sessions',
    'DELETE FROM membership_roles',
    'DELETE FROM memberships',
    'DELETE FROM users',
    'DELETE FROM booking_sources',
    'DELETE FROM venues',
    'DELETE FROM organizations',
  ]
  for (const statement of statements) await databasePool.execute(statement)
}

async function resetFixture(): Promise<void> {
  await clearFixture()
  await databasePool.execute('INSERT INTO organizations (id, code, name) VALUES (?, ?, ?)', [
    organizationId,
    'ASSIGNMENT_TEST',
    'Assignment integration test',
  ])
  await databasePool.execute(
    `INSERT INTO venues
      (id, organization_id, code, name, timezone, business_day_start_local, business_day_cutoff_local)
     VALUES (?, ?, 'ASSIGNMENT_TEST', 'Assignment venue', 'Asia/Ho_Chi_Minh', '17:00:00', '05:00:00')`,
    [venueId, organizationId],
  )
  await databasePool.execute(
    `INSERT INTO users (id, username, display_name, password_hash, status)
     VALUES (?, 'assignment_reception', 'Assignment reception', ?, 'ACTIVE')`,
    [userId, passwordHash],
  )
  await databasePool.execute(
    `INSERT INTO memberships (id, organization_id, user_id, status) VALUES (?, ?, ?, 'ACTIVE')`,
    [membershipId, organizationId, userId],
  )
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
     SELECT ?, ?, id, ? FROM roles WHERE code = 'RECEPTIONIST'`,
    [organizationId, membershipId, venueId],
  )
  await databasePool.execute(
    `INSERT INTO zones (id, organization_id, venue_id, code, name, sort_order)
     VALUES
       (9601, ?, ?, 'A', 'Khu A', 1),
       (9602, ?, ?, 'B', 'Khu B', 2),
       (9603, ?, ?, 'C', 'Khu C', 3),
       (9604, ?, ?, 'BAR', 'Quầy Bar', 4)`,
    [
      organizationId, venueId,
      organizationId, venueId,
      organizationId, venueId,
      organizationId, venueId,
    ],
  )
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, seq_no, pos_x, pos_y, status, is_spare)
     VALUES
      (?, ?, ?, 9601, 'A1', 'Bàn A1', 'TABLE', 4, NULL, 10, 10, 'ACTIVE', 0),
      (?, ?, ?, 9601, 'A2', 'Bàn A2', 'TABLE', 4, NULL, 20, 20, 'ACTIVE', 0),
      (?, ?, ?, 9601, 'A3', 'Bàn A3', 'TABLE', 4, NULL, 30, 30, 'OUT_OF_SERVICE', 0),
      (?, ?, ?, 9601, 'A10', 'Bàn A10', 'TABLE', 4, NULL, 40, 40, 'ACTIVE', 1),
      (?, ?, ?, 9601, 'A4', 'Bàn A4', 'TABLE', 2, NULL, 50, 50, 'ACTIVE', 0),
      (?, ?, ?, 9604, 'BAR01', 'Ghế Bar 1', 'BAR_SEAT', 1, 1, 60, 60, 'ACTIVE', 0),
      (?, ?, ?, 9604, 'BAR02', 'Ghế Bar 2', 'BAR_SEAT', 1, 2, 70, 60, 'ACTIVE', 0),
      (?, ?, ?, 9601, 'A7', 'Bàn A7', 'TABLE', 4, NULL, 500, 500, 'ACTIVE', 0),
      (?, ?, ?, 9602, 'B3', 'Bàn B3', 'TABLE', 4, NULL, 80, 80, 'ACTIVE', 0),
      (?, ?, ?, 9603, 'C1', 'Bàn C1', 'TABLE', 4, NULL, 90, 90, 'ACTIVE', 0),
      (?, ?, ?, 9603, 'C2', 'Bàn C2', 'TABLE', 4, NULL, 600, 600, 'ACTIVE', 0),
      (?, ?, ?, 9604, 'BAR21', 'Ghế Bar 21', 'BAR_SEAT', 1, 21, 700, 700, 'ACTIVE', 0)`,
    [
      tableOneId, organizationId, venueId,
      tableTwoId, organizationId, venueId,
      outOfServiceTableId, organizationId, venueId,
      spareTableId, organizationId, venueId,
      lowCapacityTableId, organizationId, venueId,
      barSeatOneId, organizationId, venueId,
      barSeatTwoId, organizationId, venueId,
      tableA7Id, organizationId, venueId,
      tableB3Id, organizationId, venueId,
      tableC1Id, organizationId, venueId,
      tableC2Id, organizationId, venueId,
      barSeat21Id, organizationId, venueId,
    ],
  )
  await databasePool.execute(
    `INSERT INTO booking_sources (id, organization_id, code, name) VALUES (9601, ?, 'HOTLINE', 'Hotline')`,
    [organizationId],
  )
}

function bookingInput(guestName: string) {
  return {
    guestName,
    partySize: 4,
    expectedAt: '2030-10-24T21:00:00+07:00',
    businessDate: '2030-10-24',
    sourceCode: 'HOTLINE',
  }
}

async function activeTableIds(reservationId: number): Promise<number[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number })[]>(
    `SELECT a.table_id FROM table_allocations a
     JOIN table_holds h ON h.id = a.hold_id
     WHERE h.reservation_id = ? AND h.status = 'ACTIVE' AND a.released_at IS NULL
     ORDER BY a.table_id`,
    [reservationId],
  )
  return rows.map((row) => Number(row.table_id))
}

mysqlDescribe('booking table assignment MySQL integration', () => {
  beforeAll(async () => {
    passwordHash = await hashPassword(password)
  })
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('assigns multiple tables and reassigns before check-in while preserving history', async () => {
    const created = await createBooking(actor, bookingInput('Assign guest'))
    const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId, tableTwoId])
    expect(assigned.tableCodes).toEqual(['A1', 'A2'])
    const reassigned = await assignBookingTables(actor, assigned.id, assigned.version, [tableTwoId])
    expect(reassigned.tableCodes).toEqual(['A2'])
    expect(await activeTableIds(created.id)).toEqual([tableTwoId])
    const [history] = await databasePool.execute<RowDataPacket[]>(
      `SELECT release_reason FROM table_allocations
       WHERE table_id = ? AND released_at IS NOT NULL ORDER BY id`,
      [tableOneId],
    )
    expect(history.at(-1)?.release_reason).toBe('MOVED')
  })

  it('reassigns a booking to multiple same-kind tables across zones', async () => {
    const created = await createBooking(actor, bookingInput('Cross-zone booking move'))
    const moved = await assignBookingTables(actor, created.id, created.version, [tableOneId, tableB3Id])
    expect(moved.tableCodes).toEqual(['A1', 'B3'])
    expect(await activeTableIds(created.id)).toEqual([tableOneId, tableB3Id])
    expect(await listActiveTableGroups(actor, '2030-10-24')).toHaveLength(1)
  })

  it('Rule 11/12/2026: swaps the tables of two booked reservations in one transaction', async () => {
    const first = await createBooking(actor, bookingInput('Swap first'))
    const second = await createBooking(actor, bookingInput('Swap second'))
    const firstAssigned = await assignBookingTables(actor, first.id, first.version, [tableOneId, tableTwoId])
    const secondAssigned = await assignBookingTables(actor, second.id, second.version, [tableB3Id])

    const swapped = await swapBookingTables(
      actor,
      { id: firstAssigned.id, version: firstAssigned.version },
      { id: secondAssigned.id, version: secondAssigned.version },
    )
    expect(swapped.first.tableCodes).toEqual(['B3'])
    expect(swapped.second.tableCodes).toEqual(['A1', 'A2'])
    expect(swapped.first.version).toBe(firstAssigned.version + 1)
    expect(swapped.second.version).toBe(secondAssigned.version + 1)
    expect(await activeTableIds(first.id)).toEqual([tableB3Id])
    expect(await activeTableIds(second.id)).toEqual([tableOneId, tableTwoId])
    const [logs] = await databasePool.execute<(RowDataPacket & { action: string; is_undoable: number })[]>(
      `SELECT action, is_undoable FROM operation_log
       WHERE entity_type = 'reservation' AND entity_id IN (?, ?) AND action = 'RESERVATION_TABLES_SWAPPED'`,
      [first.id, second.id],
    )
    expect(logs).toHaveLength(2)
    expect(logs.every((log) => Number(log.is_undoable) === 0)).toBe(true)

    // Stale version: nothing changes.
    await expect(swapBookingTables(
      actor,
      { id: first.id, version: firstAssigned.version },
      { id: second.id, version: swapped.second.version },
    )).rejects.toMatchObject({ status: 409 })
    expect(await activeTableIds(first.id)).toEqual([tableB3Id])
  })

  it('Rule 11/12/2026: refuses to swap without tables, across dates, or with itself', async () => {
    const first = await createBooking(actor, bookingInput('Swap no table'))
    const second = await createBooking(actor, bookingInput('Swap has table'))
    const secondAssigned = await assignBookingTables(actor, second.id, second.version, [tableOneId])
    await expect(swapBookingTables(
      actor, { id: first.id, version: first.version }, { id: second.id, version: secondAssigned.version },
    )).rejects.toMatchObject({ code: 'SWAP_NEEDS_TABLES' })
    await expect(swapBookingTables(
      actor, { id: second.id, version: secondAssigned.version }, { id: second.id, version: secondAssigned.version },
    )).rejects.toMatchObject({ code: 'SWAP_SAME_BOOKING' })
    const other = await createBooking(actor, {
      ...bookingInput('Swap other day'), expectedAt: '2030-10-25T21:00:00+07:00', businessDate: '2030-10-25',
    })
    const otherAssigned = await assignBookingTables(actor, other.id, other.version, [tableTwoId])
    await expect(swapBookingTables(
      actor, { id: second.id, version: secondAssigned.version }, { id: other.id, version: otherAssigned.version },
    )).rejects.toMatchObject({ code: 'SWAP_DIFFERENT_DATE' })
    expect(await activeTableIds(second.id)).toEqual([tableOneId])
  })

  describe('13/12/2026: đổi chỗ khách đang ngồi với booking hoặc khách đang ngồi khác', () => {
    const today = '2030-10-24'
    async function usage(visitId: number) {
      const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number; group_id: number | null; session_no: number })[]>(
        `SELECT table_id, group_id, session_no FROM table_allocations
         WHERE visit_id = ? AND kind = 'USAGE' AND released_at IS NULL ORDER BY table_id`,
        [visitId],
      )
      return rows.map((row) => ({
        tableId: Number(row.table_id),
        groupId: row.group_id === null ? null : Number(row.group_id),
        sessionNo: Number(row.session_no),
      }))
    }
    async function holds(reservationId: number) {
      const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number; group_id: number | null; session_no: number })[]>(
        `SELECT a.table_id, a.group_id, a.session_no FROM table_allocations a
         JOIN table_holds h ON h.id = a.hold_id
         WHERE h.reservation_id = ? AND h.status = 'ACTIVE' AND a.released_at IS NULL ORDER BY a.table_id`,
        [reservationId],
      )
      return rows.map((row) => ({
        tableId: Number(row.table_id),
        groupId: row.group_id === null ? null : Number(row.group_id),
        sessionNo: Number(row.session_no),
      }))
    }
    async function visitVersion(visitId: number) {
      const [rows] = await databasePool.execute<(RowDataPacket & { version: number })[]>(
        'SELECT version FROM visits WHERE id = ?', [visitId],
      )
      return Number(rows[0]?.version)
    }

    it('khách đang ngồi đổi chỗ với booking, giữ nguyên hai cụm, không hỏi sức chứa', async () => {
      const walkIn = await createWalkIn(actor, {
        guestName: 'Đoàn đông', partySize: 8, businessDate: today, tableIds: [tableOneId, tableTwoId],
      })
      const groupBefore = (await usage(walkIn.visitId))[0]!.groupId
      expect(groupBefore).not.toBeNull()
      const created = await createBooking(actor, bookingInput('Booking nhỏ'))
      const booked = await assignBookingTables(actor, created.id, created.version, [tableB3Id])
      const version = await visitVersion(walkIn.visitId)

      const swapped = await swapSeatedTables(
        actor,
        { kind: 'VISIT', id: walkIn.visitId, version },
        { kind: 'RESERVATION', id: booked.id, version: booked.version },
      )

      // 8 khách sang bàn 4 chỗ: không cần xác nhận sức chứa.
      expect(await usage(walkIn.visitId)).toEqual([{ tableId: tableB3Id, groupId: null, sessionNo: 1 }])
      // Booking nhận nguyên cụm cũ của đoàn khách, cùng mã cụm.
      expect((await holds(booked.id)).map((row) => [row.tableId, row.groupId])).toEqual([
        [tableOneId, groupBefore], [tableTwoId, groupBefore],
      ])
      expect(await listActiveTableGroups(actor, today)).toHaveLength(1)
      expect(swapped.first.tableCodes).toEqual(['B3'])
      expect(swapped.second.tableCodes).toEqual(['A1', 'A2'])
      expect(await visitVersion(walkIn.visitId)).toBe(version + 1)
      expect(swapped.second.version).toBe(booked.version + 1)
      const [logs] = await databasePool.execute<(RowDataPacket & { action: string; entity_type: string; changes: string })[]>(
        `SELECT action, entity_type, changes FROM operation_log
         WHERE action IN ('VISIT_TABLES_SWAPPED', 'RESERVATION_TABLES_SWAPPED') ORDER BY id`,
      )
      expect(logs.map((log) => [log.entity_type, log.action])).toEqual([
        ['visit', 'VISIT_TABLES_SWAPPED'], ['reservation', 'RESERVATION_TABLES_SWAPPED'],
      ])
      expect(JSON.stringify(logs[0]?.changes)).toContain(`"swappedWithReservationId":${booked.id}`)
      expect(JSON.stringify(logs[1]?.changes)).toContain(`"swappedWithVisitId":${walkIn.visitId}`)
    })

    it('hai khách đang ngồi đổi chỗ cho nhau; đổi thêm lần nữa là về như cũ', async () => {
      const first = await createWalkIn(actor, { guestName: 'Bàn một', partySize: 2, businessDate: today, tableIds: [tableOneId] })
      const second = await createWalkIn(actor, { guestName: 'Bàn hai', partySize: 3, businessDate: today, tableIds: [tableC1Id] })
      const swapped = await swapSeatedTables(
        actor,
        { kind: 'VISIT', id: first.visitId, version: await visitVersion(first.visitId) },
        { kind: 'VISIT', id: second.visitId, version: await visitVersion(second.visitId) },
      )
      expect(swapped.first.tableCodes).toEqual(['C1'])
      expect(swapped.second.tableCodes).toEqual(['A1'])
      await swapSeatedTables(
        actor,
        { kind: 'VISIT', id: first.visitId, version: await visitVersion(first.visitId) },
        { kind: 'VISIT', id: second.visitId, version: await visitVersion(second.visitId) },
      )
      expect((await usage(first.visitId)).map((row) => row.tableId)).toEqual([tableOneId])
      expect((await usage(second.visitId)).map((row) => row.tableId)).toEqual([tableC1Id])
    })

    it('booking phiên sau ở lại bàn; khách ngồi nhận phiên còn trống', async () => {
      const walkIn = await createWalkIn(actor, { guestName: 'Ngồi sớm', partySize: 2, businessDate: today, tableIds: [tableOneId] })
      const created = await createBooking(actor, bookingInput('Booking B3'))
      const booked = await assignBookingTables(actor, created.id, created.version, [tableB3Id])
      // B3 còn một booking phiên 2 lúc 23:30.
      const later = await createBooking(actor, {
        ...bookingInput('Phiên sau B3'), expectedAt: '2030-10-24T23:30:00+07:00', sessionNo: 2,
      })
      await assignBookingTables(actor, later.id, later.version, [tableB3Id])

      await swapSeatedTables(
        actor,
        { kind: 'VISIT', id: walkIn.visitId, version: await visitVersion(walkIn.visitId) },
        { kind: 'RESERVATION', id: booked.id, version: booked.version },
      )
      expect(await usage(walkIn.visitId)).toEqual([{ tableId: tableB3Id, groupId: null, sessionNo: 1 }])
      expect(await holds(later.id)).toEqual([{ tableId: tableB3Id, groupId: null, sessionNo: 2 }])
      expect((await holds(booked.id)).map((row) => row.tableId)).toEqual([tableOneId])
    })

    it('booking đổi sang bàn trùng số phiên thì tự lấy phiên còn trống', async () => {
      const walkIn = await createWalkIn(actor, { guestName: 'Ngồi A1', partySize: 2, businessDate: today, tableIds: [tableOneId] })
      // A1 có booking phiên 2 lúc 00:30, booking cần đổi cũng là phiên 2 lúc 21:00.
      const onA1 = await createBooking(actor, {
        ...bookingInput('Phiên 2 A1'), expectedAt: '2030-10-25T00:30:00+07:00', sessionNo: 2,
      })
      await assignBookingTables(actor, onA1.id, onA1.version, [tableOneId])
      const created = await createBooking(actor, { ...bookingInput('Phiên 2 B3'), sessionNo: 2 })
      const booked = await assignBookingTables(actor, created.id, created.version, [tableB3Id])

      await swapSeatedTables(
        actor,
        { kind: 'RESERVATION', id: booked.id, version: booked.version },
        { kind: 'VISIT', id: walkIn.visitId, version: await visitVersion(walkIn.visitId) },
      )
      const moved = await holds(booked.id)
      expect(moved.map((row) => row.tableId)).toEqual([tableOneId])
      expect(moved[0]!.sessionNo).not.toBe(2)
      const [rows] = await databasePool.execute<(RowDataPacket & { session_no: number })[]>(
        'SELECT session_no FROM reservations WHERE id = ?', [booked.id],
      )
      expect(Number(rows[0]?.session_no)).toBe(moved[0]!.sessionNo)
    })

    it('chỉ cảnh báo booking chỉ định hoặc booking khác sát giờ; xác nhận thì vẫn đổi', async () => {
      const walkIn = await createWalkIn(actor, { guestName: 'Ngồi A1', partySize: 2, businessDate: today, tableIds: [tableOneId] })
      const near = await createBooking(actor, {
        ...bookingInput('Sát giờ A1'), expectedAt: '2030-10-24T21:30:00+07:00', sessionNo: 2,
      })
      await assignBookingTables(actor, near.id, near.version, [tableOneId])
      const created = await createBooking(actor, bookingInput('Chỉ định B3'))
      const booked = await assignBookingTables(actor, created.id, created.version, [tableB3Id])
      await databasePool.execute('UPDATE reservations SET is_designated = 1 WHERE id = ?', [booked.id])
      const sides = async () => [
        { kind: 'VISIT' as const, id: walkIn.visitId, version: await visitVersion(walkIn.visitId) },
        { kind: 'RESERVATION' as const, id: booked.id, version: booked.version },
      ] as const

      const [visitSide, reservationSide] = await sides()
      const refusal = await swapSeatedTables(actor, visitSide, reservationSide).catch((error: unknown) => error)
      expect(refusal).toMatchObject({ status: 409, code: 'SWAP_CONFIRMATION_REQUIRED' })
      expect((refusal as { details: { warnings: string[] } }).details.warnings).toEqual(['DESIGNATED', 'NEAR_BOOKING'])
      expect((await holds(booked.id)).map((row) => row.tableId)).toEqual([tableB3Id])

      await swapSeatedTables(actor, visitSide, reservationSide, { warningsConfirmed: true })
      expect((await holds(booked.id)).map((row) => row.tableId)).toEqual([tableOneId])
    })

    it('route POST /bookings/swap-seated: cần đăng nhập, CSRF, và trả cảnh báo cho web xác nhận', async () => {
      const walkIn = await createWalkIn(actor, { guestName: 'Ngồi A1', partySize: 2, businessDate: today, tableIds: [tableOneId] })
      const created = await createBooking(actor, bookingInput('Chỉ định B3'))
      const booked = await assignBookingTables(actor, created.id, created.version, [tableB3Id])
      await databasePool.execute('UPDATE reservations SET is_designated = 1 WHERE id = ?', [booked.id])
      const payload = {
        first: { kind: 'VISIT', id: walkIn.visitId, version: await visitVersion(walkIn.visitId) },
        second: { kind: 'RESERVATION', id: booked.id, version: booked.version },
      }
      expect((await request(app).post('/api/v1/bookings/swap-seated')
        .set('Origin', env.webOrigin).send(payload)).status).toBe(401)
      const receptionist = request.agent(app)
      const auth = JSON.parse((await receptionist.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
        username: 'assignment_reception', password, portal: 'receptionist',
      })).text) as AuthResponse
      expect((await receptionist.post('/api/v1/bookings/swap-seated')
        .set('Origin', env.webOrigin).send(payload)).status).toBe(403)
      const warned = await receptionist.post('/api/v1/bookings/swap-seated')
        .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send(payload)
      expect(warned.status).toBe(409)
      expect(JSON.parse(warned.text)).toMatchObject({ error: { code: 'SWAP_CONFIRMATION_REQUIRED' } })
      const done = await receptionist.post('/api/v1/bookings/swap-seated')
        .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send({ ...payload, warningsConfirmed: true })
      expect(done.status).toBe(200)
      expect(JSON.parse(done.text)).toMatchObject({ first: { tableCodes: ['B3'] }, second: { tableCodes: ['A1'] } })
    })

    it('từ chối booking khác ngày, cùng một khách, phiên bản cũ và lượt đã kết thúc', async () => {
      const walkIn = await createWalkIn(actor, { guestName: 'Ngồi A1', partySize: 2, businessDate: today, tableIds: [tableOneId] })
      const tomorrow = await createBooking(actor, {
        ...bookingInput('Ngày mai'), expectedAt: '2030-10-25T21:00:00+07:00', businessDate: '2030-10-25',
      })
      const tomorrowBooked = await assignBookingTables(actor, tomorrow.id, tomorrow.version, [tableB3Id])
      const version = await visitVersion(walkIn.visitId)
      const visitSide = { kind: 'VISIT' as const, id: walkIn.visitId, version }
      await expect(swapSeatedTables(
        actor, visitSide, { kind: 'RESERVATION', id: tomorrowBooked.id, version: tomorrowBooked.version },
      )).rejects.toMatchObject({ code: 'SWAP_DIFFERENT_DATE' })
      await expect(swapSeatedTables(actor, visitSide, visitSide)).rejects.toMatchObject({ code: 'SWAP_SAME_CLAIM' })
      const other = await createWalkIn(actor, { guestName: 'Ngồi C1', partySize: 2, businessDate: today, tableIds: [tableC1Id] })
      await expect(swapSeatedTables(
        actor, { ...visitSide, version: version + 5 }, { kind: 'VISIT', id: other.visitId, version: await visitVersion(other.visitId) },
      )).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' })
      expect((await usage(walkIn.visitId)).map((row) => row.tableId)).toEqual([tableOneId])
    })
  })

  it('creates a direct Bar booking atomically for one seat and preserves classification and business date', async () => {
    const created = await createAndAssignBooking(actor, {
      ...bookingInput('Direct Bar one'),
      partySize: 1,
      phoneNumber: '0987 654 321',
      classification: 'RETURNING',
      tableIds: [barSeatOneId],
    })
    expect(created).toMatchObject({
      guestName: 'Direct Bar one',
      partySize: 1,
      businessDate: '2030-10-24',
      classification: 'RETURNING',
      phoneLast3: '321',
      tableCodes: ['BAR01'],
    })
    expect(await activeTableIds(created.id)).toEqual([barSeatOneId])
    const [stored] = await databasePool.execute<(RowDataPacket & { phone_ciphertext: Buffer })[]>(
      'SELECT phone_ciphertext FROM reservations WHERE id = ?', [created.id],
    )
    expect(stored[0]?.phone_ciphertext).toBeInstanceOf(Buffer)
    expect(stored[0]?.phone_ciphertext.toString('utf8')).not.toContain('987654321')
  })

  it('allows two guests on one Bar seat without confirmation', async () => {
    const created = await createAndAssignBooking(actor, {
      ...bookingInput('Direct Bar too large'),
      partySize: 2,
      tableIds: [barSeatTwoId],
    })
    expect(created.partySize).toBe(2)
    expect(await activeTableIds(created.id)).toEqual([barSeatTwoId])
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      'SELECT id FROM reservations WHERE contact_name = ?', ['Direct Bar too large'],
    )
    expect(rows).toHaveLength(1)
  })

  it('rejects a past direct booking before creating a reservation or allocation', async () => {
    await expect(createAndAssignBooking(actor, {
      ...bookingInput('Past direct booking'), tableIds: [tableOneId],
    }, new Date('2030-10-25T19:00:00+07:00'))).rejects.toMatchObject({ code: 'EXPECTED_AT_IN_PAST' })
    const [reservations] = await databasePool.execute<RowDataPacket[]>(
      'SELECT id FROM reservations WHERE contact_name = ?', ['Past direct booking'],
    )
    expect(reservations).toHaveLength(0)
    expect(await activeTableIds(0)).toEqual([])
  })

  it('đặt bàn trực tiếp được ghép bàn khác khu (19/12/2026) nhưng không ghép bàn với ghế Bar', async () => {
    const cross = await createAndAssignBooking(actor, {
      ...bookingInput('Direct cross zone'),
      tableIds: [tableOneId, tableB3Id],
    })
    expect(cross.tableCodes).toEqual(['A1', 'B3'])
    await expect(createAndAssignBooking(actor, {
      ...bookingInput('Direct mixed kind'),
      tableIds: [tableTwoId, barSeatOneId],
    })).rejects.toMatchObject({ code: 'TABLE_KIND_MISMATCH' })
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      `SELECT id FROM reservations WHERE contact_name = 'Direct mixed kind'`,
    )
    expect(rows).toEqual([])
  })

  it('creates one booking with a persisted group and two Bar allocations', async () => {
    const created = await createAndAssignBooking(actor, {
      ...bookingInput('Direct Bar pair'),
      partySize: 2,
      tableIds: [barSeatTwoId, barSeatOneId],
    })
    expect(created.tableCodes).toEqual(['BAR01', 'BAR02'])
    const [rows] = await databasePool.execute<(RowDataPacket & { group_id: number; table_id: number })[]>(
      `SELECT group_id, table_id FROM table_allocations
       WHERE business_date = ? AND released_at IS NULL ORDER BY table_id`,
      ['2030-10-24'],
    )
    expect(rows.map((row) => Number(row.table_id))).toEqual([barSeatOneId, barSeatTwoId])
    expect(Number(rows[0]?.group_id)).toBeGreaterThan(0)
    expect(Number(rows[1]?.group_id)).toBe(Number(rows[0]?.group_id))
    expect(await listActiveTableGroups(actor, '2030-10-24')).toHaveLength(1)
  })

  it('WALK-01/03/14 creates a canonical anonymous Walk-in with one audit and one change sequence', async () => {
    const created = await createWalkIn(actor, {
      partySize: 2, businessDate: '2030-10-24', tableIds: [tableOneId],
    })
    const [visits] = await databasePool.execute<RowDataPacket[]>(
      'SELECT origin, customer_id, contact_name, guest_count FROM visits WHERE id = ?', [created.visitId],
    )
    expect(visits).toEqual([{ origin: 'WALK_IN', customer_id: null, contact_name: 'Khách Walk-in', guest_count: 2 }])
    const [allocations] = await databasePool.execute<RowDataPacket[]>(
      'SELECT kind, visit_id, group_id FROM table_allocations WHERE visit_id = ?', [created.visitId],
    )
    expect(allocations).toEqual([{ kind: 'USAGE', visit_id: String(created.visitId), group_id: null }])
    const [audits] = await databasePool.execute<RowDataPacket[]>(
      "SELECT action, change_seq, changes FROM operation_log WHERE action = 'WALK_IN_CREATED'", [],
    )
    expect(audits).toHaveLength(1)
    expect(audits[0]?.change_seq).toBe('1')
    expect(JSON.stringify(audits[0])).not.toContain('Khách Walk-in')
    const [venues] = await databasePool.execute<RowDataPacket[]>('SELECT change_seq FROM venues WHERE id = ?', [venueId])
    expect(venues[0]?.change_seq).toBe('1')
  })

  it('WALK-02/19/20 groups distant same-zone tables and projects both as occupied', async () => {
    const created = await createWalkIn(actor, {
      guestName: 'Distant Walk-in', partySize: 6, businessDate: '2030-10-24',
      tableIds: [tableOneId, tableA7Id],
    })
    const [allocations] = await databasePool.execute<RowDataPacket[]>(
      'SELECT table_id, group_id FROM table_allocations WHERE visit_id = ? ORDER BY table_id', [created.visitId],
    )
    expect(allocations).toHaveLength(2)
    expect(Number(allocations[0]?.group_id)).toBeGreaterThan(0)
    expect(allocations[1]?.group_id).toBe(allocations[0]?.group_id)
    const projection = await getFloorProjection(actor, '2030-10-24')
    expect(projection.tables.filter((table) => [tableOneId, tableA7Id].includes(table.id)))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ id: tableOneId, state: 'IN_USE', displayState: 'IN_USE' }),
        expect.objectContaining({ id: tableA7Id, state: 'IN_USE', displayState: 'IN_USE' }),
      ]))
    expect(projection.groups).toHaveLength(1)
  })

  it('WALK-04 stores optional phone only through protected customer fields', async () => {
    const created = await createWalkIn(actor, {
      guestName: 'Phone Walk-in', phoneNumber: '0987 654 321', partySize: 2,
      businessDate: '2030-10-24', tableIds: [tableOneId],
    })
    const [rows] = await databasePool.execute<(RowDataPacket & { phone_ciphertext: Buffer })[]>(
      `SELECT v.contact_name, c.display_name, c.phone_ciphertext, c.phone_last3
       FROM visits v JOIN customers c ON c.id = v.customer_id WHERE v.id = ?`, [created.visitId],
    )
    // Yêu cầu 11/12: lượt giữ tên Lễ tân gõ, hồ sơ theo SĐT mang cùng tên.
    expect(rows[0]).toMatchObject({ contact_name: 'Phone Walk-in', display_name: 'Phone Walk-in', phone_last3: '321' })
    expect(rows[0]?.phone_ciphertext).toBeInstanceOf(Buffer)
    expect(rows[0]?.phone_ciphertext.toString('utf8')).not.toContain('987654321')
    const [audits] = await databasePool.execute<RowDataPacket[]>("SELECT * FROM operation_log WHERE action = 'WALK_IN_CREATED'")
    expect(JSON.stringify(audits)).not.toContain('0987')
    expect(JSON.stringify(audits)).not.toContain('Phone Walk-in')
  })

  it('WALK-07 allows excess guests but still rejects mixed-kind selections', async () => {
    await createWalkIn(actor, {
      partySize: 3, businessDate: '2030-10-24', tableIds: [lowCapacityTableId],
    })
    await expect(createWalkIn(actor, {
      partySize: 2, businessDate: '2030-10-24', tableIds: [tableOneId, barSeatOneId],
    })).rejects.toMatchObject({ code: 'TABLE_KIND_MISMATCH' })
    const [counts] = await databasePool.execute<RowDataPacket[]>(
      'SELECT (SELECT COUNT(*) FROM visits) visits, (SELECT COUNT(*) FROM table_allocations) allocations, (SELECT COUNT(*) FROM table_groups) group_count, (SELECT COUNT(*) FROM operation_log) audits',
    )
    expect(Object.values(counts[0] ?? {}).map(Number)).toEqual([1, 1, 0, 1])
  })

  it('19/12/2026: ghép bàn khác khu cho walk-in, khách đang ngồi và booking', async () => {
    const walkIn = await createWalkIn(actor, {
      partySize: 6, businessDate: '2030-10-24', tableIds: [tableOneId, tableB3Id],
    })
    const [walkInRows] = await databasePool.execute<(RowDataPacket & { table_id: number })[]>(
      "SELECT table_id FROM table_allocations WHERE visit_id = ? AND kind = 'USAGE' AND released_at IS NULL ORDER BY table_id",
      [walkIn.visitId],
    )
    expect(walkInRows.map((row) => Number(row.table_id))).toEqual([tableOneId, tableB3Id])
    const seated = await createWalkIn(actor, { partySize: 2, businessDate: '2030-10-24', tableIds: [tableTwoId] })
    const [visitRows] = await databasePool.execute<(RowDataPacket & { version: number })[]>(
      'SELECT version FROM visits WHERE id = ?', [seated.visitId],
    )
    const mergedVisit = await mergeVisitTables(actor, {
      visitId: seated.visitId, expectedVersion: Number(visitRows[0]!.version), tableIds: [tableTwoId, tableC1Id],
      capacityOverrideConfirmed: true,
    })
    expect(mergedVisit.group.tableIds).toEqual([tableTwoId, tableC1Id])
    const created = await createBooking(actor, bookingInput('Booking khác khu'))
    const assigned = await assignBookingTables(actor, created.id, created.version, [tableA7Id])
    const mergedBooking = await mergeBookingTables(actor, assigned.id, assigned.version, [tableA7Id, tableC2Id], true)
    expect(mergedBooking.group.tableIds).toEqual([tableA7Id, tableC2Id])
  })

  it('WALK-08 permits only one concurrent Walk-in on the same table', async () => {
    const outcomes = await Promise.allSettled([
      createWalkIn(actor, { guestName: 'Race one', partySize: 2, businessDate: '2030-10-24', tableIds: [tableOneId] }),
      createWalkIn(actor, { guestName: 'Race two', partySize: 2, businessDate: '2030-10-24', tableIds: [tableOneId] }),
    ])
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1)
    const [counts] = await databasePool.execute<RowDataPacket[]>(
      "SELECT (SELECT COUNT(*) FROM visits) visits, (SELECT COUNT(*) FROM table_allocations WHERE released_at IS NULL) allocations",
    )
    expect([Number(counts[0]?.visits), Number(counts[0]?.allocations)]).toEqual([1, 1])
  })

  // Kết quả tuỳ lệnh nào vào trước: walk-in trước thì booking phiên 1 bị từ chối; booking trước thì walk-in lấy
  // phiên trống kế tiếp (chốt 05/12/2026). Cả hai thứ tự đều không được có hai chỗ cùng phiên.
  it('WALK-09 never puts a concurrent direct booking and Walk-in in the same session', async () => {
    const outcomes = await Promise.allSettled([
      createAndAssignBooking(actor, { ...bookingInput('Direct race'), tableIds: [tableOneId] }),
      createWalkIn(actor, { guestName: 'Walk-in race', partySize: 2,
        businessDate: '2030-10-24', tableIds: [tableOneId] }),
    ])
    const [booking, walkIn] = outcomes
    expect(walkIn.status).toBe('fulfilled')
    const [allocations] = await databasePool.execute<RowDataPacket[]>(
      'SELECT kind, session_no FROM table_allocations WHERE released_at IS NULL ORDER BY session_no',
    )
    const [reservations] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM reservations')
    const seats = allocations.map((row) => `${row.kind}:${row.session_no}`)
    if (booking.status === 'rejected') {
      expect(booking.reason).toMatchObject({ status: 409 })
      expect(seats).toEqual(['USAGE:1'])
      expect(reservations).toHaveLength(0)
    } else {
      expect(seats).toEqual(['HOLD:1', 'USAGE:2'])
      expect(reservations).toHaveLength(1)
    }
  })

  it('WALK-15 rolls back Visit, group, allocations and change sequence when audit insertion fails', async () => {
    await databasePool.query(
      `ALTER TABLE operation_log ADD CONSTRAINT ck_test_reject_walkin CHECK (action <> 'WALK_IN_CREATED')`,
    )
    try {
      await expect(createWalkIn(actor, {
        partySize: 6, businessDate: '2030-10-24', tableIds: [tableOneId, tableA7Id],
      })).rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    } finally {
      await databasePool.query('ALTER TABLE operation_log DROP CHECK ck_test_reject_walkin')
    }
    const [counts] = await databasePool.execute<RowDataPacket[]>(
      'SELECT (SELECT COUNT(*) FROM visits) visits, (SELECT COUNT(*) FROM table_allocations) allocations, (SELECT COUNT(*) FROM table_groups) group_count, (SELECT change_seq FROM venues WHERE id = 1) change_seq',
    )
    expect(Object.values(counts[0] ?? {}).map(Number)).toEqual([0, 0, 0, 0])
  })

  it('WALK-16 rejects a table belonging to another venue', async () => {
    await databasePool.execute("INSERT INTO venues (id, organization_id, code, name) VALUES (2, ?, 'OTHER_VENUE', 'Other venue')", [organizationId])
    await databasePool.execute("INSERT INTO zones (id, organization_id, venue_id, code, name) VALUES (9699, ?, 2, 'OTHER', 'Other')", [organizationId])
    await databasePool.execute(
      "INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y) VALUES (9699, ?, 2, 9699, 'X1', 'X1', 'TABLE', 4, 0, 0)",
      [organizationId],
    )
    await expect(createWalkIn(actor, {
      partySize: 2, businessDate: '2030-10-24', tableIds: [9699],
    })).rejects.toMatchObject({ code: 'TABLE_NOT_FOUND' })
    const [visits] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM visits')
    expect(visits).toHaveLength(0)
  })

  /**
   * WALK-18 sau chốt 05/12/2026 (a Hưng): walk-in không còn bị chặn bởi chỗ giữ của booking —
   * nó đi sang phiên còn trống. Điều phải giữ vẫn nguyên: chỗ giữ của booking KHÔNG bị cướp.
   */
  it('WALK-18 preserves an existing confirmed booking allocation', async () => {
    const booking = await createAndAssignBooking(actor, { ...bookingInput('Priority booking'), tableIds: [tableOneId] })
    const walkIn = await createWalkIn(actor, {
      partySize: 2, businessDate: '2030-10-24', tableIds: [tableOneId],
    })
    expect(walkIn.visitId).toBeGreaterThan(0)
    expect(await activeTableIds(booking.id)).toEqual([tableOneId])
    const [sessions] = await databasePool.execute<(RowDataPacket & { kind: string; session_no: number })[]>(
      `SELECT kind, session_no FROM table_allocations
       WHERE table_id = ? AND released_at IS NULL ORDER BY session_no`,
      [tableOneId],
    )
    expect(sessions.map((row) => `${row.kind}#${Number(row.session_no)}`)).toEqual(['HOLD#1', 'USAGE#2'])
  })

  it('allows only one concurrent direct booking for the same table', async () => {
    const outcomes = await Promise.allSettled([
      createAndAssignBooking(actor, { ...bookingInput('Direct race one'), tableIds: [tableOneId] }),
      createAndAssignBooking(actor, { ...bookingInput('Direct race two'), tableIds: [tableOneId] }),
    ])
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1)
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      `SELECT id FROM reservations WHERE contact_name IN ('Direct race one', 'Direct race two')`,
    )
    expect(rows).toHaveLength(1)
  })

  it('rolls back reservation, hold, group and allocations when direct booking audit fails', async () => {
    await databasePool.query(
      `ALTER TABLE operation_log ADD CONSTRAINT ck_test_reject_direct
       CHECK (action <> 'RESERVATION_CREATED_AND_ASSIGNED')`,
    )
    try {
      await expect(createAndAssignBooking(actor, {
        ...bookingInput('Direct rollback'),
        tableIds: [tableOneId, tableTwoId],
      })).rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    } finally {
      await databasePool.query('ALTER TABLE operation_log DROP CHECK ck_test_reject_direct')
    }
    const [reservations] = await databasePool.execute<RowDataPacket[]>(
      'SELECT id FROM reservations WHERE contact_name = ?', ['Direct rollback'],
    )
    expect(reservations).toEqual([])
    expect(await listActiveTableGroups(actor, '2030-10-24')).toEqual([])
    expect(await activeTableIds(0)).toEqual([])
  })

  it('rejects missing, out-of-service, spare, unchanged, and terminal assignments', async () => {
    const created = await createBooking(actor, bookingInput('Validation guest'))
    await expect(assignBookingTables(actor, 999999, 1, [tableOneId]))
      .rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND' })
    await expect(assignBookingTables(actor, created.id, created.version, [999999]))
      .rejects.toMatchObject({ code: 'TABLE_NOT_FOUND' })
    await expect(assignBookingTables(actor, created.id, created.version, [outOfServiceTableId]))
      .rejects.toMatchObject({ code: 'TABLE_NOT_FOUND' })
    await expect(assignBookingTables(actor, created.id, created.version, [spareTableId]))
      .rejects.toMatchObject({ code: 'SPARE_TABLE_NOT_BOOKABLE' })
    const overCapacity = await assignBookingTables(actor, created.id, created.version, [lowCapacityTableId])
    const assigned = await assignBookingTables(actor, created.id, overCapacity.version, [tableOneId])
    await expect(assignBookingTables(actor, assigned.id, assigned.version, [tableOneId]))
      .rejects.toMatchObject({ code: 'TABLE_ASSIGNMENT_UNCHANGED' })
    const cancelled = await closeBooking(actor, assigned.id, assigned.version, 'CANCELLED')
    await expect(assignBookingTables(actor, cancelled.id, cancelled.version, [tableTwoId]))
      .rejects.toMatchObject({ code: 'BOOKING_NOT_ASSIGNABLE' })
  })

  it('rolls back reassign on table conflict and rejects a stale version', async () => {
    const first = await createBooking(actor, bookingInput('First guest'))
    const firstAssigned = await assignBookingTables(actor, first.id, first.version, [tableOneId])
    const second = await createBooking(actor, bookingInput('Second guest'))
    await assignBookingTables(actor, second.id, second.version, [tableTwoId])
    await expect(assignBookingTables(actor, firstAssigned.id, firstAssigned.version, [tableTwoId]))
      .rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
    expect(await activeTableIds(first.id)).toEqual([tableOneId])
    await expect(assignBookingTables(actor, firstAssigned.id, first.version, [tableOneId]))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  })

  it('allows only one concurrent assignment for one booking version', async () => {
    const created = await createBooking(actor, bookingInput('Concurrent guest'))
    const outcomes = await Promise.allSettled([
      assignBookingTables(actor, created.id, created.version, [tableOneId]),
      assignBookingTables(actor, created.id, created.version, [tableTwoId]),
    ])
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected')
    expect(rejected?.status).toBe('rejected')
    if (rejected?.status === 'rejected') expect(rejected.reason).toMatchObject({ code: 'VERSION_CONFLICT' })
    expect(await activeTableIds(created.id)).toHaveLength(1)
  })

  it('merges A1 with distant A7 in the same zone and carries the group through check-in', async () => {
    const created = await createBooking(actor, bookingInput('Merged guest'))
    const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
    const merged = await mergeBookingTables(actor, assigned.id, assigned.version, [tableOneId, tableA7Id])
    expect(merged.group.tableIds).toEqual([tableOneId, tableA7Id])
    expect(await listActiveTableGroups(actor, '2030-10-24')).toEqual([
      { id: merged.group.id, symbolNo: merged.group.symbolNo, tableIds: [tableOneId, tableA7Id] },
    ])
    await checkInBooking(actor, merged.booking.id, merged.booking.version, checkInNow)
    const [usageRows] = await databasePool.execute<(RowDataPacket & { group_id: number })[]>(
      `SELECT group_id FROM table_allocations
       WHERE visit_id IS NOT NULL AND kind = 'USAGE' AND released_at IS NULL ORDER BY table_id`,
    )
    expect(usageRows.map((row) => Number(row.group_id))).toEqual([merged.group.id, merged.group.id])
  })

  it('rejects a table occupied by another booking (ghép khác khu: xem test walk-in/booking khác khu)', async () => {
    const first = await createBooking(actor, bookingInput('Merge first'))
    const firstAssigned = await assignBookingTables(actor, first.id, first.version, [tableOneId])
    const second = await createBooking(actor, bookingInput('Merge second'))
    await assignBookingTables(actor, second.id, second.version, [tableTwoId])
    await expect(mergeBookingTables(actor, firstAssigned.id, firstAssigned.version, [tableOneId, tableTwoId]))
      .rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
    expect(await activeTableIds(first.id)).toEqual([tableOneId])
  })

  it('allows only one merge for a booking version', async () => {
    const created = await createBooking(actor, bookingInput('Concurrent merge'))
    const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
    const outcomes = await Promise.allSettled([
      mergeBookingTables(actor, assigned.id, assigned.version, [tableOneId, tableTwoId]),
      mergeBookingTables(actor, assigned.id, assigned.version, [tableOneId, tableTwoId]),
    ])
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1)
  })

  it('merges distant C1 + C2 for an active visit and dissolves the group after release', async () => {
    const walkIn = await createWalkIn(actor, {
      guestName: 'Visit merge',
      partySize: 3,
      businessDate: '2030-10-24',
      tableIds: [tableC1Id],
    })
    const merged = await mergeVisitTables(actor, {
      visitId: walkIn.visitId,
      expectedVersion: 1,
      tableIds: [tableC1Id, tableC2Id],
    })
    expect(merged.group.tableIds).toEqual([tableC1Id, tableC2Id])
    expect(await listActiveTableGroups(actor, '2030-10-24')).toHaveLength(1)
    await closeVisit(actor, {
      visitId: walkIn.visitId,
      expectedVersion: merged.visit.version,
      mode: 'MANUAL',
      reason: 'GUEST_LEFT',
    })
    expect(await listActiveTableGroups(actor, '2030-10-24')).toEqual([])
    const [rows] = await databasePool.execute<(RowDataPacket & { dissolved_at: Date | null })[]>(
      'SELECT dissolved_at FROM table_groups WHERE id = ?', [merged.group.id],
    )
    expect(rows[0]?.dissolved_at).not.toBeNull()
  })

  it('moves a six-person visit to multiple tables across zones without requiring adjacency configuration', async () => {
    const walkIn = await createWalkIn(actor, {
      guestName: 'Multi-table move',
      partySize: 6,
      businessDate: '2030-10-24',
      tableIds: [tableOneId, tableTwoId],
    })
    const moved = await moveVisit(actor, {
      visitId: walkIn.visitId,
      expectedVersion: 1,
      tableIds: [lowCapacityTableId, tableB3Id],
    })
    expect(moved.previousTables.map((table) => table.code)).toEqual(['A1', 'A2'])
    expect(moved.tables.map((table) => table.code)).toEqual(['A4', 'B3'])
    const [active] = await databasePool.execute<(RowDataPacket & { table_id: number; group_id: number })[]>(
      `SELECT table_id, group_id FROM table_allocations
       WHERE visit_id = ? AND kind = 'USAGE' AND released_at IS NULL ORDER BY table_id`,
      [walkIn.visitId],
    )
    expect(active.map((row) => Number(row.table_id))).toEqual([lowCapacityTableId, tableB3Id])
    expect(Number(active[0]?.group_id)).toBeGreaterThan(0)
    expect(Number(active[1]?.group_id)).toBe(Number(active[0]?.group_id))
    expect(await listActiveTableGroups(actor, '2030-10-24')).toHaveLength(1)
  })

  it('keeps an open visit visible across business dates and blocks moving another visit onto its table', async () => {
    const previousDateVisit = await createWalkIn(actor, {
      guestName: 'Still seated from previous date',
      partySize: 4,
      businessDate: '2030-10-23',
      tableIds: [tableOneId],
    })
    const currentVisit = await createWalkIn(actor, {
      guestName: 'Current date visit',
      partySize: 4,
      businessDate: '2030-10-24',
      tableIds: [tableTwoId],
    })

    const currentFloor = await listTables(actor, '2030-10-24')
    const occupiedFromPreviousDate = currentFloor.find((table) => table.id === tableOneId)
    expect(occupiedFromPreviousDate?.state).toBe('IN_USE')
    expect(occupiedFromPreviousDate?.activeVisit?.id).toBe(previousDateVisit.visitId)

    await expect(moveVisit(actor, {
      visitId: currentVisit.visitId,
      expectedVersion: 1,
      tableIds: [tableOneId],
    })).rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
  })

  it('automatically closes an open visit and releases every table exactly at business-day end', async () => {
    const walkIn = await createWalkIn(actor, {
      guestName: 'End of business day',
      partySize: 6,
      businessDate: '2030-10-24',
      tableIds: [tableOneId, tableTwoId],
    })

    expect(await runBusinessDayEndSweep({
      organizationId,
      venueId,
      now: new Date('2030-10-24T21:59:59.999Z'),
    })).toEqual({ closed: 0, skipped: 0 })

    expect(await runBusinessDayEndSweep({
      organizationId,
      venueId,
      now: new Date('2030-10-24T22:00:00.000Z'),
    })).toEqual({ closed: 1, skipped: 0 })
    expect(await runBusinessDayEndSweep({
      organizationId,
      venueId,
      now: new Date('2030-10-24T22:00:01.000Z'),
    })).toEqual({ closed: 0, skipped: 0 })

    const [visitRows] = await databasePool.execute<(RowDataPacket & {
      ended_at: Date | null
      ended_by_user_id: number | null
      end_reason: string | null
      version: number
    })[]>('SELECT ended_at, ended_by_user_id, end_reason, version FROM visits WHERE id = ?', [walkIn.visitId])
    expect(visitRows[0]).toMatchObject({
      ended_by_user_id: null,
      end_reason: 'BUSINESS_DAY_END',
      version: 2,
    })
    expect(visitRows[0]?.ended_at).not.toBeNull()

    const [allocations] = await databasePool.execute<(RowDataPacket & {
      released_at: Date | null
      released_by_user_id: number | null
      release_reason: string | null
    })[]>(
      `SELECT released_at, released_by_user_id, release_reason FROM table_allocations
       WHERE visit_id = ? ORDER BY table_id`,
      [walkIn.visitId],
    )
    expect(allocations).toHaveLength(2)
    expect(allocations.every((row) => row.released_at !== null)).toBe(true)
    expect(allocations.every((row) => row.released_by_user_id === null)).toBe(true)
    expect(allocations.every((row) => row.release_reason === 'BUSINESS_DAY_END')).toBe(true)

    const [auditRows] = await databasePool.execute<(RowDataPacket & { actor_kind: string; action: string })[]>(
      `SELECT actor_kind, action FROM operation_log
       WHERE entity_type = 'visit' AND entity_id = ? AND action = 'VISIT_AUTO_CLOSED_BUSINESS_DAY'`,
      [walkIn.visitId],
    )
    expect(auditRows).toEqual([{
      actor_kind: 'SYSTEM',
      action: 'VISIT_AUTO_CLOSED_BUSINESS_DAY',
    }])
  })

  it('merges Bar 1 + Bar 21 in the Bar zone and rejects a regular table mixed with a Bar seat', async () => {
    const walkIn = await createWalkIn(actor, {
      guestName: 'Bar merge',
      partySize: 1,
      businessDate: '2030-10-24',
      tableIds: [barSeatOneId],
    })
    const merged = await mergeVisitTables(actor, {
      visitId: walkIn.visitId,
      expectedVersion: 1,
      tableIds: [barSeatOneId, barSeat21Id],
    })
    expect(merged.group.tableIds).toEqual([barSeatOneId, barSeat21Id])
    await expect(mergeVisitTables(actor, {
      visitId: walkIn.visitId,
      expectedVersion: merged.visit.version,
      tableIds: [barSeatOneId, tableOneId],
    })).rejects.toMatchObject({ code: 'TABLE_KIND_MISMATCH' })
  })

  it('allows an over-capacity merge and still enforces version', async () => {
    const walkIn = await createWalkIn(actor, {
      guestName: 'Capacity merge',
      partySize: 4,
      businessDate: '2030-10-24',
      tableIds: [tableOneId],
    })
    await databasePool.execute('UPDATE visits SET guest_count = 9 WHERE id = ?', [walkIn.visitId])
    await mergeVisitTables(actor, {
      visitId: walkIn.visitId,
      expectedVersion: 1,
      tableIds: [tableOneId, tableA7Id],
    })
    await expect(mergeVisitTables(actor, {
      visitId: walkIn.visitId,
      expectedVersion: 1,
      tableIds: [tableOneId, tableA7Id],
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number })[]>(
      'SELECT table_id FROM table_allocations WHERE visit_id = ? AND released_at IS NULL', [walkIn.visitId],
    )
    expect(rows.map((row) => Number(row.table_id))).toEqual([tableOneId, tableA7Id])
  })

  it('rolls back group and allocation writes when the audit insert fails', async () => {
    const created = await createBooking(actor, bookingInput('Rollback merge'))
    const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
    await databasePool.query(
      `ALTER TABLE operation_log ADD CONSTRAINT ck_test_reject_merge
       CHECK (action <> 'RESERVATION_TABLES_MERGED')`,
    )
    try {
      await expect(mergeBookingTables(actor, assigned.id, assigned.version, [tableOneId, tableA7Id]))
        .rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    } finally {
      await databasePool.query('ALTER TABLE operation_log DROP CHECK ck_test_reject_merge')
    }
    expect(await activeTableIds(created.id)).toEqual([tableOneId])
    expect(await listActiveTableGroups(actor, '2030-10-24')).toEqual([])
  })

  it('enforces authentication, CSRF, table.assign and visit.combine at the routes', async () => {
    const created = await createBooking(actor, bookingInput('Route guest'))
    const payload = { version: created.version, tableIds: [tableOneId] }
    const directPayload = { ...bookingInput('Route direct guest'), partySize: 1, tableIds: [barSeatOneId] }
    expect((await request(app).post('/api/v1/bookings/direct')
      .set('Origin', env.webOrigin).send(directPayload)).status).toBe(401)
    expect((await request(app).post(`/api/v1/bookings/${created.id}/assign`)
      .set('Origin', env.webOrigin).send(payload)).status).toBe(401)

    const receptionist = request.agent(app)
    const auth = JSON.parse((await receptionist.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
      username: 'assignment_reception', password, portal: 'receptionist',
    })).text) as AuthResponse
    expect(auth.permissions).toContain('table.assign')
    expect((await receptionist.post('/api/v1/bookings/direct')
      .set('Origin', env.webOrigin).send(directPayload)).status).toBe(403)
    const directResponse = await receptionist.post('/api/v1/bookings/direct')
      .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send(directPayload)
    expect(directResponse.status).toBe(201)
    const directBody = JSON.parse(directResponse.text) as { booking: { tableCodes: string[] } }
    expect(directBody.booking.tableCodes).toEqual(['BAR01'])
    expect((await receptionist.post(`/api/v1/bookings/${created.id}/assign`)
      .set('Origin', env.webOrigin).send(payload)).status).toBe(403)

    const [careUser] = await databasePool.execute<ResultSetHeader>(
      `INSERT INTO users (username, display_name, password_hash, status)
       VALUES ('assignment_care', 'Assignment care', ?, 'ACTIVE')`,
      [passwordHash],
    )
    const [careMembership] = await databasePool.execute<ResultSetHeader>(
      `INSERT INTO memberships (organization_id, user_id, status) VALUES (?, ?, 'ACTIVE')`,
      [organizationId, careUser.insertId],
    )
    await databasePool.execute(
      `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
       SELECT ?, ?, id, ? FROM roles WHERE code = 'CUSTOMER_CARE'`,
      [organizationId, careMembership.insertId, venueId],
    )
    const care = request.agent(app)
    const careAuth = JSON.parse((await care.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
      username: 'assignment_care', password, portal: 'customer-care',
    })).text) as AuthResponse
    expect(careAuth.permissions).not.toContain('table.assign')
    expect((await care.post(`/api/v1/bookings/${created.id}/assign`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', careAuth.csrfToken).send(payload)).status).toBe(403)
    expect((await receptionist.post(`/api/v1/bookings/${created.id}/assign`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send(payload)).status).toBe(200)
    const assigned = await activeTableIds(created.id)
    expect(assigned).toEqual([tableOneId])
    const [versionRows] = await databasePool.execute<(RowDataPacket & { version: number })[]>(
      'SELECT version FROM reservations WHERE id = ?', [created.id],
    )
    const mergePayload = { version: Number(versionRows[0]?.version), tableIds: [tableOneId, tableTwoId] }
    expect((await receptionist.post(`/api/v1/bookings/${created.id}/merge`)
      .set('Origin', env.webOrigin).send(mergePayload)).status).toBe(403)
    expect((await receptionist.post(`/api/v1/bookings/${created.id}/merge`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send(mergePayload)).status).toBe(200)
  })
})
