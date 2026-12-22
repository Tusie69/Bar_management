/**
 * Migration 0068 — tag phụ của nguồn đặt bàn (Hưng chốt 20/12/2026).
 *
 * - Nguồn Cổ đông: bắt buộc ≥ 1 cổ đông, được chọn nhiều người; booking tự thành ⭐ Bàn sếp.
 * - Nguồn Nhân sự: tối đa một nhân viên, nhãn "Tên - Vai".
 * - Danh sách cổ đông và nhân viên riêng từng quán, do Lễ tân / Admin thêm, sửa, ẩn (21/12/2026).
 * - Tag phụ đi tới sơ đồ bàn (claim.referrers) và text Zalo (tên cổ đông IN HOA).
 */
import { readFile } from 'node:fs/promises'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import {
  createAndAssignBooking,
  createBooking,
  getBookingById,
  listBookings,
  updateBooking,
} from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { listReferrers } from '../src/modules/referrers/referrer.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import {
  actor,
  businessDate,
  clearFixture,
  initializeFixture,
  login,
  otherVenueId,
  resetFixture,
  tableId,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const expectedAt = `${businessDate}T21:00:00+07:00`

function errorCode(body: unknown): string {
  return (body as { error: { code: string } }).error.code
}

async function addSources(): Promise<void> {
  await databasePool.execute(
    "INSERT INTO booking_sources (organization_id, code, name) VALUES (?, 'SHAREHOLDER', 'Cổ đông'), (?, 'STAFF', 'Nhân viên')",
    [actor.organizationId, actor.organizationId],
  )
}

async function seedReferrers(): Promise<void> {
  const connection = await databasePool.getConnection()
  try {
    for (const venueId of [actor.venueId, otherVenueId]) {
      for (const [index, name] of ['Mr Việt', 'Mr Bình', 'Mr Luân', 'Mr Lee Kung', 'Mr Quang', 'Mr Nam'].entries()) {
        await connection.execute(
          `INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, sort_order)
           VALUES (?, ?, 'SHAREHOLDER', ?, ?)`,
          [actor.organizationId, venueId, name, index],
        )
      }
    }
  } finally {
    connection.release()
  }
}

async function shareholderIds(): Promise<Map<string, number>> {
  const list = await listReferrers(actor)
  return new Map(list.filter((item) => item.kind === 'SHAREHOLDER').map((item) => [item.displayName, item.id]))
}

const base = { guestName: 'Khach co dong', partySize: 3, expectedAt, businessDate } as const

