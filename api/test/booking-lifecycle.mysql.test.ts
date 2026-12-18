import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { app } from '../src/app.js'
import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { hashPassword } from '../src/auth/password.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { injectIdempotencyFaultForTest } from '../src/middleware/idempotency.js'
import {
  assignBookingTables,
  checkInBooking,
  closeBooking,
  createAndAssignBooking,
  createBooking,
  createWalkIn,
  getBookingById,
  initiateBookingCall,
  recordBookingCallOutcome,
  updateBooking,
  type BookingClassification,
  type BookingView,
} from '../src/modules/bookings/booking.repository.js'
import { closeVisit, moveVisit } from '../src/modules/visits/visit.repository.js'
import { listTables } from '../src/modules/tables/table.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import {
  listNoShowCandidates,
  processNoShowCandidate,
  runNoShowSweep,
} from '../src/modules/bookings/no-show.worker.js'
import {
  createWaitlistEntry,
  listWaitlist,
  seatWaitlistEntry,
  type WaitlistEntryView,
} from '../src/modules/waitlist/waitlist.repository.js'

const integrationEnabled = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
const mysqlDescribe = integrationEnabled ? describe : describe.skip
const organizationId = env.organizationId
const venueId = env.venueId
const userId = 9301
const membershipId = 9301
const tableOneId = 9301
const tableTwoId = 9302
const tableThreeId = 9304
const sourceId = 9301
const systemUserId = 9399
const automationCutoff = new Date('2000-01-01T00:00:00.000Z')
const actor: AuthenticatedActor = { organizationId, venueId, userId, membershipId }
const checkInNow = new Date('2030-10-24T19:00:00+07:00')
const password = 'Booking integration password'
let passwordHash = ''

interface AuthResponse {
  csrfToken: string
  permissions: string[]
}

async function clearOperationalData(): Promise<void> {
  const statements = [
    'DELETE FROM booking_call_logs',
    'DELETE FROM operation_log',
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
    'DELETE FROM dining_tables',
    'DELETE FROM zones',
    'DELETE FROM floors',
    'DELETE FROM auth_sessions',
    'DELETE FROM membership_roles',
    'DELETE FROM memberships',
    'DELETE FROM idempotency_keys',
    'DELETE FROM users',
    'DELETE FROM booking_sources',
    'DELETE FROM venues',
    'DELETE FROM organizations',
  ]
  for (const statement of statements) await databasePool.execute(statement)
}

async function resetFixture(): Promise<void> {
  await clearOperationalData()
  await databasePool.execute(
    'INSERT INTO organizations (id, code, name) VALUES (?, ?, ?)',
    [organizationId, `BOOKING_${organizationId}`, 'Booking lifecycle integration test'],
  )
  await databasePool.execute(
    `INSERT INTO venues
      (id, organization_id, code, name, timezone, business_day_start_local, business_day_cutoff_local)
     VALUES (?, ?, ?, ?, 'Asia/Ho_Chi_Minh', '17:00:00', '05:00:00')`,
    [venueId, organizationId, `BOOKING_${venueId}`, 'Booking test venue'],
  )
  await databasePool.execute(
    `INSERT INTO users (id, username, display_name, password_hash, status)
     VALUES (?, 'booking_reception', 'Booking reception', ?, 'ACTIVE')`,
    [userId, passwordHash],
  )
  await databasePool.execute(
    `INSERT INTO users (id, username, display_name, password_hash, status)
     VALUES (?, 'system_no_show', 'Automatic no-show worker', ?, 'DISABLED')`,
    [systemUserId, passwordHash],
  )
  await databasePool.execute(
    'INSERT INTO memberships (id, organization_id, user_id, status) VALUES (?, ?, ?, \'ACTIVE\')',
    [membershipId, organizationId, userId],
  )
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
     SELECT ?, ?, id, ? FROM roles WHERE code = 'RECEPTIONIST'`,
    [organizationId, membershipId, venueId],
  )
  await databasePool.execute(
    `INSERT INTO zones (id, organization_id, venue_id, code, name)
     VALUES (9301, ?, ?, 'MAIN', 'Main'), (9302, ?, ?, 'OTHER', 'Other')`,
    [organizationId, venueId, organizationId, venueId],
  )
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES
      (?, ?, ?, 9301, 'T1', 'Table 1', 'TABLE', 4, 10, 10),
       (?, ?, ?, 9301, 'T2', 'Table 2', 'TABLE', 4, 20, 20),
       (?, ?, ?, 9302, 'T4', 'Table 4', 'TABLE', 4, 30, 30)`,
    [
      tableOneId, organizationId, venueId,
      tableTwoId, organizationId, venueId,
      tableThreeId, organizationId, venueId,
    ],
  )
  await databasePool.execute(
    `INSERT INTO booking_sources (id, organization_id, code, name, sort_order)
     VALUES (?, ?, 'HOTLINE', 'Hotline', 1), (?, ?, 'OTHER', 'Khác', 2)`,
    [sourceId, organizationId, sourceId + 1, organizationId],
  )
}

function bookingInput(
  date = '2030-10-24',
  time = '21:00',
  guestName = 'Test guest',
  classification: BookingClassification = 'UNCLASSIFIED',
) {
  const calendarDate = time < '05:00' ? '2030-10-25' : date
  return {
    guestName,
    partySize: 4,
    expectedAt: `${calendarDate}T${time}:00+07:00`,
    businessDate: date,
    sourceCode: 'HOTLINE',
    classification,
    note: 'Initial note',
  }
}

async function createAssignedBooking(tableId = tableOneId): Promise<BookingView> {
  const created = await createBooking(actor, bookingInput())
  return assignBookingTables(actor, created.id, created.version, [tableId])
}

async function row(sql: string, values: (string | number)[]): Promise<RowDataPacket> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(sql, values)
  const result = rows[0]
  if (!result) throw new Error('Expected a database row')
  return result
}

