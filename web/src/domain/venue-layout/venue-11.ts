/**
 * MID9 (organization 11 / venue 11), sơ đồ dọc cho điện thoại, đặt tay trên lưới.
 *
 * Theo ảnh người dùng gửi 12/12/2026: hàng V dọc tường trên rồi xuống tường trái, khu D dưới đó,
 * quầy bar giữa phòng, khu E sau quầy, cửa ở tường trái giữa khu E và khu G.
 *
 * Bố cục hai cột (15/12/2026, theo kiểu sơ đồ Blank): ô bàn đủ rộng để hiện đủ tên khách, nên bỏ
 * danh sách "Khách quầy bar" — ghế bar vẽ thành dải có tên dọc quầy.
 * - Hàng V4–V7 giữ sát tường trên (đúng vị trí thật), nên vẫn hẹp: kẹp giữa nút ☰/chip đếm khách
 *   (góc trên trái, tới ~62) và nút ngày (góc trên phải, từ ~297). Nhãn "KHU V" đặt trên V3, mép phải (mép trái bị chip đếm khách che trên máy thấp), vì
 *   chỗ mặc định (trên hàng V, mép trái khu) nằm dưới nút ☰ và đè lên tường.
 * - Cột trái (rộng 108): V3–V1 rồi D6–D1, bắt đầu dưới chip đếm khách. Khe 46 bên phải cột cho
 *   nhãn nhóm của cụm khu D.
 * - Cột phải (168–310): dải quầy, bên phải nó B10 (đầu quầy) rồi 9 dải ghế, cùng mép; khu E. Nhãn nhóm ghế bar (G05,
 *   G07…) nằm bên phải dải ghế.
 * - Khu G một hàng ngang ở đáy, chừa góc dưới trái cho cửa và nút hoàn tác.
 *
 * Sức chứa theo biên bản họp với anh Bằng (14/12/2026): ghế bar 1–9 mỗi ghế 1 người; vị trí số 10
 * là bàn lớn B10, tối đa 10 người; khu E, G mặc định 3 nhưng xếp thêm ghế được tới 5 nên sức
 * chứa (ngưỡng cảnh báo) là 5; khu V, D cũng 5 (Hưng chốt 22/12/2026, trước để 4).
 *
 * 30/12/2026: bàn G4 (cạnh G3) và V8 ít dùng, Lễ tân bật khi cần. Đang bật thì V5–V8 chiếm hàng trên, V4 xuống đầu cột
 * trái; cột trái thu ô còn 41 để D1 vẫn ở trên ô thả huỷ. Đang tắt thì sơ đồ như trước.
 *
 * Sửa toạ độ ở đây rồi chạy `pnpm --dir web venues:export` và provisioning lại trên máy chủ.
 */
import { type GridTable, gridVenue, withOptionalTables } from "./grid-venue"
import type { VenueLayout } from "./types"

const H = 46
const GAP = 4
const STEP_Y = H + GAP

/** Hàng V: 4 ô 50 từ mép 72 (sau chip đếm khách), khe 6. */
// 17/12/2026: ☰ sang cạnh ⓘ, Đếm khách vào dock → hàng V bắt đầu sát tường trái, ô rộng 70 (☰ nằm trong dock phải).
const V_W = 70
const V_GAP = 6
const V_X0 = 14 + V_W / 2
const V_ROW_Y = 37

/** Cột trái, cách tường trái 12. */
const LEFT = 14
const LEFT_W = 108
const LEFT_X = LEFT + LEFT_W / 2
/** Khe bên phải cột trái cho nhãn nhóm (rộng ~29 + viền cụm + khe hở). */
// 17/12/2026: dọc ghế bar dời trái 16 (≈2,5 mm) và hẹp lại 12 để bên phải dải ghế có chỗ cho nhãn nhóm G0x.
const LABEL_GUTTER = 30

/** Cột phải từ 168. Còn ngang cột nút nổi (tới y ~200) thì dừng ở 310. */
const RIGHT_L = LEFT + LEFT_W + LABEL_GUTTER // 168
const RIGHT_R = 282

