/**
 * Feedback 04/12/2026 (a Hưng) — PHIÊN 1/2/3 trên cùng một bàn, trên database thật.
 *
 * Bốn luật được chốt ở đây, vì cả bốn đều là luật nghiệp vụ chứ không phải chi tiết hiển thị:
 *
 *   1. Một bàn nhận được nhiều phiên khác số trong cùng một ngày kinh doanh. Trước migration
 *      0052 thì không: `uq_alloc_one_open_claim` chỉ cho MỘT chỗ giữ mở trên một bàn/ngày.
 *   2. Hai booking CÙNG số phiên trên cùng bàn/ngày vẫn bị chặn — nếu không thì "phiên" chỉ là
 *      một cái nhãn và bàn thành vô hạn chỗ.
 *   3. Số phiên là NHÃN, không phải thứ tự: phiên 2 được phép đến trước phiên 1, và huỷ phiên 1
 *      không làm phiên 2 đổi số.
 *   4. Chỉ MỘT phiên được "đang sử dụng" cùng lúc, bất kể số phiên. Đây là luật a Hưng nói rõ,
 *      và `uq_alloc_one_active_usage` đã bảo đảm sẵn từ 0001.
 *
 * Ô bàn trên sơ đồ phải hiện phiên đang sử dụng, không có thì hiện phiên có giờ đến sớm nhất —
 * nên phép chiếu cũng được kiểm ở đây, cùng một chỗ với luật sinh ra nó.
 */
import type { RowDataPacket } from 'mysql2'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { AppError } from '../src/errors/app-error.js'
import { databasePool } from '../src/database/pool.js'
import {
  changeBookingSession, checkInBooking, closeBooking, createAndAssignBooking, createWalkIn,
} from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { getFloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const now = new Date(`${businessDate}T19:00:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 25_201 }

async function book(sessionNo: 1 | 2 | 3, guestName: string, at = '21:00') {
  return createAndAssignBooking(
    deviceActor,
    {
      guestName,
      partySize: 2,
      expectedAt: `${businessDate}T${at}:00+07:00`,
      businessDate,
      sourceCode: 'HOTLINE',
      tableIds: [tableId],
      sessionNo,
    },
    now,
  )
}

/** Các phiên của bàn A1 trên sơ đồ, theo số phiên. */
async function sessionsOfTable() {
  const projection = await getFloorProjection(actor, businessDate, now)
  const table = projection.tables.find((row) => row.tableId === tableId)!
  return { table, sessions: table.sessions }
}

async function exportText(): Promise<string> {
  return formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
}

/** Số phiên của những allocation chưa nhả trên bàn A1. */
async function openSessionNumbers(): Promise<number[]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT session_no FROM table_allocations
     WHERE venue_id = ? AND table_id = ? AND released_at IS NULL
     ORDER BY session_no`,
    [actor.venueId, tableId],
  )
  return rows.map((row) => Number(row.session_no))
}

