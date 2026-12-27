/**
 * TU-51 — nội dung và định dạng text xuất cho Lễ tân.
 *
 * Bốn yêu cầu được khoá ở đây:
 *   §4.1 thứ tự Khu A theo sơ đồ thực tế: A0 → A10 → A1 → A2 → …, kể cả mã nhiều chữ số.
 *   §4.3 dấu `+` chỉ dành cho cụm ghép ĐANG hoạt động. Cùng booking không phải là ghép, và
 *        lịch sử ghép không được làm bàn đã tách dính lại với nhau.
 *   §4.2 / §4.4 (17/12/2026) Bàn Out, Bàn Huỷ tự đếm từ `shiftTotals`.
 *   §4.5 / §4.6 nhãn khách đổi tên; từ 08/12/2026 các số lấy từ cửa sổ Đếm khách.
 *
 * `groupId` ở đây là trạng thái ghép đang hiệu lực mà read model cung cấp — xem câu SQL trong
 * `booking-export.ts`: nó chỉ lấy cụm LAYOUT còn thành viên hiệu lực và cụm CLAIM chưa dissolve
 * của đúng ngày nghiệp vụ, nên dữ liệu lịch sử tới đây đã là `null`. Trường hợp "lịch sử không
 * còn hiệu lực" được kiểm thêm trên database thật trong `tu51-export-merge.mysql.test.ts`.
 */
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

/** Mã bàn của một spec: `'A5'` và `'A5#7'` đều là bàn A5. */
function codeOf(spec: string): string {
  return spec.split('#')[0]!
}

/**
 * Cụm ghép mà các spec mô tả: `'A5#7'` là bàn A5 đang thuộc cụm số 7.
 *
 * Từ feedback 04/12/2026, cụm ghép thuộc **sơ đồ** chứ không thuộc booking, nên spec đi vào
 * `layout` thay vì vào `tables` của booking.
 */
function groupsOf(specs: string[]): Record<string, number> {
  const groups: Record<string, number> = {}
  for (const spec of specs) {
    const [code, group] = spec.split('#')
    if (group !== undefined) groups[code!.toUpperCase()] = Number(group)
  }
  return groups
}

/**
 * Cụm ghép mà từng booking mô tả qua spec của nó, để `input()` dựng đúng sơ đồ mà câu test muốn
 * mà không phải viết lại toàn bộ lời gọi.
 */
const specGroups = new WeakMap<DailyBookingTextItem, Record<string, number>>()

function booking(id: number, specs: string[], options: Partial<DailyBookingTextItem> = {}): DailyBookingTextItem {
  const item: DailyBookingTextItem = {
    id,
    guestName: `Khách ${id}`,
    partySize: 2,
    expectedAt: new Date('2026-11-28T13:00:00.000Z'),
    checkedInAt: null,
    status: 'BOOKED',
    sourceCode: 'HOTLINE',
    socialPlatform: null,
    honorific: null,
    tableCodes: specs.map(codeOf),
    metadata,
    ...options,
  }
  specGroups.set(item, groupsOf(specs))
  return item
}

/**
 * Sơ đồ mặc định là sơ đồ thật, cộng các cụm ghép mà `specs` của booking mô tả.
 * Truyền `layout` tường minh khi test cần một sơ đồ khác.
 */
const zeroCount = {
  arrivedBefore: 0, arrivedAfter: 0, arrivedTotal: 0, bookedTables: 0, bookedGuests: 0, returningGuests: 0, newGuests: 0,
}

function input(
  bookings: DailyBookingTextItem[],
  options: Partial<DailyBookingTextInput> & { groups?: Record<string, number> } = {},
): DailyBookingTextInput {
  const { groups, ...rest } = options
  const fromSpecs = Object.assign({}, ...bookings.map((item) => specGroups.get(item) ?? {})) as Record<string, number>
  return {
    businessDate: '2026-11-28',
    layout: venueLayout({ ...barSeatPairs(), ...fromSpecs, ...groups }),
    walkIns: [],
    bookings,
    waitlistCount: 0,
    guestCount: { arrivedBefore: 0, arrivedAfter: 0, arrivedTotal: 0, bookedTables: 0, bookedGuests: 0, returningGuests: 0, newGuests: 0 },
    liveCounts: { walkInTables: 0, bookedTables: 0, inUseTables: 0 },
    ...rest,
  }
}

