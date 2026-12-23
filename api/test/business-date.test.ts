import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  assertBusinessDateNotPast,
  getBusinessDate,
  assertCheckInBusinessDate,
  assertCurrentBusinessDate,
  bookingMinuteStep,
  businessDateAt,
  currentBusinessDate,
  validateBookingSchedule,
  validateCalendarDate,
} from '../src/modules/bookings/business-date.js'
import {
  DEFAULT_VENUE_SHIFT,
  shiftBoundaryHour,
  shiftFromCutoff,
  shiftLabel,
  shiftSpanHours,
  type VenueShift,
} from '../src/modules/venues/venue-shift.js'

const beforeBooking = new Date('2026-10-24T00:00:00.000Z')

describe('booking business date validation', () => {
  it('keeps evening arrivals on the same business date', () => {
    const result = validateBookingSchedule('2026-10-24T19:00:00+07:00', '2026-10-24', beforeBooking)
    expect(result.expectedAtUtc.toISOString()).toBe('2026-10-24T12:00:00.000Z')
    expect(result.businessDate).toBe('2026-10-24')
  })

  it('maps 00:30 to the previous business date', () => {
    const result = validateBookingSchedule('2026-10-25T00:30:00+07:00', '2026-10-24', beforeBooking)
    expect(result.businessDate).toBe('2026-10-24')
    expect(result.mysqlExpectedAt).toBe('2026-10-24 17:30:00.000')
  })

  it.each([
    ['01:01', '2026-10-25'],
    ['10:00', '2026-10-24'],
    ['18:59', '2026-10-24'],
  ])('rejects %s outside booking hours', (time, calendarDate) => {
    expect(() => validateBookingSchedule(`${calendarDate}T${time}:00+07:00`, '2026-10-24', beforeBooking))
      .toThrowError(expect.objectContaining({ code: 'EXPECTED_AT_OUTSIDE_BOOKING_WINDOW' }))
  })

  it.each([
    ['19:00', '2026-10-24'],
    ['21:00', '2026-10-24'],
    ['21:15', '2026-10-24'],
    ['00:45', '2026-10-25'],
    ['23:30', '2026-10-24'],
    ['00:30', '2026-10-25'],
    ['01:00', '2026-10-25'],
    // 06/12/2026: bước 5 phút, kể cả sau nửa đêm (lỗi "không đặt được từ 0h").
    ['19:05', '2026-10-24'],
    ['21:10', '2026-10-24'],
    ['22:35', '2026-10-24'],
    ['23:55', '2026-10-24'],
    ['00:00', '2026-10-25'],
    ['00:05', '2026-10-25'],
    ['00:50', '2026-10-25'],
    ['00:55', '2026-10-25'],
  ])('accepts booking boundary %s', (time, calendarDate) => {
    expect(validateBookingSchedule(`${calendarDate}T${time}:00+07:00`, '2026-10-24', beforeBooking).businessDate)
      .toBe('2026-10-24')
  })

  it('accepts every 5-minute stop from 19:00 to 01:00 and nothing outside it', () => {
    const accepted: string[] = []
    for (let m = 0; m < 24 * 60; m += 1) {
      const hh = String(Math.floor(m / 60)).padStart(2, '0')
      const mm = String(m % 60).padStart(2, '0')
      const calendarDate = m < 5 * 60 ? '2026-10-25' : '2026-10-24'
      try {
        validateBookingSchedule(`${calendarDate}T${hh}:${mm}:00+07:00`, '2026-10-24', beforeBooking)
        accepted.push(`${hh}:${mm}`)
      } catch {
        // off-step, outside the window or on another business date
      }
    }
    expect(accepted).toHaveLength(73)
    expect(accepted[0]).toBe('00:00')
    expect(accepted).toContain('19:00')
    expect(accepted).toContain('01:00')
    expect(accepted).not.toContain('01:05')
    expect(accepted).not.toContain('18:55')
    expect(accepted.every((t) => Number(t.slice(3)) % 5 === 0)).toBe(true)
  })

  it.each(['20:17:00', '20:03:00', '00:52:00', '20:15:01', '20:15:00.001'])('rejects off-grid time %s', (time) => {
    expect(() => validateBookingSchedule(`2026-10-24T${time}+07:00`, '2026-10-24', beforeBooking))
      .toThrowError(expect.objectContaining({ code: 'EXPECTED_AT_OFF_SLOT' }))
  })

  it('rejects a business date that disagrees with an after-midnight arrival', () => {
    expect(() => validateBookingSchedule('2026-10-25T00:30:00+07:00', '2026-10-25', beforeBooking))
      .toThrowError(expect.objectContaining({ code: 'BUSINESS_DATE_MISMATCH' }))
  })

  it('rejects a timestamp whose offset does not represent Vietnam local time', () => {
    expect(() => validateBookingSchedule('2026-10-24T21:00:00Z', '2026-10-24', beforeBooking))
      .toThrowError(expect.objectContaining({ code: 'EXPECTED_AT_TIMEZONE_MISMATCH' }))
  })

  it('rejects a nonexistent expected-at calendar date', () => {
    expect(() => validateBookingSchedule('2026-02-29T21:00:00+07:00', '2026-02-28', beforeBooking))
      .toThrowError(expect.objectContaining({ code: 'INVALID_EXPECTED_AT' }))
  })

  it.each(['2026-02-29', '2026-13-01', 'not-a-date'])('rejects invalid calendar date %s', (date) => {
    expect(() => validateCalendarDate(date))
      .toThrowError(expect.objectContaining({ code: 'INVALID_BUSINESS_DATE' }))
  })

  it('uses the previous business date at 04:59 Vietnam time', () => {
    const now = new Date('2026-10-24T21:59:00.000Z')
    expect(currentBusinessDate(now)).toBe('2026-10-24')
    expect(assertCurrentBusinessDate('2026-10-24', now)).toBe('2026-10-24')
  })

  it('starts a new business date at 17:00 Vietnam time', () => {
    const now = new Date('2026-10-25T10:00:00.000Z')
    expect(currentBusinessDate(now)).toBe('2026-10-25')
  })

  it.each(['2026-10-25T00:00:00.000Z', '2026-10-25T08:00:00.000Z'])('rejects walk-in outside the shift at %s', (nowValue) => {
    expect(() => assertCurrentBusinessDate('2026-10-25', new Date(nowValue)))
      .toThrowError(expect.objectContaining({ code: 'WALK_IN_OUTSIDE_BUSINESS_HOURS' }))
  })

  it.each([
    ['2026-10-29T12:00:00+07:00', '2026-10-29T19:00:00+07:00', true],
    ['2026-10-29T21:15:00+07:00', '2026-10-29T20:00:00+07:00', false],
    ['2026-10-29T23:45:00+07:00', '2026-10-30T00:30:00+07:00', true],
    ['2026-10-30T00:30:00+07:00', '2026-10-30T00:00:00+07:00', false],
    ['2026-10-29T12:00:00+07:00', '2026-10-30T19:00:00+07:00', true],
    ['2026-10-29T19:00:00+07:00', '2026-10-29T19:00:00+07:00', true],
  ])('validates past booking boundary now=%s expected=%s', (nowValue, expectedAt, accepted) => {
    const action = () => validateBookingSchedule(
      expectedAt,
      expectedAt.startsWith('2026-10-30T00:') ? '2026-10-29' : expectedAt.slice(0, 10),
      new Date(nowValue),
    )
    if (accepted) expect(action).not.toThrow()
    else expect(action).toThrowError(expect.objectContaining({ code: 'EXPECTED_AT_IN_PAST' }))
  })

  it('allows early check-in in the same business date and rejects another date', () => {
    const now = new Date('2026-10-29T19:00:00+07:00')
    expect(assertCheckInBusinessDate('2026-10-29', now).businessDate).toBe('2026-10-29')
    expect(() => assertCheckInBusinessDate('2026-10-30', now))
      .toThrowError(expect.objectContaining({ code: 'BOOKING_BUSINESS_DATE_NOT_CURRENT' }))
  })

  it.each([
    ['2026-10-29T18:00:00+07:00', '2026-10-29', true, null],
    ['2026-10-29T23:30:00+07:00', '2026-10-30', false, 'BOOKING_BUSINESS_DATE_NOT_CURRENT'],
    ['2026-10-30T00:30:00+07:00', '2026-10-29', true, null],
    ['2026-10-30T04:59:59+07:00', '2026-10-29', true, null],
    ['2026-10-30T05:00:00+07:00', '2026-10-29', false, 'CHECK_IN_OUTSIDE_BUSINESS_HOURS'],
    ['2026-10-30T12:00:00+07:00', '2026-10-30', false, 'CHECK_IN_OUTSIDE_BUSINESS_HOURS'],
    ['2026-10-30T16:59:59+07:00', '2026-10-30', false, 'CHECK_IN_OUTSIDE_BUSINESS_HOURS'],
    ['2026-10-30T17:00:00+07:00', '2026-10-30', true, null],
  ])('applies the official check-in boundary at now=%s', (nowValue, businessDate, accepted, code) => {
    const action = () => assertCheckInBusinessDate(businessDate, new Date(nowValue))
    if (accepted) expect(action).not.toThrow()
    else expect(action).toThrowError(expect.objectContaining({ code }))
  })
})

