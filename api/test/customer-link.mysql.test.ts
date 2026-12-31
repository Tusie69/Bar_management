/** Yêu cầu 27/12/2026 — mỗi lượt gắn với đúng một khách: chỉ có tên thì để chờ, gắn sau, gắn nhầm chọn lại, danh sách chưa gắn. */
import { randomUUID } from 'node:crypto'

import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date('2030-10-24T19:00:00+07:00'),
}))

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import {
  checkInBooking, createAndAssignBooking, createBooking, createWalkIn, getBookingById, updateBooking, type BookingView,
} from '../src/modules/bookings/booking.repository.js'
import { assignAnonymousVisit, undoAnonymousAssignment } from '../src/modules/visits/customer-history.repository.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { createWaitlistEntry, seatWaitlistEntry } from '../src/modules/waitlist/waitlist.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, login, otherVenueId, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const owner = { ...actor, userId: 9802, membershipId: 9802, portal: 'admin' as const }
const now = new Date(`${businessDate}T19:00:00+07:00`)
const PHONE = '0900000111'
const OTHER_PHONE = '0900000222'
const bookingInput = { guestName: 'Khach thu', partySize: 2, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, sourceCode: 'HOTLINE' }

async function client(username?: string) {
  const session = await login(username)
  const send = (method: 'post' | 'put', path: string, body: object, key: string = randomUUID()) => session.agent[method](`/api/v1${path}`)
    .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', key).send(body)
  return { send, get: (path: string) => session.agent.get(`/api/v1${path}`) }
}

async function customers() {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    'SELECT id, display_name, phone_last3, is_shareholder FROM customers WHERE organization_id = ? ORDER BY id', [actor.organizationId])
  return rows.map((row) => ({ id: Number(row.id), name: row.display_name as string | null, last3: row.phone_last3 as string | null, shareholder: Number(row.is_shareholder) }))
}
const one = async <T>(sql: string, ...values: number[]) => {
  const row = (await databasePool.execute<RowDataPacket[]>(sql, values))[0][0]!
  // Khoá ngoại là BIGINT nên trình điều khiển trả chuỗi.
  for (const key of ['customer_id', 'visit_id']) if (row[key] != null) row[key] = Number(row[key])
  return row as T
}
interface Entry { customer_id: number | null; contact_name: string | null; version: number }
const visitOf = (id: number) => one<Entry>('SELECT customer_id, contact_name, version FROM visits WHERE id = ?', id)
const reservationOf = (id: number) => one<Entry & { visit_id: number | null; phone_last3: string | null; customer_classification: string }>(
  'SELECT customer_id, contact_name, version, visit_id, phone_last3, customer_classification FROM reservations WHERE id = ?', id)

/** Hồ sơ chỉ có tên từ thời quy tắc cũ. */
async function nameOnlyCustomer(name: string, venueId = actor.venueId): Promise<number> {
  const [result] = await databasePool.execute<RowDataPacket[]>(
    'INSERT INTO customers (organization_id, venue_id, display_name, name_search) VALUES (?, ?, ?, LOWER(?))',
    [actor.organizationId, venueId, name, name])
  return Number((result as unknown as { insertId: number }).insertId)
}

async function seatedBooking(extra: object = {}) {
  const booking = await createAndAssignBooking(actor, { ...bookingInput, tableIds: [tableId], ...extra }, now)
  await checkInBooking(actor, booking.id, booking.version, now)
  const visitId = Number((await reservationOf(booking.id)).visit_id)
  return { bookingId: booking.id, visitId, version: (await visitOf(visitId)).version }
}

