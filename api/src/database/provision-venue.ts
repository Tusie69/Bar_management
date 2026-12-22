/**
 * Kế hoạch 3 cơ sở, Task 5: nạp dữ liệu nền cho một cơ sở mới.
 *
 * Dữ liệu đọc từ `database/venues/venue-<id>.json`, file sinh từ chính sơ đồ
 * bàn của web (`pnpm --dir web venues:export`), nên toạ độ trong DB và hình vẽ
 * trên web cùng một nguồn — không lệch như sự cố migration 0020/0021.
 *
 * Mọi lệnh ghi đều `ON DUPLICATE KEY UPDATE` theo khoá duy nhất, trong một
 * transaction: chạy lại sau khi sửa sơ đồ chỉ cập nhật đúng các dòng đó. Không
 * xoá bàn/khu nào (bàn cũ có thể đã có booking, visit tham chiếu tới): bàn không còn
 * trong file thành RETIRED, đưa lại vào file thì ACTIVE lại.
 *
 * Không bao giờ đụng cơ sở 1: dữ liệu thật đang chạy.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { shiftServesBookingWindow } from '../modules/venues/venue-settings.repository.js'

/** Cùng dạng với `VenueData` của web (`web/src/domain/venue-layout/venue-data.ts`). */
export interface VenueData {
  organization: { id: number; code: string; name: string }
  venue: { id: number; code: string; name: string }
  exportZoneOrder: string[]
  /** Khung giờ nhận đặt bàn (`venue_settings.booking_window`), "HH:MM". */
  bookingWindow: { start: string; end: string }
  /** Giờ mở ca (`venues.business_day_start_local`), "HH:MM". */
  businessDayStartLocal: string
  /** Mốc chia K sớm / K sau trong bản text Zalo (`venue_settings.guest_count_split`), "HH:MM". */
  guestCountSplit: string
  /** Mã bàn nổi bật (`venue_settings.highlight_tables`), ví dụ MID9 `["B10"]`. Thiếu = không có. */
  highlightTables?: string[]
  zones: { code: string; name: string; sortOrder: number; isBookable: boolean }[]
  tables: {
    code: string
    displayName: string
    zone: string
    kind: 'TABLE' | 'BAR_SEAT'
    capacity: number
    seqNo: number | null
    posX: number
    posY: number
    width: number
    height: number
  }[]
}

/** Như mục "Dữ liệu nền" của `docs/deploy.md`: tập mã cố định web biết. */
export const STANDARD_BOOKING_SOURCES: readonly (readonly [code: string, name: string])[] = [
  ['HOTLINE', 'Hotline'],
  ['FANPAGE', 'Fanpage'],
  ['ZALO', 'Zalo'],
  ['SHAREHOLDER', 'Cổ đông'],
  ['STAFF', 'Nhân viên'],
  ['SOCIAL', 'Social'],
  ['OTHER', 'Khác'],
]

const QUICK_TIMES = ['21:00', '21:30', '22:00', '22:30']
const FLOOR_CODE = 'MAIN'

function assertShape(data: VenueData): void {
  if (data.organization.id === 1 || data.venue.id === 1) {
    throw new Error('Provisioning không được ghi đè cơ sở 1.')
  }
  const zoneCodes = new Set(data.zones.map((zone) => zone.code))
  if (zoneCodes.size !== data.zones.length) throw new Error('File sơ đồ có mã khu trùng.')
  // File rỗng sẽ cho nghỉ mọi bàn của cơ sở: chặn từ đầu.
  if (data.tables.length === 0) throw new Error('File sơ đồ không có bàn nào.')
  const tableCodes = new Set(data.tables.map((table) => table.code))
  if (tableCodes.size !== data.tables.length) throw new Error('File sơ đồ có mã bàn trùng.')
  for (const table of data.tables) {
    if (!zoneCodes.has(table.zone)) throw new Error(`Bàn ${table.code} thuộc khu ${table.zone} không có trong file.`)
  }
  for (const code of data.exportZoneOrder) {
    if (!zoneCodes.has(code)) throw new Error(`Thứ tự khu export có khu ${code} không có trong file.`)
  }
  const time = /^([01]\d|2[0-3]):[0-5]\d$/
  const window = data.bookingWindow
  if (!window || !time.test(window.start) || !time.test(window.end) || window.start === window.end) {
    throw new Error('File sơ đồ thiếu hoặc sai khung giờ nhận đặt bàn (bookingWindow).')
  }
  if (!time.test(data.businessDayStartLocal ?? '')) {
    throw new Error('File sơ đồ thiếu hoặc sai giờ mở ca (businessDayStartLocal).')
  }
  if (!time.test(data.guestCountSplit ?? '')) {
    throw new Error('File sơ đồ thiếu hoặc sai mốc K sớm/K sau (guestCountSplit).')
  }
  if (data.highlightTables !== undefined) {
    if (!Array.isArray(data.highlightTables) || !data.highlightTables.every((code) => tableCodes.has(code))) {
      throw new Error('File sơ đồ có bàn nổi bật (highlightTables) không có trong danh sách bàn.')
    }
  }
  if (!shiftServesBookingWindow(`${data.businessDayStartLocal}:00`, '05:00:00', window)) {
    throw new Error('Giờ mở ca phải bao trọn khung giờ nhận đặt bàn.')
  }
}

