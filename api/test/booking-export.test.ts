import { describe, expect, it } from 'vitest'

import {
  formatDailyBookingText,
  type BookingExportMetadata,
  type DailyBookingTextInput,
  type DailyBookingTextItem,
} from '../src/modules/bookings/booking-export.js'
import { barSeatPairs, extraTable, venueLayout } from './support/export-layout.js'

const metadata: BookingExportMetadata = {
  bossTable: false,
  returningCustomer: null,
  designated: false,
  birthday: false,
  round: null,
}

function booking(
  id: number,
  tableCodes: string[],
  options: Partial<DailyBookingTextItem> = {},
): DailyBookingTextItem {
  return {
    id,
    guestName: `Khách ${id}`,
    partySize: 2,
    expectedAt: new Date('2026-10-31T13:00:00.000Z'),
    checkedInAt: null,
    status: 'BOOKED',
    sourceCode: 'HOTLINE',
    socialPlatform: null,
    honorific: null,
    tableCodes,
    metadata,
    ...options,
  }
}

/**
 * Feedback 04/12/2026: dòng trong text sinh từ sơ đồ, nên mọi test đều phải cấp `layout`.
 * Mặc định lấy sơ đồ thật với các cặp ghế quầy như mẫu Lễ tân đang dùng.
 */
function input(bookings: DailyBookingTextItem[], options: Partial<DailyBookingTextInput> = {}): DailyBookingTextInput {
  return {
    businessDate: '2026-10-31',
    layout: venueLayout(barSeatPairs()),
    walkIns: [],
    bookings,
    waitlistCount: 0,
    guestCount: { arrivedBefore: 0, arrivedAfter: 0, arrivedTotal: 0, bookedTables: 0, bookedGuests: 0, returningGuests: 0, newGuests: 0 },
    liveCounts: { walkInTables: 0, bookedTables: 0, inUseTables: 0 },
    ...options,
  }
}