mysqlDescribe('gắn khách (MySQL)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('hai khách trùng tên, chỉ có tên: không sinh hồ sơ, không tự gộp, nằm trong danh sách chưa gắn', async () => {
    const booking = await createBooking(actor, bookingInput, now)
    const walkIn = await createWalkIn(actor, { partySize: 2, guestName: 'Khach thu', businessDate, tableIds: [tableId] })
    expect(await customers()).toEqual([])
    expect(booking).toMatchObject({ customerId: null, guestName: 'Khach thu', classification: 'UNCLASSIFIED' })
    expect(await visitOf(walkIn.visitId)).toMatchObject({ customer_id: null, contact_name: 'Khach thu' })
    const response = await (await client()).get(`/le-tan/chua-gan-khach?ngay=${businessDate}`)
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    const items = (response.body as { items: { kind: string; id: number }[] }).items
    expect(items.map(({ kind, id }) => [kind, id]).sort()).toEqual([['reservation', booking.id], ['visit', walkIn.visitId]])
  })

  it('chạm khách cũ chưa có số ở đặt bàn và walk-in: số hồ sơ không tăng, O/N theo lịch sử', async () => {
    const id = await nameOnlyCustomer('Khach cu')
    const { send } = await client()
    const first = await send('post', '/bookings/walk-ins', { partySize: 2, businessDate, tableIds: [tableId], guestName: 'Khach cu', customerId: id })
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    const second = await send('post', '/bookings', { ...bookingInput, guestName: 'Khach cu', customerId: id })
    expect(second.body).toMatchObject({ booking: { customerId: id, classification: 'RETURNING' } })
    expect(await customers()).toHaveLength(1)

    const fresh = await nameOnlyCustomer('Khach moi')
    expect((await send('post', '/bookings', { ...bookingInput, customerId: fresh })).body).toMatchObject({ booking: { classification: 'NEW' } })
    expect((await send('post', '/bookings', { ...bookingInput, customerId: fresh, classification: 'UNCLASSIFIED' })).body)
      .toMatchObject({ booking: { classification: 'UNCLASSIFIED' } })
    expect((await send('post', '/bookings', { ...bookingInput, customerId: fresh, classification: 'RETURNING' })).body)
      .toMatchObject({ booking: { classification: 'RETURNING' } })
  })

  it('khách khác quán, đã khoá hoặc số không khớp thì báo lỗi; hồ sơ đã gộp thì đi theo hồ sơ đích', async () => {
    const { send } = await client()
    const foreign = await nameOnlyCustomer('Khach quan khac', otherVenueId)
    expect((await send('post', '/bookings', { ...bookingInput, customerId: foreign })).status).toBe(404)
    const inactive = await nameOnlyCustomer('Khach khoa')
    await databasePool.execute("UPDATE customers SET status = 'ANONYMIZED', anonymized_at = UTC_TIMESTAMP(3), display_name = NULL, name_search = NULL WHERE id = ?", [inactive])
    expect((await send('post', '/bookings', { ...bookingInput, customerId: inactive })).status).toBe(409)

    const a = (await createBooking(actor, { ...bookingInput, phoneNumber: PHONE }, now)).customerId!
    const b = (await createBooking(actor, { ...bookingInput, phoneNumber: OTHER_PHONE }, now)).customerId!
    const mismatch = await send('post', '/bookings', { ...bookingInput, customerId: a, phoneNumber: OTHER_PHONE })
    expect(mismatch.status).toBe(409)
    expect(mismatch.body).toMatchObject({ error: { code: 'CUSTOMER_PHONE_MISMATCH' } })
    await databasePool.execute("UPDATE customers SET status = 'MERGED', merged_into_customer_id = ? WHERE id = ?", [b, a])
    expect((await send('post', '/bookings', { ...bookingInput, customerId: a })).body).toMatchObject({ booking: { customerId: b } })
  })

  it('gắn sau bằng số mới: tạo hồ sơ từ tên và số, booking và lượt cùng đổi, điền O/N', async () => {
    const { bookingId, visitId, version } = await seatedBooking()
    const { send, get } = await client()
    const response = await send('post', `/visits/${visitId}/customer`, { version, phoneNumber: PHONE })
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    const [customer] = await customers()
    expect(customer).toMatchObject({ name: 'Khach thu', last3: '111' })
    expect(response.body).toEqual({ id: visitId, version: version + 1, customer: { id: customer!.id, name: 'Khach thu', phoneLast3: '111' } })
    expect(await visitOf(visitId)).toMatchObject({ customer_id: customer!.id, contact_name: 'Khach thu' })
    expect(await reservationOf(bookingId)).toMatchObject({ customer_id: customer!.id, customer_classification: 'NEW' })
    expect((await get(`/le-tan/chua-gan-khach?ngay=${businessDate}`)).body).toEqual({ items: [] })
  })

  it('gắn bằng số đã có hồ sơ; gắn nhầm thì hỏi xác nhận rồi chỉ chuyển lượt này', async () => {
    const known = (await createBooking(actor, { ...bookingInput, guestName: 'Khach A', phoneNumber: PHONE }, now)).customerId!
    const other = (await createBooking(actor, { ...bookingInput, guestName: 'Khach B', phoneNumber: OTHER_PHONE }, now)).customerId!
    const booking = await createBooking(actor, bookingInput, now)
    const { send } = await client()
    const path = `/bookings/${booking.id}/customer`
    const linked = await send('post', path, { version: booking.version, phoneNumber: PHONE })
    expect(linked.body).toMatchObject({ customer: { id: known } })

    const version = booking.version + 1
    const asked = await send('post', path, { version, customerId: other })
    expect(asked.status).toBe(409)
    expect(asked.body).toMatchObject({ error: { code: 'CUSTOMER_TRANSFER_CONFIRM_REQUIRED', details: { customerId: other } } })
    // Lỗi không mang tên hay số của khách. Bỏ mã khách ra trước khi tìm: mã tự tăng có lúc chứa đúng ba số cuối này.
    expect(JSON.stringify(asked.body).replaceAll(String(other), '')).not.toMatch(/Khach B|222/)
    expect(await reservationOf(booking.id)).toMatchObject({ customer_id: known, version })
    const moved = await send('post', path, { version, customerId: other, confirmTransfer: true })
    expect(moved.status).toBe(200)
    expect(await getBookingById(actor, booking.id)).toMatchObject({ customerId: other, phoneLast3: '222', guestName: 'Khach thu' })
    expect(await customers()).toHaveLength(2)
  })

  it('đang gắn hồ sơ chỉ có tên mà nhập số mới: thêm số vào chính hồ sơ đó; số của người khác thì hỏi', async () => {
    const id = await nameOnlyCustomer('Khach cu')
    const booking = await createBooking(actor, { ...bookingInput, customerId: id }, now)
    const { send } = await client()
    const path = `/bookings/${booking.id}/customer`
    expect((await send('post', path, { version: booking.version, phoneNumber: PHONE })).status).toBe(200)
    expect(await customers()).toMatchObject([{ id, name: 'Khach cu', last3: '111' }])

    const second = await nameOnlyCustomer('Khach cu')
    const next = await createBooking(actor, { ...bookingInput, customerId: second }, now)
    const asked = await send('post', `/bookings/${next.id}/customer`, { version: next.version, phoneNumber: PHONE })
    expect(asked.body).toMatchObject({ error: { code: 'CUSTOMER_TRANSFER_CONFIRM_REQUIRED', details: { customerId: id } } })
    expect((await send('post', `/bookings/${next.id}/customer`, { version: next.version, phoneNumber: PHONE, confirmTransfer: true })).status).toBe(200)
    // Không gộp: hồ sơ chỉ có tên kia còn nguyên.
    expect(await customers()).toHaveLength(2)
    expect((await reservationOf(next.id)).customer_id).toBe(id)
  })

  it('bỏ gắn: lượt giữ tên, không giữ số; lượt đã đóng vẫn gắn được, lượt nhập nhầm thì không', async () => {
    const { bookingId, visitId, version } = await seatedBooking({ guestName: undefined, phoneNumber: PHONE })
    await databasePool.execute("UPDATE customers SET display_name = 'Khach co ho so', name_search = 'khach co ho so' WHERE organization_id = ?", [actor.organizationId])
    const { send } = await client()
    const path = `/visits/${visitId}/customer`
    expect((await send('post', path, { version, customerId: null })).body).toMatchObject({ customer: null })
    expect(await visitOf(visitId)).toMatchObject({ customer_id: null, contact_name: 'Khach co ho so' })
    expect(await reservationOf(bookingId)).toMatchObject({ customer_id: null, phone_last3: null })

    await closeVisit(actor, { visitId, expectedVersion: version + 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    const closed = await visitOf(visitId)
    expect((await send('post', path, { version: closed.version, phoneNumber: PHONE })).status).toBe(200)

    const mistake = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
    await closeVisit(actor, { visitId: mistake.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'ENTRY_ERROR' })
    expect((await send('post', `/visits/${mistake.visitId}/customer`, { version: (await visitOf(mistake.visitId)).version, phoneNumber: PHONE })).body)
      .toMatchObject({ error: { code: 'ENTRY_NOT_LINKABLE' } })
  })

  it('bấm hai lần cùng mã chỉ gắn một lần; phiên bản cũ là 409', async () => {
    const booking = await createBooking(actor, bookingInput, now)
    const { send } = await client()
    const key = randomUUID()
    const body = { version: booking.version, phoneNumber: PHONE }
    const responses = [await send('post', `/bookings/${booking.id}/customer`, body, key), await send('post', `/bookings/${booking.id}/customer`, body, key)]
    expect(responses.map((response) => response.status)).toEqual([200, 200])
    expect(responses[1]!.body).toEqual(responses[0]!.body)
    expect((await reservationOf(booking.id)).version).toBe(booking.version + 1)
    expect((await send('post', `/bookings/${booking.id}/customer`, { ...body, customerId: undefined })).body).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
  })

  it('mục chờ đã vào bàn đi theo; lựa chọn O/N bằng tay không bị ghi đè', async () => {
    const entry = await createWaitlistEntry(actor, { guestName: 'Khach cho', partySize: 2, businessDate, contactChannel: 'IN_PERSON' }, now)
    const seated = await seatWaitlistEntry(actor, { entryId: entry.id, expectedVersion: entry.version, tableIds: [tableId], arrived: true }, now)
    const visitId = seated.entry.visitId!
    const { send } = await client()
    expect((await send('post', `/visits/${visitId}/customer`, { version: (await visitOf(visitId)).version, phoneNumber: PHONE })).status).toBe(200)
    const [customer] = await customers()
    expect(await one('SELECT customer_id FROM waitlist_entries WHERE id = ?', entry.id)).toEqual({ customer_id: customer!.id })

    const booking = await createBooking(actor, { ...bookingInput, classification: 'NEW' }, now)
    await send('post', `/bookings/${booking.id}/customer`, { version: booking.version, customerId: customer!.id })
    expect(await reservationOf(booking.id)).toMatchObject({ customer_id: customer!.id, customer_classification: 'NEW' })
  })

  it('booking 💎 chỉ có tên: gắn khách mới bật nhãn cổ đông của hồ sơ', async () => {
    const booking = await createBooking(actor, { ...bookingInput, iconFlags: { isShareholder: true } } as never, now)
    expect(await customers()).toEqual([])
    const { send } = await client()
    expect((await send('post', `/bookings/${booking.id}/customer`, { version: booking.version, phoneNumber: PHONE })).status).toBe(200)
    expect(await customers()).toMatchObject([{ shareholder: 1 }])
  })

  it('sửa booking: chỉ sửa tên thì giữ khách đã gắn, bỏ gắn hoặc đổi khách theo đúng lệnh', async () => {
    const id = await nameOnlyCustomer('Khach cu')
    const other = await nameOnlyCustomer('Khach khac')
    let current = await createBooking(actor, { ...bookingInput, customerId: id }, now)
    const { send } = await client()
    const put = async (body: object) => {
      const response = await send('put', `/bookings/${current.id}`, { ...bookingInput, version: current.version, ...body })
      expect(response.status, JSON.stringify(response.body)).toBe(200)
      current = (response.body as { booking: BookingView }).booking
    }
    await put({ guestName: 'Ten moi' })
    expect(current).toMatchObject({ customerId: id, guestName: 'Ten moi' })
    await put({ guestName: 'Ten moi', customerId: other })
    expect(current.customerId).toBe(other)
    await put({ guestName: 'Ten moi', customerId: null })
    expect(current.customerId).toBeNull()
    await put({ guestName: 'Ten khac nua' })
    expect(current.customerId).toBeNull()
    expect(await customers()).toHaveLength(2)
    // Repository dùng chung cho đường không qua HTTP.
    const direct = await updateBooking(actor, current.id, { ...bookingInput, guestName: 'Ten khac nua', phoneNumber: PHONE, expectedVersion: current.version }, now)
    expect(direct.phoneLast3).toBe('111')
    expect(direct.customerId).not.toBeNull()
  })

  it('danh sách chưa gắn: lượt có tên lên trước, tìm tên không dấu, bỏ lượt nhập nhầm', async () => {
    const anonymous = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
    await closeVisit(actor, { visitId: anonymous.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    const mistake = await createWalkIn(actor, { partySize: 2, guestName: 'Nhap nham', businessDate, tableIds: [tableId] })
    await closeVisit(actor, { visitId: mistake.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'ENTRY_ERROR' })
    const named = await createWalkIn(actor, { partySize: 2, guestName: 'Đặng Thử', businessDate, tableIds: [tableId] })
    const booking = await createBooking(actor, { ...bookingInput, guestName: 'Đặng Mẫu' }, now)
    const { get } = await client()
    const list = async (query: string) => ((await get(`/le-tan/chua-gan-khach?${query}`)).body as { items: { id: number; guestName: string | null; status: string; tableCodes: string[] }[] }).items
    const day = await list(`ngay=${businessDate}`)
    expect(day).toHaveLength(3)
    expect(day.at(-1)).toMatchObject({ id: anonymous.visitId, guestName: null, status: 'CLOSED', tableCodes: ['A1'] })
    expect((await list('q=dang')).map((item) => [item.id, item.status]).sort()).toEqual([[booking.id, 'BOOKED'], [named.visitId, 'SEATED']].sort())
    expect(await list('q=dang&ngay=2030-10-01')).toEqual([])
    expect((await get('/le-tan/chua-gan-khach')).status).toBe(422)
  })

  it('quyền: thiếu quyền thì 403', async () => {
    const booking = await createBooking(actor, bookingInput, now)
    const { send } = await client('integration_care')
    expect((await send('post', `/bookings/${booking.id}/customer`, { version: booking.version, phoneNumber: PHONE })).status).toBe(403)
  })

  it('màn Admin gán lượt: booking của lượt đi cùng, hoàn tác thì cả hai về chưa gắn', async () => {
    const { bookingId, visitId, version } = await seatedBooking()
    const assigned = await assignAnonymousVisit(owner, { visitId, version, phone: PHONE, displayName: 'Khach thu' })
    expect((await reservationOf(bookingId)).customer_id).toBe(assigned.customer.id)
    await undoAnonymousAssignment(owner, { visitId, version: assigned.version, operationId: assigned.undo.operationId })
    expect((await reservationOf(bookingId)).customer_id).toBeNull()
    expect((await visitOf(visitId)).customer_id).toBeNull()
  })
})
