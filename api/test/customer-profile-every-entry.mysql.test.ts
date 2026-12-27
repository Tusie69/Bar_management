/**
 * Khi nào thông tin Lễ tân nhập thành hồ sơ khách (yêu cầu 11/12/2026, đổi ngày 27/12/2026):
 *   có SĐT       -> tìm hoặc tạo hồ sơ theo SĐT
 *   chỉ có tên   -> không tạo hồ sơ, tên nằm ở lượt, chờ Lễ tân gắn khách (`customer-link.mysql.test.ts`)
 * Giờ vào/ra quán cùng ngày tháng phải lưu trong database và tra cứu được.
 */
import { readFileSync } from 'node:fs'

import { createConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { normalizeSearchText } from '../src/lib/search-text.js'
import { createBooking, createWalkIn, updateBooking } from '../src/modules/bookings/booking.repository.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import {
  getCustomerLookupHistory, lookupCustomers,
} from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import { createWaitlistEntry } from '../src/modules/waitlist/waitlist.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test'
  ? describe
  : describe.skip

const owner = { ...actor, userId: 9802, membershipId: 9802, portal: 'admin' as const }
const now = new Date(`${businessDate}T19:00:00+07:00`)
const PHONE = '0901234444'

function bookingInput(extra: Record<string, unknown> = {}) {
  return {
    partySize: 2,
    expectedAt: `${businessDate}T21:00:00+07:00`,
    businessDate,
    sourceCode: 'HOTLINE',
    ...extra,
  }
}

interface CustomerRow extends RowDataPacket {
  id: number
  display_name: string | null
  phone_last3: string | null
}

async function customers(): Promise<CustomerRow[]> {
  const [rows] = await databasePool.execute<CustomerRow[]>(
    'SELECT id, display_name, phone_last3 FROM customers WHERE organization_id = ? ORDER BY id',
    [actor.organizationId],
  )
  return rows.map((row) => ({ ...row, id: Number(row.id) }))
}

async function reservationCustomer(id: number): Promise<number | null> {
  const [rows] = await databasePool.execute<(RowDataPacket & { customer_id: number | null })[]>(
    'SELECT customer_id FROM reservations WHERE id = ?', [id],
  )
  const value = rows[0]?.customer_id
  return value === null || value === undefined ? null : Number(value)
}

async function visitRow(id: number) {
  const [rows] = await databasePool.execute<(RowDataPacket & { customer_id: number | null; contact_name: string | null })[]>(
    'SELECT customer_id, contact_name FROM visits WHERE id = ?', [id],
  )
  const row = rows[0]!
  return { customer_id: row.customer_id === null ? null : Number(row.customer_id), contact_name: row.contact_name }
}

/** Hồ sơ chỉ có tên từ thời quy tắc 11/12: vẫn được giữ và vẫn dùng được. */
async function nameOnlyCustomer(name: string): Promise<number> {
  const [created] = await databasePool.execute<ResultSetHeader>(
    'INSERT INTO customers (organization_id, venue_id, display_name, name_search) VALUES (?, ?, ?, ?)',
    [actor.organizationId, actor.venueId, name, normalizeSearchText(name)])
  return created.insertId
}

