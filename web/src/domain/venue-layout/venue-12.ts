/**
 * Blank (organization 12 / venue 12), sơ đồ dọc cho điện thoại, đặt tay trên lưới (14/12/2026).
 * Không có quầy bar.
 *
 * Theo ảnh người dùng gửi 12/12/2026: hai cột. Cột trái S6 → S1, Bàn Đứng, N1, N3; cột phải
 * B1, B2, Bếp mở, A1, N2, N4; VIP ở đầu, giữa hai cột; cửa ở tường phải giữa khu A và khu N.
 *
 * Sức chứa theo biên bản họp với anh Bằng (14/12/2026): Bàn Đứng tối đa 10 (3 bàn 3 + 3 + 4), VIP tối đa 6, không có
 * chỗ cho 1 khách lẻ; bàn đôi và bàn nhóm 2 → 5–6. Biên bản không ghi từng bàn, nên tạm: khu S
 * (dãy bàn nhỏ) 2, A1 (bàn dài) 6, khu B và N 4. Chờ anh Bằng xác nhận.
 *
 * Từ 15/12/2026 mọi ô bàn rộng 96 để lễ tân đọc được tên khách. Cột trái chừa chỗ cho nhãn nhóm (G02…)
 * sát tường, cột phải dừng trước chữ "Lối vào". Khối Bếp mở cũng là ô kéo để hủy.
 *
 * Sửa toạ độ ở đây rồi chạy `pnpm --dir web venues:export` và provisioning lại trên máy chủ.
 */
import { type GridTable, gridVenue } from "./grid-venue"

const TABLE_W = 96
const LEFT_X = 85
const RIGHT_X = 271
const STEP = 50

const at = (code: string, zone: string, x: number, y: number, extra: Partial<GridTable> = {}): GridTable => ({
  code, zone, x, y, w: TABLE_W, ...extra,
})

const S_TOP_Y = 116

export const venue12 = gridVenue({
  venueId: 12,
  zones: [
    { code: "VIP", name: "VIP" },
    { code: "B", name: "Khu B" },
    // Mép phải: máy thấp (375 x 667) thì nút đếm khách đè lên mép trái trên của cột.
    { code: "S", name: "Khu S", labelSide: "right" },
    { code: "A", name: "Khu A" },
    { code: "DUNG", name: "Bàn Đứng" },
    { code: "N", name: "Khu N" },
  ],
  tables: [
    at("VIP", "VIP", (LEFT_X + RIGHT_X) / 2, 40, { h: 48, capacity: 6 }),
    ...["S6", "S5", "S4", "S3", "S2", "S1"].map((code, i) => at(code, "S", LEFT_X, S_TOP_Y + i * STEP, { capacity: 2 })),
    at("B1", "B", RIGHT_X, S_TOP_Y),
    at("B2", "B", RIGHT_X, S_TOP_Y + STEP),
    // Bàn Đứng (biên bản 14/12/2026): một bàn dài 10 người, tách được thành 3 bàn nhỏ. Vẽ 3 ô sát
    // nhau (khe 3); lễ tân "Ghép bàn" cả 3 khi đoàn ngồi chung, "Tách" khi chia 3 nhóm.
    ...[3, 3, 4].map((capacity, i) =>
      at(`DUNG${i + 1}`, "DUNG", LEFT_X, 432 + i * 45, { label: `Đứng ${i + 1}`, capacity }),
    ),
    at("A1", "A", RIGHT_X, 441, { h: 60, capacity: 6 }),
    at("N1", "N", LEFT_X, 590),
    at("N2", "N", RIGHT_X, 590),
    at("N3", "N", LEFT_X, 590 + STEP),
    at("N4", "N", RIGHT_X, 590 + STEP),
  ],
  barSeats: [],
  bar: null,
  // Bếp mở rộng bằng cột phải, ngang S4 → S1.
  blocks: [
    { id: "kitchen", label: "BẾP MỞ", x: RIGHT_X - TABLE_W / 2, y: 195, w: TABLE_W, h: 192, horizontalLabel: true },
  ],
  cancelZone: { blockId: "kitchen", guide: "Kéo vào khu Bếp mở" },
  door: { wall: "right", y1: 506, y2: 562 },
  // Dưới cùng, giữa hai cột.
  waitlistAt: { x: (LEFT_X + RIGHT_X) / 2, y: 682 },
})
