/**
 * Yêu cầu 22/12/2026 — số khách theo tệp đi cùng số khách qua mọi đường: đặt bàn, sửa, check-in, hủy check-in,
 * walk-in, bàn chờ, sơ đồ, xuất text và báo cáo. Client cũ không gửi `guestMix` thì lượt là "chưa phân loại".
 */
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
  checkInBooking, closeBooking, createAndAssignBooking, createBooking, createWalkIn, getBookingById, undoBookingCheckIn,
  type BookingView,
} from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { businessReport } from '../src/modules/reports/report.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { toWaiterFloorProjection } from '../src/modules/tables/waiter-floor-projection.js'
import { guestMixFromRow, type GuestMix, type GuestMixRow } from '../src/modules/visits/guest-mix.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { createWaitlistEntry, listWaitlist, seatWaitlistEntry } from '../src/modules/waitlist/waitlist.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, login, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const secondTableId = 9821
const mix: GuestMix = { local: 1, russian: 2, european: 0, asian: 1, foreignUnknown: 0 }
const otherMix: GuestMix = { local: 0, russian: 0, european: 4, asian: 0, foreignUnknown: 0 }
const bookingInput = {
  guestName: 'Khach tep', partySize: 4, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, sourceCode: 'HOTLINE',
}

/** Nhóm khách của các test này chưa tách nước châu Á. */
const unsplitAsian = (unsplit: number) => ({ chinese: 0, indian: 0, japanese: 0, korean: 0, other: 0, unsplit })

async function storedMix(table: 'reservations' | 'visits' | 'waitlist_entries', id: number): Promise<GuestMix | null> {
  const [rows] = await databasePool.execute<(RowDataPacket & GuestMixRow)[]>(`SELECT * FROM ${table} WHERE id = ?`, [id])
  return guestMixFromRow(rows[0]!)
}

async function visitOf(bookingId: number): Promise<{ id: number; version: number }> {
  const [rows] = await databasePool.execute<(RowDataPacket & { id: number; version: number })[]>(
    'SELECT v.id, v.version FROM visits AS v JOIN reservations AS r ON r.visit_id = v.id WHERE r.id = ?', [bookingId],
  )
  return { id: Number(rows[0]!.id), version: Number(rows[0]!.version) }
}

async function floorTable(id: number) {
  const floor = await getFloorProjection(actor, businessDate, now)
  return { floor, table: floor.tables.find((table) => table.tableId === id)! }
}

/** Gửi như trình duyệt: qua route, đủ CSRF và khoá chống lặp. */
async function client() {
  const session = await login()
  return (method: 'post' | 'put', path: string, body: object) => session.agent[method](`/api/v1${path}`)
    .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', randomUUID()).send(body)
}

