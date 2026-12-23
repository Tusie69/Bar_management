/**
 * Yêu cầu 12/12/2026 — Lễ tân sửa hồ sơ khách cũ ở màn Tìm khách, và khách cổ đông.
 *
 * - PATCH /api/v1/le-tan/khach-hang/:id sửa tên, SĐT, cờ cổ đông; chặn ghi đè bằng version.
 * - SĐT mới đã thuộc hồ sơ khác: 409, không đổi gì.
 * - Booking chọn "Cổ đông" (iconKeys `shareholder`) lưu cờ trên booking và bật cờ trên hồ sơ khách.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { normalizeSearchText } from '../src/lib/search-text.js'
import { createBooking, getBookingById, updateBooking } from '../src/modules/bookings/booking.repository.js'
import { protectPhoneNumber } from '../src/modules/bookings/phone-security.js'
import { actor, clearFixture, initializeFixture, login, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test'
  ? describe
  : describe.skip

const keys = () => ({
  activeEncryptionKeyId: env.phone.activeEncryptionKeyId!, activeHmacKeyId: env.phone.activeHmacKeyId!,
  encryptionKeys: env.phone.encryptionKeys, hmacKeys: env.phone.hmacKeys,
})

async function customer(name: string | null, phone?: string): Promise<number> {
  const guarded = phone ? protectPhoneNumber(phone, keys()) : null
  const [result] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO customers (organization_id, venue_id, display_name, name_search, phone_ciphertext, phone_key_id,
      phone_hmac, phone_hmac_key_id, phone_last3) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, name, name ? normalizeSearchText(name) : null, guarded?.ciphertext ?? null,
      guarded?.encryptionKeyId ?? null, guarded?.hmac ?? null, guarded?.hmacKeyId ?? null, guarded?.last3 ?? null],
  )
  return result.insertId
}

async function profile(id: number): Promise<RowDataPacket> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    'SELECT display_name, name_search, phone_last3, is_shareholder, version FROM customers WHERE id = ?',
    [id],
  )
  return rows[0]!
}

interface ErrorBody { error: { code: string } }
interface CustomerBody { customer: { id: number; name: string; phoneNumber: string | null; isShareholder: boolean; version: number } }

mysqlDescribe('Lễ tân sửa hồ sơ khách + khách cổ đông (gam21_platform_it_test only)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('sửa tên, SĐT và đánh dấu cổ đông; tra cứu thấy ngay; có nhật ký không chứa SĐT', async () => {
    const id = await customer('Anh Tung', '0901234678')
    const session = await login('integration_reception')
    const saved = await session.agent.patch(`/api/v1/le-tan/khach-hang/${id}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken)
      .send({ version: 1, name: 'Anh Tùng VIP', phoneNumber: '0909 000 111', isShareholder: true })
      .expect(200)
    expect((saved.body as CustomerBody).customer).toMatchObject({
      id, name: 'Anh Tùng VIP', phoneNumber: '+84909000111', isShareholder: true, version: 2,
    })
    expect(await profile(id)).toMatchObject({ display_name: 'Anh Tùng VIP', name_search: 'anh tung vip', phone_last3: '111', is_shareholder: 1 })

    const search = await session.agent.get('/api/v1/le-tan/khach-hang?q=0909000111').expect(200)
    expect((search.body as { items: { id: number; isShareholder: boolean }[] }).items).toEqual([
      expect.objectContaining({ id, isShareholder: true }),
    ])

    const [audit] = await databasePool.execute<RowDataPacket[]>(
      `SELECT changes FROM operation_log WHERE action = 'CUSTOMER_PROFILE_UPDATED' AND entity_id = ?`, [id],
    )
    expect(audit).toHaveLength(1)
    const changes = JSON.stringify(audit[0]!.changes)
    expect(changes).toContain('phoneNumber')
    expect(changes).not.toContain('909000111')
  })

  it('không gửi phoneNumber thì giữ số cũ; bỏ cổ đông được', async () => {
    const id = await customer('Chi Hoa', '0912345111')
    await databasePool.execute('UPDATE customers SET is_shareholder = 1 WHERE id = ?', [id])
    const session = await login('integration_reception')
    const saved = await session.agent.patch(`/api/v1/le-tan/khach-hang/${id}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken)
      .send({ version: 1, name: 'Chị Hoa', isShareholder: false })
      .expect(200)
    expect((saved.body as CustomerBody).customer).toMatchObject({ phoneNumber: '+84912345111', isShareholder: false })
  })

  it('từ chối version cũ, SĐT đã thuộc khách khác, và hồ sơ không còn tên lẫn SĐT', async () => {
    const id = await customer('Anh Nam', '0901111222')
    await customer('Chi Lan', '0903333444')
    const session = await login('integration_reception')
    const patch = (body: object) => session.agent.patch(`/api/v1/le-tan/khach-hang/${id}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).send(body)

    const code = (response: { body: unknown }) => (response.body as ErrorBody).error.code
    expect(code(await patch({ version: 7, name: 'X', isShareholder: false }))).toBe('CUSTOMER_VERSION_CONFLICT')
    const taken = await patch({ version: 1, name: 'Anh Nam', phoneNumber: '0903333444', isShareholder: false })
    expect([taken.status, code(taken)]).toEqual([409, 'CUSTOMER_PHONE_TAKEN'])
    const empty = await patch({ version: 1, name: '  ', phoneNumber: null, isShareholder: false })
    expect([empty.status, code(empty)]).toEqual([400, 'CUSTOMER_CONTACT_REQUIRED'])
    expect(await profile(id)).toMatchObject({ display_name: 'Anh Nam', phone_last3: '222', version: 1 })
  })

  it('thiếu CSRF thì bị chặn', async () => {
    const id = await customer('Anh Nam')
    const session = await login('integration_reception')
    const response = await session.agent.patch(`/api/v1/le-tan/khach-hang/${id}`)
      .set('Origin', env.webOrigin).send({ version: 1, name: 'Y', isShareholder: false })
    expect(response.status).toBe(403)
  })

  it('booking chọn Cổ đông: lưu cờ trên booking và bật cờ trên hồ sơ khách', async () => {
    const booking = await createBooking(actor, {
      guestName: 'Ong Co Dong', phoneNumber: '0907777888', partySize: 2,
      expectedAt: '2030-10-24T21:00:00+07:00', businessDate: '2030-10-24', sourceCode: 'HOTLINE',
      iconFlags: { isBossTable: false, isDesignated: false, isShareholder: true, isEventGuest: false },
    })
    expect(booking.iconKeys).toEqual(['shareholder'])
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      'SELECT c.is_shareholder FROM reservations r JOIN customers c ON c.id = r.customer_id WHERE r.id = ?', [booking.id],
    )
    expect(rows[0]!.is_shareholder).toBe(1)

    // Bỏ chọn trên booking không tắt cờ hồ sơ: đó là việc của màn sửa hồ sơ.
    const current = await getBookingById(actor, booking.id)
    const updated = await updateBooking(actor, booking.id, {
      guestName: 'Ong Co Dong', partySize: 2, expectedAt: '2030-10-24T21:00:00+07:00',
      businessDate: '2030-10-24', sourceCode: 'HOTLINE', expectedVersion: current.version,
      iconFlags: { isBossTable: true, isDesignated: false, isShareholder: false, isEventGuest: false },
    })
    expect(updated.iconKeys).toEqual(['star'])
    const [after] = await databasePool.execute<RowDataPacket[]>(
      'SELECT c.is_shareholder FROM reservations r JOIN customers c ON c.id = r.customer_id WHERE r.id = ?', [booking.id],
    )
    expect(after[0]!.is_shareholder).toBe(1)
  })
})
