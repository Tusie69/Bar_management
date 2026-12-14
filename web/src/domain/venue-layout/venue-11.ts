/**
 * MID9 (organization 11 / venue 11), sơ đồ dọc cho điện thoại, đặt tay trên lưới (14/12/2026).
 *
 * Theo ảnh người dùng gửi 12/12/2026: dãy V–D chạy dọc tường trái, quầy bar song song với nó,
 * khu E sau D1, cửa ở tường trái giữa khu E và khu G. Ô bàn 42, cách nhau 8 trong một khu
 * (bước 50), 26 giữa hai khu (bước 68).
 *
 * Sức chứa theo biên bản họp với anh Bằng (14/12/2026): ghế bar 1–9 mỗi ghế 1 người; vị trí số 10
 * là bàn lớn B10, tối đa 10 người; khu E, G mặc định 3 nhưng xếp thêm ghế được tới 5 nên sức
 * chứa (ngưỡng cảnh báo) là 5; các khu khác 3–5, để 4.
 *
 * Sửa toạ độ ở đây rồi chạy `pnpm --dir web venues:export` và provisioning lại trên máy chủ.
 */
import { type GridTable, gridVenue } from "./grid-venue"

const COLUMN_X = 76
const STEP = 50
const ZONE_STEP = 68

const row = (zone: string, y: number, codes: string[], x0 = COLUMN_X): GridTable[] =>
  codes.map((code, i) => ({ code, zone, x: x0 + i * 52, y }))
const column = (zone: string, y0: number, codes: string[]): GridTable[] =>
  codes.map((code, i) => ({ code, zone, x: COLUMN_X, y: y0 + i * STEP }))

const V_ROW_Y = 35
const D_TOP_Y = V_ROW_Y + 3 * STEP + ZONE_STEP // 253
const E_Y = D_TOP_Y + 5 * STEP + ZONE_STEP // 571
const G_Y = E_Y + ZONE_STEP // 639

const BAR = { id: "bar", label: "QUẦY BAR", x: 214, y: 250, w: 26, h: 280 }

export const venue11 = gridVenue({
  venueId: 11,
  zones: [
    { code: "V", name: "Khu V" },
    { code: "D", name: "Khu D" },
    { code: "BAR", name: "Quầy Bar" },
    { code: "E", name: "Khu E" },
    { code: "G", name: "Khu G" },
  ],
  tables: [
    ...row("V", V_ROW_Y, ["V4", "V5", "V6", "V7"]),
    ...column("V", V_ROW_Y + STEP, ["V3", "V2", "V1"]),
    ...column("D", D_TOP_Y, ["D6", "D5", "D4", "D3", "D2", "D1"]),
    ...row("E", E_Y, ["E1", "E2"], COLUMN_X + 52).map((t) => ({ ...t, capacity: 5 })),
    ...row("G", G_Y, ["G1", "G2", "G3"]).map((t) => ({ ...t, capacity: 5 })),
    // Bàn lớn ở đầu quầy, chỗ ghế bar 10 cũ (mã BAR10 trong DB đã cho nghỉ).
    { code: "B10", zone: "BAR", x: BAR.x + BAR.w / 2, y: BAR.y - 30, w: 64, h: 44, capacity: 10 },
  ],
  // Ghế 9 → 1 dọc quầy từ trên xuống.
  barSeats: Array.from({ length: 9 }, (_, i) => ({ no: 9 - i, x: 190, y: 262 + i * 32 })),
  bar: BAR,
  blocks: [],
  door: { wall: "left", y1: 572, y2: 628 },
  // Khoảng trống giữa hàng V và đầu quầy bar.
  waitlistAt: { x: 220, y: 120 },
})
