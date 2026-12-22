/**
 * Yêu cầu 22/12/2026 — đếm khách theo tệp (Việt / Nga / Âu / Á / nước ngoài chưa rõ).
 * Phần thuần: đọc `guestMix` từ client, chữ in trong text Zalo, dòng thống kê và cộng báo cáo ba quán.
 */
import { describe, expect, it } from 'vitest'

import {
  formatDailyBookingText,
  type DailyBookingTextInput,
  type DailyBookingTextItem,
} from '../src/modules/bookings/booking-export.js'
import { combineReports } from '../src/modules/reports/combined-report.js'
import type { BusinessReport } from '../src/modules/reports/report.repository.js'
import {
  guestMixFromRow, guestMixText, guestMixTotal, parseGuestMix, type GuestMix, type GuestMixTotals,
} from '../src/modules/visits/guest-mix.js'
import { barSeatPairs, venueLayout } from './support/export-layout.js'

const mix = (values: Partial<GuestMix> = {}): GuestMix => ({
  local: 0, russian: 0, european: 0, asian: 0, foreignUnknown: 0, ...values,
})
const invalid = expect.objectContaining({ status: 400, code: 'INVALID_GUEST_MIX' }) as unknown

describe('parseGuestMix', () => {
  it('không gửi thì là chưa phân loại', () => {
    expect(parseGuestMix(undefined, 4)).toBeNull()
    expect(parseGuestMix(null, 4)).toBeNull()
  })

  it('nhận đủ năm số khi tổng bằng số khách', () => {
    const value = mix({ local: 2, russian: 1, foreignUnknown: 1 })
    expect(parseGuestMix({ ...value, extra: 9 }, 4)).toEqual(value)
    expect(guestMixTotal(value)).toBe(4)
  })

  it.each([
    ['tổng lệch', mix({ local: 3 })],
    ['số âm', mix({ local: 5, russian: -1 })],
    ['số thập phân', mix({ local: 2.5, russian: 1.5 })],
    ['số dạng chuỗi', { ...mix({ local: 3 }), russian: '1' }],
    ['thiếu một tệp', { local: 4, russian: 0, european: 0, asian: 0 }],
    ['mảng', [4, 0, 0, 0, 0]],
    ['không phải object', 4],
  ])('%s → 400 INVALID_GUEST_MIX', (_label, value) => {
    let error: unknown
    try { parseGuestMix(value, 4) } catch (caught) { error = caught }
    expect(error).toEqual(invalid)
  })
})

describe('guestMixFromRow', () => {
  it('năm cột NULL là chưa phân loại; số 0 vẫn là đã phân loại', () => {
    expect(guestMixFromRow({
      guests_local: null, guests_russian: null, guests_european: null, guests_asian: null, guests_foreign_unknown: null,
    })).toBeNull()
    expect(guestMixFromRow({
      guests_local: 0, guests_russian: 2, guests_european: 0, guests_asian: 0, guests_foreign_unknown: 0,
    })).toEqual(mix({ russian: 2 }))
  })
})

describe('guestMixText', () => {
  it.each([
    [mix({ local: 2, russian: 2, asian: 1 }), '2 Việt, 2 Nga, 1 Á'],
    [mix({ foreignUnknown: 2 }), '2 nước ngoài'],
    [mix({ local: 1, european: 3 }), '1 Việt, 3 Âu'],
    [mix({ local: 4 }), ''],
    [null, ''],
  ])('%j → %s', (value, text) => {
    expect(guestMixText(value)).toBe(text)
  })
})

function booking(id: number, tableCode: string, guestMix?: GuestMix | null): DailyBookingTextItem {
  return {
    id, guestName: `Khách ${id}`, partySize: 4, ...(guestMix === undefined ? {} : { guestMix }),
    expectedAt: new Date('2026-12-22T13:00:00.000Z'), checkedInAt: null, status: 'BOOKED',
    sourceCode: 'HOTLINE', socialPlatform: null, honorific: null, tableCodes: [tableCode],
    metadata: { bossTable: false, returningCustomer: null, designated: false, birthday: false, round: null },
  }
}

