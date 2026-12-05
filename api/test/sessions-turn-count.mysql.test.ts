/**
 * Feedback 05/12/2026 (a Hưng): "luật đếm lượt khách không đổi, nhưng vừa thêm phiên 1/2/3 —
 * test lại kỹ logic đếm lượt".
 *
 * Luật đếm lượt (C2, NA-34) giữ nguyên:
 *   - Mỗi lần khách VÀO bàn (check-in booking hoặc Walk-in) là một lượt, tính ngay lúc vào.
 *   - Trả bàn kiểu "khách về" (GUEST_LEFT) giữ lượt đó; "nhập nhầm" (ENTRY_ERROR) không tính.
 *   - Booking không bao giờ vào bàn (huỷ, không đến) không có lượt.
 *   - Số phiên KHÔNG ảnh hưởng: lượt đếm theo bàn, không theo phiên.
 *
 * Ở đây chạy các luật đó qua những đường đi mới mà phiên sinh ra: nhiều phiên trên một bàn, phiên
 * không đến bị nhả rồi phiên khác vào, Walk-in tự nhận phiên trống, và phiên vào theo thứ tự ngược số.
 */
import type { RowDataPacket } from 'mysql2'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import {
  checkInBooking, closeBooking, createAndAssignBooking, createWalkIn,
} from '../src/modules/bookings/booking.repository.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { listTableTurns } from '../src/modules/visits/table-turn.repository.js'
import { closeVisit } from '../src/modules/visits/visit.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 25_301 }
const turnQuery = { from: businessDate, to: businessDate, countedOnly: true, page: 1, pageSize: 50 }

async function book(sessionNo: 1 | 2 | 3, guestName: string, at: string, partySize = 2) {
  return createAndAssignBooking(
    deviceActor,
    {
      guestName,
      partySize,
      expectedAt: `${businessDate}T${at}:00+07:00`,
      businessDate,
      sourceCode: 'HOTLINE',
      tableIds: [tableId],
      sessionNo,
    },
    now,
  )
}

/** Khách của booking vào bàn; trả về lượt ghé đang mở để trả bàn sau. */
async function seat(booking: { id: number; version: number }) {
  await checkInBooking(deviceActor, booking.id, booking.version, now)
  return openVisit()
}

async function openVisit(): Promise<{ visitId: number; version: number }> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    'SELECT id, version FROM visits WHERE venue_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1',
    [actor.venueId],
  )
  return { visitId: Number(rows[0]!.id), version: Number(rows[0]!.version) }
}

async function leave(visit: { visitId: number; version: number }, reason: 'GUEST_LEFT' | 'ENTRY_ERROR' = 'GUEST_LEFT') {
  await closeVisit(actor, { visitId: visit.visitId, expectedVersion: visit.version, mode: 'MANUAL', reason })
}

/** Số lượt trên ô bàn (góc trên phải) và tổng lượt trong ngày (thống kê). */
async function counts() {
  const projection = await getFloorProjection(actor, businessDate, now)
  const table = projection.tables.find((row) => row.tableId === tableId)!
  const turns = await listTableTurns(actor, turnQuery)
  return {
    badge: table.seatedTurnCount,
    total: turns.completedTotal,
    guests: turns.guestTotal,
    turnNos: turns.turns.map((turn) => turn.turnNo).sort(),
  }
}

mysqlDescribe('lượt khách khi bàn có phiên 1/2/3 (luật đếm không đổi)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('đặt nhiều phiên nhưng chưa ai vào: chưa có lượt nào', async () => {
    await book(1, 'Phien mot', '19:30')
    await book(2, 'Phien hai', '21:30')
    await book(3, 'Phien ba', '23:00')
    expect(await counts()).toMatchObject({ badge: 0, total: 0, guests: 0 })
  })

  it('phiên 1 vào → 1 lượt; trả bàn → vẫn 1; phiên 2 vào → 2; Walk-in sau đó → 3', async () => {
    const first = await book(1, 'Phien mot', '19:30', 2)
    const second = await book(2, 'Phien hai', '22:00', 4)

    const firstVisit = await seat(first)
    expect(await counts()).toMatchObject({ badge: 1, total: 1, guests: 2 })

    await leave(firstVisit)
    expect(await counts()).toMatchObject({ badge: 1, total: 1, guests: 2 })

    const secondVisit = await seat(second)
    expect(await counts()).toMatchObject({ badge: 2, total: 2, guests: 6 })
    await leave(secondVisit)

    // Walk-in tự nhận phiên còn trống (phiên 1 hoặc 2 đã nhả): vẫn chỉ là một lượt mới.
    await createWalkIn(deviceActor, { guestName: 'Khach le', partySize: 3, businessDate, tableIds: [tableId] })
    expect(await counts()).toMatchObject({ badge: 3, total: 3, guests: 9, turnNos: [1, 2, 3] })
  })

  it('phiên vào theo thứ tự ngược số (phiên 2 trước phiên 1) vẫn đánh lượt theo giờ vào', async () => {
    const late = await book(1, 'Den muon', '23:00', 2)
    const early = await book(2, 'Den som', '19:30', 5)

    await leave(await seat(early))
    await seat(late)

    const result = await counts()
    expect(result).toMatchObject({ badge: 2, total: 2, guests: 7 })
    const turns = await listTableTurns(actor, turnQuery)
    const byGuest = Object.fromEntries(turns.turns.map((turn) => [turn.guestName, turn.turnNo]))
    expect(byGuest).toEqual({ 'Den som': 1, 'Den muon': 2 })
  })

  it('phiên không đến bị nhả, phiên huỷ: không thành lượt; phiên còn lại vào thì chỉ 1 lượt', async () => {
    const noShow = await book(1, 'Khong den', '19:30')
    const cancelled = await book(3, 'Huy', '20:30')
    const arrives = await book(2, 'Co den', '22:00', 4)

    await closeBooking(deviceActor, noShow.id, noShow.version, 'NO_SHOW')
    await closeBooking(deviceActor, cancelled.id, cancelled.version, 'CANCELLED')
    expect(await counts()).toMatchObject({ badge: 0, total: 0 })

    await seat(arrives)
    expect(await counts()).toMatchObject({ badge: 1, total: 1, guests: 4 })
  })

  it('trả bàn vì nhập nhầm (ENTRY_ERROR) không tính lượt, phiên kế tiếp vẫn là lượt 1', async () => {
    const wrong = await book(1, 'Nhap nham', '19:30')
    const real = await book(2, 'That su', '22:00', 3)

    await leave(await seat(wrong), 'ENTRY_ERROR')
    expect(await counts()).toMatchObject({ badge: 0, total: 0 })

    await seat(real)
    expect(await counts()).toMatchObject({ badge: 1, total: 1, guests: 3, turnNos: [1] })
  })

  it('đang có khách ngồi thì không phiên nào khác vào được, nên lượt không bao giờ bị đếm đôi', async () => {
    const first = await book(1, 'Dang ngoi', '19:30')
    const second = await book(2, 'Cho', '22:00')
    await seat(first)

    await expect(checkInBooking(deviceActor, second.id, second.version, now)).rejects.toBeTruthy()
    await expect(createWalkIn(deviceActor, {
      guestName: 'Chen ngang', partySize: 2, businessDate, tableIds: [tableId],
    })).rejects.toBeTruthy()
    expect(await counts()).toMatchObject({ badge: 1, total: 1 })
  })
})
