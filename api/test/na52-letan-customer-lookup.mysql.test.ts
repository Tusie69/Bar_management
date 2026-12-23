/**
 * NA-52 — tra cứu khách của Lễ tân, chạy trên MySQL thật qua HTTP.
 *
 * Mỗi `it` ở đây là một acceptance criteria của task. Ba cái không được phép
 * mềm đi theo thời gian:
 *
 * - Response chỉ chứa ĐÚNG các trường trong allowlist. Test so sánh TẬP KHOÁ,
 *   không phải "không chứa chuỗi X": một trường phân hạng khách hay doanh thu
 *   thêm vào sau này sẽ làm đỏ ngay, kể cả khi tên trường chưa ai nghĩ ra.
 * - Thu ngân và Phục vụ nhận 403 từ backend.
 * - Mỗi lần trả SĐT đầy đủ ghi đúng một dòng `operation_log` cho một khách.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { performance } from 'node:perf_hooks'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { app } from '../src/app.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { normalizeSearchText } from '../src/lib/search-text.js'
import { createBooking, createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { protectPhoneNumber } from '../src/modules/bookings/phone-security.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, loginAtPortal, resetFixture,
  seedFixtureAccount, tableId,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test'
  ? describe
  : describe.skip

const owner = { ...actor, userId: 9802, membershipId: 9802, portal: 'admin' as const }

/** Khách của acceptance criteria: tìm `tung` phải ra `Anh Tùng`. */
const TUNG_PHONE = '0901234678'
const TUNG_E164 = '+84901234678'
const OTHER_PHONE = '0912345111'

/** Allowlist response. Đổi bốn hằng này là đổi hợp đồng dữ liệu của NA-52. */
const SEARCH_KEYS = ['page', 'pageSize', 'total', 'hasMore', 'items'].sort()
// 12/12/2026: thêm cờ cổ đông và phiên bản hồ sơ (để Lễ tân sửa hồ sơ khách).
const CUSTOMER_KEYS = ['id', 'name', 'phoneNumber', 'visitCount', 'lastReservationAt', 'lastVisitAt', 'isShareholder', 'version'].sort()
// Yêu cầu 11/12: thêm giờ ra quán (`leftAt`) và lý do ra (`leftReason`).
const HISTORY_KEYS = ['kind', 'id', 'businessDate', 'occurredAt', 'leftAt', 'leftReason', 'tables'].sort()
const TABLE_KEYS = ['id', 'code'].sort()

interface CustomerItem {
  id: number
  name: string
  phoneNumber: string | null
  visitCount: number
  lastReservationAt: string | null
  lastVisitAt: string | null
}
interface SearchBody { page: number; pageSize: number; total: number; hasMore: boolean; items: CustomerItem[] }
interface HistoryEntry { kind: string; id: number; businessDate: string; occurredAt: string; tables: { id: number; code: string }[] }
interface HistoryBody { customer: CustomerItem; history: HistoryEntry[] }

function keys(value: object): string[] {
  return Object.keys(value).sort()
}

async function customer(name: string, phone?: string): Promise<number> {
  const guarded = phone
    ? protectPhoneNumber(phone, {
      activeEncryptionKeyId: env.phone.activeEncryptionKeyId!, activeHmacKeyId: env.phone.activeHmacKeyId!,
      encryptionKeys: env.phone.encryptionKeys, hmacKeys: env.phone.hmacKeys,
    })
    : null
  const [result] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO customers (organization_id, venue_id, display_name, name_search, phone_ciphertext, phone_key_id,
      phone_hmac, phone_hmac_key_id, phone_last3) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, name, normalizeSearchText(name), guarded?.ciphertext ?? null, guarded?.encryptionKeyId ?? null,
      guarded?.hmac ?? null, guarded?.hmacKeyId ?? null, guarded?.last3 ?? null],
  )
  return result.insertId
}

/**
 * Một lượt ĐẾN thật, ở một ngày kinh doanh bất kỳ.
 *
 * Lượt được mở và đóng ở ngày của fixture để đi qua đúng mọi kiểm tra của
 * `createWalkIn`, rồi `business_date` và `started_at` mới được dời về ngày cần
 * dựng. Dời sau khi đóng nên `ended_at` không bao giờ đứng trước `started_at`.
 */