/** Các dòng bàn có dữ liệu booking, theo đúng thứ tự xuất hiện trong text. */
function filledRows(text: string): string[] {
  return text.split('\n').filter((line) => /^-\S.*: \S/.test(line))
}

/** Nhãn bàn của những dòng có dữ liệu, ví dụ `['A5+A6', 'B3']`. */
function tableLabels(text: string): string[] {
  return filledRows(text).map((line) => line.slice(1, line.indexOf(':')).replace(' (sofa)', ''))
}

describe('TU-51 §4.1 thứ tự bàn Khu A', () => {
  it('xuất A0 trước A10, A10 trước A1 rồi mới A2, A3…', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A3']), booking(2, ['A1']), booking(3, ['A10']),
      booking(4, ['A0']), booking(5, ['A2']),
    ]))
    expect(tableLabels(text)).toEqual(['A0', 'A10', 'A1', 'A2', 'A3'])
  })

  it('giữ nguyên thứ tự này dù dữ liệu vào theo chiều nào', () => {
    const codes = ['A0', 'A10', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6']
    const forward = formatDailyBookingText(input(codes.map((code, index) => booking(index + 1, [code]))))
    const backward = formatDailyBookingText(input([...codes].reverse().map((code, index) => booking(index + 1, [code]))))
    expect(tableLabels(forward)).toEqual(codes)
    expect(tableLabels(backward)).toEqual(codes)
  })

  it('mã nhiều chữ số ngoài danh sách xếp sau danh sách và theo số, không gom vào chỗ A1', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A11']), booking(2, ['A1']), booking(3, ['A7']),
      booking(4, ['A10']), booking(5, ['A12']), booking(6, ['A0']),
    ], { layout: [...venueLayout(barSeatPairs()), extraTable('A11', 'A'), extraTable('A12', 'A')] }))
    expect(tableLabels(text)).toEqual(['A0', 'A10', 'A1', 'A7', 'A11', 'A12'])
  })

  it('không đổi thứ tự các khu khác', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['B3']), booking(2, ['B11', 'B12']), booking(3, ['C5']),
      booking(4, ['C4']), booking(5, ['BAR03']), booking(6, ['BAR01']),
    ]))
    // Ghế quầy in theo ô cố định của mẫu (1+2, 3+4); đây là thứ tự sẵn có và không đổi.
    expect(tableLabels(text)).toEqual(['B11', 'B12', 'B3', 'C4', 'C5', '1+2', '3+4'])
  })
})