mysqlDescribe('số khách theo tệp (MySQL)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await databasePool.execute(
      `INSERT INTO dining_tables
        (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES (?, ?, ?, ?, 'Q2', 'Q2', 'TABLE', 4, 80, 10)`,
      [secondTableId, actor.organizationId, actor.venueId, tableId],
    )
    await databasePool.execute(
      "INSERT INTO booking_sources (organization_id, code, name) VALUES (?, 'OTHER', 'Khác')", [actor.organizationId],
    )
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('đặt bàn → check-in → hủy check-in: tệp đi theo, sơ đồ có, Phục vụ không thấy', async () => {
    const booking = await createAndAssignBooking(actor, { ...bookingInput, guestMix: mix, tableIds: [tableId] }, now)
    expect(booking.guestMix).toEqual(mix)
    const held = (await floorTable(tableId)).table
    expect(held.claim).toMatchObject({ kind: 'RESERVATION', guestMix: mix })
    expect(held.sessions[0]).toMatchObject({ guestMix: mix, claim: { guestMix: mix } })

    const checkedIn = await checkInBooking(actor, booking.id, booking.version, now)
    expect(checkedIn.guestMix).toEqual(mix)
    const visit = await visitOf(booking.id)
    expect(await storedMix('visits', visit.id)).toEqual(mix)
    const { floor, table } = await floorTable(tableId)
    expect(table.claim).toMatchObject({ kind: 'VISIT', guestMix: mix })
    expect(JSON.stringify(toWaiterFloorProjection(floor))).not.toMatch(/guestMix|russian/)

    await databasePool.execute('UPDATE reservations SET checked_in_at = ? WHERE id = ?', ['2030-10-24 12:00:00', booking.id])
    const reverted = await undoBookingCheckIn(actor, visit.id, visit.version, now)
    expect(reverted).toMatchObject({ status: 'BOOKED', guestMix: mix })
  })

  it('walk-in giữ tệp; không gửi thì là chưa phân loại', async () => {
    const { visitId } = await createWalkIn(actor, { partySize: 4, guestMix: mix, businessDate, tableIds: [tableId] })
    const old = await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [secondTableId] })
    expect(await storedMix('visits', visitId)).toEqual(mix)
    expect(await storedMix('visits', old.visitId)).toBeNull()
    expect((await floorTable(tableId)).table.claim?.guestMix).toEqual(mix)
    expect((await floorTable(secondTableId)).table.claim?.guestMix).toBeNull()
  })

  it('bàn chờ vào bàn ngay: lượt khách mang tệp của mục chờ', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Khach cho', partySize: 4, guestMix: mix, businessDate, contactChannel: 'IN_PERSON',
    }, now)
    expect(entry.guestMix).toEqual(mix)
    const seated = await seatWaitlistEntry(actor, {
      entryId: entry.id, expectedVersion: entry.version, tableIds: [tableId], arrived: true,
    }, now)
    expect(seated.entry.guestMix).toEqual(mix)
    expect(await storedMix('visits', seated.entry.visitId!)).toEqual(mix)
  })

  it('bàn chờ giữ bàn: tệp chuyển sang booking, mục chờ để trống và đọc từ booking', async () => {
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Khach cho', partySize: 4, guestMix: mix, businessDate, contactChannel: 'IN_PERSON',
    }, now)
    const held = await seatWaitlistEntry(actor, { entryId: entry.id, expectedVersion: entry.version, tableIds: [tableId] }, now)
    expect(await storedMix('waitlist_entries', entry.id)).toBeNull()
    expect(await storedMix('reservations', held.reservationId)).toEqual(mix)
    expect(held.entry).toMatchObject({ partySize: 4, guestMix: mix })
    expect((await floorTable(tableId)).table.claim).toMatchObject({ kind: 'WAITLIST_HOLD', partySize: 4, guestMix: mix })
  })

  it('bàn chờ trỏ tới booking đặt trước đọc tệp của booking', async () => {
    const booking = await createBooking(actor, { ...bookingInput, guestMix: mix }, now)
    await createWaitlistEntry(actor, {
      kind: 'ADVANCE_RESERVATION', reservationId: booking.id, businessDate, contactChannel: 'IN_PERSON',
    }, now)
    expect(await listWaitlist(actor, businessDate)).toMatchObject([{ partySize: 4, guestMix: mix }])
  })

  it('HTTP: mọi đường tạo nhận guestMix, tổng lệch là 400, client cũ vẫn lưu được', async () => {
    const send = await client()
    const paths: [string, object, 'booking' | 'entry' | null][] = [
      ['/bookings', bookingInput, 'booking'],
      ['/bookings/direct', { ...bookingInput, tableIds: [tableId] }, 'booking'],
      ['/bookings/walk-ins', { partySize: 4, businessDate, tableIds: [secondTableId] }, null],
      ['/waitlist', { guestName: 'Khach cho', partySize: 4, businessDate, contactChannel: 'IN_PERSON' }, 'entry'],
    ]
    for (const [path, body, key] of paths) {
      const wrong = await send('post', path, { ...body, guestMix: { ...mix, local: 2 } })
      expect(wrong.status, path).toBe(400)
      expect(wrong.body, path).toMatchObject({ error: { code: 'INVALID_GUEST_MIX' } })
      const created = await send('post', path, { ...body, guestMix: mix })
      expect(created.status, `${path} ${JSON.stringify(created.body)}`).toBe(201)
      const payload = created.body as { visitId?: number } & Record<string, { guestMix: GuestMix | null }>
      expect(key ? payload[key]!.guestMix : await storedMix('visits', payload.visitId!), path).toEqual(mix)
    }
    const old = await send('post', '/bookings', bookingInput)
    expect(old.status).toBe(201)
    expect((old.body as { booking: BookingView }).booking.guestMix).toBeNull()

    const advance = await send('post', '/waitlist', {
      kind: 'ADVANCE_RESERVATION', reservationId: (old.body as { booking: BookingView }).booking.id,
      businessDate, contactChannel: 'IN_PERSON', guestMix: mix,
    })
    expect(advance.status).toBe(400)
    expect(advance.body).toMatchObject({ error: { code: 'INVALID_WAITLIST_SHAPE' } })
  })

  it('HTTP sửa booking: giữ, đổi, xoá tệp theo đúng những gì client gửi', async () => {
    const send = await client()
    let current = await createBooking(actor, { ...bookingInput, guestMix: mix }, now)
    const update = async (body: object, status = 200) => {
      const response = await send('put', `/bookings/${current.id}`, { ...bookingInput, version: current.version, ...body })
      expect(response.status, JSON.stringify(response.body)).toBe(status)
      if (status !== 200) return
      const updated = (response.body as { booking: BookingView }).booking
      expect(updated.version).toBe(current.version + 1)
      current = updated
    }
    const changedFields = async () => {
      const [rows] = await databasePool.execute<(RowDataPacket & { changes: { changedFields: string[] }[] })[]>(
        "SELECT changes FROM operation_log WHERE action = 'RESERVATION_UPDATED' AND entity_id = ? ORDER BY id DESC LIMIT 1",
        [current.id],
      )
      return rows[0]!.changes[0]!.changedFields
    }

    // Sửa trường khác, số khách như cũ, không gửi tệp: giữ tệp.
    await update({ note: 'Gan cua so' })
    expect(current.guestMix).toEqual(mix)
    expect(await changedFields()).toEqual(['note'])

    // Chỉ đổi tệp, tổng không đổi: vẫn là một lần sửa.
    await update({ note: 'Gan cua so', guestMix: otherMix })
    expect(current).toMatchObject({ partySize: 4, guestMix: otherMix })
    expect(await changedFields()).toEqual(['guestMix'])

    // Gửi lại y nguyên thì không có gì đổi.
    await update({ note: 'Gan cua so', guestMix: otherMix }, 400)
    await update({ note: 'Gan cua so', partySize: 5, guestMix: otherMix }, 400)

    // Client cũ đổi số khách mà không biết tệp: lưu được, thành chưa phân loại.
    await update({ note: 'Gan cua so', partySize: 6 })
    expect(current).toMatchObject({ partySize: 6, guestMix: null })
    expect(await changedFields()).toEqual(['partySize', 'guestMix'])

    // Phân loại lại rồi bỏ phân loại rõ ràng bằng null.
    await update({ note: 'Gan cua so', partySize: 6, guestMix: { ...otherMix, local: 2 } })
    expect(current.guestMix).toEqual({ ...otherMix, local: 2 })
    await update({ note: 'Gan cua so', partySize: 6, guestMix: null })
    expect(current.guestMix).toBeNull()
    expect(await getBookingById(actor, current.id)).toMatchObject({ partySize: 6, guestMix: null })
  })

  describe('check-in kèm số khách vừa sửa', () => {
    const checkIn = async (booking: { id: number; version: number }, body: object) =>
      (await client())('post', `/bookings/${booking.id}/check-in`, { version: booking.version, ...body })
    const counts = async (bookingId: number) => {
      const [rows] = await databasePool.execute<(RowDataPacket & {
        party_size: number; guest_count: number | null; status: string; version: number
      })[]>(
        `SELECT r.party_size, r.status, r.version, v.guest_count FROM reservations AS r
         LEFT JOIN visits AS v ON v.id = r.visit_id WHERE r.id = ?`, [bookingId],
      )
      return rows[0]!
    }
    const checkInLog = async (bookingId: number) => {
      const [rows] = await databasePool.execute<(RowDataPacket & { changes: Record<string, unknown>[] })[]>(
        "SELECT changes FROM operation_log WHERE action = 'RESERVATION_CHECKED_IN' AND entity_id = ?", [bookingId],
      )
      expect(rows).toHaveLength(1)
      return rows[0]!.changes[0]!
    }
    const held = (input: object = {}) =>
      createAndAssignBooking(actor, { ...bookingInput, guestMix: mix, tableIds: [tableId], ...input }, now)
    const arrived: GuestMix = { ...mix, asian: 3 }

    it('ghi số mới vào booking và lượt khách, tăng một phiên bản, nhật ký chỉ có tên trường', async () => {
      const booking = await held()
      const response = await checkIn(booking, { partySize: 6, guestMix: arrived })
      expect(response.status, JSON.stringify(response.body)).toBe(200)
      expect(response.body).toMatchObject({
        booking: { status: 'CHECKED_IN', partySize: 6, guestMix: arrived, version: booking.version + 1 },
      })
      expect(await counts(booking.id)).toMatchObject({ party_size: 6, guest_count: 6 })
      const visit = await visitOf(booking.id)
      expect(await storedMix('visits', visit.id)).toEqual(arrived)
      const log = await checkInLog(booking.id)
      expect(log).toEqual({
        type: 'reservation', id: booking.id, versionBefore: booking.version, versionAfter: booking.version + 1,
        changedFields: ['partySize', 'guestMix'],
      })

      // Hủy check-in: booking giữ số vừa đếm, khớp với lượt khách đã đóng.
      await databasePool.execute('UPDATE reservations SET checked_in_at = ? WHERE id = ?', ['2030-10-24 12:00:00', booking.id])
      expect(await undoBookingCheckIn(actor, visit.id, visit.version, now))
        .toMatchObject({ status: 'BOOKED', partySize: 6, guestMix: arrived })
    })

    it('khách từ bàn chờ: giờ giữ bàn khác giờ hẹn vẫn sửa số khách khi check-in được', async () => {
      const entry = await createWaitlistEntry(actor, {
        guestName: 'Khach cho', partySize: 4, guestMix: mix, businessDate, contactChannel: 'IN_PERSON',
      }, now)
      const seated = await seatWaitlistEntry(actor, {
        entryId: entry.id, expectedVersion: entry.version, tableIds: [tableId],
      }, now)
      const booking = await getBookingById(actor, seated.reservationId)
      // Tiền đề: đúng trường hợp mà PUT /bookings/:id từ chối.
      await databasePool.execute(
        'UPDATE table_holds SET starts_at = starts_at - INTERVAL 5 MINUTE WHERE reservation_id = ?', [booking.id],
      )
      const edited = await (await client())('put', `/bookings/${booking.id}`, {
        ...bookingInput, expectedAt: booking.expectedAt, version: booking.version, partySize: 6, guestMix: arrived,
      })
      expect(edited.body).toMatchObject({ error: { code: 'BOOKING_HOLD_SCHEDULE_MISMATCH' } })

      const response = await checkIn(booking, { partySize: 6, guestMix: arrived })
      expect(response.status, JSON.stringify(response.body)).toBe(200)
      expect(await counts(booking.id)).toMatchObject({ party_size: 6, guest_count: 6, status: 'CHECKED_IN' })
      expect(await storedMix('reservations', booking.id)).toEqual(arrived)
      expect(await storedMix('visits', (await visitOf(booking.id)).id)).toEqual(arrived)
    })

    it('bàn đang có khách: check-in bị từ chối và số khách đang lưu không đổi', async () => {
      const booking = await held({ sessionNo: 2 })
      await createWalkIn(actor, { partySize: 2, businessDate, tableIds: [tableId] })
      const response = await checkIn(booking, { partySize: 6, guestMix: arrived })
      expect(response.status).toBe(409)
      expect(response.body).toMatchObject({ error: { code: 'TABLE_ALREADY_OCCUPIED' } })
      expect(await counts(booking.id)).toMatchObject({ party_size: 4, status: 'BOOKED', version: booking.version })
      expect(await storedMix('reservations', booking.id)).toEqual(mix)
    })

    it('client cũ chỉ gửi version: giữ số khách, tệp và nhật ký như trước', async () => {
      const booking = await held()
      expect((await checkIn(booking, {})).status).toBe(200)
      expect(await counts(booking.id)).toMatchObject({ party_size: 4, guest_count: 4 })
      expect(await storedMix('visits', (await visitOf(booking.id)).id)).toEqual(mix)
      expect(await checkInLog(booking.id)).not.toHaveProperty('changedFields')
    })

    it.each([
      ['cùng số khách, không gửi tệp: giữ tệp', { partySize: 4 }, 4, mix, undefined],
      ['đổi số khách, không gửi tệp: về chưa phân loại', { partySize: 5 }, 5, null, ['partySize', 'guestMix']],
      ['null: bỏ phân loại', { partySize: 4, guestMix: null }, 4, null, ['guestMix']],
    ])('%s', async (_name, body, partySize, expected, changedFields) => {
      const booking = await held()
      expect((await checkIn(booking, body)).status).toBe(200)
      expect(await counts(booking.id)).toMatchObject({ party_size: partySize, guest_count: partySize })
      expect(await storedMix('reservations', booking.id)).toEqual(expected)
      expect(await storedMix('visits', (await visitOf(booking.id)).id)).toEqual(expected)
      expect((await checkInLog(booking.id)).changedFields).toEqual(changedFields)
    })

    it('số khách hoặc tệp sai là 400 và chưa check-in', async () => {
      const booking = await held()
      for (const [body, code] of [
        [{ guestMix: arrived }, 'INVALID_GUEST_MIX'],
        [{ guestMix: null }, 'INVALID_GUEST_MIX'],
        [{ partySize: 5, guestMix: arrived }, 'INVALID_GUEST_MIX'],
        [{ partySize: 0 }, 'INVALID_PARTY_SIZE'],
        [{ partySize: 501 }, 'INVALID_PARTY_SIZE'],
        [{ partySize: null }, 'INVALID_PARTY_SIZE'],
      ] as const) {
        const response = await checkIn(booking, body)
        expect(response.status, JSON.stringify(body)).toBe(400)
        expect(response.body, JSON.stringify(body)).toMatchObject({ error: { code } })
      }
      expect(await counts(booking.id)).toMatchObject({ party_size: 4, status: 'BOOKED', version: booking.version })
    })
  })

  it('text: đếm booking còn hiệu lực và mọi walk-in của ngày trừ lượt nhập nhầm, đúng tập của Tổng khách', async () => {
    const text = async () => formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    const old = await createWalkIn(actor, { partySize: 3, businessDate, tableIds: [secondTableId] })
    expect(await text()).not.toContain('Local')
    await closeVisit(actor, { visitId: old.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })

    // Đã tới: đếm một lần theo booking, không đếm thêm lượt khách của nó.
    const arrived = await createAndAssignBooking(actor, { ...bookingInput, guestMix: mix, tableIds: [tableId] }, now)
    await checkInBooking(actor, arrived.id, arrived.version, now)
    const cancelled = await createBooking(actor, { ...bookingInput, guestMix: otherMix }, now)
    await closeBooking(actor, cancelled.id, cancelled.version, 'CANCELLED')
    const mistake = await createWalkIn(actor, { partySize: 4, guestMix: otherMix, businessDate, tableIds: [secondTableId] })
    await closeVisit(actor, { visitId: mistake.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'ENTRY_ERROR' })
    await createWalkIn(actor, {
      partySize: 2, guestMix: { ...otherMix, european: 0, foreignUnknown: 2 }, businessDate, tableIds: [secondTableId],
    })

    const result = await text()
    expect(result).toContain('4p (Local 1, NNN Nga 2, NNN Á 1) 21h00')
    expect(result).toContain('2p (NNN chưa rõ 2)')
    // 4 khách đặt + 3 + 2 khách walk-in.
    expect(result).toContain('Tổng bàn/ Tổng khách: 3/9')
    expect(result).toContain('Local: 1 | Khách NNN: 5 (NNN Âu 0, NNN Nga 2, Chưa rõ 2, NNN Á 1) | Chưa phân loại: 3')

    // Cùng dữ liệu ở quán có chia tệp: hai dòng riêng, 1 + 5 + 3 = 9 đúng bằng Tổng khách.
    for (const code of ['MID9', 'BLANK']) {
      await databasePool.execute('UPDATE venues SET code = ? WHERE id = ?', [code, actor.venueId])
      expect(await text()).toContain([
        'Tổng bàn/ Tổng khách: 3/9', 'Tổng khách Local: 1', 'Tổng khách NNN: 5 (NNN Âu 0, NNN Nga 2, Chưa rõ 2, NNN Á 1)',
        'Khách chưa phân loại: 3', 'Tổng bàn Walk-in:',
      ].join('\n'))
    }
  })

  it('báo cáo: sáu số cộng lại bằng số khách, ở tổng và từng ngày', async () => {
    const classified = await createWalkIn(actor, { partySize: 4, guestMix: mix, businessDate, tableIds: [tableId] })
    await createWalkIn(actor, { partySize: 3, businessDate, tableIds: [secondTableId] })
    await closeVisit(actor, { visitId: classified.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    const mistake = await createWalkIn(actor, { partySize: 4, guestMix: otherMix, businessDate, tableIds: [tableId] })
    await closeVisit(actor, { visitId: mistake.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'ENTRY_ERROR' })

    const report = await businessReport(actor, { from: businessDate, to: '2030-10-25' })
    expect(report.totals).toMatchObject({ guests: 7, guestMix: { ...mix, unclassified: 3, asianCountries: unsplitAsian(1) } })
    expect(report.byDate[0]).toMatchObject({ guests: 7, guestMix: { ...mix, unclassified: 3, asianCountries: unsplitAsian(1) } })
    expect(report.byDate[1]?.guestMix).toEqual({
      local: 0, russian: 0, european: 0, asian: 0, foreignUnknown: 0, unclassified: 0,
      asianCountries: unsplitAsian(0),
    })
  })

  it('database chặn tệp thiếu cột hoặc lệch số khách', async () => {
    const booking = await createBooking(actor, { ...bookingInput, guestMix: mix }, now)
    const { visitId } = await createWalkIn(actor, { partySize: 4, guestMix: mix, businessDate, tableIds: [tableId] })
    const entry = await createWaitlistEntry(actor, {
      guestName: 'Khach cho', partySize: 4, guestMix: mix, businessDate, contactChannel: 'IN_PERSON',
    }, now)
    const targets = [['reservations', booking.id], ['visits', visitId], ['waitlist_entries', entry.id]] as const
    for (const [table, id] of targets) {
      for (const change of ['guests_local = NULL', 'guests_local = 9']) {
        await expect(databasePool.execute(`UPDATE ${table} SET ${change} WHERE id = ?`, [id]), `${table} ${change}`)
          .rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
      }
    }
  })
})