function text(options: Partial<DailyBookingTextInput>): string {
  return formatDailyBookingText({
    businessDate: '2026-12-22', layout: venueLayout(barSeatPairs()), bookings: [], walkIns: [], waitlistCount: 0,
    guestCount: { arrivedBefore: 0, arrivedAfter: 0, arrivedTotal: 0, bookedTables: 0, bookedGuests: 0, returningGuests: 0, newGuests: 0 },
    liveCounts: { walkInTables: 0, bookedTables: 0, inUseTables: 0 },
    ...options,
  })
}

describe('text Zalo theo tệp khách', () => {
  it('in tệp ngay sau số khách, cho cả booking lẫn walk-in', () => {
    const result = text({
      bookings: [booking(1, 'A1', mix({ local: 2, russian: 2 })), booking(2, 'A2', mix({ local: 4 })), booking(3, 'A3', null)],
      walkIns: [{ id: 7, guestName: 'Vãng lai', partySize: 2, guestMix: mix({ foreignUnknown: 2 }), startedAt: new Date('2026-12-22T14:00:00.000Z'), tableCodes: ['A4'] }],
    })
    expect(result).toContain(': Khách 1 4p (2 Việt, 2 Nga) 20h00 (hotline)')
    expect(result).toContain(': Khách 2 4p 20h00 (hotline)')
    expect(result).toContain(': Khách 3 4p 20h00 (hotline)')
    expect(result).toContain(': Vãng lai 2p (2 nước ngoài) 21h00 (walk-in) ✅')
  })

  const statistics = (guestMix?: GuestMixTotals) => text(guestMix ? { guestMix } : {})
    .split('\n').filter((line) => line.startsWith('Khách Việt'))

  it('dòng thống kê nằm ngay sau Tổng khách đã đến', () => {
    expect(text({ guestMix: { ...mix({ local: 5, russian: 2, european: 1 }), unclassified: 0 } }))
      .toContain('Tổng khách đã đến: 0\nKhách Việt: 5 | Nước ngoài: 3 (Nga 2, Âu 1, Á 0)\n\n')
  })

  it('có Chưa rõ và Chưa phân loại thì in thêm', () => {
    expect(statistics({ ...mix({ local: 5, asian: 1, foreignUnknown: 4 }), unclassified: 0 }))
      .toEqual(['Khách Việt: 5 | Nước ngoài: 5 (Nga 0, Âu 0, Á 1, Chưa rõ 4)'])
    expect(statistics({ ...mix({ local: 5 }), unclassified: 7 }))
      .toEqual(['Khách Việt: 5 | Nước ngoài: 0 (Nga 0, Âu 0, Á 0) | Chưa phân loại: 7'])
  })

  it('cả ca chưa phân loại lượt nào thì text không đổi một ký tự', () => {
    expect(text({ guestMix: { ...mix(), unclassified: 12 } })).toBe(text({}))
  })
})

describe('combineReports', () => {
  const report = (guestMix: GuestMixTotals): BusinessReport => ({
    range: { from: '2026-12-22', to: '2026-12-22' },
    totals: {
      revenueVnd: 0, subtotalVnd: 0, vatVnd: 0, paidBills: 0, averageBillVnd: null, visits: 1, guests: 6, guestMix,
      tableTurns: 0, revenuePerGuestVnd: null, outstandingVnd: 0, outstandingBills: 0,
    },
    byDate: [{ businessDate: '2026-12-22', revenueVnd: 0, paidBills: 0, visits: 1, guests: 6, guestMix }],
    bySource: [],
  })

  it('cộng tệp khách các quán ở tổng và từng ngày, không sửa báo cáo gốc', () => {
    const first = report({ ...mix({ local: 2, russian: 3 }), unclassified: 1 })
    const second = report({ ...mix({ asian: 1, european: 2 }), unclassified: 3 })
    const expected = { ...mix({ local: 2, russian: 3, european: 2, asian: 1 }), unclassified: 4 }
    const combined = combineReports([{ venueId: 1, report: first }, { venueId: 2, report: second }])
    expect(combined.totals.guestMix).toEqual(expected)
    expect(combined.byDate[0]?.guestMix).toEqual(expected)
    expect(first.byDate[0]?.guestMix).toEqual({ ...mix({ local: 2, russian: 3 }), unclassified: 1 })
  })
})