async function createHttpUserWithRole(username: string, roleCode: string) {
  const [user] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO users (username, display_name, password_hash, status)
     VALUES (?, ?, ?, 'ACTIVE')`,
    [username, username, passwordHash],
  )
  const [membership] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO memberships (organization_id, user_id, status) VALUES (?, ?, 'ACTIVE')`,
    [organizationId, user.insertId],
  )
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
     SELECT ?, ?, id, ? FROM roles WHERE code = ?`,
    [organizationId, membership.insertId, venueId, roleCode],
  )
  const agent = request.agent(app)
  const portal = roleCode === 'OWNER' || roleCode === 'ADMIN' ? 'admin'
    : roleCode === 'CUSTOMER_CARE' ? 'customer-care'
      : roleCode === 'CASHIER' ? 'cashier' : 'receptionist'
  const login = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({ username, password, portal })
  expect(login.status).toBe(200)
  return { agent, auth: JSON.parse(login.text) as AuthResponse }
}

function databaseDate(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

mysqlDescribe('complete booking lifecycle MySQL integration', () => {
  beforeAll(async () => {
    passwordHash = await hashPassword(password)
  })

  beforeEach(async () => {
    await resetFixture()
  })

  afterAll(async () => {
    await clearOperationalData()
  })

  describe('BA-004 phone-only booking identity', () => {
    async function bookingAgent() {
      const agent = request.agent(app)
      const login = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
        username: 'booking_reception', password, portal: 'receptionist',
      })
      expect(login.status).toBe(200)
      const auth = JSON.parse(login.text) as AuthResponse
      return (path: string, body: object, key?: string) => {
        const call = agent.post(path).set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken)
        return (key ? call.set('Idempotency-Key', key) : call).send(body)
      }
    }

    it('accepts omitted, null, empty and whitespace names when a valid phone is present', async () => {
      const send = await bookingAgent()
      const base = bookingInput()
      const variants = [
        { ...base, guestName: undefined },
        { ...base, guestName: null },
        { ...base, guestName: '' },
        { ...base, guestName: '   ' },
      ]
      for (const [index, body] of variants.entries()) {
        const response = await send('/api/v1/bookings', {
          ...body,
          phoneNumber: `09012345${String(60 + index)}`,
        }, `ba004-name-shape-${index}`)
        expect(response.status).toBe(201)
        const view = (JSON.parse(response.text) as { booking: BookingView }).booking
        expect(view).toMatchObject({ guestName: 'Khách', phoneLast3: String(560 + index) })
        expect(JSON.stringify(view)).not.toContain('09012345')
      }
      expect(Number((await row('SELECT COUNT(*) AS total FROM customers', [])).total)).toBe(4)
      expect(Number((await row('SELECT COUNT(*) AS total FROM reservations', [])).total)).toBe(4)
    })

    it('rejects a missing identity and an invalid phone-only identity', async () => {
      const send = await bookingAgent()
      const { guestName: _guestName, ...base } = bookingInput()
      void _guestName
      const missing = await send('/api/v1/bookings', base)
      expect(missing.status).toBe(400)
      expect(JSON.parse(missing.text)).toMatchObject({ error: { code: 'BOOKING_CONTACT_REQUIRED' } })
      const invalid = await send('/api/v1/bookings', { ...base, phoneNumber: '123' })
      expect(invalid.status).toBe(422)
      expect(JSON.parse(invalid.text)).toMatchObject({ error: { code: 'INVALID_PHONE_NUMBER' } })
      expect(Number((await row('SELECT COUNT(*) AS total FROM reservations', [])).total)).toBe(0)
    })

    it('deduplicates the protected customer identity and never erases its existing name', async () => {
      await createWalkIn(actor, {
        guestName: 'Tên đã lưu', phoneNumber: '090 123 4567', partySize: 2,
        businessDate: '2030-10-24', tableIds: [tableTwoId],
      })
      const { guestName: _phoneOnlyName, ...phoneOnlyInput } = bookingInput()
      void _phoneOnlyName
      const phoneOnly = await createBooking(actor, {
        ...phoneOnlyInput, phoneNumber: '090-123-4567',
      })
      expect(phoneOnly).toMatchObject({ guestName: 'Tên đã lưu', phoneLast3: '567' })
      const identity = await row(
        `SELECT COUNT(*) AS total, MAX(display_name) AS display_name,
           SUM(phone_ciphertext IS NOT NULL AND phone_hmac IS NOT NULL) AS protected
         FROM customers WHERE organization_id = ?`,
        [organizationId],
      )
      expect(Number(identity.total)).toBe(1)
      expect(identity.display_name).toBe('Tên đã lưu')
      expect(Number(identity.protected)).toBe(1)
      const reservation = await row(
        'SELECT customer_id, contact_name, phone_ciphertext, phone_hmac, phone_last3 FROM reservations WHERE id = ?',
        [phoneOnly.id],
      )
      expect(reservation.customer_id).not.toBeNull()
      expect(reservation.contact_name).toBeNull()
      expect(reservation.phone_ciphertext).toBeInstanceOf(Buffer)
      expect(reservation.phone_hmac).toBeInstanceOf(Buffer)
      expect(reservation.phone_last3).toBe('567')
    })

    it('supports phone-only direct booking and concurrent canonical identity resolution', async () => {
      const { guestName: _phoneOnlyName, ...phoneOnlyInput } = bookingInput()
      void _phoneOnlyName
      const direct = await createAndAssignBooking(actor, {
        ...phoneOnlyInput, phoneNumber: '0907654321', tableIds: [tableOneId],
      })
      expect(direct).toMatchObject({ guestName: 'Khách', phoneLast3: '321', tableCodes: ['T1'] })
      const projection = await getFloorProjection(actor, '2030-10-24')
      expect(projection.tables.find((table) => table.tableId === tableOneId)?.claim)
        .toMatchObject({ reservationId: direct.id, guestName: 'Khách đặt', phoneLast3: '321' })
      const concurrentPhone = '0912345999'
      const created = await Promise.all(Array.from({ length: 6 }, (_, index) => createBooking(actor, {
        ...phoneOnlyInput, phoneNumber: concurrentPhone,
        note: `Concurrent phone-only ${index}`,
      })))
      expect(new Set(created.map((booking) => booking.id)).size).toBe(6)
      const identity = await row(
        'SELECT COUNT(*) AS total FROM customers WHERE organization_id = ? AND phone_last3 = ?',
        [organizationId, '999'],
      )
      expect(Number(identity.total)).toBe(1)
    })

    it('lets a phone-only advance booking enter the waitlist without changing WALK_IN rules', async () => {
      const { guestName: _phoneOnlyName, ...phoneOnlyInput } = bookingInput()
      void _phoneOnlyName
      const booking = await createBooking(actor, { ...phoneOnlyInput, phoneNumber: '0904444555' })
      const entry = await createWaitlistEntry(actor, {
        kind: 'ADVANCE_RESERVATION', reservationId: booking.id, businessDate: '2030-10-24',
        contactChannel: 'PHONE_CALLBACK',
      })
      expect(entry).toMatchObject({
        kind: 'ADVANCE_RESERVATION', reservationId: booking.id, guestName: 'Khách chờ', phoneLast3: '555',
      })
      const anonymous = await createWalkIn(actor, {
        partySize: 2, businessDate: '2030-10-24', tableIds: [tableThreeId],
      })
      expect(anonymous.visitId).toBeGreaterThan(0)
    })

    it('does not persist the display fallback while editing a phone-only booking', async () => {
      const { guestName: _phoneOnlyName, ...phoneOnlyInput } = bookingInput()
      void _phoneOnlyName
      const created = await createBooking(actor, { ...phoneOnlyInput, phoneNumber: '0902222333' })
      expect(created).toMatchObject({ guestName: 'Khách', hasGuestName: false, phoneLast3: '333' })
      const edited = await updateBooking(actor, created.id, {
        ...phoneOnlyInput,
        partySize: 3,
        expectedVersion: created.version,
      })
      expect(edited).toMatchObject({ guestName: 'Khách', hasGuestName: false, phoneLast3: '333', partySize: 3 })
      const stored = await row('SELECT customer_id, contact_name FROM reservations WHERE id = ?', [created.id])
      expect(stored.customer_id).not.toBeNull()
      expect(stored.contact_name).toBeNull()

      await expect(updateBooking(actor, created.id, {
        ...phoneOnlyInput, phoneNumber: null, expectedVersion: edited.version,
      })).rejects.toMatchObject({ code: 'BOOKING_CONTACT_REQUIRED' })
      const named = await updateBooking(actor, created.id, {
        ...phoneOnlyInput, guestName: 'Tên bổ sung', phoneNumber: null, expectedVersion: edited.version,
      })
      expect(named).toMatchObject({ guestName: 'Tên bổ sung', hasGuestName: true, phoneLast3: null })
      const unlinked = await row('SELECT customer_id, contact_name, phone_hmac FROM reservations WHERE id = ?', [created.id])
      // Yêu cầu 11/12: bỏ SĐT nhưng có tên thì booking chuyển sang hồ sơ chỉ-tên.
      expect(unlinked.customer_id).not.toBeNull()
      expect(unlinked.customer_id).not.toBe(stored.customer_id)
      expect(unlinked.contact_name).toBe('Tên bổ sung')
      expect(unlinked.phone_hmac).toBeNull()
    })
  })

  it('runs Create → Assign → Edit → Check-in → Close while preserving allocation history', async () => {
    const created = await createBooking(actor, bookingInput())
    const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
    const holdBefore = await row(
      `SELECT h.id AS hold_id, a.id AS allocation_id FROM table_holds h
       JOIN table_allocations a ON a.hold_id = h.id WHERE h.reservation_id = ? AND a.released_at IS NULL`,
      [created.id],
    )
    const edited = await updateBooking(actor, created.id, {
      ...bookingInput('2030-10-24', '22:15', 'Edited guest'),
      expectedVersion: assigned.version,
    })
    expect(edited.version).toBe(assigned.version + 1)
    const holdAfter = await row(
      `SELECT h.id AS hold_id, a.id AS allocation_id FROM table_holds h
       JOIN table_allocations a ON a.hold_id = h.id WHERE h.reservation_id = ? AND a.released_at IS NULL`,
      [created.id],
    )
    expect(Number(holdAfter.hold_id)).toBe(Number(holdBefore.hold_id))
    expect(Number(holdAfter.allocation_id)).toBe(Number(holdBefore.allocation_id))

    const checkedIn = await checkInBooking(actor, created.id, edited.version, checkInNow)
    const reservation = await row('SELECT visit_id FROM reservations WHERE id = ?', [created.id])
    const visitId = Number(reservation.visit_id)
    expect(checkedIn.status).toBe('CHECKED_IN')
    await closeVisit(actor, { visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })

    const [allocations] = await databasePool.execute<(RowDataPacket & { kind: string; released_at: Date | null })[]>(
      'SELECT kind, released_at FROM table_allocations WHERE table_id = ? ORDER BY id',
      [tableOneId],
    )
    expect(allocations.map((allocation) => allocation.kind)).toEqual(['HOLD', 'USAGE'])
    expect(allocations.every((allocation) => allocation.released_at !== null)).toBe(true)
  })

  it('rejects a future-business-date check-in before creating a visit or converting the hold', async () => {
    const assigned = await createAssignedBooking()
    await expect(checkInBooking(
      actor,
      assigned.id,
      assigned.version,
      new Date('2030-10-23T19:00:00+07:00'),
    )).rejects.toMatchObject({ code: 'BOOKING_BUSINESS_DATE_NOT_CURRENT' })
    const reservation = await row('SELECT status, visit_id FROM reservations WHERE id = ?', [assigned.id])
    expect(reservation).toMatchObject({ status: 'BOOKED', visit_id: null })
    const hold = await row('SELECT status FROM table_holds WHERE reservation_id = ?', [assigned.id])
    expect(hold.status).toBe('ACTIVE')
    const [visits] = await databasePool.execute<RowDataPacket[]>(
      'SELECT id FROM visits WHERE contact_name = ?', ['Test guest'],
    )
    expect(visits).toHaveLength(0)
  })

  it('redacts a historical phone in booking responses and preserves the raw note when other fields change', async () => {
    const created = await createBooking(actor, bookingInput())
    const historicalNote = 'Khách dặn gọi 0987 654 321 khi tới'
    await databasePool.execute('UPDATE reservations SET note = ? WHERE id = ?', [historicalNote, created.id])
    const redacted = await getBookingById(actor, created.id)
    expect(redacted.note).toBe('Khách dặn gọi •••• ••• 321 khi tới')
    const { note: _unchangedNote, ...withoutNote } = bookingInput('2030-10-24', '21:00', 'Renamed guest')
    void _unchangedNote
    await updateBooking(actor, created.id, { ...withoutNote, expectedVersion: redacted.version })
    const stored = await row('SELECT note FROM reservations WHERE id = ?', [created.id])
    expect(stored.note).toBe(historicalNote)
  })

  it('redacts historical phone numbers from waitlist and Floor State responses', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Historical waitlist', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    await databasePool.execute(
      'UPDATE waitlist_entries SET note = ? WHERE id = ?', ['Nhắn 0901.234.567', entry.id],
    )
    expect((await listWaitlist(actor, '2030-10-24')).find((item) => item.id === entry.id)?.note)
      .toBe('Nhắn •••• ••• 567')

    const walkIn = await createWalkIn(actor, {
      guestName: 'Historical visit', partySize: 2, businessDate: '2030-10-24', tableIds: [tableOneId],
    })
    await databasePool.execute(
      'UPDATE visits SET note = ? WHERE id = ?', ['Liên hệ +84 912 345 678', walkIn.visitId],
    )
    const active = (await listTables(actor, '2030-10-24')).find((table) => table.id === tableOneId)?.activeVisit
    expect(active?.note).toBe('Liên hệ •••• ••• 678')
  })

  it('rejects a new phone number in booking and waitlist notes without writing records', async () => {
    await expect(createBooking(actor, {
      ...bookingInput(), guestName: 'Unsafe booking', note: 'Gọi 0987 654 321',
    })).rejects.toMatchObject({ code: 'PHONE_IN_NOTE_FORBIDDEN' })
    await expect(createWaitlistEntry(actor, {
      guestName: 'Unsafe waitlist', partySize: 2, businessDate: '2030-10-24',
      contactChannel: 'IN_PERSON', note: '+84 987 654 321',
    })).rejects.toMatchObject({ code: 'PHONE_IN_NOTE_FORBIDDEN' })
    const [reservations] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM reservations WHERE contact_name = 'Unsafe booking'",
    )
    const [waitlist] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM waitlist_entries WHERE contact_name = 'Unsafe waitlist'",
    )
    expect(reservations).toHaveLength(0)
    expect(waitlist).toHaveLength(0)
  })

  it('rejects a phone number in a cancellation note without closing the booking', async () => {
    const created = await createBooking(actor, bookingInput())
    await expect(closeBooking(
      actor,
      created.id,
      created.version,
      'CANCELLED',
      'Khách gọi từ 0987 654 321',
    )).rejects.toMatchObject({ code: 'PHONE_IN_NOTE_FORBIDDEN' })
    const stored = await row('SELECT status, close_reason_note, version FROM reservations WHERE id = ?', [created.id])
    expect(stored.status).toBe('BOOKED')
    expect(stored.close_reason_note).toBeNull()
    expect(Number(stored.version)).toBe(created.version)
  })

  it('keeps an unchanged historical schedule but rejects changing it to another past instant', async () => {
    const created = await createBooking(actor, bookingInput(), new Date('2030-10-24T12:00:00+07:00'))
    const historicalNow = new Date('2030-10-25T19:00:00+07:00')
    const retained = await updateBooking(actor, created.id, {
      ...bookingInput('2030-10-24', '21:00', 'Historical rename'), expectedVersion: created.version,
    }, historicalNow)
    expect(retained.expectedAt).toBe(created.expectedAt)
    await expect(updateBooking(actor, retained.id, {
      ...bookingInput('2030-10-24', '22:00', 'Past reschedule'), expectedVersion: retained.version,
    }, historicalNow)).rejects.toMatchObject({ code: 'EXPECTED_AT_IN_PAST' })
    const stored = await row('SELECT contact_name, expected_at, version FROM reservations WHERE id = ?', [created.id])
    expect(stored.contact_name).toBe('Historical rename')
    expect(Number(stored.version)).toBe(retained.version)
  })

  it('preserves an existing off-grid arrival when editing booking details', async () => {
    const created = await createBooking(actor, bookingInput())
    await databasePool.execute(
      'UPDATE reservations SET expected_at = ? WHERE id = ?', ['2030-10-24 14:17:00.000', created.id],
    )
    const updated = await updateBooking(actor, created.id, {
      ...bookingInput('2030-10-24', '21:17', 'Legacy arrival'), expectedVersion: created.version,
    })
    expect(updated.expectedAt).toBe('2030-10-24T14:17:00.000Z')
    await expect(updateBooking(actor, updated.id, {
      ...bookingInput('2030-10-24', '21:18', 'Invalid reschedule'), expectedVersion: updated.version,
    })).rejects.toMatchObject({ code: 'EXPECTED_AT_OFF_SLOT' })
  })

  it('persists manual O/N classification, supports edits, and keeps legacy NULL rows unclassified', async () => {
    const created = await createBooking(actor, bookingInput('2030-10-24', '20:00', 'Returning guest', 'RETURNING'))
    expect(created.classification).toBe('RETURNING')
    const reread = await row('SELECT customer_classification FROM reservations WHERE id = ?', [created.id])
    expect(reread.customer_classification).toBe('RETURNING')

    const updated = await updateBooking(actor, created.id, {
      ...bookingInput('2030-10-24', '20:00', 'Returning guest', 'NEW'),
      expectedVersion: created.version,
    })
    expect(updated.classification).toBe('NEW')
    const operation = await row(
      `SELECT changes FROM operation_log WHERE entity_type = 'reservation' AND entity_id = ? ORDER BY id DESC LIMIT 1`,
      [created.id],
    )
    expect(JSON.stringify(operation.changes)).toContain('classification')

    await databasePool.execute(
      `UPDATE reservations SET customer_classification = NULL WHERE id = ?`,
      [created.id],
    )
    expect((await request(app).get(`/api/v1/bookings/${created.id}`)).status).toBe(401)
    await expect(getBookingById(actor, created.id)).resolves.toMatchObject({ classification: 'UNCLASSIFIED' })
  })

  it('edits information without replacing or modifying the existing HOLD/allocation identity', async () => {
    const assigned = await createAssignedBooking()
    const before = await row(
      `SELECT h.id AS hold_id, h.version AS hold_version, h.starts_at AS hold_starts_at,
         a.id AS allocation_id, a.starts_at AS allocation_starts_at
       FROM table_holds h JOIN table_allocations a ON a.hold_id = h.id
       WHERE h.reservation_id = ? AND h.status = 'ACTIVE' AND a.released_at IS NULL`,
      [assigned.id],
    )
    const updated = await updateBooking(actor, assigned.id, {
      ...bookingInput('2030-10-24', '21:00', 'Information only'),
      note: 'Updated information only',
      expectedVersion: assigned.version,
    })
    const after = await row(
      `SELECT h.id AS hold_id, h.version AS hold_version, h.starts_at AS hold_starts_at,
         a.id AS allocation_id, a.starts_at AS allocation_starts_at
       FROM table_holds h JOIN table_allocations a ON a.hold_id = h.id
       WHERE h.reservation_id = ? AND h.status = 'ACTIVE' AND a.released_at IS NULL`,
      [assigned.id],
    )
    expect(after).toMatchObject(before)
    expect(updated.tableCodes).toEqual(['T1'])
    const audit = await row(
      `SELECT action, entity_version_before, entity_version_after, change_seq
       FROM operation_log WHERE entity_type = 'reservation' AND entity_id = ? AND action = 'RESERVATION_UPDATED'`,
      [assigned.id],
    )
    expect(audit).toMatchObject({
      action: 'RESERVATION_UPDATED',
      entity_version_before: assigned.version,
      entity_version_after: assigned.version + 1,
    })
    const venue = await row('SELECT change_seq FROM venues WHERE id = ?', [venueId])
    expect(String(venue.change_seq)).toBe(String(audit.change_seq))
  })

  it.each([
    ['CANCELLED', 'RESERVATION_CANCELLED'],
    ['NO_SHOW', 'NO_SHOW'],
  ] as const)('handles the %s branch and releases its HOLD', async (status, releaseReason) => {
    const assigned = await createAssignedBooking()
    const closed = await closeBooking(
      actor,
      assigned.id,
      assigned.version,
      status,
      status === 'CANCELLED' ? 'Customer called to cancel' : undefined,
    )
    expect(closed.status).toBe(status)
    const allocation = await row('SELECT released_at, release_reason FROM table_allocations WHERE table_id = ?', [tableOneId])
    expect(allocation.released_at).not.toBeNull()
    expect(allocation.release_reason).toBe(releaseReason)
    if (status === 'CANCELLED') {
      const reservation = await row('SELECT close_reason_note FROM reservations WHERE id = ?', [assigned.id])
      expect(reservation.close_reason_note).toBe('Customer called to cancel')
    }
  })

  it('runs Walk-in → Close and releases the table', async () => {
    const walkIn = await createWalkIn(actor, {
      guestName: 'Walk-in guest', partySize: 2, businessDate: '2030-10-24', tableIds: [tableTwoId],
    })
    await closeVisit(actor, {
      visitId: walkIn.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT',
    })
    const allocation = await row('SELECT released_at FROM table_allocations WHERE visit_id = ?', [walkIn.visitId])
    expect(allocation.released_at).not.toBeNull()
  })

  it('accepts anonymous and optional-phone Walk-ins through HTTP without exposing plaintext phone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-10-24T12:00:00.000Z'))
    try {
      const agent = request.agent(app)
      const login = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin)
        .send({ username: 'booking_reception', password, portal: 'receptionist' })
      const auth = JSON.parse(login.text) as AuthResponse
      const anonymous = await agent.post('/api/v1/bookings/walk-ins').set('Origin', env.webOrigin)
        .set('X-CSRF-Token', auth.csrfToken)
        .send({ partySize: 2, businessDate: '2030-10-24', tableIds: [tableOneId] })
      expect(anonymous.status).toBe(201)
      const withPhone = await agent.post('/api/v1/bookings/walk-ins').set('Origin', env.webOrigin)
        .set('X-CSRF-Token', auth.csrfToken)
        .send({ guestName: 'HTTP phone Walk-in', phoneNumber: '0901 234 567', partySize: 2,
          businessDate: '2030-10-24', tableIds: [tableTwoId] })
      expect(withPhone.status).toBe(201)
      expect(withPhone.text).not.toContain('0901')
      const [visits] = await databasePool.execute<RowDataPacket[]>(
        `SELECT v.contact_name, c.phone_last3, c.phone_ciphertext
         FROM visits v LEFT JOIN customers c ON c.id = v.customer_id ORDER BY v.id`,
      )
      expect(visits[0]).toMatchObject({ contact_name: 'Khách Walk-in', phone_last3: null, phone_ciphertext: null })
      expect(visits[1]).toMatchObject({ contact_name: 'HTTP phone Walk-in', phone_last3: '567' })
      expect(JSON.stringify(visits[1])).not.toContain('0901234567')
    } finally {
      vi.useRealTimers()
    }
  })

  it('WALK-17 keeps a 00:30 Walk-in on the previous business date through HTTP', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-10-24T17:30:00.000Z'))
    try {
      const agent = request.agent(app)
      const login = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin)
        .send({ username: 'booking_reception', password, portal: 'receptionist' })
      const auth = JSON.parse(login.text) as AuthResponse
      const response = await agent.post('/api/v1/bookings/walk-ins').set('Origin', env.webOrigin)
        .set('X-CSRF-Token', auth.csrfToken)
        .send({ partySize: 2, businessDate: '2030-10-24', tableIds: [tableOneId] })
      expect(response.status).toBe(201)
      const visitId = (JSON.parse(response.text) as { visitId: number }).visitId
      const visit = await row('SELECT business_date FROM visits WHERE id = ?', [visitId])
      expect(databaseDate(visit.business_date)).toBe('2030-10-24')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stores 00:30 on the next calendar day under the previous business date', async () => {
    const created = await createBooking(actor, bookingInput('2030-10-24', '00:30'))
    expect(created.businessDate).toBe('2030-10-24')
    expect(created.expectedAt).toBe('2030-10-24T17:30:00.000Z')
  })

  it.each(['01:01', '10:00', '18:59'])('rejects new booking time %s outside the reception window', async (time) => {
    await expect(createBooking(actor, bookingInput('2030-10-24', time)))
      .rejects.toMatchObject({ code: 'EXPECTED_AT_OUTSIDE_BOOKING_WINDOW' })
  })

  it('rejects changing a booking to an invalid time but preserves an unchanged legacy time', async () => {
    const created = await createBooking(actor, bookingInput('2030-10-24', '19:00', 'Legacy guest'))
    await databasePool.execute(
      `UPDATE reservations SET expected_at = '2030-10-24 11:00:00.000' WHERE id = ?`,
      [created.id],
    )

    const edited = await updateBooking(actor, created.id, {
      ...bookingInput('2030-10-24', '18:00', 'Legacy guest renamed'),
      expectedVersion: created.version,
    })
    expect(edited.guestName).toBe('Legacy guest renamed')
    expect(edited.expectedAt).toBe('2030-10-24T11:00:00.000Z')

    await expect(updateBooking(actor, created.id, {
      ...bookingInput('2030-10-24', '18:59', 'Invalid schedule change'),
      expectedVersion: edited.version,
    })).rejects.toMatchObject({ code: 'EXPECTED_AT_OUTSIDE_BOOKING_WINDOW' })
    const unchanged = await row('SELECT expected_at, version FROM reservations WHERE id = ?', [created.id])
    expect((unchanged.expected_at as Date).toISOString()).toBe('2030-10-24T11:00:00.000Z')
    expect(Number(unchanged.version)).toBe(edited.version)
  })

  it('moves an assigned booking to another business date without changing table, HOLD, or allocation IDs', async () => {
    const assigned = await createAssignedBooking()
    const before = await row(
      `SELECT h.id AS hold_id, a.id AS allocation_id, a.table_id FROM table_holds h
       JOIN table_allocations a ON a.hold_id = h.id WHERE h.reservation_id = ? AND a.released_at IS NULL`,
      [assigned.id],
    )
    const updated = await updateBooking(actor, assigned.id, {
      ...bookingInput('2030-10-25', '21:30'),
      expectedAt: '2030-10-25T21:30:00+07:00',
      expectedVersion: assigned.version,
    })
    const after = await row(
      `SELECT h.id AS hold_id, a.id AS allocation_id, a.table_id, a.business_date FROM table_holds h
       JOIN table_allocations a ON a.hold_id = h.id WHERE h.reservation_id = ? AND a.released_at IS NULL`,
      [assigned.id],
    )
    expect(updated.businessDate).toBe('2030-10-25')
    expect([after.hold_id, after.allocation_id, after.table_id]).toEqual([before.hold_id, before.allocation_id, before.table_id])
    expect(databaseDate(after.business_date)).toBe('2030-10-25')
  })

  it('rolls back a date change when its existing table is occupied on the target date', async () => {
    const first = await createAssignedBooking()
    const secondCreated = await createBooking(actor, {
      ...bookingInput('2030-10-25', '20:00', 'Second guest'),
      expectedAt: '2030-10-25T20:00:00+07:00',
    })
    await assignBookingTables(actor, secondCreated.id, secondCreated.version, [tableOneId])
    const allocationBefore = await row(
      'SELECT id, business_date FROM table_allocations WHERE hold_id IN (SELECT id FROM table_holds WHERE reservation_id = ?) AND released_at IS NULL',
      [first.id],
    )
    await expect(updateBooking(actor, first.id, {
      ...bookingInput('2030-10-25', '22:00'),
      expectedAt: '2030-10-25T22:00:00+07:00',
      expectedVersion: first.version,
    })).rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
    const reservation = await row('SELECT version, business_date FROM reservations WHERE id = ?', [first.id])
    const allocationAfter = await row('SELECT id, business_date FROM table_allocations WHERE id = ?', [Number(allocationBefore.id)])
    expect(Number(reservation.version)).toBe(first.version)
    expect(databaseDate(reservation.business_date)).toBe('2030-10-24')
    expect(allocationAfter).toMatchObject(allocationBefore)
  })

  it('allows only one of two machines to edit the same version', async () => {
    const created = await createBooking(actor, bookingInput())
    const attempts = await Promise.allSettled([
      updateBooking(actor, created.id, { ...bookingInput('2030-10-24', '21:15', 'Machine A'), expectedVersion: created.version }),
      updateBooking(actor, created.id, { ...bookingInput('2030-10-24', '21:30', 'Machine B'), expectedVersion: created.version }),
    ])
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.find((result) => result.status === 'rejected'))
      .toMatchObject({ status: 'rejected', reason: { code: 'VERSION_CONFLICT' } })
  })

  it('serializes edit against assign, cancel, and check-in mutations', async () => {
    const createdForAssign = await createBooking(actor, bookingInput())
    const editAssign = await Promise.allSettled([
      updateBooking(actor, createdForAssign.id, { ...bookingInput('2030-10-24', '21:15'), expectedVersion: createdForAssign.version }),
      assignBookingTables(actor, createdForAssign.id, createdForAssign.version, [tableOneId]),
    ])
    expect(editAssign.filter((result) => result.status === 'fulfilled')).toHaveLength(1)

    await resetFixture()
    const createdForCancel = await createBooking(actor, bookingInput())
    const editCancel = await Promise.allSettled([
      updateBooking(actor, createdForCancel.id, { ...bookingInput('2030-10-24', '21:15'), expectedVersion: createdForCancel.version }),
      closeBooking(actor, createdForCancel.id, createdForCancel.version, 'CANCELLED'),
    ])
    expect(editCancel.filter((result) => result.status === 'fulfilled')).toHaveLength(1)

    await resetFixture()
    const assignedForCheckIn = await createAssignedBooking()
    const editCheckIn = await Promise.allSettled([
      updateBooking(actor, assignedForCheckIn.id, { ...bookingInput('2030-10-24', '21:15'), expectedVersion: assignedForCheckIn.version }),
      checkInBooking(actor, assignedForCheckIn.id, assignedForCheckIn.version, checkInNow),
    ])
    expect(editCheckIn.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
  })

  it.each(['CHECKED_IN', 'CANCELLED', 'NO_SHOW'] as const)('does not edit a %s reservation', async (status) => {
    const created = await createBooking(actor, bookingInput())
    let finalBooking: BookingView
    if (status === 'CHECKED_IN') {
      const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
      finalBooking = await checkInBooking(actor, created.id, assigned.version, checkInNow)
    } else {
      finalBooking = await closeBooking(actor, created.id, created.version, status)
    }
    await expect(updateBooking(actor, created.id, {
      ...bookingInput('2030-10-24', '22:00'), expectedVersion: finalBooking.version,
    }))
      .rejects.toMatchObject({ code: 'BOOKING_NOT_EDITABLE' })
  })

  describe('FX-18 blocks the waitlist for a past business date', () => {
    const pastDate = '2020-10-24'
    const waitlistInput = (businessDate: string, guestName = 'FX-18 waitlist') => ({
      guestName, partySize: 2, businessDate, contactChannel: 'IN_PERSON' as const,
    })

    it('rejects creating a waitlist entry for a past date without writing rows', async () => {
      await expect(createWaitlistEntry(actor, waitlistInput(pastDate)))
        .rejects.toMatchObject({ status: 409, code: 'BUSINESS_DATE_IN_PAST' })
      const count = await row('SELECT COUNT(*) AS total FROM waitlist_entries WHERE organization_id = ?', [organizationId])
      expect(Number(count.total)).toBe(0)
      const future = await createWaitlistEntry(actor, waitlistInput('2030-10-24', 'FX-18 future waitlist'))
      expect(future.businessDate).toBe('2030-10-24')
    })

    it('rejects seating a waiting entry whose business date has passed', async () => {
      const entry = await createWaitlistEntry(actor, waitlistInput('2030-10-24', 'Stale waitlist'))
      await databasePool.execute('UPDATE waitlist_entries SET business_date = ? WHERE id = ?', [pastDate, entry.id])
      await expect(seatWaitlistEntry(actor, {
        entryId: entry.id, expectedVersion: entry.version, tableIds: [tableOneId],
      })).rejects.toMatchObject({ code: 'BUSINESS_DATE_IN_PAST' })
      const after = await row('SELECT status, version FROM waitlist_entries WHERE id = ?', [entry.id])
      expect([after.status, Number(after.version)]).toEqual(['WAITING', entry.version])
      const [allocations] = await databasePool.execute<RowDataPacket[]>(
        'SELECT id FROM table_allocations WHERE organization_id = ?',
        [organizationId],
      )
      expect(allocations).toHaveLength(0)
    })

    it('returns 409 BUSINESS_DATE_IN_PAST through POST /waitlist', async () => {
      const receptionist = request.agent(app)
      const login = await receptionist.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
        username: 'booking_reception', password, portal: 'receptionist',
      })
      const auth = JSON.parse(login.text) as AuthResponse
      const response = await receptionist.post('/api/v1/waitlist')
        .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send(waitlistInput(pastDate, 'Past route waitlist'))
      expect(response.status).toBe(409)
      expect(JSON.parse(response.text)).toEqual({
        error: { code: 'BUSINESS_DATE_IN_PAST', message: 'Không thể đặt bàn cho ngày đã qua.' },
      })
    })

    it('returns 409 BUSINESS_DATE_IN_PAST through POST /waitlist/:id/seat without allocating a table', async () => {
      const entry = await createWaitlistEntry(actor, waitlistInput('2030-10-24', 'Past route seat'))
      await databasePool.execute('UPDATE waitlist_entries SET business_date = ? WHERE id = ?', [pastDate, entry.id])
      const receptionist = request.agent(app)
      const login = await receptionist.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
        username: 'booking_reception', password, portal: 'receptionist',
      })
      const auth = JSON.parse(login.text) as AuthResponse
      const response = await receptionist.post(`/api/v1/waitlist/${entry.id}/seat`)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken)
        .send({ version: entry.version, tableIds: [tableOneId] })
      expect(response.status).toBe(409)
      expect(JSON.parse(response.text)).toEqual({
        error: { code: 'BUSINESS_DATE_IN_PAST', message: 'Không thể đặt bàn cho ngày đã qua.' },
      })
      const allocationCount = await row(
        'SELECT COUNT(*) AS total FROM table_allocations WHERE organization_id = ?',
        [organizationId],
      )
      expect(Number(allocationCount.total)).toBe(0)
    })
  })

  describe('TU call customer workflow', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2030-10-24T12:05:00.000Z'))
    })
    afterEach(() => vi.useRealTimers())

    it('projects server-derived canCall without exposing the full phone', async () => {
      const created = await createBooking(actor, {
        ...bookingInput('2030-10-24', '19:15', 'Projection call guest'),
        phoneNumber: '0901234567',
      })
      await assignBookingTables(actor, created.id, created.version, [tableOneId])
      const projection = await getFloorProjection(actor, '2030-10-24')
      const claim = projection.tables.find((table) => table.tableId === tableOneId)?.claim
      expect(claim).toMatchObject({ reservationId: created.id, phoneLast3: '567', canCall: true })
      expect(JSON.stringify(projection)).not.toContain('+84901234567')
      expect(JSON.stringify(projection)).not.toContain('phone_ciphertext')
      expect(JSON.stringify(projection)).not.toContain('phone_hmac')
    })

    it('writes one log per accepted call and keeps result retries idempotent', async () => {
      const created = await createBooking(actor, { ...bookingInput(), phoneNumber: '0901234567' })
      const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
      // Sớm hơn cửa sổ cảnh báo vẫn gọi được: lễ tân gọi nhắc trước giờ hẹn.
      const early = await initiateBookingCall(actor, created.id, new Date('2030-10-24T20:49:00+07:00'))
      expect(early.telUri).toBe('tel:+84901234567')

      const first = await initiateBookingCall(actor, created.id, new Date('2030-10-24T20:50:00+07:00'))
      const second = await initiateBookingCall(actor, created.id, new Date('2030-10-24T20:51:00+07:00'))
      expect(first.telUri).toBe('tel:+84901234567')
      expect(second.callId).not.toBe(first.callId)
      const result = await recordBookingCallOutcome(
        actor, created.id, first.callId, 'CONTACTED', undefined, new Date('2030-10-24T20:52:00+07:00'),
      )
      const replay = await recordBookingCallOutcome(
        actor, created.id, first.callId, 'CONTACTED', undefined, new Date('2030-10-24T20:53:00+07:00'),
      )
      expect(replay.outcomeAt).toBe(result.outcomeAt)
      expect(Number((await row('SELECT COUNT(*) AS total FROM booking_call_logs WHERE reservation_id = ?', [created.id])).total)).toBe(3)
      // canCall chỉ còn phụ thuộc việc booking có số điện thoại hay không.
      expect(assigned.canCall).toBe(true)
    })

    it('records Tới muộn through TU-12 and rejects a stale state transition', async () => {
      const created = await createBooking(actor, { ...bookingInput(), phoneNumber: '0901234567' })
      const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
      const call = await initiateBookingCall(actor, created.id, new Date('2030-10-24T21:16:00+07:00'))
      const result = await recordBookingCallOutcome(
        actor, created.id, call.callId, 'LATE_CONFIRMED', assigned.version, new Date('2030-10-24T21:16:00+07:00'),
      )
      expect(result.lateConfirmation).toMatchObject({ bookingId: created.id, lateConfirmed: true })
      const stored = await row('SELECT outcome FROM booking_call_logs WHERE id = ?', [call.callId])
      expect(stored.outcome).toBe('LATE_CONFIRMED')
      const booking = await getBookingById(actor, created.id)
      expect(booking.lateConfirmedAt).not.toBeNull()

      const checkedIn = await checkInBooking(actor, created.id, booking.version, new Date('2030-10-24T21:17:00+07:00'))
      expect(checkedIn.status).toBe('CHECKED_IN')
      // Khách đã ngồi vẫn gọi được (bỏ quên đồ, thiếu người trong nhóm).
      const afterCheckIn = await initiateBookingCall(actor, created.id, new Date('2030-10-24T21:18:00+07:00'))
      expect(afterCheckIn.telUri).toBe('tel:+84901234567')
    })

    it('records a new Tới muộn call outcome for an already confirmed booking using its current version', async () => {
      const created = await createBooking(actor, { ...bookingInput(), phoneNumber: '0901234567' })
      const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
      const firstCall = await initiateBookingCall(actor, created.id, new Date('2030-10-24T21:16:00+07:00'))
      const first = await recordBookingCallOutcome(
        actor, created.id, firstCall.callId, 'LATE_CONFIRMED', assigned.version,
        new Date('2030-10-24T21:16:00+07:00'),
      )
      const secondCall = await initiateBookingCall(actor, created.id, new Date('2030-10-24T21:17:00+07:00'))
      const second = await recordBookingCallOutcome(
        actor, created.id, secondCall.callId, 'LATE_CONFIRMED', first.lateConfirmation!.version,
        new Date('2030-10-24T21:17:00+07:00'),
      )

      expect(second.lateConfirmation).toMatchObject({
        bookingId: created.id,
        version: first.lateConfirmation!.version,
        changeSeq: first.lateConfirmation!.changeSeq,
      })
      expect(Number((await row(
        `SELECT COUNT(*) AS total FROM operation_log
         WHERE action = 'RESERVATION_LATE_CONFIRMED' AND entity_id = ?`,
        [created.id],
      )).total)).toBe(1)
      expect(Number((await row(
        `SELECT COUNT(*) AS total FROM booking_call_logs
         WHERE reservation_id = ? AND outcome = 'LATE_CONFIRMED'`,
        [created.id],
      )).total)).toBe(2)
    })

    it('keeps a late call outcome unrecorded when the current booking version is stale', async () => {
      const created = await createBooking(actor, { ...bookingInput(), phoneNumber: '0901234567' })
      const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
      const firstCall = await initiateBookingCall(actor, created.id, new Date('2030-10-24T21:16:00+07:00'))
      await recordBookingCallOutcome(
        actor, created.id, firstCall.callId, 'LATE_CONFIRMED', assigned.version,
        new Date('2030-10-24T21:16:00+07:00'),
      )
      const secondCall = await initiateBookingCall(actor, created.id, new Date('2030-10-24T21:17:00+07:00'))

      await expect(recordBookingCallOutcome(
        actor, created.id, secondCall.callId, 'LATE_CONFIRMED', assigned.version,
        new Date('2030-10-24T21:17:00+07:00'),
      )).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
      const stored = await row('SELECT outcome, outcome_at FROM booking_call_logs WHERE id = ?', [secondCall.callId])
      expect(stored.outcome).toBeNull()
      expect(stored.outcome_at).toBeNull()
    })

    it('atomically serializes ten concurrent late outcome retries without exhausting the pool', async () => {
      const created = await createBooking(actor, { ...bookingInput(), phoneNumber: '0901234567' })
      const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId])
      const call = await initiateBookingCall(actor, created.id, new Date('2030-10-24T21:16:00+07:00'))
      const concurrent = Promise.all(Array.from({ length: 10 }, () => recordBookingCallOutcome(
        actor, created.id, call.callId, 'LATE_CONFIRMED', assigned.version,
        new Date('2030-10-24T21:16:00+07:00'),
      )))
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Concurrent call outcomes timed out')), 5_000)
      })
      const results = await Promise.race([concurrent, timeout]).finally(() => {
        if (timer) clearTimeout(timer)
      })

      expect(results).toHaveLength(10)
      expect(new Set(results.map(result => result.outcomeAt)).size).toBe(1)
      expect(Number((await row(
        `SELECT COUNT(*) AS total FROM operation_log
         WHERE action = 'RESERVATION_LATE_CONFIRMED' AND entity_id = ?`,
        [created.id],
      )).total)).toBe(1)
      expect((await row('SELECT outcome FROM booking_call_logs WHERE id = ?', [call.callId])).outcome)
        .toBe('LATE_CONFIRMED')
    })

    it('requires a session, CSRF and the dedicated call permission', async () => {
      const created = await createBooking(actor, {
        ...bookingInput('2030-10-24', '19:15', 'Call authorization guest'), phoneNumber: '0901234567',
      })
      await assignBookingTables(actor, created.id, created.version, [tableOneId])
      expect((await request(app).post(`/api/v1/bookings/${created.id}/call`).set('Origin', env.webOrigin).send({})).status).toBe(401)
      const receptionist = request.agent(app)
      const login = await receptionist.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
        username: 'booking_reception', password, portal: 'receptionist',
      })
      const auth = JSON.parse(login.text) as AuthResponse
      expect(auth.permissions).toContain('booking.phone.call')
      // 13/12/2026 (migration 0061): Lễ tân có thêm quyền xem đủ SĐT.
      expect(auth.permissions).toContain('booking.phone.reveal')
      expect(auth.permissions).toContain('customer.phone.reveal')
      const noCsrf = await receptionist.post(`/api/v1/bookings/${created.id}/call`)
        .set('Origin', env.webOrigin).send({})
      expect(noCsrf.status).toBe(403)
      expect(noCsrf.text).not.toContain('tel:')
      const cashier = await createHttpUserWithRole('booking_call_cashier', 'CASHIER')
      const denied = await cashier.agent.post(`/api/v1/bookings/${created.id}/call`)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', cashier.auth.csrfToken).send({})
      expect(denied.status).toBe(403)
      expect(denied.text).not.toContain('tel:')
    })

    it('lets a receptionist call named and phone-only bookings without granting reveal access', async () => {
      const created = await createBooking(actor, {
        ...bookingInput('2030-10-24', '19:15', 'Reception call guest'), phoneNumber: '0901234567',
      })
      await assignBookingTables(actor, created.id, created.version, [tableOneId])
      const { guestName: _guestName, ...phoneOnlyInput } = bookingInput('2030-10-24', '19:15')
      void _guestName
      const phoneOnly = await createBooking(actor, { ...phoneOnlyInput, phoneNumber: '0907654321' })
      await assignBookingTables(actor, phoneOnly.id, phoneOnly.version, [tableTwoId])
      const receptionist = await createHttpUserWithRole('booking_phone_call', 'RECEPTIONIST')
      expect(receptionist.auth.permissions).toContain('booking.phone.call')
      // 13/12/2026 (migration 0061): Lễ tân được xem đủ SĐT.
      expect(receptionist.auth.permissions).toContain('booking.phone.reveal')
      expect(receptionist.auth.permissions).toContain('customer.phone.reveal')

      for (const [bookingId, telUri] of [[created.id, 'tel:+84901234567'], [phoneOnly.id, 'tel:+84907654321']] as const) {
        const response = await receptionist.agent.post(`/api/v1/bookings/${bookingId}/call`)
          .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.auth.csrfToken).send({})
        expect(response.status).toBe(201)
        expect(response.headers['cache-control']).toContain('no-store')
        expect(response.headers.pragma).toBe('no-cache')
        const call = JSON.parse(response.text) as { callId: number; bookingId: number; telUri: string }
        expect(call).toMatchObject({ bookingId, telUri })
        const outcome = await receptionist.agent.post(`/api/v1/bookings/${bookingId}/calls/${call.callId}/outcome`)
          .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.auth.csrfToken)
          .send({ outcome: 'NO_ANSWER' })
        expect(outcome.status).toBe(200)
      }
      const audit = await row(
        `SELECT COUNT(*) AS total,
           SUM(CAST(changes AS CHAR) LIKE '%84901234567%' OR CAST(changes AS CHAR) LIKE '%84907654321%') AS leaked
         FROM operation_log WHERE action = 'BOOKING_CALL_INITIATED'`,
        [],
      )
      expect(Number(audit.total)).toBe(2)
      expect(Number(audit.leaked)).toBe(0)
    })

    it('returns a specific error for a booking without a phone', async () => {
      const created = await createBooking(actor, bookingInput('2030-10-24', '19:15', 'No phone guest'))
      await assignBookingTables(actor, created.id, created.version, [tableOneId])
      const receptionist = await createHttpUserWithRole('booking_no_phone_call', 'RECEPTIONIST')
      const response = await receptionist.agent.post(`/api/v1/bookings/${created.id}/call`)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.auth.csrfToken).send({})
      expect(response.status).toBe(422)
      expect(JSON.parse(response.text)).toMatchObject({ error: { code: 'BOOKING_PHONE_UNAVAILABLE' } })
      expect(response.text).not.toMatch(/090|tel:/)
    })

    it('applies the existing phone disclosure rate limit and venue scope to starting calls', async () => {
      const created = await createBooking(actor, {
        ...bookingInput('2030-10-24', '19:15', 'Rate-limited call guest'),
        phoneNumber: '0901234567',
      })
      await assignBookingTables(actor, created.id, created.version, [tableOneId])
      const owner = await createHttpUserWithRole('booking_rate_owner', 'OWNER')
      const statuses: number[] = []
      for (let count = 0; count < (env.phone.revealRateLimitMax ?? 0) + 1; count += 1) {
        const response = await owner.agent.post(`/api/v1/bookings/${created.id}/call`)
          .set('Origin', env.webOrigin).set('X-CSRF-Token', owner.auth.csrfToken).send({})
        statuses.push(response.status)
        if (response.status !== 201) expect(response.text).not.toContain('tel:')
      }
      expect(statuses).toEqual([201, 201, 201, 429])
      expect(Number((await row(
        'SELECT COUNT(*) AS total FROM booking_call_logs WHERE reservation_id = ?',
        [created.id],
      )).total)).toBe(3)
      await expect(initiateBookingCall(
        { ...actor, venueId: venueId + 999 },
        created.id,
        new Date('2030-10-24T21:16:00+07:00'),
      )).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND' })
      await expect(initiateBookingCall(
        { ...actor, organizationId: organizationId + 999 },
        created.id,
        new Date('2030-10-24T21:16:00+07:00'),
      )).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND' })
    })

    it('accepts the controlled HTTP call flow for an authorized owner without a phone in the request', async () => {
      const created = await createBooking(actor, {
        ...bookingInput('2030-10-24', '19:15', 'HTTP call guest'),
        phoneNumber: '0901234567',
      })
      await assignBookingTables(actor, created.id, created.version, [tableOneId])
      const [owner] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO users (username, display_name, password_hash, status)
         VALUES ('booking_owner', 'Booking owner', ?, 'ACTIVE')`,
        [passwordHash],
      )
      const [membership] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO memberships (organization_id, user_id, status) VALUES (?, ?, 'ACTIVE')`,
        [organizationId, owner.insertId],
      )
      await databasePool.execute(
        `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
         SELECT ?, ?, id, ? FROM roles WHERE code = 'OWNER'`,
        [organizationId, membership.insertId, venueId],
      )
      const ownerAgent = request.agent(app)
      const login = await ownerAgent.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
        username: 'booking_owner', password, portal: 'admin',
      })
      const auth = JSON.parse(login.text) as AuthResponse
      const call = await ownerAgent.post(`/api/v1/bookings/${created.id}/call`)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send({})
      const callBody = JSON.parse(call.text) as { callId: number; bookingId: number; telUri: string }
      expect(call.status).toBe(201)
      expect(callBody).toMatchObject({ bookingId: created.id, telUri: 'tel:+84901234567' })
      expect(call.headers['cache-control']).toContain('no-store')
      const outcome = await ownerAgent.post(`/api/v1/bookings/${created.id}/calls/${callBody.callId}/outcome`)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send({ outcome: 'CONTACTED' })
      const outcomeBody = JSON.parse(outcome.text) as { callId: number; outcome: string }
      expect(outcome.status).toBe(200)
      expect(outcomeBody).toMatchObject({ callId: callBody.callId, outcome: 'CONTACTED' })
    })
  })

  describe('FX-04 Idempotency-Key prevents duplicate creates', () => {
    afterEach(() => vi.useRealTimers())

    async function loginAs(username: string) {
      const agent = request.agent(app)
      const login = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin)
        .send({ username, password, portal: 'receptionist' })
      const auth = JSON.parse(login.text) as AuthResponse
      return (path: string, body: object, key?: string) => {
        const call = agent.post(path).set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken)
        return (key ? call.set('Idempotency-Key', key) : call).send(body)
      }
    }
    async function createReceptionist(username: string): Promise<void> {
      const [user] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO users (username, display_name, password_hash, status) VALUES (?, ?, ?, 'ACTIVE')`,
        [username, username, passwordHash],
      )
      const [membership] = await databasePool.execute<ResultSetHeader>(
        'INSERT INTO memberships (organization_id, user_id, status) VALUES (?, ?, \'ACTIVE\')',
        [organizationId, user.insertId],
      )
      await databasePool.execute(
        `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
         SELECT ?, ?, id, ? FROM roles WHERE code = 'RECEPTIONIST'`,
        [organizationId, membership.insertId, venueId],
      )
    }
    const countRows = async (table: 'reservations' | 'visits' | 'waitlist_entries' | 'idempotency_keys') =>
      Number((await row(`SELECT COUNT(*) AS total FROM ${table} WHERE organization_id = ?`, [organizationId])).total)
    const bookingId = (response: { text: string }) => (JSON.parse(response.text) as { booking: BookingView }).booking.id

    it('creates one booking for three concurrent requests with the same key and replays the same id', async () => {
      const send = await loginAs('booking_reception')
      const payload = { ...bookingInput(), guestName: 'Bấm lưu 3 lần' }
      const responses = await Promise.all([1, 2, 3].map(() => send('/api/v1/bookings', payload, 'fx04-same-key-0001')))
      expect(responses.map((response) => response.status)).toEqual([201, 201, 201])
      expect(new Set(responses.map(bookingId)).size).toBe(1)
      expect(responses.filter((response) => response.headers['idempotent-replayed'] === 'true')).toHaveLength(2)
      expect(await countRows('reservations')).toBe(1)

      const other = await send('/api/v1/bookings', payload, 'fx04-other-key-0002')
      expect(other.status).toBe(201)
      expect(bookingId(other)).not.toBe(bookingId(responses[0]!))
      expect(await countRows('reservations')).toBe(2)
    })

    it('keeps phone-only customer resolution atomic with idempotency completion', async () => {
      const send = await loginAs('booking_reception')
      const { guestName: _guestName, ...base } = bookingInput()
      void _guestName
      const payload = { ...base, phoneNumber: '0909988776' }
      const key = 'ba004-phone-only-atomic'
      injectIdempotencyFaultForTest(key, 'FAIL_COMPLETION')
      const failed = await send('/api/v1/bookings', payload, key)
      expect(failed.status).toBe(500)
      expect(Number((await row('SELECT COUNT(*) AS total FROM customers', [])).total)).toBe(0)
      expect(await countRows('reservations')).toBe(0)
      expect(await countRows('idempotency_keys')).toBe(0)

      const created = await send('/api/v1/bookings', payload, key)
      const replay = await send('/api/v1/bookings', payload, key)
      expect([created.status, replay.status]).toEqual([201, 201])
      expect(bookingId(replay)).toBe(bookingId(created))
      expect(replay.headers['idempotent-replayed']).toBe('true')
      expect(Number((await row('SELECT COUNT(*) AS total FROM customers', [])).total)).toBe(1)
      expect(await countRows('reservations')).toBe(1)
    })

    it('makes concurrent direct bookings, walk-ins and waitlist entries with the same key succeed once and replay', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2030-10-24T12:00:00.000Z'))
      const send = await loginAs('booking_reception')
      const direct = await Promise.all([1, 2, 3].map(() => send(
        '/api/v1/bookings/direct', { ...bookingInput(), tableIds: [tableOneId] }, 'fx04-direct-key-01',
      )))
      expect(direct.map((response) => response.status)).toEqual([201, 201, 201])
      expect(new Set(direct.map(bookingId)).size).toBe(1)
      const walkIns = await Promise.all([1, 2, 3].map(() => send('/api/v1/bookings/walk-ins', {
        guestName: 'Walk-in bấm 3 lần', partySize: 2, businessDate: '2030-10-24', tableIds: [tableTwoId],
      }, 'fx04-walkin-success-01')))
      expect(walkIns.map((response) => response.status)).toEqual([201, 201, 201])
      const visitIds = walkIns.map((response) => (JSON.parse(response.text) as { visitId: number }).visitId)
      expect(new Set(visitIds).size).toBe(1)
      const waitlist = await Promise.all([1, 2].map(() => send('/api/v1/waitlist', {
        guestName: 'Chờ bấm 2 lần', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
      }, 'fx04-waitlist-key-1')))
      expect(waitlist.map((response) => response.status)).toEqual([201, 201])
      const entryIds = waitlist.map((response) => (JSON.parse(response.text) as { entry: WaitlistEntryView }).entry.id)
      expect(entryIds[0]).toBe(entryIds[1])
      expect([await countRows('reservations'), await countRows('visits'), await countRows('waitlist_entries')])
        .toEqual([1, 1, 1])
    })

    it('atomically rolls back every protected domain mutation when idempotency completion fails', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2030-10-24T12:00:00.000Z'))
      const send = await loginAs('booking_reception')
      const requests = [
        ['/api/v1/bookings', { ...bookingInput(), guestName: 'Atomic booking' }, 'ba002-booking-fail'],
        ['/api/v1/bookings/direct', {
          ...bookingInput(), guestName: 'Atomic direct', tableIds: [tableOneId],
        }, 'ba002-direct-fail'],
        ['/api/v1/bookings/walk-ins', {
          guestName: 'Atomic walk-in', partySize: 2, businessDate: '2030-10-24', tableIds: [tableTwoId],
        }, 'ba002-walkin-fail'],
        ['/api/v1/waitlist', {
          guestName: 'Atomic waitlist', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
        }, 'ba002-waitlist-fail'],
      ] as const

      for (const [path, body, key] of requests) {
        injectIdempotencyFaultForTest(key, 'FAIL_COMPLETION')
        const failed = await send(path, body, key)
        expect(failed.status).toBe(500)
        expect(JSON.parse(failed.text)).toMatchObject({ error: { code: 'IDEMPOTENCY_FINALIZATION_FAILED' } })
        expect([
          await countRows('reservations'), await countRows('visits'), await countRows('waitlist_entries'),
          await countRows('idempotency_keys'),
        ]).toEqual([0, 0, 0, 0])
        const rolledBackEffects = await row(
          "SELECT (SELECT COUNT(*) FROM table_holds) AS holds, (SELECT COUNT(*) FROM table_allocations) AS allocations, (SELECT COUNT(*) FROM operation_log WHERE entity_type <> 'auth_session') AS audits",
          [],
        )
        expect([
          Number(rolledBackEffects.holds), Number(rolledBackEffects.allocations), Number(rolledBackEffects.audits),
        ]).toEqual([0, 0, 0])
        expect(Number((await row('SELECT change_seq FROM venues WHERE id = ?', [venueId])).change_seq)).toBe(0)
      }

      const retried = []
      for (const [path, body, key] of requests) retried.push(await send(path, body, key))
      expect(retried.map((response) => response.status)).toEqual([201, 201, 201, 201])
      expect([
        await countRows('reservations'), await countRows('visits'), await countRows('waitlist_entries'),
        await countRows('idempotency_keys'),
      ]).toEqual([2, 1, 1, 4])
      const effects = await row(
        "SELECT (SELECT COUNT(*) FROM table_holds) AS holds, (SELECT COUNT(*) FROM table_allocations) AS allocations, (SELECT COUNT(*) FROM operation_log WHERE entity_type <> 'auth_session') AS audits",
        [],
      )
      expect([Number(effects.holds), Number(effects.allocations), Number(effects.audits)]).toEqual([1, 2, 3])
      expect(Number((await row('SELECT change_seq FROM venues WHERE id = ?', [venueId])).change_seq)).toBe(3)
    })

    it('rolls back the direct booking when MySQL rejects the idempotency response update', async () => {
      const send = await loginAs('booking_reception')
      await databasePool.query(`ALTER TABLE idempotency_keys
        ADD CONSTRAINT ck_ba002_reject_completed CHECK (response_status IS NULL)`)
      let failed
      try {
        failed = await send('/api/v1/bookings/direct', {
          ...bookingInput(), guestName: 'Constraint rollback', tableIds: [tableOneId],
        }, 'ba002-constraint-fail')
      } finally {
        await databasePool.query('ALTER TABLE idempotency_keys DROP CHECK ck_ba002_reject_completed')
      }
      expect(failed.status).toBe(500)
      expect([
        await countRows('reservations'), await countRows('idempotency_keys'),
        Number((await row('SELECT COUNT(*) AS total FROM table_holds', [])).total),
        Number((await row('SELECT COUNT(*) AS total FROM table_allocations', [])).total),
        Number((await row("SELECT COUNT(*) AS total FROM operation_log WHERE entity_type <> 'auth_session'", [])).total),
      ]).toEqual([0, 0, 0, 0, 0])
      expect(Number((await row('SELECT change_seq FROM venues WHERE id = ?', [venueId])).change_seq)).toBe(0)

      const retry = await send('/api/v1/bookings/direct', {
        ...bookingInput(), guestName: 'Constraint rollback', tableIds: [tableOneId],
      }, 'ba002-constraint-fail')
      expect(retry.status).toBe(201)
      expect([await countRows('reservations'), await countRows('idempotency_keys')]).toEqual([1, 1])
    })

    it('recovers after the database connection is lost before the shared commit', async () => {
      const send = await loginAs('booking_reception')
      const key = 'ba002-connection-fail'
      injectIdempotencyFaultForTest(key, 'DROP_CONNECTION_BEFORE_COMMIT')
      const failed = await send('/api/v1/bookings', {
        ...bookingInput(), guestName: 'Connection retry',
      }, key)
      expect(failed.status).toBe(500)
      expect([await countRows('reservations'), await countRows('idempotency_keys')]).toEqual([0, 0])

      const retry = await send('/api/v1/bookings', {
        ...bookingInput(), guestName: 'Connection retry',
      }, key)
      expect(retry.status).toBe(201)
      expect([await countRows('reservations'), await countRows('idempotency_keys')]).toEqual([1, 1])
    })

    it('replays the committed direct booking after the original HTTP response is lost', async () => {
      const send = await loginAs('booking_reception')
      const key = 'ba002-lost-response'
      const payload = { ...bookingInput(), guestName: 'Lost response', tableIds: [tableOneId] }
      injectIdempotencyFaultForTest(key, 'DROP_RESPONSE_AFTER_COMMIT')
      let transportFailure: unknown
      try {
        await send('/api/v1/bookings/direct', payload, key)
      } catch (error) {
        transportFailure = error
      }
      expect(transportFailure).toBeDefined()
      expect([await countRows('reservations'), await countRows('idempotency_keys')]).toEqual([1, 1])

      const replay = await send('/api/v1/bookings/direct', payload, key)
      expect(replay.status).toBe(201)
      expect(replay.headers['idempotent-replayed']).toBe('true')
      expect([await countRows('reservations'), await countRows('idempotency_keys')]).toEqual([1, 1])
      const effects = await row(
        "SELECT (SELECT COUNT(*) FROM table_holds) AS holds, (SELECT COUNT(*) FROM table_allocations) AS allocations, (SELECT COUNT(*) FROM operation_log WHERE entity_type <> 'auth_session') AS audits",
        [],
      )
      expect([Number(effects.holds), Number(effects.allocations), Number(effects.audits)]).toEqual([1, 1, 1])
      expect(Number((await row('SELECT change_seq FROM venues WHERE id = ?', [venueId])).change_seq)).toBe(1)
    })

    it('rejects reusing a successful key for different content or another endpoint', async () => {
      const send = await loginAs('booking_reception')
      expect((await send('/api/v1/bookings', bookingInput(), 'fx04-reuse-key-01')).status).toBe(201)
      const changed = await send('/api/v1/bookings', { ...bookingInput(), guestName: 'Khác nội dung' }, 'fx04-reuse-key-01')
      const otherRoute = await send('/api/v1/waitlist', {
        guestName: 'Khác đường', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
      }, 'fx04-reuse-key-01')
      for (const response of [changed, otherRoute]) {
        expect(response.status).toBe(422)
        expect(JSON.parse(response.text)).toEqual({
          error: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Mã chống trùng đã được dùng cho một yêu cầu khác.' },
        })
      }
      expect([await countRows('reservations'), await countRows('waitlist_entries')]).toEqual([1, 0])
    })

    it('does not remember failed attempts so the same form can be fixed and saved again', async () => {
      const send = await loginAs('booking_reception')
      const failed = await send('/api/v1/bookings', { ...bookingInput(), note: 'gọi 0987654321' }, 'fx04-retry-key-01')
      expect(failed.status).toBe(422)
      const walkIn = await send('/api/v1/bookings/walk-ins', {
        partySize: 0, businessDate: '2030-10-24', tableIds: [tableTwoId],
      }, 'fx04-walkin-key-01')
      expect(walkIn.status).toBe(400)
      expect(await countRows('idempotency_keys')).toBe(0)
      const fixed = await send('/api/v1/bookings', bookingInput(), 'fx04-retry-key-01')
      expect(fixed.status).toBe(201)
      expect(fixed.headers['idempotent-replayed']).toBeUndefined()
      expect(await countRows('idempotency_keys')).toBe(1)
    })

    it('never replays another user\'s result, expires keys after 24 hours, keeps no-key requests unchanged and validates the key', async () => {
      await createReceptionist('booking_reception_two')
      const first = await loginAs('booking_reception')
      const second = await loginAs('booking_reception_two')
      const a = await first('/api/v1/bookings', bookingInput(), 'fx04-shared-key-01')
      const b = await second('/api/v1/bookings', bookingInput(), 'fx04-shared-key-01')
      expect(a.status).toBe(201)
      expect(b.status).toBe(422)
      expect(JSON.parse(b.text)).toMatchObject({ error: { code: 'IDEMPOTENCY_KEY_REUSED' } })
      expect(b.text).not.toContain(String(bookingId(a)))
      const own = await second('/api/v1/bookings', bookingInput(), 'fx04-second-key-1')
      expect(own.status).toBe(201)
      expect(bookingId(own)).not.toBe(bookingId(a))

      await databasePool.execute(
        `UPDATE idempotency_keys SET created_at = UTC_TIMESTAMP(3) - INTERVAL 25 HOUR,
           expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE idem_key = 'fx04-shared-key-01'`,
      )
      const afterExpiry = await first('/api/v1/bookings', { ...bookingInput(), guestName: 'Sau 24 giờ' }, 'fx04-shared-key-01')
      expect(afterExpiry.status).toBe(201)
      expect(bookingId(afterExpiry)).not.toBe(bookingId(a))

      const noKey = await Promise.all([1, 2].map(() => first('/api/v1/bookings', { ...bookingInput(), guestName: 'Không mã' })))
      expect(noKey.map((response) => response.status)).toEqual([201, 201])
      expect(await countRows('reservations')).toBe(5)

      const invalid = await first('/api/v1/bookings', bookingInput(), 'bad key!')
      expect(invalid.status).toBe(400)
      expect(JSON.parse(invalid.text)).toMatchObject({ error: { code: 'INVALID_IDEMPOTENCY_KEY' } })
      expect(await countRows('reservations')).toBe(5)
    })
  })

  it('protects edit with authentication, CSRF, and reservation.update', async () => {
    const created = await createBooking(actor, bookingInput())
    const receptionist = request.agent(app)
    const login = await receptionist.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
      username: 'booking_reception', password, portal: 'receptionist',
    })
    const auth = JSON.parse(login.text) as AuthResponse
    const sources = await receptionist.get('/api/v1/bookings/sources')
    expect(sources.status).toBe(200)
    expect(JSON.parse(sources.text)).toEqual({ sources: [
      { code: 'HOTLINE', name: 'Hotline' },
      { code: 'OTHER', name: 'Khác' },
    ] })
    const waitlistPayload = {
      guestName: 'Route waitlist guest', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    }
    expect((await receptionist.post('/api/v1/waitlist').set('Origin', env.webOrigin).send(waitlistPayload)).status).toBe(403)
    const waitlistCreated = await receptionist.post('/api/v1/waitlist')
      .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send(waitlistPayload)
    expect(waitlistCreated.status).toBe(201)
    const waitlistBody = JSON.parse(waitlistCreated.text) as { entry: WaitlistEntryView }
    const payload = { ...bookingInput('2030-10-24', '22:00'), version: created.version }
    expect((await receptionist.put(`/api/v1/bookings/${created.id}`).set('Origin', env.webOrigin).send(payload)).status).toBe(403)

    const [careUser] = await databasePool.execute<ResultSetHeader>(
      `INSERT INTO users (username, display_name, password_hash, status)
       VALUES ('booking_care', 'Booking care', ?, 'ACTIVE')`,
      [passwordHash],
    )
    const [careMembership] = await databasePool.execute<ResultSetHeader>(
      'INSERT INTO memberships (organization_id, user_id, status) VALUES (?, ?, \'ACTIVE\')',
      [organizationId, careUser.insertId],
    )
    await databasePool.execute(
      `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
       SELECT ?, ?, id, ? FROM roles WHERE code = 'CUSTOMER_CARE'`,
      [organizationId, careMembership.insertId, venueId],
    )
    const care = request.agent(app)
    const careAuth = JSON.parse((await care.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
      username: 'booking_care', password, portal: 'customer-care',
    })).text) as AuthResponse
    expect(careAuth.permissions).not.toContain('reservation.update')
    const waitlistForbidden = await care.post(`/api/v1/waitlist/${waitlistBody.entry.id}/seat`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', careAuth.csrfToken)
      .send({ version: waitlistBody.entry.version, tableIds: [tableOneId] })
    expect(waitlistForbidden.status).toBe(403)
    const forbidden = await care.put(`/api/v1/bookings/${created.id}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', careAuth.csrfToken).send(payload)
    expect(forbidden.status).toBe(403)

    const invalidClassification = await receptionist.put(`/api/v1/bookings/${created.id}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken)
      .send({ ...payload, classification: 'INFERRED_FROM_PHONE' })
    expect(invalidClassification.status).toBe(400)
    expect(JSON.parse(invalidClassification.text)).toMatchObject({
      error: { code: 'INVALID_BOOKING_CLASSIFICATION' },
    })

    const allowed = await receptionist.put(`/api/v1/bookings/${created.id}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken).send(payload)
    expect(allowed.status).toBe(200)
    const seated = await receptionist.post(`/api/v1/waitlist/${waitlistBody.entry.id}/seat`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', auth.csrfToken)
      .send({ version: waitlistBody.entry.version, tableIds: [tableOneId] })
    expect(seated.status).toBe(200)
    const seatedBody = JSON.parse(seated.text) as { reservationId: number }
    const waitlistReservation = await row(
      'SELECT customer_classification FROM reservations WHERE id = ?',
      [seatedBody.reservationId],
    )
    expect(waitlistReservation.customer_classification).toBe('UNCLASSIFIED')
  })

  it('protects masked search/detail/export and returns real booking data without full phone fields', async () => {
    const created = await createBooking(actor, bookingInput('2030-10-24', '21:00', 'Nguyễn Minh Search', 'RETURNING'))
    const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId, tableTwoId])
    expect((await request(app).get('/api/v1/bookings/search?date=2030-10-24&q=Minh')).status).toBe(401)

    const receptionist = request.agent(app)
    const login = await receptionist.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({
      username: 'booking_reception', password, portal: 'receptionist',
    })
    const auth = JSON.parse(login.text) as AuthResponse
    expect(auth.permissions).toContain('customer.view_masked')

    const search = await receptionist.get('/api/v1/bookings/search?date=2030-10-24&q=Minh')
    expect(search.status).toBe(200)
    const searchBody = JSON.parse(search.text) as { bookings: BookingView[] }
    expect(searchBody.bookings.map((booking) => booking.id)).toEqual([assigned.id])
    expect(search.text).not.toContain('phone_ciphertext')
    expect(search.text).not.toContain('phone_hmac')

    const detail = await receptionist.get(`/api/v1/bookings/${assigned.id}`)
    expect(detail.status).toBe(200)
    expect((JSON.parse(detail.text) as { booking: BookingView }).booking).toMatchObject({
      guestName: 'Nguyễn Minh Search', tableCodes: ['T1', 'T2'], phoneLast3: null,
    })
    expect(detail.text).not.toContain('phone_ciphertext')
    expect(detail.text).not.toContain('phone_hmac')

    await createWaitlistEntry(actor, {
      guestName: 'Export wait one', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    await createWaitlistEntry(actor, {
      guestName: 'Export wait two', partySize: 3, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    const atCutoff = await createBooking(actor, bookingInput('2030-10-24', '21:30', 'New at cutoff', 'NEW'))
    const afterMidnight = await createBooking(actor, {
      ...bookingInput('2030-10-24', '00:30', 'After midnight', 'UNCLASSIFIED'),
      partySize: 2,
    })
    const cancelledDraft = await createBooking(actor, bookingInput('2030-10-24', '22:00', 'Export cancelled', 'NEW'))
    await closeBooking(actor, cancelledDraft.id, cancelledDraft.version, 'CANCELLED')
    await databasePool.execute(
      `INSERT INTO dining_tables
        (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, status, pos_x, pos_y)
       VALUES (9303, ?, ?, 9301, 'T3', 'Table 3', 'TABLE', 4, 'OUT_OF_SERVICE', 30, 30)`,
      [organizationId, venueId],
    )

    const exported = await receptionist.get('/api/v1/bookings/export?date=2030-10-24')
    expect(exported.status).toBe(200)
    expect(exported.headers['content-type']).toContain('text/plain')
    expect(exported.headers['content-disposition']).toContain('21gam-bookings-2030-10-24.txt')
    expect(exported.text).toContain('Danh sách bàn đặt 21Gam T5, 24/10')
    expect(exported.text).toContain('Nguyễn Minh Search')
    // Fix 13/12/2026: booking giữ T1 và T2 có cụm CLAIM, sơ đồ vẽ hai bàn thành một khung ghép,
    // nên text in một dòng `T1+T2` cho khớp sơ đồ.
    // Feedback 04/12/2026: ký hiệu khách từng đặt bàn là chữ `O`, không còn emoji 🔥.
    expect(exported.text).toContain('-T1+T2: Nguyễn Minh Search 4p 21h00 (hotline) O')
    expect(exported.text).not.toContain('-T1: ')
    expect(exported.text).toContain('-BC (Bàn Chờ +2):')
    // Yêu cầu 17/12/2026: Bàn Out đếm lượt Nhả bàn (bàn T3 OUT_OF_SERVICE không phải lượt Nhả bàn),
    // Bàn Huỷ đếm booking đã huỷ — ở đây đúng một booking huỷ.
    expect(exported.text).toContain('Bàn Out: 0\n')
    expect(exported.text).toContain('Bàn Huỷ: 1\n')
    // a Hưng 08/12/2026: số khách vào trước/sau 21:30 lấy từ cửa sổ Đếm khách (chưa nhập = 0).
    expect(exported.text).toContain('Khách vào trước 21:30: 0\nKhách vào sau 21:30: 0')
    expect(exported.text).not.toContain('9h30')
    // Yêu cầu 10/12/2026: Bàn đặt, Khách đặt, O, N do hệ thống tự đếm từ booking Đã đặt / Đã tới —
    // ba booking còn hiệu lực (4 + 4 + 2 khách; booking huỷ không tính), một O, một N.
    // 17/12/2026: dòng này thành `Tổng bàn/ Tổng khách` gộp cả Walk-in (ở đây không có Walk-in).
    expect(exported.text).toContain('Tổng bàn/ Tổng khách: 3/10')
    expect(exported.text).toContain('Bàn khách từng đặt bàn O: 1')
    expect(exported.text).toContain('Bàn khách chưa từng đặt bàn N: 1')
    expect(exported.text.match(/Nguyễn Minh Search/g)).toHaveLength(1)
    expect(atCutoff.classification).toBe('NEW')
    expect(afterMidnight.businessDate).toBe('2030-10-24')
    expect(exported.text).not.toContain('phone')
  })

  it('rolls back HOLD changes when a later database write fails', async () => {
    const assigned = await createAssignedBooking()
    await expect(updateBooking(actor, assigned.id, {
      ...bookingInput('2030-10-25', '21:00', 'x'.repeat(121)),
      expectedAt: '2030-10-25T21:00:00+07:00',
      expectedVersion: assigned.version,
    })).rejects.toThrow()
    const reservation = await row('SELECT version, business_date FROM reservations WHERE id = ?', [assigned.id])
    const allocation = await row(
      'SELECT business_date FROM table_allocations WHERE hold_id IN (SELECT id FROM table_holds WHERE reservation_id = ?) AND released_at IS NULL',
      [assigned.id],
    )
    expect(Number(reservation.version)).toBe(assigned.version)
    expect(databaseDate(reservation.business_date)).toBe('2030-10-24')
    expect(databaseDate(allocation.business_date)).toBe('2030-10-24')
  })

  it('reassigns before check-in, releases the old HOLD allocation and preserves its history', async () => {
    const assigned = await createAssignedBooking(tableOneId)
    const oldAllocation = await row(
      'SELECT id FROM table_allocations WHERE table_id = ? AND released_at IS NULL',
      [tableOneId],
    )
    const reassigned = await assignBookingTables(actor, assigned.id, assigned.version, [tableTwoId])
    expect(reassigned.tableCodes).toEqual(['T2'])
    const oldAfter = await row('SELECT released_at, release_reason FROM table_allocations WHERE id = ?', [Number(oldAllocation.id)])
    expect(oldAfter.released_at).not.toBeNull()
    expect(oldAfter.release_reason).toBe('MOVED')
    const current = await row('SELECT table_id FROM table_allocations WHERE released_at IS NULL', [])
    expect(Number(current.table_id)).toBe(tableTwoId)
    const audit = await row(
      `SELECT action FROM operation_log
       WHERE entity_type = 'reservation' AND entity_id = ? AND action = 'RESERVATION_TABLES_REASSIGNED'`,
      [assigned.id],
    )
    expect(audit.action).toBe('RESERVATION_TABLES_REASSIGNED')
  })

  it('joins multiple physical tables atomically through assign, check-in, and close', async () => {
    const created = await createBooking(actor, bookingInput())
    const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId, tableTwoId])
    expect(assigned.tableCodes).toEqual(['T1', 'T2'])
    const checkedIn = await checkInBooking(actor, assigned.id, assigned.version, checkInNow)
    const reservation = await row('SELECT visit_id FROM reservations WHERE id = ?', [assigned.id])
    const visitId = Number(reservation.visit_id)
    const [openUsage] = await databasePool.execute<RowDataPacket[]>(
      `SELECT table_id FROM table_allocations
       WHERE visit_id = ? AND kind = 'USAGE' AND released_at IS NULL ORDER BY table_id`,
      [visitId],
    )
    expect(openUsage.map((allocation) => Number(allocation.table_id))).toEqual([tableOneId, tableTwoId])
    await closeVisit(actor, { visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    const [remaining] = await databasePool.execute<RowDataPacket[]>(
      'SELECT id FROM table_allocations WHERE visit_id = ? AND released_at IS NULL',
      [visitId],
    )
    expect(remaining).toHaveLength(0)
    expect(checkedIn.status).toBe('CHECKED_IN')
  })

  it('rolls back an entire multi-table reassign when one selected table conflicts', async () => {
    const first = await createAssignedBooking(tableOneId)
    const second = await createBooking(actor, bookingInput('2030-10-24', '22:00', 'Conflicting guest'))
    await assignBookingTables(actor, second.id, second.version, [tableTwoId])
    await expect(assignBookingTables(actor, first.id, first.version, [tableOneId, tableTwoId]))
      .rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
    const reservation = await row('SELECT version FROM reservations WHERE id = ?', [first.id])
    expect(Number(reservation.version)).toBe(first.version)
    const active = await row(
      `SELECT a.table_id FROM table_allocations a JOIN table_holds h ON h.id = a.hold_id
       WHERE h.reservation_id = ? AND h.status = 'ACTIVE' AND a.released_at IS NULL`,
      [first.id],
    )
    expect(Number(active.table_id)).toBe(tableOneId)
  })

  it('moves an active visit without closing it and keeps old USAGE history', async () => {
    const assigned = await createAssignedBooking(tableOneId)
    await checkInBooking(actor, assigned.id, assigned.version, checkInNow)
    const reservation = await row('SELECT visit_id FROM reservations WHERE id = ?', [assigned.id])
    const visitId = Number(reservation.visit_id)
    const moved = await moveVisit(actor, { visitId, expectedVersion: 1, tableIds: [tableTwoId] })
    expect(moved.version).toBe(2)
    expect(moved.previousTables.map((table) => table.code)).toEqual(['T1'])
    expect(moved.tables.map((table) => table.code)).toEqual(['T2'])
    const [allocations] = await databasePool.execute<(RowDataPacket & { table_id: number; released_at: Date | null; release_reason: string | null })[]>(
      `SELECT table_id, released_at, release_reason FROM table_allocations
       WHERE visit_id = ? ORDER BY id`,
      [visitId],
    )
    expect(allocations).toHaveLength(2)
    expect(Number(allocations[0]?.table_id)).toBe(tableOneId)
    expect(allocations[0]?.release_reason).toBe('MOVED')
    expect(allocations[0]?.released_at).not.toBeNull()
    expect(Number(allocations[1]?.table_id)).toBe(tableTwoId)
    expect(allocations[1]?.released_at).toBeNull()
  })

  it('allows an active visit move when guests exceed the target capacity', async () => {
    const assigned = await createAssignedBooking(tableOneId)
    await checkInBooking(actor, assigned.id, assigned.version, checkInNow)
    const reservation = await row('SELECT visit_id FROM reservations WHERE id = ?', [assigned.id])
    const visitId = Number(reservation.visit_id)
    await databasePool.execute('UPDATE dining_tables SET capacity = 2 WHERE id = ?', [tableTwoId])
    await moveVisit(actor, { visitId, expectedVersion: 1, tableIds: [tableTwoId] })
    const active = await row(
      `SELECT table_id FROM table_allocations
       WHERE visit_id = ? AND kind = 'USAGE' AND released_at IS NULL`,
      [visitId],
    )
    expect(Number(active.table_id)).toBe(tableTwoId)
    const visit = await row('SELECT version FROM visits WHERE id = ?', [visitId])
    expect(Number(visit.version)).toBe(2)
  })

  it('keeps a waitlist entry unique and creates a booking hold after a table is released', async () => {
    const occupyingVisit = await createWalkIn(actor, {
      guestName: 'Current guest', partySize: 2, businessDate: '2030-10-24', tableIds: [tableOneId],
    })
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Waiting guest', partySize: 3, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    await expect(seatWaitlistEntry(actor, {
      entryId: entry.id, expectedVersion: entry.version, tableIds: [tableOneId],
    })).rejects.toMatchObject({ code: 'TABLE_ALREADY_OCCUPIED' })
    await closeVisit(actor, {
      visitId: occupyingVisit.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT',
    })
    const assigned = await seatWaitlistEntry(actor, {
      entryId: entry.id, expectedVersion: entry.version, tableIds: [tableOneId],
    })
    expect(assigned.entry.status).toBe('HOLD_ACTIVE')
    expect(assigned.entry.reservationId).toBe(assigned.reservationId)
    expect(assigned.entry.visitId).toBeNull()
    await expect(seatWaitlistEntry(actor, {
      entryId: entry.id, expectedVersion: entry.version, tableIds: [tableOneId],
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    const [visits] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM visits WHERE contact_name = 'Waiting guest'",
    )
    expect(visits).toHaveLength(0)
    const hold = await row(
      `SELECT r.status, r.visit_id, a.kind FROM reservations r
       JOIN table_holds h ON h.reservation_id = r.id
       JOIN table_allocations a ON a.hold_id = h.id
       WHERE r.id = ? AND a.released_at IS NULL`,
      [assigned.reservationId],
    )
    expect(hold).toMatchObject({ status: 'BOOKED', visit_id: null, kind: 'HOLD' })
  })

  // 14/12/2026: kéo thả bàn giữ từ Bàn chờ — sơ đồ mang phiên bản booking để đổi bàn qua booking.
  it('projects the booking version of a waitlist hold so it can be moved like a booking', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Drag waitlist guest', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    const seated = await seatWaitlistEntry(actor, {
      entryId: entry.id, expectedVersion: entry.version, tableIds: [tableOneId],
    })
    const before = await getFloorProjection(actor, '2030-10-24')
    const claim = before.tables.find((table) => table.tableId === tableOneId)?.claim
    const booking = await row('SELECT version FROM reservations WHERE id = ?', [seated.reservationId])
    expect(claim).toMatchObject({
      kind: 'WAITLIST_HOLD',
      reservationId: seated.reservationId,
      waitlistEntryId: entry.id,
      reservationVersion: Number(booking.version),
    })
    await assignBookingTables(actor, seated.reservationId, claim!.reservationVersion!, [tableTwoId])
    const after = await getFloorProjection(actor, '2030-10-24')
    expect(after.tables.find((table) => table.tableId === tableTwoId)?.claim)
      .toMatchObject({ kind: 'WAITLIST_HOLD', reservationId: seated.reservationId })
    expect(after.tables.find((table) => table.tableId === tableOneId)?.claim).toBeNull()
  })

  it('assigns one waitlist booking to multiple same-zone tables with a persistent group', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Multi table waitlist', partySize: 8, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    const assigned = await seatWaitlistEntry(actor, {
      entryId: entry.id, expectedVersion: entry.version, tableIds: [tableTwoId, tableOneId],
    })
    expect(assigned.groupId).not.toBeNull()
    const [reservations] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM reservations WHERE contact_name = 'Multi table waitlist'",
    )
    expect(reservations).toHaveLength(1)
    const [allocations] = await databasePool.execute<RowDataPacket[]>(
      `SELECT table_id, group_id FROM table_allocations
       WHERE hold_id = (SELECT id FROM table_holds WHERE reservation_id = ?) AND released_at IS NULL
       ORDER BY table_id`,
      [assigned.reservationId],
    )
    expect(allocations.map((allocation) => Number(allocation.table_id))).toEqual([tableOneId, tableTwoId])
    expect(new Set(allocations.map((allocation) => Number(allocation.group_id)))).toEqual(new Set([assigned.groupId]))
    const group = await row('SELECT business_date, dissolved_at FROM table_groups WHERE id = ?', [assigned.groupId!])
    expect(databaseDate(group.business_date)).toBe('2030-10-24')
    expect(group.dissolved_at).toBeNull()
  })

  it('rejects multi-table waitlist assignment across zones without partial mutation', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Cross zone waitlist', partySize: 5, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    await expect(seatWaitlistEntry(actor, {
      entryId: entry.id, expectedVersion: entry.version, tableIds: [tableOneId, tableThreeId],
    })).rejects.toMatchObject({ code: 'TABLE_ZONE_MISMATCH' })
    expect((await listWaitlist(actor, '2030-10-24')).find((item) => item.id === entry.id))
      .toMatchObject({ status: 'WAITING', reservationId: null, version: 1 })
    const [reservations] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM reservations WHERE contact_name = 'Cross zone waitlist'",
    )
    expect(reservations).toHaveLength(0)
  })

  it('allows only one concurrent assignment of the same waitlist entry', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Same entry race', partySize: 5, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    const attempts = await Promise.allSettled([
      seatWaitlistEntry(actor, { entryId: entry.id, expectedVersion: entry.version, tableIds: [tableOneId, tableTwoId] }),
      seatWaitlistEntry(actor, { entryId: entry.id, expectedVersion: entry.version, tableIds: [tableOneId, tableTwoId] }),
    ])
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1)
    const [reservations] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM reservations WHERE contact_name = 'Same entry race'",
    )
    expect(reservations).toHaveLength(1)
  })

  it('lists the real queue in FIFO order with id tie-breaker and venue scope', async () => {
    const first = await createWaitlistEntry(actor, {
      guestName: 'FIFO first', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    const second = await createWaitlistEntry(actor, {
      guestName: 'FIFO second', partySize: 3, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    await databasePool.execute(
      'UPDATE waitlist_entries SET queued_at = ? WHERE id IN (?, ?)',
      ['2030-10-24 12:00:00.000', first.id, second.id],
    )
    const otherVenueId = venueId + 1
    await databasePool.execute(
      `INSERT INTO venues
        (id, organization_id, code, name, timezone, business_day_start_local, business_day_cutoff_local)
       VALUES (?, ?, 'OTHER_TEST', 'Other test venue', 'Asia/Ho_Chi_Minh', '17:00:00', '05:00:00')`,
      [otherVenueId, organizationId],
    )
    await createWaitlistEntry({ ...actor, venueId: otherVenueId }, {
      guestName: 'Other venue', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    const entries = await listWaitlist(actor, '2030-10-24')
    expect(entries.map((entry) => entry.id)).toEqual([first.id, second.id])
  })

  it('encrypts phone data and rejects duplicate active submissions without storing plaintext', async () => {
    const phoneNumber = '0901234567'
    const first = await createWaitlistEntry(actor, {
      guestName: 'Encrypted phone', phoneNumber, partySize: 2,
      businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    expect(first.phoneLast3).toBe('567')
    await expect(createWaitlistEntry(actor, {
      guestName: 'Duplicate phone', phoneNumber, partySize: 2,
      businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })).rejects.toMatchObject({ code: 'WAITLIST_DUPLICATE' })
    const customer = await row(
      `SELECT CAST(phone_ciphertext AS CHAR) AS ciphertext, phone_last3
       FROM customers WHERE id = (SELECT customer_id FROM waitlist_entries WHERE id = ?)`,
      [first.id],
    )
    expect(String(customer.ciphertext)).not.toContain(phoneNumber)
    expect(customer.phone_last3).toBe('567')
    const assigned = await seatWaitlistEntry(actor, {
      entryId: first.id, expectedVersion: first.version, tableIds: [tableOneId],
    })
    const reservation = await row(
      'SELECT customer_id, visit_id FROM reservations WHERE id = ?', [assigned.reservationId],
    )
    expect(Number(reservation.customer_id)).toBeGreaterThan(0)
    expect(reservation.visit_id).toBeNull()
  })

  it('allows exactly one concurrent assignment and keeps audit/counter consistent', async () => {
    const first = await createWaitlistEntry(actor, {
      guestName: 'Concurrent one', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    const second = await createWaitlistEntry(actor, {
      guestName: 'Concurrent two', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    const results = await Promise.allSettled([
      seatWaitlistEntry(actor, { entryId: first.id, expectedVersion: first.version, tableIds: [tableTwoId] }),
      seatWaitlistEntry(actor, { entryId: second.id, expectedVersion: second.version, tableIds: [tableTwoId] }),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const [active] = await databasePool.execute<RowDataPacket[]>(
      'SELECT id FROM table_allocations WHERE table_id = ? AND released_at IS NULL', [tableTwoId],
    )
    expect(active).toHaveLength(1)
    const waiting = (await listWaitlist(actor, '2030-10-24')).filter((entry) => entry.status === 'WAITING')
    expect(waiting).toHaveLength(1)
    const [audits] = await databasePool.execute<RowDataPacket[]>(
      "SELECT id FROM operation_log WHERE action = 'WAITLIST_ASSIGNED_TO_RESERVATION'",
    )
    expect(audits).toHaveLength(1)
  })

  it('rolls back booking, hold, allocation and waitlist transition when audit fails', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Rollback waitlist', partySize: 2, businessDate: '2030-10-24', contactChannel: 'IN_PERSON',
    })
    await databasePool.query(
      `ALTER TABLE operation_log ADD CONSTRAINT ck_test_reject_waitlist_assignment
       CHECK (action <> 'WAITLIST_ASSIGNED_TO_RESERVATION')`,
    )
    try {
      await expect(seatWaitlistEntry(actor, {
        entryId: entry.id, expectedVersion: entry.version, tableIds: [tableTwoId],
      })).rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    } finally {
      await databasePool.query('ALTER TABLE operation_log DROP CHECK ck_test_reject_waitlist_assignment')
    }
    const restored = (await listWaitlist(actor, '2030-10-24')).find((item) => item.id === entry.id)
    expect(restored).toMatchObject({ status: 'WAITING', version: 1, reservationId: null })
    const [reservations] = await databasePool.execute<RowDataPacket[]>("SELECT id FROM reservations WHERE contact_name = 'Rollback waitlist'")
    const [allocations] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM table_allocations WHERE table_id = ?', [tableTwoId])
    expect(reservations).toHaveLength(0)
    expect(allocations).toHaveLength(0)
  })

  it('warns at 30 minutes without closing the booking or releasing grouped HOLD allocations', async () => {
    const created = await createBooking(actor, bookingInput())
    const assigned = await assignBookingTables(actor, created.id, created.version, [tableOneId, tableTwoId])
    expect(await listNoShowCandidates(organizationId, venueId, new Date('2030-10-24T14:29:59.999Z'), automationCutoff)).toHaveLength(0)
    expect(await listNoShowCandidates(organizationId, venueId, new Date('2030-10-24T14:30:00.000Z'), automationCutoff)).toHaveLength(1)

    const first = await runNoShowSweep({
      organizationId,
      venueId,
      systemUserId,
      now: new Date('2030-10-24T14:30:00.000Z'),
      automationCutoff,
    })
    const second = await runNoShowSweep({
      organizationId,
      venueId,
      systemUserId,
      now: new Date('2030-10-24T14:31:00.000Z'),
      automationCutoff,
    })
    expect(first).toEqual({ warned: 1, skipped: 0 })
    expect(second).toEqual({ warned: 0, skipped: 0 })

    const reservation = await row(
      'SELECT status, version, closed_by_user_id, no_show_warned_at FROM reservations WHERE id = ?',
      [assigned.id],
    )
    expect(reservation.status).toBe('BOOKED')
    expect(Number(reservation.version)).toBe(assigned.version)
    expect(reservation.closed_by_user_id).toBeNull()
    expect(reservation.no_show_warned_at).not.toBeNull()
    const [allocations] = await databasePool.execute<(RowDataPacket & { released_at: Date | null })[]>(
      'SELECT released_at FROM table_allocations WHERE hold_id IS NOT NULL ORDER BY id',
    )
    expect(allocations).toHaveLength(2)
    expect(allocations.every((allocation) => allocation.released_at === null)).toBe(true)
    const hold = await row('SELECT status, released_at FROM table_holds WHERE reservation_id = ?', [assigned.id])
    expect(hold).toMatchObject({ status: 'ACTIVE', released_at: null })
    const audit = await row(
      `SELECT actor_kind, actor_user_id, change_seq FROM operation_log
       WHERE action = 'RESERVATION_NO_SHOW_WARNING' AND entity_id = ?`,
      [assigned.id],
    )
    expect(audit.actor_kind).toBe('SYSTEM')
    expect(audit.actor_user_id).toBeNull()
    const venue = await row('SELECT change_seq FROM venues WHERE id = ?', [venueId])
    expect(String(audit.change_seq)).toBe(String(venue.change_seq))
  })

  it('protects bookings created before the immutable cutoff and processes bookings created at or after it', async () => {
    const protectedBooking = await createBooking(actor, bookingInput('2030-10-24', '21:00', 'Before cutoff'))
    const eligibleBooking = await createBooking(actor, bookingInput('2030-10-24', '21:00', 'After cutoff'))
    await databasePool.execute(
      `UPDATE reservations SET created_at = CASE id
         WHEN ? THEN '2030-10-24 13:29:59.999'
         WHEN ? THEN '2030-10-24 13:30:00.000'
       END WHERE id IN (?, ?)`,
      [protectedBooking.id, eligibleBooking.id, protectedBooking.id, eligibleBooking.id],
    )
    const cutoff = new Date('2030-10-24T13:30:00.000Z')
    const now = new Date('2030-10-24T14:30:00.000Z')
    const candidates = await listNoShowCandidates(organizationId, venueId, now, cutoff)
    expect(candidates.map((candidate) => candidate.id)).toEqual([Number(eligibleBooking.id)])

    const result = await runNoShowSweep({
      organizationId,
      venueId,
      systemUserId,
      now,
      automationCutoff: cutoff,
    })
    expect(result).toEqual({ warned: 1, skipped: 0 })
    const protectedRow = await row('SELECT status, version FROM reservations WHERE id = ?', [protectedBooking.id])
    const eligibleRow = await row('SELECT status, version FROM reservations WHERE id = ?', [eligibleBooking.id])
    expect(protectedRow).toMatchObject({ status: 'BOOKED', version: protectedBooking.version })
    expect(eligibleRow).toMatchObject({ status: 'BOOKED', version: eligibleBooking.version })
    expect((await row('SELECT no_show_warned_at FROM reservations WHERE id = ?', [eligibleBooking.id])).no_show_warned_at)
      .not.toBeNull()
  })

  it('skips a stale candidate when expectedAt was edited after the scan', async () => {
    const assigned = await createAssignedBooking()
    const [candidate] = await listNoShowCandidates(organizationId, venueId, new Date('2030-10-24T14:31:00Z'), automationCutoff)
    expect(candidate).toBeDefined()
    await updateBooking(actor, assigned.id, {
      ...bookingInput('2030-10-24', '22:00', 'Rescheduled guest'),
      expectedVersion: assigned.version,
    })
    const result = await processNoShowCandidate(
      organizationId,
      venueId,
      systemUserId,
      candidate!,
      new Date('2030-10-24T14:31:00Z'),
      automationCutoff,
    )
    expect(result).toBe('SKIPPED')
    const reservation = await row('SELECT status, expected_at FROM reservations WHERE id = ?', [assigned.id])
    expect(reservation.status).toBe('BOOKED')
    expect((reservation.expected_at as Date).toISOString()).toBe('2030-10-24T15:00:00.000Z')
  })

  it.each(['CHECKED_IN', 'CANCELLED'] as const)('never auto-closes a %s booking', async (terminalStatus) => {
    const assigned = await createAssignedBooking()
    if (terminalStatus === 'CHECKED_IN') await checkInBooking(actor, assigned.id, assigned.version, checkInNow)
    else await closeBooking(actor, assigned.id, assigned.version, 'CANCELLED', 'Customer called')
    const result = await runNoShowSweep({
      organizationId,
      venueId,
      systemUserId,
      now: new Date('2030-10-24T15:00:00Z'),
      automationCutoff,
    })
    expect(result).toEqual({ warned: 0, skipped: 0 })
    const reservation = await row('SELECT status FROM reservations WHERE id = ?', [assigned.id])
    expect(reservation.status).toBe(terminalStatus)
  })

  it('is race-safe against check-in', async () => {
    const assigned = await createAssignedBooking()
    const [candidate] = await listNoShowCandidates(organizationId, venueId, new Date('2030-10-24T14:30:00Z'), automationCutoff)
    const results = await Promise.allSettled([
      processNoShowCandidate(organizationId, venueId, systemUserId, candidate!, new Date('2030-10-24T14:30:00Z'), automationCutoff),
      checkInBooking(actor, assigned.id, assigned.version, checkInNow),
    ])
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true)
    const reservation = await row('SELECT status FROM reservations WHERE id = ?', [assigned.id])
    expect(reservation.status).toBe('CHECKED_IN')
    const [activeAllocations] = await databasePool.execute<(RowDataPacket & { kind: string })[]>(
      'SELECT kind FROM table_allocations WHERE released_at IS NULL',
    )
    expect(activeAllocations.map((allocation) => allocation.kind)).toEqual(['USAGE'])
  })

  it('is idempotent and race-safe against manual no-show', async () => {
    const assigned = await createAssignedBooking()
    const [candidate] = await listNoShowCandidates(organizationId, venueId, new Date('2030-10-24T14:30:00Z'), automationCutoff)
    await Promise.allSettled([
      processNoShowCandidate(organizationId, venueId, systemUserId, candidate!, new Date('2030-10-24T14:30:00Z'), automationCutoff),
      closeBooking(actor, assigned.id, assigned.version, 'NO_SHOW'),
    ])
    const reservation = await row('SELECT status FROM reservations WHERE id = ?', [assigned.id])
    expect(reservation.status).toBe('NO_SHOW')
    const [closeAudits] = await databasePool.execute<RowDataPacket[]>(
      `SELECT id FROM operation_log WHERE entity_id = ? AND action = 'RESERVATION_NO_SHOW'`,
      [assigned.id],
    )
    expect(closeAudits).toHaveLength(1)
  })
})