async function arrival(customerId: number, date = businessDate): Promise<number> {
  const { visitId } = await createWalkIn(actor, {
    tableIds: [tableId], guestName: 'Khách Walk-in', partySize: 4, businessDate,
  })
  await closeVisit(owner, { visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
  // `ck_visits_end` buộc `ended_at` không được đứng trước `started_at`, nên hai
  // mốc phải dời cùng nhau.
  await databasePool.execute(
    `UPDATE visits SET customer_id = ?, business_date = ?, started_at = ?,
       ended_at = TIMESTAMPADD(HOUR, 2, ?) WHERE id = ?`,
    [customerId, date, `${date} 13:00:00.000`, `${date} 13:00:00.000`, visitId],
  )
  return visitId
}

/**
 * Một lượt ĐẶT chưa check-in: phải hiện là RESERVATION, không bao giờ là VISIT.
 *
 * `localTime` là giờ địa phương Asia/Ho_Chi_Minh, đúng dạng mà
 * `validateBookingSchedule` nhận.
 */
async function reservation(customerId: number, date: string, localTime: string): Promise<number> {
  const booking = await createBooking(actor, {
    guestName: 'Khách đặt bàn', partySize: 4, expectedAt: `${date}T${localTime}:00+07:00`,
    businessDate: date, sourceCode: 'HOTLINE',
  })
  await databasePool.execute('UPDATE reservations SET customer_id = ? WHERE id = ?', [customerId, booking.id])
  return booking.id
}

async function auditRows(customerId?: number): Promise<{ account_id: number; customer_id: number; created_at: unknown }[]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT actor_user_id AS account_id, entity_id AS customer_id, occurred_at AS created_at
     FROM operation_log
     WHERE action = 'CUSTOMER_PHONE_REVEAL' AND entity_type = 'customer'
       AND (? IS NULL OR entity_id = ?)
     ORDER BY id`,
    [customerId ?? null, customerId ?? null],
  )
  return rows as { account_id: number; customer_id: number; created_at: unknown }[]
}

mysqlDescribe('NA-52 tra cứu khách của Lễ tân (gam21_platform_it_test only)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('21/12/2026: tìm bằng tên VÀ số điện thoại cùng lúc chỉ ra khách khớp cả hai', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    const other = await customer('Anh Tùng', OTHER_PHONE)
    await customer('Chị Hoa', '0987654678')
    const { agent } = await login()
    const ids = async (query: Record<string, string>) => {
      const response = await agent.get('/api/v1/le-tan/khach-hang').query(query)
      expect(response.status).toBe(200)
      const body = response.body as SearchBody
      expect(body.total).toBe(body.items.length)
      return body.items.map((item) => item.id).sort((left, right) => left - right)
    }
    expect(await ids({ q: 'tung' })).toEqual([tung, other])
    expect(await ids({ q: 'tung', sdt: '678' })).toEqual([tung])
    expect(await ids({ q: 'tung', sdt: OTHER_PHONE })).toEqual([other])
    expect(await ids({ q: 'hoa', sdt: TUNG_PHONE })).toEqual([])
    // Chỉ có số, không có tên: vẫn tra được.
    expect(await ids({ sdt: TUNG_PHONE })).toEqual([tung])
    for (const query of [{ q: 'tung', sdt: '0901' }, { q: '', sdt: '' }]) {
      expect((await agent.get('/api/v1/le-tan/khach-hang').query(query)).status).toBe(422)
    }
  })

  it('tìm "tung" ra khách Anh Tùng, kèm SĐT đầy đủ và mốc đặt/đến', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    await customer('Chị Hoa', OTHER_PHONE)
    await arrival(tung)
    await reservation(tung, '2030-10-20', '20:00')

    const session = await login('integration_reception')
    const response = await session.agent.get('/api/v1/le-tan/khach-hang?q=tung').expect(200)
    const body = response.body as SearchBody

    expect(body.items).toHaveLength(1)
    expect(body.items[0]).toMatchObject({ id: tung, name: 'Anh Tùng', phoneNumber: TUNG_E164, visitCount: 1 })
    expect(body.items[0]!.lastVisitAt).not.toBeNull()
    expect(body.items[0]!.lastReservationAt).toBe('2030-10-20T13:00:00.000Z')
    // Không dấu, không phân biệt hoa thường, và khớp giữa tên.
    for (const query of ['Tùng', 'TUNG', 'anh tung']) {
      const other = await session.agent.get(`/api/v1/le-tan/khach-hang?q=${encodeURIComponent(query)}`).expect(200)
      expect([query, (other.body as SearchBody).items.map((item) => item.id)]).toEqual([query, [tung]])
    }
  })

  it('tìm theo 3 số cuối và theo SĐT đầy đủ ra đúng một khách', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    const hoa = await customer('Chị Hoa', OTHER_PHONE)
    const session = await login('integration_reception')

    const byLast3 = await session.agent.get('/api/v1/le-tan/khach-hang?q=678').expect(200)
    expect((byLast3.body as SearchBody).items.map((item) => item.id)).toEqual([tung])

    const byFull = await session.agent.get(`/api/v1/le-tan/khach-hang?q=${TUNG_PHONE}`).expect(200)
    expect((byFull.body as SearchBody).items.map((item) => item.id)).toEqual([tung])
    expect((byFull.body as SearchBody).items[0]!.phoneNumber).toBe(TUNG_E164)

    // Số của khách khác ra khách khác, không phải "khách đầu danh sách".
    const other = await session.agent.get(`/api/v1/le-tan/khach-hang?q=${OTHER_PHONE}`).expect(200)
    expect((other.body as SearchBody).items.map((item) => item.id)).toEqual([hoa])
  })

  it('phân trang đúng và gồm khách của mọi ngày, không chỉ ngày hiện tại', async () => {
    // 25 khách cùng chứa "Tùng" -> hai trang với pageSize 20.
    const ids: number[] = []
    for (let index = 0; index < 25; index += 1) ids.push(await customer(`Khách Tùng ${index}`))
    // Một lượt đến ở ngày kinh doanh RẤT CŨ: nó vẫn phải nằm trong kết quả.
    const veteran = ids[0]!
    await arrival(veteran, '2026-01-02')

    const session = await login('integration_reception')
    const first = (await session.agent.get('/api/v1/le-tan/khach-hang?q=tung').expect(200)).body as SearchBody
    const second = (await session.agent.get('/api/v1/le-tan/khach-hang?q=tung&page=2').expect(200)).body as SearchBody

    expect(first).toMatchObject({ page: 1, pageSize: 20, total: 25, hasMore: true })
    expect(first.items).toHaveLength(20)
    expect(second).toMatchObject({ page: 2, pageSize: 20, total: 25, hasMore: false })
    expect(second.items).toHaveLength(5)
    // Không trang nào lặp dòng của trang kia.
    expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(25)
    // Khách duy nhất có lượt đến đứng đầu, dù lượt đó ở đầu năm 2026.
    expect(first.items[0]).toMatchObject({ id: veteran, visitCount: 1 })
    expect(first.items[0]!.lastVisitAt).toContain('2026-01-02')

    const history = (await session.agent.get(`/api/v1/le-tan/khach-hang/${veteran}/lich-su`).expect(200)).body as HistoryBody
    expect(history.history.map((entry) => entry.businessDate)).toEqual(['2026-01-02'])
  })

  it('lịch sử phân biệt lượt ĐẶT và lượt ĐẾN, mỗi lượt kèm ngày kinh doanh đã lưu và bàn', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    const visitId = await arrival(tung, '2030-10-24')
    const bookingId = await reservation(tung, '2030-10-26', '20:30')

    const session = await login('integration_reception')
    const body = (await session.agent.get(`/api/v1/le-tan/khach-hang/${tung}/lich-su`).expect(200)).body as HistoryBody

    // Booking chưa check-in: đúng một dòng RESERVATION, KHÔNG có dòng VISIT nào
    // sinh ra từ nó.
    expect(body.history).toHaveLength(2)
    expect(body.history.map((entry) => entry.kind)).toEqual(['RESERVATION', 'VISIT'])
    expect(body.history[0]).toMatchObject({
      kind: 'RESERVATION', id: bookingId, businessDate: '2030-10-26', occurredAt: '2030-10-26T13:30:00.000Z',
    })
    expect(body.history[1]).toMatchObject({ kind: 'VISIT', id: visitId, businessDate: '2030-10-24' })
    expect(body.history[1]!.tables).toEqual([{ id: tableId, code: 'A1' }])
    expect(body.customer).toMatchObject({ id: tung, name: 'Anh Tùng', phoneNumber: TUNG_E164, visitCount: 1 })
  })

  it('không đếm lượt khai là nhập sai thành một lượt đến', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    const { visitId } = await createWalkIn(actor, {
      tableIds: [tableId], guestName: 'Khách Walk-in', partySize: 4, businessDate,
    })
    await databasePool.execute('UPDATE visits SET customer_id = ? WHERE id = ?', [tung, visitId])
    await closeVisit(owner, { visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'ENTRY_ERROR' })

    const session = await login('integration_reception')
    const search = (await session.agent.get('/api/v1/le-tan/khach-hang?q=tung').expect(200)).body as SearchBody
    expect(search.items[0]).toMatchObject({ id: tung, visitCount: 0 })
    expect(search.items[0]!.lastVisitAt).toBeNull()

    const history = (await session.agent.get(`/api/v1/le-tan/khach-hang/${tung}/lich-su`).expect(200)).body as HistoryBody
    expect(history.history).toEqual([])
  })

  it('response chỉ chứa các trường trong allowlist, không có phân hạng / doanh thu / ghi chú CRM', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    await arrival(tung)
    await reservation(tung, '2030-10-26', '20:30')
    const session = await login('integration_reception')

    const search = (await session.agent.get('/api/v1/le-tan/khach-hang?q=tung').expect(200)).body as SearchBody
    expect(keys(search)).toEqual(SEARCH_KEYS)
    for (const item of search.items) expect(keys(item)).toEqual(CUSTOMER_KEYS)

    const history = (await session.agent.get(`/api/v1/le-tan/khach-hang/${tung}/lich-su`).expect(200)).body as HistoryBody
    expect(keys(history)).toEqual(['customer', 'history'])
    expect(keys(history.customer)).toEqual(CUSTOMER_KEYS)
    expect(history.history.length).toBeGreaterThan(0)
    for (const entry of history.history) {
      expect(keys(entry)).toEqual(HISTORY_KEYS)
      for (const table of entry.tables) expect(keys(table)).toEqual(TABLE_KEYS)
    }

    // Lớp chắn thứ hai, bằng tên thật của các cột và khái niệm đang có trong hệ
    // thống mà task cấm trả: phân hạng, doanh thu, ghi chú, cờ CRM.
    const serialized = `${JSON.stringify(search)}${JSON.stringify(history)}`.toLowerCase()
    // 12/12/2026: `version` của HỒ SƠ khách được phép (Lễ tân sửa hồ sơ cần nó để chặn ghi đè);
    // khoá đó nằm trong CUSTOMER_KEYS ở trên, nên ở đây không cấm chuỗi "version" nữa.
    for (const forbidden of ['classification', 'guesttype', 'guest_type', 'revenue', 'doanh thu', 'amount',
      'note', 'crm', 'birthday', 'boss', 'designated', 'honorific', 'bill', 'masked', 'last3']) {
      expect([forbidden, serialized.includes(forbidden)]).toEqual([forbidden, false])
    }
  })

  it('ghi đúng một dòng audit cho mỗi lần trả SĐT đầy đủ, không ghi trùng', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    const session = await login('integration_reception')
    expect(await auditRows(tung)).toHaveLength(0)

    const search = (await session.agent.get('/api/v1/le-tan/khach-hang?q=tung').expect(200)).body as SearchBody
    expect(search.items[0]!.phoneNumber).toBe(TUNG_E164)
    const afterSearch = await auditRows(tung)
    expect(afterSearch).toHaveLength(1)
    expect(Number(afterSearch[0]!.account_id)).toBe(9801)
    expect(Number(afterSearch[0]!.customer_id)).toBe(tung)
    expect(afterSearch[0]!.created_at).toBeTruthy()

    await session.agent.get(`/api/v1/le-tan/khach-hang/${tung}/lich-su`).expect(200)
    expect(await auditRows(tung)).toHaveLength(2)

    // Khách không có số thì không có gì để tiết lộ, nên không có dòng audit.
    const nameless = await customer('Khách Tùng chưa có số')
    await session.agent.get('/api/v1/le-tan/khach-hang?q=chua co so').expect(200)
    expect(await auditRows(nameless)).toHaveLength(0)
  })

  it('không trả SĐT nếu không ghi được audit (fail closed)', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    const session = await login('integration_reception')
    // Chặn đúng bước ghi audit bằng cách đổi tên bảng: mọi INSERT vào
    // operation_log thất bại, giống một database mất quyền ghi hay hết chỗ.
    await databasePool.query('RENAME TABLE operation_log TO operation_log_na52_blocked')
    try {
      const blocked = await session.agent.get('/api/v1/le-tan/khach-hang?q=tung')
      expect(blocked.status).toBeGreaterThanOrEqual(500)
      expect(JSON.stringify(blocked.body)).not.toContain(TUNG_E164)
      expect(JSON.stringify(blocked.body)).not.toContain('901234678')

      const blockedHistory = await session.agent.get(`/api/v1/le-tan/khach-hang/${tung}/lich-su`)
      expect(blockedHistory.status).toBeGreaterThanOrEqual(500)
      expect(JSON.stringify(blockedHistory.body)).not.toContain('901234678')
    } finally {
      await databasePool.query('RENAME TABLE operation_log_na52_blocked TO operation_log')
    }
    // Không một dòng audit nào được ghi, nên hai request trên đã rollback trọn
    // vẹn thay vì trả số rồi ghi sót.
    expect(await auditRows(tung)).toHaveLength(0)
    // Bảng trả về rồi thì request bình thường chạy lại được: không có trạng
    // thái nào bị kẹt sau một lần rollback.
    expect(((await session.agent.get('/api/v1/le-tan/khach-hang?q=tung').expect(200)).body as SearchBody)
      .items[0]!.phoneNumber).toBe(TUNG_E164)
  })

  it('Thu ngân, Phục vụ và CSKH nhận 403 từ backend', async () => {
    await customer('Anh Tùng', TUNG_PHONE)
    await seedFixtureAccount(9811, 'integration_cashier', 'CASHIER')
    await seedFixtureAccount(9812, 'integration_waiter', 'WAITER')

    for (const [username, portal] of [
      ['integration_cashier', 'cashier'], ['integration_waiter', 'waiter'], ['integration_care', 'customer-care'],
    ] as const) {
      const signedIn = await loginAtPortal(username, portal)
      expect([username, signedIn.status]).toEqual([username, 200])
      const cookie = signedIn.headers['set-cookie'] as unknown as string[]
      for (const path of ['/api/v1/le-tan/khach-hang?q=tung', '/api/v1/le-tan/khach-hang/1/lich-su']) {
        const denied = await request(app).get(path).set('Cookie', cookie).set('Origin', env.webOrigin)
        expect([`${username} ${path}`, denied.status]).toEqual([`${username} ${path}`, 403])
        expect(JSON.stringify(denied.body)).not.toContain('901234678')
      }
    }
    // Không có phiên nào thì là 401, không phải một danh bạ mở.
    expect((await request(app).get('/api/v1/le-tan/khach-hang?q=tung')).status).toBe(401)
  })

  it('Admin gọi được và khách không tồn tại trả 404 CUSTOMER_NOT_FOUND', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    const admin = await login('integration_owner')
    expect(((await admin.agent.get('/api/v1/le-tan/khach-hang?q=tung').expect(200)).body as SearchBody)
      .items.map((item) => item.id)).toEqual([tung])

    const session = await login('integration_reception')
    const missing = await session.agent.get(`/api/v1/le-tan/khach-hang/${tung + 9_000}/lich-su`).expect(404)
    expect((missing.body as { error: { code: string } }).error.code).toBe('CUSTOMER_NOT_FOUND')
    // Từ khoá không khớp ai: danh sách rỗng, không phải lỗi.
    const empty = (await session.agent.get('/api/v1/le-tan/khach-hang?q=khong co ai').expect(200)).body as SearchBody
    expect(empty).toMatchObject({ total: 0, hasMore: false, items: [] })
    // Thiếu `q` là lỗi dữ liệu vào, không phải một lệnh xuất toàn bộ danh bạ.
    await session.agent.get('/api/v1/le-tan/khach-hang').expect(422)
  })

  it('hồ sơ đã gộp hoặc đã ẩn danh không nằm trong tra cứu', async () => {
    const tung = await customer('Anh Tùng', TUNG_PHONE)
    const merged = await customer('Anh Tung cu')
    await databasePool.execute(
      "UPDATE customers SET status = 'MERGED', merged_into_customer_id = ? WHERE id = ?", [tung, merged],
    )
    const session = await login('integration_reception')
    const body = (await session.agent.get('/api/v1/le-tan/khach-hang?q=tung').expect(200)).body as SearchBody
    expect(body.items.map((item) => item.id)).toEqual([tung])
    await session.agent.get(`/api/v1/le-tan/khach-hang/${merged}/lich-su`).expect(404)
  })

  /**
   * 13/12/2026 (migration 0061): Lễ tân được cấp `customer.phone.reveal` và
   * `booking.phone.reveal` để xem đủ SĐT và xuất text có SĐT. Mỗi lần mở số vẫn
   * ghi nhật ký, và projection sơ đồ vẫn chỉ mang 3 số cuối.
   */
  it('Lễ tân mở được phone:reveal có ghi nhật ký, sơ đồ bàn vẫn chỉ 3 số cuối', async () => {
    const session = await login('integration_reception')

    // 1. Lễ tân có quyền xem đủ SĐT từ migration 0061.
    const me = await session.agent.get('/api/v1/auth/me').expect(200)
    const permissions = (me.body as { permissions: string[] }).permissions
    expect(permissions).toContain('customer.directory.lookup')
    expect(permissions).toContain('customer.phone.reveal')
    expect(permissions).toContain('booking.phone.reveal')

    // 2. Đường mở số của booking trả số cho Lễ tân và ghi đúng một dòng audit.
    const booking = await createBooking(actor, {
      guestName: 'Anh Tùng', partySize: 4, phoneNumber: TUNG_PHONE,
      expectedAt: `${businessDate}T20:00:00+07:00`, businessDate, sourceCode: 'HOTLINE',
    })
    const revealed = await session.agent.post(`/api/v1/bookings/${booking.id}/phone:reveal`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).send({})
    expect(revealed.status).toBe(200)
    expect(JSON.stringify(revealed.body)).toContain('901234678')
    const [revealAudit] = await databasePool.execute<RowDataPacket[]>(
      `SELECT id FROM operation_log WHERE action = 'CUSTOMER_PHONE_REVEAL' AND entity_type = 'reservation'`,
    )
    expect(revealAudit).toHaveLength(1)

    // 3. Sơ đồ bàn vẫn chỉ mang `phoneLast3`, không có số thật ở bất kỳ đâu.
    // Cần một bàn đang có khách để projection sinh ra thẻ khách, nếu không câu
    // assert dưới đây sẽ xanh một cách vô nghĩa trên một sơ đồ trống.
    await createWalkIn(actor, {
      tableIds: [tableId], guestName: 'Anh Tùng', partySize: 4, businessDate, phoneNumber: TUNG_PHONE,
    })
    const floor = await session.agent.get(`/api/v1/tables?date=${businessDate}`).expect(200)
    const serialized = JSON.stringify(floor.body)
    expect(serialized).not.toContain('901234678')
    expect(serialized).not.toContain('+84')
    expect(serialized).toContain('"phoneLast3"')
  })

  it('trả lời dưới 1 giây với dữ liệu seed', async () => {
    const ids: number[] = []
    for (let index = 0; index < 60; index += 1) {
      ids.push(await customer(`Khách Tùng ${index}`, `09012${String(10_000 + index)}`))
    }
    await arrival(ids[0]!, '2029-05-05')
    await reservation(ids[0]!, '2030-10-26', '20:30')
    const session = await login('integration_reception')

    const measured: Record<string, number> = {}
    for (const [label, path] of [
      ['search:name', '/api/v1/le-tan/khach-hang?q=tung'],
      ['search:last3', '/api/v1/le-tan/khach-hang?q=000'],
      ['search:fullPhone', '/api/v1/le-tan/khach-hang?q=0901210000'],
      ['search:page2', '/api/v1/le-tan/khach-hang?q=tung&page=2'],
      ['history', `/api/v1/le-tan/khach-hang/${ids[0]!}/lich-su`],
    ] as const) {
      const started = performance.now()
      await session.agent.get(path).expect(200)
      measured[label] = Math.round(performance.now() - started)
    }
    console.info(`[NA-52 response time ms] ${JSON.stringify(measured)}`)
    for (const [label, durationMs] of Object.entries(measured)) {
      expect([label, durationMs < 1000]).toEqual([label, true])
    }
  })
})