describe('TU-51 §4.3 dấu + chỉ dành cho cụm ghép đang hoạt động', () => {
  it('hai bàn đang ghép in thành một dòng A5+A6', () => {
    const text = formatDailyBookingText(input([booking(1, ['A5#7', 'A6#7'])]))
    expect(tableLabels(text)).toEqual(['A5+A6'])
    expect(filledRows(text)).toHaveLength(1)
  })

  it('nhiều bàn đang ghép in thành một dòng duy nhất', () => {
    const text = formatDailyBookingText(input([booking(1, ['A4#9', 'A5#9', 'A6#9'])]))
    expect(tableLabels(text)).toEqual(['A4+A5+A6'])
  })

  it('hai bàn chưa từng ghép của cùng một booking phải thành hai dòng riêng', () => {
    const text = formatDailyBookingText(input([booking(1, ['A5', 'A6'])]))
    expect(tableLabels(text)).toEqual(['A5', 'A6'])
    expect(text).not.toContain('A5+A6')
  })

  it('hai bàn từng ghép nhưng đã tách phải thành hai dòng riêng', () => {
    // Sau khi Tách bàn, read model không còn thấy cụm nào đang hoạt động cho hai bàn này.
    const merged = formatDailyBookingText(input([booking(1, ['A5#7', 'A6#7'])]))
    const afterSplit = formatDailyBookingText(input([booking(1, ['A5', 'A6'])]))
    expect(tableLabels(merged)).toEqual(['A5+A6'])
    expect(tableLabels(afterSplit)).toEqual(['A5', 'A6'])
    expect(afterSplit).not.toContain('A5+A6')
  })

  it('nhiều cụm ghép độc lập không bị trộn vào nhau', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A1#11', 'A2#11']),
      booking(2, ['A5#12', 'A6#12']),
      booking(3, ['B3#13', 'B4#13']),
    ]))
    expect(tableLabels(text)).toEqual(['A1+A2', 'A5+A6', 'B3+B4'])
  })

  it('một booking vừa có cụm ghép vừa có bàn đơn: cụm một dòng, bàn đơn dòng riêng', () => {
    const text = formatDailyBookingText(input([booking(1, ['A1#11', 'A2#11', 'A5'])]))
    // Feedback 04/12/2026: cụm ghép in ĐÚNG VỊ TRÍ của bàn đầu cụm, không còn bị dồn xuống cuối
    // khu. Dồn xuống cuối chính là lý do a Hưng thấy "cụm ghép khu B, C bị mất" khi soi theo mẫu.
    expect(tableLabels(text)).toEqual(['A1+A2', 'A5'])
    expect(filledRows(text).every((line) => line.includes('Khách 1'))).toBe(true)
  })

  it('hai cụm ghép khác nhau trong cùng một booking vẫn là hai dòng', () => {
    const text = formatDailyBookingText(input([booking(1, ['A1#11', 'A2#11', 'A5#12', 'A6#12'])]))
    expect(tableLabels(text)).toEqual(['A1+A2', 'A5+A6'])
  })

  it('cụm ghép liên khu đi vào mục LIÊN KHU, bàn rời của cùng booking về khu của nó', () => {
    const text = formatDailyBookingText(input([booking(1, ['A5#7', 'B3#7', 'C4'])]))
    expect(text).toContain('LIÊN KHU')
    expect(tableLabels(text)).toEqual(['C4', 'A5+B3'])
  })

  it('a Hưng 08/12/2026: B11 và B12 là hai bàn riêng, chưa ghép thì hai dòng', () => {
    const text = formatDailyBookingText(input([booking(1, ['B11', 'B12'])]))
    expect(tableLabels(text)).toEqual(['B11', 'B12'])
  })

  it('a Hưng 08/12/2026: B11+B12 đang ghép thì in chung một dòng như mọi bàn khác', () => {
    const text = formatDailyBookingText(input([booking(1, ['B11#21', 'B12#21'])]))
    expect(tableLabels(text)).toEqual(['B11+B12'])
  })

  it('ghế quầy trong cùng một ô vẫn in theo ô cố định của mẫu', () => {
    const text = formatDailyBookingText(input([booking(1, ['BAR09', 'BAR10'])]))
    expect(text).toContain('-9+10: Khách 1')
  })

  it('a Hưng 07/12/2026: booking không còn bàn nào trên sơ đồ không in mục CHƯA GÁN BÀN', () => {
    const text = formatDailyBookingText(input([
      booking(1, [], { status: 'CHECKED_IN' }),
      booking(2, ['A5']),
    ]))
    expect(text).not.toContain('CHƯA GÁN BÀN')
    expect(text).not.toContain('Chưa gán')
    expect(tableLabels(text)).toEqual(['A5'])
  })

  it('a Hưng 07/12/2026: walk-in không còn bàn và mã bàn lạ cũng không sinh mục CHƯA GÁN BÀN', () => {
    const text = formatDailyBookingText(input([booking(1, ['ZZ9'])], {
      walkIns: [{ id: 9, guestName: 'Khách Walk-in', partySize: 2, startedAt: new Date('2026-11-28T12:00:00.000Z'), tableCodes: [] }],
    }))
    expect(text).not.toContain('CHƯA GÁN BÀN')
    expect(filledRows(text)).toEqual([])
  })

  it('a Hưng 08/12/2026: ba dòng bàn tự đếm nằm ngay dưới Tổng bàn/ Tổng khách', () => {
    const text = formatDailyBookingText(input([booking(1, ['A5'])], {
      liveCounts: { walkInTables: 3, bookedTables: 1, inUseTables: 4 },
    }))
    expect(text).toContain(
      'Tổng bàn/ Tổng khách: 3/0\nTổng bàn Walk-in: 3\nTổng bàn Đã đặt: 1\nTổng bàn Đang sử dụng: 4\nBàn khách từng đặt bàn O:',
    )
  })

  it('a Hưng 07/12/2026: ngày chưa mở Walk-in nào vẫn in Tổng bàn Walk-in: 0', () => {
    expect(formatDailyBookingText(input([]))).toContain('Tổng bàn Walk-in: 0')
  })
})