mysqlDescribe('0068 booking referrers (cổ đông / nhân viên)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addSources()
    await seedReferrers()
  })
  afterAll(clearFixture)

  it('lists the shareholders of the venue, in order, and nobody from another venue', async () => {
    const list = await listReferrers(actor)
    expect(list.map((item) => item.label)).toEqual([
      'Mr Việt', 'Mr Bình', 'Mr Luân', 'Mr Lee Kung', 'Mr Quang', 'Mr Nam',
    ])
    expect(list.every((item) => item.kind === 'SHAREHOLDER' && item.isActive)).toBe(true)
    const [rows] = await databasePool.execute<import('mysql2/promise').RowDataPacket[]>(
      'SELECT COUNT(*) AS total FROM booking_referrers WHERE venue_id = ?', [actor.venueId],
    )
    expect(Number(rows[0]!.total)).toBe(6)
  })

  it('requires at least one shareholder, stores several in order and forces ⭐ Bàn sếp', async () => {
    await expect(createBooking(actor, { ...base, sourceCode: 'SHAREHOLDER' }, now))
      .rejects.toMatchObject({ code: 'SHAREHOLDER_REQUIRED' })

    const ids = await shareholderIds()
    const booking = await createBooking(
      actor,
      { ...base, sourceCode: 'SHAREHOLDER', referrerIds: [ids.get('Mr Bình')!, ids.get('Mr Việt')!] },
      now,
    )
    expect(booking.referrers.map((item) => item.label)).toEqual(['Mr Bình', 'Mr Việt'])
    expect(booking.iconKeys).toContain('star')
    expect((await listBookings(actor, businessDate))[0]?.referrers.map((item) => item.label))
      .toEqual(['Mr Bình', 'Mr Việt'])

    // ⭐ không bỏ được khi nguồn còn là Cổ đông.
    const updated = await updateBooking(actor, booking.id, {
      ...base, partySize: 4, sourceCode: 'SHAREHOLDER', expectedVersion: booking.version,
      iconFlags: { isBossTable: false, isDesignated: true, isShareholder: false, isEventGuest: false },
    }, now)
    expect(updated.iconKeys).toEqual(['star', 'pin'])
    // Không gửi referrerIds khi sửa = giữ tag đang có.
    expect(updated.referrers.map((item) => item.label)).toEqual(['Mr Bình', 'Mr Việt'])
  })

  it('refuses shareholders of another venue, staff under Cổ đông and tags on other sources', async () => {
    const [foreign] = await databasePool.execute<import('mysql2/promise').RowDataPacket[]>(
      "SELECT id FROM booking_referrers WHERE venue_id = ? AND kind = 'SHAREHOLDER' LIMIT 1", [otherVenueId],
    )
    await expect(createBooking(
      actor, { ...base, sourceCode: 'SHAREHOLDER', referrerIds: [Number(foreign[0]!.id)] }, now,
    )).rejects.toMatchObject({ code: 'REFERRER_NOT_FOUND' })

    const ids = await shareholderIds()
    await expect(createBooking(
      actor, { ...base, sourceCode: 'HOTLINE', referrerIds: [ids.get('Mr Nam')!] }, now,
    )).rejects.toMatchObject({ code: 'REFERRERS_NOT_ALLOWED' })
    await expect(createBooking(
      actor, { ...base, sourceCode: 'STAFF', referrerIds: [ids.get('Mr Nam')!] }, now,
    )).rejects.toMatchObject({ code: 'REFERRER_NOT_FOUND' })
  })

  it('manages staff over HTTP: create "Tên - Vai", refuse duplicates, hide', async () => {
    const { agent, csrfToken } = await login()
    const send = (method: 'post' | 'patch', url: string, body: Record<string, unknown>) =>
      agent[method](url).set('Origin', env.webOrigin).set('X-CSRF-Token', csrfToken).send(body)

    const created = await send('post', '/api/v1/referrers', { displayName: '  Bằng  ', staffRole: 'PV' })
    expect(created.status).toBe(201)
    const staff = (created.body as { referrer: { id: number; label: string; version: number } }).referrer
    expect(staff.label).toBe('Bằng - PV')

    const duplicate = await send('post', '/api/v1/referrers', { displayName: 'Bằng', staffRole: 'PV' })
    expect(duplicate.status).toBe(409)
    expect(errorCode(duplicate.body)).toBe('REFERRER_DUPLICATE')
    const badRole = await send('post', '/api/v1/referrers', { displayName: 'Hà', staffRole: 'BOSS' })
    expect(errorCode(badRole.body)).toBe('INVALID_STAFF_ROLE')

    // Booking nguồn Nhân sự: một nhân viên.
    const booking = await createBooking(actor, { ...base, sourceCode: 'STAFF', referrerIds: [staff.id] }, now)
    expect(booking.referrers).toEqual([{ id: staff.id, kind: 'STAFF', label: 'Bằng - PV' }])

    // Đổi vai: booking cũ giữ nhãn lúc đặt.
    const renamed = await send('patch', `/api/v1/referrers/${staff.id}`, { version: staff.version, staffRole: 'BAR' })
    expect(renamed.status).toBe(200)
    expect((renamed.body as { referrer: { label: string } }).referrer.label).toBe('Bằng - Bar')
    expect((await getBookingById(actor, booking.id)).referrers[0]?.label).toBe('Bằng - PV')

    // Ẩn: không chọn mới được, nhưng booking đang có vẫn sửa được.
    const hidden = await send('patch', `/api/v1/referrers/${staff.id}`, { version: staff.version + 1, isActive: false })
    expect(hidden.status).toBe(200)
    await expect(createBooking(actor, { ...base, sourceCode: 'STAFF', referrerIds: [staff.id] }, now))
      .rejects.toMatchObject({ code: 'REFERRER_INACTIVE' })
    const kept = await updateBooking(actor, booking.id, {
      ...base, partySize: 5, sourceCode: 'STAFF', referrerIds: [staff.id], expectedVersion: booking.version,
    }, now)
    expect(kept.referrers[0]?.label).toBe('Bằng - PV')

    const list = await agent.get('/api/v1/referrers?all=1').set('Origin', env.webOrigin)
    expect((list.body as { referrers: { label: string; isActive: boolean }[] }).referrers)
      .toContainEqual(expect.objectContaining({ label: 'Bằng - Bar', isActive: false }))
    const active = await agent.get('/api/v1/referrers').set('Origin', env.webOrigin)
    expect((active.body as { referrers: { kind: string }[] }).referrers.every((item) => item.kind === 'SHAREHOLDER')).toBe(true)
  })

  it('21/12/2026: cổ đông riêng từng quán — thêm, đổi tên, ẩn qua HTTP, không đụng quán khác và booking cũ', async () => {
    const { agent, csrfToken } = await login('integration_owner')
    const send = (method: 'post' | 'patch', url: string, body: Record<string, unknown>) =>
      agent[method](url).set('Origin', env.webOrigin).set('X-CSRF-Token', csrfToken).send(body)
    const labels = async (venueId: number) => (await listReferrers({ ...actor, venueId })).map((item) => item.label)
    const otherBefore = await labels(otherVenueId)

    const created = await send('post', '/api/v1/referrers', { kind: 'SHAREHOLDER', displayName: ' Mr  Tú ' })
    expect(created.status).toBe(201)
    expect((created.body as { referrer: unknown }).referrer).toMatchObject({
      kind: 'SHAREHOLDER', label: 'Mr Tú', staffRole: null,
    })
    expect(await labels(actor.venueId)).toContain('Mr Tú')
    const again = await send('post', '/api/v1/referrers', { kind: 'SHAREHOLDER', displayName: 'Mr Tú' })
    expect(again.status).toBe(409)
    expect(errorCode(again.body)).toBe('REFERRER_DUPLICATE')
    for (const body of [
      { kind: 'SHAREHOLDER', displayName: 'Mr A', staffRole: 'PV' },
      { kind: 'BOSS', displayName: 'Mr A' },
    ]) expect((await send('post', '/api/v1/referrers', body)).status).toBe(400)

    const viet = (await shareholderIds()).get('Mr Việt')!
    const booking = await createBooking(actor, { ...base, sourceCode: 'SHAREHOLDER', referrerIds: [viet] }, now)
    const url = `/api/v1/referrers/${viet}`
    expect((await send('patch', url, { version: 1, staffRole: 'PV' })).status).toBe(400)
    const renamed = await send('patch', url, { version: 1, displayName: 'Mr X' })
    expect((renamed.body as { referrer: unknown }).referrer).toMatchObject({ label: 'Mr X', staffRole: null, version: 2 })
    expect((await getBookingById(actor, booking.id)).referrers[0]?.label).toBe('Mr Việt')
    expect((await send('patch', url, { version: 2, isActive: false })).status).toBe(200)
    await expect(createBooking(actor, { ...base, sourceCode: 'SHAREHOLDER', referrerIds: [viet] }, now))
      .rejects.toMatchObject({ code: 'REFERRER_INACTIVE' })

    const [foreign] = await databasePool.execute<import('mysql2/promise').RowDataPacket[]>(
      "SELECT id FROM booking_referrers WHERE venue_id = ? AND kind = 'SHAREHOLDER' LIMIT 1", [otherVenueId],
    )
    expect((await send('patch', `/api/v1/referrers/${foreign[0]!.id}`, { version: 1, displayName: 'Mr Y' })).status).toBe(404)
    expect(await labels(otherVenueId)).toEqual(otherBefore)
  })

  it('22/12/2026: Lễ tân thêm, sửa, ẩn được cả cổ đông và nhân viên (migration 0077)', async () => {
    const reception = await login()
    const send = (method: 'post' | 'patch', url: string, body: Record<string, unknown>) =>
      reception.agent[method](url).set('Origin', env.webOrigin).set('X-CSRF-Token', reception.csrfToken).send(body)

    expect((await send('post', '/api/v1/referrers', { kind: 'SHAREHOLDER', displayName: 'Mr Tú' })).status).toBe(201)
    const url = `/api/v1/referrers/${(await shareholderIds()).get('Mr Việt')!}`
    expect((await send('patch', url, { version: 1, displayName: 'Mr X' })).status).toBe(200)
    expect((await send('patch', url, { version: 2, isActive: false })).status).toBe(200)

    const staff = await send('post', '/api/v1/referrers', { kind: 'STAFF', displayName: 'Bằng', staffRole: 'PV' })
    expect(staff.status).toBe(201)
    const staffRow = (staff.body as { referrer: { id: number; version: number } }).referrer
    expect((await send('patch', `/api/v1/referrers/${staffRow.id}`, { version: staffRow.version, staffRole: 'BAR' })).status).toBe(200)
  })

  it('0078: sáu tên của 0068 chỉ còn ở MID9; quán khác giữ tên tự thêm và tên trên booking cũ', async () => {
    const ids = await shareholderIds()
    const booking = await createBooking(
      actor, { ...base, sourceCode: 'SHAREHOLDER', referrerIds: [ids.get('Mr Việt')!] }, now,
    )
    // Lễ tân tự thêm: có người tạo, nên giữ nguyên dù trùng tên gốc.
    await databasePool.execute('UPDATE booking_referrers SET created_by_user_id = ? WHERE id = ?', [actor.userId, ids.get('Mr Nam')!])
    // Đã đổi tên: không còn là tên gốc.
    await databasePool.execute("UPDATE booking_referrers SET display_name = 'Mr Tú' WHERE id = ?", [ids.get('Mr Quang')!])

    const [[venue]] = await databasePool.execute<import('mysql2/promise').RowDataPacket[]>(
      'SELECT code FROM venues WHERE id = ?', [otherVenueId],
    )
    const sql = await readFile(new URL('../database/migrations/0078_shareholders_per_venue.sql', import.meta.url), 'utf8')
    const statements = sql.replace(/^--.*$/gm, '').split(';').map((part) => part.trim()).filter((part) => /^(UPDATE|DELETE)/.test(part))
    expect(statements).toHaveLength(2)
    await databasePool.execute("UPDATE venues SET code = 'MID9' WHERE id = ?", [otherVenueId])
    try {
      for (const statement of statements) await databasePool.query(statement)
    } finally {
      await databasePool.execute('UPDATE venues SET code = ? WHERE id = ?', [venue!.code, otherVenueId])
    }

    expect((await listReferrers({ ...actor, venueId: otherVenueId })).map((item) => item.label))
      .toEqual(['Mr Việt', 'Mr Bình', 'Mr Luân', 'Mr Lee Kung', 'Mr Quang', 'Mr Nam'])
    const own = await listReferrers(actor, { includeInactive: true })
    expect(own.map((item) => `${item.label}:${item.isActive}`).sort())
      .toEqual(['Mr Nam:true', 'Mr Tú:true', 'Mr Việt:false'])
    expect((await getBookingById(actor, booking.id)).referrers[0]?.label).toBe('Mr Việt')
  })

  it('clears the tags when the source changes and requires a shareholder when switching to Cổ đông', async () => {
    const ids = await shareholderIds()
    const booking = await createBooking(
      actor, { ...base, sourceCode: 'SHAREHOLDER', referrerIds: [ids.get('Mr Quang')!] }, now,
    )
    const moved = await updateBooking(actor, booking.id, {
      ...base, sourceCode: 'HOTLINE', expectedVersion: booking.version,
    }, now)
    expect(moved.referrers).toEqual([])
    await expect(updateBooking(actor, booking.id, {
      ...base, sourceCode: 'SHAREHOLDER', expectedVersion: moved.version,
    }, now)).rejects.toMatchObject({ code: 'SHAREHOLDER_REQUIRED' })
  })

  it('carries the tags to the floor claim and prints shareholder names in capitals in the Zalo text', async () => {
    const ids = await shareholderIds()
    await createAndAssignBooking(
      actor,
      { ...base, sourceCode: 'SHAREHOLDER', referrerIds: [ids.get('Mr Việt')!, ids.get('Mr Lee Kung')!], tableIds: [tableId] },
      now,
    )
    const claim = (await getFloorProjection(actor, businessDate, now)).tables
      .find((entry) => Number(entry.tableId) === tableId)?.claim
    expect(claim?.sourceCode).toBe('SHAREHOLDER')
    expect(claim?.iconKeys).toContain('star')
    expect(claim?.referrers.map((item) => item.label)).toEqual(['Mr Việt', 'Mr Lee Kung'])

    const text = formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    expect(text).toContain('(CĐ: MR VIỆT, MR LEE KUNG)')
    expect(text).toContain('⭐️')
  })
})
