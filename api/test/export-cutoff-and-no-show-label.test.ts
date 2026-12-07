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
    walkInCount: 0,
  }
}

/**
 * TU-51 thay thế BE-04: mốc 21:30 không còn được đếm tự động.
 *
 * BE-04 đã chốt biên 21:30 thuộc nhóm "trước" và bộ test này giữ nguyên bằng chứng cho quyết
 * định đó. TU-51 bỏ hẳn phần đếm: Lễ tân tự điền hai số khi chốt ca, nên cái phải khoá lại bây
 * giờ là "không có số nào được in ra", kể cả số 0 — một con số sai tự tin còn tệ hơn ô trống.
 */
describe('TU-51 arrival lines are left blank', () => {
  it('in đúng hai nhãn rỗng, không kèm bất kỳ con số nào', () => {
    const text = formatDailyBookingText(input([
      booking(1, '2026-10-31T14:29:59.999Z', 1),
      booking(2, '2026-10-31T14:30:00.000Z', 2),
      booking(3, '2026-10-31T14:30:00.001Z', 4),
    ]))
    expect(text).toContain('Khách vào trước 21:30:\nKhách vào sau 21:30:')
    expect(text).not.toMatch(/Khách vào (trước|sau) 21:30: ?\d/)
    expect(text).not.toContain('9h30')
  })

  it('không còn số 0 khi không có booking nào', () => {
    const text = formatDailyBookingText(input([]))
    expect(text).toContain('Khách vào trước 21:30:\nKhách vào sau 21:30:')
    expect(text).not.toMatch(/21:30: ?0/)
  })

  it('tổng khách đặt vẫn tự tính đúng dù hai mục kia để trống', () => {
    const text = formatDailyBookingText(input([
      booking(1, '2026-10-31T13:00:00.000Z', 3),
      booking(2, '2026-10-31T14:30:00.000Z', 5),
      booking(3, '2026-10-31T17:30:00.000Z', 7),
    ]))
    expect(text).toContain('Tổng bàn đặt/ Tổng khách đặt: 3/15')
  })
})

describe('BE-05 no-show handling in the compact export', () => {
  it('does not count a no-show as an active or cancelled booking', () => {
    const text = formatDailyBookingText(input([booking(1, '2026-10-31T13:00:00.000Z', 2, 'NO_SHOW')]))
    expect(text).toContain('Tổng bàn đặt/ Tổng khách đặt: 0/0')
    // TU-51: ô trống, nên một booking NO_SHOW cũng không thể làm nó thành một con số.
    expect(text).toContain('Bàn Huỷ:\n')
  })
})