describe('FX-18 past business date guard for the waitlist', () => {
  it.each([
    ['2026-11-01T21:59:00.000Z', '2026-11-01'], // 04:59 ngày 02/11 vẫn thuộc ca 01/11
    ['2026-11-01T22:00:00.000Z', '2026-11-02'], // 05:00 sang ngày nghiệp vụ mới
    ['2026-11-02T04:31:00.000Z', '2026-11-02'], // 11:31 ban ngày, không ném lỗi ngoài ca
    ['2026-11-02T10:00:00.000Z', '2026-11-02'], // 17:00
    ['2026-11-01T17:00:00.000Z', '2026-11-01'], // 00:00 ngày 02/11 vẫn thuộc ca 01/11
  ])('derives the business date at %s without throwing outside the shift', (nowValue, expected) => {
    expect(businessDateAt(new Date(nowValue))).toBe(expected)
  })

  it('keeps currentBusinessDate rejecting the 05:00–17:00 gap', () => {
    expect(() => currentBusinessDate(new Date('2026-11-02T04:31:00.000Z')))
      .toThrowError(expect.objectContaining({ code: 'WALK_IN_OUTSIDE_BUSINESS_HOURS' }))
  })

  it.each([
    ['2026-11-02T04:31:00.000Z', '2026-11-01'], // ban ngày 02/11: ngày 01/11 đã qua
    ['2026-11-01T22:00:00.000Z', '2026-11-01'], // đúng 05:00 ngày 02/11
    ['2026-11-01T15:00:00.000Z', '2026-10-31'], // 22:00 tối 01/11
  ])('rejects a past business date at %s', (nowValue, date) => {
    expect(() => assertBusinessDateNotPast(date, new Date(nowValue)))
      .toThrowError(expect.objectContaining({
        status: 409,
        code: 'BUSINESS_DATE_IN_PAST',
        message: 'Không thể đặt bàn cho ngày đã qua.',
      }))
  })

  it.each([
    ['2026-10-31T19:00:00.000Z', '2026-10-31'], // 02:00 sáng 01/11 cho 31/10: vẫn là ca 31/10
    ['2026-11-01T21:59:00.000Z', '2026-11-01'],
    ['2026-11-02T04:31:00.000Z', '2026-11-02'],
    ['2026-11-02T04:31:00.000Z', '2026-12-24'],
  ])('accepts the current or a future business date at %s', (nowValue, date) => {
    expect(assertBusinessDateNotPast(date, new Date(nowValue))).toBe(date)
  })

  it('still validates the calendar format', () => {
    expect(() => assertBusinessDateNotPast('2026-02-30'))
      .toThrowError(expect.objectContaining({ code: 'INVALID_BUSINESS_DATE' }))
  })
})

