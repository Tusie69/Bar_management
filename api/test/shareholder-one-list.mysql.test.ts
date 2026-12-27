/**
 * 22/12/2026 (migration 0079) — trang Cổ đông và form đặt bàn dùng chung một danh sách, riêng từng quán.
 */
import { readFile } from 'node:fs/promises'

import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { createBooking, getBookingById, updateBooking } from '../src/modules/bookings/booking.repository.js'
import { createReferrer, listReferrers, updateReferrer } from '../src/modules/referrers/referrer.repository.js'
import {
  addShareholder, listShareholders, removeShareholder, updateCustomerProfile,
} from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, otherVenueId, resetFixture,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const other = { ...actor, venueId: otherVenueId }
const manage = { canManageShareholders: true }
const diamond = (guestName: string, phoneNumber?: string) => ({
  guestName, partySize: 2, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, sourceCode: 'HOTLINE',
  iconFlags: { isBossTable: false, isDesignated: false, isShareholder: true, isEventGuest: false }, ...(phoneNumber ? { phoneNumber } : {}),
})

async function formNames(who = actor): Promise<string[]> {
  return (await listReferrers(who)).filter((item) => item.kind === 'SHAREHOLDER').map((item) => item.label)
}
async function pageNames(who = actor): Promise<string[]> {
  return (await listShareholders(who)).map((item) => item.name)
}
async function expectBoth(names: string[], who = actor): Promise<void> {
  expect(await formNames(who)).toEqual(names)
  expect(await pageNames(who)).toEqual(names)
}
async function flag(customerId: number): Promise<number> {
  const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT is_shareholder FROM customers WHERE id = ?', [customerId])
  return Number(rows[0]!.is_shareholder)
}

