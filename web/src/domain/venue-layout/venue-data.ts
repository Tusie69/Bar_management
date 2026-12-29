/**
 * Dữ liệu bàn của một cơ sở cho database, sinh từ chính sơ đồ web để hai bên
 * không lệch nhau (sự cố migration 0020/0021). `api/scripts/provision-venue.ts`
 * nạp file JSON sinh ra; test `venue-data.test.ts` chặn khi JSON cũ hơn sơ đồ.
 *
 * File này KHÔNG import `./index` (index đọc cấu hình Vite) để script Node dùng được.
 */
import { BAR_SEAT_SIZE, type VenueLayout, barSeatCode } from "./types"

export interface VenueMeta {
  organizationId: number
  venueId: number
  code: string
  name: string
  /** Thứ tự khu trong bản text Zalo (`venue_settings.export_zone_order`). */
  exportZoneOrder: string[]
  /**
   * Khung giờ khách đến được nhận đặt trước, "HH:MM" (`venue_settings.booking_window`).
   * Biên bản họp anh Bằng 14/12/2026: không giữ bàn sau 23:30. Web của quán dùng chính khung này.
   * 24/12/2026 (Hưng chốt): MID9 nhận đặt cả ca, tới mốc 5 phút cuối trước giờ cắt ca 05:00, để Lễ tân
   * đặt được cho khách gọi báo đến ngay. Đổi khung thì phải đổi cả `venue_settings` (migration 0080).
   */
  bookingWindow: { start: string; end: string }
  /** Giờ mở ca (`venues.business_day_start_local`), "HH:MM". */
  businessDayStartLocal: string
  /** Mốc chia K sớm / K sau của bộ đếm khách, "HH:MM" (`venue_settings.guest_count_split`). */
  guestCountSplit: string
}

export interface VenueData {
  organization: { id: number; code: string; name: string }
  venue: { id: number; code: string; name: string }
  exportZoneOrder: string[]
  bookingWindow: { start: string; end: string }
  businessDayStartLocal: string
  guestCountSplit: string
  /** Mã bàn nổi bật (`venue_settings.highlight_tables`); cơ sở không có thì bỏ khoá này. */
  highlightTables?: string[]
  zones: { code: string; name: string; sortOrder: number; isBookable: boolean }[]
  tables: {
    code: string
    displayName: string
    zone: string
    kind: "TABLE" | "BAR_SEAT"
    capacity: number
    seqNo: number | null
    posX: number
    posY: number
    width: number
    height: number
  }[]
}

export const VENUE_META: Record<number, VenueMeta> = {
  11: { organizationId: 11, venueId: 11, code: "MID9", name: "MID9", exportZoneOrder: ["V", "D", "BAR", "E", "G"],
    bookingWindow: { start: "19:30", end: "04:55" }, businessDayStartLocal: "19:30", guestCountSplit: "22:30" },
  12: { organizationId: 12, venueId: 12, code: "BLANK", name: "Blank", exportZoneOrder: ["VIP", "B", "S", "A", "DUNG", "N"],
    bookingWindow: { start: "17:00", end: "23:30" }, businessDayStartLocal: "17:00", guestCountSplit: "21:30" },
}

/**
 * Cột `pos_x`, `pos_y`, `width`, `height` của `dining_tables` là SMALLINT: toạ độ lẻ (128.5) bị
 * MySQL làm tròn khi ghi, nên file nạp không khớp database và test provisioning chặn deploy
 * (16/12/2026). Làm tròn ngay khi xuất; lệch tối đa 0,5 đơn vị sơ đồ, mắt không thấy.
 */
const dbInt = (n: number): number => Math.round(n)

export function buildVenueData(layout: VenueLayout, meta: VenueMeta): VenueData {
  return {
    organization: { id: meta.organizationId, code: meta.code, name: meta.name },
    venue: { id: meta.venueId, code: meta.code, name: meta.name },
    exportZoneOrder: meta.exportZoneOrder,
    bookingWindow: meta.bookingWindow,
    businessDayStartLocal: meta.businessDayStartLocal,
    guestCountSplit: meta.guestCountSplit,
    ...(layout.highlightTables?.length ? { highlightTables: [...layout.highlightTables] } : {}),
    zones: layout.zones.map((z, i) => ({ code: z.code, name: z.name, sortOrder: i, isBookable: z.isBookable })),
    tables: [
      ...layout.tables
        .filter((t) => !t.optional)
        .map((t) => ({
          code: t.code,
          displayName: `Bàn ${t.label ?? t.code}`,
          zone: t.zone,
          kind: "TABLE" as const,
          capacity: t.capacity,
          seqNo: null,
          posX: dbInt(t.x),
          posY: dbInt(t.y),
          width: dbInt(t.w),
          height: dbInt(t.h),
        })),
      ...[...layout.barSeats]
        .sort((a, b) => a.no - b.no)
        .map((s) => ({
          code: barSeatCode(s.no),
          displayName: `Ghế Bar ${s.no}`,
          zone: "BAR",
          kind: "BAR_SEAT" as const,
          capacity: 1,
          seqNo: s.no,
          posX: dbInt(s.x),
          posY: dbInt(s.y),
          width: dbInt(layout.barSeatStrip?.w ?? BAR_SEAT_SIZE),
          height: dbInt(layout.barSeatStrip?.h ?? BAR_SEAT_SIZE),
        })),
    ],
  }
}