describe('TU-38 business date follows the venue shift, not the constants 17 and 5', () => {
  /** A venue that opens at 18:00 and closes at 03:00 instead of the seeded 17:00-05:00. */
  const lateShift: VenueShift = {
    startLocal: '18:00:00',
    cutoffLocal: '03:00:00',
    startHour: 18,
    cutoffHour: 3,
    timeZone: 'Asia/Ho_Chi_Minh',
    bookingWindow: DEFAULT_VENUE_SHIFT.bookingWindow,
  }
  /** 04:00 local: inside the default shift, already past the late venue's cutoff. */
  const fourAm = new Date('2026-10-24T21:00:00.000Z')
  /** 17:30 local: the default venue is open, the late venue has not opened yet. */
  const halfPastFive = new Date('2026-10-24T10:30:00.000Z')

  it('rolls the operating day over at the configured cutoff', () => {
    expect(businessDateAt(fourAm)).toBe('2026-10-24')
    expect(businessDateAt(fourAm, lateShift)).toBe('2026-10-25')
    expect(businessDateAt(fourAm, DEFAULT_VENUE_SHIFT)).toBe('2026-10-24')
  })

  it('treats the gap between cutoff and opening as outside the shift', () => {
    // 04:00 is still last night's shift by default, but dead time for the late venue.
    expect(currentBusinessDate(fourAm)).toBe('2026-10-24')
    expect(() => currentBusinessDate(fourAm, lateShift)).toThrowError(
      expect.objectContaining({ code: 'WALK_IN_OUTSIDE_BUSINESS_HOURS' }),
    )
    // 17:30 is the reverse: open by default, not yet open for a venue starting at 18:00.
    expect(currentBusinessDate(halfPastFive)).toBe('2026-10-24')
    expect(() => currentBusinessDate(halfPastFive, lateShift)).toThrowError(
      expect.objectContaining({ code: 'WALK_IN_OUTSIDE_BUSINESS_HOURS' }),
    )
  })

  it('names the configured shift back to the receptionist', () => {
    expect(() => currentBusinessDate(fourAm, lateShift)).toThrowError(/ca 18:00–03:00/)
    expect(() => assertCheckInBusinessDate('2026-10-24', fourAm, lateShift)).toThrowError(/03:00–18:00/)
    expect(() => validateBookingSchedule('2026-10-25T00:30:00+07:00', '2026-10-25', beforeBooking, lateShift))
      .toThrowError(/ca 18:00–03:00/)
  })

  it('derives the booking business date from the configured cutoff', () => {
    // 00:30 is before either cutoff, so both shifts put it on the night before.
    expect(validateBookingSchedule('2026-10-25T00:30:00+07:00', '2026-10-24', beforeBooking, lateShift).businessDate)
      .toBe('2026-10-24')
    // The mismatch message and code are unchanged; only the hours it quotes move.
    expect(() => validateBookingSchedule('2026-10-25T00:30:00+07:00', '2026-10-25', beforeBooking, lateShift))
      .toThrowError(expect.objectContaining({ code: 'BUSINESS_DATE_MISMATCH' }))
  })

  it('judges a past operating day by the configured cutoff', () => {
    // At 04:00 the late venue has already rolled over to the 25th, so the 24th is past.
    expect(assertBusinessDateNotPast('2026-10-24', fourAm)).toBe('2026-10-24')
    expect(() => assertBusinessDateNotPast('2026-10-24', fourAm, lateShift)).toThrowError(
      expect.objectContaining({ code: 'BUSINESS_DATE_IN_PAST' }),
    )
  })

  it('accepts a walk-in on the operating day the configured shift is in', () => {
    expect(assertCurrentBusinessDate('2026-10-24', fourAm)).toBe('2026-10-24')
    // 01:00 local on the 25th: inside both shifts, and the night of the 24th for both.
    const onePastMidnight = new Date('2026-10-24T18:00:00.000Z')
    expect(assertCurrentBusinessDate('2026-10-24', onePastMidnight, lateShift)).toBe('2026-10-24')
    expect(() => assertCurrentBusinessDate('2026-10-25', onePastMidnight, lateShift)).toThrowError(
      expect.objectContaining({ code: 'BUSINESS_DATE_NOT_CURRENT' }),
    )
  })
})