describe('TU-51 §4.2 §4.4 các mục để trống', () => {
  it('17/12/2026: Bàn Out và Bàn Huỷ in số đã đếm (shiftTotals)', () => {
    const text = formatDailyBookingText({
      ...input([
        booking(1, ['A1']),
        booking(2, ['A2'], { status: 'CANCELLED' }),
        booking(3, ['A3'], { status: 'CANCELLED' }),
      ]),
      shiftTotals: { tables: 7, guests: 25, cancelledTables: 2, outTables: 4 },
    })
    expect(text).toContain('_____\nBàn Out: 4\n\nBàn Huỷ: 2')
    expect(text).toContain('Tổng bàn/ Tổng khách: 7/25')
  })

  it('a Hưng 08/12/2026: hai mốc 21:30 lấy số Lễ tân nhập ở cửa sổ Đếm khách, không tự tính', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A1'], { expectedAt: new Date('2026-11-28T13:00:00.000Z') }),
      booking(2, ['A2'], { expectedAt: new Date('2026-11-28T16:00:00.000Z') }),
    ], { guestCount: { ...zeroCount, arrivedBefore: 7, arrivedAfter: 11 } }))
    expect(text).toContain('Khách vào trước 21:30: 7\nKhách vào sau 21:30: 11')
  })
})

describe('TU-51 §4.5 §4.6 nhãn khách và các số tự tính', () => {
  it('đổi nhãn khách quen / khách mới theo nghiệp vụ mới', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A1'], { metadata: { ...metadata, returningCustomer: true } }),
      booking(2, ['A2'], { metadata: { ...metadata, returningCustomer: false } }),
    ], { guestCount: { ...zeroCount, returningGuests: 3, newGuests: 4 } }))
    // a Hưng 08/12/2026: số O / N lấy từ cửa sổ Đếm khách, không đếm từ booking.
    expect(text).toContain('Bàn khách từng đặt bàn O: 3')
    expect(text).toContain('Bàn khách chưa từng đặt bàn N: 4')
    // Trên dòng bàn và trong chú giải, ký hiệu là chữ `O` / `N`, không icon.
    expect(text).toContain('-A1 (sofa): Khách 1 2p 20h00 (hotline) O')
    expect(text).toContain('-A2 (sofa): Khách 2 2p 20h00 (hotline) N')
    expect(text).toContain('O Khách từng đặt bàn')
    expect(text).toContain('N Khách chưa từng đặt')
    expect(text).not.toMatch(/[ⓄⓃ🔥🆕]/u)
    expect(text).not.toContain('Bàn khách quen O')
    expect(text).not.toContain('Bàn khách mới N')
  })

  it('cửa sổ Đếm khách chưa nhập thì mọi số lấy từ đó in 0', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A1'], { partySize: 4, status: 'CHECKED_IN', metadata: { ...metadata, returningCustomer: true } }),
      booking(2, ['A2'], { partySize: 3 }),
    ]))
    for (const line of [
      'Khách vào trước 21:30: 0', 'Khách vào sau 21:30: 0', 'Tổng bàn/ Tổng khách: 0/0',
      'Bàn khách từng đặt bàn O: 0', 'Bàn khách chưa từng đặt bàn N: 0', 'Tổng khách đã đến: 0',
    ]) expect(text).toContain(`${line}\n`)
  })

  it('Tổng bàn/ Tổng khách (không có shiftTotals: theo bàn/khách đặt) và Tổng khách đã đến', () => {
    const text = formatDailyBookingText(input([booking(1, ['A5#7', 'A6#7'], { partySize: 8 })], {
      guestCount: { ...zeroCount, bookedTables: 9, bookedGuests: 42, arrivedTotal: 18 },
    }))
    expect(text).toContain('Tổng bàn/ Tổng khách: 9/42')
    expect(text).toContain('Tổng khách đã đến: 18')
  })
})

