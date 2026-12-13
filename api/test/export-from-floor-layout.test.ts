/**
 * Feedback 04/12/2026 (a Hưng) — text xuất Zalo phải đi TỪ SƠ ĐỒ BÀN.
 *
 * Yêu cầu gốc: "bàn nào đang ghép trên sơ đồ thì in một dòng nối bằng `+`; Lễ tân tách bàn,
 * ghép bàn, đặt bàn hay mở walk-in rồi bấm Xuất text thì text phải ra đúng như sơ đồ".
 *
 * Bốn triệu chứng cũ được khoá ở đây để không quay lại:
 *   1. ngày chưa có booking nào vẫn phải thấy quan hệ ghép;
 *   2. cụm ghép khu B và khu C không được biến mất khi khách đã vào bàn;
 *   3. ghế quầy theo cụm ghép thật, không theo danh sách cứng `1+2`, `3+4`…;
 *   4. khách walk-in đang ngồi mà không có booking vẫn phải có dòng.
 *
 * Những điểm này thuộc formatter nên test ở đây là đủ nhanh và đủ chặt; phần "lịch sử ghép đã
 * tách không được sinh dấu `+`" nằm trên database thật ở `tu51-export-merge.mysql.test.ts`.
 */
import { describe, expect, it } from 'vitest'

import {
  formatDailyBookingText,
  type BookingExportMetadata,
  type DailyBookingTextInput,
  type DailyBookingTextItem,
  type DailyWalkInItem,
} from '../src/modules/bookings/booking-export.js'
import { barSeatPairs, venueLayout } from './support/export-layout.js'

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
    expectedAt: new Date('2026-12-04T13:00:00.000Z'),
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

function walkIn(id: number, tableCodes: string[], options: Partial<DailyWalkInItem> = {}): DailyWalkInItem {
  return {
    id,
    guestName: `Vãng lai ${id}`,
    partySize: 3,
    startedAt: new Date('2026-12-04T14:00:00.000Z'),
    tableCodes,
    ...options,
  }
}

function input(options: Partial<DailyBookingTextInput> = {}): DailyBookingTextInput {
  return {
    businessDate: '2026-12-04',
    layout: venueLayout(barSeatPairs()),
    bookings: [],
    walkIns: [],
    waitlistCount: 0,
    guestCount: { arrivedBefore: 0, arrivedAfter: 0, arrivedTotal: 0, bookedTables: 0, bookedGuests: 0, returningGuests: 0, newGuests: 0 },
    liveCounts: { walkInTables: 0, bookedTables: 0, inUseTables: 0 },
    ...options,
  }
}

/** Nhãn bàn của mọi dòng bàn, kể cả dòng trống, theo đúng thứ tự in ra. */
function allLabels(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => /^-\S.*:/.test(line))
    .map((line) => line.slice(1, line.indexOf(':')).replace(' (sofa)', ''))
}