export async function provisionVenue(connection: PoolConnection, data: VenueData): Promise<{ created: boolean }> {
  assertShape(data)
  const organizationId = data.organization.id
  const venueId = data.venue.id

  await connection.beginTransaction()
  try {
    const [organizations] = await connection.execute<RowDataPacket[]>(
      'SELECT code FROM organizations WHERE id = ? FOR UPDATE',
      [organizationId],
    )
    const existingOrganization = organizations[0] as { code: string } | undefined
    if (existingOrganization && existingOrganization.code !== data.organization.code) {
      throw new Error(`Tổ chức ${organizationId} đã có với mã ${existingOrganization.code}, không phải ${data.organization.code}.`)
    }
    const [venues] = await connection.execute<RowDataPacket[]>(
      'SELECT organization_id, code FROM venues WHERE id = ? FOR UPDATE',
      [venueId],
    )
    const existingVenue = venues[0] as { organization_id: number; code: string } | undefined
    if (existingVenue && Number(existingVenue.organization_id) !== organizationId) {
      throw new Error(`Cơ sở ${venueId} đã thuộc tổ chức ${existingVenue.organization_id}.`)
    }
    if (existingVenue && existingVenue.code !== data.venue.code) {
      throw new Error(`Cơ sở ${venueId} đã có với mã ${existingVenue.code}, không phải ${data.venue.code}.`)
    }

    await connection.execute(
      'INSERT INTO organizations (id, code, name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)',
      [organizationId, data.organization.code, data.organization.name],
    )
    await connection.execute(
      `INSERT INTO venues (id, organization_id, code, name, business_day_start_local) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), business_day_start_local = VALUES(business_day_start_local)`,
      [venueId, organizationId, data.venue.code, data.venue.name, `${data.businessDayStartLocal}:00`],
    )
    const settings = [
      ['quick_times', QUICK_TIMES],
      ['export_zone_order', data.exportZoneOrder],
      ['booking_window', data.bookingWindow],
      ['guest_count_split', data.guestCountSplit],
      ...(data.highlightTables?.length ? [['highlight_tables', data.highlightTables] as const] : []),
    ] as const
    for (const [key, value] of settings) {
      await connection.execute(
        `INSERT INTO venue_settings (organization_id, venue_id, \`key\`, \`value\`) VALUES (?, ?, ?, CAST(? AS JSON))
         ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`)`,
        [organizationId, venueId, key, JSON.stringify(value)],
      )
    }
    for (const [index, [code, name]] of STANDARD_BOOKING_SOURCES.entries()) {
      await connection.execute(
        `INSERT INTO booking_sources (organization_id, code, name, sort_order) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name), sort_order = VALUES(sort_order)`,
        [organizationId, code, name, index],
      )
    }
    // 21/12/2026: mỗi quán có cổ đông riêng, nên quán mới bắt đầu với danh sách trống; quán tự thêm ở form đặt bàn
    // hoặc trang Cổ đông & nhân viên của Admin.

    await connection.execute(
      `INSERT INTO floors (organization_id, venue_id, code, name) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name)`,
      [organizationId, venueId, FLOOR_CODE, data.venue.name],
    )
    const [floors] = await connection.execute<RowDataPacket[]>(
      'SELECT id FROM floors WHERE venue_id = ? AND code = ?',
      [venueId, FLOOR_CODE],
    )
    const floorId = Number(floors[0]!.id)

    for (const zone of data.zones) {
      await connection.execute(
        `INSERT INTO zones (organization_id, venue_id, floor_id, code, name, is_bookable, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE floor_id = VALUES(floor_id), name = VALUES(name),
           is_bookable = VALUES(is_bookable), sort_order = VALUES(sort_order)`,
        [organizationId, venueId, floorId, zone.code, zone.name, zone.isBookable ? 1 : 0, zone.sortOrder],
      )
    }
    const [zoneRows] = await connection.execute<RowDataPacket[]>(
      'SELECT id, code FROM zones WHERE venue_id = ?',
      [venueId],
    )
    const zoneIds = new Map(zoneRows.map((row) => [String(row.code), Number(row.id)]))

    for (const table of data.tables) {
      await connection.execute<ResultSetHeader>(
        `INSERT INTO dining_tables
           (organization_id, venue_id, zone_id, code, display_name, kind, capacity, seq_no, pos_x, pos_y, width, height)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE zone_id = VALUES(zone_id), display_name = VALUES(display_name), kind = VALUES(kind),
           capacity = VALUES(capacity), seq_no = VALUES(seq_no), pos_x = VALUES(pos_x), pos_y = VALUES(pos_y),
           width = VALUES(width), height = VALUES(height),
           version = version + IF(status = 'RETIRED', 1, 0),
           status = IF(status = 'RETIRED', 'ACTIVE', status)`,
        [organizationId, venueId, zoneIds.get(table.zone)!, table.code, table.displayName, table.kind, table.capacity,
          table.seqNo, table.posX, table.posY, table.width, table.height],
      )
    }

    // Bàn không còn trong sơ đồ (vd. ghế bar 10 của MID9 thành bàn lớn B10, 14/12/2026): cho nghỉ
    // (RETIRED) chứ không xoá, vì booking/visit cũ có thể tham chiếu tới. Mọi màn đều bỏ qua bàn RETIRED.
    // Bàn ảo SOCIAL (0076) không có trong sơ đồ: Lễ tân tự bật tắt, không cho nghỉ ở đây.
    const codes = data.tables.map((table) => table.code)
    await connection.execute<ResultSetHeader>(
      `UPDATE dining_tables SET version = version + 1, status = 'RETIRED'
       WHERE organization_id = ? AND venue_id = ? AND status <> 'RETIRED' AND kind <> 'SOCIAL'
         AND code NOT IN (${codes.map(() => '?').join(', ')})`,
      [organizationId, venueId, ...codes],
    )

    await connection.commit()
    return { created: existingVenue === undefined }
  } catch (error) {
    await connection.rollback()
    throw error
  }
}