const cell = (code: string, zone: string, x: number, y: number, w: number, extra: Partial<GridTable> = {}): GridTable => ({
  code,
  zone,
  x,
  y,
  w,
  h: H,
  ...extra,
})

// 17/12/2026 (Hưng): dọc khu V + khu D dời lên ~5 mm để ô thả huỷ dưới D1 rộng hơn.
const V3_Y = 99
const D6_Y = V3_Y + 3 * STEP_Y + 16 // 293


/**
 * Quầy bar: dải quầy hẹp, ngay bên phải nó 9 dải ghế; nhãn nhóm ghế bar nằm bên phải dải ghế (khe
 * 310–372). Dải ghế bắt đầu dưới cột nút nổi bên phải (nút − kết thúc ~y 255 khi màn không giãn
 * dọc), để nhãn nhóm bên phải không bị nút che.
 */
const COUNTER_W = 6
const SEAT_L = RIGHT_L + COUNTER_W + 4 // 178
const SEAT_W = RIGHT_R - SEAT_L // 132
/** Khe 6 giữa các dải ghế (15/12/2026: khe 3 trông dính liền, khó phân biệt ghế). */
// 17/12/2026: ghế bar không cần đúng diện tích thật; bỏ ô huỷ cũ → dải ghế cao 44 như ô bàn.
const SEAT_H = 41
const SEAT_GAP = 6
const SEAT_STEP = SEAT_H + SEAT_GAP
/** Nhãn nhóm của ghế trên cùng nằm ngang giữa dải (y ~258), dưới nút − (~255). */
// 17/12/2026: dải ghế 41 (44 → 38 → 41, Hưng 17/12 dày thêm ~0,5 mm), cách hàng V ~4 mm và cách khu E xa hơn.
const B10_TOP_MOCK = 84
const SEAT_TOP = B10_TOP_MOCK + SEAT_H + SEAT_GAP
/**
 * B10 (vị trí số 10, bàn 10 người) là đầu quầy: thẳng hàng với dải ghế, ngay trên Bar9, cao hơn dải
 * ghế một chút. Dải quầy chạy suốt từ B10 xuống Bar1 (15/12/2026: B10 to và lệch khỏi dải ghế
 * trông lạc).
 */
const B10_H = SEAT_H
const B10_TOP = SEAT_TOP - SEAT_GAP - B10_H
const BAR = { id: "bar", label: "QUẦY BAR", x: RIGHT_L, y: B10_TOP, w: COUNTER_W, h: SEAT_TOP + 9 * SEAT_STEP - SEAT_GAP - B10_TOP }


const E_Y = 612
const E_W = 94
const E_GAP = 8
/** Khu G bắt đầu từ 84: góc dưới trái dành cho cửa và nút hoàn tác. */
const G_L = 84
const G_W = 89
const G_GAP = 7
const G_Y = 677

/** Cột trái lúc hiện V8: 10 ô cao 41, khe 4, vẫn bắt đầu ngang mép trên V3 cũ. */
const TIGHT_H = 41
const TIGHT_STEP = TIGHT_H + 4
const TIGHT_V4_Y = V3_Y - H / 2 + TIGHT_H / 2
const TIGHT_D6_Y = TIGHT_V4_Y + 4 * TIGHT_STEP + 14
/** Hàng G lúc hiện G4: 4 ô trong đúng bề ngang của 3 ô. */
const G4_W = 66
const G4_GAP = 5

