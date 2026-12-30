/**
 * Blank (organization 12 / venue 12), sơ đồ dọc cho điện thoại, đặt tay trên lưới (14/12/2026).
 * Không có quầy bar.
 *
 * Theo ảnh người dùng gửi 12/12/2026: hai cột. Cột trái S6 → S1, Bàn Đứng, N1, N3; cột phải
 * B2, B1, Bếp mở, A1, N2, N4 (B1 và B2 đổi chỗ 20/12/2026 theo vị trí thật ở quán); VIP ở đầu, giữa hai cột; cửa ở tường phải giữa khu A và khu N.
 *
 * Sức chứa theo biên bản họp với anh Bằng (14/12/2026): Bàn Đứng tối đa 10 (3 bàn 3 + 3 + 4), VIP tối đa 6, không có
 * chỗ cho 1 khách lẻ; bàn đôi và bàn nhóm 2–6. Hưng chốt 22/12/2026: mọi bàn đôi, bàn nhóm (khu S, A, B, N) để 6.
 *
 * Từ 15/12/2026 mọi ô bàn rộng 116 (thử 126 thì quá to) để chữ và icon góc vẽ to hơn mà vẫn đủ tên khách. Cột trái sát tường,
 * nhãn nhóm (G02…) nằm trong khe giữa hai cột; cột phải dừng trước cột nút nổi và chữ "Lối vào". Khối Bếp mở cũng là ô kéo để hủy.
 *
 * 30/12/2026: N5, N6 ít dùng, Lễ tân bật khi cần. Hai ô nằm hàng dưới cùng nên không bàn nào phải dời; N5 lệch phải để
 * không nằm dưới nút hoàn tác và làm lại, và nút Bàn chờ (chỗ cũ ở đúng hàng này) lên cạnh VIP trong lúc hai bàn đang hiện.
 *
 * Sửa toạ độ ở đây rồi chạy `pnpm --dir web venues:export` và provisioning lại trên máy chủ.
 */
import { type GridTable, gridVenue, withOptionalTables } from "./grid-venue"
import type { VenueLayout } from "./types"

const TABLE_W = 116
const LEFT_X = 72
const RIGHT_X = 261
const STEP = 50

const at = (code: string, zone: string, x: number, y: number, extra: Partial<GridTable> = {}): GridTable => ({
  code, zone, x, y, w: TABLE_W, ...extra,
})

/** Sức chứa bàn đôi và bàn nhóm. */
const GROUP = 6

const S_TOP_Y = 116
/** Khu N dừng ở 657 để khung nhóm của N3 không chạm nút hoàn tác trên máy thấp. */
const N_TOP_Y = 586
/** Hàng N5, N6: từ 96 (sau nút hoàn tác và làm lại) tới mép phải của N4. */
const N_LAST = { y: 681, w: 108, n5: 150, n6: 265 }

const plan = (expanded: boolean) => gridVenue({
  venueId: 12,
  zones: [
    { code: "VIP", name: "VIP" },
    { code: "B", name: "Khu B" },
    // 17/12/2026: đếm khách đã vào dock phải → nhãn "Khu S" canh trái, thẳng dọc với "Bàn Đứng".
    { code: "S", name: "Khu S" },
    { code: "A", name: "Khu A" },
    { code: "DUNG", name: "Bàn Đứng" },
    { code: "N", name: "Khu N" },
  ],
  tables: [
    at("VIP", "VIP", (LEFT_X + RIGHT_X) / 2, 43, { h: 48, capacity: 6 }),
    ...["S6", "S5", "S4", "S3", "S2", "S1"].map((code, i) => at(code, "S", LEFT_X, S_TOP_Y + i * STEP, { capacity: GROUP })),
    at("B2", "B", RIGHT_X, S_TOP_Y, { capacity: GROUP }),
    at("B1", "B", RIGHT_X, S_TOP_Y + STEP, { capacity: GROUP }),
    // Bàn Đứng (biên bản 14/12/2026): một bàn dài 10 người, tách được thành 3 bàn nhỏ. Vẽ 3 ô sát
    // nhau (khe 3); lễ tân "Ghép bàn" cả 3 khi đoàn ngồi chung, "Tách" khi chia 3 nhóm.
    ...[3, 3, 4].map((capacity, i) =>
      at(`DUNG${i + 1}`, "DUNG", LEFT_X, 432 + i * 45, { label: `Đứng ${i + 1}`, capacity }),
    ),
    at("A1", "A", RIGHT_X, 513, { h: 60, capacity: GROUP }),
    at("N1", "N", LEFT_X, N_TOP_Y, { capacity: GROUP }),
    at("N2", "N", RIGHT_X, N_TOP_Y, { capacity: GROUP }),
    at("N3", "N", LEFT_X, N_TOP_Y + STEP, { capacity: GROUP }),
    at("N4", "N", RIGHT_X, N_TOP_Y + STEP, { capacity: GROUP }),
    ...(expanded
      ? [
          at("N5", "N", N_LAST.n5, N_LAST.y, { w: N_LAST.w, h: 41, capacity: GROUP, optional: true }),
          at("N6", "N", N_LAST.n6, N_LAST.y, { w: N_LAST.w, h: 41, capacity: GROUP, optional: true }),
        ]
      : []),
  ],
  barSeats: [],
  bar: null,
  // Bếp mở rộng bằng cột phải, từ S4 xuống quá Đứng 1 (15/12/2026);
  // A1 dời xuống, đáy ngang đáy Đứng 3.
  blocks: [
    { id: "kitchen", label: "BẾP MỞ", x: RIGHT_X - TABLE_W / 2, y: 195, w: TABLE_W, h: 264, horizontalLabel: true },
  ],
  door: { wall: "right", y1: 506, y2: 562 },
  // Dưới cùng, giữa hai cột.
  waitlistAt: expanded ? { x: 280, y: 43, width: 96 } : { x: (LEFT_X + RIGHT_X) / 2, y: 682 },
})

/** 17/12/2026: Blank thả bàn vào khối Bếp mở để huỷ (không dùng thùng rác). */
const finish = (base: VenueLayout): VenueLayout => ({
  ...base,
  cancelZoneRect: { x: RIGHT_X - TABLE_W / 2, y: 195, width: TABLE_W, height: 264 },
  receptionToolsInDock: true,
})

export const venue12: VenueLayout = withOptionalTables(finish(plan(false)), finish(plan(true)))
