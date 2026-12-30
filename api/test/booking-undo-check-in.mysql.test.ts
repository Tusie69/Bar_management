/**
 * 14/12/2026 — chạm đúp bàn đang có khách để hủy check-in (docs/superpowers/specs/2026-12-14-floor-gesture-refinements-design.md).
 */
import type { RowDataPacket } from 'mysql2/promise'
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
  createBooking,
  createWalkIn,
  undoBookingCheckIn,
  type BookingView,
} from '../src/modules/bookings/booking.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { mergeVisitTables, moveVisit } from '../src/modules/visits/visit.repository.js'

const integrationEnabled = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
const mysqlDescribe = integrationEnabled ? describe : describe.skip
const organizationId = env.organizationId
const venueId = env.venueId
const userId = 9401
const membershipId = 9401
const tableOne = 9401
const tableTwo = 9402
const actor: AuthenticatedActor = { organizationId, venueId, userId, membershipId }
const checkInNow = new Date('2030-10-24T19:00:00+07:00')
const minutes = (n: number) => new Date(checkInNow.getTime() + n * 60_000)
const password = 'Undo check-in integration password'
let passwordHash = ''

async function clearOperationalData(): Promise<void> {
  for (const statement of [
    'DELETE FROM bill_lines', 'DELETE FROM bills', 'DELETE FROM pending_orders', 'DELETE FROM sales_order_lines', 'DELETE FROM sales_orders',
    'DELETE FROM booking_call_logs', 'DELETE FROM operation_log', 'DELETE FROM reception_guest_counts', 'DELETE FROM table_turns',
    'DELETE FROM table_allocations', 'DELETE FROM table_group_members', 'DELETE FROM table_group_day_plans',
    'DELETE FROM table_groups', 'DELETE FROM table_holds', 'DELETE FROM waitlist_table_preferences',
    'DELETE FROM waitlist_contact_attempts', 'DELETE FROM waitlist_entries', 'DELETE FROM reservations',
    'DELETE FROM visits', 'DELETE FROM customers', 'DELETE FROM table_combination_members',
    'DELETE FROM table_combinations', 'DELETE FROM dining_tables', 'DELETE FROM zones', 'DELETE FROM floors',
    'DELETE FROM auth_sessions', 'DELETE FROM membership_roles', 'DELETE FROM memberships',
    'DELETE FROM idempotency_keys', 'DELETE FROM users', 'DELETE FROM booking_sources', 'DELETE FROM venues',
    'DELETE FROM organizations',
  ]) await databasePool.execute(statement)
}