describe('TU-38 shift helpers', () => {
  it('reads the whole hour of a boundary and refuses a malformed column', () => {
    expect(shiftBoundaryHour('18:00:00', 'business_day_start_local')).toBe(18)
    expect(shiftBoundaryHour('03:30', 'business_day_cutoff_local')).toBe(3)
    // A broken venue row must fail loudly, not silently become midnight and file a whole
    // night of turns against the wrong operating day.
    for (const broken of ['', 'abc', '25:00:00', '12:60:00']) {
      expect(() => shiftBoundaryHour(broken, 'business_day_start_local')).toThrowError(
        expect.objectContaining({ code: 'VENUE_SHIFT_INVALID', status: 500 }),
      )
    }
  })

  it('spans the shift and labels it, wrapping past midnight when it does', () => {
    expect(shiftSpanHours(DEFAULT_VENUE_SHIFT)).toBe(12)
    expect(shiftLabel(DEFAULT_VENUE_SHIFT)).toBe('17:00–05:00')
    const sameDay: VenueShift = {
      startLocal: '11:00:00', cutoffLocal: '23:00:00', startHour: 11, cutoffHour: 23,
      timeZone: 'Asia/Ho_Chi_Minh', bookingWindow: DEFAULT_VENUE_SHIFT.bookingWindow,
    }
    expect(shiftSpanHours(sameDay)).toBe(12)
  })

  it('builds a cutoff-only shift for the paths that already hold the venue row', () => {
    expect(shiftFromCutoff('03:00:00')).toMatchObject({ cutoffLocal: '03:00:00', cutoffHour: 3 })
    expect(businessDateAt(new Date('2026-10-24T21:00:00.000Z'), shiftFromCutoff('03:00:00'))).toBe('2026-10-25')
  })
})