const plan = (expanded: boolean) => gridVenue({
  venueId: 11,
  zones: [
    // 17/12/2026: nhãn "Khu V" canh trái, thẳng dọc với "Khu D".
    { code: "V", name: "Khu V", labelAt: { x: LEFT, y: V3_Y - H / 2 - 5 } },
    { code: "D", name: "Khu D" },
    { code: "BAR", name: "Quầy Bar" },
    { code: "E", name: "Khu E" },
    { code: "G", name: "Khu G" },
  ],
  tables: [
    ...(expanded ? ["V5", "V6", "V7", "V8"] : ["V4", "V5", "V6", "V7"]).map((code, i) =>
      cell(code, "V", V_X0 + i * (V_W + V_GAP), V_ROW_Y, V_W, { capacity: 5, optional: code === "V8" }),
    ),
    ...(expanded ? ["V4", "V3", "V2", "V1"] : ["V3", "V2", "V1"]).map((code, i) =>
      expanded
        ? cell(code, "V", LEFT_X, TIGHT_V4_Y + i * TIGHT_STEP, LEFT_W, { h: TIGHT_H, capacity: 5 })
        : cell(code, "V", LEFT_X, V3_Y + i * STEP_Y, LEFT_W, { capacity: 5 }),
    ),
    ...["D6", "D5", "D4", "D3", "D2", "D1"].map((code, i) =>
      expanded
        ? cell(code, "D", LEFT_X, TIGHT_D6_Y + i * TIGHT_STEP, LEFT_W, { h: TIGHT_H, capacity: 5 })
        : cell(code, "D", LEFT_X, D6_Y + i * STEP_Y, LEFT_W, { capacity: 5 }),
    ),
    // Bàn lớn ở đầu quầy, chỗ ghế bar 10 cũ (mã BAR10 trong DB đã cho nghỉ).
    cell("B10", "BAR", SEAT_L + SEAT_W / 2, B10_TOP + B10_H / 2, SEAT_W, { h: B10_H, capacity: 10 }),
    ...["E1", "E2"].map((code, i) => cell(code, "E", RIGHT_L + E_W / 2 + i * (E_W + E_GAP), E_Y, E_W, { capacity: 5 })),
    ...(expanded ? ["G1", "G2", "G3", "G4"] : ["G1", "G2", "G3"]).map((code, i) =>
      expanded
        ? cell(code, "G", G_L + G4_W / 2 + i * (G4_W + G4_GAP), G_Y, G4_W, { capacity: 5, optional: code === "G4" })
        : cell(code, "G", G_L + G_W / 2 + i * (G_W + G_GAP), G_Y, G_W, { capacity: 5 }),
    ),
  ],
  // Ghế 9 → 1 dọc quầy từ trên xuống.
  barSeats: Array.from({ length: 9 }, (_, i) => ({
    no: 9 - i,
    x: SEAT_L + SEAT_W / 2,
    y: SEAT_TOP + SEAT_H / 2 + i * SEAT_STEP,
  })),
  barSeatStrip: { w: SEAT_W, h: SEAT_H },
  bar: BAR,
  blocks: [],
  // Tường trái, giữa D1 (đáy 566) và khu G; khu G bắt đầu từ x 84 nên chữ "Lối vào" không đè nhãn.
  door: { wall: "left", y1: 596, y2: 646 },
  // 17/12/2026: giữa dải ghế (Bar1) và khu E, lệch phải để không đè nhãn "Khu E".
  // 28/12/2026: 246 → 238 để chừa chỗ cho ô Khách đứng bên phải.
  waitlistAt: { x: 238, y: (SEAT_TOP + 9 * SEAT_STEP - SEAT_GAP + E_Y - H / 2) / 2 },
})

/**
 * 17/12/2026: ô thả để huỷ cố định, cùng thiết kế khung quầy bar 21GAM — chỗ trống giữa D1 và
 * khu G. Được đè lên biểu tượng lối vào, không chạm ô bàn (E1 từ x 152, G1 từ y 654).
 */
const finish = (base: VenueLayout): VenueLayout => ({
  ...base,
  cancelZoneRect: { x: 14, y: 548, width: 128, height: 98 },
  // 28/12/2026: ô Khách đứng bên phải Bar1, trên E2, dưới dọc nút nổi; mép phải thẳng G3. Trước nằm dưới D1 nhưng bị ô
  // thả huỷ phủ lên lúc kéo bàn.
  standingRect: { x: 298, y: 516, width: 68, height: 54 },
  menuInDock: true,
  highlightTables: ["B10"],
  receptionToolsInDock: true,
  reloadInDock: true,
})

export const venue11: VenueLayout = withOptionalTables(finish(plan(false)), finish(plan(true)))
