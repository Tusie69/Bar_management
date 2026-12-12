/**
 * MID9 — sơ đồ người dùng gửi ngày 12/12/2026 (ảnh ngang 948 x 562).
 * Toạ độ là TÂM ô bàn, đọc thẳng từ ảnh. Ghế B1–B10 trước quầy là ghế bar
 * mã BAR01–BAR10 (B1 → BAR01). Ô bàn 40 x 42 (nhỏ hơn ô trong ảnh) để các bàn
 * sát nhau như D1/D2 không chạm. Sửa toạ độ ở đây, sơ đồ và dữ liệu DB sinh lại.
 */
import type { ImagePlan, ImageSpot } from "../portrait"

const T = (code: string, zone: string, cx: number, cy: number): ImageSpot => ({
  code, displayName: `Bàn ${code}`, zone, kind: "TABLE", cx, cy, w: 40, h: 42,
})
const SEAT = (no: number, cx: number, cy: number): ImageSpot => ({
  code: `BAR${String(no).padStart(2, "0")}`, displayName: `Ghế Bar ${no}`, zone: "BAR", kind: "BAR_SEAT",
  seqNo: no, cx, cy, w: 40, h: 50,
})

export const MID9_SOURCE: ImagePlan = {
  imageW: 948,
  imageH: 562,
  spots: [
    T("V7", "V", 153, 152), T("V6", "V", 123, 231), T("V5", "V", 123, 292), T("V4", "V", 122, 362),
    T("V3", "V", 179, 359), T("V2", "V", 233, 359), T("V1", "V", 289, 360),
    SEAT(10, 271, 210), SEAT(9, 333, 233), SEAT(8, 376, 233), SEAT(7, 417, 233), SEAT(6, 459, 233),
    SEAT(5, 500, 233), SEAT(4, 545, 233), SEAT(3, 581, 232), SEAT(2, 614, 232), SEAT(1, 655, 229),
    T("D6", "D", 376, 359), T("D5", "D", 434, 359), T("D4", "D", 489, 359), T("D3", "D", 550, 360),
    T("D2", "D", 631, 360), T("D1", "D", 684, 360), // D1 nhích phải 7px cho khỏi chạm D2
    // E1/E2 nhích xa nhau 5px so với ảnh: hai ô trong ảnh gần như chạm nhau.
    T("E2", "E", 738, 266), T("E1", "E", 738, 318),
    T("G3", "G", 864, 241), T("G2", "G", 864, 301), T("G1", "G", 864, 364),
  ],
  fixtures: [
    { id: "bar", kind: "block", label: "BAR", x: 323, y: 150, w: 340, h: 45 },
    { id: "door", kind: "block", label: "Cửa", x: 770, y: 383, w: 60, h: 50 },
  ],
}