mysqlDescribe('phiên 1/2/3 trên một bàn', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('đặt được phiên 2 trên bàn đã có phiên 1, cùng một ngày kinh doanh', async () => {
    await book(1, 'Khach phien mot', '19:30')
    await book(2, 'Khach phien hai', '22:30')

    expect(await openSessionNumbers()).toEqual([1, 2])
    const { sessions } = await sessionsOfTable()
    expect(sessions.map((item) => item.sessionNo)).toEqual([1, 2])
    expect(sessions.map((item) => item.guestName)).toEqual(['Khach phien mot', 'Khach phien hai'])
  })

  it('ba phiên cùng tồn tại trên một bàn', async () => {
    await book(1, 'Phien mot', '19:30')
    await book(2, 'Phien hai', '21:30')
    await book(3, 'Phien ba', '23:30')

    expect(await openSessionNumbers()).toEqual([1, 2, 3])
    const { sessions } = await sessionsOfTable()
    expect(sessions.map((item) => item.sessionNo)).toEqual([1, 2, 3])
  })

  it('hai booking CÙNG số phiên trên một bàn vẫn bị chặn', async () => {
    await book(2, 'Khach giu phien hai', '21:00')

    await expect(book(2, 'Khach doi phien hai', '22:00')).rejects.toMatchObject({
      status: 409,
      code: 'TABLE_ALREADY_OCCUPIED',
    })
    expect(await openSessionNumbers()).toEqual([2])
  })

  it('hai phiên của một bàn KHÔNG được trùng giờ hẹn', async () => {
    await book(1, 'Khach phien mot', '21:00')

    await expect(book(2, 'Khach trung gio', '21:00')).rejects.toMatchObject({
      status: 409,
      code: 'SESSION_TIME_TAKEN',
    })
    await book(2, 'Khach khac gio', '21:30')
    expect(await openSessionNumbers()).toEqual([1, 2])
  })

  it('phiên 2 được phép đến TRƯỚC phiên 1, và ô bàn hiện phiên đến sớm nhất', async () => {
    await book(1, 'Den muon', '23:00')
    await book(2, 'Den som', '19:30')

    const { table, sessions } = await sessionsOfTable()
    expect(sessions.map((item) => item.sessionNo)).toEqual([1, 2])
    // Số phiên không quyết định thứ tự: ô bàn hiện phiên 2 vì nó đến sớm hơn.
    expect(table.claim?.sessionNo).toBe(2)
    expect(table.claim?.guestName).toBe('Den som')
  })

  it('khách phiên 1 vào bàn: ô bàn hiện phiên đang sử dụng, phiên 2 vẫn đặt được', async () => {
    const first = await book(1, 'Khach dang ngoi', '19:30')
    const checkedIn = await checkInBooking(deviceActor, first.id, first.version, now)
    expect(checkedIn.status).toBe('CHECKED_IN')

    await book(2, 'Khach phien hai', '22:30')

    const { table, sessions } = await sessionsOfTable()
    expect(table.displayState).toBe('IN_USE')
    expect(table.claim?.sessionNo).toBe(1)
    expect(table.claim?.kind).toBe('VISIT')
    expect(sessions.map((item) => [item.sessionNo, item.displayState]))
      .toEqual([[1, 'IN_USE'], [2, 'BOOKED']])
  })

  it('chỉ một phiên được đang sử dụng: check-in phiên 2 khi phiên 1 chưa trả bàn thì bị chặn', async () => {
    const first = await book(1, 'Dang ngoi', '19:30')
    await checkInBooking(deviceActor, first.id, first.version, now)
    const second = await book(2, 'Cho vao sau', '22:30')

    await expect(checkInBooking(deviceActor, second.id, second.version, now)).rejects.toBeInstanceOf(AppError)
    const { sessions } = await sessionsOfTable()
    expect(sessions.filter((item) => item.displayState === 'IN_USE').map((item) => item.sessionNo)).toEqual([1])
  })

  it('huỷ phiên 1 thì phiên 2 VẪN là phiên 2, không đánh số lại', async () => {
    const first = await book(1, 'Huy phien mot', '19:30')
    await book(2, 'Giu nguyen so', '22:30')

    await closeBooking(deviceActor, first.id, first.version, 'CANCELLED')

    expect(await openSessionNumbers()).toEqual([2])
    const { sessions } = await sessionsOfTable()
    expect(sessions.map((item) => item.sessionNo)).toEqual([2])
    expect(sessions[0]!.guestName).toBe('Giu nguyen so')
  })

  it('walk-in tu nhan phien con trong, chi bao ban khi het ca ba phien', async () => {
    await book(1, 'Khach dat truoc', '19:30')

    const first = await createWalkIn(deviceActor, {
      guestName: 'Khach walk-in', partySize: 2, businessDate, tableIds: [tableId],
    })
    expect(first.visitId).toBeGreaterThan(0)
    // Phien 1 da co cho giu, nen walk-in phai nhan phien 2 chu khong bao ban.
    expect(await openSessionNumbers()).toEqual([1, 2])
  })

  it('walk-in bao ban khi ca ba phien da co khach dat', async () => {
    await book(1, 'Khach mot', '19:30')
    await book(2, 'Khach hai', '21:30')
    await book(3, 'Khach ba', '22:30')

    await expect(createWalkIn(deviceActor, {
      guestName: 'Khach walk-in', partySize: 2, businessDate, tableIds: [tableId],
    })).rejects.toMatchObject({ status: 409, code: 'TABLE_ALREADY_OCCUPIED' })
  })

  describe('doi phien cua mot booking da tao (muc 6.3)', () => {
    it('doi sang phien trong thi ca booking lan cho giu ban deu doi so', async () => {
      const booked = await book(1, 'Khach dat nham phien', '19:30')

      const moved = await changeBookingSession(deviceActor, booked.id, booked.version, 3)

      expect(moved.sessionNo).toBe(3)
      expect(await openSessionNumbers()).toEqual([3])
      const { sessions } = await sessionsOfTable()
      expect(sessions.map((item) => item.sessionNo)).toEqual([3])
      expect(sessions[0]!.guestName).toBe('Khach dat nham phien')
    })

    it('khong doi duoc sang phien da co khach khac', async () => {
      const first = await book(1, 'Khach mot', '19:30')
      await book(2, 'Khach hai', '21:30')

      await expect(changeBookingSession(deviceActor, first.id, first.version, 2))
        .rejects.toMatchObject({ status: 409, code: 'TABLE_ALREADY_OCCUPIED' })
      expect(await openSessionNumbers()).toEqual([1, 2])
    })

    it('khong doi duoc phien khi khach da vao ban', async () => {
      const booked = await book(1, 'Khach da toi', '19:30')
      const seated = await checkInBooking(deviceActor, booked.id, booked.version, now)

      await expect(changeBookingSession(deviceActor, seated.id, seated.version, 2))
        .rejects.toMatchObject({ status: 409, code: 'BOOKING_SESSION_LOCKED' })
      expect(await openSessionNumbers()).toEqual([1])
    })

    it('doi sang chinh phien dang o thi bao khong co gi de doi', async () => {
      const booked = await book(2, 'Khach phien hai', '19:30')

      await expect(changeBookingSession(deviceActor, booked.id, booked.version, 2))
        .rejects.toMatchObject({ status: 409, code: 'SESSION_UNCHANGED' })
    })
  })

  it('xuất text: hai phiên trên cùng một dòng bàn, ngăn bằng dấu / và theo giờ đến', async () => {
    await book(1, 'Khach som', '19:30')
    await book(2, 'Khach muon', '22:30')

    const text = await exportText()
    const line = text.split('\n').find((row) => row.startsWith('-A1'))!
    expect(line).toContain('Khach som')
    expect(line).toContain('Khach muon')
    expect(line.indexOf('Khach som')).toBeLessThan(line.indexOf('Khach muon'))
    expect(line).toContain(' / ')
    // Phiên 1 là mặc định nên không in ký hiệu; phiên 2 có.
    expect(line).toContain('2️⃣')
    expect(line).not.toContain('1️⃣')
  })
})
