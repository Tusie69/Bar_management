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

  it('text: đếm booking còn hiệu lực và mọi walk-in của ngày trừ lượt nhập nhầm, đúng tập của Tổng khách', async () => {
    const text = async () => formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    const old = await createWalkIn(actor, { partySize: 3, businessDate, tableIds: [secondTableId] })
    expect(await text()).not.toContain('Khách Việt')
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
    expect(result).toContain('4p (1 Việt, 2 Nga, 1 Á) 21h00')
    expect(result).toContain('2p (2 nước ngoài)')
    // 4 khách đặt + 3 + 2 khách walk-in.
    expect(result).toContain('Tổng bàn/ Tổng khách: 3/9')
    expect(result).toContain('Khách Việt: 1 | Nước ngoài: 5 (Nga 2, Âu 0, Á 1, Chưa rõ 2) | Chưa phân loại: 3')
  })

  it('báo cáo: sáu số cộng lại bằng số khách, ở tổng và từng ngày', async () => {
    const classified = await createWalkIn(actor, { partySize: 4, guestMix: mix, businessDate, tableIds: [tableId] })
    await createWalkIn(actor, { partySize: 3, businessDate, tableIds: [secondTableId] })
    await closeVisit(actor, { visitId: classified.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'GUEST_LEFT' })
    const mistake = await createWalkIn(actor, { partySize: 4, guestMix: otherMix, businessDate, tableIds: [tableId] })
    await closeVisit(actor, { visitId: mistake.visitId, expectedVersion: 1, mode: 'MANUAL', reason: 'ENTRY_ERROR' })

    const report = await businessReport(actor, { from: businessDate, to: '2030-10-25' })
    expect(report.totals).toMatchObject({ guests: 7, guestMix: { ...mix, unclassified: 3 } })
    expect(report.byDate[0]).toMatchObject({ guests: 7, guestMix: { ...mix, unclassified: 3 } })
    expect(report.byDate[1]?.guestMix).toEqual({
      local: 0, russian: 0, european: 0, asian: 0, foreignUnknown: 0, unclassified: 0,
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