describe('TU-51 §5 kiểm tra đầu ra text', () => {
  it('không có booking: vẫn đủ tiêu đề, các khu, mục trống và tổng bằng 0', () => {
    const text = formatDailyBookingText(input([]))
    expect(text.split('\n')[0]).toBe('Danh sách bàn đặt 21Gam T7, 28/11')
    for (const zone of ['KHU A', 'KHU B', 'KHU C', 'QUẦY BAR']) expect(text).toContain(zone)
    expect(text).toContain('Tổng bàn/ Tổng khách: 0/0')
    expect(text).toContain('Bàn Out: 0\n')
    expect(filledRows(text)).toEqual([])
    expect(text.endsWith('\n')).toBe(true)
  })

  it('tiêu đề dùng đúng thứ của ngày kinh doanh, kể cả khi xuất sau nửa đêm', () => {
    // 28/11/2026 là thứ Bảy; ca đêm đó kéo sang 29/11 nhưng tiêu đề phải vẫn là T7, 28/11.
    expect(formatDailyBookingText(input([], { businessDate: '2026-11-28' }))).toContain('21Gam T7, 28/11')
    expect(formatDailyBookingText(input([], { businessDate: '2026-11-29' }))).toContain('21Gam CN, 29/11')
  })

  it('xuống dòng rõ ràng: không có dòng trắng kép và mỗi mục trên một dòng', () => {
    const text = formatDailyBookingText(input([booking(1, ['A1#11', 'A2#11'])]))
    expect(text).not.toMatch(/\n{3}/)
    expect(text.split('\n').filter((line) => line.startsWith('Khách vào'))).toEqual([
      'Khách vào trước 21:30: 0',
      'Khách vào sau 21:30: 0',
    ])
  })

  it('nhiều booking, cụm ghép và bàn đơn xen kẽ vẫn ra đúng thứ tự', () => {
    const text = formatDailyBookingText(input([
      booking(1, ['A10'], { partySize: 2 }),
      booking(2, ['A1#11', 'A2#11'], { partySize: 6 }),
      booking(3, ['A0'], { partySize: 3 }),
      booking(4, ['A5', 'A6'], { partySize: 4 }),
      booking(5, ['B3#13', 'B4#13'], { partySize: 5 }),
    ], { waitlistCount: 2 }))
    // Cụm A1+A2 nằm ở chỗ A1 trong mẫu, trước A5 và A6 — không còn ở cuối khu A.
    expect(tableLabels(text)).toEqual(['A0', 'A10', 'A1+A2', 'A5', 'A6', 'B3+B4'])
    expect(text).toContain('-BC (Bàn Chờ +2):')
  })
})

describe('mục SOCIAL (22/12/2026)', () => {
  const group = (guestName: string | null, partySize: number, minute = 10) => ({
    guestName, partySize, guestMix: null, startedAt: new Date(`2026-11-28T16:${minute}:00.000Z`),
  })

  it('đứng sau các khu, trước vạch kẻ; nhóm có tên từng dòng, khách lẻ gộp dòng cuối', () => {
    const text = formatDailyBookingText(input([], {
      socialGroups: [
        group(null, 3),
        { ...group('Anh Nam', 4), guestMix: { local: 1, russian: 3, european: 0, asian: 0, foreignUnknown: 0 } },
        group(null, 2),
      ],
    }))
    expect(text).toContain([
      'SOCIAL (3 nhóm, 9 khách)', '-Anh Nam 4p (Local 1, NNN Nga 3) 23h10', '-Khách lẻ: 5p (2 nhóm)', '_____',
    ].join('\n\n'))
  })

  it('chỉ có nhóm có tên thì không có dòng Khách lẻ', () => {
    expect(formatDailyBookingText(input([], { socialGroups: [group('Chị An', 2, 20)] }))).not.toContain('Khách lẻ')
  })

  it('không có nhóm nào thì text y nguyên như trước', () => {
    const text = formatDailyBookingText(input([], { socialGroups: [] }))
    expect(text).toBe(formatDailyBookingText(input([])))
    expect(text).not.toContain('SOCIAL')
  })
})