/**
 * TU-50 — các mốc bắt buộc của ngày kinh doanh. Mọi thời điểm được viết tường minh với offset
 * +07:00 và `getBusinessDate` tự quy đổi về `Asia/Ho_Chi_Minh`, nên kết quả không phụ thuộc
 * timezone của máy đang chạy test (bộ này đã chạy xanh với TZ=America/New_York và TZ=UTC).
 */
describe('TU-50 getBusinessDate', () => {
  it.each([
    ['2026-11-28T17:00:00+07:00', '2026-11-28', 'mở ca 17:00 thuộc chính ngày đó'],
    ['2026-11-28T23:59:00+07:00', '2026-11-28', '23:59 vẫn là ngày kinh doanh 28/11'],
    ['2026-11-29T00:01:00+07:00', '2026-11-28', 'qua nửa đêm vẫn thuộc ca 28/11'],
    ['2026-11-29T04:59:00+07:00', '2026-11-28', 'sát mốc cắt vẫn thuộc ca 28/11'],
    ['2026-11-29T05:00:00+07:00', '2026-11-29', 'đúng mốc cắt sang ngày kinh doanh mới'],
    ['2026-11-29T17:30:00+07:00', '2026-11-29', '17:30 thuộc ngày kinh doanh hiện tại'],
  ])('%s → %s (%s)', (instant, expected) => {
    expect(getBusinessDate(new Date(instant))).toBe(expected)
  })

  it.each([
    ['2026-12-01T00:30:00+07:00', '2026-11-30', 'chuyển tháng'],
    ['2026-12-01T05:00:00+07:00', '2026-12-01', 'chuyển tháng, sau mốc cắt'],
    ['2027-01-01T02:00:00+07:00', '2026-12-31', 'chuyển năm'],
    ['2027-01-01T05:00:00+07:00', '2027-01-01', 'chuyển năm, sau mốc cắt'],
    ['2026-03-01T01:00:00+07:00', '2026-02-28', 'chuyển tháng 2 (năm không nhuận)'],
    ['2028-03-01T01:00:00+07:00', '2028-02-29', 'chuyển tháng 2 (năm nhuận)'],
  ])('%s → %s (%s)', (instant, expected) => {
    expect(getBusinessDate(new Date(instant))).toBe(expected)
  })

  it.each([
    ['2026-11-29T04:59:59.999+07:00', '2026-11-28'],
    ['2026-11-29T05:00:00.000+07:00', '2026-11-29'],
    ['2026-11-29T05:00:00.001+07:00', '2026-11-29'],
  ])('mốc cắt 05:00 là biên đóng dưới: %s → %s', (instant, expected) => {
    expect(getBusinessDate(new Date(instant))).toBe(expected)
  })

  it('đọc đúng giờ Việt Nam từ một thời điểm viết bằng UTC', () => {
    // 2026-11-28T21:30:00Z = 2026-11-29 04:30 giờ Việt Nam → vẫn là ca 28/11.
    expect(getBusinessDate(new Date('2026-11-28T21:30:00.000Z'))).toBe('2026-11-28')
    // 2026-11-28T22:00:00Z = 2026-11-29 05:00 giờ Việt Nam → đã sang ca 29/11.
    expect(getBusinessDate(new Date('2026-11-28T22:00:00.000Z'))).toBe('2026-11-29')
  })

  it('đi theo mốc cắt của địa điểm chứ không cố định 05:00', () => {
    const fourAm = new Date('2026-11-29T04:30:00+07:00')
    expect(getBusinessDate(fourAm, shiftFromCutoff('04:00:00'))).toBe('2026-11-29')
    expect(getBusinessDate(fourAm, shiftFromCutoff('06:00:00'))).toBe('2026-11-28')
  })

  it('businessDateAt là cùng một hàm, không phải bản sao logic', () => {
    expect(businessDateAt).toBe(getBusinessDate)
  })
})