describe('xuất text đi từ sơ đồ bàn', () => {
  it('ngày chưa có booking nào vẫn in quan hệ ghép của sơ đồ', () => {
    const text = formatDailyBookingText(input({
      layout: venueLayout({ ...barSeatPairs(), C1: 7, C2: 7 }),
    }))
    expect(allLabels(text)).toContain('C1+C2')
    expect(allLabels(text)).not.toContain('C1')
    // Không có khách thì dòng vẫn ở đó, chỉ là ô trống cho Lễ tân điền.
    expect(text).toContain('-C1+C2:\n')
    expect(text).toContain('Tổng bàn đặt/ Tổng khách đặt: 0/0')
  })

  it('cụm ghép khu B và khu C không biến mất khi khách đã vào bàn', () => {
    const text = formatDailyBookingText(input({
      layout: venueLayout({ ...barSeatPairs(), B3: 11, B4: 11, C4: 12, C5: 12 }),
      bookings: [
        booking(1, ['B3', 'B4'], { status: 'CHECKED_IN', checkedInAt: new Date('2026-12-04T13:10:00.000Z') }),
        booking(2, ['C4', 'C5'], { status: 'CHECKED_IN', checkedInAt: new Date('2026-12-04T13:20:00.000Z') }),
      ],
    }))
    expect(text).toContain('-B3+B4: Khách 1 2p')
    expect(text).toContain('-C4+C5: Khách 2 2p')
  })

  it('tách bàn trên sơ đồ thì mất dấu + và mỗi bàn một dòng', () => {
    const booked = [booking(1, ['B3', 'B4'])]
    const merged = formatDailyBookingText(input({
      layout: venueLayout({ ...barSeatPairs(), B3: 11, B4: 11 }),
      bookings: booked,
    }))
    const split = formatDailyBookingText(input({ bookings: booked }))

    expect(allLabels(merged)).toContain('B3+B4')
    expect(allLabels(split)).not.toContain('B3+B4')
    expect(allLabels(split)).toEqual(expect.arrayContaining(['B3', 'B4']))
    // Khách giữ cả hai bàn nên sau khi tách, khách xuất hiện trên cả hai dòng.
    expect(split).toContain('-B3: Khách 1 2p')
    expect(split).toContain('-B4: Khách 1 2p')
  })

  it('ghế quầy theo cụm ghép thật, không theo danh sách cứng 1+2, 3+4', () => {
    const text = formatDailyBookingText(input({
      layout: venueLayout({ BAR02: 50, BAR03: 50 }),
    }))
    const labels = allLabels(text)
    expect(labels).toContain('2+3')
    expect(labels).toContain('1')
    expect(labels).not.toContain('1+2')
    expect(labels).not.toContain('3+4')
  })

  it('khách walk-in đang ngồi mà không có booking vẫn có dòng riêng', () => {
    const text = formatDailyBookingText(input({ walkIns: [walkIn(1, ['A5'])] }))
    expect(text).toContain('-A5 (sofa): Vãng lai 1 3p 21h00 (walk-in) ✅')
    // Walk-in không phải booking: không được cộng vào tổng bàn đặt / khách đặt.
    expect(text).toContain('Tổng bàn đặt/ Tổng khách đặt: 0/0')
  })

  it('nhiều khách trên cùng một dòng xếp theo giờ đến và ngăn bằng dấu /', () => {
    const text = formatDailyBookingText(input({
      bookings: [booking(1, ['A1'], { expectedAt: new Date('2026-12-04T15:00:00.000Z') })],
      walkIns: [walkIn(2, ['A1'], { startedAt: new Date('2026-12-04T14:00:00.000Z') })],
    }))
    expect(text).toContain('-A1 (sofa): Vãng lai 2 3p 21h00 (walk-in) ✅ / Khách 1 2p 22h00 (hotline)')
  })
})

describe('fix 13/12/2026: cụm CLAIM và SĐT', () => {
  it('ghế quầy 15, 16 ghép bằng kéo bàn trống lên khách (cụm CLAIM) in chung một dòng như sơ đồ', () => {
    const layout = venueLayout({}).map((table) => (
      table.code === 'BAR15' || table.code === 'BAR16' ? { ...table, claimGroupId: 501 } : table
    ))
    const text = formatDailyBookingText(input({
      layout,
      walkIns: [walkIn(7, ['BAR15', 'BAR16'], { partySize: 2 })],
    }))
    expect(allLabels(text)).toContain('15+16')
    expect(allLabels(text)).not.toContain('15')
    expect(allLabels(text)).not.toContain('16')
    // Khách chỉ in một lần, trên dòng ghép.
    expect(text.match(/Vãng lai 7/g)).toHaveLength(1)
  })

  it('cụm CLAIM nối thêm bàn vào cụm LAYOUT thì gộp bắc cầu thành một dòng', () => {
    const layout = venueLayout({ BAR15: 900, BAR16: 900 }).map((table) => (
      table.code === 'BAR16' || table.code === 'BAR17' ? { ...table, claimGroupId: 502 } : table
    ))
    expect(allLabels(formatDailyBookingText(input({ layout })))).toContain('15+16+17')
  })

  it('in đủ SĐT ngay sau giờ tới, trước nguồn booking', () => {
    const text = formatDailyBookingText(input({
      bookings: [booking(1, ['C4'], { phoneNumber: '0901234567' })],
    }))
    expect(text).toContain('-C4: Khách 1 2p 20h00 0901234567 (hotline)')
  })

  it('booking không có SĐT thì giữ nguyên dòng như cũ', () => {
    const text = formatDailyBookingText(input({ bookings: [booking(1, ['C4'])] }))
    expect(text).toContain('-C4: Khách 1 2p 20h00 (hotline)')
  })
})
