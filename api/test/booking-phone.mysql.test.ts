import type { RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { app } from '../src/app.js'
import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { hashPassword } from '../src/auth/password.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { createBooking, revealBookingPhone, updateBooking } from '../src/modules/bookings/booking.repository.js'
import { searchReception } from '../src/modules/bookings/reception-search.repository.js'

const integrationEnabled = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
const mysqlDescribe = integrationEnabled ? describe : describe.skip
const password = 'Phone integration password'
const organizationId = env.organizationId
const venueId = env.venueId
const otherVenueId = 9702
const receptionistId = 9701
const cashierId = 9702
const ownerId = 9703
const adminId = 9704
const receptionistActor: AuthenticatedActor = {
  organizationId,
  venueId,
  userId: receptionistId,
  membershipId: 9701,
  authSessionId: 9701,
}
const ownerActor: AuthenticatedActor = { organizationId, venueId, userId: ownerId, membershipId: ownerId }
let passwordHash = ''
interface AuthBody { csrfToken: string }
interface RevealBody { phoneNumber: string }
interface ErrorBody { error: { code: string } }

async function clearFixture(): Promise<void> {
  for (const statement of [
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
  ]) await databasePool.execute(statement)
}

async function resetFixture(): Promise<void> {
  await clearFixture()
  await databasePool.execute('INSERT INTO organizations (id, code, name) VALUES (?, ?, ?)', [organizationId, 'PHONE_TEST', 'Phone test'])
  await databasePool.execute(
    `INSERT INTO venues (id, organization_id, code, name, timezone, business_day_start_local, business_day_cutoff_local)
     VALUES (?, ?, 'PHONE', 'Phone venue', 'Asia/Ho_Chi_Minh', '17:00:00', '05:00:00'),
            (?, ?, 'OTHER', 'Other venue', 'Asia/Ho_Chi_Minh', '17:00:00', '05:00:00')`,
    [venueId, organizationId, otherVenueId, organizationId],
  )
  await databasePool.execute(
    `INSERT INTO users (id, username, display_name, password_hash, status) VALUES
      (?, 'phone_reception', 'Phone reception', ?, 'ACTIVE'),
      (?, 'phone_cashier', 'Phone cashier', ?, 'ACTIVE'),
      (?, 'phone_owner', 'Phone owner', ?, 'ACTIVE'),
      (?, 'phone_admin', 'Phone admin', ?, 'ACTIVE')`,
    [receptionistId, passwordHash, cashierId, passwordHash, ownerId, passwordHash, adminId, passwordHash],
  )
  await databasePool.execute(
    `INSERT INTO memberships (id, organization_id, user_id, status) VALUES
      (9701, ?, ?, 'ACTIVE'), (9702, ?, ?, 'ACTIVE'), (9703, ?, ?, 'ACTIVE'), (9704, ?, ?, 'ACTIVE')`,
    [organizationId, receptionistId, organizationId, cashierId, organizationId, ownerId, organizationId, adminId],
  )
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
     SELECT ?, 9701, id, ? FROM roles WHERE code = 'RECEPTIONIST'
     UNION ALL
     SELECT ?, 9702, id, ? FROM roles WHERE code = 'CASHIER'
     UNION ALL
     SELECT ?, 9703, id, ? FROM roles WHERE code = 'OWNER'
     UNION ALL
     SELECT ?, 9704, id, ? FROM roles WHERE code = 'ADMIN'`,
    [organizationId, venueId, organizationId, venueId, organizationId, venueId, organizationId, venueId],
  )
  await databasePool.execute(
    `UPDATE membership_roles SET access_level = 'READ_ONLY' WHERE membership_id = 9704`,
  )
  await databasePool.execute(
    `INSERT INTO booking_sources (id, organization_id, code, name) VALUES (9701, ?, 'HOTLINE', 'Hotline')`,
    [organizationId],
  )
}

function input(phoneNumber?: string | null) {
  return {
    guestName: 'Phone test guest', partySize: 2,
    expectedAt: '2030-10-24T20:00:00+07:00', businessDate: '2030-10-24',
    sourceCode: 'HOTLINE', note: 'Phone integration',
    ...(phoneNumber === undefined ? {} : { phoneNumber }),
  }
}

async function login(username: string) {
  const agent = request.agent(app)
  const portal = username === 'phone_owner' || username === 'phone_admin'
    ? 'admin' : username === 'phone_cashier' ? 'cashier' : 'receptionist'
  const response = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin).send({ username, password, portal })
  expect(response.status).toBe(200)
  return { agent, csrfToken: (response.body as AuthBody).csrfToken }
}

mysqlDescribe('booking phone MySQL integration', () => {
  beforeAll(async () => { passwordHash = await hashPassword(password) })
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('persists ciphertext only, retains/updates/removes the phone with explicit semantics, and audits reveal', async () => {
    const created = await createBooking(receptionistActor, input('0987 654 321'))
    expect(created.phoneLast3).toBe('321')
    const [storedRows] = await databasePool.execute<(RowDataPacket & { phone_ciphertext: Buffer; phone_last3: string })[]>(
      'SELECT phone_ciphertext, phone_last3 FROM reservations WHERE id = ?', [created.id],
    )
    expect(storedRows[0]?.phone_ciphertext).toBeInstanceOf(Buffer)
    expect(storedRows[0]?.phone_ciphertext.toString('utf8')).not.toContain('987654321')

    const retained = await updateBooking(receptionistActor, created.id, {
      ...input(), guestName: 'Retained phone', expectedVersion: created.version,
    })
    expect(retained.phoneLast3).toBe('321')
    const updated = await updateBooking(receptionistActor, created.id, {
      ...input('0912 345 678'), guestName: 'Updated phone', expectedVersion: retained.version,
    })
    expect(updated.phoneLast3).toBe('678')
    expect(await revealBookingPhone(ownerActor, created.id)).toBe('+84912345678')
    const [audit] = await databasePool.execute<RowDataPacket[]>(
      `SELECT action, reason_code, changes FROM operation_log
       WHERE action = 'CUSTOMER_PHONE_REVEAL' AND entity_id = ?`, [created.id],
    )
    expect(audit).toHaveLength(1)
    expect(JSON.stringify(audit[0])).not.toContain('84912345678')

    const removed = await updateBooking(receptionistActor, created.id, {
      ...input(null), guestName: 'Removed phone', expectedVersion: updated.version,
    })
    expect(removed.phoneLast3).toBeNull()
    await expect(revealBookingPhone(ownerActor, created.id)).rejects.toMatchObject({ status: 422 })
  })

  it('searches exact last3 and unaccented names within venue/date, returns waitlist, and deduplicates linked matches', async () => {
    const created = await createBooking(receptionistActor, {
      ...input('0987 654 567'), guestName: 'Đặng Ánh',
    })
    await createBooking(receptionistActor, {
      ...input('0912 000 567'), guestName: 'Ngày khác',
      expectedAt: '2030-10-25T20:00:00+07:00', businessDate: '2030-10-25',
    })
    await databasePool.execute(
      `INSERT INTO waitlist_entries
        (organization_id, venue_id, kind, reservation_id, contact_channel, business_date, queued_at, created_by_user_id)
       VALUES (?, ?, 'ADVANCE_RESERVATION', ?, 'PHONE_CALLBACK', '2030-10-24', UTC_TIMESTAMP(3), ?)`,
      [organizationId, venueId, created.id, receptionistId],
    )

    const byPhone = await searchReception(receptionistActor, '2030-10-24', { last3: '567' })
    expect(byPhone.bookings).toHaveLength(1)
    expect(byPhone.waitlist).toHaveLength(1)
    expect(byPhone.summary).toEqual({ bookingCount: 1, waitlistCount: 1, totalCount: 1 })
    expect(byPhone.bookings[0]).toMatchObject({ id: created.id, displayName: 'Đặng Ánh', phoneLast3: '567' })
    expect(byPhone.bookings[0]?.tableIds).toEqual([])
    expect(JSON.stringify(byPhone)).not.toMatch(/cipher|hmac|0987654567/)

    const byName = await searchReception(receptionistActor, '2030-10-24', { name: 'dang anh' })
    expect(byName.bookings.map((row) => row.id)).toEqual([created.id])
  })

  it('rejects a non-exact last3 search parameter', async () => {
    const receptionist = await login('phone_reception')
    const response = await receptionist.agent.get('/api/v1/bookings/search?date=2030-10-24&last3=67')
    expect(response.status).toBe(400)
    expect((response.body as ErrorBody).error.code).toBe('INVALID_PHONE_SUFFIX')
  })

  it('enforces session, CSRF, role, venue scope, rate limit, and no-store headers', async () => {
    const created = await createBooking(receptionistActor, input('0987 654 321'))
    expect((await request(app).post(`/api/v1/bookings/${created.id}/phone:reveal`).set('Origin', env.webOrigin)).status).toBe(401)

    // 13/12/2026 (migration 0061): Lễ tân được mở số, nên vai bị chặn ở đây là Thu ngân.
    const deniedRole = await login('phone_cashier')
    expect((await deniedRole.agent.post(`/api/v1/bookings/${created.id}/phone:reveal`).set('Origin', env.webOrigin)).status).toBe(403)
    const deniedCashier = await deniedRole.agent.post(`/api/v1/bookings/${created.id}/phone:reveal`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', deniedRole.csrfToken).send({})
    expect(deniedCashier.status).toBe(403)
    const [deniedAudit] = await databasePool.execute<RowDataPacket[]>(
      `SELECT id FROM operation_log WHERE action = 'CUSTOMER_PHONE_REVEAL'`,
    )
    expect(deniedAudit).toHaveLength(0)

    const owner = await login('phone_owner')
    const reveal = await owner.agent.post(`/api/v1/bookings/${created.id}/phone:reveal`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', owner.csrfToken).send({})
    expect(reveal.status).toBe(200)
    expect(reveal.headers['cache-control']).toContain('no-store')
    expect((reveal.body as RevealBody).phoneNumber).toBe('+84987654321')
    const [ownerAudit] = await databasePool.execute<RowDataPacket[]>(
      `SELECT actor_user_id FROM operation_log WHERE action = 'CUSTOMER_PHONE_REVEAL' AND entity_id = ?`, [created.id],
    )
    expect(ownerAudit).toHaveLength(1)
    expect(Number(ownerAudit[0]?.actor_user_id)).toBe(ownerId)

    const readOnlyAdmin = await login('phone_admin')
    const adminReveal = await readOnlyAdmin.agent.post(`/api/v1/bookings/${created.id}/phone:reveal`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', readOnlyAdmin.csrfToken).send({})
    expect(adminReveal.status).toBe(200)
    expect((adminReveal.body as RevealBody).phoneNumber).toBe('+84987654321')

    const cashier = await login('phone_cashier')
    const denied = await cashier.agent.post(`/api/v1/bookings/${created.id}/phone:reveal`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', cashier.csrfToken).send({})
    expect(denied.status).toBe(403)

    const otherVenueActor = { ...receptionistActor, venueId: otherVenueId }
    await expect(revealBookingPhone(otherVenueActor, created.id)).rejects.toMatchObject({ status: 404 })

    const maximum = env.phone.revealRateLimitMax ?? 0
    for (let count = 1; count < maximum; count += 1) {
      expect((await owner.agent.post(`/api/v1/bookings/${created.id}/phone:reveal`)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', owner.csrfToken).send({})).status).toBe(200)
    }
    expect((await owner.agent.post(`/api/v1/bookings/${created.id}/phone:reveal`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', owner.csrfToken).send({})).status).toBe(429)
  })

  it('reveals the full phone of a customer profile for admins only, with a reason, and audits it', async () => {
    // Booking có tên khách thì không gắn hồ sơ khách (customer_id NULL); bỏ tên để booking tự gắn
    // hồ sơ theo số điện thoại.
    const withoutName: Omit<ReturnType<typeof input>, 'guestName'> & { guestName?: string } = input('0987 654 321')
    delete withoutName.guestName
    const created = await createBooking(receptionistActor, withoutName)
    const [links] = await databasePool.execute<(RowDataPacket & { customer_id: number })[]>(
      'SELECT customer_id FROM reservations WHERE id = ?', [created.id],
    )
    const customerId = Number(links[0]!.customer_id)
    expect(customerId).toBeGreaterThan(0)
    const path = `/api/v1/customers/${customerId}/phone:reveal`

    const cashier = await login('phone_cashier')
    expect((await cashier.agent.post(path).set('Origin', env.webOrigin).set('X-CSRF-Token', cashier.csrfToken)
      .send({ reason: 'CALLBACK' })).status).toBe(403)

    const owner = await login('phone_owner')
    expect((await owner.agent.post(path).set('Origin', env.webOrigin).send({ reason: 'CALLBACK' })).status).toBe(403)
    expect((await owner.agent.post(path).set('Origin', env.webOrigin).set('X-CSRF-Token', owner.csrfToken)
      .send({ reason: 'NOPE' })).status).toBe(422)
    const reveal = await owner.agent.post(path).set('Origin', env.webOrigin).set('X-CSRF-Token', owner.csrfToken)
      .send({ reason: 'CALLBACK' })
    expect(reveal.status).toBe(200)
    expect(reveal.headers['cache-control']).toContain('no-store')
    expect((reveal.body as RevealBody).phoneNumber).toBe('+84987654321')
    const [audit] = await databasePool.execute<RowDataPacket[]>(
      `SELECT actor_user_id, reason_code, CAST(changes AS CHAR) changes FROM operation_log
       WHERE action = 'CUSTOMER_PHONE_REVEAL' AND entity_type = 'customer' AND entity_id = ?`, [customerId],
    )
    expect(audit).toHaveLength(1)
    expect(Number(audit[0]?.actor_user_id)).toBe(ownerId)
    expect(audit[0]?.reason_code).toBe('CALLBACK')
    expect(JSON.stringify(audit)).not.toContain('987654321')

    expect((await owner.agent.post('/api/v1/customers/999999/phone:reveal').set('Origin', env.webOrigin)
      .set('X-CSRF-Token', owner.csrfToken).send({ reason: 'CALLBACK' })).status).toBe(404)
  })

  it('does not return a phone when audit persistence fails', async () => {
    const created = await createBooking(receptionistActor, input('0987 654 321'))
    await expect(revealBookingPhone({ ...receptionistActor, userId: 999_999 }, created.id)).rejects.toBeTruthy()
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      `SELECT id FROM operation_log WHERE action = 'CUSTOMER_PHONE_REVEAL' AND entity_id = ?`, [created.id],
    )
    expect(rows).toHaveLength(0)
  })
  it('accepts a fake phone over HTTP and only exposes its last three digits in list and search', async () => {
    const receptionist = await login('phone_reception')
    const created = await receptionist.agent.post('/api/v1/bookings')
      .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.csrfToken)
      .send(input('0900000123'))
    expect(created.status).toBe(201)
    const booking = (created.body as { booking: { id: number; phoneLast3: string } }).booking
    expect(booking.phoneLast3).toBe('123')
    const [stored] = await databasePool.execute<(RowDataPacket & { phone_ciphertext: Buffer })[]>(
      'SELECT phone_ciphertext FROM reservations WHERE id = ?', [booking.id],
    )
    expect(stored[0]?.phone_ciphertext).toBeInstanceOf(Buffer)
    expect(stored[0]?.phone_ciphertext.includes(Buffer.from('0900000123'))).toBe(false)
    expect(stored[0]?.phone_ciphertext.includes(Buffer.from('+84900000123'))).toBe(false)

    for (const endpoint of ['/api/v1/bookings', '/api/v1/bookings/search']) {
      const response = await receptionist.agent.get(endpoint).query({ date: '2030-10-24', q: '123' })
      expect(response.status).toBe(200)
      const body = response.body as { bookings: { id: number; phoneLast3: string }[] }
      expect(body.bookings.find(item => item.id === booking.id)?.phoneLast3).toBe('123')
      expect(response.text.includes('0900000123')).toBe(false)
      expect(response.text.includes('+84900000123')).toBe(false)
      expect(response.text.includes('phoneNumber')).toBe(false)
      expect(response.text.includes('phone_ciphertext')).toBe(false)
      expect(response.text.includes('phone_hash')).toBe(false)
    }

    // 13/12/2026 (migration 0061): Lễ tân mở được số qua phone:reveal (có ghi nhật ký).
    const receptionistReveal = await receptionist.agent.post(`/api/v1/bookings/${booking.id}/phone:reveal`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', receptionist.csrfToken).send({})
    expect(receptionistReveal.status).toBe(200)
    const owner = await login('phone_owner')
    const revealed = await owner.agent.post(`/api/v1/bookings/${booking.id}/phone:reveal`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', owner.csrfToken).send({})
    expect(revealed.status).toBe(200)
    expect(revealed.headers['cache-control']).toContain('no-store')
    expect(revealed.headers.pragma).toBe('no-cache')
    expect((revealed.body as RevealBody).phoneNumber === '+84900000123').toBe(true)
    const [audit] = await databasePool.execute<RowDataPacket[]>(
      `SELECT actor_user_id, changes FROM operation_log WHERE action = 'CUSTOMER_PHONE_REVEAL' AND entity_id = ?
       AND actor_user_id = ?`,
      [booking.id, ownerId],
    )
    expect(audit).toHaveLength(1)
    expect(Number(audit[0]?.actor_user_id)).toBe(ownerId)
    expect(JSON.stringify(audit).includes('0900000123')).toBe(false)
    expect(JSON.stringify(audit).includes('+84900000123')).toBe(false)
  })
})
