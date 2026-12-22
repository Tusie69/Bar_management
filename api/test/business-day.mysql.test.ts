import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { assignBookingTables, checkInBooking, createBooking, createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { runBusinessDayEndSweep, runStaleHoldSweep } from '../src/modules/visits/business-day.worker.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, login, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' ? describe : describe.skip
const nextDate = '2030-10-25'
const cutoff = new Date('2030-10-24T22:00:00.000Z')

mysqlDescribe('business-day auto-close reconciles canonical floor and waitlist HTTP flow', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  async function checkedInAdvanceEntry() {
    await databasePool.execute(
      `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity)
       VALUES (?, ?, ?, ?, 'A2', 'A2', 'TABLE', 4)`,
      [tableId + 2, actor.organizationId, actor.venueId, tableId],
    )
    const booking = await createBooking(actor, { guestName: 'Auto-close advance', partySize: 6,
      businessDate, expectedAt: `${businessDate}T20:00:00+07:00`, sourceCode: 'HOTLINE' })
    const session = await login()
    const create = await session.agent.post('/api/v1/waitlist').set('Origin', env.webOrigin)
      .set('X-CSRF-Token', session.csrfToken).send({ kind: 'ADVANCE_RESERVATION', reservationId: booking.id,
        businessDate, contactChannel: 'IN_PERSON' })
    expect(create.status).toBe(201)
    const entryId = (create.body as { entry: { id: number } }).entry.id
    const seat = await session.agent.post(`/api/v1/waitlist/${entryId}/seat`).set('Origin', env.webOrigin)
      .set('X-CSRF-Token', session.csrfToken).send({ version: 1, tableIds: [tableId, tableId + 2] })
    expect(seat.status).toBe(200)
    const groupId = (seat.body as { groupId: number }).groupId
    await checkInBooking(actor, booking.id, 2, new Date('2030-10-24T19:00:00+07:00'))
    return { session, entryId, groupId }
  }

  it('keeps current-date occupancy, hides it from future planning, then releases it at the cutoff', async () => {
    const { session, entryId, groupId } = await checkedInAdvanceEntry()
    const [entryBefore] = await databasePool.execute<RowDataPacket[]>('SELECT * FROM waitlist_entries WHERE id = ?', [entryId])
    expect(entryBefore[0]).toMatchObject({ status: 'SEATED', close_reason_code: 'SEATED_OTHERWISE' })
    expect(await runBusinessDayEndSweep({ organizationId: actor.organizationId, venueId: actor.venueId,
      now: new Date(cutoff.getTime() - 1) })).toEqual({ closed: 0, skipped: 0 })
    const current = await session.agent.get(`/api/v1/tables?date=${businessDate}`)
    expect(current.status).toBe(200)
    expect(current.body).toMatchObject({ tables: [
      { state: 'IN_USE', staleFromPreviousDay: false, allocationBusinessDate: businessDate, activeVisit: { guestCount: 6 } },
      { state: 'IN_USE', staleFromPreviousDay: false, allocationBusinessDate: businessDate, activeVisit: { guestCount: 6 } },
    ], groups: [{ id: groupId }] })
    const futureBeforeSweep = await session.agent.get(`/api/v1/tables?date=${nextDate}`)
    expect(futureBeforeSweep.status).toBe(200)
    expect(futureBeforeSweep.body).toMatchObject({ tables: [
      { state: 'AVAILABLE', staleFromPreviousDay: false, allocationBusinessDate: null, activeVisit: null, claim: null },
      { state: 'AVAILABLE', staleFromPreviousDay: false, allocationBusinessDate: null, activeVisit: null, claim: null },
    ], groups: [] })

    expect(await runBusinessDayEndSweep({ organizationId: actor.organizationId, venueId: actor.venueId, now: cutoff }))
      .toEqual({ closed: 1, skipped: 0 })
    const after = await session.agent.get(`/api/v1/tables?date=${nextDate}`)
    expect(after.status).toBe(200)
    expect(after.body).toMatchObject({ tables: [
      { state: 'AVAILABLE', staleFromPreviousDay: false, allocationBusinessDate: null, activeVisit: null },
      { state: 'AVAILABLE', staleFromPreviousDay: false, allocationBusinessDate: null, activeVisit: null },
    ], groups: [] })
    const [groups] = await databasePool.execute<RowDataPacket[]>('SELECT dissolved_at, dissolved_by_user_id, dissolve_reason FROM table_groups WHERE id = ?', [groupId])
    expect(groups[0]?.dissolved_at).not.toBeNull()
    expect(groups[0]?.dissolved_by_user_id).toBeNull()
    expect(groups[0]?.dissolve_reason).toBe('BUSINESS_DAY_END')
    const [entryAfter] = await databasePool.execute<RowDataPacket[]>('SELECT * FROM waitlist_entries WHERE id = ?', [entryId])
    expect(entryAfter).toEqual(entryBefore)
    const [audits] = await databasePool.execute<RowDataPacket[]>(
      "SELECT action FROM operation_log WHERE entity_type <> 'auth_session' ORDER BY change_seq",
    )
    expect(audits.map((row) => String(row.action))).toEqual([
      // REC-BUG-002 (15/12/2026): check-in booking tự ghi nhật ký; khách chờ gắn với booking vẫn có dòng riêng.
      'WAITLIST_ADDED', 'WAITLIST_ASSIGNED_TO_RESERVATION', 'RESERVATION_CHECKED_IN', 'WAITLIST_SEATED',
      'VISIT_AUTO_CLOSED_BUSINESS_DAY',
    ])
    expect(await runBusinessDayEndSweep({ organizationId: actor.organizationId, venueId: actor.venueId, now: cutoff }))
      .toEqual({ closed: 0, skipped: 0 })
  })

  it('releases a hold nobody closed once its business day is over, and only then', async () => {
    // A booking that holds a table and is never checked in: the case that used
    // to leave the table permanently unmergeable, because the merge check reads
    // table_allocations without filtering by business date.
    const booking = await createBooking(actor, { guestName: 'Khach khong toi', partySize: 2,
      businessDate, expectedAt: `${businessDate}T21:00:00+07:00`, sourceCode: 'HOTLINE' })
    const assigned = await assignBookingTables(actor, booking.id, booking.version, [tableId])
    expect(assigned.tableCodes.length).toBe(1)

    const open = async () => {
      const [rows] = await databasePool.execute<RowDataPacket[]>(
        `SELECT a.id FROM table_allocations a WHERE a.hold_id IS NOT NULL AND a.released_at IS NULL`)
      return rows.length
    }
    expect(await open()).toBe(1)

    // Before the cutoff the hold is live and must not be touched.
    expect(await runStaleHoldSweep({ organizationId: actor.organizationId, venueId: actor.venueId,
      now: new Date(cutoff.getTime() - 1) })).toEqual({ released: 0, skipped: 0 })
    expect(await open()).toBe(1)

    expect(await runStaleHoldSweep({ organizationId: actor.organizationId, venueId: actor.venueId, now: cutoff }))
      .toEqual({ released: 1, skipped: 0 })
    expect(await open()).toBe(0)

    const [holds] = await databasePool.execute<RowDataPacket[]>(
      'SELECT status, released_by_user_id, release_reason_code FROM table_holds WHERE reservation_id = ?', [booking.id])
    expect(holds[0]).toMatchObject({ status: 'RELEASED', released_by_user_id: null, release_reason_code: 'BUSINESS_DAY_END' })

    // The booking is left alone: calling it a no-show is the venue's decision.
    const [reservations] = await databasePool.execute<RowDataPacket[]>(
      'SELECT status FROM reservations WHERE id = ?', [booking.id])
    expect(reservations[0]?.status).toBe('BOOKED')

    const [audits] = await databasePool.execute<RowDataPacket[]>(
      "SELECT action FROM operation_log WHERE action = 'HOLD_AUTO_RELEASED_BUSINESS_DAY'")
    expect(audits.length).toBe(1)

    // Running again finds nothing left to do.
    expect(await runStaleHoldSweep({ organizationId: actor.organizationId, venueId: actor.venueId, now: cutoff }))
      .toEqual({ released: 0, skipped: 0 })
  })

  it.each([
    ['lượt khách', 'SELECT id FROM visits WHERE ended_at IS NULL FOR UPDATE'],
    ['quán', `SELECT id FROM venues WHERE id = ${actor.venueId} FOR UPDATE`],
  ])('đánh số lượt bàn theo dữ liệu mới nhất dù phải chờ khoá %s', async (_label, lockSql) => {
    const seat = async () => (await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })).visitId
    await closeVisit(actor, { visitId: await seat(), expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    const forgotten = await seat()
    const connection = await databasePool.getConnection()
    try {
      await connection.beginTransaction()
      await connection.query(lockSql)
      const sweep = runBusinessDayEndSweep({ organizationId: actor.organizationId, venueId: actor.venueId, now: cutoff })
      await new Promise((resolve) => { setTimeout(resolve, 500) })
      // Máy khác vừa ghi thêm lượt cho đúng bàn này trong lúc bộ tự đóng đang chờ.
      await connection.execute('UPDATE table_turns SET turn_no = 5')
      await connection.commit()
      expect(await sweep).toEqual({ closed: 1, skipped: 0 })
    } finally {
      connection.release()
    }
    const [turns] = await databasePool.execute<RowDataPacket[]>('SELECT turn_no FROM table_turns WHERE visit_id = ?', [forgotten])
    expect(turns).toEqual([{ turn_no: 6 }])
  })

  it('rolls back visit, allocations, group and change sequence when system audit fails', async () => {
    await checkedInAdvanceEntry()
    async function snapshot() {
      const tables = ['visits', 'table_allocations', 'table_groups', 'waitlist_entries', 'venues', 'operation_log']
      return Promise.all(tables.map(async (table) => {
        const [rows] = await databasePool.query<RowDataPacket[]>(`SELECT * FROM ${table} ORDER BY id`)
        return rows
      }))
    }
    const before = await snapshot()
    await databasePool.query(`ALTER TABLE operation_log ADD CONSTRAINT ck_test_reject_business_day
      CHECK (action <> 'VISIT_AUTO_CLOSED_BUSINESS_DAY')`)
    try {
      await expect(runBusinessDayEndSweep({ organizationId: actor.organizationId, venueId: actor.venueId, now: cutoff }))
        .rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    } finally {
      await databasePool.query('ALTER TABLE operation_log DROP CHECK ck_test_reject_business_day')
    }
    expect(await snapshot()).toEqual(before)
  })
})