mysqlDescribe('hồ sơ khách cho mọi thông tin Lễ tân nhập', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('đặt bàn có tên + SĐT tạo hồ sơ đủ tên và SĐT, tra được theo tên và 3 số cuối', async () => {
    const booking = await createBooking(actor, bookingInput({ guestName: 'Anh Tùng', phoneNumber: PHONE }), now)
    const customerId = await reservationCustomer(booking.id)
    expect(customerId).not.toBeNull()
    expect(await customers()).toMatchObject([{ id: customerId, display_name: 'Anh Tùng', phone_last3: '444' }])
    // Tên trên booking vẫn hiển thị như cũ.
    expect(booking.guestName).toBe('Anh Tùng')

    const byName = await lookupCustomers(actor, 'tung')
    expect(byName.items.map((item) => item.id)).toEqual([customerId])
    expect(byName.items[0]).toMatchObject({ name: 'Anh Tùng', phoneNumber: '+84901234444' })
    const byLast3 = await lookupCustomers(actor, '444')
    expect(byLast3.items.map((item) => item.id)).toEqual([customerId])
  })

  it('đặt bàn chỉ có tên: không tạo hồ sơ, tên nằm trên booking', async () => {
    const booking = await createBooking(actor, bookingInput({ guestName: 'Chị Lan' }), now)
    expect(await reservationCustomer(booking.id)).toBeNull()
    expect(booking.guestName).toBe('Chị Lan')
    expect(await customers()).toEqual([])
  })

  it('không tự gắn vào hồ sơ trùng tên đã có', async () => {
    await createBooking(actor, bookingInput({ guestName: 'Chị Lan', phoneNumber: PHONE }), now)
    const second = await createBooking(actor, bookingInput({
      guestName: 'Chị Lan', expectedAt: `${businessDate}T22:00:00+07:00`,
    }), now)
    expect(await reservationCustomer(second.id)).toBeNull()
    expect(await customers()).toHaveLength(1)
  })

  it('SĐT là khoá: booking chỉ SĐT rồi booking tên + cùng SĐT dùng chung hồ sơ và điền tên', async () => {
    const first = await createBooking(actor, bookingInput({ phoneNumber: PHONE }), now)
    const second = await createBooking(actor, bookingInput({
      guestName: 'Anh Tùng', phoneNumber: PHONE, expectedAt: `${businessDate}T22:00:00+07:00`,
    }), now)
    const firstCustomer = await reservationCustomer(first.id)
    expect(await reservationCustomer(second.id)).toBe(firstCustomer)
    expect(await customers()).toMatchObject([{ id: firstCustomer, display_name: 'Anh Tùng' }])
  })

  it('không ghi đè tên đã có của hồ sơ theo SĐT', async () => {
    await createBooking(actor, bookingInput({ guestName: 'Anh Tùng', phoneNumber: PHONE }), now)
    const other = await createBooking(actor, bookingInput({
      guestName: 'Người nhà anh Tùng', phoneNumber: PHONE, expectedAt: `${businessDate}T22:00:00+07:00`,
    }), now)
    expect((await customers()).map((row) => row.display_name)).toEqual(['Anh Tùng'])
    // Tên của từng booking vẫn là tên Lễ tân gõ.
    expect(other.guestName).toBe('Người nhà anh Tùng')
  })

  it('sửa tên booking đang gắn hồ sơ chỉ-tên đổi tên hồ sơ của nó, không sinh hồ sơ mới', async () => {
    const booking = await createBooking(actor, bookingInput({ guestName: 'Chị Lan', customerId: await nameOnlyCustomer('Chị Lan') }), now)
    await updateBooking(actor, booking.id, { ...bookingInput({ guestName: 'Chị Lan Anh' }), expectedVersion: booking.version }, now)
    const rows = await customers()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.display_name).toBe('Chị Lan Anh')
    expect(await reservationCustomer(booking.id)).toBe(rows[0]?.id)
  })

  it('thêm SĐT vào booking chỉ-tên tạo hồ sơ theo SĐT', async () => {
    const booking = await createBooking(actor, bookingInput({ guestName: 'Chị Lan' }), now)
    await updateBooking(actor, booking.id, {
      ...bookingInput({ guestName: 'Chị Lan', phoneNumber: PHONE }), expectedVersion: booking.version,
    }, now)
    const linked = await reservationCustomer(booking.id)
    const [row] = await databasePool.execute<CustomerRow[]>('SELECT id, display_name, phone_last3 FROM customers WHERE id = ?', [linked])
    expect(row[0]).toMatchObject({ display_name: 'Chị Lan', phone_last3: '444' })
  })

  it('walk-in chỉ có tên không tạo hồ sơ; walk-in chỉ SĐT không gắn tên mặc định "Khách Walk-in"', async () => {
    const named = await createWalkIn(actor, { tableIds: [tableId], guestName: 'Anh Bảo', partySize: 2, businessDate })
    const namedVisit = await visitRow(named.visitId)
    expect(namedVisit.customer_id).toBeNull()
    expect(namedVisit.contact_name).toBe('Anh Bảo')
    await closeVisit(owner, { visitId: named.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })

    const phoneOnly = await createWalkIn(actor, { tableIds: [tableId], phoneNumber: PHONE, partySize: 2, businessDate })
    const phoneVisit = await visitRow(phoneOnly.visitId)
    expect(phoneVisit.customer_id).not.toBeNull()
    expect(phoneVisit.contact_name).toBeNull()
    const rows = await customers()
    expect(rows.find((row) => row.id === phoneVisit.customer_id)?.display_name).toBeNull()
  })

  it('walk-in không tên, không SĐT thì không tạo hồ sơ', async () => {
    const anonymous = await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate })
    expect((await visitRow(anonymous.visitId)).customer_id).toBeNull()
    expect(await customers()).toHaveLength(0)
  })

  it('khách chờ chỉ có tên không tạo hồ sơ', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Anh Minh', partySize: 3, businessDate, contactChannel: 'IN_PERSON',
    }, now)
    expect(entry.guestName).toBe('Anh Minh')
    expect(await customers()).toEqual([])
  })
})