describe('daily Zalo booking text formatter', () => {
  it('K1 derives the Vietnamese weekday from businessDate without the runtime timezone', () => {
    expect(formatDailyBookingText(input([]))).toMatch(/^Danh sách bàn đặt 21Gam T7, 31\/10\n/)
  })

  it('K2 keeps the confirmed zone and table order, including combined B and Bar tables', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A10']),
      booking(2, ['A2']),
      booking(3, ['B21', 'B22']),
      booking(4, ['B11', 'B12']),
      booking(5, ['C5']),
      booking(6, ['BAR20', 'BAR21']),
      booking(7, ['BAR01', 'BAR02']),
      booking(8, ['A7']),
    ]))
    expect(text.indexOf('KHU A')).toBeLessThan(text.indexOf('KHU B'))
    expect(text.indexOf('KHU B')).toBeLessThan(text.indexOf('KHU C'))
    expect(text.indexOf('KHU C')).toBeLessThan(text.indexOf('QUẦY BAR'))
    // TU-51: A0 trước A10, A10 trước A1/A2; mã ngoài danh sách (A7) xếp sau cùng.
    expect(text.indexOf('-A0:')).toBeLessThan(text.indexOf('-A10:'))
    expect(text.indexOf('-A10:')).toBeLessThan(text.indexOf('-A2 (sofa):'))
    expect(text.indexOf('-A2 (sofa):')).toBeLessThan(text.indexOf('-A7:'))
    expect(text.indexOf('-B11 (sofa):')).toBeLessThan(text.indexOf('-B12 (sofa):'))
    expect(text.indexOf('-B12 (sofa):')).toBeLessThan(text.indexOf('-B21 (sofa):'))
    expect(text.indexOf('1+2:')).toBeLessThan(text.indexOf('20+21:'))
  })

  it('K3 uses the real waitlist count supplied by the read model', () => {
    expect(formatDailyBookingText(input([], { waitlistCount: 2 }))).toContain('BC (Bàn Chờ +2)')
  })

  it('K4 separates checked-in, out-of-service, cancelled and active totals', () => {
    const checkedIn = booking(1, ['A1'], {
      partySize: 4,
      status: 'CHECKED_IN',
      checkedInAt: new Date('2026-10-31T13:15:00.000Z'),
    })
    const cancelled = booking(2, ['B3'], { partySize: 9, status: 'CANCELLED' })
    const text = formatDailyBookingText(input([checkedIn, cancelled]))
    expect(text).toContain('-A1 (sofa): Khách 1 4p 20h00 (hotline) ✅')
    // TU-51: hai mục này là ô trống cho Lễ tân tự điền, không còn đếm tự động.
    expect(text).toContain('Bàn Out:\n')
    expect(text).toContain('Bàn Huỷ:\n')
    // a Hưng 08/12/2026: số tổng lấy từ cửa sổ Đếm khách (ở đây chưa nhập nên 0), không đếm booking.
    expect(text).toContain('Tổng bàn đặt/ Tổng khách đặt: 0/0')
    expect(text).toContain('Tổng khách đã đến: 0\n\n')
  })

  it('prints only explicit icon metadata and never infers it from names', () => {
    const explicit = booking(1, ['A1'], {
      metadata: { bossTable: true, returningCustomer: true, designated: true, birthday: true, round: 2 },
    })
    const suspiciousName = booking(2, ['A2'], { guestName: 'Boss khách quen sinh nhật vòng 1' })
    const text = formatDailyBookingText(input([explicit, suspiciousName]))
    expect(text).toContain('-A1 (sofa): Khách 1 2p 20h00 (hotline) ⭐️ O 📌 🎂 2️⃣')
    expect(text).toContain('-A2 (sofa): Boss khách quen sinh nhật vòng 1 2p 20h00 (hotline)\n')
    expect(text).not.toContain('(hotline) 1️⃣')
  })

  it('feedback 14/12/2026: booking phiên 1 không in ký hiệu phiên, phiên 2/3 vẫn in 2️⃣/3️⃣', () => {
    const first = booking(1, ['A1'], { metadata: { ...metadata, round: 1 } })
    const third = booking(2, ['A2'], { metadata: { ...metadata, round: 3 } })
    const text = formatDailyBookingText(input([first, third]))
    expect(text).toContain('-A1 (sofa): Khách 1 2p 20h00 (hotline)\n')
    expect(text).toContain('-A2 (sofa): Khách 2 2p 20h00 (hotline) 3️⃣')
    expect(text).not.toContain('1️⃣')
  })

  it('prints O for a returning guest, N for a new one and nothing when unclassified', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A1'], { metadata: { ...metadata, returningCustomer: true } }),
      booking(2, ['A2'], { metadata: { ...metadata, returningCustomer: false } }),
      booking(3, ['A3'], { metadata }),
    ]))
    expect(text).toContain('-A1 (sofa): Khách 1 2p 20h00 (hotline) O\n')
    expect(text).toContain('-A2 (sofa): Khách 2 2p 20h00 (hotline) N\n')
    expect(text).toContain('-A3 (sofa): Khách 3 2p 20h00 (hotline)\n')
    expect(text).not.toContain('🔥')
  })

  it('K5 uses an explicit privacy allowlist and redacts phone-like guest text', () => {
    const leakedShape = {
      // 13/12/2026: `phoneNumber` là trường chính thức (server chỉ điền khi người xuất có
      // `customer.phone.reveal`), nên không còn nằm trong danh sách trường "rò rỉ".
      ...booking(1, ['A1'], { guestName: 'Khách 0987 654 321' }),
      phoneE164: '+84987654321',
      phoneLast3: '321',
      note: 'gọi 0901234567',
    }
    const text = formatDailyBookingText(input([leakedShape]))
    expect(text).toContain('Khách [đã ẩn SĐT]')
    expect(text).not.toContain('0987')
    expect(text).not.toContain('+849')
    expect(text).not.toContain('321')
    expect(text).not.toContain('0901234567')
  })

  it('reports verified zero values and keeps unclassified bookings out of O/N', () => {
    const text = formatDailyBookingText(input([booking(1, ['A1'])]))
    expect(text).toContain('Bàn khách từng đặt bàn O: 0')
    expect(text).toContain('Bàn khách chưa từng đặt bàn N: 0')
  })

  it('a Hưng 08/12/2026: O/N và bàn/khách đặt lấy từ cửa sổ Đếm khách, không đếm từ booking', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A1', 'A2'], { metadata: { ...metadata, returningCustomer: true } }),
      booking(2, ['B3'], { metadata: { ...metadata, returningCustomer: false } }),
      booking(3, ['C4'], { metadata }),
    ], {
      guestCount: {
        arrivedBefore: 12, arrivedAfter: 6, arrivedTotal: 18, bookedTables: 9, bookedGuests: 42,
        returningGuests: 5, newGuests: 7,
      },
      liveCounts: { walkInTables: 2, bookedTables: 3, inUseTables: 4 },
    }))
    expect(text).toContain([
      'Khách vào trước 21:30: 12',
      'Khách vào sau 21:30: 6',
      'Tổng bàn đặt/ Tổng khách đặt: 9/42',
      'Tổng bàn Walk-in: 2',
      'Tổng bàn Đã đặt: 3',
      'Tổng bàn Đang sử dụng: 4',
      'Bàn khách từng đặt bàn O: 5',
      'Bàn khách chưa từng đặt bàn N: 7',
      'Tổng khách đã đến: 18',
    ].join('\n'))
  })

  it('does not drop bookings from a catalog zone outside the confirmed fixed list', () => {
    const otherZone = booking(1, ['T1'], {
      tableCodes: ['T1'],
    })
    // Feedback 04/12/2026: dòng trong text sinh từ sơ đồ, nên khu ngoài A/B/C/Bar phải có mặt
    // trong `layout` mới in ra được mục riêng của nó.
    const text = formatDailyBookingText(input([otherZone], {
      layout: [...venueLayout(barSeatPairs()), extraTable('T1', 'MAIN', { zoneName: 'Sảnh chính' })],
    }))
    expect(text).toContain('KHU Sảnh chính')
    expect(text).toContain('T1:')
  })

  it('matches the approved compact Zalo layout, including empty tables, source and honorific', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A6'], {
        guestName: 'abc', partySize: 4, status: 'CHECKED_IN', honorific: 'MR',
        expectedAt: new Date('2026-11-01T14:20:00.000Z'),
      }),
      booking(2, ['BAR09', 'BAR10'], {
        guestName: 'vũ', partySize: 3, sourceCode: 'SOCIAL', socialPlatform: 'FB',
        expectedAt: new Date('2026-11-01T14:15:00.000Z'),
      }),
    ], { businessDate: '2026-11-01' }))

    expect(text).toContain('Danh sách bàn đặt 21Gam CN, 1/11\n\nKHU A')
    expect(text).toContain('-BC (Bàn Chờ +0):\n\n-A0:')
    expect(text).toContain('-A6 (sofa): Mr abc 4p 21h20 (hotline) ✅')
    expect(text).toContain('QUẦY BAR\n\n-1+2:')
    expect(text).toContain('-9+10: vũ 3p 21h15 (FB)')
    expect(text).toContain('_____\nBàn Out:\n\nBàn Huỷ:')
    expect(text.match(/Danh sách bàn đặt 21Gam CN, 1\/11/g)).toHaveLength(2)
    expect(text).toContain('Khách vào trước 21:30: 0\nKhách vào sau 21:30: 0')
    expect(text).toContain('⭐️Sếp đặt\n💎Khách cổ đông\nO Khách từng đặt bàn\nN Khách chưa từng đặt\n📌Chỉ định\n🎂Sinh nhật\n📝Khách sự kiện\n✅bàn đã tới\n2️⃣ bàn đặt phiên 2\n3️⃣ bàn đặt phiên 3')
  })
})

