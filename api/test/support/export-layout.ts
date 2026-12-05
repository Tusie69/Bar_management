import type { ExportLayoutTable } from '../../src/modules/bookings/booking-export.js'

/**
 * Sơ đồ bàn thật của 21Gam, dùng cho test của formatter xuất text.
 *
 * Từ feedback 04/12/2026, text đi TỪ SƠ ĐỒ: mọi dòng trong text đều sinh từ danh sách này,
 * nên test nào gọi `formatDailyBookingText` cũng cần nó. Mã bàn lấy đúng từ
 * `0021_floor_layout_exact_mockup.sql`.
 */
const ZONE_A = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A10']
const ZONE_B = ['B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B11', 'B12', 'B21', 'B22']
const ZONE_C = ['C1', 'C2', 'C4', 'C5']
const BAR_SEATS = Array.from({ length: 21 }, (_, index) => index + 1)

const ZONE_NAME: Record<string, string> = { A: 'Khu A', B: 'Khu B', C: 'Khu C', BAR: 'Quầy Bar' }

/**
 * `groups` gán cụm ghép đang hiệu lực cho từng mã bàn, ví dụ `{ C1: 7, C2: 7 }` là C1 và C2
 * đang ghép. Ghế quầy dùng mã `BAR01`..`BAR21`.
 */
export function venueLayout(groups: Record<string, number> = {}): ExportLayoutTable[] {
  const groupOf = (code: string) => groups[code] ?? null
  const plain = (code: string, zoneCode: string): ExportLayoutTable => ({
    code,
    zoneCode,
    zoneName: ZONE_NAME[zoneCode] ?? `Khu ${zoneCode}`,
    barSeat: null,
    groupId: groupOf(code),
  })
  return [
    ...ZONE_A.map((code) => plain(code, 'A')),
    ...ZONE_B.map((code) => plain(code, 'B')),
    ...ZONE_C.map((code) => plain(code, 'C')),
    ...BAR_SEATS.map((seat) => {
      const code = `BAR${String(seat).padStart(2, '0')}`
      return { code, zoneCode: 'BAR', zoneName: ZONE_NAME.BAR!, barSeat: seat, groupId: groupOf(code) }
    }),
  ]
}

/**
 * Các cặp ghế quầy đúng như mẫu text Lễ tân đang dùng: `1+2`…`17+18`, rồi `19` đứng một mình
 * và `20+21`.
 *
 * Từ feedback 04/12/2026 đây không còn là danh sách cứng trong formatter nữa, mà là cụm ghép thật
 * trên sơ đồ — nên ở test nó là dữ liệu đầu vào, không phải hành vi được kỳ vọng.
 */
export function barSeatPairs(firstGroupId = 900): Record<string, number> {
  const groups: Record<string, number> = {}
  const pair = (left: number, right: number) => {
    const groupId = firstGroupId + left
    groups[`BAR${String(left).padStart(2, '0')}`] = groupId
    groups[`BAR${String(right).padStart(2, '0')}`] = groupId
  }
  for (let seat = 1; seat <= 17; seat += 2) pair(seat, seat + 1)
  pair(20, 21)
  return groups
}

/**
 * Một bàn không nằm trong sơ đồ mặc định, để test các mã ngoài danh sách cố định và các khu
 * khác có trong catalog.
 */
export function extraTable(
  code: string,
  zoneCode: string,
  options: { zoneName?: string; groupId?: number | null } = {},
): ExportLayoutTable {
  return {
    code,
    zoneCode,
    zoneName: options.zoneName ?? ZONE_NAME[zoneCode] ?? `Khu ${zoneCode}`,
    barSeat: null,
    groupId: options.groupId ?? null,
  }
}