describe('booking minute step parity with the web wheel', () => {
  it('matches BOOKING_MINUTE_STEP in web/src/domain/booking-rules.ts', () => {
    // Bug 05/12/2026 "đặt 0h hay trượt": bánh xe web bước 5, máy chủ bước 15. Hai số phải luôn bằng nhau.
    const web = readFileSync(new URL('../../web/src/domain/booking-rules.ts', import.meta.url), 'utf8')
    expect(Number(/export const BOOKING_MINUTE_STEP = (\d+)/.exec(web)?.[1])).toBe(bookingMinuteStep)
  })
})

describe('khung giờ nhận đặt bàn riêng từng quán (biên bản họp anh Bằng 14/12/2026)', () => {
  const mid9: VenueShift = { ...DEFAULT_VENUE_SHIFT, startLocal: '19:30:00', startHour: 19, bookingWindow: { start: '19:30', end: '04:55' } }
  const blank: VenueShift = { ...DEFAULT_VENUE_SHIFT, bookingWindow: { start: '17:00', end: '23:30' } }

  // 24/12/2026 (Hưng chốt): MID9 nhận đặt cả ca, để đặt được cho khách báo đến ngay sau 23:30.
  it.each([
    ['19:30', '2026-10-24'], ['23:30', '2026-10-24'], ['23:35', '2026-10-24'], ['01:00', '2026-10-25'], ['04:55', '2026-10-25'],
  ])('MID9 nhận %s', (time, calendarDate) => {
    expect(validateBookingSchedule(`${calendarDate}T${time}:00+07:00`, '2026-10-24', beforeBooking, mid9).businessDate)
      .toBe('2026-10-24')
  })

  it.each([['19:00', '2026-10-24'], ['05:00', '2026-10-25']])(
    'MID9 từ chối %s và ghi rõ khung giờ',
    (time, calendarDate) => {
      expect(() => validateBookingSchedule(`${calendarDate}T${time}:00+07:00`, '2026-10-24', beforeBooking, mid9))
        .toThrowError(expect.objectContaining({
          code: 'EXPECTED_AT_OUTSIDE_BOOKING_WINDOW',
          message: 'Quán chỉ nhận đặt bàn từ 19:30 đến 04:55.',
        }))
    },
  )

  it('Blank nhận 17:00 và 23:30, từ chối 23:35', () => {
    expect(validateBookingSchedule('2026-10-24T17:00:00+07:00', '2026-10-24', beforeBooking, blank).businessDate).toBe('2026-10-24')
    expect(validateBookingSchedule('2026-10-24T23:30:00+07:00', '2026-10-24', beforeBooking, blank).businessDate).toBe('2026-10-24')
    expect(() => validateBookingSchedule('2026-10-24T23:35:00+07:00', '2026-10-24', beforeBooking, blank))
      .toThrowError(expect.objectContaining({ code: 'EXPECTED_AT_OUTSIDE_BOOKING_WINDOW' }))
  })

  it('cơ sở 1 giữ khung 19:00–01:00', () => {
    expect(DEFAULT_VENUE_SHIFT.bookingWindow).toEqual({ start: '19:00', end: '01:00' })
  })
})
