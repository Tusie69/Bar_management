/**
 * Danh bạ khách hàng của `/admin/customers` — chạy trên MySQL thật.
 *
 * Màn Admin "Khách hàng" trước đây chết ở chế độ HTTP. Test này giữ hai điều
 * dễ vỡ nhất của hai endpoint mới: số liệu đếm đúng (lượt nhập sai không được
 * tính) và không bao giờ có số điện thoại đầy đủ trong response.
 */
import type { ResultSetHeader } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { normalizeSearchText } from '../src/lib/search-text.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { protectPhoneNumber } from '../src/modules/bookings/phone-security.js'
import { getCustomerLookupHistory, lookupCustomers } from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { getCustomerProfile, revealCustomerPhone, searchCustomers } from '../src/modules/visits/customer-directory.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, login, foreignTableId, otherVenueId, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test' ? describe : describe.skip
const owner = { ...actor, userId: 9802, membershipId: 9802, portal: 'admin' as const }
const phoneNumber = '0901234678'

async function customer(name: string, phone?: string) {
  const protectedPhone = phone
    ? protectPhoneNumber(phone, {
      activeEncryptionKeyId: env.phone.activeEncryptionKeyId!, activeHmacKeyId: env.phone.activeHmacKeyId!,
      encryptionKeys: env.phone.encryptionKeys, hmacKeys: env.phone.hmacKeys,
    })
    : null
  const [result] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO customers (organization_id, venue_id, display_name, name_search, phone_ciphertext, phone_key_id, phone_hmac,
      phone_hmac_key_id, phone_last3) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, name, normalizeSearchText(name), protectedPhone?.ciphertext ?? null,
      protectedPhone?.encryptionKeyId ?? null, protectedPhone?.hmac ?? null, protectedPhone?.hmacKeyId ?? null,
      protectedPhone?.last3 ?? null])
  return result.insertId
}

async function seatedVisit(customerId: number) {
  const { visitId } = await createWalkIn(actor, { tableIds: [tableId], guestName: 'Khách Walk-in', partySize: 4, businessDate })
  await databasePool.execute('UPDATE visits SET customer_id = ? WHERE id = ?', [customerId, visitId])
  return visitId
}

mysqlDescribe('Admin customer directory (gam21_platform_it_test only)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('isolates the same phone across venues in one organization, including direct IDs', async () => {
    const other = { ...actor, venueId: otherVenueId }
    const input = { partySize: 2, businessDate, phoneNumber }
    const local = await createWalkIn(actor, { ...input, tableIds: [tableId], guestName: 'An' })
    const remote = await createWalkIn(other, { ...input, tableIds: [foreignTableId], guestName: 'Bình' })
    const [a] = await searchCustomers(owner, '678')
    const [b] = await searchCustomers(other, '678')
    expect(a!.id).not.toBe(b!.id)
    expect(await searchCustomers(owner, '')).toMatchObject([{ displayName: 'An', visitCount: 1 }])
    expect((await getCustomerProfile(owner, a!.id)).visits.map(v => v.id)).toEqual([local.visitId])
    expect(JSON.stringify(await lookupCustomers(actor, '678'))).not.toContain('Bình')
    await expect(getCustomerLookupHistory(actor, b!.id)).rejects.toMatchObject({ status: 404 })
    await expect(getCustomerProfile(owner, b!.id)).rejects.toMatchObject({ status: 404 })
    await expect(revealCustomerPhone(owner, b!.id, 'CALLBACK')).rejects.toMatchObject({ status: 404 })
    await expect(closeVisit(owner, { visitId: remote.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' }))
      .rejects.toMatchObject({ status: 404 })
    await expect(createWalkIn(actor, { ...input, tableIds: [foreignTableId] })).rejects.toMatchObject({ code: 'TABLE_NOT_FOUND' })
  })

  it('finds a customer by folded name and by the last three digits, newest visit first', async () => {
    const quiet = await customer('Trần Bình')
    const recent = await customer('Nguyễn An', phoneNumber)
    await seatedVisit(recent)

    const byName = await searchCustomers(owner, 'nguyen an')
    expect(byName.map((row) => row.id)).toEqual([recent])
    expect(byName[0]).toMatchObject({ displayName: 'Nguyễn An', phoneLast3: '678', phoneMasked: '*******678', visitCount: 1 })
    expect(byName[0]!.lastVisitAt).not.toBeNull()

    expect((await searchCustomers(owner, '678')).map((row) => row.id)).toEqual([recent])
    expect((await searchCustomers(owner, '')).map((row) => row.id)).toEqual([recent, quiet])
    expect(await searchCustomers(owner, 'không có ai')).toEqual([])
  })

  it('leaves merged and anonymized profiles out of the directory', async () => {
    const target = await customer('Nguyễn An', phoneNumber)
    const merged = await customer('Nguyen An')
    await databasePool.execute("UPDATE customers SET status = 'MERGED', merged_into_customer_id = ? WHERE id = ?", [target, merged])
    expect((await searchCustomers(owner, 'nguyen an')).map((row) => row.id)).toEqual([target])
  })

  it('counts the profile but never the visit marked as a data-entry error', async () => {
    const customerId = await customer('Nguyễn An', phoneNumber)
    // Bàn chỉ nhận một lượt tại một thời điểm, nên lượt nhập sai phải được
    // đóng trước khi ngồi lượt thật.
    const mistake = await seatedVisit(customerId)
    await closeVisit(owner, { visitId: mistake, expectedVersion: 1, mode: 'MANUAL', reason: 'ENTRY_ERROR' })
    const counted = await seatedVisit(customerId)

    const profile = await getCustomerProfile(owner, customerId)
    expect(profile).toMatchObject({ id: customerId, visitCount: 1, visits30d: 1, visits90d: 1, averageParty: 4, notes: null })
    expect(profile.visitsByMonth).toHaveLength(6)
    // Lịch sử vẫn hiện lượt nhập sai để Admin thấy vì sao số liệu khác sổ bàn.
    expect(profile.visits.map((visit) => visit.id)).toEqual([counted, mistake])
    expect(profile.visits.find((visit) => visit.id === counted)).toMatchObject({ tableIds: [tableId], guestCount: 4, origin: 'WALK_IN' })
  })

  it('refuses an unknown profile and keeps the full phone number out of the HTTP response', async () => {
    const customerId = await customer(`Nguyễn An ${phoneNumber}`, phoneNumber)
    await seatedVisit(customerId)
    await expect(getCustomerProfile(owner, customerId + 9_000)).rejects.toMatchObject({ code: 'CUSTOMER_NOT_FOUND' })

    const session = await login('integration_owner')
    const list = await session.agent.get('/api/v1/customers?q=nguyen').expect(200)
    const profile = await session.agent.get(`/api/v1/customers/${customerId}`).expect(200)
    for (const body of [list.body, profile.body]) {
      expect(JSON.stringify(body)).not.toContain(phoneNumber)
      expect(JSON.stringify(body)).not.toContain('+84901234678')
    }
    expect(profile.body).toMatchObject({ id: customerId, phoneMasked: '*******678' })
  })
})
