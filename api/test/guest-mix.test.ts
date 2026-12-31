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
  guestMixFromRow, guestMixText, guestMixTotal, guestMixTotalsFromRow, guestMixValues, parseGuestMix, sameGuestMix,
  type AsianCountries, type AsianDetail, type GuestMix, type GuestMixRow, type GuestMixTotals,
} from '../src/modules/visits/guest-mix.js'
import { barSeatPairs, venueLayout } from './support/export-layout.js'

const mix = (values: Partial<GuestMix> = {}): GuestMix => ({
  local: 0, russian: 0, european: 0, asian: 0, foreignUnknown: 0, ...values,
})
const detail = (values: Partial<AsianDetail> = {}): AsianDetail => ({ chinese: 0, indian: 0, japanese: 0, korean: 0, ...values })
/** Tổng ca: không nói gì thêm thì cả khách Á là "chưa tách nước". */
const totals = (values: Partial<GuestMix> = {}, unclassified = 0, countries?: Partial<AsianCountries>): GuestMixTotals => ({
  ...mix(values), unclassified,
  asianCountries: { ...detail(), other: 0, unsplit: countries ? 0 : values.asian ?? 0, ...countries },
})
const row = (values: Partial<GuestMixRow> = {}): GuestMixRow => ({
  guests_local: 0, guests_russian: 0, guests_european: 0, guests_asian: 0, guests_foreign_unknown: 0,
  guests_chinese: null, guests_indian: null, guests_japanese: null, guests_korean: null, ...values,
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

describe('tách khách Á theo nước', () => {
  it('nhận bốn nước; không gửi là chưa tách; không có khách Á thì không giữ chi tiết', () => {
    const value = mix({ local: 1, asian: 3, asianDetail: detail({ korean: 1, chinese: 1 }) })
    expect(parseGuestMix(value, 4)).toEqual(value)
    expect(parseGuestMix(mix({ local: 1, asian: 3 }), 4)).not.toHaveProperty('asianDetail')
    expect(parseGuestMix({ ...mix({ local: 4 }), asianDetail: detail() }, 4)).not.toHaveProperty('asianDetail')
  })

  it.each([
    ['nhiều hơn tổng khách Á', detail({ korean: 4 })], ['thiếu một nước', { chinese: 1, indian: 0, japanese: 0 }],
    ['số âm', detail({ korean: -1 })], ['không phải object', 3],
  ])('%s → 400', (_label, asianDetail) => {
    expect(() => parseGuestMix({ ...mix({ local: 1, asian: 3 }), asianDetail }, 4)).toThrow(expect.objectContaining({ status: 400, code: 'INVALID_GUEST_MIX' }))
  })

  it('bản cũ vừa sửa tổng khách Á thấp hơn chi tiết, hoặc thiếu một cột: coi là chưa tách', () => {
    const countries = { guests_chinese: 2, guests_indian: 0, guests_japanese: 0, guests_korean: 1 }
    expect(guestMixFromRow(row({ guests_asian: 4, ...countries })))
      .toEqual(mix({ asian: 4, asianDetail: detail({ chinese: 2, korean: 1 }) }))
    expect(guestMixFromRow(row({ guests_asian: 2, ...countries }))).toEqual(mix({ asian: 2 }))
    expect(guestMixFromRow(row({ guests_asian: 4, ...countries, guests_indian: null }))).toEqual(mix({ asian: 4 }))
    expect(guestMixFromRow(row({ guests_local: 3, ...countries }))).toEqual(mix({ local: 3 }))
  })

  it('chín giá trị ghi theo đúng thứ tự cột; so sánh thấy khác khi chỉ đổi nước', () => {
    const split = mix({ asian: 3, asianDetail: detail({ korean: 1 }) })
    expect(guestMixValues(split)).toEqual([0, 0, 0, 3, 0, 0, 0, 0, 1])
    expect(guestMixValues(null)).toEqual(Array(9).fill(null))
    expect(sameGuestMix(split, { ...split, asianDetail: detail({ korean: 1 }) })).toBe(true)
    expect(sameGuestMix(split, mix({ asian: 3 }))).toBe(false)
  })

  it('tổng nhiều lượt: bốn nước + Á khác + chưa tách = NNN Á', () => {
    expect(guestMixTotalsFromRow({
      ...row({ guests_asian: 9, guests_chinese: 2, guests_indian: 0, guests_japanese: 0, guests_korean: 3 }),
      guests_asian_unsplit: '3', guests_unclassified: 0,
    }).asianCountries).toEqual({ chinese: 2, indian: 0, japanese: 0, korean: 3, other: 1, unsplit: 3 })
  })
})

describe('guestMixFromRow', () => {
  it('năm cột NULL là chưa phân loại; số 0 vẫn là đã phân loại', () => {
    expect(guestMixFromRow(row({
      guests_local: null, guests_russian: null, guests_european: null, guests_asian: null, guests_foreign_unknown: null,
    }))).toBeNull()
    expect(guestMixFromRow(row({ guests_russian: 2 }))).toEqual(mix({ russian: 2 }))
  })
})

describe('guestMixText', () => {
  it.each([
    [mix({ local: 2, russian: 2, asian: 1 }), 'Local 2, NNN Nga 2, NNN Á 1'],
    [mix({ local: 2, russian: 2, asian: 1, asianDetail: detail({ korean: 1 }) }), 'Local 2, NNN Nga 2, NNN Á 1: Hàn 1'],
    [mix({ asian: 4, asianDetail: detail({ chinese: 1, japanese: 1 }) }), 'NNN Á 4: Trung 1, Nhật 1, Á khác 2'],
    [mix({ foreignUnknown: 2 }), 'NNN chưa rõ 2'],
    [mix({ local: 1, european: 3 }), 'Local 1, NNN Âu 3'],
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
    expect(result).toContain(': Khách 1 4p (Local 2, NNN Nga 2) 20h00 (hotline)')
    expect(result).toContain(': Khách 2 4p 20h00 (hotline)')
    expect(result).toContain(': Khách 3 4p 20h00 (hotline)')
    expect(result).toContain(': Vãng lai 2p (NNN chưa rõ 2) 21h00 (walk-in) ✅')
  })

  const statistics = (guestMix?: GuestMixTotals) => text(guestMix ? { guestMix } : {})
    .split('\n').filter((line) => line.startsWith('Local:'))

  it('dòng thống kê nằm ngay sau Tổng khách đã đến', () => {
    expect(text({ guestMix: totals({ local: 5, russian: 2, european: 1 }) }))
      .toContain('Tổng khách đã đến: 0\nLocal: 5 | Khách NNN: 3 (NNN Âu 1, NNN Nga 2, NNN Á 0)\n\n')
  })

  it('có Chưa rõ và Chưa phân loại thì in thêm', () => {
    expect(statistics(totals({ local: 5, asian: 1, foreignUnknown: 4 })))
      .toEqual(['Local: 5 | Khách NNN: 5 (NNN Âu 0, NNN Nga 0, Chưa rõ 4, NNN Á 1)'])
    expect(statistics(totals({ local: 5 }, 7)))
      .toEqual(['Local: 5 | Khách NNN: 0 (NNN Âu 0, NNN Nga 0, NNN Á 0) | Chưa phân loại: 7'])
  })

  describe('việc 103: MID9 và Blank tách hai dòng ngay dưới Tổng khách', () => {
    const split = (guestMix: GuestMixTotals, guests = guestMixTotal(guestMix) + guestMix.unclassified) => {
      const lines = text({ guestMix, splitGuestMix: true, shiftTotals: { tables: 3, guests, outTables: 0, cancelledTables: 0 } }).split('\n')
      const from = lines.indexOf(`Tổng bàn/ Tổng khách: 3/${guests}`)
      return { block: lines.slice(from + 1, lines.indexOf('Tổng bàn Walk-in: 0')), all: lines.join('\n') }
    }

    it('đúng mẫu, cộng lại bằng Tổng khách, không còn dòng gộp cũ', () => {
      const { block, all } = split(totals({ local: 5, russian: 2, european: 1, asian: 4 }, 0, { chinese: 1, korean: 2, unsplit: 1 }))
      expect(block).toEqual(['Tổng khách Local: 5', 'Tổng khách NNN: 7 (NNN Âu 1, NNN Nga 2, NNN Á 4: Trung 1, Hàn 2, chưa tách nước 1)'])
      expect(all).not.toContain('Local: 5 |')
      expect(all).toContain('Tổng khách đã đến: 0\n\n')
    })

    it('ca trống vẫn đủ hai dòng', () => {
      expect(split(totals()).block)
        .toEqual(['Tổng khách Local: 0', 'Tổng khách NNN: 0 (NNN Âu 0, NNN Nga 0, NNN Á 0)'])
    })

    it('NNN chưa rõ nằm trong ngoặc; khách cũ chưa phân loại in riêng, không gộp vào Local', () => {
      expect(split(totals({ local: 1, asian: 1, foreignUnknown: 4 }, 7), 13).block).toEqual([
        'Tổng khách Local: 1', 'Tổng khách NNN: 5 (NNN Âu 0, NNN Nga 0, Chưa rõ 4, NNN Á 1)', 'Khách chưa phân loại: 7',
      ])
      expect(split(totals({}, 7)).block).toContain('Khách chưa phân loại: 7')
    })

    it('Tổng khách có số Lễ tân tự điền mà lệch thì báo ra', () => {
      expect(split(totals({ local: 5 }), 9).block.at(-1))
        .toBe('Lưu ý: hệ thống đếm 5 khách, Tổng khách ghi 9 vì có số Lễ tân tự điền')
    })
  })

  it('21GAM: phần thống kê giữ nguyên từng ký tự', () => {
    const block = (options: Partial<DailyBookingTextInput>) => {
      const whole = text({ shiftTotals: { tables: 3, guests: 12, outTables: 1, cancelledTables: 2 }, ...options })
      return whole.slice(whole.indexOf('_____'))
    }
    const expected = (mixLine: string) => `_____
Bàn Out: 1

Bàn Huỷ: 2

Danh sách bàn đặt 21Gam T3, 22/12

Khách vào trước 21:30: 0
Khách vào sau 21:30: 0
Tổng bàn/ Tổng khách: 3/12
Tổng bàn Walk-in: 0
Tổng bàn Đã đặt: 0
Tổng bàn Đang sử dụng: 0
Bàn khách từng đặt bàn O: 0
Bàn khách chưa từng đặt bàn N: 0
Tổng khách đã đến: 0${mixLine}

⭐️Sếp đặt
💎Khách cổ đông
O Khách từng đặt bàn
N Khách chưa từng đặt
📌Chỉ định
🎂Sinh nhật
📝Khách sự kiện
✅bàn đã tới
`
    expect(block({})).toBe(expected(''))
    expect(block({ guestMix: totals({}, 12) })).toBe(expected(''))
    expect(block({ guestMix: totals({ local: 5, russian: 3 }, 4) }))
      .toBe(expected('\nLocal: 5 | Khách NNN: 3 (NNN Âu 0, NNN Nga 3, NNN Á 0) | Chưa phân loại: 4'))
  })

  it('cả ca chưa phân loại lượt nào thì text không đổi một ký tự', () => {
    expect(text({ guestMix: totals({}, 12) })).toBe(text({}))
  })
})

describe('combineReports', () => {
  const report = (guestMix: GuestMixTotals): BusinessReport => ({
    range: { from: '2026-12-22', to: '2026-12-22' },
    totals: {
      revenueVnd: 0, subtotalVnd: 0, vatVnd: 0, paidBills: 0, averageBillVnd: null, visits: 1, guests: 6, guestMix,
      tableTurns: 0, revenuePerGuestVnd: null, outstandingVnd: 0, outstandingBills: 0,
      spendBasis: { revenueVnd: 0, guests: 6 }, ipos: { bills: 0, revenueVnd: 0, missingNights: 0, pendingNights: 0, ignoredAppBills: 0 },
    },
    byDate: [{ source: 'APP', gap: false, ignoredAppBills: 0, businessDate: '2026-12-22', revenueVnd: 0, paidBills: 0, visits: 1, guests: 6, guestMix }],
    bySource: [],
  })

  it('cộng tệp khách các quán ở tổng và từng ngày, không sửa báo cáo gốc', () => {
    const first = report(totals({ local: 2, russian: 3 }, 1))
    const second = report(totals({ asian: 1, european: 2 }, 3, { korean: 1 }))
    const expected = totals({ local: 2, russian: 3, european: 2, asian: 1 }, 4, { korean: 1 })
    const combined = combineReports([{ venueId: 1, report: first }, { venueId: 2, report: second }])
    expect(combined.totals.guestMix).toEqual(expected)
    expect(combined.byDate[0]?.guestMix).toEqual(expected)
    expect(first.byDate[0]?.guestMix).toEqual(totals({ local: 2, russian: 3 }, 1))
  })
})
