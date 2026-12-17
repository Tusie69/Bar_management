/**
 * BE-04 and BE-05 — the 21:30 arrival boundary and the no-show label.
 *
 * BE-04: `arrivalCounts` used `expectedAt < cutoff`, with `atCutoff: 'AFTER'`
 * and a "trước 21:30" label, so a booking at exactly 21:30 counted as arriving
 * after it. S2 #3 locks the opposite: exactly 21:30 belongs to before-or-equal.
 * Predicate, metadata and label have to move together, or the text would count
 * 21:30 in a bucket whose own label denies it.
 *
 * BE-05: the export still printed the old "KHÔNG ĐẾN" while the UI, and the web
 * mock's own export, had already settled on "Không tới". Only wording changes
 * here: the NO_SHOW enum, error codes, permissions and thresholds stay as they
 * are.
 */
import { describe, expect, it } from 'vitest'

import {
  formatDailyBookingText,
  type BookingExportMetadata,
  type DailyBookingTextInput,
  type DailyBookingTextItem,
} from '../src/modules/bookings/booking-export.js'
import { venueLayout } from './support/export-layout.js'

const metadata: BookingExportMetadata = {
  bossTable: false,
  returningCustomer: null,
  designated: false,
  birthday: false,
  round: null,
}

function booking(id: number, expectedAt: string, partySize: number, status: DailyBookingTextItem['status'] = 'BOOKED'): DailyBookingTextItem {
  return {
    id,
    guestName: `Khách ${id}`,
    partySize,
    expectedAt: new Date(expectedAt),
    checkedInAt: null,
    status,
    sourceCode: 'HOTLINE',
    socialPlatform: null,
    honorific: null,
    tableCodes: [`A${id}`],
    metadata,
  }
}

function input(bookings: DailyBookingTextItem[]): DailyBookingTextInput {
  return {
    businessDate: '2026-10-31',
    layout: venueLayout(),
    walkIns: [],
    bookings,
    waitlistCount: 0,
    guestCount: { arrivedBefore: 0, arrivedAfter: 0, arrivedTotal: 0, bookedTables: 0, bookedGuests: 0, returningGuests: 0, newGuests: 0 },
    liveCounts: { walkInTables: 0, bookedTables: 0, inUseTables: 0 },
  }
}

/**
 * TU-51 thay thế BE-04: mốc 21:30 không còn được đếm tự động. Từ 08/12/2026 (a Hưng) hai dòng này
 * in đúng số Lễ tân nhập ở cửa sổ "Đếm khách" — giờ hẹn của booking không bao giờ làm đổi số.
 */
describe('Dòng 21:30 lấy từ cửa sổ Đếm khách', () => {
  it('giờ hẹn quanh mốc 21:30 không làm đổi số Lễ tân đã nhập', () => {
    const text = formatDailyBookingText(input([
      booking(1, '2026-10-31T14:29:59.999Z', 1),
      booking(2, '2026-10-31T14:30:00.000Z', 2),
      booking(3, '2026-10-31T14:30:00.001Z', 4),
    ]))
    expect(text).toContain('Khách vào trước 21:30: 0\nKhách vào sau 21:30: 0')
    expect(text).not.toContain('9h30')
  })
})

describe('BE-05 no-show handling in the compact export', () => {
  it('does not count a no-show as an active or cancelled booking', () => {
    const text = formatDailyBookingText(input([booking(1, '2026-10-31T13:00:00.000Z', 2, 'NO_SHOW')]))
    // 17/12/2026: Bàn Huỷ đếm từ `shiftTotals` (booking CANCELLED), không từ danh sách — NO_SHOW không vào.
    expect(text).toContain('Bàn Huỷ: 0\n')
  })
})