async function resetFixture(): Promise<void> {
  await clearOperationalData()
  await databasePool.execute('INSERT INTO organizations (id, code, name) VALUES (?, ?, ?)',
    [organizationId, `UNDO_${organizationId}`, 'Undo check-in test'])
  await databasePool.execute(
    `INSERT INTO venues (id, organization_id, code, name, timezone, business_day_start_local, business_day_cutoff_local)
     VALUES (?, ?, ?, ?, 'Asia/Ho_Chi_Minh', '17:00:00', '05:00:00')`,
    [venueId, organizationId, `UNDO_${venueId}`, 'Undo venue'])
  await databasePool.execute(
    `INSERT INTO users (id, username, display_name, password_hash, status) VALUES (?, 'undo_reception', 'Undo reception', ?, 'ACTIVE')`,
    [userId, passwordHash])
  await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id, status) VALUES (?, ?, ?, \'ACTIVE\')',
    [membershipId, organizationId, userId])
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
     SELECT ?, ?, id, ? FROM roles WHERE code = 'RECEPTIONIST'`,
    [organizationId, membershipId, venueId])
  await databasePool.execute(`INSERT INTO zones (id, organization_id, venue_id, code, name) VALUES (9401, ?, ?, 'MAIN', 'Main')`,
    [organizationId, venueId])
  await databasePool.execute(
    `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES (?, ?, ?, 9401, 'T1', 'Table 1', 'TABLE', 4, 10, 10), (?, ?, ?, 9401, 'T2', 'Table 2', 'TABLE', 4, 20, 20)`,
    [tableOne, organizationId, venueId, tableTwo, organizationId, venueId])
  await databasePool.execute(
    `INSERT INTO booking_sources (id, organization_id, code, name, sort_order) VALUES (9401, ?, 'HOTLINE', 'Hotline', 1)`,
    [organizationId])
}

async function row(sql: string, values: (string | number)[]): Promise<RowDataPacket> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(sql, values)
  if (!rows[0]) throw new Error('Expected a database row')
  return rows[0]
}

async function rows(sql: string, values: (string | number)[]): Promise<RowDataPacket[]> {
  const [result] = await databasePool.execute<RowDataPacket[]>(sql, values)
  return result
}

/** Booking đã check-in lúc `checkInNow`; trả booking, mã lượt khách và phiên bản lượt khách. */
async function checkedIn(tableIds = [tableOne]): Promise<{ booking: BookingView; visitId: number; visitVersion: number }> {
  const created = await createBooking(actor, {
    guestName: 'Lan', partySize: 4, expectedAt: '2030-10-24T21:00:00+07:00', businessDate: '2030-10-24',
    sourceCode: 'HOTLINE', classification: 'UNCLASSIFIED', note: '',
  })
  const assigned = await assignBookingTables(actor, created.id, created.version, tableIds)
  const booking = await checkInBooking(actor, assigned.id, assigned.version, checkInNow)
  // Giờ check-in máy chủ ghi theo đồng hồ thật; ghim về `checkInNow` để mốc 15 phút kiểm được.
  await databasePool.execute('UPDATE reservations SET checked_in_at = ? WHERE id = ?',
    [checkInNow.toISOString().slice(0, 23).replace('T', ' '), booking.id])
  const visit = await row('SELECT v.id, v.version FROM visits AS v JOIN reservations AS r ON r.visit_id = v.id WHERE r.id = ?', [booking.id])
  return { booking, visitId: Number(visit.id), visitVersion: Number(visit.version) }
}

mysqlDescribe('undo booking check-in (MySQL)', () => {
  beforeAll(async () => { passwordHash = await hashPassword(password) })
  beforeEach(async () => { await resetFixture() })
  afterAll(async () => { await clearOperationalData() })

  it('returns the booking to BOOKED on the same tables', async () => {
    const { booking, visitId, visitVersion } = await checkedIn()
    const undone = await undoBookingCheckIn(actor, visitId, visitVersion, minutes(5))
    expect(undone).toMatchObject({ id: booking.id, status: 'BOOKED', tableCodes: ['T1'] })
    expect(undone.version).toBeGreaterThan(booking.version)
    const reservation = await row('SELECT visit_id, checked_in_at, checked_in_by_user_id, party_size FROM reservations WHERE id = ?', [booking.id])
    expect(reservation).toMatchObject({ visit_id: null, checked_in_at: null, checked_in_by_user_id: null, party_size: 4 })
    const holds = await rows('SELECT id, status FROM table_holds WHERE reservation_id = ?', [booking.id])
    expect(holds.map((h) => String(h.status))).toEqual(['ACTIVE'])
    const open = await rows(`SELECT table_id, kind FROM table_allocations WHERE released_at IS NULL`, [])
    expect(open.map((a) => [Number(a.table_id), String(a.kind)])).toEqual([[tableOne, 'HOLD']])
    const visit = await row('SELECT end_reason, ended_at FROM visits WHERE id = ?', [visitId])
    expect(visit.end_reason).toBe('ENTRY_ERROR')
    expect(visit.ended_at).not.toBeNull()
    expect(await rows('SELECT id FROM table_turns WHERE visit_id = ?', [visitId])).toHaveLength(0)
    const log = await row('SELECT action, is_undoable FROM operation_log WHERE action = ?', ['RESERVATION_CHECKIN_REVERTED'])
    expect(Number(log.is_undoable)).toBe(0)
    const floor = await getFloorProjection(actor, '2030-10-24')
    const claim = floor.tables.find((t) => t.tableId === tableOne)?.claim
    expect(claim).toMatchObject({ reservationId: booking.id })
    expect(claim).not.toHaveProperty('visitId', visitId)
  })

  it('restores the hold on the tables the guest sits at now', async () => {
    const { booking, visitId, visitVersion } = await checkedIn([tableOne])
    const usage = await row('SELECT session_no FROM table_allocations WHERE visit_id = ? AND released_at IS NULL', [visitId])
    const moved = await moveVisit(actor, { visitId, expectedVersion: visitVersion, tableIds: [tableTwo] })
    await undoBookingCheckIn(actor, visitId, moved.version, minutes(5))
    const open = await rows(
      `SELECT a.table_id, a.kind, a.session_no FROM table_allocations AS a JOIN table_holds AS h ON h.id = a.hold_id
       WHERE h.reservation_id = ? AND a.released_at IS NULL`, [booking.id])
    expect(open.map((a) => [Number(a.table_id), String(a.kind), Number(a.session_no)])).toEqual([[tableTwo, 'HOLD', Number(usage.session_no)]])
  })

  /** Booking phiên 2: số phiên khi trả chỗ giữ lấy từ booking, kể cả khi khách đã đổi/ghép bàn. */
  async function sessionTwo(tableIds = [tableOne]) {
    const checked = await checkedIn(tableIds)
    await databasePool.execute('UPDATE reservations SET session_no = 2 WHERE id = ?', [checked.booking.id])
    await databasePool.execute('UPDATE table_allocations SET session_no = 2 WHERE visit_id = ? AND released_at IS NULL',
      [checked.visitId])
    return checked
  }

  async function openHold(bookingId: number) {
    const open = await rows(
      `SELECT a.table_id, a.session_no FROM table_allocations AS a JOIN table_holds AS h ON h.id = a.hold_id
       WHERE h.reservation_id = ? AND a.released_at IS NULL ORDER BY a.table_id`, [bookingId])
    return open.map((a) => [Number(a.table_id), Number(a.session_no)])
  }

  it('keeps the booking session when the guest was moved before the undo', async () => {
    const { booking, visitId, visitVersion } = await sessionTwo()
    const moved = await moveVisit(actor, { visitId, expectedVersion: visitVersion, tableIds: [tableTwo] })
    await undoBookingCheckIn(actor, visitId, moved.version, minutes(5))
    expect(await openHold(booking.id)).toEqual([[tableTwo, 2]])
    expect(Number((await row('SELECT session_no FROM reservations WHERE id = ?', [booking.id])).session_no)).toBe(2)
  })

  it('gives every table of a combined guest one session', async () => {
    const { booking, visitId, visitVersion } = await sessionTwo()
    const merged = await mergeVisitTables(actor, { visitId, expectedVersion: visitVersion, tableIds: [tableOne, tableTwo] })
    await undoBookingCheckIn(actor, visitId, merged.visit.version, minutes(5))
    expect(await openHold(booking.id)).toEqual([[tableOne, 2], [tableTwo, 2]])
  })

  it('takes a free session when another booking already holds that session on the new table', async () => {
    const { booking, visitId, visitVersion } = await sessionTwo()
    // Bàn mới đã có booking phiên 2: chuyển bàn vẫn được (14/12/2026), khách lấy phiên khác trên bàn đó.
    const later = await createBooking(actor, {
      guestName: 'Minh', partySize: 2, expectedAt: '2030-10-24T23:00:00+07:00', businessDate: '2030-10-24',
      sourceCode: 'HOTLINE', classification: 'UNCLASSIFIED', note: '',
    })
    await assignBookingTables(actor, later.id, later.version, [tableTwo])
    await databasePool.execute(
      `UPDATE table_allocations AS a JOIN table_holds AS h ON h.id = a.hold_id SET a.session_no = 2
       WHERE h.reservation_id = ? AND a.released_at IS NULL`, [later.id])
    await databasePool.execute('UPDATE reservations SET session_no = 2 WHERE id = ?', [later.id])
    const moved = await moveVisit(actor, { visitId, expectedVersion: visitVersion, tableIds: [tableTwo] })
    await undoBookingCheckIn(actor, visitId, moved.version, minutes(5))
    const [[table, sessionNo]] = await openHold(booking.id) as [[number, number]]
    expect(table).toBe(tableTwo)
    expect(sessionNo).not.toBe(2)
    expect(Number((await row('SELECT session_no FROM reservations WHERE id = ?', [booking.id])).session_no)).toBe(sessionNo)
  })

  it('rejects when the visit has an order', async () => {
    const { booking, visitId, visitVersion } = await checkedIn()
    await databasePool.execute(
      `INSERT INTO sales_orders (organization_id, venue_id, visit_id, visit_sequence, business_date,
         ordered_by_user_id, ordered_by_membership_id, line_count, item_count, total_amount_vnd)
       VALUES (?, ?, ?, 1, '2030-10-24', ?, ?, 1, 1, 50000)`,
      [organizationId, venueId, visitId, userId, membershipId])
    await expect(undoBookingCheckIn(actor, visitId, visitVersion, minutes(5)))
      .rejects.toMatchObject({ code: 'CHECKIN_UNDO_HAS_ORDERS', message: 'Khách đã gọi món, không hủy check-in được.' })
    expect((await row('SELECT status FROM reservations WHERE id = ?', [booking.id])).status).toBe('CHECKED_IN')
  })

  it('rejects when an order is still waiting for the zone leader (đợt 4)', async () => {
    const { visitId, visitVersion } = await checkedIn()
    await databasePool.execute(
      `INSERT INTO pending_orders (organization_id, venue_id, visit_id, business_date, ordered_by_user_id, ordered_by_membership_id,
         idempotency_key) VALUES (?, ?, ?, '2030-10-24', ?, ?, 'undo-check-in-pending')`,
      [organizationId, venueId, visitId, userId, membershipId])
    await expect(undoBookingCheckIn(actor, visitId, visitVersion, minutes(5)))
      .rejects.toMatchObject({ code: 'CHECKIN_UNDO_HAS_ORDERS' })
  })

  it('rejects when the visit has a bill', async () => {
    const { visitId, visitVersion } = await checkedIn()
    await databasePool.execute(
      `INSERT INTO bills (organization_id, venue_id, visit_id, business_date, bill_code, daily_seq,
         vat_rate_basis_points, subtotal_vnd, vat_vnd, pre_round_total_vnd, rounding_adjustment_vnd, total_vnd,
         line_count, item_count, pricing_policy_snapshot, closed_by_user_id)
       VALUES (?, ?, ?, '2030-10-24', 'B301024-0001', 1, 0, 0, 0, 0, 0, 0, 0, 0, CAST('{}' AS JSON), ?)`,
      [organizationId, venueId, visitId, userId])
    await expect(undoBookingCheckIn(actor, visitId, visitVersion, minutes(5)))
      .rejects.toMatchObject({ code: 'CHECKIN_UNDO_HAS_BILL', message: 'Bàn đã có hoá đơn, không hủy check-in được.' })
  })

  it('allows exactly 15 minutes and rejects one second later', async () => {
    const late = await checkedIn([tableOne])
    await expect(undoBookingCheckIn(actor, late.visitId, late.visitVersion, new Date(minutes(15).getTime() + 1000)))
      .rejects.toMatchObject({ code: 'CHECKIN_UNDO_EXPIRED', message: 'Đã check-in quá 15 phút, không hủy được.' })
    const undone = await undoBookingCheckIn(actor, late.visitId, late.visitVersion, minutes(15))
    expect(undone.status).toBe('BOOKED')
  })

  it('rejects a walk-in visit', async () => {
    await createWalkIn(actor, { guestName: 'Walk', partySize: 2, businessDate: '2030-10-24', tableIds: [tableTwo] })
    const visit = await row('SELECT id, version FROM visits WHERE origin = ?', ['WALK_IN'])
    await expect(undoBookingCheckIn(actor, Number(visit.id), Number(visit.version), minutes(1)))
      .rejects.toMatchObject({ code: 'CHECKIN_UNDO_NOT_BOOKING', message: 'Lượt khách này không đến từ đặt bàn.' })
  })

  it('rejects a stale visit version', async () => {
    const { visitId, visitVersion } = await checkedIn()
    await expect(undoBookingCheckIn(actor, visitId, visitVersion + 7, minutes(5)))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  })

  it('checks in again after an undo', async () => {
    const { visitId, visitVersion } = await checkedIn()
    const undone = await undoBookingCheckIn(actor, visitId, visitVersion, minutes(5))
    const again = await checkInBooking(actor, undone.id, undone.version, minutes(6))
    expect(again.status).toBe('CHECKED_IN')
    const visits = await rows('SELECT id, end_reason FROM visits ORDER BY id', [])
    expect(visits).toHaveLength(2)
    expect([Number(visits[0]!.id), visits[0]!.end_reason]).toEqual([visitId, 'ENTRY_ERROR'])
    expect(visits[1]).toMatchObject({ end_reason: null })
  })

  it('exposes POST /visits/:id/undo-check-in behind visit.checkin', async () => {
    const { visitId, visitVersion } = await checkedIn()
    const agent = request.agent(app)
    const login = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin)
      .send({ username: 'undo_reception', password, portal: 'receptionist' })
    expect(login.status).toBe(200)
    const csrf = (JSON.parse(login.text) as { csrfToken: string }).csrfToken
    const send = (version: number) => agent.post(`/api/v1/visits/${visitId}/undo-check-in`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', csrf).send({ version })
    // Ghim đồng hồ nghiệp vụ 20 phút sau check-in: kết quả không phụ thuộc giờ chạy test (lúc 5 giờ sáng
    // đồng hồ thật làm bước kiểm giờ mở cửa trả mã khác).
    // Chỉ đồng hồ nghiệp vụ (`applicationNow`); giả `Date` sẽ làm phiên đăng nhập hết hạn.
    const testEnv = env.test as { fixedNow: Date | null | undefined }
    const previous = testEnv.fixedNow
    testEnv.fixedNow = minutes(20)
    try {
      const response = await send(visitVersion)
      expect(response.status).toBe(409)
      const body = JSON.parse(response.text) as { error: { code: string } }
      expect(body.error.code).toBe('CHECKIN_UNDO_EXPIRED')
    } finally {
      testEnv.fixedNow = previous
    }
  })
})