/**
 * Kế hoạch 3 cơ sở, Task 7: cơ sở có `venue_settings.export_zone_order` in khu
 * theo đúng thứ tự đó. Cơ sở 1 không có cấu hình nên giữ nguyên mọi dòng cũ
 * (các test ở trên không sửa).
 */
describe('Export text theo thứ tự khu của cơ sở mới', () => {
  const ZONES: Record<string, string> = { V: 'Khu V', D: 'Khu D', BAR: 'Quầy Bar', E: 'Khu E', G: 'Khu G' }
  const table = (code: string, zoneCode: string) => ({ code, zoneCode, zoneName: ZONES[zoneCode]!, barSeat: null, groupId: null })
  const seat = (no: number) => ({ code: `BAR${String(no).padStart(2, '0')}`, zoneCode: 'BAR', zoneName: 'Quầy Bar', barSeat: no, groupId: null })
  const mid9 = (bookings: DailyBookingTextItem[], waitlistCount = 0) => input(bookings, {
    venueName: 'MID9',
    zoneOrder: ['V', 'D', 'BAR', 'E', 'G'],
    zoneNames: ZONES,
    waitlistCount,
    layout: [table('V10', 'V'), table('V2', 'V'), table('V1', 'V'), table('D1', 'D'), seat(10), seat(2), seat(1),
      table('E1', 'E'), table('G1', 'G')],
  })

  it('Bàn Chờ đứng ở khu đầu tiên, khu xếp theo cấu hình, bàn xếp tự nhiên', () => {
    const text = formatDailyBookingText(mid9([booking(1, ['V2'])], 3))
    expect(text).toMatch(/^Danh sách bàn đặt MID9 T7, 31\/10\n/)
    expect(text).toContain('KHU V\n\n-BC (Bàn Chờ +3):\n\n-V1:\n\n-V2: Khách 1 2p 20h00 (hotline)\n\n-V10:')
    const order = ['KHU V', 'KHU D', 'QUẦY BAR', 'KHU E', 'KHU G'].map((label) => text.indexOf(`\n${label}\n`))
    expect(order.every((at) => at > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(text).toContain('QUẦY BAR\n\n-1:\n\n-2:\n\n-10:')
    expect(text).not.toContain('KHU A')
  })

  it('mốc K sớm/K sau theo quán (biên bản họp anh Bằng 14/12/2026): MID9 22:30', () => {
    const text = formatDailyBookingText(input([], { guestCountSplit: '22:30' }))
    expect(text).toContain('Khách vào trước 22:30: 0\nKhách vào sau 22:30: 0')
    expect(text).not.toContain('21:30')
  })

  it('khu mang tên riêng in đúng tên, không thêm "KHU" lần nữa; khu A của cơ sở khác không có "(sofa)"', () => {
    const text = formatDailyBookingText(input([], {
      venueName: 'Blank',
      zoneOrder: ['VIP', 'A', 'DUNG'],
      zoneNames: { VIP: 'VIP', A: 'Khu A', DUNG: 'Bàn Đứng' },
      layout: [
        { code: 'VIP', zoneCode: 'VIP', zoneName: 'VIP', barSeat: null, groupId: null },
        { code: 'A1', zoneCode: 'A', zoneName: 'Khu A', barSeat: null, groupId: null },
        { code: 'DUNG', zoneCode: 'DUNG', zoneName: 'Bàn Đứng', barSeat: null, groupId: null },
      ],
    }))
    expect(text).toContain('VIP\n\n-BC (Bàn Chờ +0):\n\n-VIP:\n\nKHU A\n\n-A1:\n\nBÀN ĐỨNG\n\n-DUNG:')
    expect(text).not.toContain('(sofa)')
  })
})