mysqlDescribe('giờ vào/ra quán và tra cứu theo ngày', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('lịch sử trả giờ vào, giờ ra và lý do ra của lượt đến', async () => {
    const { visitId } = await createWalkIn(actor, {
      tableIds: [tableId], guestName: 'Anh Bảo', customerId: await nameOnlyCustomer('Anh Bảo'), partySize: 2, businessDate,
    })
    const customerId = (await visitRow(visitId)).customer_id!

    const seated = await getCustomerLookupHistory(actor, customerId)
    expect(seated.history).toMatchObject([{ kind: 'VISIT', id: visitId, businessDate, leftAt: null, leftReason: null }])

    await closeVisit(owner, { visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    const [stored] = await databasePool.execute<(RowDataPacket & { started_at: Date; ended_at: Date })[]>(
      'SELECT started_at, ended_at FROM visits WHERE id = ?', [visitId],
    )
    const left = await getCustomerLookupHistory(actor, customerId)
    const entry = left.history[0]!
    expect(entry.occurredAt).toBe(stored[0]!.started_at.toISOString())
    expect(entry.leftAt).toBe(stored[0]!.ended_at.toISOString())
    expect(entry.leftReason).toBe('GUEST_LEFT')
  })

  it('tra theo ngày trả khách tới hoặc đặt trong ngày đó, kể cả không có từ khoá', async () => {
    const { visitId } = await createWalkIn(actor, {
      tableIds: [tableId], guestName: 'Anh Bảo', customerId: await nameOnlyCustomer('Anh Bảo'), partySize: 2, businessDate,
    })
    const visitor = (await visitRow(visitId)).customer_id
    const booking = await createBooking(actor, bookingInput({ guestName: 'Chị Lan', customerId: await nameOnlyCustomer('Chị Lan') }), now)
    const booker = await reservationCustomer(booking.id)

    const sameDay = await lookupCustomers(actor, '', 1, businessDate)
    expect(sameDay.items.map((item) => item.id).sort()).toEqual([visitor, booker].sort())
    const sameDayByName = await lookupCustomers(actor, 'lan', 1, businessDate)
    expect(sameDayByName.items.map((item) => item.id)).toEqual([booker])
    const otherDay = await lookupCustomers(actor, '', 1, '2030-10-01')
    expect(otherDay.items).toEqual([])
  })

  it('từ chối ngày sai định dạng và tra rỗng cả từ khoá lẫn ngày', async () => {
    await expect(lookupCustomers(actor, '', 1, '2030-02-30')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(lookupCustomers(actor, '', 1)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })
})

/**
 * Phần `migrate:up` của migration 0058, chạy y như runner chạy.
 *
 * 0058 luôn chạy trước 0081, khi hồ sơ khách chưa có `venue_id` bắt buộc. Nới cột trong lúc chạy lại, rồi gắn quán và
 * siết lại như 0081 để phần tra cứu theo quán đọc được.
 */
async function runBackfillMigration(): Promise<void> {
  const sql = readFileSync(new URL('../database/migrations/0058_customer_profiles_for_every_entry.sql', import.meta.url), 'utf8')
  const up = sql.split('-- migrate:down')[0]!
  const connection = await createConnection({
    host: env.database.host, port: env.database.port, user: env.database.user,
    password: env.database.password, database: env.database.name, multipleStatements: true,
  })
  try {
    // Cột nằm trong khoá ngoại nên MySQL chỉ cho nới khi tắt kiểm khoá ngoại; chỉ ảnh hưởng kết nối này.
    await connection.query('SET foreign_key_checks = 0')
    await connection.query('ALTER TABLE customers MODIFY venue_id BIGINT UNSIGNED NULL')
    try {
      await connection.query(up)
    } finally {
      await connection.execute('UPDATE customers SET venue_id = ? WHERE organization_id = ? AND venue_id IS NULL',
        [actor.venueId, actor.organizationId])
      await connection.query('ALTER TABLE customers MODIFY venue_id BIGINT UNSIGNED NOT NULL DEFAULT (organization_id)')
    }
  } finally {
    await connection.end()
  }
}

mysqlDescribe('migration 0081 hồ sơ khách theo quán', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('bản API cũ không gửi venue_id vẫn lưu được khách, để lùi code sau migration không làm hỏng đặt bàn', async () => {
    await databasePool.execute(
      "INSERT INTO customers (organization_id, display_name, name_search) VALUES (?, 'Khách bản cũ', 'khach ban cu')",
      [actor.organizationId],
    )
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      "SELECT venue_id FROM customers WHERE name_search = 'khach ban cu'",
    )
    expect(rows.map((row) => Number(row.venue_id))).toEqual([actor.venueId])
  })

  it('chặn quán không tồn tại kể cả khi khách không có số điện thoại', async () => {
    await expect(databasePool.execute(
      "INSERT INTO customers (organization_id, venue_id, display_name, name_search) VALUES (?, 999999, 'Sai quán', 'sai quan')",
      [actor.organizationId],
    )).rejects.toMatchObject({ code: 'ER_NO_REFERENCED_ROW_2' })
  })
})

mysqlDescribe('migration 0058 bù hồ sơ cho dữ liệu đã nhập', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('gắn hồ sơ cho booking tên + SĐT, booking chỉ tên và walk-in chỉ tên đã lưu theo kiểu cũ', async () => {
    const named = await createBooking(actor, bookingInput({ guestName: 'Anh Tùng', phoneNumber: PHONE }), now)
    const nameOnly = await createBooking(actor, bookingInput({
      guestName: 'Chị Lan', expectedAt: `${businessDate}T22:00:00+07:00`,
    }), now)
    const walkIn = await createWalkIn(actor, { tableIds: [tableId], guestName: 'Anh Bảo', partySize: 2, businessDate })
    await closeVisit(owner, { visitId: walkIn.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    const defaultWalkIn = await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate })
    // Đưa dữ liệu về đúng hình dạng code cũ đã lưu: không gắn hồ sơ nào.
    await databasePool.execute('UPDATE reservations SET customer_id = NULL WHERE id IN (?, ?)', [named.id, nameOnly.id])
    await databasePool.execute('UPDATE visits SET customer_id = NULL WHERE id = ?', [walkIn.visitId])
    await databasePool.execute('DELETE FROM customers WHERE organization_id = ?', [actor.organizationId])

    await runBackfillMigration()

    const rows = await customers()
    expect(rows.map((row) => [row.display_name, row.phone_last3]).sort()).toEqual([
      ['Anh Bảo', null], ['Anh Tùng', '444'], ['Chị Lan', null],
    ])
    expect(await reservationCustomer(named.id)).toBe(rows.find((row) => row.display_name === 'Anh Tùng')?.id)
    expect(await reservationCustomer(nameOnly.id)).toBe(rows.find((row) => row.display_name === 'Chị Lan')?.id)
    expect((await visitRow(walkIn.visitId)).customer_id).toBe(rows.find((row) => row.display_name === 'Anh Bảo')?.id)
    expect((await visitRow(defaultWalkIn.visitId)).customer_id).toBeNull()

    // Tra cứu được sau khi bù: tên không dấu và 3 số cuối.
    expect((await lookupCustomers(actor, 'tung')).items).toHaveLength(1)
    expect((await lookupCustomers(actor, 'bao')).items).toHaveLength(1)
    expect((await lookupCustomers(actor, '444')).items[0]?.phoneNumber).toBe('+84901234444')

    // Chạy lại không sinh thêm hồ sơ.
    await runBackfillMigration()
    expect(await customers()).toHaveLength(3)
  })
})