mysqlDescribe('một danh sách cổ đông cho mỗi quán (0079)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('thêm, đổi tên, ẩn ở một chỗ thì chỗ kia đổi theo; quán khác không thấy', async () => {
    const byForm = await createReferrer(actor, { kind: 'SHAREHOLDER', displayName: 'Sếp Hoàng', staffRole: null })
    const byPage = await addShareholder(actor, { name: 'Hưng', phoneNumber: '0901234678' })
    expect(byPage).toMatchObject({ name: 'Hưng', phoneNumber: '+84901234678', isShareholder: true })
    await expectBoth(['Sếp Hoàng', 'Hưng'])
    await expectBoth([], other)

    await updateReferrer(actor, byForm.id, { expectedVersion: byForm.version, displayName: 'Anh Hoàng' }, manage)
    await removeShareholder(actor, byPage.id, byPage.version)
    await expectBoth(['Anh Hoàng'])
    expect(await flag(byPage.customerId!)).toBe(0)

    // Hiện lại trong form thì nhãn 💎 và SĐT trên trang Cổ đông trở lại.
    const hidden = (await listReferrers(actor, { includeInactive: true })).find((item) => item.label === 'Hưng')!
    await updateReferrer(actor, hidden.id, { expectedVersion: hidden.version, isActive: true }, manage)
    expect(await flag(byPage.customerId!)).toBe(1)
    expect((await listShareholders(actor))[1]).toMatchObject({ name: 'Hưng', phoneNumber: '+84901234678' })
  })

  it('thêm SĐT cho cổ đông đang chỉ có tên; trùng tên không SĐT thì báo; tên đang ẩn thì hiện lại', async () => {
    const plain = await addShareholder(actor, { name: 'Mr Bình', phoneNumber: null })
    expect(plain).toMatchObject({ customerId: null, phoneNumber: null, visitCount: 0 })
    await expect(addShareholder(actor, { name: 'Mr Bình', phoneNumber: null })).rejects.toMatchObject({ code: 'REFERRER_DUPLICATE' })
    const withPhone = await addShareholder(actor, { name: 'Mr Bình', phoneNumber: '0901234678' })
    expect(withPhone).toMatchObject({ id: plain.id, phoneNumber: '+84901234678' })
    await removeShareholder(actor, withPhone.id, withPhone.version)
    await expectBoth([])
    expect(await addShareholder(actor, { name: 'Mr Bình', phoneNumber: null })).toMatchObject({ id: plain.id, phoneNumber: '+84901234678' })
    await expectBoth(['Mr Bình'])
  })

  it('booking 💎 tự đưa khách vào danh sách của quán đó, không nhân đôi, không đưa người đã bỏ trở lại khi sửa booking', async () => {
    const first = await createBooking(actor, diamond('Hạnh', '0901234678'), now)
    await createBooking(actor, diamond('Hạnh'), now)
    await expectBoth(['Hạnh'])
    await expectBoth([], other)
    // Khách khác trùng tên, có số riêng: phân biệt bằng 3 số cuối.
    await createBooking(actor, diamond('Hạnh', '0907777888'), now)
    await expectBoth(['Hạnh', 'Hạnh ·888'])

    const listed = (await listShareholders(actor))[0]!
    await removeShareholder(actor, listed.id, listed.version)
    const booking = await getBookingById(actor, first.id)
    await updateBooking(actor, booking.id, { ...diamond('Hạnh'), partySize: 3, expectedVersion: booking.version }, now)
    await expectBoth(['Hạnh ·888'])
  })

  it('đánh dấu / bỏ 💎 và đổi tên ở hồ sơ khách thì danh sách đổi theo', async () => {
    const added = await addShareholder(actor, { name: 'Lan', phoneNumber: '0901234678' })
    const [[row]] = await databasePool.execute<RowDataPacket[]>('SELECT version FROM customers WHERE id = ?', [added.customerId])
    const renamed = await updateCustomerProfile(actor, added.customerId!, { version: Number(row!.version), name: 'Chị Lan', isShareholder: true }, manage)
    await expectBoth(['Chị Lan'])
    const off = await updateCustomerProfile(actor, added.customerId!, { version: renamed.version, name: 'Chị Lan', isShareholder: false }, manage)
    await expectBoth([])
    // Không thể dùng mã hồ sơ của quán này để đánh dấu ở quán khác.
    await expect(updateCustomerProfile(other, added.customerId!, { version: off.version, name: 'Chị Lan', isShareholder: true }, manage))
      .rejects.toMatchObject({ status: 404 })
    await expectBoth([], other)
    await expectBoth([])
  })

  it('không bỏ được nhân viên hay cổ đông quán khác qua trang Cổ đông', async () => {
    const staff = await createReferrer(actor, { kind: 'STAFF', displayName: 'Bằng', staffRole: 'PV' })
    await expect(removeShareholder(actor, staff.id, staff.version)).rejects.toMatchObject({ code: 'REFERRER_NOT_FOUND' })
    const foreign = await addShareholder(other, { name: 'Mr Nam', phoneNumber: null })
    await expect(removeShareholder(actor, foreign.id, foreign.version)).rejects.toMatchObject({ code: 'REFERRER_NOT_FOUND' })
  })

  it('mọi đường sửa danh sách đòi booking.shareholder.manage; Lễ tân có sẵn quyền này (0072, 0077)', async () => {
    const session = await login()
    const send = (method: 'post' | 'patch' | 'delete', path: string, body: object = {}) => session.agent[method](`/api/v1${path}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).send(body)
    const profile = (version: number, name: string, isShareholder: boolean) =>
      send('patch', `/le-tan/khach-hang/${customerId}`, { version, name, isShareholder })
    const added = await send('post', '/le-tan/co-dong', { name: 'Lan', phoneNumber: '0901234678' })
    expect(added.status).toBe(201)
    const { id, version, customerId } = (added.body as { customer: { id: number; version: number; customerId: number } }).customer

    await databasePool.execute(
      `INSERT INTO user_permission_overrides (organization_id, user_id, permission_id, is_enabled)
       SELECT ?, ?, id, 0 FROM permissions WHERE code = 'booking.shareholder.manage'`, [actor.organizationId, actor.userId])
    const [[row]] = await databasePool.execute<RowDataPacket[]>('SELECT version FROM customers WHERE id = ?', [customerId])
    const denied = [
      await send('post', '/le-tan/co-dong', { name: 'Hưng' }),
      await send('delete', `/le-tan/co-dong/${id}?version=${version}`),
      await send('post', '/referrers', { kind: 'SHAREHOLDER', displayName: 'Hưng' }),
      await send('patch', `/referrers/${id}`, { version, isActive: false }),
      await profile(Number(row!.version), 'Lan', false),
    ]
    expect(denied.map((response) => response.status)).toEqual([403, 403, 403, 403, 403])
    await expectBoth(['Lan'])
    // Không đụng 💎 thì vẫn sửa được hồ sơ.
    expect((await profile(Number(row!.version), 'Chị Lan', true)).status).toBe(200)

    await databasePool.execute('DELETE FROM user_permission_overrides')
    expect((await profile(Number(row!.version) + 1, 'Chị Lan', false)).status).toBe(200)
    await expectBoth([])
  })

  it('0079 đưa khách 💎 đang có vào đúng quán, nối vào tên có sẵn, gộp trùng tên', async () => {
    await createReferrer(actor, { kind: 'SHAREHOLDER', displayName: 'Hưng TEST', staffRole: null })
    const customer = async (name: string): Promise<number> => {
      const [result] = await databasePool.execute<ResultSetHeader>(
        'INSERT INTO customers (organization_id, venue_id, display_name, is_shareholder) VALUES (?, ?, ?, 1)', [actor.organizationId, actor.venueId, name])
      return result.insertId
    }
    const hung = await customer('Hưng TEST')
    await databasePool.execute(
      `INSERT INTO operation_log (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, action, entity_type,
         entity_id, changes, reason_code, is_undoable)
       VALUES (?, ?, 'USER', ?, ?, 'CUSTOMER_PROFILE_UPDATED', 'customer', ?, ?, 'MANUAL', 0)`,
      [actor.organizationId, actor.venueId, actor.userId, actor.membershipId, hung,
        JSON.stringify([{ type: 'customer_profile', fields: ['isShareholder'], isShareholder: true }])])
    // Hai booking "Hạnh" ở quán kia, cờ đặt thẳng vào DB như dữ liệu trước 0079.
    for (let index = 0; index < 2; index += 1) {
      const booking = await createBooking(other, { guestName: 'Hạnh', partySize: 2, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, sourceCode: 'HOTLINE' }, now)
      await databasePool.execute('UPDATE reservations SET is_shareholder = 1 WHERE id = ?', [booking.id])
      const [profile] = await databasePool.execute<ResultSetHeader>(
        'INSERT INTO customers (organization_id, venue_id, display_name, is_shareholder) VALUES (?, ?, ?, 1)', [other.organizationId, other.venueId, 'Hạnh'])
      await databasePool.execute('UPDATE reservations SET customer_id = ? WHERE id = ?', [profile.insertId, booking.id])
    }
    const sql = await readFile(new URL('../database/migrations/0079_shareholder_customer_link.sql', import.meta.url), 'utf8')
    const backfill = sql.replace(/^--.*$/gm, '').split(';').map((part) => part.trim()).filter((part) => part.startsWith('INSERT'))
    expect(backfill).toHaveLength(1)
    await databasePool.query(backfill[0]!)

    await expectBoth(['Hưng TEST'])
    expect((await listShareholders(actor))[0]!.customerId).toBe(hung)
    await expectBoth(['Hạnh'], other)
  })
})
